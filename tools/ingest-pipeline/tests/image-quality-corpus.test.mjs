// tests/image-quality-corpus.test.mjs — the quality gate over the committed corpus.
//
// One row per committed fixture. Each convertible fixture is converted into a
// canonical workdir and run through S4 with fake providers; the written quality
// report must be ok with zero dangling refs and zero undispositioned assets and
// match its pinned per-format row exactly ({refs, assets, byClass, byAction,
// review}). Zero-media fixtures assert the zero row explicitly, and the same
// S4-image-review.yaml also holds triage entries, so only the four quality
// reasons are forbidden there.
//
// The three OOXML rows need nop-cli and are skipped unless OFFICE_REAL_STACK=1;
// html/md are refused by the source adapter (a recorded outcome, not a skip). A
// crafted media workdir with a deliberately unresolved ref proves the audit is
// not vacuous, both directly and through the S4 `dangling-reference` throw.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { convertLegacy } from '../src/core/legacy-convert.mjs';
import { materializeConversion } from '../src/core/conversion-workdir.mjs';
import { createOfficeEngine } from '../src/core/office-engine.mjs';
import { convertOffice } from '../src/core/office-convert.mjs';
import { initialState, markDone, writeState } from '../src/core/state.mjs';
import { readYamlFile, writeYamlFile } from '../src/config.mjs';
import { assetIdFromSha256, finalizeRegistry } from '../src/core/asset-registry.mjs';
import { QUALITY_REASONS, auditImages, qualityQueueEntries } from '../src/core/image-quality.mjs';
import { run as s4 } from '../src/core/stages/s4-images.mjs';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { readManifest } from './corpus/office/fetch.mjs';

const CORPUS = path.join(import.meta.dirname, 'corpus', 'office');
const FIXTURES = path.join(CORPUS, 'fixtures');
const ENABLED = process.env.OFFICE_REAL_STACK === '1';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** One row per committed fixture (same set as the conversion/registry corpus suites). */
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

const ZERO = Object.freeze({
  refs: 0,
  assets: 0,
  byClass: {},
  byAction: { converted: 0, kept: 0, removed: 0, review: 0 },
  review: 0,
});

/**
 * The pinned per-format table. Every review count is one explicit number; a
 * zero-media fixture asserts ZERO instead of omitting the row.
 *
 * pptx/crop-to-0 carries one media entry referenced three times (WI4 real-smoke:
 * 1 media / 3 refs); S4 keeps it as a photo, so the surviving unique ref is 1.
 * html/md have no workdir: the row pins the source-adapter refusal instead.
 */
const EXPECTED = Object.freeze({
  docx: ZERO,
  pptx: { refs: 1, assets: 1, byClass: { photo: 1 }, byAction: { converted: 0, kept: 1, removed: 0, review: 0 }, review: 0 },
  xlsx: ZERO,
  doc: ZERO,
  xls: ZERO,
  ppt: ZERO,
  odt: ZERO,
  ods: ZERO,
  odp: ZERO,
  rtf: ZERO,
  html: null,
  md: null,
});

/** Deterministic fake vision: every launched asset is a confident photo (kept). */
const photoVision = Object.freeze({
  adapter: 'fake',
  async complete(call) {
    assert.ok(call.system.includes('image classifier'), `unexpected vision call: ${call.system}`);
    return { text: 'classification: photo\nconfidence: 0.9\nrationale: corpus photo', usage: null };
  },
});

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'image-quality-corpus-'));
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

/** The S4 context: a temp workdir plus the S0-S3 state a converted source reaches S4 with. */
async function makeStageCtx({ format, input }) {
  const ctx = await makeCtx({
    providers: { ...fakeProviders(), vision: photoVision },
    config: {
      models: { classifier: {}, arbiter: {} },
      images: {},
      pipeline: { split: { 'max-level': 5 }, naming: { enabled: false } },
    },
    input,
  });
  ctx.sourceFormat = format;
  const state = initialState({ target: 'doc', source: input });
  state['source-format'] = format;
  for (const stage of ['S0-structure-source', 'S1-classify', 'S2-convert', 'S3-split']) markDone(state, stage);
  await writeState(ctx.outDir, state);
  return ctx;
}

/** Run S4 and return the projected pinned row plus the raw report. */
async function runS4(ctx) {
  await s4(ctx);
  const report = await readYamlFile(path.join(ctx.outDir, 'images', 'quality-report.yaml'));
  const metrics = report.metrics;
  return {
    report,
    row: {
      refs: report.refs.total,
      assets: report.assets.total,
      byClass: metrics.byClass,
      byAction: {
        converted: metrics.converted,
        kept: metrics.kept,
        removed: metrics.removed,
        review: metrics.review,
      },
      review: metrics.review,
    },
  };
}

test('the pinned table covers exactly the 12 committed formats', async () => {
  const fixtures = await fixtureIndex();
  assert.deepEqual(Object.keys(EXPECTED).sort(), [...new Set([...fixtures.keys()].map((key) => key.split('/')[0]))].sort());
  assert.equal(ROWS.length, 12);
  assert.equal(new Set(ROWS.map(rowKey)).size, 12);
});

for (const row of ROWS) {
  test(`row ${rowKey(row)}: quality report is clean and matches its pinned row`, {
    skip: row.family === 'ooxml' && !ENABLED ? 'needs-nop-cli (OFFICE_REAL_STACK=1) - scoped OOXML row' : false,
  }, async (t) => {
    const inputPath = (await fixtureIndex()).get(rowKey(row));

    if (row.family === 'refused') {
      await assert.rejects(
        convertLegacy({ inputPath, format: row.format, outDir: path.join(await makeWorkdir(t), 'out') }),
        (error) => error.code === 'unsupported-format',
      );
      assert.equal(EXPECTED[row.format], null, 'a refused format has no quality row');
      t.diagnostic(`${rowKey(row)}: refused(unsupported-format) - no workdir`);
      return;
    }

    const ctx = await makeStageCtx({ format: row.format, input: path.basename(inputPath) });
    const conversion = row.family === 'ooxml'
      ? await convertOffice({
        engine: createOfficeEngine({ config: { command: process.env.NOP_CLI || 'nop-cli' } }),
        inputPath,
        format: row.format,
        outDir: ctx.outDir,
      })
      : await convertLegacy({ inputPath, format: row.format, outDir: ctx.outDir });
    await materializeConversion({ conversion, outDir: ctx.outDir });

    const { report, row: actual } = await runS4(ctx);

    assert.equal(report.ok, true, `${rowKey(row)}: the stage-failure signal is ok`);
    assert.equal(report.refs.dangling, 0, `${rowKey(row)}: zero dangling refs`);
    assert.equal(report.assets.undispositioned, 0, `${rowKey(row)}: zero undispositioned assets`);
    const queuePath = path.join(ctx.outDir, 'workitems', 'S4-image-review.yaml');
    if (existsSync(queuePath)) {
      const queue = await readYamlFile(queuePath);
      const quality = (queue.entries ?? []).filter((entry) => QUALITY_REASONS.includes(entry.reason));
      assert.deepEqual(quality, [], `${rowKey(row)}: no quality entries in the shared queue`);
    }
    assert.deepEqual(actual, EXPECTED[row.format], `${rowKey(row)}: pinned row`);
    t.diagnostic(`${rowKey(row)}: refs ${actual.refs}, assets ${actual.assets}, review ${actual.review}`);
  });
}

// --- crafted non-vacuity proof -------------------------------------------

/** A media-backed registry plus a markdown ref that cannot resolve. */
async function makeCraftedMedia(work) {
  const bytes = PNG;
  await mkdir(path.join(work, 'media'), { recursive: true });
  await writeFile(path.join(work, 'media', 'a.png'), bytes);
  await mkdir(path.join(work, 'conversion'), { recursive: true });
  await writeFile(
    path.join(work, 'conversion', 'full.md'),
    '# Doc\n\n![a](media/a.png)\n\n![gone](media/gone.png)\n',
    'utf8',
  );
  const registry = finalizeRegistry({
    doc: 'doc',
    source: 'sample.docx',
    'source-format': 'docx',
    images: [{
      assetId: assetIdFromSha256(sha256(bytes)),
      file: 'media/a.png',
      bytes: bytes.length,
      sha256: sha256(bytes),
      classification: null,
      action: null,
    }],
    discarded: [],
    stats: { dangling: 1 },
  });
  return registry;
}

test('crafted media: the audit reports the unresolved ref and the undispositioned asset', async (t) => {
  const work = await makeWorkdir(t);
  const registry = await makeCraftedMedia(work);

  const audit = await auditImages({ workdir: work, registry });

  // Non-vacuity first: one ref really resolves and one real asset is counted.
  assert.equal(audit.refs.total, 2);
  assert.equal(audit.refs.resolved, 1);
  assert.equal(audit.refs.dangling, 1);
  assert.equal(audit.assets.total, 1);
  assert.equal(audit.assets.dispositioned, 0);
  assert.equal(audit.assets.undispositioned, 1);
  assert.equal(audit.ok, false);
  assert.deepEqual(
    audit.report.problems.map((problem) => [problem.id, problem.detail]),
    [['ref-dangling', 'media/gone.png']],
    'the media file exists: the only registry problem is the unresolved ref',
  );
  assert.deepEqual(
    qualityQueueEntries(audit).map((entry) => [entry.reason, entry.file]),
    [['dangling-ref', 'media/gone.png'], ['undispositioned', 'media/a.png']],
  );
});

test('crafted media: S4 fails with dangling-reference for the same input', async (t) => {
  const bytes = PNG;
  const ctx = await makeStageCtx({ format: 'docx', input: 'sample.docx' });
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  await mkdir(path.join(ctx.outDir, 'media'), { recursive: true });
  await mkdir(path.join(ctx.outDir, 'assets'), { recursive: true });
  await writeFile(path.join(ctx.outDir, 'media', 'a.png'), bytes);
  await writeFile(
    path.join(ctx.outDir, 'conversion', 'full.md'),
    '# Doc\n\n![a](media/a.png)\n\n![gone](media/gone.png)\n',
    'utf8',
  );
  await writeFile(
    path.join(ctx.outDir, 'conversion', 'meta.yaml'),
    `format: docx\ntarget: md\nconverter: {engine: fake, version: "1", argvTemplate: []}\nsource: {name: sample.docx, sha256: ${'a'.repeat(64)}}\nsummary: {sourceMedia: 1, engineMedia: 0, extracted: 1, referenced: 1, unreferenced: 0, totalRefs: 1}\nhtml: false\n`,
    'utf8',
  );
  await writeYamlFile(path.join(ctx.outDir, 'assets', 'manifest.yaml'), {
    version: 1,
    format: 'docx',
    target: 'md',
    converter: { engine: 'fake', version: '1', argvTemplate: [] },
    source: { name: 'sample.docx', sha256: 'a'.repeat(64) },
    assets: [{
      name: 'a.png', path: 'media/a.png', origin: 'archive/a.png', bytes: bytes.length,
      sha256: sha256(bytes), status: 'referenced', refs: 1,
    }],
    summary: { sourceMedia: 1, engineMedia: 0, extracted: 1, referenced: 1, unreferenced: 0, totalRefs: 1 },
  });

  await assert.rejects(
    s4(ctx),
    (error) => error.name === 'AssetRegistryError'
      && error.code === 'dangling-reference'
      && error.message === 'dangling image reference in conversion/full.md',
  );

  const report = await readYamlFile(path.join(ctx.outDir, 'images', 'quality-report.yaml'));
  assert.equal(report.ok, false);
  assert.equal(report.refs.dangling, 1);
  const queue = await readYamlFile(path.join(ctx.outDir, 'workitems', 'S4-image-review.yaml'));
  assert.deepEqual(queue.entries.map((entry) => [entry.reason, entry.file]), [['dangling-ref', 'media/gone.png']]);
  assert.ok(await readFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'), 'utf8'), 'the registry was written before the throw');
});
