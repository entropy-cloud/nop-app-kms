// tests/runner.test.mjs — the scheduling loop over a real store and the fake
// ingest CLI: bounded pool, wake, priority, recovery, pause/resume, stop that
// owns every child, and slot bookkeeping.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadConfig } from '../src/config.mjs';
import { createJobRecord } from '../src/job.mjs';
import { createRunner } from '../src/runner.mjs';
import { JobStore } from '../src/store.mjs';
import { createWorker } from '../src/worker.mjs';

const FAKE_CLI = 'packages/kms-ingest/tests/fixtures/fake-ingest.mjs';
const AT = Date.parse('2026-12-21T13:55:00.123Z');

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

function setEnv(t, values) {
  const previous = new Map();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = String(value);
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function waitFor(predicate, { timeout = 15000, interval = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`waitFor timed out: ${label}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readMarkers(markerDir) {
  let names;
  try {
    names = await readdir(markerDir);
  } catch {
    return [];
  }
  const markers = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue;
    const parsed = JSON.parse(await readFile(path.join(markerDir, name), 'utf8'));
    markers.push({ token: name.replace(/-(start|end)\.json$/, ''), kind: name.includes('-start.') ? 'start' : 'end', ...parsed });
  }
  return markers;
}

// Max number of children alive at once from paired start/end markers.
function maxOverlap(markers) {
  const starts = new Map();
  for (const marker of markers) {
    if (marker.kind === 'start') starts.set(marker.token, marker.at);
  }
  const events = [];
  for (const marker of markers) {
    if (marker.kind === 'start') events.push({ at: marker.at, delta: 1 });
    else events.push({ at: marker.at, delta: -1 });
  }
  // A child that ends exactly when another starts was not overlapping it.
  events.sort((a, b) => a.at - b.at || a.delta - b.delta);
  let live = 0;
  let max = 0;
  for (const event of events) {
    live += event.delta;
    max = Math.max(max, live);
  }
  assert.equal(starts.size, markers.filter((marker) => marker.kind === 'start').length);
  return max;
}

async function setup(t, { configPatch, env = {}, runnerOptions = {} } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-runner-'));
  const markerDir = path.join(root, 'markers');
  setEnv(t, { FAKE_INGEST_MARKER_DIR: markerDir, FAKE_INGEST_MODE: 'success', ...env });

  const log = captureLog();
  const store = await JobStore.open({ dataRoot: path.join(root, 'data'), now: Date.now, log });
  const config = loadConfig({ env: {} }).config;
  config.pipeline.ingestCli = FAKE_CLI;
  config.workers.pollMs = 20;
  config.workers.killGraceMs = 200;
  config.workers.idlePollMs = 100;
  config.limits.maxJobDurationMs = 15000;
  config.limits.minFreeBytes = 0;
  configPatch?.(config);

  const worker = createWorker({ store, config, log, now: Date.now });
  const runner = createRunner({ store, config, log, now: Date.now, worker, ...runnerOptions });

  let seq = 0;
  async function createJob({ priority = 0, target = 'manual', filename = 'manual.pdf' } = {}) {
    seq += 1;
    const id = `job_20261221135500_${seq.toString(16).padStart(8, '0')}`;
    const record = createJobRecord({
      id,
      at: AT + seq,
      input: { filename, size: 12, sha256: String(seq).padStart(64, '0') },
      options: { until: 'S6', profile: 'default', target, priority },
      retentionMs: 604800000,
      maxAttempts: 3,
    });
    const staged = path.join(store.tmpDir, `upload-${seq}.pdf`);
    await writeFile(staged, '%PDF-1.4 runner');
    await store.findOrCreate({
      makeRecord: () => structuredClone(record),
      contentKey: record.contentKey,
      stagedInput: staged,
    });
    return record;
  }

  t.after(async () => {
    await runner.stop();
    await store.close();
    await rm(root, { recursive: true, force: true });
  });

  return { root, markerDir, store, config, log, worker, runner, createJob };
}

test('runner: a created job becomes succeeded', { timeout: 20000 }, async (t) => {
  const h = await setup(t);
  await h.runner.start();
  const job = await h.createJob();

  // The record is written just before the slot is released, so wait for both.
  await waitFor(
    async () => (await h.store.get(job.id)).status === 'succeeded' && h.runner.status().busy === 0,
    { label: 'job succeeded and slot released' },
  );
  const record = await h.store.get(job.id);
  assert.equal(record.exitCode, 0);
  assert.ok(record.result?.zip?.filename);
  assert.deepEqual(h.runner.status().currentJobIds, []);
});

test('runner: wake shortens idle pickup instead of waiting for idlePollMs', { timeout: 20000 }, async (t) => {
  const h = await setup(t, { configPatch: (config) => { config.workers.idlePollMs = 5000; } });
  await h.runner.start();
  await sleep(100);

  const startedAt = Date.now();
  const job = await h.createJob();
  h.runner.wake();
  await waitFor(async () => (await h.store.get(job.id)).status === 'succeeded', { label: 'woken job' });
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 2000, `wake picked the job up in ${elapsed}ms, well under the 5000ms idle poll`);
});

test('runner: queued jobs are claimed highest priority first', { timeout: 20000 }, async (t) => {
  const h = await setup(t, { env: { FAKE_INGEST_MODE: 'slow', FAKE_INGEST_SLEEP_MS: '20' } });
  const low = await h.createJob({ priority: 0, target: 'p0' });
  const high = await h.createJob({ priority: 5, target: 'p5' });
  const mid = await h.createJob({ priority: 1, target: 'p1' });

  await h.runner.start();
  for (const job of [low, high, mid]) {
    await waitFor(async () => (await h.store.get(job.id)).status === 'succeeded', { label: job.id });
  }

  const ends = (await readMarkers(h.markerDir))
    .filter((marker) => marker.kind === 'end')
    .sort((a, b) => a.at - b.at)
    .map((marker) => marker.target);
  assert.deepEqual(ends, ['p5', 'p1', 'p0']);
});

test('runner: concurrency 2 overlaps two children and never exceeds the pool', { timeout: 25000 }, async (t) => {
  const h = await setup(t, {
    configPatch: (config) => { config.workers.concurrency = 2; },
    env: { FAKE_INGEST_MODE: 'slow', FAKE_INGEST_SLEEP_MS: '80' },
  });
  const jobs = [await h.createJob(), await h.createJob(), await h.createJob()];
  await h.runner.start();
  for (const job of jobs) {
    await waitFor(async () => (await h.store.get(job.id)).status === 'succeeded', { label: job.id });
  }

  const markers = await readMarkers(h.markerDir);
  assert.equal(markers.filter((marker) => marker.kind === 'start').length, 3);
  assert.equal(maxOverlap(markers), 2);
});

test('runner: a freed slot is refilled so a stream of jobs all finishes', { timeout: 25000 }, async (t) => {
  const h = await setup(t, {
    configPatch: (config) => { config.workers.concurrency = 2; },
    env: { FAKE_INGEST_MODE: 'slow', FAKE_INGEST_SLEEP_MS: '40' },
  });
  const jobs = [await h.createJob(), await h.createJob(), await h.createJob()];
  await h.runner.start();
  for (const job of jobs) {
    await waitFor(async () => (await h.store.get(job.id)).status === 'succeeded', { label: job.id });
  }
  assert.equal((await readMarkers(h.markerDir)).filter((marker) => marker.kind === 'start').length, 3);
  await waitFor(() => h.runner.status().busy === 0, { label: 'all slots released' });
  assert.deepEqual(h.runner.status().currentJobIds, []);
});

test('runner: startup recovery fails running records as worker-lost with resumable', { timeout: 20000 }, async (t) => {
  const h = await setup(t);
  const resumableJob = await h.createJob();
  const plainJob = await h.createJob();
  await h.store.claimNext({ at: AT + 1000, totalStages: h.config.pipeline.stages.length });
  await h.store.claimNext({ at: AT + 2000, totalStages: h.config.pipeline.stages.length });

  const workdir = path.join(h.store.dataRoot, 'jobs', resumableJob.id, 'work', 'manual');
  await mkdir(workdir, { recursive: true });
  await writeFile(path.join(workdir, 'state.yaml'), 'pipeline: analyzed-pipeline-v1\n');

  await h.runner.start();

  const recovered = await h.store.get(resumableJob.id);
  assert.equal(recovered.status, 'failed');
  assert.equal(recovered.error.reason, 'worker-lost');
  assert.equal(recovered.error.message, 'Worker process was lost');
  assert.equal(recovered.error.exitCode, null);
  assert.deepEqual(recovered.error.details, { resumable: true });

  const plain = await h.store.get(plainJob.id);
  assert.equal(plain.status, 'failed');
  assert.deepEqual(plain.error.details, { resumable: false });
  assert.ok(h.log.entries.some((entry) => entry.event === 'runner.recovered'));
});

test('runner: pause keeps a job queued and resume runs it', { timeout: 20000 }, async (t) => {
  const h = await setup(t);
  await h.runner.start();
  assert.equal(h.runner.pause(), true);
  const job = await h.createJob();
  await sleep(150);
  assert.equal((await h.store.get(job.id)).status, 'queued');
  assert.equal(h.runner.status().paused, true);

  assert.equal(h.runner.resume(), false);
  await waitFor(async () => (await h.store.get(job.id)).status === 'succeeded', { label: 'resumed job' });
});

test('runner: stop during a SIGTERM-ignoring job waits for SIGKILL and a terminal record', { timeout: 25000 }, async (t) => {
  const h = await setup(t, {
    configPatch: (config) => { config.workers.killGraceMs = 150; },
    env: { FAKE_INGEST_MODE: 'hang', FAKE_INGEST_IGNORE_TERM: '1' },
  });
  await h.runner.start();
  const job = await h.createJob();
  await waitFor(async () => (await readMarkers(h.markerDir)).some((marker) => marker.kind === 'start'), { label: 'child started' });

  const startedAt = Date.now();
  const summary = await h.runner.stop();
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 150, `stop waited for the kill grace (${elapsed}ms)`);
  assert.deepEqual(summary, { stopped: true, active: 0, claimed: 1, completed: 0, failed: 1 });

  const record = await h.store.get(job.id);
  assert.equal(record.status, 'cancelled');
  assert.equal(record.error.details.actor, 'worker');
});

test('runner: repeat stop returns the same summary and a second start rejects', { timeout: 20000 }, async (t) => {
  const h = await setup(t);
  await h.runner.start();
  await assert.rejects(h.runner.start(), /runner already started/);
  const first = await h.runner.stop();
  const second = await h.runner.stop();
  assert.deepEqual(first, second);
  assert.deepEqual(first, { stopped: true, active: 0, claimed: 0, completed: 0, failed: 0 });
});

test('runner: status reports the pinned slot model while a job runs', { timeout: 20000 }, async (t) => {
  const h = await setup(t, { env: { FAKE_INGEST_MODE: 'hold' } });
  await h.runner.start();
  assert.deepEqual(h.runner.status(), {
    running: true,
    paused: false,
    total: 1,
    busy: 0,
    slots: [{ id: 'slot-1', busy: false, jobId: null }],
    currentJobIds: [],
    claimed: 0,
    completed: 0,
    failed: 0,
  });

  const job = await h.createJob();
  await waitFor(async () => h.runner.status().busy === 1, { label: 'slot busy' });
  const running = h.runner.status();
  assert.deepEqual(running.slots, [{ id: 'slot-1', busy: true, jobId: job.id }]);
  assert.deepEqual(running.currentJobIds, [job.id]);
});

test('runner: a rejected run is logged, counted and its slot is released', { timeout: 20000 }, async (t) => {
  const h = await setup(t);
  let calls = 0;
  const flaky = {
    run: async (job, options) => {
      calls += 1;
      if (calls === 1) throw new Error('worker exploded');
      return h.worker.run(job, options);
    },
  };
  const runner = createRunner({ store: h.store, config: h.config, log: h.log, now: Date.now, worker: flaky });
  t.after(() => runner.stop());

  const broken = await h.createJob();
  const good = await h.createJob();
  await runner.start();
  await waitFor(async () => (await h.store.get(good.id)).status === 'succeeded', { label: 'second job' });

  assert.equal((await h.store.get(broken.id)).status, 'running', 'the rejected job is left for next-start recovery');
  assert.ok(h.log.entries.some((entry) => entry.event === 'runner.job-error'));
  await waitFor(() => runner.status().busy === 0, { label: 'slot released after the rejection' });
  assert.deepEqual(runner.status().currentJobIds, []);
});


test('runner: onSettled runs once per settled run and a throwing hook cannot break the loop', { timeout: 20000 }, async (t) => {
  const calls = [];
  const h = await setup(t, {
    runnerOptions: {
      onSettled: ({ id, result }) => {
        calls.push({ id, status: result?.status ?? null });
        throw new Error('hook boom');
      },
    },
  });
  await h.runner.start();

  const first = await h.createJob();
  await waitFor(async () => (await h.store.get(first.id)).status === 'succeeded', { label: 'first' });
  const second = await h.createJob({ target: 'second' });
  await waitFor(async () => (await h.store.get(second.id)).status === 'succeeded', { label: 'second' });
  // The worker writes the terminal record before the runner's settle() calls the
  // hook, so under load the status wait can resolve inside that window: wait for
  // the hook calls themselves instead.
  await waitFor(() => calls.length === 2, { label: 'both settled hooks' });

  assert.deepEqual(
    calls.map((call) => call.id).sort(),
    [first.id, second.id].sort(),
  );
  assert.ok(calls.every((call) => call.status === 'succeeded'));
  assert.ok(h.log.entries.some((entry) => entry.event === 'runner.on-settled-failed'));
});
