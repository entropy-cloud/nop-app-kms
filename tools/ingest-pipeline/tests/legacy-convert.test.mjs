// tests/legacy-convert.test.mjs — legacy/ODF conversion contract and behavior.
//
// Phase 2 covers the contract constants and the input/refusal boundary; the
// adapter behavior tests below the marker drive the committed corpus fixtures.
// Every source is either a committed corpus fixture or crafted in a temporary
// directory; nothing here invokes nop-cli, Java or the network.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { load as parseYaml } from 'js-yaml';

import { OFFICE_ENGINE_DEFAULTS } from '../src/config.mjs';
import { FORMATS, OFFICE_MEDIA_PREFIXES } from '../src/core/office-manifest.mjs';
import {
  LEGACY_CONVERT_ERROR_CODES,
  LEGACY_CONVERT_OUTPUT,
  LEGACY_FORMATS,
  LegacyConvertError,
  convertLegacy,
} from '../src/core/legacy-convert.mjs';
import { openZip } from '../src/core/zip-reader.mjs';
import { buildZip } from './helpers/build-zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'corpus', 'office', 'fixtures');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const fixture = (...segments) => path.join(FIXTURES, ...segments);

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'legacy-convert-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const legacyError = (code, detail) => (error) => {
  assert.ok(error instanceof LegacyConvertError, `expected LegacyConvertError, got ${error?.name}: ${error?.message}`);
  assert.equal(error.code, code);
  if (detail !== undefined) assert.equal(error.detail, detail);
  return true;
};

async function writeInput(dir, name, bytes = 'legacy bytes\n') {
  const file = path.join(dir, name);
  await writeFile(file, bytes);
  return file;
}

// --- contract constants ---------------------------------------------------

test('the legacy format set is closed and every entry is a manifest format', () => {
  assert.deepEqual(LEGACY_FORMATS, ['doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf']);
  for (const format of LEGACY_FORMATS) assert.ok(FORMATS.includes(format), format);
  for (const format of ['doc', 'xls', 'ppt', 'rtf']) assert.equal(OFFICE_MEDIA_PREFIXES[format], undefined);
  for (const format of ['odt', 'ods', 'odp']) assert.equal(OFFICE_MEDIA_PREFIXES[format], 'Pictures/');
});

test('the legacy error vocabulary is the closed set from the contract', () => {
  assert.deepEqual(LEGACY_CONVERT_ERROR_CODES, [
    'unsupported-format',
    'parse-failed',
    'empty-output',
    'asset-unsafe',
    'asset-too-large',
    'archive-invalid',
    'asset-missing',
    'manifest-invalid',
    'output-invalid',
    'input-invalid',
  ]);
  const error = new LegacyConvertError('parse-failed', 'boom', { detail: 'library' });
  assert.equal(error.name, 'LegacyConvertError');
  assert.equal(error.code, 'parse-failed');
  assert.equal(error.detail, 'library');
  assert.ok(error instanceof Error);
});

test('the legacy output layout is the WI4 contract', () => {
  assert.deepEqual(LEGACY_CONVERT_OUTPUT, { output: 'out.md', mediaDir: 'media', manifest: 'assets/manifest.yaml' });
});

test('the default input ceiling comes from the shipped engine defaults', () => {
  assert.equal(OFFICE_ENGINE_DEFAULTS['max-input-bytes'], 134217728);
});

// --- input boundary -------------------------------------------------------

test('every input check raises input-invalid with its own detail', async (t) => {
  const dir = await makeWorkdir(t);
  const outDir = path.join(dir, 'out');
  const cases = [];

  cases.push(['missing', { inputPath: path.join(dir, 'nope.doc'), format: 'doc', outDir }]);

  const target = await writeInput(dir, 'target.doc');
  const link = path.join(dir, 'link.doc');
  await symlink(target, link);
  cases.push(['symlink', { inputPath: link, format: 'doc', outDir }]);

  const subdir = path.join(dir, 'dir.doc');
  await mkdir(subdir);
  cases.push(['not-a-file', { inputPath: subdir, format: 'doc', outDir }]);

  cases.push(['empty', { inputPath: await writeInput(dir, 'empty.doc', ''), format: 'doc', outDir }]);

  cases.push(['too-large', { inputPath: await writeInput(dir, 'large.doc', 'x'.repeat(100)), format: 'doc', outDir, maxInputBytes: 10 }]);

  cases.push(['extension', { inputPath: await writeInput(dir, 'wrong.xls'), format: 'doc', outDir }]);

  cases.push(['missing', { format: 'doc', outDir }]);

  for (const [detail, params] of cases) {
    await assert.rejects(convertLegacy(params), legacyError('input-invalid', detail), detail);
  }
});

// --- dispatch and target boundary ----------------------------------------

test('a format outside the legacy set is unsupported-format', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir, 'page.html', '<p>hi</p>\n');
  await assert.rejects(
    convertLegacy({ inputPath: input, format: 'html', outDir: path.join(dir, 'out') }),
    legacyError('unsupported-format', 'format'),
  );
});

test('a non-markdown target and a missing outDir are output-invalid', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir, 'sample.doc');
  await assert.rejects(
    convertLegacy({ inputPath: input, format: 'doc', target: 'shtml', outDir: path.join(dir, 'out') }),
    legacyError('output-invalid', 'target'),
  );
  await assert.rejects(convertLegacy({ inputPath: input, format: 'doc' }), legacyError('output-invalid', 'out-dir'));
});

test('an aborted signal stops before parsing', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir, 'sample.doc');
  await assert.rejects(
    convertLegacy({ inputPath: input, format: 'doc', outDir: path.join(dir, 'out'), signal: AbortSignal.abort() }),
    (error) => error.name === 'AbortError',
  );
});

// --- adapter behavior (Phase 3) ------------------------------------------

const ADAPTER_CASES = [
  { format: 'doc', fixture: 'doc/47304.doc', engine: 'word-extractor', marker: /Just/ },
  { format: 'xls', fixture: 'xls/48325.xls', engine: 'xlsx', marker: /^# Sheet0$/m },
  { format: 'ppt', fixture: 'ppt/text-shapes.ppt', engine: 'ppt-to-text', marker: /^## Slide 1$/m },
  { format: 'odt', fixture: 'odt/character-styles.odt', engine: 'officeparser', marker: /Character Attributes/ },
  { format: 'ods', fixture: 'ods/test-spreadsheet.ods', engine: 'officeparser', marker: /^# Sheet1$/m },
  { format: 'odp', fixture: 'odp/test-presentation.odp', engine: 'officeparser', marker: /^## Slide 1$/m },
  { format: 'rtf', fixture: 'rtf/tracked-changes.rtf', engine: 'officeparser', marker: /^# Tracked changes$/m },
];

for (const item of ADAPTER_CASES) {
  test(`the ${item.format} adapter converts its committed fixture deterministically`, async (t) => {
    const work = await makeWorkdir(t);
    const outDir = path.join(work, 'out');
    const inputPath = fixture(item.fixture);
    const result = await convertLegacy({ inputPath, format: item.format, outDir });

    const text = await readFile(result.outputPath, 'utf8');
    assert.match(text, item.marker);
    assert.equal(result.provenance.engine, item.engine);
    assert.match(result.provenance.engineVersion, /^\d+\.\d+\.\d+/);
    assert.equal(result.provenance.format, item.format);
    assert.equal(result.provenance.target, 'md');
    assert.deepEqual(result.provenance.argvTemplate, []);
    assert.equal(result.provenance.sourceSha256, sha256(await readFile(inputPath)));

    const manifestText = await readFile(result.manifestPath, 'utf8');
    assert.equal(result.provenance.manifestSha256, sha256(manifestText));
    const manifest = parseYaml(manifestText);
    assert.deepEqual(Object.keys(manifest), ['version', 'format', 'target', 'converter', 'source', 'assets', 'summary']);
    assert.equal(manifest.version, 1);
    assert.equal(manifest.format, item.format);
    assert.equal(manifest.target, 'md');
    assert.deepEqual(manifest.converter, { engine: item.engine, version: result.provenance.engineVersion, argvTemplate: [] });
    assert.deepEqual(manifest.source, { name: path.basename(inputPath), sha256: result.provenance.sourceSha256 });
    assert.deepEqual(manifest.assets, []);
    assert.deepEqual(Object.keys(manifest.summary), ['sourceMedia', 'engineMedia', 'extracted', 'referenced', 'unreferenced', 'totalRefs']);
    const { skippedAssets, ...manifestSummary } = result.summary;
    assert.equal(skippedAssets, 0);
    assert.deepEqual(manifest.summary, manifestSummary);
    assert.deepEqual(result.assets, [], 'the library exposes no images');
    assert.deepEqual(await readdir(result.mediaDir), []);

    const second = await convertLegacy({ inputPath, format: item.format, outDir: path.join(work, 'out-2') });
    assert.equal(await readFile(second.outputPath, 'utf8'), text, 'out.md is deterministic');
    assert.equal(await readFile(second.manifestPath, 'utf8'), manifestText, 'the manifest is deterministic');
    assert.deepEqual((await readdir(outDir)).sort(), ['assets', 'media', 'out.md']);
  });
}

test('a malformed input refuses with the documented code and publishes nothing', async (t) => {
  const work = await makeWorkdir(t);
  // ODF containers are opened by the shared ZIP reader first; everything else
  // fails inside its parser.
  for (const [format, code] of [
    ['doc', 'parse-failed'],
    ['xls', 'parse-failed'],
    ['ppt', 'parse-failed'],
    ['odt', 'archive-invalid'],
    ['ods', 'archive-invalid'],
    ['odp', 'archive-invalid'],
    ['rtf', 'parse-failed'],
  ]) {
    const input = path.join(work, `bad.${format}`);
    await writeFile(input, 'not a document at all\n');
    const outDir = path.join(work, `out-${format}`);
    await assert.rejects(convertLegacy({ inputPath: input, format, outDir }), (error) => {
      assert.ok(error instanceof LegacyConvertError, `${format}: expected LegacyConvertError, got ${error?.name}`);
      assert.equal(error.code, code, format);
      return true;
    }, format);
    assert.equal(await readdir(outDir).catch(() => null), null, `${format}: a refusal leaves no output`);
  }
});

test('a valid but text-empty document is empty-output', async (t) => {
  const work = await makeWorkdir(t);
  const input = path.join(work, 'empty.rtf');
  await writeFile(input, '{\\rtf1}\n');
  await assert.rejects(
    convertLegacy({ inputPath: input, format: 'rtf', outDir: path.join(work, 'out') }),
    legacyError('empty-output', 'empty'),
  );
});

test('formats outside the legacy set are refused in a table', async (t) => {
  const work = await makeWorkdir(t);
  // Phase 1 decided support for all seven legacy formats, so the refusal table
  // carries the formats this entry does not own (the raiser is still proven).
  for (const format of ['html', 'md', 'pdf', 'docx', 'txt']) {
    const input = path.join(work, `sample.${format}`);
    await writeFile(input, 'x\n');
    await assert.rejects(
      convertLegacy({ inputPath: input, format, outDir: path.join(work, `out-${format}`) }),
      legacyError('unsupported-format', 'format'),
      format,
    );
  }
});

test('ODF Pictures entries are extracted, non-media entries are skipped and counted', async (t) => {
  const work = await makeWorkdir(t);
  const source = await readFile(fixture('odt/character-styles.odt'));
  const zip = openZip(source);
  const entries = [...zip.entries.keys()].map((name) => ({ name, data: zip.read(name) }));
  entries.push({ name: 'Pictures/a.png', data: 'png-bytes' });
  entries.push({ name: 'Pictures/shape.svm', data: 'svm-bytes' });
  const input = path.join(work, 'with-media.odt');
  await writeFile(input, buildZip(entries));

  const result = await convertLegacy({ inputPath: input, format: 'odt', outDir: path.join(work, 'out') });

  assert.equal(result.summary.sourceMedia, 1);
  assert.equal(result.summary.extracted, 1);
  assert.equal(result.summary.skippedAssets, 1);
  assert.deepEqual(await readdir(result.mediaDir), ['a.png']);
  const manifest = parseYaml(await readFile(result.manifestPath, 'utf8'));
  assert.deepEqual(manifest.assets.map((asset) => [asset.name, asset.origin, asset.status]), [['a.png', 'Pictures/a.png', 'unreferenced']]);
  assert.equal(manifest.summary.skippedAssets, undefined, 'the committed manifest keeps the WI4 v1 shape');
});

test('an unsafe ODF Pictures entry is asset-unsafe', async (t) => {
  const work = await makeWorkdir(t);
  const source = await readFile(fixture('odt/character-styles.odt'));
  const zip = openZip(source);
  const entries = [...zip.entries.keys()].map((name) => ({ name, data: zip.read(name) }));
  entries.push({ name: 'Pictures/../evil.png', data: 'evil' });
  const input = path.join(work, 'unsafe.odt');
  await writeFile(input, buildZip(entries));
  await assert.rejects(
    convertLegacy({ inputPath: input, format: 'odt', outDir: path.join(work, 'out') }),
    legacyError('asset-unsafe', 'entry-name'),
  );
});

test('a pre-existing destination is output-invalid and never overwritten', async (t) => {
  const work = await makeWorkdir(t);
  const outDir = path.join(work, 'out');
  await mkdir(outDir);
  await writeFile(path.join(outDir, 'out.md'), 'keep me\n');
  await assert.rejects(
    convertLegacy({ inputPath: fixture('doc/47304.doc'), format: 'doc', outDir }),
    legacyError('output-invalid', 'output-destination'),
  );
  assert.equal(await readFile(path.join(outDir, 'out.md'), 'utf8'), 'keep me\n');
});

test('an unreadable input is input-invalid, never a raw fs error', async (t) => {
  const work = await makeWorkdir(t);
  const input = path.join(work, 'locked.doc');
  await copyFile(fixture('doc/47304.doc'), input);
  await chmod(input, 0o000);
  await assert.rejects(
    convertLegacy({ inputPath: input, format: 'doc', outDir: path.join(work, 'out') }),
    legacyError('input-invalid', 'unreadable'),
  );
});
