// tests/retention.test.mjs — the TTL sweep: results, the unref'ed interval
// handle, stop semantics and the never-reject error path.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRetentionSweeper } from '../src/retention.mjs';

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

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('sweep returns the store result and logs only a non-empty sweep', async () => {
  const log = captureLog();
  let result = { purged: ['job_20261221135500_00000001'], failed: [] };
  const store = { purgeExpired: async () => result };
  const sweeper = createRetentionSweeper({ store, intervalMs: 1000, log, now: () => 1700000000000 });

  assert.deepEqual(await sweeper.sweep(), result);
  assert.ok(log.entries.some((entry) => entry.event === 'retention.swept'));

  log.entries.length = 0;
  result = { purged: [], failed: [] };
  assert.deepEqual(await sweeper.sweep(), result);
  assert.equal(log.entries.length, 0, 'an empty sweep is not logged');
});

test('the interval handle is unref\'ed and stop clears it', () => {
  const store = { purgeExpired: async () => ({ purged: [], failed: [] }) };
  const sweeper = createRetentionSweeper({ store, intervalMs: 60000 });
  assert.equal(sweeper.timer(), null);

  sweeper.start();
  const handle = sweeper.timer();
  assert.notEqual(handle, null);
  assert.equal(handle.hasRef(), false, 'the sweep timer never keeps the process alive');

  sweeper.stop();
  assert.equal(sweeper.timer(), null);
});

test('a tick runs one sweep and stop prevents the next one', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let calls = 0;
  const store = {
    purgeExpired: async () => {
      calls += 1;
      return { purged: [], failed: [] };
    },
  };
  const sweeper = createRetentionSweeper({ store, intervalMs: 1000 });
  sweeper.start();

  t.mock.timers.tick(1000);
  await flush();
  assert.equal(calls, 1);

  sweeper.stop();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(calls, 1, 'a stopped sweeper does not tick');
});

test('a rejecting purgeExpired is logged and returned, never an unhandled rejection', async () => {
  const log = captureLog();
  const store = {
    purgeExpired: async () => {
      throw new Error('store exploded');
    },
  };
  const sweeper = createRetentionSweeper({ store, intervalMs: 1000, log });

  const result = await sweeper.sweep();
  assert.deepEqual(result, { purged: [], failed: [], error: 'store exploded' });
  assert.ok(log.entries.some((entry) => entry.event === 'retention.sweep-failed'));

  // The interval path goes through the same catch: a tick with a failing store
  // must not surface as an unhandled rejection.
  sweeper.start();
  await flush();
  sweeper.stop();
});

test('construction validates its dependencies', () => {
  assert.throws(() => createRetentionSweeper({}), TypeError);
  assert.throws(
    () => createRetentionSweeper({ store: { purgeExpired: async () => ({}) }, intervalMs: 0 }),
    TypeError,
  );
});
