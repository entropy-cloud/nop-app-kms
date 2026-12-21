// src/guards.mjs — the two admission guards in front of an upload: a per-client
// token-bucket rate limiter and a free-disk floor.
//
// Both are plain factories with injectable clock/statfs so tests are
// deterministic and never touch the real data root.

import { statfsSync } from 'node:fs';

import { resolveRepoPath } from './config.mjs';

const REFILL_WINDOW_MS = 60000;
const IDLE_PRUNE_MS = 600000;

export function createRateLimiter({
  limitPerMinute,
  burst,
  now = Date.now,
  maxKeys = 10000,
} = {}) {
  if (!Number.isFinite(limitPerMinute) || limitPerMinute <= 0) {
    throw new TypeError(`limitPerMinute must be a positive number, got ${JSON.stringify(limitPerMinute)}`);
  }
  if (!Number.isFinite(burst) || burst < 1) {
    throw new TypeError(`burst must be a number >= 1, got ${JSON.stringify(burst)}`);
  }
  if (!Number.isInteger(maxKeys) || maxKeys < 1) {
    throw new TypeError(`maxKeys must be a positive integer, got ${JSON.stringify(maxKeys)}`);
  }

  const clock = typeof now === 'function' ? now : () => now;
  const refillPerMs = limitPerMinute / REFILL_WINDOW_MS;
  const buckets = new Map();

  function prune(at) {
    for (const [key, bucket] of buckets) {
      if (at - bucket.lastSeenAt > IDLE_PRUNE_MS) buckets.delete(key);
    }
  }

  function evictLeastRecentlySeen() {
    let oldestKey = null;
    let oldest = Infinity;
    for (const [key, bucket] of buckets) {
      if (bucket.lastSeenAt < oldest) {
        oldest = bucket.lastSeenAt;
        oldestKey = key;
      }
    }
    if (oldestKey !== null) buckets.delete(oldestKey);
  }

  function check(key) {
    const at = Number(clock());
    if (!Number.isFinite(at)) throw new TypeError('the rate limiter clock must return a finite number');
    prune(at);

    let bucket = buckets.get(key);
    if (!bucket) {
      // A new key never exceeds maxKeys: the least-recently-seen bucket goes.
      while (buckets.size >= maxKeys) evictLeastRecentlySeen();
      bucket = { tokens: burst, lastRefillAt: at, lastSeenAt: at };
      buckets.set(key, bucket);
    } else {
      // A backwards clock (NTP) never shrinks the bucket and never moves the
      // refill origin back, so a later forward jump is not double-counted.
      const elapsed = Math.max(0, at - bucket.lastRefillAt);
      bucket.tokens = Math.min(burst, bucket.tokens + elapsed * refillPerMs);
      bucket.lastRefillAt = Math.max(bucket.lastRefillAt, at);
      bucket.lastSeenAt = at;
    }

    // A refused check consumes nothing.
    const allowed = bucket.tokens >= 1;
    if (allowed) bucket.tokens -= 1;
    const remaining = Math.floor(bucket.tokens);
    const retryAfterSec = allowed
      ? 0
      : Math.max(1, Math.ceil((1 - bucket.tokens) / refillPerMs / 1000));
    return { allowed, remaining, retryAfterSec };
  }

  return { check, size: () => buckets.size };
}

// The same data root and floor /health reads, read independently (health.mjs is
// unchanged): a throwing statfs is unknown, not evidence of a full disk.
export function createDiskGuard({ dataRoot, minFreeBytes, statfs = statfsSync, log = null } = {}) {
  if (typeof dataRoot !== 'string' || dataRoot === '') {
    throw new TypeError('createDiskGuard requires a dataRoot');
  }
  if (!Number.isFinite(minFreeBytes) || minFreeBytes < 0) {
    throw new TypeError(`minFreeBytes must be a non-negative number, got ${JSON.stringify(minFreeBytes)}`);
  }
  const root = resolveRepoPath(dataRoot);
  const threshold = Number(minFreeBytes);

  function check() {
    let stats;
    try {
      stats = statfs(root);
    } catch (error) {
      log?.warn?.({
        event: 'guard.statfs-failed',
        dataRoot: root,
        message: error?.message ?? String(error),
      });
      return { ok: true, freeBytes: null, minFreeBytes: threshold, unknown: true };
    }
    const freeBytes = Number(stats?.bavail) * Number(stats?.bsize);
    if (!Number.isFinite(freeBytes)) {
      log?.warn?.({ event: 'guard.statfs-invalid', dataRoot: root });
      return { ok: true, freeBytes: null, minFreeBytes: threshold, unknown: true };
    }
    return { ok: freeBytes >= threshold, freeBytes, minFreeBytes: threshold, unknown: false };
  }

  return { check, dataRoot: root, minFreeBytes: threshold };
}
