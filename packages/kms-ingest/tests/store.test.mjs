// tests/store.test.mjs — the job record schema, the data-root lock and the
// durable store: identity, validation, transitions, replay, paging and crash
// shapes (corrupt records, orphans, missing input, concurrent creation).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { JOB_STATES } from '../src/contract.mjs';
import {
  ACTIVE_STATUSES,
  JOB_ID_RE,
  SCHEMA_VERSION,
  TERMINAL_STATUSES,
  assertJobId,
  callbackSummary,
  canonicalJson,
  contentKey,
  createJobRecord,
  idempotencyKeyHash,
  newJobId,
  normalizeTarget,
  validateJobRecord,
  withStatus,
} from '../src/job.mjs';
import {
  DataRootLockedError,
  acquireDataRootLock,
  releaseDataRootLock,
} from '../src/lock.mjs';
import {
  CorruptJobRecordError,
  IllegalTransitionError,
  InvalidCursorError,
  InvalidJobIdError,
  JobConflictError,
  JobNotFoundError,
  KeyUsedBySingleJobError,
  JobStore,
  QueueFullError,
  RetryExhaustedError,
} from '../src/store.mjs';
import { IncompleteBatchError } from '../src/batches.mjs';

const AT = Date.parse('2026-12-21T13:55:00.123Z');
const SHA = 'a'.repeat(64);
const ID = 'job_20261221135500_ab12cd34';
const ZIP_SHA = 'b'.repeat(64);
const RETENTION = 604800000;
const HOST = 'test-host';

function clock(start = AT) {
  let value = start;
  const now = () => value;
  now.advance = (ms) => {
    value += ms;
    return value;
  };
  now.set = (ms) => {
    value = ms;
    return value;
  };
  return now;
}

function idGenerator() {
  let n = 0;
  return () => newJobId(() => AT, () => (n++).toString(16).padStart(8, '0'));
}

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

async function tempRoot(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function openStore(t, { dataRoot, now = clock(), log } = {}) {
  const root = dataRoot ?? (await tempRoot(t));
  const store = await JobStore.open({ dataRoot: root, now, log });
  t.after(() => store.close());
  return { store, dataRoot: root, now };
}

function baseRecord(overrides = {}) {
  return createJobRecord({
    id: ID,
    at: AT,
    input: { filename: 'manual.pdf', size: 1234, sha256: SHA },
    options: { until: 'S6', profile: 'default', target: 'manual', priority: 0 },
    idempotencyKeyHash: null,
    retentionMs: RETENTION,
    maxAttempts: 3,
    ...overrides,
  });
}

const RESULT = Object.freeze({
  workdir: 'manual',
  zip: { size: 10, sha256: ZIP_SHA, filename: 'manual-ab12cd34.zip' },
  files: { count: 2, bytes: 5 },
  published: null,
});

const CANCELLED_ERROR = () =>
  ({ reason: 'cancelled', message: 'Job cancelled', exitCode: null, details: { actor: 'api' } });
const FAILED_ERROR = () => ({ reason: 'pipeline-failed', message: 'boom', exitCode: 3 });

function runningRecord() {
  return withStatus(baseRecord(), 'running', {}, { at: AT + 1000 });
}

function succeededRecord() {
  return withStatus(
    runningRecord(),
    'succeeded',
    { exitCode: 0, result: structuredClone(RESULT) },
    { at: AT + 2000 },
  );
}

function failedRecord() {
  return withStatus(
    runningRecord(),
    'failed',
    { exitCode: 3, error: FAILED_ERROR() },
    { at: AT + 2000 },
  );
}

function cancelledRecord() {
  return withStatus(baseRecord(), 'cancelled', { error: CANCELLED_ERROR() }, { at: AT + 1000 });
}

function expiredRecord() {
  return withStatus(succeededRecord(), 'expired', {}, { at: AT + 3000 });
}

function fixtureFor(status) {
  switch (status) {
    case 'queued':
      return baseRecord();
    case 'running':
      return runningRecord();
    case 'succeeded':
      return succeededRecord();
    case 'failed':
      return failedRecord();
    case 'cancelled':
      return cancelledRecord();
    case 'expired':
      return expiredRecord();
    default:
      throw new Error(`no fixture for ${status}`);
  }
}

function fieldsFor(status) {
  switch (status) {
    case 'running':
    case 'queued':
    case 'expired':
      return {};
    case 'succeeded':
      return { exitCode: 0, result: structuredClone(RESULT) };
    case 'failed':
      return { exitCode: 3, error: FAILED_ERROR() };
    case 'cancelled':
      return { error: CANCELLED_ERROR() };
    default:
      throw new Error(`no fields for ${status}`);
  }
}

// A real short-lived child pid can be reused by concurrent test workers under load,
// flipping pidAlive() from false to true mid-test. 999999 is above the platform pid
// ceiling (macOS kern.maxproc / Linux pid_max default), so it stays a stable dead-owner
// sentinel; the remaining takeover race lives in src/lock.mjs restore/confirm.
const DEAD_PID = 999999;

async function deadPid() {
  assert.notEqual(DEAD_PID, process.pid, 'dead pid sentinel must not be the test process');
  try {
    process.kill(DEAD_PID, 0);
    assert.fail('dead pid sentinel must not be alive');
  } catch (err) {
    assert.equal(err.code, 'ESRCH', 'dead pid sentinel must not be alive');
  }
  return DEAD_PID;
}

const LOCK_VERSION = 'test-version';

function lockOwner(overrides = {}) {
  return {
    pid: process.pid,
    host: HOST,
    startedAt: new Date(AT).toISOString(),
    version: LOCK_VERSION,
    ...overrides,
  };
}

async function writeLock(lockPath, owner) {
  await writeFile(lockPath, typeof owner === 'string' ? owner : JSON.stringify(owner));
}

async function readLock(lockPath) {
  return JSON.parse(await readFile(lockPath, 'utf8'));
}

// ---------------------------------------------------------------------------
// job record model
// ---------------------------------------------------------------------------

test('newJobId formats a UTC stamp plus injected hex and rejects a bad generator', () => {
  const generated = newJobId(() => AT, () => 'ab12cd34');
  assert.equal(generated, 'job_20261221135500_ab12cd34');
  assert.match(generated, JOB_ID_RE);

  const withDefault = newJobId(() => AT);
  assert.match(withDefault, JOB_ID_RE);

  assert.throws(() => newJobId(() => AT, () => 'AB12CD34'), TypeError);
  assert.throws(() => newJobId(() => AT, () => 'abc'), TypeError);
  assert.throws(() => newJobId(() => AT, () => 42), TypeError);
});

test('assertJobId is the one path guard', () => {
  assert.equal(assertJobId(ID), ID);
  for (const bad of ['', 'job_x', 'job_20261221135500_AB12CD34', '../job_20261221135500_ab12cd34', null, 7]) {
    assert.throws(() => assertJobId(bad), (err) => {
      assert.ok(err instanceof InvalidJobIdError);
      assert.equal(err.code, 'invalid-job-id');
      return true;
    });
  }
});

test('canonicalJson sorts keys recursively and preserves array order', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, 1] } }), '{"a":{"c":[3,1],"d":2},"b":1}');
  assert.equal(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1 }));
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
});

test('contentKey is output identity: stable, sha256-framed and priority-free', () => {
  const parts = { sha256: SHA, until: 'S6', profile: 'default', target: 'manual' };
  const key = contentKey(parts);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key, contentKey({ ...parts }));
  assert.equal(
    key,
    createHash('sha256')
      .update('{"profile":"default","sha256":"' + SHA + '","target":"manual","until":"S6"}')
      .digest('hex'),
  );
  assert.notEqual(key, contentKey({ ...parts, target: 'other' }));
  assert.notEqual(key, contentKey({ ...parts, until: 'S3' }));
});

test('normalizeTarget produces a safe path segment for every documented example', () => {
  assert.equal(normalizeTarget('my report'), 'my-report');
  assert.equal(normalizeTarget('报告'), 'upload');
  assert.equal(normalizeTarget('..'), 'upload');
  assert.equal(normalizeTarget('.hidden'), 'hidden');
  assert.equal(normalizeTarget('a'.repeat(100)), 'a'.repeat(64));
  assert.equal(normalizeTarget(''), 'upload');
  assert.equal(normalizeTarget('-._'), 'upload');
  assert.equal(normalizeTarget('../x'), 'x');
  assert.match(normalizeTarget('...pdf'), /^[A-Za-z0-9]/);
});

test('idempotencyKeyHash is sha256 of the received header value, lowercase hex', () => {
  const vector = 'idem-key-12345678';
  assert.equal(
    idempotencyKeyHash(vector),
    createHash('sha256').update(vector).digest('hex'),
  );
  // fixed vector: sha256("idem-key-12345678")
  assert.equal(idempotencyKeyHash(vector), '32fe3b90c9df06e261702832a9240680ab3d800520af691bae9b4f0774ad4bdf');
  assert.notEqual(idempotencyKeyHash('a'), idempotencyKeyHash('a '));
  assert.throws(() => idempotencyKeyHash(null), TypeError);
});

test('createJobRecord is the exact closed field set with pinned initial values', () => {
  const record = baseRecord();
  assert.deepEqual(Object.keys(record).sort(), [
    'attempts',
    'batchId',
    'batchSize',
    'callback',
    'cancelRequested',
    'contentKey',
    'createdAt',
    'error',
    'exitCode',
    'expiredAt',
    'expiresAt',
    'finishedAt',
    'id',
    'idempotencyKeyHash',
    'input',
    'maxAttempts',
    'options',
    'progress',
    'result',
    'schemaVersion',
    'startedAt',
    'status',
    'updatedAt',
  ]);
  assert.equal(record.schemaVersion, SCHEMA_VERSION);
  assert.equal(record.status, 'queued');
  assert.equal(record.createdAt, new Date(AT).toISOString());
  assert.equal(record.updatedAt, record.createdAt);
  assert.equal(record.startedAt, null);
  assert.equal(record.finishedAt, null);
  assert.deepEqual(record.input, {
    filename: 'manual.pdf',
    size: 1234,
    sha256: SHA,
    contentType: 'application/pdf',
  });
  assert.deepEqual(record.options, {
    until: 'S6',
    profile: 'default',
    target: 'manual',
    priority: 0,
  });
  assert.equal(record.attempts, 0);
  assert.equal(record.maxAttempts, 3);
  assert.equal(record.expiresAt, new Date(AT + RETENTION).toISOString());
  assert.equal(record.expiredAt, null);
  assert.equal(record.idempotencyKeyHash, null);
  assert.equal(record.batchId, null);
  assert.equal(record.batchSize, null);
  assert.equal(record.callback, null);
  assert.equal(record.contentKey, contentKey({ sha256: SHA, until: 'S6', profile: 'default', target: 'manual' }));
  validateJobRecord(record);
});

test('validateJobRecord accepts every status fixture and preserves unknown fields', () => {
  for (const status of JOB_STATES) {
    const record = fixtureFor(status);
    assert.equal(validateJobRecord(record), record);
    assert.equal(record.status, status);
    const withFuture = { ...record, futureField: { nested: true } };
    assert.deepEqual(validateJobRecord(withFuture).futureField, { nested: true });
  }
  assert.deepEqual([...ACTIVE_STATUSES], ['queued', 'running']);
  assert.deepEqual([...TERMINAL_STATUSES], ['succeeded', 'failed', 'cancelled', 'expired']);
});

test('validateJobRecord rejects schema and per-status violations', () => {
  const rejects = (record, label) => {
    assert.throws(() => validateJobRecord(record), undefined, label);
  };

  rejects({ ...baseRecord(), schemaVersion: 2 }, 'unsupported schemaVersion');
  rejects({ ...baseRecord(), status: 'nope' }, 'unknown status');
  rejects({ ...baseRecord(), id: 'job_bad' }, 'bad id');

  rejects({ ...baseRecord(), startedAt: new Date(AT).toISOString() }, 'queued with startedAt');
  rejects({ ...baseRecord(), expiresAt: null }, 'missing expiresAt');
  rejects({ ...runningRecord(), attempts: 0 }, 'running without attempts');
  rejects({ ...runningRecord(), finishedAt: new Date(AT).toISOString() }, 'running with finishedAt');
  rejects({ ...succeededRecord(), result: null }, 'succeeded without result');
  rejects({ ...succeededRecord(), exitCode: null }, 'succeeded without exitCode');
  rejects({ ...succeededRecord(), error: FAILED_ERROR() }, 'succeeded with error');
  rejects({ ...failedRecord(), result: structuredClone(RESULT) }, 'failed with result');
  rejects(
    { ...failedRecord(), error: { reason: 'nope', message: 'x', exitCode: null } },
    'failed with an unregistered reason',
  );
  rejects({ ...cancelledRecord(), error: { ...CANCELLED_ERROR(), reason: 'pipeline-failed' } }, 'cancelled reason mismatch');
  rejects({ ...cancelledRecord(), error: { ...CANCELLED_ERROR(), details: {} } }, 'cancelled without actor');
  rejects({ ...expiredRecord(), expiredAt: null }, 'expired without expiredAt');
  rejects({ ...expiredRecord(), finishedAt: null }, 'expired without finishedAt');

  rejects({ ...baseRecord(), batchId: BATCH }, 'batchId without batchSize');
  rejects({ ...baseRecord(), batchSize: 2 }, 'batchSize without batchId');
  rejects({ ...baseRecord(), batchId: 'bat_bad', batchSize: 2 }, 'malformed batchId');
  rejects({ ...baseRecord(), batchId: BATCH, batchSize: 1 }, 'batchSize below 2');
  rejects({ ...baseRecord(), batchId: BATCH, batchSize: 2.5 }, 'non-integer batchSize');
});

test('validateJobRecord confines target and filename', () => {
  const rejects = (patch) => assert.throws(() => validateJobRecord({ ...baseRecord(), ...patch }));

  rejects({ options: { ...baseRecord().options, target: 'bad target' } });
  rejects({ options: { ...baseRecord().options, target: '..' } });
  rejects({ options: { ...baseRecord().options, target: '.hidden' } });
  rejects({ options: { ...baseRecord().options, target: 'a'.repeat(65) } });

  rejects({ input: { ...baseRecord().input, filename: '../x.pdf' } });
  rejects({ input: { ...baseRecord().input, filename: 'a/b.pdf' } });
  rejects({ input: { ...baseRecord().input, filename: 'a\\b.pdf' } });
  rejects({ input: { ...baseRecord().input, filename: 'a\u0000b.pdf' } });
  rejects({ input: { ...baseRecord().input, filename: 'report.txt' } });
  rejects({ input: { ...baseRecord().input, filename: `${'a'.repeat(181)}.pdf` } });
  rejects({ input: { ...baseRecord().input, size: 0 } });
  rejects({ input: { ...baseRecord().input, sha256: 'ABC' } });
  rejects({ input: { ...baseRecord().input, contentType: 'text/plain' } });
});

test('withStatus implements exactly the owner-doc transition table', () => {
  const allowed = new Set([
    'queued>running',
    'queued>cancelled',
    'running>succeeded',
    'running>failed',
    'running>cancelled',
    'failed>queued',
    'cancelled>queued',
    'succeeded>expired',
    'failed>expired',
    'cancelled>expired',
  ]);

  for (const from of JOB_STATES) {
    for (const to of JOB_STATES) {
      const pair = `${from}>${to}`;
      if (allowed.has(pair)) {
        const next = withStatus(fixtureFor(from), to, fieldsFor(to), { at: AT + 5000 });
        assert.equal(next.status, to, pair);
        assert.notEqual(next, fixtureFor(from), 'returns a new record');
        validateJobRecord(next);
      } else {
        assert.throws(
          () => withStatus(fixtureFor(from), to, fieldsFor(to), { at: AT + 5000 }),
          (err) => {
            assert.ok(err instanceof IllegalTransitionError, `${pair}: ${err?.name}`);
            assert.equal(err.code, 'illegal-transition');
            assert.deepEqual(err.details, { from, to });
            return true;
          },
          pair,
        );
      }
    }
  }
});

test('withStatus pins field clearing, auto-set fields and attempts semantics', () => {
  const start = AT + 1000;

  const running = withStatus(baseRecord(), 'running', {}, { at: start });
  assert.equal(running.startedAt, new Date(start).toISOString());
  assert.equal(running.updatedAt, new Date(start).toISOString());
  assert.equal(running.attempts, 1);

  const cancelledFromRunning = withStatus(running, 'cancelled', { error: CANCELLED_ERROR() }, { at: start + 1 });
  assert.equal(cancelledFromRunning.attempts, running.attempts, 'cancel never increments attempts');
  assert.equal(cancelledFromRunning.finishedAt, new Date(start + 1).toISOString());

  const failed = withStatus(running, 'failed', { exitCode: 3, error: FAILED_ERROR() }, { at: start + 2 });
  const retried = withStatus(failed, 'queued', {}, { at: start + 3 });
  assert.equal(retried.attempts, 1, 'retry keeps attempts');
  assert.equal(retried.startedAt, null);
  assert.equal(retried.finishedAt, null);
  assert.equal(retried.exitCode, null);
  assert.equal(retried.error, null);
  assert.equal(retried.result, null);
  assert.equal(retried.expiredAt, null);
  assert.equal(retried.cancelRequested, false);
  assert.equal(retried.updatedAt, new Date(start + 3).toISOString());

  const expired = withStatus(succeededRecord(), 'expired', {}, { at: start + 4 });
  assert.equal(expired.finishedAt, succeededRecord().finishedAt, 'expire keeps finishedAt');
  assert.equal(expired.expiredAt, new Date(start + 4).toISOString());

  assert.throws(() => withStatus(baseRecord(), 'running', { exitCode: 0 }, { at: start }), TypeError);
  assert.throws(() => withStatus(baseRecord(), 'cancelled', { result: structuredClone(RESULT) }, { at: start }), TypeError);
  assert.throws(() => withStatus(baseRecord(), 'running', {}, { at: 'now' }), TypeError);
});

// ---------------------------------------------------------------------------
// data-root lock
// ---------------------------------------------------------------------------

test('lock: absent file is acquired with the exact owner content and released only by its owner', async (t) => {
  const root = await tempRoot(t);
  const lockPath = path.join(root, 'server.lock');

  const acquired = await acquireDataRootLock({ lockPath, pid: process.pid, host: HOST, now: () => AT, version: LOCK_VERSION });
  assert.equal(acquired.startedAt, new Date(AT).toISOString());
  assert.deepEqual(await readLock(lockPath), lockOwner());

  assert.equal(
    await releaseDataRootLock({ lockPath, pid: process.pid + 1, startedAt: acquired.startedAt }),
    false,
  );
  assert.ok(existsSync(lockPath), 'a non-owner release keeps the lock');

  assert.equal(await releaseDataRootLock({ lockPath, pid: process.pid, startedAt: acquired.startedAt }), true);
  assert.equal(existsSync(lockPath), false);
  assert.equal(await releaseDataRootLock({ lockPath, pid: process.pid, startedAt: acquired.startedAt }), false);
});

test('lock: a live owner on this host is refused', async (t) => {
  const root = await tempRoot(t);
  const lockPath = path.join(root, 'server.lock');
  await writeLock(lockPath, lockOwner());

  await assert.rejects(
    acquireDataRootLock({ lockPath, pid: process.pid, host: HOST, now: () => AT, version: LOCK_VERSION }),
    (err) => {
      assert.ok(err instanceof DataRootLockedError);
      assert.equal(err.code, 'data-root-locked');
      assert.equal(err.details.reason, 'held');
      assert.equal(err.details.owner.pid, process.pid);
      return true;
    },
  );
  assert.deepEqual(await readLock(lockPath), lockOwner());
});

test('lock: a foreign host is never stolen, even with a dead pid', async (t) => {
  const root = await tempRoot(t);
  const lockPath = path.join(root, 'server.lock');
  const foreign = lockOwner({ host: 'other-host', pid: await deadPid() });
  await writeLock(lockPath, foreign);

  await assert.rejects(
    acquireDataRootLock({ lockPath, pid: process.pid, host: HOST, now: () => AT, version: LOCK_VERSION }),
    (err) => {
      assert.ok(err instanceof DataRootLockedError);
      assert.equal(err.details.reason, 'foreign-host');
      assert.deepEqual(err.details.owner, foreign);
      return true;
    },
  );
  assert.deepEqual(await readLock(lockPath), foreign);
});

test('lock: an unreadable file requires manual removal', async (t) => {
  const root = await tempRoot(t);
  const lockPath = path.join(root, 'server.lock');
  for (const garbage of ['{not json', '{"pid":"x"}', '']) {
    await writeLock(lockPath, garbage);
    await assert.rejects(
      acquireDataRootLock({ lockPath, pid: process.pid, host: HOST, now: () => AT, version: LOCK_VERSION }),
      (err) => {
        assert.ok(err instanceof DataRootLockedError);
        assert.equal(err.details.reason, 'unreadable');
        assert.equal(err.details.owner, null);
        return true;
      },
    );
    assert.equal(await readFile(lockPath, 'utf8'), garbage);
  }
});

test('lock: a dead owner on this host is taken over and the stale file removed', async (t) => {
  const root = await tempRoot(t);
  const lockPath = path.join(root, 'server.lock');
  const dead = lockOwner({ pid: await deadPid(), startedAt: new Date(AT - 1000).toISOString() });
  await writeLock(lockPath, dead);

  const acquired = await acquireDataRootLock({ lockPath, pid: process.pid, host: HOST, now: () => AT, version: LOCK_VERSION });
  assert.equal(acquired.pid, process.pid);
  assert.deepEqual(await readLock(lockPath), lockOwner());
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.startsWith('server.lock.stale.')),
    [],
  );
});

test('lock: the takeover loser is deterministic through the afterStaleRename hook', async (t) => {
  const root = await tempRoot(t);
  const lockPath = path.join(root, 'server.lock');
  const dead = lockOwner({ pid: await deadPid() });
  await writeLock(lockPath, dead);

  const winner = lockOwner({ pid: process.pid + 1, startedAt: new Date(AT + 1).toISOString() });
  let hookRan = false;

  await assert.rejects(
    acquireDataRootLock({
      lockPath,
      pid: process.pid,
      host: HOST,
      now: () => AT,
      version: LOCK_VERSION,
      hooks: {
        afterStaleRename: async () => {
          hookRan = true;
          await writeFile(lockPath, JSON.stringify(winner), { flag: 'wx' });
        },
      },
    }),
    (err) => {
      assert.ok(err instanceof DataRootLockedError);
      assert.equal(err.details.reason, 'held');
      assert.equal(err.details.owner.pid, winner.pid);
      return true;
    },
  );
  assert.equal(hookRan, true);
  // the loser cleans up the stale file it renamed
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.startsWith('server.lock.stale.')),
    [],
  );
  assert.deepEqual(await readLock(lockPath), winner);
});

test('lock: a contender that renamed a fresh lock restores it and loses', async (t) => {
  const root = await tempRoot(t);
  const lockPath = path.join(root, 'server.lock');
  await writeLock(
    lockPath,
    lockOwner({ pid: await deadPid(), startedAt: new Date(AT - 1000).toISOString() }),
  );

  let releaseB;
  const gate = new Promise((resolve) => {
    releaseB = resolve;
  });
  let reachedResolve;
  const reached = new Promise((resolve) => {
    reachedResolve = resolve;
  });

  // B reads the stale owner, then pauses before its rename.
  const bPromise = acquireDataRootLock({
    lockPath,
    pid: process.pid,
    host: HOST,
    now: () => AT + 1,
    version: LOCK_VERSION,
    hooks: {
      beforeStaleRename: async () => {
        reachedResolve();
        await gate;
      },
    },
  });
  await reached;

  // A completes its takeover while B is paused.
  const a = await acquireDataRootLock({
    lockPath,
    pid: process.pid,
    host: HOST,
    now: () => AT,
    version: LOCK_VERSION,
  });

  // B resumes, renames A's fresh lock away, notices it is a live owner,
  // restores it and loses instead of installing a second winner.
  releaseB();
  await assert.rejects(bPromise, (err) => {
    assert.ok(err instanceof DataRootLockedError);
    assert.equal(err.details.reason, 'held');
    assert.equal(err.details.owner.pid, a.pid);
    assert.equal(err.details.owner.startedAt, a.startedAt);
    return true;
  });
  assert.deepEqual(await readLock(lockPath), lockOwner(), 'the final lock belongs to the winner');
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.startsWith('server.lock.stale.')),
    [],
  );
  assert.equal(
    await releaseDataRootLock({ lockPath, pid: process.pid, startedAt: a.startedAt }),
    true,
  );
});

test('lock: concurrent takeovers have exactly one winner (50 repetitions)', async (t) => {
  const root = await tempRoot(t);
  const lockPath = path.join(root, 'server.lock');
  const dead = await deadPid();

  for (let i = 0; i < 50; i += 1) {
    await writeLock(
      lockPath,
      lockOwner({ pid: dead, startedAt: new Date(AT - 1000).toISOString() }),
    );
    const first = AT + i * 100;
    const second = first + 1;
    const results = await Promise.allSettled([
      acquireDataRootLock({ lockPath, pid: process.pid, host: HOST, now: () => first, version: LOCK_VERSION }),
      acquireDataRootLock({ lockPath, pid: process.pid, host: HOST, now: () => second, version: LOCK_VERSION }),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    assert.equal(fulfilled.length, 1, `iteration ${i}: exactly one winner`);
    assert.equal(rejected.length, 1, `iteration ${i}: exactly one loser`);
    assert.ok(rejected[0].reason instanceof DataRootLockedError, `iteration ${i}: loser is lock-refused`);
    assert.deepEqual(
      await readLock(lockPath),
      lockOwner({ startedAt: fulfilled[0].value.startedAt }),
      `iteration ${i}: the final lock belongs to the winner`,
    );
    assert.deepEqual(
      (await readdir(root)).filter((name) => name.startsWith('server.lock.stale.')),
      [],
      `iteration ${i}: no stale files`,
    );
    assert.equal(
      await releaseDataRootLock({ lockPath, pid: process.pid, startedAt: fulfilled[0].value.startedAt }),
      true,
      `iteration ${i}: the winner releases`,
    );
    assert.equal(existsSync(lockPath), false, `iteration ${i}: released`);
  }
});

// ---------------------------------------------------------------------------
// durable store
// ---------------------------------------------------------------------------

function jobDir(dataRoot, id) {
  return path.join(dataRoot, 'jobs', id);
}

async function writeStaged(store) {
  const file = path.join(store.tmpDir, `upload-${Math.random().toString(16).slice(2)}.pdf`);
  await writeFile(file, '%PDF-1.4 staged');
  return file;
}

function recordFor({ id, at = AT, options = {}, sha256 = SHA, filename = 'manual.pdf', keyHash = null }) {
  return createJobRecord({
    id,
    at,
    input: { filename, size: 12, sha256 },
    options: { until: 'S6', profile: 'default', target: 'manual', priority: 0, ...options },
    idempotencyKeyHash: keyHash,
    retentionMs: RETENTION,
    maxAttempts: 3,
  });
}

async function createViaStore(store, { id, at = AT, options, sha256, filename, keyHash = null }) {
  const record = recordFor({ id, at, options, sha256, filename, keyHash });
  const stagedInput = await writeStaged(store);
  const outcome = await store.findOrCreate({
    makeRecord: () => structuredClone(record),
    idempotencyKeyHash: keyHash,
    contentKey: record.contentKey,
    stagedInput,
  });
  return { ...outcome, record };
}

async function seedJob(dataRoot, record, { withInput = true, rawRecord = null } = {}) {
  const dir = jobDir(dataRoot, record.id);
  await mkdir(path.join(dir, 'input'), { recursive: true });
  if (withInput) await writeFile(path.join(dir, 'input', record.input.filename), '%PDF-1.4 seed');
  await writeFile(path.join(dir, 'job.json'), rawRecord ?? `${JSON.stringify(record, null, 2)}\n`);
  return dir;
}

async function assertNoRecordTempFiles(dataRoot, id) {
  const names = await readdir(jobDir(dataRoot, id));
  assert.deepEqual(names.filter((name) => name.endsWith('.tmp')), []);
}

test('store: a created job is durable, indexed and served as clones', async (t) => {
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t);
  const id = nextId();

  const made = await createViaStore(store, { id });
  assert.equal(made.replayed, false);
  assert.equal(made.record.id, id);
  assert.deepEqual(await store.get(id), made.record);
  assert.deepEqual(await readdir(store.tmpDir), [], 'the staged upload was moved into input/');
  assert.deepEqual(await readdir(jobDir(dataRoot, id)), ['events.jsonl', 'input', 'job.json'].sort());
  assert.deepEqual(await readdir(path.join(jobDir(dataRoot, id), 'input')), ['manual.pdf']);

  const got = await store.get(id);
  got.status = 'failed';
  assert.equal((await store.get(id)).status, 'queued', 'get returns a clone');

  const listed = await store.list({});
  assert.equal(listed.total, 1);
  listed.items[0].status = 'failed';
  assert.equal((await store.get(id)).status, 'queued', 'list returns clones');
  await assertNoRecordTempFiles(dataRoot, id);
});

test('store: concurrent findOrCreate calls create exactly one job', async (t) => {
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t);
  const id = nextId();
  const record = recordFor({ id });
  const staged = await Promise.all([writeStaged(store), writeStaged(store)]);

  const outcomes = await Promise.all(
    staged.map((stagedInput) =>
      store.findOrCreate({
        makeRecord: () => structuredClone(record),
        idempotencyKeyHash: null,
        contentKey: record.contentKey,
        stagedInput,
      }),
    ),
  );

  assert.deepEqual(outcomes.map((outcome) => outcome.replayed).sort(), [false, true]);
  assert.deepEqual(
    outcomes.map((outcome) => outcome.record.id),
    [id, id],
  );
  assert.deepEqual(await readdir(path.join(dataRoot, 'jobs')), [id]);
  assert.equal((await store.summary()).queued, 1);
});

test('store: explicit key replays any status, content dedupe only active/succeeded', async (t) => {
  const root = await tempRoot(t);
  const nextId = idGenerator();
  const failed = failedRecord();
  const explicitKey = 'idem-key-12345678';
  failed.idempotencyKeyHash = idempotencyKeyHash(explicitKey);
  await seedJob(root, failed);

  const { store } = await openStore(t, { dataRoot: root });

  const stagedReplay = await writeStaged(store);
  const replay = await store.findOrCreate({
    makeRecord: () => {
      throw new Error('must not create on an explicit-key replay');
    },
    idempotencyKeyHash: idempotencyKeyHash(explicitKey),
    contentKey: 'f'.repeat(64),
    stagedInput: stagedReplay,
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.record.id, failed.id);

  const created = await createViaStore(store, { id: nextId(), sha256: SHA });
  assert.equal(created.replayed, false, 'a failed job is never hidden by content dedupe');

  const stagedAgain = await writeStaged(store);
  const deduped = await store.findOrCreate({
    makeRecord: () => {
      throw new Error('must not create on a content replay');
    },
    idempotencyKeyHash: null,
    contentKey: created.record.contentKey,
    stagedInput: stagedAgain,
  });
  assert.equal(deduped.replayed, true);
  assert.equal(deduped.record.id, created.record.id);

  await store.requestCancel(created.record.id, { actor: 'test' });
  const afterCancel = await createViaStore(store, { id: nextId(), sha256: SHA });
  assert.equal(afterCancel.replayed, false, 'a cancelled job is not a content-dedupe target');
});

test('store: expired and missingInput records are excluded from replay', async (t) => {
  const root = await tempRoot(t);
  const nextId = idGenerator();
  const log = captureLog();

  const succeeded = succeededRecord();
  succeeded.expiresAt = new Date(AT - 1).toISOString();
  await seedJob(root, succeeded);

  const running = runningRecord();
  running.id = 'job_20261221135500_0000aaaa';
  await seedJob(root, running, { withInput: false });

  const { store } = await openStore(t, { dataRoot: root, log });
  const fresh = await createViaStore(store, { id: nextId(), sha256: SHA });
  assert.equal(fresh.replayed, false);
  assert.ok(log.entries.some((entry) => entry.event === 'store.replay-input-missing'));

  const listed = await store.list({});
  assert.ok(listed.items.some((item) => item.id === running.id), 'missingInput stays visible');
});

test('store: several replay matches pick the oldest with a warning', async (t) => {
  const root = await tempRoot(t);
  const log = captureLog();
  const older = recordFor({ id: 'job_20261221135500_00000001' });
  const newer = { ...recordFor({ id: 'job_20261221135500_00000002' }), createdAt: new Date(AT + 1000).toISOString() };
  await seedJob(root, older);
  await seedJob(root, newer);

  const { store } = await openStore(t, { dataRoot: root, log });
  const replay = await store.findOrCreate({
    makeRecord: () => {
      throw new Error('must not create');
    },
    idempotencyKeyHash: null,
    contentKey: older.contentKey,
    stagedInput: await writeStaged(store),
  });
  assert.equal(replay.record.id, older.id);
  assert.ok(log.entries.some((entry) => entry.event === 'store.replay-ambiguous'));
});

test('store: makeRecord is validated before anything is written', async (t) => {
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t);
  const id = nextId();

  const cases = [
    {
      label: 'non-queued record',
      record: { ...runningRecord(), id },
      keyHash: null,
    },
    {
      label: 'invalid record',
      record: { ...recordFor({ id }), schemaVersion: 2 },
      keyHash: null,
    },
    {
      label: 'idempotency key mismatch',
      record: recordFor({ id, keyHash: idempotencyKeyHash('other-key-1234') }),
      keyHash: idempotencyKeyHash('wanted-key-1234'),
    },
  ];

  for (const { label, record, keyHash } of cases) {
    const stagedInput = await writeStaged(store);
    await assert.rejects(
      store.findOrCreate({
        makeRecord: () => structuredClone(record),
        idempotencyKeyHash: keyHash,
        contentKey: record.contentKey,
        stagedInput,
      }),
      (err) => err instanceof TypeError || err?.code === 'invalid-job-record',
      label,
    );
    assert.equal(existsSync(jobDir(dataRoot, id)), false, `${label}: no job directory`);
    assert.equal(existsSync(stagedInput), true, `${label}: staged input untouched`);
  }

  const stagedInput = await writeStaged(store);
  const good = recordFor({ id });
  await assert.rejects(
    store.findOrCreate({
      makeRecord: () => ({ ...structuredClone(good), contentKey: 'c'.repeat(64) }),
      idempotencyKeyHash: null,
      contentKey: good.contentKey,
      stagedInput,
    }),
    TypeError,
  );
  assert.equal(existsSync(jobDir(dataRoot, id)), false);
});

test('store: a create conflict leaves the existing job intact', async (t) => {
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t);
  const id = nextId();
  const original = await createViaStore(store, { id });
  const recordPath = path.join(jobDir(dataRoot, id), 'job.json');
  const before = await readFile(recordPath, 'utf8');
  const inputBefore = await readFile(path.join(jobDir(dataRoot, id), 'input', 'manual.pdf'), 'utf8');

  const conflicting = recordFor({ id, options: { target: 'other' } });
  await assert.rejects(
    store.findOrCreate({
      makeRecord: () => structuredClone(conflicting),
      idempotencyKeyHash: null,
      contentKey: conflicting.contentKey,
      stagedInput: await writeStaged(store),
    }),
    (err) => {
      assert.ok(err instanceof JobConflictError);
      assert.equal(err.code, 'job-conflict');
      assert.deepEqual(err.details, { id });
      return true;
    },
  );

  assert.equal(await readFile(recordPath, 'utf8'), before);
  assert.equal(await readFile(path.join(jobDir(dataRoot, id), 'input', 'manual.pdf'), 'utf8'), inputBefore);
  assert.deepEqual(await store.get(id), original.record);
});

test('store: a failed create rolls back only its own new directory', async (t) => {
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t);
  const id = nextId();
  const record = recordFor({ id });

  await assert.rejects(
    store.findOrCreate({
      makeRecord: () => structuredClone(record),
      idempotencyKeyHash: null,
      contentKey: record.contentKey,
      stagedInput: path.join(store.tmpDir, 'does-not-exist.pdf'),
    }),
    (err) => err.code === 'ENOENT',
  );
  assert.equal(existsSync(jobDir(dataRoot, id)), false);
  assert.deepEqual(await readdir(path.join(dataRoot, 'jobs')), []);
  assert.equal(await store.get(id), null);
});

test('store: records survive close and reopen', async (t) => {
  const root = await tempRoot(t);
  const nextId = idGenerator();
  const first = await JobStore.open({ dataRoot: root, now: clock() });
  const made = await createViaStore(first, { id: nextId() });
  await first.close();

  const second = await JobStore.open({ dataRoot: root, now: clock() });
  t.after(() => second.close());
  assert.deepEqual(await second.get(made.record.id), made.record);
  assert.deepEqual((await second.list({})).items, [made.record]);
  await assertNoRecordTempFiles(root, made.record.id);
});

test('store: scan surfaces corrupt and orphan state without deleting it', async (t) => {
  const root = await tempRoot(t);
  const valid = recordFor({ id: 'job_20261221135500_aaaaaaaa' });
  const mismatched = recordFor({ id: 'job_20261221135500_bbbbbbbb' });
  const orphanId = 'job_20261221135500_cccccccc';

  await seedJob(root, valid, { rawRecord: '{not json' });
  const mismatchedDir = path.join(root, 'jobs', 'job_20261221135500_dddddddd');
  await mkdir(path.join(mismatchedDir, 'input'), { recursive: true });
  await writeFile(path.join(mismatchedDir, 'job.json'), JSON.stringify(mismatched));
  await mkdir(path.join(root, 'jobs', orphanId));
  await mkdir(path.join(root, 'jobs', 'not-a-job'));

  const { store } = await openStore(t, { dataRoot: root });
  const summary = store.summary();
  assert.equal(summary.corrupt, 3, 'invalid JSON + mismatched id + invalid basename');
  assert.equal(summary.orphan, 1);

  for (const id of [valid.id, 'job_20261221135500_dddddddd']) {
    await assert.rejects(store.get(id), (err) => {
      assert.ok(err instanceof CorruptJobRecordError);
      assert.equal(err.code, 'corrupt-job-record');
      assert.deepEqual(err.details, { id });
      return true;
    });
  }
  await assert.rejects(store.get('not-a-job'), InvalidJobIdError);
  assert.equal(await store.get(orphanId), null);
  assert.deepEqual((await store.list({})).items, []);
  assert.ok(existsSync(path.join(root, 'jobs', valid.id)), 'corrupt directories are never deleted');
  assert.ok(existsSync(path.join(root, 'jobs', orphanId)), 'orphan directories are never deleted');
});

test('store: missingInput records stay visible, counted and are warned about', async (t) => {
  const root = await tempRoot(t);
  const log = captureLog();
  const running = runningRecord();
  await seedJob(root, running, { withInput: false });

  const { store } = await openStore(t, { dataRoot: root, log });
  const summary = store.summary();
  assert.equal(summary.running, 1);
  assert.equal(summary.missingInput, 1);
  assert.deepEqual(await store.get(running.id), running);
  assert.ok((await store.list({ status: 'running' })).items.some((item) => item.id === running.id));
  assert.ok(log.entries.some((entry) => entry.event === 'store.input-missing'));
});

test('store: requestCancel cancels queued, flags running and refuses terminal jobs', async (t) => {
  const root = await tempRoot(t);
  const queued = baseRecord();
  const running = runningRecord();
  running.id = 'job_20261221135500_11112222';
  await seedJob(root, queued);
  await seedJob(root, running);

  const { store } = await openStore(t, { dataRoot: root });
  const cancelled = await store.requestCancel(queued.id, { actor: 'api' });
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.error, {
    reason: 'cancelled',
    message: 'Job cancelled',
    exitCode: null,
    details: { actor: 'api' },
  });
  assert.equal(cancelled.finishedAt, new Date(AT).toISOString());
  assert.deepEqual(await store.get(queued.id), cancelled);

  const lines = (await readFile(path.join(jobDir(root, queued.id), 'events.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(lines.length, 1);
  assert.deepEqual(Object.keys(lines[0]), ['seq', 'ts', 'type', 'jobId', 'data']);
  assert.equal(lines[0].seq, 0);
  assert.equal(lines[0].type, 'job.cancelled');
  assert.equal(lines[0].jobId, queued.id);
  assert.deepEqual(lines[0].data, { actor: 'api' });

  // A running job is never cancelled by the store: it only gets the durable
  // flag the worker polls, and the worker writes the terminal record.
  const flagged = await store.requestCancel(running.id, { actor: 'api' });
  assert.equal(flagged.status, 'running');
  assert.equal(flagged.cancelRequested, true);
  assert.equal(flagged.finishedAt, null);
  const events = (await readFile(path.join(jobDir(root, running.id), 'events.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(events.at(-1).type, 'job.cancel-requested');
  assert.deepEqual(events.at(-1).data, { actor: 'api' });

  await assert.rejects(store.requestCancel(cancelled.id, { actor: 'api' }), IllegalTransitionError);
  await assert.rejects(store.requestCancel('job_20261221135500_eeeeeeee', { actor: 'api' }), JobNotFoundError);
  await assert.rejects(store.requestCancel('bad-id', { actor: 'api' }), InvalidJobIdError);
});

test('store: list orders, filters, pages and rejects malformed input', async (t) => {
  const now = clock(AT);
  const nextId = idGenerator();
  const { store } = await openStore(t, { now });
  const created = [];
  for (let index = 0; index < 5; index += 1) {
    now.advance(1000);
    created.push(
      (await createViaStore(store, { id: nextId(), at: now(), sha256: String(index).padStart(64, '0') })).record,
    );
  }
  const newestFirst = [...created].reverse();

  const first = await store.list({ limit: 2 });
  assert.equal(first.total, 5);
  assert.deepEqual(first.items.map((item) => item.id), newestFirst.slice(0, 2).map((item) => item.id));
  assert.equal(typeof first.nextCursor, 'string');

  const second = await store.list({ limit: 2, cursor: first.nextCursor });
  assert.equal(second.total, 3);
  assert.deepEqual(second.items.map((item) => item.id), newestFirst.slice(2, 4).map((item) => item.id));

  const third = await store.list({ limit: 2, cursor: second.nextCursor });
  assert.equal(third.total, 1);
  assert.equal(third.nextCursor, null);
  assert.deepEqual(third.items.map((item) => item.id), [newestFirst[4].id]);

  assert.equal((await store.list({ limit: 2, cursor: third.nextCursor })).total, 5, 'null cursor is the first page');

  await store.requestCancel(created[1].id, { actor: 'test' });
  assert.deepEqual(
    (await store.list({ status: 'cancelled' })).items.map((item) => item.id),
    [created[1].id],
  );

  for (const cursor of ['nope', Buffer.from('garbage').toString('base64url'), Buffer.from('bad-ts|' + ID).toString('base64url')]) {
    await assert.rejects(store.list({ cursor }), InvalidCursorError, cursor);
  }
  for (const limit of [0, 101, 1.5, '2']) {
    await assert.rejects(store.list({ limit }), TypeError, String(limit));
  }
  await assert.rejects(store.list({ status: 'nope' }), TypeError);
});

test('store: update protects status and identity and never changes disk on rejection', async (t) => {
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t);
  const id = nextId();
  await createViaStore(store, { id });
  const recordPath = path.join(jobDir(dataRoot, id), 'job.json');

  const progress = {
    stage: 'S1-classify',
    stageIndex: 1,
    totalStages: 8,
    updatedAt: new Date(AT).toISOString(),
  };
  const updated = await store.update(id, (record) => ({ ...record, progress }));
  assert.deepEqual(updated.progress, progress);
  assert.equal(updated.updatedAt, new Date(AT).toISOString());
  assert.deepEqual(await store.get(id), updated);

  const before = await readFile(recordPath, 'utf8');
  for (const mutator of [
    (record) => ({ ...record, status: 'running' }),
    (record) => ({ ...record, input: { ...record.input, filename: 'other.pdf' } }),
    (record) => ({ ...record, options: { ...record.options, target: 'other' } }),
    (record) => ({ ...record, contentKey: 'c'.repeat(64) }),
    (record) => ({ ...record, id: 'job_20261221135500_ffffffff' }),
    () => undefined,
  ]) {
    await assert.rejects(store.update(id, mutator));
    assert.equal(await readFile(recordPath, 'utf8'), before);
    assert.deepEqual(await store.get(id), updated);
  }

  await assert.rejects(store.update('job_20261221135500_eeeeeeee', (record) => record), JobNotFoundError);
  await assert.rejects(store.update('bad-id', (record) => record), InvalidJobIdError);
});

test('store: close releases the lock, rejects mutations and lets a new writer open', async (t) => {
  const root = await tempRoot(t);
  const nextId = idGenerator();
  const store = await JobStore.open({ dataRoot: root, now: clock() });
  const made = await createViaStore(store, { id: nextId() });
  assert.ok(existsSync(path.join(root, 'server.lock')));

  await store.close();
  assert.equal(existsSync(path.join(root, 'server.lock')), false);
  await store.close();

  for (const operation of [
    () => createViaStore(store, { id: nextId() }),
    () => store.update(made.record.id, (record) => record),
    () => store.requestCancel(made.record.id, { actor: 'test' }),
  ]) {
    await assert.rejects(operation, (err) => err.message === 'store is closed');
  }
  assert.deepEqual(await store.get(made.record.id), made.record, 'reads still serve the in-memory index');

  const second = await JobStore.open({ dataRoot: root, now: clock() });
  t.after(() => second.close());
  assert.deepEqual(await second.get(made.record.id), made.record);
});

test('store: two writers on one data root are refused', async (t) => {
  const { store, dataRoot } = await openStore(t);
  await assert.rejects(JobStore.open({ dataRoot, now: clock() }), (err) => {
    assert.ok(err instanceof DataRootLockedError);
    assert.equal(err.details.reason, 'held');
    return true;
  });
  assert.equal(store.summary().queued, 0);
});

test('store: a corrupt events file never changes status and restarts its sequence', async (t) => {
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t);
  const id = nextId();
  await createViaStore(store, { id });
  const eventPath = path.join(jobDir(dataRoot, id), 'events.jsonl');
  await writeFile(eventPath, 'this is not json\n');

  const cancelled = await store.requestCancel(id, { actor: 'test' });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await store.get(id)).status, 'cancelled');

  const lines = (await readFile(eventPath, 'utf8')).split('\n').filter(Boolean);
  const appended = JSON.parse(lines.at(-1));
  assert.equal(appended.seq, 0);
  assert.equal(appended.type, 'job.cancelled');
});

test('store: summary is a frozen count of the index plus scan counters', async (t) => {
  const now = clock(AT);
  const nextId = idGenerator();
  const { store } = await openStore(t, { now });
  const first = await createViaStore(store, { id: nextId(), sha256: '1'.repeat(64) });
  await createViaStore(store, { id: nextId(), sha256: '2'.repeat(64) });
  await store.requestCancel(first.record.id, { actor: 'test' });

  const summary = store.summary();
  assert.deepEqual(summary, {
    queued: 1,
    running: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 1,
    expired: 0,
    corrupt: 0,
    orphan: 0,
    missingInput: 0,
  });
  assert.equal(Object.isFrozen(summary), true);
});

// ---------------------------------------------------------------------------
// worker lifecycle primitives (claim / progress / finish / job paths)
// ---------------------------------------------------------------------------

test('store: claimNext is priority-first then FIFO and increments attempts once', async (t) => {
  const now = clock(AT);
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t, { now });

  const oldestLow = (await createViaStore(store, { id: nextId(), at: AT, sha256: '1'.repeat(64), options: { priority: 1 } })).record;
  const high = (await createViaStore(store, { id: nextId(), at: AT + 1000, sha256: '2'.repeat(64), options: { priority: 5 } })).record;
  const newerLow = (await createViaStore(store, { id: nextId(), at: AT + 2000, sha256: '3'.repeat(64), options: { priority: 1 } })).record;

  const claimed = await store.claimNext({ at: AT + 5000, totalStages: 8 });
  assert.equal(claimed.id, high.id, 'highest priority wins regardless of age');
  assert.equal(claimed.status, 'running');
  assert.equal(claimed.attempts, 1);
  assert.equal(claimed.startedAt, new Date(AT + 5000).toISOString());
  assert.deepEqual(claimed.progress, {
    stage: null,
    stageIndex: 0,
    totalStages: 8,
    updatedAt: new Date(AT + 5000).toISOString(),
  });
  assert.deepEqual(await store.get(high.id), claimed);

  assert.equal((await store.claimNext({ at: AT + 6000, totalStages: 8 })).id, oldestLow.id);
  assert.equal((await store.claimNext({ at: AT + 7000, totalStages: 8 })).id, newerLow.id);
  assert.equal(await store.claimNext({ at: AT + 8000, totalStages: 8 }), null);
  assert.equal((await store.get(high.id)).attempts, 1, 'attempts increments only on the claim');

  const events = (await readFile(path.join(jobDir(dataRoot, high.id), 'events.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.deepEqual(events.map((event) => event.type), ['job.created', 'job.started']);
  assert.deepEqual(events[1].data, { attempt: 1 });
  assert.equal(events[1].ts, new Date(AT + 5000).toISOString());

  await assert.rejects(store.claimNext({ at: AT, totalStages: 0 }), TypeError);
  await assert.rejects(store.claimNext({ at: Number.NaN, totalStages: 8 }), TypeError);
});

test('store: a missing-input queued job is claimed and finished invalid-input', async (t) => {
  const root = await tempRoot(t);
  const queued = baseRecord();
  await seedJob(root, queued, { withInput: false });

  const { store } = await openStore(t, { dataRoot: root });
  assert.equal(store.summary().missingInput, 1);

  const claimed = await store.claimNext({ at: AT + 1000, totalStages: 8 });
  assert.equal(claimed.id, queued.id);
  assert.equal(claimed.status, 'running');
  assert.equal(claimed.attempts, 1);
  assert.equal(store.summary().missingInput, 0, 'claiming leaves the missing-input set');

  const failed = await store.finish(claimed.id, {
    status: 'failed',
    at: AT + 2000,
    error: {
      reason: 'invalid-input',
      message: 'Input file is missing',
      exitCode: null,
      details: { path: path.join(jobDir(root, queued.id), 'input', queued.input.filename) },
    },
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.exitCode, null);
  assert.equal(failed.error.reason, 'invalid-input');
  assert.equal(failed.finishedAt, new Date(AT + 2000).toISOString());
  validateJobRecord(failed);
  assert.equal((await store.list({ status: 'queued' })).total, 0);
});

test('store: updateProgress validates, owns updatedAt and never rewrites an unchanged pointer', async (t) => {
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t, { now: clock(AT) });
  const made = await createViaStore(store, { id: nextId() });
  const claimed = await store.claimNext({ at: AT + 1000, totalStages: 8 });
  const recordPath = path.join(jobDir(dataRoot, made.record.id), 'job.json');

  const updated = await store.updateProgress(
    claimed.id,
    { stage: 'S1-classify', stageIndex: 2, totalStages: 8 },
    { at: AT + 2000 },
  );
  assert.deepEqual(updated.progress, {
    stage: 'S1-classify',
    stageIndex: 2,
    totalStages: 8,
    updatedAt: new Date(AT + 2000).toISOString(),
  });
  assert.equal(updated.updatedAt, new Date(AT + 2000).toISOString(), 'the record clock moves with a real write');

  const before = await readFile(recordPath, 'utf8');
  const noop = await store.updateProgress(
    claimed.id,
    { stage: 'S1-classify', stageIndex: 2, totalStages: 8 },
    { at: AT + 9000 },
  );
  assert.deepEqual(noop.progress, updated.progress, 'a no-op keeps the old progress clock');
  assert.equal(noop.updatedAt, updated.updatedAt);
  assert.equal(await readFile(recordPath, 'utf8'), before, 'a no-op writes nothing');

  const ignored = await store.updateProgress(
    claimed.id,
    { stage: 'S2-convert', stageIndex: 3, totalStages: 8, updatedAt: '1999-01-01T00:00:00.000Z' },
    { at: AT + 10000 },
  );
  assert.equal(ignored.progress.updatedAt, new Date(AT + 10000).toISOString(), 'the store clock wins');

  for (const bad of [
    { stage: null, stageIndex: 1, totalStages: 8 },
    { stage: 'S1-classify', stageIndex: 0, totalStages: 8 },
    { stage: 'S1-classify', stageIndex: 9, totalStages: 8 },
    { stage: 'S1-classify', stageIndex: 1, totalStages: 0 },
    { stage: '', stageIndex: 1, totalStages: 8 },
  ]) {
    await assert.rejects(
      store.updateProgress(claimed.id, bad, { at: AT + 11000 }),
      (err) => err.name === 'InvalidJobRecordError',
      JSON.stringify(bad),
    );
  }

  const finished = await store.finish(claimed.id, {
    status: 'cancelled',
    at: AT + 12000,
    error: { reason: 'cancelled', message: 'Job cancelled', exitCode: null, details: { actor: 'api' } },
  });
  assert.equal(finished.status, 'cancelled');
  await assert.rejects(
    store.updateProgress(claimed.id, { stage: 'S2-convert', stageIndex: 3, totalStages: 8 }, { at: AT + 13000 }),
    IllegalTransitionError,
  );
});

test('store: finish enforces the per-status payload and the running-only rule', async (t) => {
  const nextId = idGenerator();
  const { store } = await openStore(t, { now: clock(AT) });
  const pending = await createViaStore(store, { id: nextId() });
  await assert.rejects(
    store.finish(pending.record.id, { status: 'running', at: AT }),
    TypeError,
    'finish only accepts a terminal status',
  );

  const first = await store.claimNext({ at: AT + 1000, totalStages: 8 });
  await assert.rejects(
    store.finish(first.id, { status: 'succeeded', at: AT, exitCode: 0 }),
    TypeError,
    'succeeded requires a result',
  );
  await assert.rejects(
    store.finish(first.id, { status: 'failed', at: AT, exitCode: 2 }),
    TypeError,
    'failed requires an error',
  );
  await assert.rejects(
    store.finish(first.id, {
      status: 'cancelled',
      at: AT,
      error: { reason: 'cancelled', message: 'Job cancelled', exitCode: null, details: { actor: 'api' }, extra: 1 },
    }),
    TypeError,
    'cancelled requires the exact cancelled error',
  );
  const succeeded = await store.finish(first.id, {
    status: 'succeeded',
    at: AT + 2000,
    exitCode: 0,
    result: structuredClone(RESULT),
  });
  assert.equal(succeeded.status, 'succeeded');
  assert.equal(succeeded.exitCode, 0);
  assert.deepEqual(succeeded.result, RESULT);
  assert.equal(succeeded.finishedAt, new Date(AT + 2000).toISOString());
  validateJobRecord(succeeded);
  await assert.rejects(
    store.finish(first.id, { status: 'failed', at: AT + 3000, exitCode: 3, error: FAILED_ERROR() }),
    IllegalTransitionError,
    'a terminal record is not finished twice',
  );

  await createViaStore(store, { id: nextId(), sha256: 'b'.repeat(64) });
  const second = await store.claimNext({ at: AT + 4000, totalStages: 8 });
  const haltError = {
    reason: 'pipeline-halt',
    message: 'Pipeline halted for agent arbitration',
    exitCode: 2,
    details: { workitems: ['S1-classify.yaml'] },
  };
  const failed = await store.finish(second.id, {
    status: 'failed',
    at: AT + 5000,
    exitCode: 2,
    error: haltError,
  });
  assert.equal(failed.exitCode, 2);
  assert.deepEqual(failed.error, haltError);
  validateJobRecord(failed);

  await createViaStore(store, { id: nextId(), sha256: 'c'.repeat(64) });
  const third = await store.claimNext({ at: AT + 6000, totalStages: 8 });
  const cancelled = await store.finish(third.id, {
    status: 'cancelled',
    at: AT + 7000,
    exitCode: 143,
    error: { reason: 'cancelled', message: 'Job cancelled', exitCode: null, details: { actor: 'worker' } },
  });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.exitCode, null, 'cancelled never carries an exit code');
  assert.equal(cancelled.error.details.actor, 'worker');
  validateJobRecord(cancelled);
});

test('store: jobPaths are exact, confined and validated', async (t) => {
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t, { now: clock(AT) });
  const made = await createViaStore(store, { id: nextId() });
  const id = made.record.id;
  const jobDir = path.join(dataRoot, 'jobs', id);

  assert.deepEqual(await store.jobPaths(made.record), {
    jobDir,
    inputDir: path.join(jobDir, 'input'),
    inputPath: path.join(jobDir, 'input', 'manual.pdf'),
    outputRoot: path.join(jobDir, 'work'),
    eventPath: path.join(jobDir, 'events.jsonl'),
    logPath: path.join(jobDir, 'worker.log'),
    resultPath: path.join(jobDir, 'result.zip'),
    manifestPath: path.join(jobDir, 'result-manifest.json'),
  });

  for (const filename of ['../escape.pdf', 'a/b.pdf', 'a\\b.pdf']) {
    await assert.rejects(
      store.jobPaths({ ...made.record, input: { ...made.record.input, filename } }),
      (err) => err.name === 'InvalidJobRecordError',
      filename,
    );
  }
  await assert.rejects(store.jobPaths({ ...made.record, id: 'not-a-job' }), InvalidJobIdError);
});

test('store: every lifecycle primitive rejects after close', async (t) => {
  const nextId = idGenerator();
  const { store } = await openStore(t, { now: clock(AT) });
  const made = await createViaStore(store, { id: nextId() });
  await store.close();

  const operations = [
    () => store.claimNext({ at: AT, totalStages: 8 }),
    () =>
      store.finish(made.record.id, {
        status: 'failed',
        at: AT,
        error: { reason: 'pipeline-failed', message: 'boom', exitCode: 3 },
      }),
    () => store.updateProgress(made.record.id, { stage: 'S1-classify', stageIndex: 1, totalStages: 8 }, { at: AT }),
    () => store.jobPaths(made.record),
  ];
  for (const operation of operations) {
    await assert.rejects(operation, (err) => err.message === 'store is closed');
  }
});


// ---------------------------------------------------------------------------
// retry, running cancel and retention (M1-WI4)
// ---------------------------------------------------------------------------

test('store: retry requeues failed/cancelled, refreshes expiresAt, clears progress and caps attempts', async (t) => {
  const now = clock(AT);
  const nextId = idGenerator();
  const { store } = await openStore(t, { now });

  const queued = await createViaStore(store, { id: nextId() });
  await store.claimNext({ at: AT + 1000, totalStages: 8 });
  await store.updateProgress(queued.record.id, { stage: 'S1-classify', stageIndex: 2, totalStages: 8 }, { at: AT + 2000 });
  const failed = await store.finish(queued.record.id, {
    status: 'failed',
    at: AT + 3000,
    exitCode: 3,
    error: { reason: 'pipeline-failed', message: 'boom', exitCode: 3 },
  });
  assert.notEqual(failed.progress, null);

  const expiresAt = new Date(AT + 100000).toISOString();
  const retried = await store.retry(failed.id, { at: AT + 4000, expiresAt });
  assert.equal(retried.status, 'queued');
  assert.equal(retried.attempts, failed.attempts, 'retry keeps attempts');
  assert.equal(retried.progress, null, 'retry clears the stale stage pointer');
  assert.equal(retried.startedAt, null);
  assert.equal(retried.finishedAt, null);
  assert.equal(retried.exitCode, null);
  assert.equal(retried.error, null);
  assert.equal(retried.expiresAt, expiresAt);
  assert.equal(retried.updatedAt, new Date(AT + 4000).toISOString());

  const events = (await readFile(path.join(jobDir(store.dataRoot, failed.id), 'events.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(events.at(-1).type, 'job.retried');

  await assert.rejects(store.retry(retried.id, { at: AT + 5000, expiresAt: new Date(AT + 200000).toISOString() }), IllegalTransitionError);

  // Exhausted attempts are refused with the dedicated error.
  const claimedAgain = await store.claimNext({ at: AT + 6000, totalStages: 8 });
  assert.equal(claimedAgain.id, failed.id, 'the retried job is claimable again');
  const secondFailed = await store.finish(claimedAgain.id, {
    status: 'failed',
    at: AT + 7000,
    exitCode: 3,
    error: { reason: 'pipeline-failed', message: 'boom', exitCode: 3 },
  });
  await store.update(secondFailed.id, (record) => ({ ...record, attempts: record.maxAttempts }));
  await assert.rejects(
    store.retry(secondFailed.id, { at: AT + 8000, expiresAt: new Date(AT + 200000).toISOString() }),
    (error) => {
      assert.ok(error instanceof RetryExhaustedError);
      assert.equal(error.code, 'retry-exhausted');
      assert.deepEqual(error.details, { id: secondFailed.id, attempts: 3, maxAttempts: 3 });
      return true;
    },
  );

  // The expiresAt must be an ISO timestamp strictly later than `at`.
  for (const bad of [undefined, 'not-a-date', new Date(AT + 8000).toISOString(), new Date(AT + 7000).toISOString()]) {
    await assert.rejects(
      store.retry(failed.id, { at: AT + 8000, expiresAt: bad }),
      TypeError,
      String(bad),
    );
  }
});

test('store: expire is TTL-bounded, deletes artifacts then tombstones, and is idempotent', async (t) => {
  const now = clock(AT);
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t, { now });

  const made = await createViaStore(store, { id: nextId() });
  await store.claimNext({ at: AT + 1000, totalStages: 8 });
  const succeeded = await store.finish(made.record.id, {
    status: 'succeeded',
    at: AT + 2000,
    exitCode: 0,
    result: structuredClone(RESULT),
  });
  const jobDirPath = jobDir(dataRoot, succeeded.id);
  await mkdir(path.join(jobDirPath, 'work', 'manual'), { recursive: true });
  await writeFile(path.join(jobDirPath, 'work', 'manual', 'a.md'), 'x');
  await writeFile(path.join(jobDirPath, 'result.zip'), 'zip');
  await writeFile(path.join(jobDirPath, 'result-manifest.json'), '{}');
  await writeFile(path.join(jobDirPath, 'worker.log'), 'log');

  const expiresMs = Date.parse(succeeded.expiresAt);
  await assert.rejects(store.expire(succeeded.id, { at: expiresMs - 1 }), IllegalTransitionError);

  const active = await createViaStore(store, { id: nextId(), sha256: 'c'.repeat(64) });
  await assert.rejects(store.expire(active.record.id, { at: AT + 999999999 }), IllegalTransitionError);

  const outcome = await store.expire(succeeded.id, { at: expiresMs });
  assert.deepEqual(outcome.failed, []);
  assert.equal(outcome.record.status, 'expired');
  assert.equal(outcome.record.result, null);
  assert.equal(outcome.record.expiredAt, new Date(expiresMs).toISOString());
  assert.equal(outcome.record.finishedAt, succeeded.finishedAt, 'the tombstone keeps finishedAt');
  validateJobRecord(outcome.record);
  assert.deepEqual(await store.get(succeeded.id), outcome.record);
  for (const artifact of ['result.zip', 'result-manifest.json', 'worker.log', 'work', 'input']) {
    assert.equal(existsSync(path.join(jobDirPath, artifact)), false, artifact);
  }

  const again = await store.expire(succeeded.id, { at: expiresMs + 1 });
  assert.equal(again.record.status, 'expired');
  assert.deepEqual(again.deleted, []);
  assert.deepEqual(again.failed, []);

  await assert.rejects(store.expire('job_20261221135500_eeeeeeee', { at: AT }), JobNotFoundError);
  await assert.rejects(store.expire('bad-id', { at: AT }), InvalidJobIdError);
});

test('store: a deletion failure leaves the record retryable', async (t) => {
  const now = clock(AT);
  const nextId = idGenerator();
  const { store, dataRoot } = await openStore(t, { now });
  const made = await createViaStore(store, { id: nextId() });
  await store.claimNext({ at: AT + 1000, totalStages: 8 });
  const succeeded = await store.finish(made.record.id, {
    status: 'succeeded',
    at: AT + 2000,
    exitCode: 0,
    result: structuredClone(RESULT),
  });

  const workDir = path.join(jobDir(dataRoot, succeeded.id), 'work');
  await mkdir(path.join(workDir, 'manual'), { recursive: true });
  await writeFile(path.join(workDir, 'manual', 'a.md'), 'x');
  await chmod(workDir, 0o500);
  t.after(() => chmod(workDir, 0o700).catch(() => {}));

  const expiresMs = Date.parse(succeeded.expiresAt);
  const failed = await store.expire(succeeded.id, { at: expiresMs });
  assert.ok(failed.failed.some((entry) => entry.path === workDir), JSON.stringify(failed.failed));
  assert.equal(failed.record.status, 'succeeded', 'the record is unchanged when an artifact survives');
  assert.equal((await store.get(succeeded.id)).status, 'succeeded');

  await chmod(workDir, 0o700);
  const retried = await store.expire(succeeded.id, { at: expiresMs + 1 });
  assert.equal(retried.record.status, 'expired');
  assert.deepEqual(retried.failed, []);
});

test('store: purgeExpired orders by expiresAt then id, honors the limit and skips retried jobs', async (t) => {
  const root = await tempRoot(t);
  const failed = failedRecord();
  failed.id = 'job_20261221135500_00000001';
  failed.expiresAt = new Date(AT + 1000).toISOString();
  const succeeded = succeededRecord();
  succeeded.id = 'job_20261221135500_00000002';
  succeeded.expiresAt = new Date(AT + 3000).toISOString();
  const cancelled = cancelledRecord();
  cancelled.id = 'job_20261221135500_00000003';
  cancelled.expiresAt = new Date(AT + 2000).toISOString();
  for (const record of [failed, succeeded, cancelled]) await seedJob(root, record);

  const { store } = await openStore(t, { dataRoot: root, now: clock(AT) });
  // The failed job is retried before the sweep, so it is queued and ineligible.
  await store.retry(failed.id, { at: AT + 500, expiresAt: new Date(AT + 999999).toISOString() });

  const outcome = await store.purgeExpired({ at: AT + 4000, limit: 2 });
  assert.deepEqual(outcome.purged, [cancelled.id, succeeded.id], 'oldest expiresAt first, limit 2');
  assert.deepEqual(outcome.failed, []);
  assert.equal((await store.get(failed.id)).status, 'queued', 'a retried job is untouched');
  assert.equal((await store.get(cancelled.id)).status, 'expired');
  assert.equal((await store.get(succeeded.id)).status, 'expired');

  const rest = await store.purgeExpired({ at: AT + 4000, limit: 10 });
  assert.deepEqual(rest.purged, []);
  await assert.rejects(store.purgeExpired({ at: AT, limit: 0 }), TypeError);
  await assert.rejects(store.purgeExpired({ at: Number.NaN }), TypeError);
});


test('store: purgeExpired reports a tombstone write failure per id instead of rejecting', async (t) => {
  const root = await tempRoot(t);
  const record = succeededRecord();
  record.expiresAt = new Date(AT + 1000).toISOString();
  await seedJob(root, record);

  const { store } = await openStore(t, { dataRoot: root, now: clock(AT) });
  // The job directory disappears behind the store's back: artifacts delete as
  // no-ops, then the tombstone write cannot land.
  await rm(path.join(root, 'jobs', record.id), { recursive: true, force: true });

  const outcome = await store.purgeExpired({ at: AT + 2000 });
  assert.deepEqual(outcome.purged, []);
  assert.equal(outcome.failed.length, 1);
  assert.equal(outcome.failed[0].id, record.id);
  assert.equal(outcome.failed[0].reason, 'ENOENT');
});

// ---------------------------------------------------------------------------
// M3-WI8: batch identity and the atomic group create
// ---------------------------------------------------------------------------

const BATCH = 'bat_20261221135500_ab12cd34';

function batchRecords({
  count = 2,
  at = AT,
  keyHash = null,
  batchId = BATCH,
  targetPrefix = 'batch',
} = {}) {
  const stamp = new Date(at).toISOString().replace(/[-:]/g, '').replace('T', '').slice(0, 14);
  return Array.from({ length: count }, (_, index) =>
    createJobRecord({
      id: `job_${stamp}_${(0xab000000 + index).toString(16).padStart(8, '0')}`,
      at,
      input: {
        filename: `${targetPrefix}-${index}.pdf`,
        size: 10 + index,
        sha256: (index === 0 ? 'a' : 'b').repeat(64),
      },
      options: { until: 'S6', profile: 'default', target: `${targetPrefix}-${index}`, priority: 0 },
      idempotencyKeyHash: keyHash,
      retentionMs: RETENTION,
      maxAttempts: 3,
      batchId,
      batchSize: count,
    }),
  );
}

async function stageFiles(store, records) {
  const paths = [];
  for (const [index, record] of records.entries()) {
    const staged = path.join(store.tmpDir, `staged-${index}-${record.id}.pdf`);
    await writeFile(staged, '%PDF-1.4 staged');
    paths.push(staged);
  }
  return paths;
}

test('store: createBatch commits one complete indexed group', async (t) => {
  const { store, dataRoot } = await openStore(t);
  const records = batchRecords();
  const staged = await stageFiles(store, records);

  const outcome = await store.createBatch({
    records,
    stagedInputs: staged,
    maxActive: 10,
    idempotencyKeyHash: null,
  });
  assert.equal(outcome.replayed, false);
  assert.deepEqual(outcome.records.map((record) => record.id), records.map((record) => record.id));
  for (const record of outcome.records) {
    assert.equal(record.batchId, BATCH);
    assert.equal(record.batchSize, 2);
    assert.deepEqual(await store.get(record.id), record);
  }
  assert.deepEqual(
    (await readdir(path.join(dataRoot, 'jobs'))).sort(),
    records.map((record) => record.id).sort(),
  );
  assert.deepEqual(await readdir(store.tmpDir), []);
  assert.equal(store.summary().queued, 2);

  const page = await store.list({ batchId: BATCH });
  assert.equal(page.total, 2);
  assert.deepEqual(
    (await store.batchSummary(BATCH)).map((record) => record.id),
    records.map((record) => record.id).sort(),
  );
  assert.deepEqual(await store.batchSummary('bat_20261221135500_ffffffff'), []);
  await assert.rejects(store.list({ batchId: 'nope' }), TypeError);
});

test('store: a keyed batch replay returns the same group and moves nothing', async (t) => {
  const { store } = await openStore(t);
  const keyHash = idempotencyKeyHash('batch-key-12345678');
  const records = batchRecords({ keyHash });
  const staged = await stageFiles(store, records);
  const first = await store.createBatch({
    records,
    stagedInputs: staged,
    maxActive: 10,
    idempotencyKeyHash: keyHash,
  });

  const again = batchRecords({ keyHash, at: AT + 5000 });
  const restaged = await stageFiles(store, again);
  const replay = await store.createBatch({
    records: again,
    stagedInputs: restaged,
    maxActive: 10,
    idempotencyKeyHash: keyHash,
  });
  assert.equal(replay.replayed, true);
  assert.deepEqual(
    replay.records.map((record) => record.id),
    first.records.map((record) => record.id),
  );
  assert.equal((await readdir(store.tmpDir)).length, restaged.length, 'the caller still owns replay files');
});

test('store: a batch key that matches a single job is refused', async (t) => {
  const { store } = await openStore(t);
  const keyHash = idempotencyKeyHash('shared-key-12345678');
  const single = baseRecord({ id: 'job_20261221135500_cafe0001', idempotencyKeyHash: keyHash });
  const stagedSingle = path.join(store.tmpDir, 'single.pdf');
  await writeFile(stagedSingle, '%PDF-1.4 single');
  await store.findOrCreate({
    idempotencyKeyHash: keyHash,
    contentKey: single.contentKey,
    stagedInput: stagedSingle,
    maxActive: 10,
    makeRecord: () => single,
  });

  const records = batchRecords({ keyHash, at: AT + 1000 });
  const staged = await stageFiles(store, records);
  await assert.rejects(
    store.createBatch({ records, stagedInputs: staged, maxActive: 10, idempotencyKeyHash: keyHash }),
    (error) => {
      assert.ok(error instanceof KeyUsedBySingleJobError);
      assert.deepEqual(error.details, { id: single.id, reason: 'key-used-by-single-job' });
      return true;
    },
  );
});

test('store: a partially expired group is refused on replay', async (t) => {
  const { store, now } = await openStore(t);
  const keyHash = idempotencyKeyHash('expiring-batch-key');
  const records = batchRecords({ keyHash });
  // The second child outlives the first so exactly one member is expired.
  records[1] = { ...records[1], expiresAt: new Date(AT + RETENTION + 10000).toISOString() };
  const staged = await stageFiles(store, records);
  await store.createBatch({ records, stagedInputs: staged, maxActive: 10, idempotencyKeyHash: keyHash });

  now.advance(RETENTION + 1000);
  await store.requestCancel(records[0].id, { actor: 'api', at: now() });
  await store.expire(records[0].id, { at: now() });

  const again = batchRecords({ keyHash, at: now() });
  const restaged = await stageFiles(store, again);
  await assert.rejects(
    store.createBatch({ records: again, stagedInputs: restaged, maxActive: 10, idempotencyKeyHash: keyHash }),
    (error) => {
      assert.ok(error instanceof IncompleteBatchError);
      assert.equal(error.details.expected, 2);
      return true;
    },
  );
});

test('store: createBatch counts every child against the queue cap', async (t) => {
  const { store, dataRoot } = await openStore(t);
  const records = batchRecords();
  const staged = await stageFiles(store, records);
  await assert.rejects(
    store.createBatch({ records, stagedInputs: staged, maxActive: 1 }),
    (error) => {
      assert.ok(error instanceof QueueFullError);
      assert.deepEqual(error.details, { active: 0, maxActive: 1 });
      return true;
    },
  );
  assert.deepEqual(await readdir(path.join(dataRoot, 'jobs')), []);
  assert.equal(store.summary().queued, 0);
});

test('store: a mid-batch failure rolls back only what it created', async (t) => {
  const { store, dataRoot } = await openStore(t);
  const records = batchRecords();
  const staged = await stageFiles(store, records);
  const preCreated = path.join(dataRoot, 'jobs', records[1].id);
  await mkdir(preCreated, { recursive: true });

  await assert.rejects(
    store.createBatch({ records, stagedInputs: staged, maxActive: 10 }),
    (error) => {
      assert.ok(error instanceof JobConflictError);
      return true;
    },
  );
  assert.deepEqual(await readdir(path.join(dataRoot, 'jobs')), [records[1].id]);
  assert.equal(await store.get(records[0].id), null);
  assert.equal(store.summary().queued, 0);
  assert.equal(existsSync(staged[0]), false, 'the moved input went with its rolled-back directory');
  assert.equal(existsSync(staged[1]), true, 'the not-yet-moved input stays with the caller');
});

test('store: a record written before batchId existed reads as null', async (t) => {
  const root = await tempRoot(t);
  const record = baseRecord();
  const { batchId: _batchId, batchSize: _batchSize, ...legacy } = record;
  await seedJob(root, legacy);

  const { store } = await openStore(t, { dataRoot: root });
  const read = await store.get(record.id);
  assert.equal(read.batchId, null);
  assert.equal(read.batchSize, null);
});

test('store: update cannot change the immutable batch identity', async (t) => {
  const { store } = await openStore(t);
  const records = batchRecords();
  const staged = await stageFiles(store, records);
  await store.createBatch({ records, stagedInputs: staged, maxActive: 10 });

  for (const patch of [
    { batchId: 'bat_20261221135500_ffffffff' },
    { batchSize: 3 },
  ]) {
    await assert.rejects(
      store.update(records[0].id, (draft) => ({ ...draft, ...patch })),
      TypeError,
      JSON.stringify(patch),
    );
  }
});

test('store: open sweeps tmp leftovers under the single-writer lock', async (t) => {
  const root = await tempRoot(t);
  const tmpDir = path.join(root, 'tmp');
  await mkdir(tmpDir, { recursive: true });
  await writeFile(path.join(tmpDir, 'upload-x.pdf'), 'x');
  await writeFile(path.join(tmpDir, 'batch-y.zip'), 'y');

  const log = captureLog();
  const store = await JobStore.open({ dataRoot: root, now: clock(), log });
  t.after(() => store.close());

  assert.deepEqual(await readdir(tmpDir), []);
  const sweep = log.entries.find((entry) => entry.event === 'store.tmp-swept');
  assert.equal(sweep?.count, 2);

  await writeFile(path.join(tmpDir, 'after-open.pdf'), 'z');
  assert.deepEqual(await readdir(tmpDir), ['after-open.pdf'], 'only startup sweeps');
});


// M3-WI9: callback state in the durable record.

const CALLBACK_URL = 'http://127.0.0.1:8080/hook';

async function createCallbackViaStore(store, { id, at = AT, callbackUrl = CALLBACK_URL } = {}) {
  const record = baseRecord({ id, at, callbackUrl });
  const stagedInput = await writeStaged(store);
  const outcome = await store.findOrCreate({
    makeRecord: () => structuredClone(record),
    contentKey: record.contentKey,
    stagedInput,
  });
  return outcome.record;
}

test('store: a callback record validates and delivery fields update without touching url/deliveryId', async (t) => {
  const nextId = idGenerator();
  const { store } = await openStore(t, { now: clock(AT) });
  const created = await createCallbackViaStore(store, { id: nextId() });

  assert.equal(created.callback.status, 'pending');
  assert.equal(created.callback.url, CALLBACK_URL);
  assert.equal(created.callback.attempts, 0);
  assert.equal(created.callback.nextAt, null);
  assert.equal(created.callback.lastError, null);
  assert.equal(created.callback.deliveredAt, null);
  assert.match(created.callback.deliveryId, /^dlv_\d{14}_[a-f0-9]{8}$/);
  assert.deepEqual(callbackSummary(created.callback), {
    status: 'pending',
    attempts: 0,
    deliveredAt: null,
  });
  assert.equal(callbackSummary(null), null);

  const updated = await store.update(created.id, (draft) => ({
    ...draft,
    callback: {
      ...draft.callback,
      attempts: 1,
      nextAt: new Date(AT + 1000).toISOString(),
      lastError: 'http-500',
    },
  }));
  assert.equal(updated.callback.attempts, 1);
  assert.equal(updated.callback.lastError, 'http-500');
  assert.equal(updated.callback.nextAt, new Date(AT + 1000).toISOString());

  await assert.rejects(
    store.update(created.id, (draft) => ({
      ...draft,
      callback: { ...draft.callback, url: 'http://127.0.0.1:9090/other' },
    })),
    /callback\.url/,
  );
  await assert.rejects(
    store.update(created.id, (draft) => ({
      ...draft,
      callback: { ...draft.callback, deliveryId: 'dlv_20261222090000_deadbeef' },
    })),
    /callback\.deliveryId/,
  );

  await store.claimNext({ at: AT, totalStages: 8 });
  await store.finish(created.id, {
    status: 'succeeded',
    at: AT + 2000,
    exitCode: 0,
    result: structuredClone(RESULT),
  });
  const expired = await store.expire(created.id, { at: Date.parse(created.expiresAt) });
  assert.equal(expired.record.callback.status, 'failed');
  assert.equal(expired.record.callback.lastError, 'expired');
  assert.equal(expired.record.callback.nextAt, null);
});

test('store: retry starts a new callback sequence with a fresh delivery id', async (t) => {
  const nextId = idGenerator();
  const { store } = await openStore(t, { now: clock(AT) });
  const created = await createCallbackViaStore(store, { id: nextId() });
  await store.claimNext({ at: AT, totalStages: 8 });
  const failed = await store.finish(created.id, {
    status: 'failed',
    at: AT + 1000,
    exitCode: 1,
    error: { reason: 'pipeline-failed', message: 'boom', exitCode: 1 },
  });
  assert.equal(failed.callback.status, 'pending');

  const retried = await store.retry(failed.id, {
    at: AT + 2000,
    expiresAt: new Date(AT + RETENTION).toISOString(),
  });
  assert.equal(retried.status, 'queued');
  assert.equal(retried.callback.status, 'pending');
  assert.equal(retried.callback.attempts, 0);
  assert.equal(retried.callback.nextAt, null);
  assert.equal(retried.callback.lastError, null);
  assert.equal(retried.callback.deliveredAt, null);
  assert.equal(retried.callback.url, CALLBACK_URL);
  assert.notEqual(retried.callback.deliveryId, created.callback.deliveryId);
  assert.match(retried.callback.deliveryId, /^dlv_\d{14}_[a-f0-9]{8}$/);
});

test('store: callback validation rejects malformed state', () => {
  const withCallback = baseRecord({ callbackUrl: CALLBACK_URL });
  const rejects = (patch, label) => {
    assert.throws(
      () => validateJobRecord({ ...withCallback, callback: { ...withCallback.callback, ...patch } }),
      undefined,
      label,
    );
  };
  rejects({ url: 'ftp://127.0.0.1/hook' }, 'non-http url');
  rejects({ url: 'http://user:pass@127.0.0.1/hook' }, 'userinfo');
  rejects({ url: `http://127.0.0.1/${'a'.repeat(2048)}` }, 'url too long');
  rejects({ status: 'unknown' }, 'unknown status');
  rejects({ attempts: -1 }, 'negative attempts');
  rejects({ attempts: 1.5 }, 'non-integer attempts');
  rejects({ nextAt: 'not-a-time' }, 'bad nextAt');
  rejects({ deliveredAt: 'not-a-time' }, 'bad deliveredAt');
  rejects({ deliveryId: 'dlv_bad' }, 'bad delivery id');
  rejects({ lastError: 42 }, 'non-string lastError');
  rejects({ status: 'delivered' }, 'delivered without deliveredAt');
  rejects({ status: 'failed', nextAt: new Date(AT).toISOString() }, 'failed with nextAt');
  rejects({ status: 'pending', deliveredAt: new Date(AT).toISOString() }, 'pending with deliveredAt');
});

// M3-WI9: the dead-letter projection.

test('store: deadLetterPage filters, orders ascending and pages with an exclusive cursor', async (t) => {
  const nextId = idGenerator();
  const { store } = await openStore(t, { now: clock(AT) });

  async function createJob() {
    const made = await createViaStore(store, { id: nextId() });
    await store.claimNext({ at: AT, totalStages: 8 });
    return made.record;
  }

  const failed = await createJob();
  await store.finish(failed.id, {
    status: 'failed',
    at: AT + 1000,
    exitCode: 1,
    error: { reason: 'pipeline-failed', message: 'boom', exitCode: 1 },
  });
  const cancelled = await createJob();
  await store.finish(cancelled.id, {
    status: 'cancelled',
    at: AT + 2000,
    error: { reason: 'cancelled', message: 'Job cancelled', exitCode: null, details: { actor: 'worker' } },
  });
  const succeeded = await createJob();
  await store.finish(succeeded.id, { status: 'succeeded', at: AT + 3000, exitCode: 0, result: structuredClone(RESULT) });
  const queued = await createViaStore(store, { id: nextId() });
  const expired = await store.expire(succeeded.id, { at: Date.parse(succeeded.expiresAt) });
  assert.equal(expired.record.status, 'expired');
  assert.equal(queued.record.status, 'queued');

  const first = await store.deadLetterPage({ limit: 1 });
  assert.equal(first.total, 2, 'total counts every match, including after the cursor');
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].id, failed.id, 'oldest first');
  assert.equal(typeof first.nextCursor, 'string');

  const second = await store.deadLetterPage({ limit: 1, cursor: first.nextCursor });
  assert.equal(second.total, 2);
  assert.equal(second.items[0].id, cancelled.id);
  assert.equal(second.nextCursor, null);

  await assert.rejects(store.deadLetterPage({ cursor: 'nope' }), InvalidCursorError);
  for (const limit of [0, 101, 1.5]) {
    await assert.rejects(store.deadLetterPage({ limit }), TypeError);
  }
});
