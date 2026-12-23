// tests/image-quality.test.mjs — the final image quality gate (offline, crafted workdirs).
//
// Covers the one precedence rule (registry argument over disk), the ref domain
// (unique refs via the WI12 grammar), the disposition domain (registry.images),
// the asymmetric strictness (a dangling ref or a stale dangling count fails,
// everything else is queued), the report schema and the shared read-merge-write
// queue, including byte determinism.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  PROBLEM_CODES,
  assetIdFromSha256,
  dispositionOf,
  emptyDisposition,
  emptyRegistry,
  finalizeRegistry,
} from '../src/core/asset-registry.mjs';
import {
  QUALITY_QUEUE_FILE,
  QUALITY_REASONS,
  QUALITY_REPORT_FILE,
  QUALITY_REPORT_VERSION,
  auditImages,
  mergeReviewQueue,
  qualityQueueEntries,
  sortQueueEntries,
  writeQualityReport,
} from '../src/core/image-quality.mjs';
import { TRIAGE_REASONS } from '../src/core/image-triage.mjs';
import { readYamlFile, writeYamlFile } from '../src/config.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'image-quality-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'conversion'), { recursive: true });
  return dir;
}

async function writeFullMd(root, text) {
  await writeFile(path.join(root, 'conversion', 'full.md'), text, 'utf8');
}

async function writeRegistry(root, registry) {
  await mkdir(path.join(root, 'images'), { recursive: true });
  await writeYamlFile(path.join(root, 'images', 'image-registry.yaml'), registry);
}

async function writeMedia(root, name, bytes = PNG) {
  await mkdir(path.join(root, 'media'), { recursive: true });
  await writeFile(path.join(root, 'media', name), bytes);
}

/** One finalized entry; locator files need no media file to validate cleanly. */
function makeEntry({
  seed = '1',
  file = 'mineru-locator::doc:x/a.png',
  aliases = [],
  classification = 'photo',
  action = 'kept',
  verification = { status: 'classified', confidence: 0.9, notes: '' },
} = {}) {
  return {
    assetId: assetIdFromSha256(seed.repeat(64)),
    file,
    aliases,
    classification,
    action,
    verification,
  };
}

function makeRegistry(entries = [], { dangling = 0 } = {}) {
  return finalizeRegistry({
    doc: 'doc',
    source: 'sample.docx',
    'source-format': 'docx',
    images: entries,
    discarded: [],
    stats: { dangling },
  });
}

const queueAt = (root) => path.join(root, QUALITY_QUEUE_FILE);
const reportAt = (root) => path.join(root, QUALITY_REPORT_FILE);

// --- report contract ------------------------------------------------------

test('the report schema is fixed and the top-level result is the report values', async (t) => {
  const work = await makeWorkdir(t);
  const entry = makeEntry();
  const registry = makeRegistry([entry]);
  await writeFullMd(work, '# Doc\n\n![a](mineru-locator::doc:x/a.png)\n');

  const audit = await auditImages({ workdir: work, registry });

  assert.deepEqual(Object.keys(audit.report), [
    'version', 'source-format', 'refs', 'assets', 'problems', 'problemCount', 'metrics', 'ok',
  ]);
  assert.equal(audit.report.version, QUALITY_REPORT_VERSION);
  assert.equal(audit.report['source-format'], 'docx');
  assert.equal(audit.ok, true);
  assert.equal(audit.report.ok, audit.ok);
  assert.deepEqual(audit.refs, audit.report.refs, 'the report is authoritative, not a second copy');
  assert.deepEqual(audit.assets, audit.report.assets);
  assert.deepEqual(audit.metrics, audit.report.metrics);
  assert.deepEqual(audit.metrics, dispositionOf(registry));
  assert.equal(audit.report.problemCount, audit.report.problems.length);
  assert.deepEqual(audit.report.problems, []);

  // The ref domain is unique refs from the WI12 grammar; the asset domain is registry.images.
  assert.equal(audit.refs.total, 1);
  assert.equal(audit.refs.resolved, 1);
  assert.equal(audit.refs.dangling, 0);
  assert.equal(audit.refs.mismatch, null);
  assert.deepEqual(audit.refs.entries, [{ ref: 'mineru-locator::doc:x/a.png', count: 1, resolved: true, assetId: entry.assetId }]);
  assert.equal(audit.assets.total, 1);
  assert.equal(audit.assets.dispositioned, 1);
  assert.equal(audit.assets.undispositioned, 0);

  const file = await writeQualityReport({ workdir: work, report: audit.report });
  assert.equal(file, reportAt(work));
  assert.deepEqual(await readYamlFile(file), audit.report);
  const text = await readFile(file, 'utf8');
  assert.equal(text.includes(work), false, 'no absolute path');
  assert.equal(/timestamp|generatedAt|generated-at/.test(text), false, 'no timestamp');
});

test('repeated refs count once in the unique-ref domain', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\n![a](mineru-locator::doc:x/a.png)\n\n![again](mineru-locator::doc:x/a.png)\n');
  const audit = await auditImages({ workdir: work, registry: makeRegistry([makeEntry()]) });
  assert.equal(audit.refs.total, 1, 'one unique ref, not two occurrences');
  assert.equal(audit.refs.entries[0].count, 2);
  assert.equal(audit.ok, true);
});

test('a dangling ref fails ok even when the asset name exists under another form', async (t) => {
  const work = await makeWorkdir(t);
  // The registry knows `doc:x/a.png`; the markdown says `media/a.png` (same basename).
  await writeFullMd(work, '# Doc\n\n![a](media/a.png)\n');
  const registry = makeRegistry([makeEntry()], { dangling: 1 });

  const audit = await auditImages({ workdir: work, registry });

  assert.equal(audit.ok, false);
  assert.equal(audit.refs.dangling, 1);
  assert.equal(audit.refs.entries[0].resolved, false);
  assert.equal(audit.refs.entries[0].assetId, null);
  assert.equal(audit.refs.mismatch, null, 'the persisted count already records the dangling ref');
  assert.deepEqual(qualityQueueEntries(audit), [
    { kind: 'pipeline', assetId: null, file: 'media/a.png', reason: 'dangling-ref', detail: null },
  ]);
});

test('an undispositioned asset is queued while ok stays true', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\nno images\n');
  const entry = makeEntry({ classification: null, action: null, verification: { status: 'extracted', confidence: null, notes: '' } });
  const audit = await auditImages({ workdir: work, registry: makeRegistry([entry]) });

  assert.equal(audit.ok, true, 'an undispositioned asset does not fail the stage');
  assert.equal(audit.assets.undispositioned, 1);
  assert.equal(audit.assets.dispositioned, 0);
  assert.deepEqual(qualityQueueEntries(audit), [
    { kind: 'pipeline', assetId: entry.assetId, file: entry.file, reason: 'undispositioned', detail: null },
  ]);
});

test('both findings: ok is false and both entries are queued', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\n![gone](media/gone.png)\n');
  const entry = makeEntry({ classification: null, action: null });
  const audit = await auditImages({ workdir: work, registry: makeRegistry([entry], { dangling: 1 }) });

  assert.equal(audit.ok, false);
  const reasons = qualityQueueEntries(audit).map((item) => item.reason);
  assert.deepEqual(reasons, ['dangling-ref', 'undispositioned']);
});

test('an empty registry with no refs is ok with zero metrics', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\nno images\n');
  const audit = await auditImages({ workdir: work, registry: emptyRegistry() });

  assert.equal(audit.ok, true, 'an empty document is not a failure');
  assert.deepEqual(audit.refs.entries, []);
  assert.deepEqual(audit.assets.entries, []);
  assert.deepEqual(audit.metrics, emptyDisposition());
  assert.equal(audit.metrics.review, 0);
  assert.deepEqual(qualityQueueEntries(audit), []);
});

test('a ref resolved by alias is not dangling', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\n![a](doc:x/a.png)\n');
  const entry = makeEntry({ aliases: ['doc:x/a.png'] });
  const audit = await auditImages({ workdir: work, registry: makeRegistry([entry]) });

  assert.equal(audit.ok, true);
  assert.equal(audit.refs.dangling, 0);
  assert.equal(audit.refs.entries[0].assetId, entry.assetId);
});

test('a registry argument wins over the on-disk registry; the disk is read only when omitted', async (t) => {
  const work = await makeWorkdir(t);
  await writeMedia(work, 'a.png');
  await writeFullMd(work, '# Doc\n\n![a](media/a.png)\n');
  await writeRegistry(work, makeRegistry([makeEntry({ file: 'media/a.png' })]));

  const withArgument = await auditImages({ workdir: work, registry: emptyRegistry() });
  assert.equal(withArgument.ok, false, 'the given registry is authoritative');
  assert.equal(withArgument.refs.dangling, 1);

  const fromDisk = await auditImages({ workdir: work });
  assert.equal(fromDisk.ok, true, 'the on-disk registry resolves the ref');
  assert.equal(fromDisk.report['source-format'], 'docx');
});

test('a dangling-count mismatch fails ok and is queued as refs=<n> stats=<m>', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\nno images\n');
  const audit = await auditImages({ workdir: work, registry: makeRegistry([], { dangling: 2 }) });

  assert.equal(audit.ok, false);
  assert.deepEqual(audit.refs.mismatch, { refs: 0, stats: 2 });
  assert.deepEqual(qualityQueueEntries(audit), [
    { kind: 'pipeline', assetId: null, file: null, reason: 'dangling-mismatch', detail: 'refs=0 stats=2' },
  ]);
});

test('a registry problem is queued with its problem id and never fails the audit', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\nno images\n');
  const entry = makeEntry({ file: 'media/missing.png' });
  const audit = await auditImages({ workdir: work, registry: makeRegistry([entry]) });

  assert.equal(audit.ok, true, 'a registry problem is not a stage failure');
  assert.ok(audit.report.problems.length > 0);
  for (const problem of audit.report.problems) {
    assert.ok(Object.keys(PROBLEM_CODES).includes(problem.id), `problem id is a PROBLEM_CODES key: ${problem.id}`);
    assert.equal(problem.code, PROBLEM_CODES[problem.id]);
  }
  const queued = qualityQueueEntries(audit).find((item) => item.reason === 'registry-problem');
  assert.deepEqual(queued, {
    kind: 'pipeline',
    assetId: null,
    file: 'media/missing.png',
    reason: 'registry-problem',
    detail: 'asset-file-missing',
  });
  assert.equal(PROBLEM_CODES['asset-file-missing'], 'asset-missing');
});

test('problems are sorted by (code, detail) and every report problem carries an id', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\n![gone](media/gone.png)\n');
  const audit = await auditImages({ workdir: work, registry: makeRegistry([makeEntry({ file: 'media/missing.png' })], { dangling: 1 }) });

  const codes = audit.report.problems.map((problem) => problem.code);
  assert.ok(codes.includes('asset-missing') && codes.includes('dangling-reference'), JSON.stringify(codes));
  assert.deepEqual(codes, [...codes].sort(), 'sorted by code first');
  for (const problem of audit.report.problems) assert.equal(typeof problem.id, 'string');
});

// --- shared queue ---------------------------------------------------------

test('the quality reasons are part of the one shared closed set', () => {
  assert.deepEqual(QUALITY_REASONS, ['dangling-ref', 'dangling-mismatch', 'undispositioned', 'registry-problem', 'unsupported-ref']);
  for (const reason of QUALITY_REASONS) assert.ok(TRIAGE_REASONS.includes(reason), reason);
});

test('the queue order is (assetId, kind, reason, detail) with null normalized', () => {
  const entries = [
    { kind: 'pipeline', assetId: 'asset-b', file: 'b.png', reason: 'undispositioned', detail: null },
    { kind: 'pipeline', assetId: null, file: null, reason: 'registry-problem', detail: 'z' },
    { kind: 'pipeline', assetId: null, file: 'm.png', reason: 'dangling-ref', detail: null },
    { kind: 'pipeline', assetId: null, file: null, reason: 'registry-problem', detail: 'a' },
  ];
  assert.deepEqual(sortQueueEntries(entries).map((entry) => [entry.assetId, entry.reason, entry.detail]), [
    [null, 'dangling-ref', null],
    [null, 'registry-problem', 'a'],
    [null, 'registry-problem', 'z'],
    ['asset-b', 'undispositioned', null],
  ]);
});

test('a pre-existing queue entry keeps its full shape when the quality entries merge in', async (t) => {
  const work = await makeWorkdir(t);
  const triage = {
    assetId: assetIdFromSha256('9'.repeat(64)),
    file: 'images/assets/img-009.png',
    guess: 'table',
    confidence: 0.42,
    reason: 'low-confidence',
    kind: 'triage',
  };
  await mkdir(path.join(work, 'workitems'), { recursive: true });
  await writeYamlFile(queueAt(work), { generatedBy: 'S4-image-triage', entries: [triage] });

  await mergeReviewQueue({
    workdir: work,
    entries: [{ kind: 'pipeline', assetId: null, file: null, reason: 'dangling-mismatch', detail: 'refs=0 stats=2' }],
  });

  const body = await readYamlFile(queueAt(work));
  const kept = body.entries.find((entry) => entry.reason === 'low-confidence');
  assert.deepEqual(kept, triage, 'the full entry is preserved, not rebuilt from the key');
  assert.equal(kept.guess, 'table');
  assert.equal(kept.confidence, 0.42);
  assert.deepEqual(body.entries.map((entry) => entry.reason), ['dangling-mismatch', 'low-confidence']);
});

test('a clean merge writes no queue at all', async (t) => {
  const work = await makeWorkdir(t);
  const result = await mergeReviewQueue({ workdir: work, entries: [] });
  assert.equal(result, null);
  assert.equal(existsSync(queueAt(work)), false, 'the writer never creates an empty queue');
});

test('an unknown queue reason is refused', async (t) => {
  const work = await makeWorkdir(t);
  await assert.rejects(
    mergeReviewQueue({ workdir: work, entries: [{ reason: 'not-a-reason' }] }),
    /unknown quality reason/,
  );
});

test('two runs produce byte-identical report and queue files', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\n![gone](media/gone.png)\n');
  const registry = makeRegistry([makeEntry({ classification: null, action: null })], { dangling: 1 });

  const runOnce = async () => {
    const audit = await auditImages({ workdir: work, registry });
    await writeQualityReport({ workdir: work, report: audit.report });
    await mergeReviewQueue({ workdir: work, entries: qualityQueueEntries(audit) });
    return { report: await readFile(reportAt(work), 'utf8'), queue: await readFile(queueAt(work), 'utf8') };
  };

  const first = await runOnce();
  // Non-vacuity before equality: both files must carry real findings.
  assert.match(first.report, /ok: false/);
  assert.match(first.queue, /dangling-ref/);
  const second = await runOnce();
  assert.equal(second.report, first.report);
  assert.equal(second.queue, first.queue);
});

test('an unsupported image form is reported and queued while ok stays true', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\n<img src="media/a.png">\n');

  const audit = await auditImages({ workdir: work, registry: makeRegistry() });

  assert.equal(audit.ok, true, 'an unsupported form is a quality finding, not a dangling ref');
  assert.equal(audit.refs.unsupported.length, 1);
  assert.match(audit.refs.unsupported[0], /<img/);
  assert.deepEqual(qualityQueueEntries(audit), [
    { kind: 'pipeline', assetId: null, file: audit.refs.unsupported[0], reason: 'unsupported-ref', detail: null },
  ]);
});
