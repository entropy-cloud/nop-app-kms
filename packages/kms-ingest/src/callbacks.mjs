// src/callbacks.mjs — the durable webhook dispatcher.
//
// The delivery state lives in each job record (`callback`), never in an
// in-memory queue: a restart resumes pending deliveries from job.json. One
// delivery is in flight at a time. Delivery is at-least-once (a crash after a
// 2xx but before the record write repeats the callback), so receivers
// deduplicate by X-Pipeline-Delivery.
//
// SSRF posture: the URL was allow-listed at intake, redirects are never
// followed, and only the response status is recorded (the body is read up to a
// cap and discarded, so an error can never echo receiver content into a log).

import { createHmac } from 'node:crypto';

import {
  CALLBACK_SECRET_ENV,
  TERMINAL_STATUSES,
  callbackEventType,
} from './job.mjs';
import { toJobResource } from './jobs.mjs';

const MAX_RESPONSE_BYTES = 4096;

const noopLogger = Object.freeze({
  debug() {},
  info() {},
  warn() {},
  error() {},
  event() {},
});

const defaultSleep = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, Number(ms) || 0));
    timer.unref?.();
  });

// A delivery's terminal state changed underneath it (retry or expire won the
// race): the mutator throws so the store writes nothing.
class StaleDeliveryError extends Error {
  constructor() {
    super('callback delivery is stale');
    this.name = 'StaleDeliveryError';
  }
}

function sameSequence(record, selection) {
  return (
    record !== null &&
    record !== undefined &&
    record.status === selection.status &&
    record.finishedAt === selection.finishedAt &&
    record.callback?.deliveryId === selection.callback?.deliveryId &&
    TERMINAL_STATUSES.includes(record.status)
  );
}

async function drainBody(response) {
  const body = response?.body;
  if (!body) return;
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    let total = 0;
    try {
      while (total < MAX_RESPONSE_BYTES) {
        const { done, value } = await reader.read();
        if (done) return;
        total += value?.byteLength ?? value?.length ?? 0;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return;
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    let total = 0;
    for await (const chunk of body) {
      total += chunk?.byteLength ?? chunk?.length ?? 0;
      if (total >= MAX_RESPONSE_BYTES) break;
    }
  }
}

export function createCallbackDispatcher({
  store,
  config,
  log = noopLogger,
  now = Date.now,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  secret,
} = {}) {
  if (!store) throw new TypeError('createCallbackDispatcher requires the job store');
  if (!config?.callbacks) throw new TypeError('createCallbackDispatcher requires the service config');
  if (typeof fetchImpl !== 'function') throw new TypeError('createCallbackDispatcher requires fetch');
  if (typeof secret !== 'string' || secret === '') {
    throw new TypeError(`createCallbackDispatcher requires the secret from ${CALLBACK_SECRET_ENV}`);
  }

  const clock = typeof now === 'function' ? now : () => now;
  const settings = config.callbacks;

  let started = false;
  let stopped = false;
  let running = false;
  let inFlight = 0;
  let delivered = 0;
  let failed = 0;
  let pendingCount = 0;
  let loopPromise = null;
  let stopPromise = null;
  let activePromise = null;
  let activeController = null;
  let wakeResolve = null;
  let woken = false;
  const timers = new Set();

  function trackedSleep(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        resolve();
      }, Math.max(0, Number(ms) || 0));
      timer.unref?.();
      timers.add(timer);
    });
  }

  const wait = sleep === defaultSleep ? trackedSleep : sleep;

  function wake() {
    if (wakeResolve !== null) {
      const resolve = wakeResolve;
      wakeResolve = null;
      resolve();
      return;
    }
    woken = true;
  }

  async function idle(ms) {
    if (woken) {
      woken = false;
      return;
    }
    let resolveWake;
    const wakePromise = new Promise((resolve) => {
      resolveWake = resolve;
    });
    wakeResolve = resolveWake;
    try {
      await Promise.race([wait(ms), wakePromise]);
    } finally {
      if (wakeResolve === resolveWake) wakeResolve = null;
    }
  }

  // One full scan of the durable index: due pending deliveries, oldest first.
  // `pending` is the status() counter as of this scan (the store is the
  // authority; the dispatcher only caches the last observed number).
  async function scan() {
    const records = [];
    let cursor = null;
    do {
      const page = await store.list({ limit: 100, cursor });
      records.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);

    pendingCount = records.filter((record) => record.callback?.status === 'pending').length;
    const at = clock();
    return records
      .filter(
        (record) =>
          record.callback?.status === 'pending' &&
          TERMINAL_STATUSES.includes(record.status) &&
          record.status !== 'expired' &&
          (record.callback.nextAt === null || Date.parse(record.callback.nextAt) <= at),
      )
      .sort((a, b) =>
        a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      );
  }

  // First selection of a due delivery stamps nextAt (the record now says "an
  // attempt is due"), so a crash mid-POST leaves a still-due record behind.
  async function claim(selection) {
    if (selection.callback.nextAt !== null) return selection;
    const at = clock();
    const updated = await store.update(selection.id, (draft) => {
      if (!sameSequence(draft, selection)) throw new StaleDeliveryError();
      return { ...draft, callback: { ...draft.callback, nextAt: new Date(at).toISOString() } };
    });
    return updated;
  }

  async function recordFailure(selection, shortError) {
    const at = clock();
    let becameFailed = false;
    try {
      await store.update(selection.id, (draft) => {
        if (!sameSequence(draft, selection)) throw new StaleDeliveryError();
        const attempts = draft.callback.attempts + 1;
        if (attempts >= settings.maxDeliveries) {
          becameFailed = true;
          return {
            ...draft,
            callback: {
              ...draft.callback,
              status: 'failed',
              attempts,
              nextAt: null,
              lastError: shortError,
            },
          };
        }
        const delay = Math.min(settings.maxDelayMs, settings.baseDelayMs * 2 ** (attempts - 1));
        return {
          ...draft,
          callback: {
            ...draft.callback,
            attempts,
            nextAt: new Date(at + delay).toISOString(),
            lastError: shortError,
          },
        };
      });
    } catch (error) {
      if (error instanceof StaleDeliveryError) {
        log.info({ event: 'callback.stale', id: selection.id, deliveryId: selection.callback?.deliveryId ?? null });
        return;
      }
      throw error;
    }
    if (becameFailed) failed += 1;
  }

  async function recordSuccess(selection) {
    const at = clock();
    try {
      await store.update(selection.id, (draft) => {
        if (!sameSequence(draft, selection)) throw new StaleDeliveryError();
        return {
          ...draft,
          callback: {
            ...draft.callback,
            status: 'delivered',
            deliveredAt: new Date(at).toISOString(),
            lastError: null,
            nextAt: null,
          },
        };
      });
    } catch (error) {
      if (error instanceof StaleDeliveryError) {
        log.info({ event: 'callback.stale', id: selection.id, deliveryId: selection.callback?.deliveryId ?? null });
        return;
      }
      throw error;
    }
    delivered += 1;
  }

  async function deliver(selection) {
    const claimed = await claim(selection);
    const at = clock();
    // Re-check immediately before the POST: a retry or an expiry may have won
    // the race while the claim was queued.
    const fresh = await store.get(claimed.id);
    if (!sameSequence(fresh, claimed)) return;
    const event = callbackEventType(fresh);
    if (event === null) return;

    const timestamp = String(Math.floor(at / 1000));
    const body = JSON.stringify({
      event,
      deliveryId: fresh.callback.deliveryId,
      sentAt: new Date(at).toISOString(),
      job: toJobResource(fresh),
    });
    const signature = createHmac('sha256', secret)
      .update(`${timestamp}.${body}`)
      .digest('hex');

    const controller = new AbortController();
    activeController = controller;
    inFlight = 1;
    let timedOut = false;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, settings.timeoutMs);
    timeoutTimer.unref?.();
    timers.add(timeoutTimer);

    let response = null;
    let shortError = null;
    try {
      response = await fetchImpl(fresh.callback.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Pipeline-Event': event,
          'X-Pipeline-Delivery': fresh.callback.deliveryId,
          'X-Pipeline-Timestamp': timestamp,
          'X-Pipeline-Signature': `sha256=${signature}`,
        },
        body,
        redirect: 'manual',
        signal: controller.signal,
      });
      await drainBody(response);
    } catch (error) {
      shortError = timedOut ? 'timeout' : (error?.code ?? 'network-error');
    } finally {
      clearTimeout(timeoutTimer);
      timers.delete(timeoutTimer);
      inFlight = 0;
      activeController = null;
    }

    if (response !== null && response.status >= 200 && response.status < 300) {
      await recordSuccess(claimed);
    } else if (response !== null) {
      await recordFailure(claimed, `http-${response.status}`);
    } else {
      await recordFailure(claimed, shortError);
    }
  }

  async function loop() {
    running = true;
    try {
      while (!stopped) {
        let selection = null;
        try {
          selection = (await scan())[0] ?? null;
        } catch (error) {
          log.error({ event: 'callback.scan-failed', message: error?.message ?? String(error) });
        }
        if (stopped) break;
        if (selection === null) {
          await idle(settings.pollMs);
          continue;
        }
        activePromise = deliver(selection)
          .catch((error) => {
            log.error({ event: 'callback.delivery-failed', id: selection.id, message: error?.message ?? String(error) });
          })
          .finally(() => {
            activePromise = null;
          });
        await activePromise;
      }
    } finally {
      running = false;
    }
  }

  function start() {
    if (started) return status();
    started = true;
    stopped = false;
    loopPromise = loop();
    return status();
  }

  function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      stopped = true;
      wake();
      activeController?.abort();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      await loopPromise;
      if (activePromise) await activePromise.catch(() => {});
      return { stopped: true, delivered, failed, pending: pendingCount };
    })();
    return stopPromise;
  }

  function status() {
    return { running, inFlight, delivered, failed, pending: pendingCount };
  }

  return { start, wake, stop, status };
}
