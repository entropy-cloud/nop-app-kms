// src/retention.mjs — the TTL sweep timer around store.purgeExpired().
//
// The timer is unref'ed (it never keeps the process alive) and stop() clears it.
// sweep() never rejects: a store failure is logged and returned as `error`, so
// an interval tick can never become an unhandled rejection.

const noopLogger = Object.freeze({
  debug() {},
  info() {},
  warn() {},
  error() {},
  event() {},
});

export function createRetentionSweeper({
  store,
  intervalMs,
  log = noopLogger,
  now = Date.now,
  metrics = null,
} = {}) {
  if (!store || typeof store.purgeExpired !== 'function') {
    throw new TypeError('createRetentionSweeper requires a store with purgeExpired()');
  }
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new TypeError(`intervalMs must be a positive integer, got ${JSON.stringify(intervalMs)}`);
  }
  const clock = typeof now === 'function' ? now : () => now;

  let handle = null;

  async function sweep() {
    metrics?.inc?.('retention.sweeps');
    try {
      const { purged, failed } = await store.purgeExpired({ at: clock() });
      if (purged.length > 0) metrics?.inc?.('retention.purged', purged.length);
      if (failed.length > 0) metrics?.inc?.('retention.failed', failed.length);
      if (purged.length > 0 || failed.length > 0) {
        log.info?.({ event: 'retention.swept', purged: purged.length, failed: failed.length });
      }
      return { purged, failed };
    } catch (error) {
      metrics?.inc?.('retention.failed');
      log.error?.({ event: 'retention.sweep-failed', message: error?.message ?? String(error) });
      return { purged: [], failed: [], error: error?.message ?? String(error) };
    }
  }

  function start() {
    if (handle) return;
    handle = setInterval(() => {
      void sweep();
    }, intervalMs);
    handle.unref?.();
  }

  function stop() {
    if (!handle) return;
    clearInterval(handle);
    handle = null;
  }

  function timer() {
    return handle;
  }

  return { start, stop, sweep, timer };
}
