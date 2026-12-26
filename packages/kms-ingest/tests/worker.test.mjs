// tests/worker.test.mjs — the worker subprocess contract: argv, child env,
// log capture, stage progress, exit classification, timeout/cancel escalation
// and the packaging-before-succeeded rule, all against the fake ingest CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { REPO_ROOT, loadConfig } from '../src/config.mjs';
import { createJobRecord, validateJobRecord } from '../src/job.mjs';
import { PackagingError } from '../src/packager.mjs';
import { createPublisher } from '../src/publish.mjs';
import { JobStore } from '../src/store.mjs';
import { createWorker } from '../src/worker.mjs';

const FAKE_CLI = 'packages/kms-ingest/tests/fixtures/fake-ingest.mjs';
const AT = Date.parse('2026-12-21T13:55:00.123Z');
const ID = 'job_20261221135500_ab12cd34';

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

async function waitFor(predicate, { timeout = 5000, interval = 10 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error('waitFor timed out');
}

async function setup(t, { overrides = {}, options = {}, input = {}, workerOptions = {}, seed = null } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-worker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = captureLog();
  const store = await JobStore.open({ dataRoot: root, now: Date.now, log });
  t.after(() => store.close());

  const config = loadConfig({ env: {} }).config;
  config.pipeline.ingestCli = FAKE_CLI;
  config.workers.pollMs = 20;
  config.workers.killGraceMs = 100;
  config.limits.maxJobDurationMs = 10000;
  Object.assign(config.pipeline, overrides.pipeline ?? {});
  Object.assign(config.workers, overrides.workers ?? {});
  Object.assign(config.limits, overrides.limits ?? {});

  const staged = path.join(store.tmpDir, 'upload.pdf');
  await writeFile(staged, '%PDF-1.4 worker');
  const record = createJobRecord({
    id: ID,
    at: AT,
    input: { filename: 'manual.pdf', size: 16, sha256: 'a'.repeat(64), ...input },
    options: { until: 'S6', profile: 'default', target: 'manual', priority: 0, ...options },
    retentionMs: 604800000,
    maxAttempts: 3,
  });
  await store.findOrCreate({
    makeRecord: () => structuredClone(record),
    contentKey: record.contentKey,
    stagedInput: staged,
  });
  if (seed) await seed({ store, record });
  const job = await store.claimNext({ at: AT + 1000, totalStages: config.pipeline.stages.length });
  const paths = await store.jobPaths(job);
  const worker = createWorker({ store, config, log, now: Date.now, ...workerOptions });
  return { root, store, config, log, job, paths, worker };
}

test('worker: a successful run packages and records succeeded', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'success', FAKE_INGEST_STAGES: 'S0-structure-source,S1-classify' });
  const { store, job, paths, worker } = await setup(t);

  const result = await worker.run(job);
  assert.equal(result.outcome, 'succeeded');
  assert.equal(result.status, 'succeeded');
  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  assert.ok(result.durationMs >= 0);
  assert.equal(result.workdir, path.join(paths.outputRoot, 'manual'));

  const record = await store.get(job.id);
  validateJobRecord(record);
  assert.equal(record.status, 'succeeded');
  assert.equal(record.exitCode, 0);
  assert.equal(record.error, null);
  assert.deepEqual(record.progress, {
    stage: 'S1-classify',
    stageIndex: 2,
    totalStages: 8,
    updatedAt: record.progress.updatedAt,
  });
  assert.deepEqual(record.result, result.result);
  assert.equal(record.result.workdir, 'manual');
  assert.equal(record.result.zip.filename, `manual-${job.id.slice(-8)}.zip`);
  assert.equal(record.result.files.count, 2);
  assert.ok(record.result.files.bytes > 0);
  assert.equal(record.result.converter, null, 'no conversion/meta.yaml in a PDF workdir');
  assert.equal(record.result.published, null);
  assert.equal(existsSync(paths.resultPath), true);
  assert.equal(existsSync(paths.manifestPath), true);

  const logText = await readFile(paths.logPath, 'utf8');
  assert.match(logText, /^\[out\] \[\d{2}:\d{2}:\d{2} analyzed-pipeline\] >>> S0-structure-source$/m);
  assert.match(logText, /^\[out\] \[\d{2}:\d{2}:\d{2} analyzed-pipeline\] <<< S1-classify done in 0s$/m);
});

test('worker: a halt carries exit code 2 and sorted workitem paths', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'halt' });
  const { store, job, paths, worker } = await setup(t);

  const result = await worker.run(job);
  assert.equal(result.outcome, 'pipeline-halt');
  assert.equal(result.status, 'failed');
  assert.equal(result.exitCode, 2);
  assert.equal(result.error.reason, 'pipeline-halt');
  assert.equal(result.error.exitCode, 2);
  assert.deepEqual(result.error.details.workitems, ['S1-classify.yaml', 'S2-convert.yaml']);
  assert.equal(existsSync(paths.resultPath), false);

  const record = await store.get(job.id);
  validateJobRecord(record);
  assert.equal(record.status, 'failed');
  assert.equal(record.exitCode, 2);
  assert.deepEqual(record.error, result.error);
});

test('worker: exit 3 and exit 1 are pipeline-failed with the code', { timeout: 15000 }, async (t) => {
  for (const [mode, code] of [
    ['fail', 3],
    ['usage-fail', 1],
  ]) {
    setEnv(t, { FAKE_INGEST_MODE: mode });
    const { store, job, worker } = await setup(t);
    const result = await worker.run(job);
    assert.equal(result.outcome, 'pipeline-failed', mode);
    assert.equal(result.status, 'failed');
    assert.equal(result.exitCode, code);
    assert.equal(result.error.reason, 'pipeline-failed');
    assert.equal(result.error.exitCode, code);
    assert.equal(result.error.details.code, code);
    assert.ok(Array.isArray(result.error.details.tail));
    const record = await store.get(job.id);
    validateJobRecord(record);
    assert.equal(record.exitCode, code);
    await store.close();
  }
});

test('worker: timeout sends SIGTERM then SIGKILL and records timeout', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'hang', FAKE_INGEST_IGNORE_TERM: '1' });
  const { store, job, paths, worker } = await setup(t, {
    // The deadline must be well past child startup: a SIGTERM that arrives
    // before the fixture installed its handler would kill it with SIGTERM and
    // the TERM->KILL escalation would never be exercised.
    overrides: { limits: { maxJobDurationMs: 1500 }, workers: { killGraceMs: 100 } },
  });
  const timeoutsBefore = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;

  const result = await worker.run(job);
  assert.equal(result.outcome, 'timeout');
  assert.equal(result.error.reason, 'timeout');
  assert.equal(result.error.exitCode, null);
  assert.ok(result.durationMs >= 1500, `durationMs ${result.durationMs} respects the deadline`);
  assert.ok(result.durationMs < 10000, `durationMs ${result.durationMs} is bounded`);
  assert.equal(result.signal, 'SIGKILL', 'the ignored SIGTERM escalates to SIGKILL');
  assert.equal(existsSync(path.join(paths.outputRoot, 'manual', 'term-received')), true);

  const record = await store.get(job.id);
  validateJobRecord(record);
  assert.equal(record.status, 'failed');
  assert.equal(record.exitCode, null);
  assert.equal(record.error.reason, 'timeout');

  const timeoutsAfter = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  assert.ok(timeoutsAfter <= timeoutsBefore, `worker left ${timeoutsAfter - timeoutsBefore} timer(s) behind`);
});

test('worker: a durable cancel flag is polled, actor api, TERM then KILL', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'hang', FAKE_INGEST_IGNORE_TERM: '1' });
  const { store, job, paths, worker } = await setup(t);

  const running = worker.run(job);
  await waitFor(() => existsSync(path.join(paths.outputRoot, 'manual', 'state.yaml')));
  await store.update(job.id, (record) => ({ ...record, cancelRequested: true }));
  const result = await running;

  assert.equal(result.outcome, 'cancelled');
  assert.equal(result.status, 'cancelled');
  assert.equal(result.error.reason, 'cancelled');
  assert.deepEqual(result.error.details, { actor: 'api' });
  assert.equal(result.signal, 'SIGKILL');
  assert.equal(existsSync(path.join(paths.outputRoot, 'manual', 'term-received')), true);
  const record = await store.get(job.id);
  validateJobRecord(record);
  assert.equal(record.status, 'cancelled');
});

test('worker: aborting the signal cancels with actor worker', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'hang' });
  const { store, job, paths, worker } = await setup(t);
  const controller = new AbortController();

  const running = worker.run(job, { signal: controller.signal });
  await waitFor(() => existsSync(path.join(paths.outputRoot, 'manual', 'state.yaml')));
  controller.abort();
  const result = await running;

  assert.equal(result.outcome, 'cancelled');
  assert.deepEqual(result.error.details, { actor: 'worker' });
  assert.equal(existsSync(path.join(paths.outputRoot, 'manual', 'term-received')), true);
  assert.equal((await store.get(job.id)).status, 'cancelled');
});

test('worker: an external SIGKILL is pipeline-failed with details.signal', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'hang' });
  let exposed = null;
  const spawnImpl = (...args) => {
    exposed = spawn(...args);
    return exposed;
  };
  const { store, job, worker } = await setup(t, { workerOptions: { spawnImpl } });

  const running = worker.run(job);
  await waitFor(() => exposed?.pid);
  process.kill(exposed.pid, 'SIGKILL');
  const result = await running;

  assert.equal(result.outcome, 'pipeline-failed');
  assert.equal(result.exitCode, null);
  assert.equal(result.signal, 'SIGKILL');
  assert.equal(result.error.reason, 'pipeline-failed');
  assert.equal(result.error.details.signal, 'SIGKILL');
  assert.equal((await store.get(job.id)).status, 'failed');
});

test('worker: a spawn error is invalid-input', { timeout: 15000 }, async (t) => {
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = null;
    child.stderr = null;
    child.pid = undefined;
    child.kill = () => false;
    setImmediate(() => child.emit('error', Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' })));
    return child;
  };
  const { store, job, worker } = await setup(t, { workerOptions: { spawnImpl } });

  const result = await worker.run(job);
  assert.equal(result.outcome, 'invalid-input');
  assert.equal(result.error.reason, 'invalid-input');
  assert.equal(result.error.exitCode, null);
  assert.equal(result.error.details.code, 'ENOENT');
  assert.equal((await store.get(job.id)).status, 'failed');
});

test('worker: a missing input fails before spawning', { timeout: 15000 }, async (t) => {
  let spawned = false;
  const spawnImpl = () => {
    spawned = true;
    throw new Error('must not spawn');
  };
  const { job, paths, worker } = await setup(t, { workerOptions: { spawnImpl } });
  await rm(paths.inputPath);

  const result = await worker.run(job);
  assert.equal(spawned, false);
  assert.equal(result.outcome, 'invalid-input');
  assert.equal(result.error.reason, 'invalid-input');
  assert.equal(result.error.details.path, paths.inputPath);
  assert.equal(result.durationMs, 0);
});

test('worker: argv and child env are exact', { timeout: 15000 }, async (t) => {
  setEnv(t, {
    FAKE_INGEST_MODE: 'success',
    PDF_PIPELINE_TOKEN: 'secret-token',
    PDF_PIPELINE_TOKEN_PREVIOUS: 'old-token',
    PDF_PIPELINE_CALLBACK_SECRET: 'callback-secret',
    KEEP_ME: 'yes',
  });
  let captured = null;
  const spawnImpl = (command, argv, options) => {
    captured = { command, argv, options };
    return spawn(command, argv, options);
  };
  const { store, job, paths, worker } = await setup(t, {
    options: { until: 'S3', profile: 'fast' },
    overrides: { pipeline: { profiles: { fast: 'packages/kms-ingest/profiles/fast.json' } } },
    seed: async ({ store: seededStore, record }) => {
      await seededStore.update(record.id, (current) => ({ ...current, attempts: 1 }));
    },
    workerOptions: { spawnImpl },
  });
  await mkdir(path.join(paths.outputRoot, 'manual'), { recursive: true });
  await writeFile(path.join(paths.outputRoot, 'manual', 'state.yaml'), 'pipeline: analyzed-pipeline-v1\n');

  await worker.run(job);
  assert.equal(captured.command, process.execPath);
  assert.deepEqual(captured.argv, [
    path.resolve(REPO_ROOT, FAKE_CLI),
    '--input',
    paths.inputPath,
    '--output',
    paths.outputRoot,
    '--target',
    'manual',
    '--until',
    'S3',
    '--config',
    'packages/kms-ingest/profiles/fast.json',
    '--resume',
  ]);
  assert.equal(captured.options.cwd, REPO_ROOT);
  assert.deepEqual(captured.options.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(captured.options.env.PDF_PIPELINE_TOKEN, undefined);
  assert.equal(captured.options.env.PDF_PIPELINE_TOKEN_PREVIOUS, undefined);
  assert.equal(captured.options.env.PDF_PIPELINE_CALLBACK_SECRET, undefined);
  assert.equal(captured.options.env.KEEP_ME, 'yes');
  assert.equal((await store.get(job.id)).attempts, 2);
});

test('worker: default options pass until but no config or resume', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  let captured = null;
  const spawnImpl = (command, argv, options) => {
    captured = { command, argv, options };
    return spawn(command, argv, options);
  };
  const { job, paths, worker } = await setup(t, { workerOptions: { spawnImpl } });
  await worker.run(job);
  assert.deepEqual(captured.argv, [
    path.resolve(REPO_ROOT, FAKE_CLI),
    '--input',
    paths.inputPath,
    '--output',
    paths.outputRoot,
    '--target',
    'manual',
    '--until',
    'S6',
  ]);
});

test('worker: junk output is ignored and packaging still succeeds', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'nonsense' });
  const { store, job, worker } = await setup(t);
  const result = await worker.run(job);
  assert.equal(result.outcome, 'succeeded');
  const record = await store.get(job.id);
  assert.deepEqual(record.progress, {
    stage: null,
    stageIndex: 0,
    totalStages: 8,
    updatedAt: record.progress.updatedAt,
  });
});

test('worker: a packager throw is packaging-failed and never succeeded', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  const { store, config, log, job } = await setup(t);
  const finishCalls = [];
  const realFinish = store.finish;
  store.finish = async (id, payload) => {
    finishCalls.push(payload.status);
    return realFinish(id, payload);
  };
  const worker = createWorker({
    store,
    config,
    log,
    now: Date.now,
    packager: async () => {
      throw new PackagingError('workdir-missing', 'no workdir');
    },
  });

  const result = await worker.run(job);
  assert.equal(result.outcome, 'packaging-failed');
  assert.equal(result.status, 'failed');
  assert.equal(result.error.reason, 'packaging-failed');
  assert.equal(result.error.details.reason, 'workdir-missing');
  assert.deepEqual(finishCalls, ['failed']);
  assert.equal(finishCalls.includes('succeeded'), false);
  const record = await store.get(job.id);
  assert.equal(record.status, 'failed');
  assert.equal(record.result, null);
});

// --- M3-WI10: publication handoff -------------------------------------------

test('worker: a succeeded job publishes and keeps the succeeded status', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  const { root, store, config, log, job } = await setup(t);
  config.publish.enabled = true;
  config.publish.analyzedRoot = path.join(root, 'analyzed');
  const publisher = createPublisher({ store, config, log, now: Date.now });
  const worker = createWorker({ store, config, log, now: Date.now, publisher });

  const result = await worker.run(job);
  assert.equal(result.status, 'succeeded');
  const record = await store.get(job.id);
  assert.equal(record.status, 'succeeded');
  assert.equal(record.result.published.status, 'succeeded');
  assert.equal(record.result.published.target, 'manual');
  assert.equal(existsSync(path.join(root, 'analyzed', 'manual', 'state.yaml')), true);
});

test('worker: a publication failure is recorded, never thrown', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  const { root, store, config, log, job } = await setup(t);
  config.publish.enabled = true;
  config.publish.analyzedRoot = path.join(root, 'analyzed');
  await mkdir(path.join(root, 'analyzed', 'manual'), { recursive: true });
  const publisher = createPublisher({ store, config, log, now: Date.now });
  const worker = createWorker({ store, config, log, now: Date.now, publisher });

  const result = await worker.run(job);
  assert.equal(result.status, 'succeeded');
  const record = await store.get(job.id);
  assert.equal(record.status, 'succeeded');
  assert.equal(record.result.published.status, 'failed');
  assert.equal(record.result.published.error, 'target-exists');
});

test('worker: publish.enabled writes the retrieval overlay for a default-profile job', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  let captured = null;
  const spawnImpl = (command, argv, options) => {
    captured = { command, argv, options };
    return spawn(command, argv, options);
  };
  const { root, store, config, log, job, paths, worker } = await setup(t, { workerOptions: { spawnImpl } });
  config.publish.enabled = true;
  config.publish.analyzedRoot = path.join(root, 'analyzed');
  const publisher = createPublisher({ store, config, log, now: Date.now });
  const publishing = createWorker({ store, config, log, now: Date.now, spawnImpl, publisher });

  await publishing.run(job);
  const overlayPath = path.join(paths.jobDir, 'service-overlay.json');
  assert.deepEqual(captured.argv.slice(-2), ['--config', overlayPath]);
  assert.deepEqual(JSON.parse(await readFile(overlayPath, 'utf8')), { retrieval: { index: false } });
});

// --- M1-WI10: converter provenance -----------------------------------------

async function runWithMeta(t, meta) {
  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  const { store, config, log, job, paths } = await setup(t);
  const workdir = path.join(paths.outputRoot, 'manual');
  await mkdir(path.join(workdir, 'conversion'), { recursive: true });
  if (meta !== null) {
    await writeFile(path.join(workdir, 'conversion', 'meta.yaml'), meta);
  }
  const worker = createWorker({
    store,
    config,
    log,
    now: Date.now,
    packager: async ({ job: claimed }) => ({
      workdir,
      zip: { size: 10, sha256: 'b'.repeat(64), filename: `manual-${claimed.id.slice(-8)}.zip` },
      files: { count: 1, bytes: 5 },
    }),
  });
  const result = await worker.run(job);
  assert.equal(result.status, 'succeeded');
  return { store, job, result, record: await store.get(job.id) };
}

test('worker: converter provenance is recorded from conversion/meta.yaml', { timeout: 15000 }, async (t) => {
  const { result, record } = await runWithMeta(
    t,
    ['format: docx', 'converter:', '  engine: nop-cli', "  version: '2.0'", 'source:', '  name: a.docx', ''].join('\n'),
  );
  assert.deepEqual(result.result.converter, { engine: 'nop-cli', version: '2.0' });
  assert.deepEqual(record.result.converter, { engine: 'nop-cli', version: '2.0' });
  assert.equal(record.status, 'succeeded');
});

test('worker: a docx result manifest carries the converter read before packaging', { timeout: 15000 }, async (t) => {
  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  const { store, config, log, job, paths } = await setup(t, {
    input: {
      filename: 'manual.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      format: 'docx',
      detectedBy: 'content-type+extension',
    },
  });
  const worker = createWorker({ store, config, log, now: Date.now });

  const result = await worker.run(job);
  assert.equal(result.status, 'succeeded');
  const manifest = JSON.parse(await readFile(paths.manifestPath, 'utf8'));
  assert.equal(manifest.input.format, 'docx');
  assert.deepEqual(manifest.converter, { engine: 'fake-docx', version: '1.0' });
  const record = await store.get(job.id);
  assert.deepEqual(record.result.converter, manifest.converter, 'record and manifest agree');
});

test('worker: a missing, malformed or path-bearing meta.yaml records converter null', { timeout: 30000 }, async (t) => {
  for (const meta of [
    null,
    'format: docx\n',
    'converter:\n  engine: nop-cli\n',
    'converter:\n  engine: /usr/bin/nop-cli\n  version: 1\n',
    'not: [valid',
  ]) {
    const { result, record } = await runWithMeta(t, meta);
    assert.equal(result.result.converter, null, JSON.stringify(meta));
    assert.equal(record.result.converter, null, JSON.stringify(meta));
    assert.equal(record.status, 'succeeded');
  }
});
