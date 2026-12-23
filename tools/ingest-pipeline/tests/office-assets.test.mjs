// tests/office-assets.test.mjs — OOXML media extraction against crafted packages.
//
// Every source is built in memory by the shared build-zip helper (plus one
// committed pptx fixture); nothing here invokes nop-cli, Java or the network.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  OfficeConvertError,
  OFFICE_MEDIA_EXTENSIONS,
  extractOfficeAssets,
} from '../src/core/office-assets.mjs';
import { ZIP_LIMITS } from '../src/core/zip-reader.mjs';
import { buildZip, centralOffset } from './helpers/build-zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'office-assets-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writePackage(dir, format, entries) {
  const file = path.join(dir, `input.${format}`);
  await writeFile(file, buildZip(entries));
  return file;
}

const convertError = (code, detail) => (error) => {
  assert.ok(error instanceof OfficeConvertError, `expected OfficeConvertError, got ${error?.name}: ${error?.message}`);
  assert.equal(error.code, code);
  assert.ok(!error.message.includes('.office-convert-'), 'message must not leak a staging path');
  if (detail !== undefined) assert.equal(error.detail, detail);
  return true;
};

test('docx: word/media entries are extracted with origin, bytes and sha256 sorted by name', async (t) => {
  const dir = await makeWorkdir(t);
  const source = await writePackage(dir, 'docx', [
    { name: 'word/document.xml', data: '<w:document/>' },
    { name: 'word/media/zeta.png', data: 'zeta-bytes' },
    { name: 'word/media/alpha.JPG', data: 'alpha-bytes' },
  ]);
  const staging = path.join(dir, 'stage');

  const result = await extractOfficeAssets({ sourcePath: source, format: 'docx', stagingDir: staging });

  assert.equal(result.sourceMedia, 2);
  assert.deepEqual(result.assets, [
    { name: 'alpha.JPG', origin: 'word/media/alpha.JPG', bytes: 11, sha256: sha256('alpha-bytes') },
    { name: 'zeta.png', origin: 'word/media/zeta.png', bytes: 10, sha256: sha256('zeta-bytes') },
  ]);
  assert.deepEqual(await readdir(staging), ['alpha.JPG', 'zeta.png']);
  assert.equal(await readFile(path.join(staging, 'zeta.png'), 'utf8'), 'zeta-bytes');
});

test('pptx and xlsx read their own media prefixes', async (t) => {
  const dir = await makeWorkdir(t);
  for (const [format, prefix] of [['pptx', 'ppt/media/'], ['xlsx', 'xl/media/']]) {
    const source = await writePackage(dir, format, [
      { name: `${format === 'pptx' ? 'ppt/slides/slide1.xml' : 'xl/workbook.xml'}`, data: '<x/>' },
      { name: `${prefix}image1.png`, data: `${format}-image` },
      { name: 'word/media/other.png', data: 'wrong-layout' },
    ]);
    const staging = path.join(dir, `${format}-stage`);

    const result = await extractOfficeAssets({ sourcePath: source, format, stagingDir: staging });

    assert.equal(result.sourceMedia, 1, format);
    assert.deepEqual(result.assets.map((asset) => asset.name), ['image1.png'], format);
    assert.equal(result.assets[0].origin, `${prefix}image1.png`, format);
    assert.deepEqual(await readdir(staging), ['image1.png'], format);
  }
});

test('a nested or traversal name after the prefix is asset-unsafe and writes nothing', async (t) => {
  const dir = await makeWorkdir(t);
  const cases = ['word/media/../evil.png', 'word/media/sub/evil.png', 'word/media//absolute.png', 'word/media/C:\\evil.png'];
  for (const name of cases) {
    const source = await writePackage(dir, 'docx', [{ name, data: 'evil' }]);
    const staging = path.join(dir, `stage-${cases.indexOf(name)}`);
    await assert.rejects(extractOfficeAssets({ sourcePath: source, format: 'docx', stagingDir: staging }), convertError('asset-unsafe'), name);
    await assert.rejects(readFile(path.join(dir, 'evil.png')), /ENOENT/, `${name} escaped`);
    const staged = await readdir(staging).catch(() => []);
    assert.deepEqual(staged, [], `${name} wrote a staging file`);
  }
});

test('case-insensitive duplicate media names are refused', async (t) => {
  const dir = await makeWorkdir(t);
  const source = await writePackage(dir, 'docx', [
    { name: 'word/media/image1.png', data: 'lower' },
    { name: 'word/media/image1.PNG', data: 'upper' },
  ]);
  await assert.rejects(
    extractOfficeAssets({ sourcePath: source, format: 'docx', stagingDir: path.join(dir, 'stage') }),
    convertError('asset-unsafe', 'case-duplicate'),
  );
});

test('an unlisted media extension is refused', async (t) => {
  const dir = await makeWorkdir(t);
  const source = await writePackage(dir, 'docx', [{ name: 'word/media/payload.exe', data: 'MZ' }]);
  await assert.rejects(
    extractOfficeAssets({ sourcePath: source, format: 'docx', stagingDir: path.join(dir, 'stage') }),
    convertError('asset-unsafe', 'media-extension'),
  );
  assert.ok(!OFFICE_MEDIA_EXTENSIONS.includes('.exe'));
});

test('an entry over the ZIP cap is asset-too-large', async (t) => {
  const dir = await makeWorkdir(t);
  const zip = buildZip([{ name: 'word/media/huge.png', data: 'small' }]);
  zip.writeUInt32LE(ZIP_LIMITS.MAX_ENTRY_BYTES + 1, centralOffset(zip) + 24);
  const source = path.join(dir, 'input.docx');
  await writeFile(source, zip);

  await assert.rejects(
    extractOfficeAssets({ sourcePath: source, format: 'docx', stagingDir: path.join(dir, 'stage') }),
    convertError('asset-too-large'),
  );
});

test('a package with no media extracts nothing', async (t) => {
  const dir = await makeWorkdir(t);
  const source = await writePackage(dir, 'docx', [{ name: 'word/document.xml', data: '<w:document/>' }]);
  const result = await extractOfficeAssets({ sourcePath: source, format: 'docx', stagingDir: path.join(dir, 'stage') });
  assert.deepEqual(result, { assets: [], sourceMedia: 0 });
});

test('the committed pptx fixture has one media entry', async (t) => {
  const dir = await makeWorkdir(t);
  const fixture = path.join(HERE, 'corpus', 'office', 'fixtures', 'pptx', 'crop-to-0.pptx');
  const result = await extractOfficeAssets({ sourcePath: fixture, format: 'pptx', stagingDir: path.join(dir, 'stage') });
  assert.equal(result.sourceMedia, 1);
  assert.deepEqual(result.assets.map((asset) => [asset.name, asset.origin]), [['image1.png', 'ppt/media/image1.png']]);
});

test('a bad archive is archive-invalid; encrypted and ZIP64 keep their detail', async (t) => {
  const dir = await makeWorkdir(t);

  const notZip = path.join(dir, 'bad.docx');
  await writeFile(notZip, 'this is not a zip');
  await assert.rejects(
    extractOfficeAssets({ sourcePath: notZip, format: 'docx', stagingDir: path.join(dir, 'stage-1') }),
    convertError('archive-invalid'),
  );

  const encrypted = buildZip([{ name: 'word/media/a.png', data: 'a', flags: 0x1 }]);
  const encryptedPath = path.join(dir, 'encrypted.docx');
  await writeFile(encryptedPath, encrypted);
  await assert.rejects(
    extractOfficeAssets({ sourcePath: encryptedPath, format: 'docx', stagingDir: path.join(dir, 'stage-2') }),
    convertError('archive-invalid', 'zip-encrypted'),
  );

  const zip64 = buildZip([{ name: 'word/media/a.png', data: 'a' }]);
  zip64.writeUInt16LE(0xffff, zip64.length - 22 + 10);
  const zip64Path = path.join(dir, 'zip64.docx');
  await writeFile(zip64Path, zip64);
  await assert.rejects(
    extractOfficeAssets({ sourcePath: zip64Path, format: 'docx', stagingDir: path.join(dir, 'stage-3') }),
    convertError('archive-invalid', 'zip64-unsupported'),
  );
});

test('an unsupported format is refused with its own code', async (t) => {
  const dir = await makeWorkdir(t);
  const source = await writePackage(dir, 'docx', [{ name: 'word/media/a.png', data: 'a' }]);
  await assert.rejects(
    extractOfficeAssets({ sourcePath: source, format: 'pdf', stagingDir: path.join(dir, 'stage') }),
    convertError('manifest-invalid', 'format'),
  );
});
