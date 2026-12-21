// tests/guards.test.mjs — the token-bucket rate limiter and the free-disk
// guard with an injected clock/statfs: exact refill math, no consumption on a
// refusal, pruning, LRU eviction, and the fail-open disk read.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveRepoPath } from '../src/config.mjs';
import { createDiskGuard, createRateLimiter } from '../src/guards.mjs';

function manualClock(start = 0) {
  let value = start;
  const now = () => value;
  now.set = (next) => {
    value = next;
  };
  return now;
}

test('a fresh bucket starts at the burst and is consumed one check at a time', { timeout: 20000 }, () => {
  const clock = manualClock();
  const limiter = createRateLimiter({ limitPerMinute: 60, burst: 3, now: clock });
  assert.deepEqual(limiter.check('a'), { allowed: true, remaining: 2, retryAfterSec: 0 });
  assert.deepEqual(limiter.check('a'), { allowed: true, remaining: 1, retryAfterSec: 0 });
  assert.deepEqual(limiter.check('a'), { allowed: true, remaining: 0, retryAfterSec: 0 });
  const refused = limiter.check('a');
  assert.equal(refused.allowed, false);
  assert.equal(refused.remaining, 0);
  assert.equal(refused.retryAfterSec, 1);
  // keys are independent
  assert.deepEqual(limiter.check('b'), { allowed: true, remaining: 2, retryAfterSec: 0 });
  assert.equal(limiter.size(), 2);
});

test('exact refill with an injected clock, including remaining and retryAfterSec', { timeout: 20000 }, () => {
  const clock = manualClock();
  // 60/min = 0.001 tokens per ms
  const limiter = createRateLimiter({ limitPerMinute: 60, burst: 2, now: clock });
  limiter.check('a');
  limiter.check('a'); // tokens: 0

  clock.set(500);
  const half = limiter.check('a'); // tokens: 0.5, refused
  assert.equal(half.allowed, false);
  assert.equal(half.remaining, 0);
  assert.equal(half.retryAfterSec, 1); // ceil(0.5s)

  clock.set(1000);
  const refilled = limiter.check('a'); // tokens: 1.0, allowed
  assert.equal(refilled.allowed, true);
  assert.equal(refilled.remaining, 0);
  assert.equal(refilled.retryAfterSec, 0);

  // a slow rate makes the retry hint larger: 30/min = 0.0005 tokens per ms
  const slowClock = manualClock();
  const slow = createRateLimiter({ limitPerMinute: 30, burst: 1, now: slowClock });
  slow.check('a');
  assert.equal(slow.check('a').retryAfterSec, 2);
  slowClock.set(1000);
  assert.equal(slow.check('a').retryAfterSec, 1);
});

test('a refused check consumes nothing', { timeout: 20000 }, () => {
  const clock = manualClock();
  const limiter = createRateLimiter({ limitPerMinute: 60, burst: 1, now: clock });
  assert.equal(limiter.check('a').allowed, true);
  clock.set(100);
  assert.equal(limiter.check('a').allowed, false);
  clock.set(1100); // exactly one token after the refusal
  assert.equal(limiter.check('a').allowed, true);
});

test('a backwards clock never shrinks the bucket or double-counts a later jump', { timeout: 20000 }, () => {
  const clock = manualClock(1000);
  const limiter = createRateLimiter({ limitPerMinute: 60, burst: 1, now: clock });
  assert.equal(limiter.check('a').allowed, true); // tokens 0 at t=1000
  clock.set(500); // NTP step back
  assert.equal(limiter.check('a').allowed, false);
  clock.set(1000); // back to the original instant: no refill
  assert.equal(limiter.check('a').allowed, false);
  clock.set(1500); // 500ms after the original origin: 0.5 tokens
  assert.equal(limiter.check('a').allowed, false);
  clock.set(2000); // 1000ms after the original origin: exactly one token
  assert.equal(limiter.check('a').allowed, true);
});

test('buckets idle for more than ten minutes are pruned on every check', { timeout: 20000 }, () => {
  const clock = manualClock();
  const limiter = createRateLimiter({ limitPerMinute: 60, burst: 1, now: clock });
  limiter.check('a');
  limiter.check('b');
  assert.equal(limiter.size(), 2);
  clock.set(600000); // exactly ten minutes: not idle yet
  limiter.check('c');
  assert.equal(limiter.size(), 3);
  clock.set(1200001); // a, b, c are all older than ten minutes
  limiter.check('d');
  assert.equal(limiter.size(), 1);
});

test('a new key over maxKeys evicts the least-recently-seen bucket', { timeout: 20000 }, () => {
  const clock = manualClock();
  const limiter = createRateLimiter({ limitPerMinute: 60, burst: 1, maxKeys: 2, now: clock });
  limiter.check('a'); // a: exhausted at t=0
  clock.set(1);
  limiter.check('b'); // b: exhausted at t=1
  clock.set(2);
  limiter.check('a'); // a is refused but touched: b is now the oldest
  clock.set(3);
  limiter.check('c'); // evicts b
  assert.equal(limiter.size(), 2);
  clock.set(4);
  assert.equal(limiter.check('b').allowed, true, 'b was evicted and starts fresh');
});

test('the disk guard reads the same resolved root and threshold as /health', { timeout: 20000 }, () => {
  const guard = createDiskGuard({
    dataRoot: 'pipeline-data',
    minFreeBytes: 1000,
    statfs: () => ({ bavail: 100, bsize: 4096 }),
  });
  assert.equal(guard.dataRoot, resolveRepoPath('pipeline-data'));
  assert.equal(guard.minFreeBytes, 1000);
  assert.deepEqual(guard.check(), {
    ok: true,
    freeBytes: 409600,
    minFreeBytes: 1000,
    unknown: false,
  });
});

test('the disk guard refuses below the floor and fails open on a throwing statfs', { timeout: 20000 }, () => {
  const low = createDiskGuard({
    dataRoot: '/tmp',
    minFreeBytes: 1000,
    statfs: () => ({ bavail: 1, bsize: 1 }),
  });
  assert.deepEqual(low.check(), {
    ok: false,
    freeBytes: 1,
    minFreeBytes: 1000,
    unknown: false,
  });

  const warnings = [];
  const log = { warn: (fields) => warnings.push(fields) };
  const broken = createDiskGuard({
    dataRoot: '/tmp',
    minFreeBytes: 1000,
    statfs: () => {
      throw new Error('statfs exploded');
    },
    log,
  });
  assert.deepEqual(broken.check(), {
    ok: true,
    freeBytes: null,
    minFreeBytes: 1000,
    unknown: true,
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].event, 'guard.statfs-failed');
});

test('the factories reject invalid construction values', { timeout: 20000 }, () => {
  assert.throws(() => createRateLimiter({ limitPerMinute: 0, burst: 1 }), TypeError);
  assert.throws(() => createRateLimiter({ limitPerMinute: 60, burst: 0 }), TypeError);
  assert.throws(
    () => createRateLimiter({ limitPerMinute: 60, burst: 1, maxKeys: 0 }),
    TypeError,
  );
  assert.throws(() => createDiskGuard({ dataRoot: '', minFreeBytes: 0 }), TypeError);
  assert.throws(() => createDiskGuard({ dataRoot: '/tmp', minFreeBytes: -1 }), TypeError);
});
