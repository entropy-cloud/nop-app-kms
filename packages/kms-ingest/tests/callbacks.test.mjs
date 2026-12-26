// tests/callbacks.test.mjs — the durable webhook dispatcher against a local
// node:http receiver and fake fetches: HMAC headers/body, success, exact
// backoff, exhaustion, maxDelayMs capping, redirects, timeout, network errors,
// the 4 KiB response cap, retry/expire races, stop, and restart recovery.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCallbackDispatcher } from '../src/callbacks.mjs';
import { loadConfig } from '../src/config.mjs';
import { createJobRecord, newJobId } from '../src/job.mjs';
import { JobStore } from '../src/store.mjs';

const AT = Date.parse('2026-12-22T09:00:00.000Z');
const RETENTION = 604800000;
const SECRET = 'test-callback-secret';

const RESULT = {
  workdir: 'manual',
  zip: { size: 10, sha256: 'a'.repeat(64), filename: 'manual-ab12cd34.zip' },
  files: { count: 1, bytes: 5 },
  published: null,
};

function manualClock(start = AT) {
  let value = start;
  const now = () => value;
  now.advance = (ms) => {
    value += ms;
    return value;
  };
  return now;
}

async function waitFor(predicate, { timeout = 5000, interval = 5, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`waitFor timed out: ${label}`);
}

function capturingLog() {
  const entries = [];
  const push = (level) => (fields) => entries.push({ level, fields });
  return {
    entries,
    log: {
      debug: push('debug'),
      info: push('info'),
      warn: push('warn'),
      error: push('error'),
      event: (name, fields = {}) => entries.push({ level: 'info', fields: { event: name, ...fields } }),
    },
  };
}

async function startReceiver(t, { responses = [200], bodies = {}, beforeRespond = null, clock = null } = {}) {
  const requests = [];
  let index = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', async () => {
      const at = index;
      index += 1;
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
        at: clock === null ? null : clock(),
      });
      if (beforeRespond) await beforeRespond({ index: at, requests });
      const status = responses[Math.min(at, responses.length - 1)];
      const responseBody = bodies[at] ?? 'ok';
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end(responseBody);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  );
  return { url: `http://127.0.0.1:${port}/hook`, port, requests, server };
}

let jobCounter = 0;

// One terminal record in the real store, optionally carrying a callback.
async function terminalJob(store, { callbackUrl = null, status = 'succeeded', at = AT } = {}) {
  jobCounter += 1;
  const id = newJobId(() => at, () => jobCounter.toString(16).padStart(8, '0'));
  const digest = createHash('sha256').update(`callback-job-${jobCounter}`).digest('hex');
  const record = createJobRecord({
    id,
    at,
    input: { filename: 'manual.pdf', size: 10, sha256: digest },
    options: { until: 'S6', profile: 'default', target: 'manual', priority: 0 },
    retentionMs: RETENTION,
    maxAttempts: 3,
    callbackUrl,
  });
  const staged = path.join(store.tmpDir, `${id}.pdf`);
  await writeFile(staged, '%PDF-1.4');
  await store.findOrCreate({ makeRecord: () => record, contentKey: record.contentKey, stagedInput: staged });
  await store.claimNext({ at, totalStages: 8 });
  if (status === 'succeeded') {
    await store.finish(id, { status: 'succeeded', at, exitCode: 0, result: RESULT });
  } else if (status === 'failed') {
    await store.finish(id, {
      status: 'failed',
      at,
      exitCode: 1,
      error: { reason: 'pipeline-failed', message: 'boom', exitCode: 1 },
    });
  } else if (status === 'cancelled') {
    await store.finish(id, {
      status: 'cancelled',
      at,
      error: { reason: 'cancelled', message: 'Job cancelled', exitCode: null, details: { actor: 'worker' } },
    });
  }
  return store.get(id);
}

async function harness(t, { configPatch, now = manualClock() } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-callbacks-'));
  const dataRoot = path.join(root, 'data');
  const { config } = loadConfig({ env: {} });
  config.storage.dataRoot = dataRoot;
  config.callbacks.enabled = true;
  config.callbacks.allowedHosts = ['127.0.0.1'];
  config.callbacks.pollMs = 100;
  configPatch?.(config);
  const store = await JobStore.open({ dataRoot, now });
  t.after(async () => {
    await store.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  return { root, dataRoot, config, store, now, t };
}

function dispatcherFor(h, { secret = SECRET, fetchImpl = fetch, sleep, now, log } = {}) {
  const dispatcher = createCallbackDispatcher({
    store: h.store,
    config: h.config,
    log,
    now: now ?? h.now,
    sleep:
      sleep ??
      (async (ms) => {
        h.now.advance(ms);
        // Yield a macrotask: an immediately-resolving sleep would otherwise
        // starve timers (the dispatcher loop would spin in microtasks).
        await new Promise((resolve) => setImmediate(resolve));
      }),
    fetchImpl,
    secret,
  });
  // A failed assertion must not leave the loop running past the test.
  h.t.after(() => dispatcher.stop());
  return dispatcher;
}

const timeout = (ms, label = 'operation') =>
  new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });

test('callback: a 2xx delivery sends the exact HMAC headers and the job resource', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const receiver = await startReceiver(t, { clock: h.now });
  const record = await terminalJob(h.store, { callbackUrl: receiver.url });
  const { entries, log } = capturingLog();
  const dispatcher = dispatcherFor(h, { log });

  dispatcher.start();
  await waitFor(() => receiver.requests.length === 1, { label: 'one callback' });
  await waitFor(async () => (await h.store.get(record.id)).callback.status === 'delivered', {
    label: 'delivery recorded',
  });
  await dispatcher.stop();

  const request = receiver.requests[0];
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/hook');
  assert.equal(request.headers['content-type'], 'application/json');
  assert.equal(request.headers['x-pipeline-event'], 'job.succeeded');
  assert.equal(request.headers['x-pipeline-delivery'], record.callback.deliveryId);
  assert.match(request.headers['x-pipeline-timestamp'], /^\d+$/);
  const expected = createHmac('sha256', SECRET)
    .update(`${request.headers['x-pipeline-timestamp']}.${request.body}`)
    .digest('hex');
  assert.equal(request.headers['x-pipeline-signature'], `sha256=${expected}`);

  const payload = JSON.parse(request.body);
  assert.equal(payload.event, 'job.succeeded');
  assert.equal(payload.deliveryId, record.callback.deliveryId);
  assert.equal(payload.sentAt, new Date(AT).toISOString());
  assert.equal(payload.job.id, record.id);
  assert.equal(payload.job.status, 'succeeded');
  assert.deepEqual(payload.job.callback, { status: 'pending', attempts: 0, deliveredAt: null });
  for (const hidden of ['url', 'deliveryId', 'lastError', 'nextAt']) {
    assert.equal(Object.hasOwn(payload.job.callback, hidden), false, hidden);
  }

  const delivered = await h.store.get(record.id);
  assert.equal(delivered.callback.status, 'delivered');
  assert.equal(delivered.callback.deliveredAt, new Date(AT).toISOString());
  assert.equal(delivered.callback.nextAt, null);
  assert.equal(delivered.callback.lastError, null);
  assert.equal(delivered.callback.attempts, 0);

  const logged = JSON.stringify(entries);
  assert.equal(logged.includes(SECRET), false, 'secret never logged');
  assert.equal(logged.includes(receiver.url), false, 'callback URL never logged');
});

test('callback: a 500 then success uses the exact exponential backoff', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const receiver = await startReceiver(t, { responses: [500, 200], clock: h.now });
  const record = await terminalJob(h.store, { callbackUrl: receiver.url });
  const dispatcher = dispatcherFor(h);

  dispatcher.start();
  await waitFor(() => receiver.requests.length === 1, { label: 'first attempt' });
  await waitFor(async () => (await h.store.get(record.id)).callback.attempts === 1, {
    label: 'first failure recorded',
  });
  const afterFirst = await h.store.get(record.id);
  assert.equal(afterFirst.callback.status, 'pending');
  assert.equal(afterFirst.callback.lastError, 'http-500');
  assert.equal(
    Date.parse(afterFirst.callback.nextAt),
    receiver.requests[0].at + h.config.callbacks.baseDelayMs,
  );

  await waitFor(() => receiver.requests.length === 2, { label: 'second attempt' });
  await waitFor(async () => (await h.store.get(record.id)).callback.status === 'delivered', {
    label: 'delivered',
  });
  await dispatcher.stop();

  const delivered = await h.store.get(record.id);
  assert.equal(delivered.callback.deliveryId, record.callback.deliveryId, 'delivery id is stable');
  assert.equal(delivered.callback.attempts, 1);
});

test('callback: attempts exhaustion marks the callback failed', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.callbacks.maxDeliveries = 2;
      config.callbacks.baseDelayMs = 100;
    },
  });
  const receiver = await startReceiver(t, { responses: [500], clock: h.now });
  const record = await terminalJob(h.store, { callbackUrl: receiver.url });
  const dispatcher = dispatcherFor(h);

  dispatcher.start();
  await waitFor(async () => (await h.store.get(record.id)).callback.status === 'failed', {
    label: 'callback failed',
  });
  await dispatcher.stop();

  const failedRecord = await h.store.get(record.id);
  assert.equal(failedRecord.callback.attempts, 2);
  assert.equal(failedRecord.callback.nextAt, null);
  assert.equal(failedRecord.callback.lastError, 'http-500');
  assert.equal(receiver.requests.length, 2);
});

test('callback: maxDelayMs caps the backoff', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.callbacks.maxDeliveries = 10;
      config.callbacks.baseDelayMs = 100;
      config.callbacks.maxDelayMs = 250;
    },
  });
  const receiver = await startReceiver(t, { responses: [500], clock: h.now });
  const record = await terminalJob(h.store, { callbackUrl: receiver.url });
  const dispatcher = dispatcherFor(h, {
    // Stop advancing after the third attempt: the record stays at its exact
    // capped nextAt instead of racing into a fourth delivery.
    sleep: async (ms) => {
      if (receiver.requests.length >= 3) return new Promise(() => {});
      h.now.advance(ms);
      await new Promise((resolve) => setImmediate(resolve));
    },
  });

  dispatcher.start();
  await waitFor(async () => (await h.store.get(record.id)).callback.attempts === 3, {
    label: 'three attempts',
  });

  const capped = await h.store.get(record.id);
  assert.equal(Date.parse(capped.callback.nextAt), receiver.requests[2].at + 250);
});

test('callback: a redirect is a failure and its target receives no request', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const calls = [];
  const target = 'http://127.0.0.1:9/redirect-target';
  const fetchImpl = async (url, init) => {
    calls.push({ url, redirect: init.redirect });
    return { status: 302, headers: new Headers({ location: target }), body: null };
  };
  const record = await terminalJob(h.store, { callbackUrl: 'http://127.0.0.1:9/hook' });
  const dispatcher = dispatcherFor(h, { fetchImpl });

  dispatcher.start();
  await waitFor(async () => (await h.store.get(record.id)).callback.attempts === 1, {
    label: 'redirect recorded',
  });
  await dispatcher.stop();

  assert.ok(calls.length >= 1);
  for (const call of calls) {
    assert.equal(call.url, 'http://127.0.0.1:9/hook');
    assert.equal(call.redirect, 'manual');
  }
  assert.equal(calls.some((call) => call.url === target), false);
  assert.equal((await h.store.get(record.id)).callback.lastError, 'http-302');
});

test('callback: a timeout records the timeout code', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.callbacks.timeoutMs = 1000;
      config.callbacks.maxDeliveries = 1;
    },
  });
  const fetchImpl = (url, { signal }) =>
    new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  const record = await terminalJob(h.store, { callbackUrl: 'http://127.0.0.1:9/hook' });
  const dispatcher = dispatcherFor(h, { fetchImpl });

  dispatcher.start();
  await waitFor(async () => (await h.store.get(record.id)).callback.attempts === 1, {
    timeout: 10000,
    label: 'timeout recorded',
  });
  await dispatcher.stop();
  assert.equal((await h.store.get(record.id)).callback.lastError, 'timeout');
});

test('callback: a network error records its short code', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const fetchImpl = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  };
  const record = await terminalJob(h.store, { callbackUrl: 'http://127.0.0.1:9/hook' });
  const dispatcher = dispatcherFor(h, { fetchImpl });

  dispatcher.start();
  await waitFor(async () => (await h.store.get(record.id)).callback.attempts === 1, {
    label: 'network error recorded',
  });
  await dispatcher.stop();
  assert.equal((await h.store.get(record.id)).callback.lastError, 'ECONNREFUSED');
});

test('callback: a 10 KiB response body is drained and only the status is recorded', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const receiver = await startReceiver(t, {
    responses: [500],
    bodies: { 0: 'x'.repeat(10240) },
    clock: h.now,
  });
  const record = await terminalJob(h.store, { callbackUrl: receiver.url });
  const dispatcher = dispatcherFor(h);

  dispatcher.start();
  await waitFor(async () => (await h.store.get(record.id)).callback.attempts === 1, {
    label: 'oversize body delivered',
  });
  await dispatcher.stop();

  const updated = await h.store.get(record.id);
  assert.equal(updated.callback.lastError, 'http-500');
  assert.equal(JSON.stringify(updated).includes('x'.repeat(32)), false);
});

test('callback: the response reader stops at 4 KiB and is cancelled', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.callbacks.maxDeliveries = 1;
    },
  });
  let consumed = 0;
  let cancelled = false;
  const fetchImpl = async () => ({
    status: 500,
    body: {
      getReader() {
        return {
          async read() {
            consumed += 1024;
            return { done: false, value: new Uint8Array(1024) };
          },
          async cancel() {
            cancelled = true;
          },
        };
      },
    },
  });
  const record = await terminalJob(h.store, { callbackUrl: 'http://127.0.0.1:9/hook' });
  const dispatcher = dispatcherFor(h, { fetchImpl });

  dispatcher.start();
  await waitFor(async () => (await h.store.get(record.id)).callback.attempts === 1, {
    label: 'capped read recorded',
  });
  await dispatcher.stop();

  assert.equal(consumed, 4096);
  assert.equal(cancelled, true);
});

test('callback: failed and cancelled jobs deliver their own event type', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const receiver = await startReceiver(t, { clock: h.now });
  const failed = await terminalJob(h.store, { callbackUrl: receiver.url, status: 'failed' });
  const cancelled = await terminalJob(h.store, { callbackUrl: receiver.url, status: 'cancelled' });
  const dispatcher = dispatcherFor(h);

  dispatcher.start();
  await waitFor(() => receiver.requests.length === 2, { label: 'two callbacks' });
  await waitFor(
    async () =>
      (await h.store.get(failed.id)).callback.status === 'delivered' &&
      (await h.store.get(cancelled.id)).callback.status === 'delivered',
    { label: 'both delivered' },
  );
  await dispatcher.stop();

  const byEvent = Object.fromEntries(
    receiver.requests.map((request) => [
      request.headers['x-pipeline-event'],
      JSON.parse(request.body).job.status,
    ]),
  );
  assert.deepEqual(byEvent, { 'job.failed': 'failed', 'job.cancelled': 'cancelled' });
});

test('callback: retry mints a new delivery id and the later success is delivered', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const receiver = await startReceiver(t, { clock: h.now });
  const record = await terminalJob(h.store, { callbackUrl: receiver.url, status: 'failed' });

  const retried = await h.store.retry(record.id, {
    at: AT + 5000,
    expiresAt: new Date(AT + RETENTION).toISOString(),
  });
  assert.equal(retried.callback.status, 'pending');
  assert.equal(retried.callback.attempts, 0);
  assert.equal(retried.callback.url, record.callback.url);
  assert.notEqual(retried.callback.deliveryId, record.callback.deliveryId);
  assert.match(retried.callback.deliveryId, /^dlv_\d{14}_[a-f0-9]{8}$/);

  // Finish the retried run again, then deliver the new terminal sequence.
  await h.store.claimNext({ at: AT + 6000, totalStages: 8 });
  await h.store.finish(record.id, { status: 'succeeded', at: AT + 6000, exitCode: 0, result: RESULT });
  const dispatcher = dispatcherFor(h);
  dispatcher.start();
  await waitFor(() => receiver.requests.length === 1, { label: 'new delivery' });
  await waitFor(async () => (await h.store.get(record.id)).callback.status === 'delivered', {
    label: 'new delivery done',
  });
  await dispatcher.stop();

  assert.equal(receiver.requests[0].headers['x-pipeline-delivery'], retried.callback.deliveryId);
});

test('callback: a retry during the POST leaves the reset pending and is not clobbered', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  let retried = null;
  const receiver = await startReceiver(t, {
    clock: h.now,
    beforeRespond: async () => {
      if (retried !== null) return;
      retried = await h.store.retry(jobId, {
        at: AT + 5000,
        expiresAt: new Date(AT + RETENTION).toISOString(),
      });
    },
  });
  const record = await terminalJob(h.store, { callbackUrl: receiver.url, status: 'failed' });
  const jobId = record.id;
  const dispatcher = dispatcherFor(h);

  dispatcher.start();
  await waitFor(() => retried !== null, { label: 'retry during POST' });
  // Let the in-flight response settle and the stale update be skipped.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const current = await h.store.get(record.id);
  assert.equal(current.status, 'queued');
  assert.equal(current.callback.status, 'pending');
  assert.equal(current.callback.deliveryId, retried.callback.deliveryId);
  assert.equal(current.callback.deliveredAt, null);

  // The later success of the retried run is delivered under the new id.
  await h.store.claimNext({ at: AT + 6000, totalStages: 8 });
  await h.store.finish(record.id, { status: 'succeeded', at: AT + 6000, exitCode: 0, result: RESULT });
  await waitFor(() => receiver.requests.length === 2, { label: 'second delivery' });
  await waitFor(async () => (await h.store.get(record.id)).callback.status === 'delivered', {
    label: 'second delivery done',
  });
  await dispatcher.stop();
  assert.equal(receiver.requests[1].headers['x-pipeline-delivery'], retried.callback.deliveryId);
});

test('callback: an expire during the POST marks the callback failed and is not overwritten', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.retentionMs = 1000;
    },
  });
  const record = await terminalJob(h.store, { callbackUrl: 'http://127.0.0.1:9/hook' });
  let expired = null;
  const fetchImpl = async () => {
    expired = await h.store.expire(record.id, { at: Date.parse(record.expiresAt) });
    return { status: 200, body: null };
  };
  const dispatcher = dispatcherFor(h, { fetchImpl });

  dispatcher.start();
  await waitFor(() => expired !== null, { label: 'expire during POST' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await dispatcher.stop();

  const current = await h.store.get(record.id);
  assert.equal(current.status, 'expired');
  assert.equal(current.callback.status, 'failed');
  assert.equal(current.callback.lastError, 'expired');
  assert.equal(current.callback.deliveredAt, null);
});

test('callback: an expire with a pending callback sends nothing', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const receiver = await startReceiver(t, { clock: h.now });
  const record = await terminalJob(h.store, { callbackUrl: receiver.url });
  const expired = await h.store.expire(record.id, { at: Date.parse(record.expiresAt) });
  assert.equal(expired.record.callback.status, 'failed');
  assert.equal(expired.record.callback.lastError, 'expired');

  const dispatcher = dispatcherFor(h);
  dispatcher.start();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await dispatcher.stop();
  assert.equal(receiver.requests.length, 0);
});

test('callback: stop is idempotent and resolves with a pending future nextAt and an in-flight fetch', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const waiting = await terminalJob(h.store, { callbackUrl: 'http://127.0.0.1:9/wait' });
  // A future nextAt: the loop sleeps until the injected wake.
  await h.store.update(waiting.id, (draft) => ({
    ...draft,
    callback: { ...draft.callback, nextAt: new Date(AT + 10 * 60 * 1000).toISOString() },
  }));

  const hanging = await terminalJob(h.store, { callbackUrl: 'http://127.0.0.1:9/hang' });
  const fetchImpl = (url, { signal }) =>
    new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  const dispatcher = dispatcherFor(h, {
    fetchImpl,
    sleep: () => new Promise(() => {}),
  });

  dispatcher.start();
  await waitFor(() => dispatcher.status().inFlight === 1, { label: 'in flight' });
  const first = dispatcher.stop();
  const second = dispatcher.stop();
  assert.equal(first, second, 'stop is idempotent');
  await Promise.race([first, timeout(5000, 'stop')]);
  assert.equal((await h.store.get(hanging.id)).callback.attempts, 1);
});

test('callback: restart recovery resumes a pending delivery from a standalone data root', { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-callback-restart-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'data');
  const { config } = loadConfig({ env: {} });
  config.storage.dataRoot = dataRoot;
  config.callbacks.enabled = true;
  config.callbacks.allowedHosts = ['127.0.0.1'];
  config.callbacks.pollMs = 100;
  const now = manualClock();
  const receiver = await startReceiver(t, { clock: now });

  let store = await JobStore.open({ dataRoot, now });
  const record = await terminalJob(store, { callbackUrl: receiver.url });
  assert.equal(record.callback.status, 'pending');
  await store.close();

  store = await JobStore.open({ dataRoot, now });
  const dispatcher = createCallbackDispatcher({
    store,
    config,
    now,
    sleep: async (ms) => {
      now.advance(ms);
      await new Promise((resolve) => setImmediate(resolve));
    },
    fetchImpl: fetch,
    secret: SECRET,
  });
  dispatcher.start();
  await waitFor(() => receiver.requests.length === 1, { label: 'recovered delivery' });
  await waitFor(async () => (await store.get(record.id)).callback.status === 'delivered', {
    label: 'recovered delivery done',
  });
  await dispatcher.stop();
  await store.close();
});
