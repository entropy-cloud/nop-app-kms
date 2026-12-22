// src/runner.mjs — the scheduling loop over the durable queue.
//
// One loop, one wake primitive and exactly `workers.concurrency` slots. The
// store owns every record write (claim, finish); the worker owns the child
// process; the runner owns who runs when, and is the only component that
// starts and stops a claim.
//
// The loop never exits merely because the pool is full: it waits on the wake
// primitive and a settled run signals it, so one started runner keeps draining
// an unbounded stream of jobs.

import { stat } from 'node:fs/promises';
import path from 'node:path';

const noopLogger = Object.freeze({
  debug() {},
  info() {},
  warn() {},
  error() {},
  event() {},
});

function pdfStem(filename) {
  return filename.toLowerCase().endsWith('.pdf') ? filename.slice(0, -4) : filename;
}

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

// One promise that resolves on signal or timeout. A signal with no waiter is
// latched, so it resolves the next wait immediately (no lost wakeup); a waiting
// promise is replaced after every wait (no busy loop), and the timeout timer is
// cleared on signal and unref'ed.
export function createWakePrimitive() {
  let latched = false;
  let pending = null;

  function signal() {
    if (pending) {
      const { resolve, timer } = pending;
      pending = null;
      if (timer) clearTimeout(timer);
      resolve();
      return;
    }
    latched = true;
  }

  function wait(ms) {
    if (latched) {
      latched = false;
      return Promise.resolve();
    }
    if (pending) return pending.promise;
    let resolve;
    const promise = new Promise((settle) => {
      resolve = settle;
    });
    const timer = setTimeout(() => {
      if (pending?.promise === promise) {
        pending = null;
        resolve();
      }
    }, Math.max(0, Number(ms) || 0));
    timer.unref?.();
    pending = { promise, resolve, timer };
    return promise;
  }

  return { wait, signal };
}

// The closed reason -> pipeline bucket mapping, exclusive by construction:
// halt/timeout/cancelled never also count as failed. `null` means the run has
// no settled record (a rejected worker.run) and is not a pipeline event.
export function pipelineOutcomeBucket(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.status === 'succeeded') return 'succeeded';
  const reason = result.error?.reason ?? result.outcome ?? null;
  if (reason === 'pipeline-halt') return 'halt';
  if (reason === 'timeout') return 'timeout';
  if (reason === 'cancelled') return 'cancelled';
  if (reason === null) return null;
  return 'failed';
}

export function createRunner({
  store,
  config,
  log = noopLogger,
  now = Date.now,
  worker,
  metrics = null,
  onSettled = null,
} = {}) {
  if (!store) throw new TypeError('createRunner requires the job store');
  if (!config) throw new TypeError('createRunner requires the service config');
  if (!worker || typeof worker.run !== 'function') throw new TypeError('createRunner requires a worker with run()');

  const clock = typeof now === 'function' ? now : () => now;
  const concurrency = config.workers.concurrency;
  const idlePollMs = config.workers.idlePollMs;
  const totalStages = config.pipeline.stages.length;

  const wakePrimitive = createWakePrimitive();
  // Callable signal with the primitive's wait exposed for the loop (and tests).
  function wake() {
    wakePrimitive.signal();
  }
  wake.wait = (ms) => wakePrimitive.wait(ms);

  const slots = Array.from({ length: concurrency }, (_, index) => ({
    id: `slot-${index + 1}`,
    busy: false,
    jobId: null,
  }));
  const active = new Map();
  let started = false;
  let stopping = false;
  let paused = false;
  let startPromise = null;
  let loopPromise = null;
  let stopPromise = null;
  let claimed = 0;
  let completed = 0;
  let failed = 0;

  function freeSlot() {
    return slots.find((slot) => !slot.busy) ?? null;
  }

  function workerLostError(resumable) {
    return {
      reason: 'worker-lost',
      message: 'Worker process was lost',
      exitCode: null,
      details: { resumable },
    };
  }

  // A running record's workdir is the PDF stem under its output root; a
  // readable state.yaml means the pipeline can resume via --resume.
  async function isResumable(record) {
    try {
      const paths = await store.jobPaths(record);
      return await pathExists(path.join(paths.outputRoot, pdfStem(record.input.filename), 'state.yaml'));
    } catch {
      return false;
    }
  }

  async function recover() {
    let cursor = null;
    let recovered = 0;
    do {
      const page = await store.list({ status: 'running', limit: 100, cursor });
      for (const record of page.items) {
        const resumable = await isResumable(record);
        try {
          // Recovery fails the record instead of requeueing it: the retry
          // route is the explicit resume path. A cancelRequested record keeps
          // its flag; the reason stays worker-lost and the intent stays visible.
          await store.finish(record.id, {
            status: 'failed',
            at: clock(),
            error: workerLostError(resumable),
          });
          recovered += 1;
        } catch (error) {
          log.error({ event: 'runner.recovery-failed', id: record.id, message: error.message });
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    if (recovered > 0) log.event?.('runner.recovered', { count: recovered });
    return recovered;
  }

  function settle(jobId, slot, outcome, result) {
    active.delete(jobId);
    slot.busy = false;
    slot.jobId = null;
    if (outcome === 'succeeded') completed += 1;
    else failed += 1;
    recordPipelineOutcome(result);
    // The settle hook is a notification, never a control path: a throwing or
    // rejecting hook cannot break the loop or change the settled record.
    try {
      const hooked = onSettled?.({ id: jobId, result });
      if (hooked && typeof hooked.catch === 'function') {
        hooked.catch((error) => {
          log.error({ event: 'runner.on-settled-failed', id: jobId, message: error?.message ?? String(error) });
        });
      }
    } catch (error) {
      log.error({ event: 'runner.on-settled-failed', id: jobId, message: error?.message ?? String(error) });
    }
    // Wake the loop so a freed slot is refilled immediately.
    wake();
  }

  // One settled run, one exclusive bucket. `result` is the worker's summary of
  // the terminal record; a run with no record (a rejected worker.run) and
  // startup recovery are deliberately not pipeline events.
  function recordPipelineOutcome(result) {
    if (!metrics || !result) return;
    const bucket = pipelineOutcomeBucket(result);
    if (bucket === null) return;
    metrics.inc('pipeline.runs');
    metrics.inc(`pipeline.${bucket}`);
  }

  function launch(job) {
    const slot = freeSlot();
    if (!slot) throw new Error(`runner has no free slot for ${job.id}`);
    const controller = new AbortController();
    slot.busy = true;
    slot.jobId = job.id;

    const run = (async () => {
      let outcome = 'failed';
      let result = null;
      try {
        result = await worker.run(job, { signal: controller.signal });
        if (result?.status === 'succeeded') outcome = 'succeeded';
      } catch (error) {
        // The record may stay `running` until the next start's recovery; the
        // slot is released and the loop continues either way.
        log.error({ event: 'runner.job-error', id: job.id, message: error?.message ?? String(error) });
      } finally {
        settle(job.id, slot, outcome, result);
      }
    })();

    active.set(job.id, { controller, promise: run, slot });
    return run;
  }

  async function loop() {
    while (!stopping) {
      if (paused || active.size >= concurrency) {
        await wake.wait(idlePollMs);
        continue;
      }
      let job = null;
      try {
        job = await store.claimNext({ at: clock(), totalStages });
      } catch (error) {
        log.error({ event: 'runner.claim-error', message: error?.message ?? String(error) });
        await wake.wait(idlePollMs);
        continue;
      }
      if (!job) {
        await wake.wait(idlePollMs);
        continue;
      }
      claimed += 1;
      if (stopping) {
        // A claim that resolves after stop must not start a child.
        const resumable = await isResumable(job);
        try {
          await store.finish(job.id, {
            status: 'failed',
            at: clock(),
            error: workerLostError(resumable),
          });
        } catch (error) {
          log.error({ event: 'runner.recovery-failed', id: job.id, message: error.message });
        }
        break;
      }
      launch(job);
    }
  }

  function start() {
    if (started) return Promise.reject(new Error('runner already started'));
    started = true;
    startPromise = (async () => {
      await recover();
      loopPromise = loop();
      loopPromise.catch((error) => {
        log.error({ event: 'runner.loop-error', message: error?.message ?? String(error) });
      });
      return status();
    })();
    return startPromise;
  }

  function pause() {
    paused = true;
    return paused;
  }

  function resume() {
    paused = false;
    wake();
    return paused;
  }

  function stop() {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      stopping = true;
      wake();
      for (const { controller } of active.values()) controller.abort();
      // A stop during recovery still owns the start: wait for it so the loop
      // is created (and exits immediately) before we call it done.
      if (startPromise) await startPromise.catch(() => {});
      await loopPromise;
      await Promise.allSettled([...active.values()].map((entry) => entry.promise));
      return { stopped: true, active: 0, claimed, completed, failed };
    })();
    return stopPromise;
  }

  function status() {
    return {
      running: started && !stopping,
      paused,
      total: concurrency,
      busy: slots.filter((slot) => slot.busy).length,
      slots: slots.map((slot) => ({ id: slot.id, busy: slot.busy, jobId: slot.jobId })),
      currentJobIds: slots.filter((slot) => slot.busy).map((slot) => slot.jobId),
      claimed,
      completed,
      failed,
    };
  }

  return { start, wake, pause, resume, stop, status };
}
