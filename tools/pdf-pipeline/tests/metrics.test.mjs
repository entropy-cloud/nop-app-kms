// tests/metrics.test.mjs — the metrics registry: bounded dynamic names, value
// validation, the exact snapshot shape, live-authority sourcing and the
// exclusive pipeline bucket table.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMetrics } from '../src/metrics.mjs';
import { pipelineOutcomeBucket } from '../src/runner.mjs';

const STARTED_AT = Date.parse('2026-12-21T13:55:00.000Z');
const AT = STARTED_AT + 10000;

function createTestMetrics() {
  return createMetrics({ startedAt: STARTED_AT, now: () => AT });
}

test('counters and observations increment and reset keeps startedAt', { timeout: 20000 }, () => {
  const metrics = createTestMetrics();
  metrics.inc('http.requests');
  metrics.inc('http.requests');
  metrics.inc('uploads.bytes', 1234);
  metrics.observe('http.durationMs', 5);
  metrics.observe('http.durationMs', 11);

  let snapshot = metrics.snapshot({});
  assert.equal(snapshot.http.requests, 2);
  assert.equal(snapshot.uploads.bytes, 1234);
  assert.deepEqual(snapshot.http.durationMs, { count: 2, sum: 16, max: 11 });
  assert.equal(snapshot.uptimeMs, 10000);

  metrics.reset();
  snapshot = metrics.snapshot({});
  assert.equal(snapshot.http.requests, 0);
  assert.equal(snapshot.uploads.bytes, 0);
  assert.deepEqual(snapshot.http.durationMs, { count: 0, sum: 0, max: 0 });
  assert.equal(snapshot.uptimeMs, 10000, 'reset keeps startedAt');
});

test('unknown names and invalid dynamic values are TypeErrors', { timeout: 20000 }, () => {
  const metrics = createTestMetrics();
  for (const name of [
    'nope',
    'http.status.20',
    'http.status.abcd',
    'http.status.2000',
    'http.operation.',
    'http.operation.bad id',
    '',
  ]) {
    assert.throws(() => metrics.inc(name), TypeError, name);
  }
  assert.throws(() => metrics.observe('nope', 1), TypeError);
  // valid dynamic names are accepted
  assert.doesNotThrow(() => metrics.inc('http.status.404'));
  assert.doesNotThrow(() => metrics.inc('http.operation.getMetrics'));
});

test('inc/observe reject non-finite and negative values', { timeout: 20000 }, () => {
  const metrics = createTestMetrics();
  for (const value of [-1, NaN, Infinity, -Infinity, '2', null]) {
    assert.throws(() => metrics.inc('http.requests', value), TypeError, String(value));
    assert.throws(() => metrics.observe('http.durationMs', value), TypeError, String(value));
  }
  assert.throws(() => metrics.inc('http.durationMs'), TypeError, 'an observation is not a counter');
  assert.throws(() => metrics.observe('http.requests', 1), TypeError, 'a counter is not an observation');
});

test('the snapshot has exactly the pinned shape', { timeout: 20000 }, () => {
  const metrics = createTestMetrics();
  const snapshot = metrics.snapshot({
    store: { summary: () => ({ queued: 0 }), oldestQueuedAt: () => null },
    runner: { status: () => ({ paused: false, total: 1, busy: 0 }) },
    config: { auth: { required: false }, workers: { concurrency: 1 } },
  });

  assert.deepEqual(Object.keys(snapshot).sort(), [
    'auth',
    'callbacks',
    'downloads',
    'http',
    'jobs',
    'pipeline',
    'queue',
    'retention',
    'uploads',
    'uptimeMs',
    'workers',
  ]);
  assert.deepEqual(Object.keys(snapshot.http).sort(), [
    'byOperation',
    'byStatus',
    'durationMs',
    'errors',
    'requests',
  ]);
  assert.deepEqual(Object.keys(snapshot.http.durationMs).sort(), ['count', 'max', 'sum']);
  assert.deepEqual(Object.keys(snapshot.queue).sort(), ['oldestQueuedAgeMs', 'paused']);
  assert.deepEqual(Object.keys(snapshot.workers).sort(), ['busy', 'total']);
  assert.deepEqual(Object.keys(snapshot.uploads).sort(), ['accepted', 'bytes', 'rejected']);
  assert.deepEqual(Object.keys(snapshot.downloads).sort(), ['bytes', 'count']);
  assert.deepEqual(Object.keys(snapshot.pipeline).sort(), [
    'cancelled',
    'failed',
    'halt',
    'runs',
    'succeeded',
    'timeout',
  ]);
  assert.deepEqual(Object.keys(snapshot.retention).sort(), ['failed', 'purged', 'sweeps']);
  assert.deepEqual(Object.keys(snapshot.callbacks).sort(), ['delivered', 'failed', 'inFlight', 'pending']);
  assert.deepEqual(snapshot.callbacks, { pending: 0, delivered: 0, failed: 0, inFlight: 0 });
  assert.deepEqual(Object.keys(snapshot.auth).sort(), ['enabled', 'rejected']);
  assert.equal(snapshot.queue.oldestQueuedAgeMs, null, 'nothing queued is null');
});

test('jobs, queue and workers come from the injected authorities', { timeout: 20000 }, () => {
  const metrics = createTestMetrics();
  const summary = { queued: 2, running: 1, succeeded: 5, failed: 0, cancelled: 0, expired: 0, corrupt: 0, orphan: 0, missingInput: 0 };
  const snapshot = metrics.snapshot({
    store: { summary: () => summary, oldestQueuedAt: () => new Date(AT - 4000).toISOString() },
    runner: { status: () => ({ paused: true, total: 4, busy: 2 }) },
    config: { auth: { required: true }, workers: { concurrency: 4 } },
  });
  assert.equal(snapshot.jobs, summary);
  assert.deepEqual(snapshot.queue, { paused: true, oldestQueuedAgeMs: 4000 });
  assert.deepEqual(snapshot.workers, { total: 4, busy: 2 });
  assert.deepEqual(snapshot.auth, { enabled: true, rejected: 0 });

  // A missing runner still produces the pinned shape from config.
  const bare = metrics.snapshot({ config: { workers: { concurrency: 3 } } });
  assert.deepEqual(bare.workers, { total: 3, busy: 0 });
  assert.equal(bare.queue.paused, false);
});

test('byStatus and byOperation expand only the registered templates', { timeout: 20000 }, () => {
  const metrics = createTestMetrics();
  metrics.inc('http.status.200');
  metrics.inc('http.status.200');
  metrics.inc('http.status.401');
  metrics.inc('http.operation.getJob');
  const snapshot = metrics.snapshot({});
  assert.deepEqual(snapshot.http.byStatus, { 200: 2, 401: 1 });
  assert.deepEqual(snapshot.http.byOperation, { getJob: 1 });
});

test('the reason -> pipeline bucket mapping is exclusive', { timeout: 20000 }, () => {
  const cases = [
    [{ status: 'succeeded' }, 'succeeded'],
    [{ status: 'failed', error: { reason: 'pipeline-halt' }, outcome: 'pipeline-halt' }, 'halt'],
    [{ status: 'failed', error: { reason: 'timeout' }, outcome: 'timeout' }, 'timeout'],
    [{ status: 'cancelled', error: { reason: 'cancelled' }, outcome: 'cancelled' }, 'cancelled'],
    [{ status: 'failed', error: { reason: 'pipeline-failed' }, outcome: 'pipeline-failed' }, 'failed'],
    [{ status: 'failed', error: { reason: 'packaging-failed' } }, 'failed'],
    [{ status: 'failed', error: { reason: 'publish-failed' } }, 'failed'],
    [{ status: 'failed', error: { reason: 'worker-lost' } }, 'failed'],
    [{ status: 'failed', error: { reason: 'invalid-input' } }, 'failed'],
    // `outcome` alone (the worker summary) is enough
    [{ status: 'failed', outcome: 'timeout' }, 'timeout'],
  ];
  const buckets = new Set();
  for (const [result, expected] of cases) {
    const bucket = pipelineOutcomeBucket(result);
    assert.equal(bucket, expected, JSON.stringify(result));
    buckets.add(bucket);
    if (expected !== 'failed') {
      assert.notEqual(bucket, 'failed', `${expected} is not also failed`);
    }
  }
  assert.deepEqual([...buckets].sort(), ['cancelled', 'failed', 'halt', 'succeeded', 'timeout']);
  // No settled record: not a pipeline event.
  assert.equal(pipelineOutcomeBucket(null), null);
  assert.equal(pipelineOutcomeBucket({ status: 'failed' }), null);
});


test('the callbacks section comes from the dispatcher status', { timeout: 20000 }, () => {
  const metrics = createTestMetrics();
  const snapshot = metrics.snapshot({
    callbacks: { running: true, inFlight: 1, delivered: 3, failed: 1, pending: 2 },
  });
  assert.deepEqual(snapshot.callbacks, { pending: 2, delivered: 3, failed: 1, inFlight: 1 });
  // Extra status fields are not leaked into the snapshot.
  assert.deepEqual(Object.keys(snapshot.callbacks).sort(), ['delivered', 'failed', 'inFlight', 'pending']);
});
