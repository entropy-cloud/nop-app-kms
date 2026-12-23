// tests/image-triage-corpus.test.mjs — triage over the committed corpus.
//
// Every ungated legacy fixture is triaged: the committed legacy fixtures are
// zero-media, so they prove the refusal/write-back path (an empty registry round-
// trips with a zero disposition), not extraction. A crafted ODF `Pictures/` entry
// is the media row: it must be classified and every launched asset must end with
// an action. The pptx/crop-to-0 row needs nop-cli and is scoped to
// OFFICE_REAL_STACK=1.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CLASSES,
  triageRegistry,
} from '../src/core/image-triage.mjs';
import {
  emptyDisposition,
  registryFromManifest,
} from '../src/core/asset-registry.mjs';
import { convertLegacy } from '../src/core/legacy-convert.mjs';
import { materializeConversion } from '../src/core/conversion-workdir.mjs';
import { createOfficeEngine } from '../src/core/office-engine.mjs';
import { convertOffice } from '../src/core/office-convert.mjs';
import { openZip } from '../src/core/zip-reader.mjs';
import { readYamlFile, writeYamlFile } from '../src/config.mjs';
import { buildZip } from './helpers/build-zip.mjs';
import { readManifest } from './corpus/office/fetch.mjs';

const CORPUS = path.join(import.meta.dirname, 'corpus', 'office');
const FIXTURES = path.join(CORPUS, 'fixtures');
const ENABLED = process.env.OFFICE_REAL_STACK === '1';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const ROWS = Object.freeze([
  { format: 'doc', id: '47304', family: 'legacy' },
  { format: 'xls', id: '48325', family: 'legacy' },
  { format: 'ppt', id: 'text-shapes', family: 'legacy' },
  { format: 'odt', id: 'character-styles', family: 'legacy' },
  { format: 'ods', id: 'test-spreadsheet', family: 'legacy' },
  { format: 'odp', id: 'test-presentation', family: 'legacy' },
  { format: 'rtf', id: 'tracked-changes', family: 'legacy' },
  { format: 'pptx', id: 'crop-to-0', family: 'ooxml' },
]);

const rowKey = (row) => `${row.format}/${row.id}`;

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'image-triage-corpus-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** `<format>/<id>` -> committed fixture path (corpus.yaml is the index). */
async function fixtureIndex() {
  const manifest = await readManifest(CORPUS);
  const index = new Map();
  for (const entry of manifest.sources.filter((source) => source.fixture)) {
    const dot = entry.sourcePath.lastIndexOf('.');
    const extension = dot >= 0 ? entry.sourcePath.slice(dot + 1) : entry.format;
    index.set(`${entry.format}/${entry.id}`, path.join(FIXTURES, entry.format, `${entry.id}.${extension}`));
  }
  return index;
}

const neverCalled = () => async () => { throw new Error('vision must not be called for a zero-media row'); };
const tableVision = () => async () => ({ text: 'classification: table\nconfidence: 0.9\nrationale: corpus' });

/** Triage every launched id and assert one recorded outcome per launched asset. */
async function triageAll(registry, vision) {
  const launched = registry.images.map((entry) => entry.assetId);
  const result = await triageRegistry({ registry, launched, vision, config: {} });
  const actions = Object.values(result.summary.byAction).reduce((total, count) => total + count, 0);
  assert.equal(actions, launched.length, 'one recorded outcome per launched asset');
  for (const id of launched) {
    const entry = registry.images.find((image) => image.assetId === id);
    assert.ok(entry.action, `${id}: no launched asset ends without an action`);
    assert.ok(CLASSES.includes(entry.classification), `${id}: class is in the closed set`);
  }
  return { launched, result };
}

for (const row of ROWS) {
  test(`row ${rowKey(row)}: every launched asset is triaged`, {
    skip: row.family === 'ooxml' && !ENABLED ? 'needs-nop-cli (OFFICE_REAL_STACK=1) - scoped OOXML row' : false,
  }, async (t) => {
    const work = await makeWorkdir(t);
    const inputPath = (await fixtureIndex()).get(rowKey(row));
    const outDir = path.join(work, 'out');

    let conversion;
    if (row.family === 'ooxml') {
      const engine = createOfficeEngine({ config: { command: process.env.NOP_CLI || 'nop-cli' } });
      conversion = await convertOffice({ engine, inputPath, format: row.format, outDir });
    } else {
      conversion = await convertLegacy({ inputPath, format: row.format, outDir });
    }
    await materializeConversion({ conversion, outDir });

    const manifest = await readYamlFile(path.join(outDir, 'assets', 'manifest.yaml'));
    const registry = await registryFromManifest({ workdir: outDir, manifest });
    if (row.family === 'legacy') {
      // Zero-media label: proves the refusal/write-back path, not extraction.
      assert.equal(manifest.assets.length, 0, `${rowKey(row)}: zero-media`);
      assert.equal(registry.images.length, 0);
      const { launched, result } = await triageAll(registry, neverCalled());
      assert.equal(launched.length, 0);
      assert.equal(result.workitem, null);
      // Write-back: the empty registry round-trips with a zero disposition (review included).
      const registryPath = path.join(outDir, 'images', 'image-registry.yaml');
      await mkdir(path.dirname(registryPath), { recursive: true });
      await writeYamlFile(registryPath, registry);
      assert.deepEqual((await readYamlFile(registryPath)).stats.disposition, emptyDisposition());
      t.diagnostic(`${rowKey(row)}: zero-media - triage write-back path only`);
      return;
    }

    // OOXML row (gated): the committed pptx fixture publishes one media entry.
    assert.equal(manifest.assets.length, 1);
    const { launched } = await triageAll(registry, tableVision());
    assert.equal(launched.length, 1);
    t.diagnostic(`${rowKey(row)}: ${launched.length} launched asset(s) triaged`);
  });
}

test('crafted media: the ODF Pictures entry is classified and every launched asset ends with an action', async (t) => {
  const work = await makeWorkdir(t);
  const fixture = (await fixtureIndex()).get('odt/character-styles');
  const zip = openZip(await readFile(fixture));
  const entries = [...zip.entries.keys()].map((name) => ({ name, data: zip.read(name) }));
  entries.push({ name: 'Pictures/a.png', data: PNG });
  const input = path.join(work, 'with-media.odt');
  await writeFile(input, buildZip(entries));

  const outDir = path.join(work, 'out');
  const conversion = await convertLegacy({ inputPath: input, format: 'odt', outDir });
  await materializeConversion({ conversion, outDir });
  const manifest = await readYamlFile(path.join(outDir, 'assets', 'manifest.yaml'));
  const registry = await registryFromManifest({ workdir: outDir, manifest });
  assert.equal(registry.images.length, 1, 'non-vacuity: the crafted media asset is a registry entry');

  const { launched, result } = await triageAll(registry, tableVision());
  assert.equal(launched.length, 1);
  assert.equal(result.summary.byClass.table, 1);
  assert.equal(result.workitem, null, 'a confident answer needs no review');
  const [image] = registry.images;
  assert.equal(image.classification, 'table');
  assert.equal(image.action, 'converted');
  assert.equal(image.verification.status, 'classified');
});
