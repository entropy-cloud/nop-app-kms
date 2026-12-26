// tests/publish.test.mjs — the publication contract: opt-in copy into a temp
// analyzed root, the conflict policies, staging cleanup, the bounded index
// handoff and the path-free record. The real analyzed corpus is never touched:
// every analyzed root here is a mkdtemp directory.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { REPO_ROOT, loadConfig } from '../src/config.mjs';
import { TARGET_RE, createJobRecord } from '../src/job.mjs';
import { createPublisher, publishJob, suffixTargets } from '../src/publish.mjs';
import { JobStore } from '../src/store.mjs';

const AT = Date.parse('2026-12-21T13:55:00.123Z');
const ID = 'job_20261221135500_ab12cd34';
const ID8 = ID.slice(-8);

function captureLog() {
  const entries = [];
  const push = (level, fields) => entries.push({ level, ...fields });
  return {
    entries,
    debug: (fields) => push('debug', fields),
    info: (fields) => push('info', fields),
    warn: (fields) => push('warn', fields),
    error: (fields) => push('error', fields),
    event: (name, fields = {}) => push('event', { event: name, ...fields }),
  };
}

async function waitFor(predicate, { timeout = 5000, interval = 10 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error('waitFor timed out');
}

function baseConfig(root) {
  const config = loadConfig({ env: {} }).config;
  config.publish.analyzedRoot = path.join(root, 'analyzed');
  return config;
}

// One store, one succeeded job with a real workdir under <jobDir>/work/manual.
async function setup(t, { publish = {}, target = 'manual', id = ID, input = {} } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-publish-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = captureLog();
  const store = await JobStore.open({ dataRoot: path.join(root, 'data'), now: Date.now, log });
  t.after(() => store.close());

  const config = baseConfig(root);
  config.publish = {
    ...config.publish,
    ...publish,
    index: { ...config.publish.index, ...(publish.index ?? {}) },
  };

  const staged = path.join(store.tmpDir, 'upload.pdf');
  await writeFile(staged, '%PDF-1.4 publish');
  const record = createJobRecord({
    id,
    at: AT,
    input: { filename: 'manual.pdf', size: 18, sha256: 'a'.repeat(64), ...input },
    options: { until: 'S6', profile: 'default', target, priority: 0 },
    retentionMs: 604800000,
    maxAttempts: 3,
  });
  await store.findOrCreate({
    makeRecord: () => structuredClone(record),
    contentKey: record.contentKey,
    stagedInput: staged,
  });
  await store.claimNext({ at: AT + 1000, totalStages: 8 });
  const paths = await store.jobPaths(await store.get(id));
  const workdir = path.join(paths.outputRoot, 'manual');
  await mkdir(path.join(workdir, 'chapters'), { recursive: true });
  await writeFile(path.join(workdir, 'state.yaml'), 'pipeline: analyzed-pipeline-v1\n');
  await writeFile(path.join(workdir, 'chapters', '01.md'), '# one\n');
  await writeFile(path.join(workdir, 'conversion.md'), 'converted\n');

  const succeeded = await store.finish(id, {
    status: 'succeeded',
    at: AT + 2000,
    exitCode: 0,
    result: {
      workdir: 'manual',
      zip: { size: 10, sha256: 'b'.repeat(64), filename: `manual-${ID8}.zip` },
      files: { count: 3, bytes: 40 },
      published: null,
    },
  });

  return { root, store, config, log, job: succeeded, paths, workdir };
}

async function readTree(dir, prefix = '') {
  const out = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, await readTree(full, rel));
    else out[rel] = await readFile(full, 'utf8');
  }
  return out;
}

// A zero-dependency index stub: it records its argv to a file and then follows
// the scripted behavior.
async function writeIndexStub(root, { exitCode = 0, hang = false, recordFile } = {}) {
  const stub = path.join(root, `index-stub-${exitCode}-${hang ? 'hang' : 'exit'}.mjs`);
  const recorded = recordFile ?? path.join(root, 'index-argv.json');
  await writeFile(
    stub,
    [
      "import { writeFileSync } from 'node:fs';",
      `writeFileSync(${JSON.stringify(recorded)}, JSON.stringify(process.argv.slice(2)));`,
      hang ? 'setInterval(() => {}, 1000);' : `process.exit(${exitCode});`,
      '',
    ].join('\n'),
  );
  return { stub, recorded };
}

test('publish: disabled returns the record unchanged and touches nothing', async (t) => {
  const { config, store, job, log, root } = await setup(t);
  config.publish.enabled = false;

  const returned = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.deepEqual(returned, job);
  assert.equal(existsSync(path.join(root, 'analyzed')), false);
});

test('publish: copies the workdir byte-identically into the analyzed root', async (t) => {
  const { config, store, job, log, workdir, root } = await setup(t, { publish: { enabled: true } });

  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.status, 'succeeded');
  assert.equal(updated.result.published.status, 'succeeded');
  assert.equal(updated.result.published.target, 'manual');
  assert.equal(updated.result.published.format, 'pdf');
  assert.deepEqual(updated.result.published.index, {
    status: 'skipped',
    exitCode: null,
    durationMs: 0,
    error: null,
  });
  assert.equal(updated.result.published.error, null);

  const analyzed = path.join(root, 'analyzed', 'manual');
  assert.deepEqual(await readTree(analyzed), await readTree(workdir));
  // The record is the only report: no filesystem path anywhere in it.
  assert.equal(JSON.stringify(updated).includes(root), false);
  assert.equal(JSON.stringify(updated).includes('analyzed'), false);
  // The job keeps its own workdir: the delivery routes stay valid.
  assert.deepEqual(await readTree(workdir), await readTree(analyzed));
});

test('publish: conflict fail records target-exists and keeps the job succeeded', async (t) => {
  const { config, store, job, log, root } = await setup(t, { publish: { enabled: true } });
  await mkdir(path.join(root, 'analyzed', 'manual'), { recursive: true });

  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.status, 'succeeded');
  assert.equal(updated.result.published.status, 'failed');
  assert.equal(updated.result.published.error, 'target-exists');
  assert.equal(updated.result.published.target, 'manual');
  assert.equal((await store.get(ID)).status, 'succeeded');
});

test('publish: conflict suffix picks the first free suffixed target', async (t) => {
  const { config, store, job, log, root } = await setup(t, {
    publish: { enabled: true, onConflict: 'suffix' },
  });
  await mkdir(path.join(root, 'analyzed', 'manual'), { recursive: true });
  await mkdir(path.join(root, 'analyzed', `manual-${ID8}`), { recursive: true });
  await mkdir(path.join(root, 'analyzed', `manual-${ID8}-1`), { recursive: true });

  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.result.published.status, 'succeeded');
  assert.equal(updated.result.published.target, `manual-${ID8}-2`);
  assert.equal(existsSync(path.join(root, 'analyzed', `manual-${ID8}-2`, 'state.yaml')), true);
});

test('publish: a 64-char target is trimmed so every suffix candidate stays valid', async (t) => {
  const long = 'x'.repeat(64);
  const { config, store, job, log, root } = await setup(t, {
    target: long,
    publish: { enabled: true, onConflict: 'suffix' },
  });
  await mkdir(path.join(root, 'analyzed', long), { recursive: true });
  for (const candidate of suffixTargets(long, ID8)) {
    assert.ok(TARGET_RE.test(candidate), candidate);
    assert.ok(candidate.length <= 64, candidate);
  }

  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.result.published.status, 'succeeded');
  assert.equal(updated.result.published.target, suffixTargets(long, ID8)[0]);
  assert.ok(TARGET_RE.test(updated.result.published.target));
});

test('publish: exhausted suffix candidates record target-exists', async (t) => {
  const { config, store, job, log, root } = await setup(t, {
    publish: { enabled: true, onConflict: 'suffix' },
  });
  for (const name of ['manual', ...suffixTargets('manual', ID8)]) {
    await mkdir(path.join(root, 'analyzed', name), { recursive: true });
  }
  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.result.published.status, 'failed');
  assert.equal(updated.result.published.error, 'target-exists');
});

test('publish: a failed copy removes only its own staging directory', async (t) => {
  const { config, store, job, log, root, workdir } = await setup(t, { publish: { enabled: true } });
  // A foreign staging dir proves the cleanup is scoped to this call's path.
  const foreign = path.join(root, 'analyzed', 'manual.tmp.foreign');
  await mkdir(foreign, { recursive: true });
  await rm(workdir, { recursive: true, force: true });

  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.result.published.status, 'failed');
  assert.equal(updated.result.published.error, 'copy-failed');
  assert.equal(existsSync(foreign), true, 'a foreign staging dir is never removed');
  const entries = await readdir(path.join(root, 'analyzed'));
  assert.deepEqual(entries.sort(), ['manual.tmp.foreign']);
});

test('publish: the index stub receives the substituted argv', async (t) => {
  const { config, store, job, log, root } = await setup(t, { publish: { enabled: true } });
  const { stub, recorded } = await writeIndexStub(root);
  config.publish.index = {
    ...config.publish.index,
    enabled: true,
    command: [
      process.execPath,
      stub,
      '--target',
      '{target}',
      '--corpus',
      '{analyzedRoot}',
      '--path',
      '{analyzedPath}',
      '--root',
      '{repoRoot}',
    ],
  };

  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.result.published.index.status, 'succeeded');
  assert.equal(updated.result.published.index.exitCode, 0);
  assert.equal(updated.result.published.index.error, null);
  const argv = JSON.parse(await readFile(recorded, 'utf8'));
  assert.deepEqual(argv, [
    '--target',
    'manual',
    '--corpus',
    path.join(root, 'analyzed'),
    '--path',
    path.join(root, 'analyzed', 'manual'),
    '--root',
    REPO_ROOT,
  ]);
});

test('publish: an Office target publishes, records its format and hands off to the index', async (t) => {
  const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const { config, store, job, log, root } = await setup(t, {
    publish: { enabled: true },
    input: {
      filename: 'manual.docx',
      contentType: DOCX_TYPE,
      format: 'docx',
      detectedBy: 'content-type+extension',
    },
  });
  const { stub, recorded } = await writeIndexStub(root, { exitCode: 3 });
  config.publish.index = { ...config.publish.index, enabled: true, command: [process.execPath, stub] };

  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  // The copy outcome is independent of the handoff outcome.
  assert.equal(updated.result.published.status, 'succeeded');
  assert.equal(updated.result.published.format, 'docx');
  assert.equal(updated.result.published.error, null);
  assert.equal(updated.result.published.index.status, 'failed');
  assert.equal(updated.result.published.index.exitCode, 3);
  // The stub really ran for the published target: the handoff is format-agnostic.
  assert.equal(existsSync(recorded), true);
  assert.equal(existsSync(path.join(root, 'analyzed', 'manual', 'state.yaml')), true);
});

test('publish: a non-zero index exit is recorded without changing the copy outcome', async (t) => {
  const { config, store, job, log, root } = await setup(t, { publish: { enabled: true } });
  const { stub } = await writeIndexStub(root, { exitCode: 3 });
  config.publish.index = { ...config.publish.index, enabled: true, command: [process.execPath, stub] };

  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.result.published.status, 'succeeded');
  assert.equal(updated.result.published.index.status, 'failed');
  assert.equal(updated.result.published.index.exitCode, 3);
  assert.equal(updated.result.published.index.error, 'index-failed');
  assert.equal(updated.result.published.error, null);
});

test('publish: a hanging index is killed at the timeout', { timeout: 15000 }, async (t) => {
  const { config, store, job, log, root } = await setup(t, { publish: { enabled: true } });
  const { stub } = await writeIndexStub(root, { hang: true });
  config.publish.index = {
    ...config.publish.index,
    enabled: true,
    command: [process.execPath, stub],
    timeoutMs: 300,
  };

  const started = Date.now();
  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.ok(Date.now() - started < 10000, 'the timeout is bounded');
  assert.equal(updated.result.published.status, 'succeeded');
  assert.equal(updated.result.published.index.status, 'failed');
  assert.equal(updated.result.published.index.error, 'index-timeout');
  assert.equal(updated.result.published.index.exitCode, null);
});

test('publish: a spawn failure is index-spawn-failed', async (t) => {
  const { config, store, job, log, root } = await setup(t, { publish: { enabled: true } });
  config.publish.index = {
    ...config.publish.index,
    enabled: true,
    command: [path.join(root, 'does-not-exist.mjs')],
  };
  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.result.published.index.status, 'failed');
  assert.equal(updated.result.published.index.error, 'index-spawn-failed');
});

test('publish: one publisher serializes two publications of the same job', async (t) => {
  const { config, store, job, log, root } = await setup(t, { publish: { enabled: true } });
  const publisher = createPublisher({ store, config, log, now: () => AT + 3000 });

  const first = publisher.publish(job);
  const second = publisher.publish(job);
  const settled = await Promise.allSettled([first, second]);
  assert.equal(settled[0].status, 'fulfilled');
  assert.equal(settled[1].status, 'rejected');
  // The second run observes the succeeded publication: with the index handoff
  // disabled the pinned state table answers index-disabled (nothing to repair).
  assert.equal(settled[1].reason.reason, 'index-disabled');

  const entries = (await readdir(path.join(root, 'analyzed'))).sort();
  assert.deepEqual(entries, ['manual'], 'exactly one copy');
  const record = await store.get(ID);
  assert.equal(record.result.published.status, 'succeeded');
});

test('publish: suffix mode concurrent publications never duplicate a copy', async (t) => {
  const { config, store, job, log, root } = await setup(t, {
    publish: { enabled: true, onConflict: 'suffix' },
  });
  // A second succeeded job with the same target.
  const secondId = 'job_20261221135500_ab12cd35';
  const staged = path.join(store.tmpDir, 'upload-2.pdf');
  await writeFile(staged, '%PDF-1.4 publish 2');
  const record = createJobRecord({
    id: secondId,
    at: AT + 10,
    input: { filename: 'manual.pdf', size: 20, sha256: 'c'.repeat(64) },
    options: { until: 'S6', profile: 'default', target: 'manual', priority: 0 },
    retentionMs: 604800000,
    maxAttempts: 3,
  });
  await store.findOrCreate({
    makeRecord: () => structuredClone(record),
    contentKey: record.contentKey,
    stagedInput: staged,
  });
  await store.claimNext({ at: AT + 1100, totalStages: 8 });
  const secondPaths = await store.jobPaths(await store.get(secondId));
  await mkdir(path.join(secondPaths.outputRoot, 'manual'), { recursive: true });
  await writeFile(path.join(secondPaths.outputRoot, 'manual', 'state.yaml'), 'pipeline: analyzed-pipeline-v1\n');
  const secondJob = await store.finish(secondId, {
    status: 'succeeded',
    at: AT + 2100,
    exitCode: 0,
    result: {
      workdir: 'manual',
      zip: { size: 10, sha256: 'd'.repeat(64), filename: `manual-${secondId.slice(-8)}.zip` },
      files: { count: 1, bytes: 10 },
      published: null,
    },
  });

  const publisher = createPublisher({ store, config, log, now: () => AT + 3000 });
  const settled = await Promise.allSettled([publisher.publish(job), publisher.publish(secondJob)]);
  const fulfilled = settled.filter((entry) => entry.status === 'fulfilled');
  assert.ok(fulfilled.length >= 1);
  const entries = (await readdir(path.join(root, 'analyzed'))).sort();
  assert.equal(new Set(entries).size, entries.length, 'no duplicated target');
  assert.ok(entries.includes('manual'), 'the first copy keeps the base target');
  for (const entry of entries) assert.equal(entry.includes('.tmp.'), false, 'no staging leftover');
});

test('publish: an empty target created concurrently is never overwritten', async (t) => {
  const { config, store, job, log, root } = await setup(t, { publish: { enabled: true } });
  // Concurrent publisher wins the empty `manual` directory between the job-path read
  // and the copy. This is the AUD-09 window: a pathExists → rename implementation
  // would replace the empty directory with its own copy.
  const originalJobPaths = store.jobPaths.bind(store);
  store.jobPaths = async (record) => {
    const paths = await originalJobPaths(record);
    await mkdir(path.join(root, 'analyzed', 'manual'), { recursive: true });
    return paths;
  };

  const updated = await publishJob({ store, job, config, log, now: () => AT + 3000 });
  assert.equal(updated.result.published.status, 'failed');
  assert.equal(updated.result.published.error, 'target-exists');
  assert.equal(updated.result.published.target, 'manual');
  assert.deepEqual(await readdir(path.join(root, 'analyzed', 'manual')), [], 'the empty target survives');
  assert.deepEqual(await readdir(path.join(root, 'analyzed')), ['manual'], 'no staging leftover');
});

test('publish: concurrent publishers racing one target produce exactly one intact copy', async (t) => {
  const { config, store, job, log, root, workdir } = await setup(t, {
    publish: { enabled: true },
  });
  const runs = Array.from({ length: 8 }, () =>
    publishJob({ store, job, config, log, now: () => AT + 3000 }),
  );
  const settled = await Promise.allSettled(runs);
  const conflicts = log.entries.filter(
    (entry) => entry.event === 'publish.copy-failed' && entry.error === 'target-exists',
  );
  assert.ok(settled.every((entry) => entry.status === 'fulfilled' || entry.status === 'rejected'));
  assert.ok(conflicts.length >= 1, 'at least one loser reports target-exists');
  assert.equal((await store.get(ID)).result.published.status, 'succeeded');
  assert.deepEqual(await readTree(path.join(root, 'analyzed', 'manual')), await readTree(workdir));
  assert.deepEqual(await readdir(path.join(root, 'analyzed')), ['manual'], 'one target, no staging');
});

test('publish: createPublisher re-applies the state table inside the mutex', async (t) => {
  const { config, store, job, log } = await setup(t, { publish: { enabled: true } });
  // A stale snapshot: the job was published in the store after this value was read.
  const stale = structuredClone(job);
  await publishJob({ store, job, config, log, now: () => AT + 3000 });

  const publisher = createPublisher({ store, config, log, now: () => AT + 4000 });
  await assert.rejects(publisher.publish(stale), (error) => error.reason === 'index-disabled');
});

test('publish: a changed publication aborts the compare-and-set write', async (t) => {
  const { config, store, job, log } = await setup(t, { publish: { enabled: true } });
  const stale = structuredClone(job);
  await publishJob({ store, job, config, log, now: () => AT + 3000 });

  // The stale snapshot drives a second copy attempt (the target now exists) but
  // the compare-and-set sees the succeeded record and refuses to clobber it.
  await assert.rejects(
    publishJob({ store, job: stale, config, log, now: () => AT + 4000 }),
    (error) => error instanceof Error && error.reason === 'publication-changed',
  );
  const record = await store.get(ID);
  assert.equal(record.result.published.status, 'succeeded');
});
