// tests/asset-registry-corpus.test.mjs — registry capability table and non-vacuity over the corpus.
//
// Proves, per committed format, what media the conversion can actually produce and
// that normalization is never vacuous: the entry count always equals the manifest
// asset count (0 only when the manifest has none), then dangling and missing are 0.
// OOXML corpus rows need nop-cli and are scoped to OFFICE_REAL_STACK=1; OOXML
// extraction itself is proven offline with a crafted ZIP + the fake engine, ODF
// with a crafted `Pictures/` entry, and the pptx fixture pins exactly one media
// entry. The last test is the post-S4 markdown assertion (every surviving ref
// resolves, no removed asset-ref survives, discarded equals the removed entries).

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { load as parseYaml } from 'js-yaml';

import { createOfficeEngine } from '../src/core/office-engine.mjs';
import { convertOffice } from '../src/core/office-convert.mjs';
import { convertLegacy } from '../src/core/legacy-convert.mjs';
import { materializeConversion } from '../src/core/conversion-workdir.mjs';
import { initialState, markDone, writeState } from '../src/core/state.mjs';
import { readYamlFile, writeYamlFile } from '../src/config.mjs';
import {
  registryFromManifest,
  resolveRef,
  scanAssetRefs,
  validateRegistry,
} from '../src/core/asset-registry.mjs';
import { extractOfficeAssets } from '../src/core/office-assets.mjs';
import { writeManifest } from '../src/core/office-manifest.mjs';
import { openZip } from '../src/core/zip-reader.mjs';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { buildZip } from './helpers/build-zip.mjs';
import { readManifest } from './corpus/office/fetch.mjs';

const CORPUS = path.join(import.meta.dirname, 'corpus', 'office');
const FIXTURES = path.join(CORPUS, 'fixtures');
const ENABLED = process.env.OFFICE_REAL_STACK === '1';
const FAKE_ENGINE = path.join(import.meta.dirname, 'fixtures', 'fake-nop-cli.sh');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const ENGINE_CONFIG = {
  command: FAKE_ENGINE,
  'min-version': '2.0',
  'timeout-ms': 5000,
  'kill-grace-ms': 150,
  'max-input-bytes': 1 << 20,
  'max-output-bytes': 1 << 20,
  'max-stdio-bytes': 65536,
};
const MEDIA_PREFIX = { docx: 'word/media/', pptx: 'ppt/media/', xlsx: 'xl/media/' };
const DOCUMENT_PART = { docx: 'word/document.xml', pptx: 'ppt/slides/slide1.xml', xlsx: 'xl/workbook.xml' };

/**
 * Per-format capability table: the media the committed fixture really produces
 * (a number), or `null` for a row that publishes no assets, plus the code
 * evidence for the claim. `capability` is a closed label.
 */
const CAPABILITY = Object.freeze([
  { format: 'docx', expectedMedia: 0, capability: 'ooxml-media-part', evidence: 'office-assets.mjs extractOfficeAssets(word/media); crafted ZIP + fake engine below' },
  { format: 'pptx', expectedMedia: 1, capability: 'ooxml-media-part', evidence: 'office-assets.mjs extractOfficeAssets(ppt/media); committed crop-to-0.pptx has exactly 1 media entry' },
  { format: 'xlsx', expectedMedia: 0, capability: 'ooxml-media-part', evidence: 'office-assets.mjs extractOfficeAssets(xl/media); crafted ZIP + fake engine below' },
  { format: 'doc', expectedMedia: 0, capability: 'no-media-by-design', evidence: 'legacy-convert.mjs doc adapter: word-extractor getBody() only, no media API is read' },
  { format: 'xls', expectedMedia: 0, capability: 'no-media-by-design', evidence: 'legacy-convert.mjs xls adapter: xlsx sheet_to_json only, no media API is read' },
  { format: 'ppt', expectedMedia: 0, capability: 'no-media-by-design', evidence: 'legacy-convert.mjs ppt adapter: ppt-to-text to_text only, no media API is read' },
  { format: 'odt', expectedMedia: 0, capability: 'odf-pictures', evidence: 'legacy-convert.mjs extractOdfPictures(Pictures/); crafted Pictures/ proof below' },
  { format: 'ods', expectedMedia: 0, capability: 'odf-pictures', evidence: 'legacy-convert.mjs extractOdfPictures(Pictures/); crafted Pictures/ proof below' },
  { format: 'odp', expectedMedia: 0, capability: 'odf-pictures', evidence: 'legacy-convert.mjs extractOdfPictures(Pictures/); crafted Pictures/ proof below' },
  { format: 'rtf', expectedMedia: 0, capability: 'parser-exposes-no-media', evidence: 'rtf has no Pictures/ container prefix and officeparser image nodes are dropped by renderNodes' },
  { format: 'html', expectedMedia: null, capability: 'refused', evidence: 'source adapter refuses html (unsupported-format)' },
  { format: 'md', expectedMedia: null, capability: 'refused', evidence: 'conversion-corpus records md refused; the identity adapter writes no media/' },
]);

/** One row per committed fixture, matching conversion-corpus.test.mjs. */
const ROWS = Object.freeze([
  { format: 'docx', id: 'requirements', family: 'ooxml' },
  { format: 'pptx', id: 'crop-to-0', family: 'ooxml' },
  { format: 'xlsx', id: 'nop-file-orm', family: 'ooxml' },
  { format: 'doc', id: '47304', family: 'legacy' },
  { format: 'xls', id: '48325', family: 'legacy' },
  { format: 'ppt', id: 'text-shapes', family: 'legacy' },
  { format: 'odt', id: 'character-styles', family: 'legacy' },
  { format: 'ods', id: 'test-spreadsheet', family: 'legacy' },
  { format: 'odp', id: 'test-presentation', family: 'legacy' },
  { format: 'rtf', id: 'tracked-changes', family: 'legacy' },
  { format: 'html', id: 'flex-layout', family: 'refused' },
  { format: 'md', id: 'custom-dsl', family: 'refused' },
]);

const rowKey = (row) => `${row.format}/${row.id}`;

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'asset-registry-corpus-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Map `<format>/<id>` to the committed fixture path from corpus.yaml. */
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

/**
 * The one non-vacuity assertion: the registry entry count equals the manifest
 * asset count, and a non-empty manifest can never normalize to zero entries.
 */
function assertNonVacuous({ label, entries, manifestAssetCount }) {
  if (manifestAssetCount > 0) assert.ok(entries > 0, `${label}: non-vacuous (manifest has ${manifestAssetCount} assets)`);
  assert.equal(entries, manifestAssetCount, `${label}: registry entries equal manifest assets`);
}

async function canonicalRegistry(workdir) {
  const manifest = await readYamlFile(path.join(workdir, 'assets', 'manifest.yaml'));
  const registry = await registryFromManifest({ workdir, manifest });
  const fullMd = await readFile(path.join(workdir, 'conversion', 'full.md'), 'utf8');
  const { stats, problems } = await validateRegistry(registry, { workdir, fullMd });
  return { manifest, registry, stats, problems };
}

// --- capability table -----------------------------------------------------

test('the capability table covers every committed format with code evidence', async () => {
  const fixtures = await fixtureIndex();
  assert.deepEqual(CAPABILITY.map((row) => row.format).sort(), [...fixtures.keys()].map((key) => key.split('/')[0]).sort());
  const capabilities = new Set(CAPABILITY.map((row) => row.capability));
  assert.deepEqual([...capabilities].sort(), ['no-media-by-design', 'odf-pictures', 'ooxml-media-part', 'parser-exposes-no-media', 'refused']);
  const byFormat = new Map(CAPABILITY.map((row) => [row.format, row]));
  assert.equal(byFormat.get('pptx').expectedMedia, 1, 'pptx/crop-to-0 exactly 1');
  assert.equal(byFormat.get('rtf').expectedMedia, 0, 'RTF at its actual extracted count today');
  for (const format of ['doc', 'xls', 'ppt']) assert.equal(byFormat.get(format).capability, 'no-media-by-design', format);
  for (const row of CAPABILITY) assert.ok(row.evidence.length > 20, `${row.format}: evidence is concrete code evidence`);
});

test('an implementation emitting no entries fails the non-vacuity assertion', () => {
  assert.throws(() => assertNonVacuous({ label: 'synthetic', entries: 0, manifestAssetCount: 2 }), /non-vacuous/);
  assert.doesNotThrow(() => assertNonVacuous({ label: 'empty manifest', entries: 0, manifestAssetCount: 0 }));
});

// --- per committed fixture ------------------------------------------------

for (const row of ROWS) {
  test(`row ${rowKey(row)}: registry is non-vacuous and clean`, {
    skip: row.family === 'ooxml' && !ENABLED ? 'needs-nop-cli (OFFICE_REAL_STACK=1) - scoped OOXML row' : false,
  }, async (t) => {
    const capability = CAPABILITY.find((item) => item.format === row.format);
    const inputPath = (await fixtureIndex()).get(rowKey(row));
    const work = await makeWorkdir(t);

    if (row.family === 'refused') {
      await assert.rejects(
        convertLegacy({ inputPath, format: row.format, outDir: path.join(work, 'out') }),
        (error) => error.code === 'unsupported-format',
      );
      t.diagnostic(`${rowKey(row)}: refused(unsupported-format) - scoped, capability "${capability.capability}"`);
      return;
    }

    let outDir;
    if (row.family === 'ooxml') {
      const engine = createOfficeEngine({ config: { command: process.env.NOP_CLI || 'nop-cli' } });
      outDir = path.join(work, 'out');
      const conversion = await convertOffice({ engine, inputPath, format: row.format, outDir });
      await materializeConversion({ conversion, outDir });
    } else {
      outDir = path.join(work, 'out');
      const conversion = await convertLegacy({ inputPath, format: row.format, outDir });
      await materializeConversion({ conversion, outDir });
    }

    const { manifest, registry, stats, problems } = await canonicalRegistry(outDir);
    // Non-vacuity first, then the cleanliness counts.
    assertNonVacuous({ label: rowKey(row), entries: registry.images.length, manifestAssetCount: manifest.assets.length });
    assert.equal(stats.dangling, 0, `${rowKey(row)}: no dangling reference`);
    assert.equal(stats.missing, 0, `${rowKey(row)}: no missing file`);
    assert.deepEqual(problems, [], rowKey(row));
    if (row.family === 'legacy') {
      assert.equal(manifest.assets.length, capability.expectedMedia, `${rowKey(row)}: capability media count`);
    }
    t.diagnostic(`${rowKey(row)}: ${registry.images.length} entr(y/ies), dangling 0, missing 0, capability "${capability.capability}"`);
  });
}

// --- offline capability proofs -------------------------------------------

test('OOXML extraction: a crafted ZIP through the fake engine normalizes non-vacuously', async (t) => {
  for (const format of ['docx', 'pptx', 'xlsx']) {
    const work = await makeWorkdir(t);
    const source = path.join(work, `source.${format}`);
    await writeFile(source, buildZip([
      { name: DOCUMENT_PART[format], data: '<document/>' },
      { name: `${MEDIA_PREFIX[format]}pic.png`, data: PNG },
    ]));
    const engine = createOfficeEngine({ config: ENGINE_CONFIG, env: { FAKE_MODE: 'no-refs' } });
    const outDir = path.join(work, 'out');
    const conversion = await convertOffice({ engine, inputPath: source, format, outDir });
    await materializeConversion({ conversion, outDir });

    const { manifest, registry, stats, problems } = await canonicalRegistry(outDir);
    assertNonVacuous({ label: format, entries: registry.images.length, manifestAssetCount: manifest.assets.length });
    assert.equal(registry.images.length, 1, `${format}: the crafted media entry is an entry`);
    assert.equal(registry.images[0].origin, `${MEDIA_PREFIX[format]}pic.png`);
    assert.equal(stats.dangling, 0);
    assert.equal(stats.missing, 0);
    assert.deepEqual(problems, []);
  }
});

test('the committed pptx fixture has exactly one media entry', async (t) => {
  const work = await makeWorkdir(t);
  const extracted = await extractOfficeAssets({
    sourcePath: path.join(FIXTURES, 'pptx', 'crop-to-0.pptx'),
    format: 'pptx',
    stagingDir: path.join(work, 'media'),
  });
  assert.equal(extracted.sourceMedia, 1);
});

test('ODF extraction: a crafted Pictures/ entry normalizes non-vacuously for odt/ods/odp', async (t) => {
  for (const format of ['odt', 'ods', 'odp']) {
    const work = await makeWorkdir(t);
    const fixture = (await fixtureIndex()).get(`${format}/${{ odt: 'character-styles', ods: 'test-spreadsheet', odp: 'test-presentation' }[format]}`);
    const zip = openZip(await readFile(fixture));
    const entries = [...zip.entries.keys()].map((name) => ({ name, data: zip.read(name) }));
    entries.push({ name: 'Pictures/a.png', data: PNG });
    const input = path.join(work, `with-media.${format}`);
    await writeFile(input, buildZip(entries));

    const outDir = path.join(work, 'out');
    const conversion = await convertLegacy({ inputPath: input, format, outDir });
    await materializeConversion({ conversion, outDir });
    const { manifest, registry, stats, problems } = await canonicalRegistry(outDir);
    assertNonVacuous({ label: format, entries: registry.images.length, manifestAssetCount: manifest.assets.length });
    assert.equal(registry.images.length, 1, `${format}: the crafted Pictures entry is an entry`);
    assert.equal(stats.dangling, 0);
    assert.equal(stats.missing, 0);
    assert.deepEqual(problems, []);
  }
});

// --- post-S4 markdown assertion -------------------------------------------

const PNG_A = Buffer.concat([PNG, Buffer.from('a')]);
const PNG_B = Buffer.concat([PNG, Buffer.from('b')]);
const PNG_C = Buffer.concat([PNG, Buffer.from('c')]);

function makeVision(log) {
  const byContext = { 'TABLE-CONTEXT': 'table', 'PHOTO-CONTEXT': 'photo', 'LOGO-CONTEXT': 'logo' };
  return {
    adapter: 'fake',
    async complete(call) {
      if (call.system.includes('transcription')) {
        log.push('convert');
        return { text: '<table><tbody><tr><td>cell</td></tr></tbody></table>', usage: null };
      }
      log.push('classify');
      const token = Object.keys(byContext).find((key) => call.userData.includes(key));
      const classification = byContext[token] || 'photo';
      return { text: `classification: ${classification}\nconfidence: 0.9\nrationale: ${classification}`, usage: null };
    },
  };
}

async function makeNativeWorkdir(t) {
  const log = [];
  const ctx = await makeCtx({
    providers: { ...fakeProviders(), vision: makeVision(log) },
    config: {
      models: { classifier: {}, arbiter: {} },
      images: {},
      pipeline: { split: { 'max-level': 5 }, naming: { enabled: false } },
    },
    input: 'sample.docx',
  });
  ctx.sourceFormat = 'docx';
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  await mkdir(path.join(ctx.outDir, 'assets'), { recursive: true });
  await mkdir(path.join(ctx.outDir, 'media'), { recursive: true });
  const filler = 'filler '.repeat(60); // keeps each 300-char context window local to its ref
  const markdown = [
    '# Doc', '',
    'TABLE-CONTEXT', '![t](media/a.png)', '', filler, '',
    'PHOTO-CONTEXT', '![p](media/b.png)', '', filler, '',
    'LOGO-CONTEXT', '![l](media/c.png)', '',
    'End.', '',
  ].join('\n');
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'), markdown, 'utf8');
  await writeFile(
    path.join(ctx.outDir, 'conversion', 'meta.yaml'),
    `format: docx\ntarget: md\nconverter: {engine: fake, version: "1", argvTemplate: []}\nsource: {name: sample.docx, sha256: ${'a'.repeat(64)}}\nsummary: {sourceMedia: 3, engineMedia: 0, extracted: 3, referenced: 3, unreferenced: 0, totalRefs: 3}\nhtml: false\n`,
    'utf8',
  );
  const records = [];
  for (const [name, bytes] of [['a.png', PNG_A], ['b.png', PNG_B], ['c.png', PNG_C]]) {
    await writeFile(path.join(ctx.outDir, 'media', name), bytes);
    records.push({ name, origin: `archive/${name}`, bytes: bytes.length, sha256: sha256(bytes), refs: 1 });
  }
  await writeManifest({
    outDir: ctx.outDir,
    format: 'docx',
    target: 'md',
    converter: { engine: 'fake', version: '1', argvTemplate: [] },
    source: { name: 'sample.docx', sha256: 'a'.repeat(64) },
    assets: records,
    summary: { sourceMedia: 3, engineMedia: 0, extracted: 3, referenced: 3, unreferenced: 0, totalRefs: 3 },
  });
  const state = initialState({ target: 'doc', source: 'sample.docx' });
  state['source-format'] = 'docx';
  for (const stage of ['S0-structure-source', 'S1-classify', 'S2-convert', 'S3-split']) markDone(state, stage);
  await writeState(ctx.outDir, state);
  return { ctx, log };
}

test('post-S4: every surviving ref resolves, no removed asset-ref survives, discarded equals removed', async (t) => {
  const { ctx } = await makeNativeWorkdir(t);
  const { run: s4 } = await import('../src/core/stages/s4-images.mjs');

  await s4(ctx);

  const markdown = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');
  const registry = await readYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'));
  const { refs, unsupported } = scanAssetRefs(markdown);
  assert.deepEqual(unsupported, []);
  assert.ok(refs.size > 0, 'the fixture leaves refs to check');
  for (const ref of refs.keys()) {
    assert.ok(resolveRef(ref, registry), `surviving ref resolves: ${ref}`);
  }
  const removed = registry.images.filter((image) => image.action === 'removed');
  assert.equal(removed.length, 1);
  assert.deepEqual(registry.discarded.map((item) => item.assetId).sort(), removed.map((image) => image.assetId).sort());
  for (const item of registry.discarded) {
    const entry = registry.images.find((image) => image.assetId === item.assetId);
    assert.ok(entry['asset-ref'], 'the removed entry keeps its asset for traceability');
    assert.equal(markdown.includes(entry['asset-ref']), false, `removed asset-ref not in markdown: ${entry['asset-ref']}`);
  }
  assert.equal(registry.stats.disposition.discarded, registry.discarded.length, 'disposition.discarded is the count of the array');
  assert.equal(registry.stats.dangling, 0);
});
