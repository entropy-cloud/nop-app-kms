#!/usr/bin/env node
// tests/corpus/office/hostile/build-hostile.mjs - deterministic hostile fixture generator.
//
// Every fixture in manifest.yaml is crafted here in memory (never committed as an
// opaque binary) and written into the gitignored out/. A second run is
// byte-identical: no timestamps, no randomness, fixed entry order. The security
// suite runs this generator itself, asserts determinism, then feeds each fixture
// to its pinned production entry.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { load as parseYaml } from 'js-yaml';

import { openZip } from '../../../../src/core/zip-reader.mjs';
import { buildZip } from '../../../helpers/build-zip.mjs';

export const HOSTILE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const MANIFEST_PATH = path.join(HOSTILE_DIR, 'manifest.yaml');
export const OUT_DIR = path.join(HOSTILE_DIR, 'out');

const FIXTURES_DIR = path.join(HOSTILE_DIR, '..', 'fixtures');
const KNOWN_EXTENSIONS = new Set(['docx', 'pptx', 'xlsx', 'doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'md', 'html']);

const DOCX_XML = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>';
const ENTITY_XML = '<!DOCTYPE foo [<!ENTITY x "y">]><foo>&x;</foo>';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Deterministic on-disk name of one manifest row. */
export function fixtureFileName(row) {
  const extension = KNOWN_EXTENSIONS.has(row.format) ? row.format : 'bin';
  return `${row.id}.${extension}`;
}

/** The committed ODT corpus document as a list of entries. */
async function odfEntries() {
  const source = await readFile(path.join(FIXTURES_DIR, 'odt', 'character-styles.odt'));
  const zip = openZip(source);
  return [...zip.entries.keys()].map((name) => ({ name, data: zip.read(name) }));
}

async function odfWith(extra) {
  return buildZip([...(await odfEntries()), ...extra]);
}

/** A UTF-16LE XML part with a BOM and an entity declaration. */
function entityPart() {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(ENTITY_XML, 'utf16le')]);
}

async function buildFixture(row) {
  switch (row.kind) {
    case 'zip-bomb':
      return row.format === 'odt'
        ? odfWith([{ name: 'Pictures/bomb.png', data: Buffer.alloc(1 << 20) }])
        : buildZip([
          { name: 'word/document.xml', data: DOCX_XML },
          { name: 'word/media/bomb.bin', data: Buffer.alloc(1 << 20) },
        ]);
    case 'xml-entity':
      return row.format === 'odt'
        ? odfWith([{ name: 'Pictures/evil.xml', data: entityPart() }])
        : buildZip([{ name: 'word/document.xml', data: entityPart() }]);
    case 'macro':
      if (row.format === 'odt') return odfWith([{ name: 'Basic/Standard/Module1.xba', data: 'macro' }]);
      if (row.format === 'doc') return readFile(path.join(FIXTURES_DIR, 'doc', '47304.doc'));
      return buildZip([
        { name: 'word/document.xml', data: DOCX_XML },
        { name: 'word/vbaProject.bin', data: 'vba-bytes' },
      ]);
    case 'traversal':
      return buildZip([{ name: 'word/media/../evil.png', data: 'evil' }]);
    case 'normal':
      return row.format === 'odt'
        ? odfWith([])
        : buildZip([{ name: 'word/document.xml', data: DOCX_XML }]);
    case 'nested':
      if (row.id === 'embedded-object') {
        return buildZip([
          { name: 'word/document.xml', data: DOCX_XML },
          { name: 'word/embeddings/package1.bin', data: buildZip([{ name: 'inner.txt', data: 'inner bytes' }]) },
        ]);
      }
      return buildZip([{
        name: 'word/embeddings/outer.bin',
        data: buildZip([{ name: 'middle.bin', data: buildZip([{ name: 'deep.bin', data: buildZip([{ name: 'inner.bin', data: 'inner' }]) }]) }]),
      }]);
    case 'opaque':
      return buildZip([
        { name: 'word/document.xml', data: DOCX_XML },
        { name: 'word/media/blob.bin', data: Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('not really a zip')]) },
      ]);
    case 'zip-invalid':
      return Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('no central directory here')]);
    case 'oversize':
      return buildZip([{ name: 'word/document.xml', data: 'x'.repeat(4096) }]);
    case 'jvm-heap':
      return buildZip([{ name: 'word/document.xml', data: DOCX_XML }]);
    case 'timeout':
    case 'memory':
      return Buffer.from('synthetic parser input: no library ever reads these bytes\n');
    default:
      throw new Error(`no fixture builder for kind ${row.kind} (row ${row.id})`);
  }
}

/** Read the manifest rows. */
export async function readManifest() {
  const manifest = parseYaml(await readFile(MANIFEST_PATH, 'utf8'));
  if (!Array.isArray(manifest?.rows)) throw new Error('manifest.yaml has no rows');
  return manifest.rows;
}

/**
 * Build every manifest fixture into `outDir` (wiped first) and return
 * `[{id, file, bytes, sha256}]` in manifest order.
 */
export async function buildHostile({ outDir = OUT_DIR } = {}) {
  const rows = await readManifest();
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const written = [];
  for (const row of rows) {
    const bytes = await buildFixture(row);
    const file = path.join(outDir, fixtureFileName(row));
    await writeFile(file, bytes);
    written.push({ id: row.id, file, bytes: bytes.length, sha256: sha256(bytes) });
  }
  return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const written = await buildHostile();
  for (const item of written) process.stdout.write(`${item.id} ${path.basename(item.file)} ${item.bytes} ${item.sha256}\n`);
}
