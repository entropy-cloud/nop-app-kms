// src/core/legacy-worker.mjs - worker-isolated legacy/ODF parsing with limits.
//
// The JS legacy parsers (officeparser, word-extractor, xlsx, ppt-to-text) are
// synchronous: a pathological document can block or exhaust the whole process.
// This module runs exactly one library parse in a worker thread with a heap
// limit and a timeout, so the parent can terminate it and keep its own state.
//
// Protocol (pinned):
//   workerData = { format, bytes, options: { timeoutMs, maxInputBytes } }
//     `bytes` is the validated input as a Uint8Array, structured-cloned (never
//     transferred, so the parent keeps its copy).
//   one message back: { ok: true, markdown } or { ok: false, code }
//
// The adapters live in legacy-adapters.mjs: this module and legacy-convert.mjs
// never import each other (the parent imports this module, the worker entry
// here imports the adapters).

import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';

import { OFFICE_ENGINE_DEFAULTS } from '../config.mjs';
import { adapterFor } from './legacy-adapters.mjs';

/** V8 heap limits of the parse worker (external Buffers and RSS are not bounded by these). */
export const LEGACY_WORKER_LIMITS = Object.freeze({
  maxOldGenerationSizeMb: 512,
  maxYoungGenerationSizeMb: 64,
});

/** How long the parent waits for the terminated worker's exit event. */
export const WORKER_EXIT_DEADLINE_MS = 5000;

const WORKER_URL = new URL(import.meta.url);
const DEFAULT_TIMEOUT_MS = OFFICE_ENGINE_DEFAULTS['timeout-ms'];
const DEFAULT_MAX_INPUT_BYTES = OFFICE_ENGINE_DEFAULTS['max-input-bytes'];

/** The parent-side failure of one worker parse; `code` is the plan's vocabulary. */
export class LegacyWorkerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LegacyWorkerError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Worker entry
// ---------------------------------------------------------------------------

async function runWorkerEntry() {
  const { format, bytes, options } = workerData ?? {};
  const post = (message) => parentPort.postMessage(message);
  try {
    const adapter = adapterFor(format);
    if (!adapter) {
      post({ ok: false, code: 'unsupported-format' });
      return;
    }
    const maxInputBytes = options?.maxInputBytes;
    if (Number.isInteger(maxInputBytes) && maxInputBytes > 0 && bytes.byteLength > maxInputBytes) {
      post({ ok: false, code: 'input-invalid' });
      return;
    }
    const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const { text } = await adapter.parse({ bytes: view, format });
    post({ ok: true, markdown: typeof text === 'string' ? text : '' });
  } catch {
    // The library's own error never crosses the thread: only the closed code.
    post({ ok: false, code: 'parse-failed' });
  }
}

if (!isMainThread && parentPort) {
  runWorkerEntry();
}

// ---------------------------------------------------------------------------
// Parent side
// ---------------------------------------------------------------------------

/**
 * Run one legacy library parse in a worker thread.
 *
 * Resolves `{ markdown }` or rejects one LegacyWorkerError of `timeout`,
 * `memory-limit`, `input-invalid`, `unsupported-format` or `parse-failed`.
 * On timeout the worker is terminated and the exit is awaited under a second
 * deadline; cleanup of the parent's staging directories stays the caller's
 * `finally` (the worker's own finally is skipped on terminate).
 */
export function parseLegacyInWorker({ format, bytes, options = {} } = {}) {
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_TIMEOUT_MS;
  const maxInputBytes = Number.isInteger(options.maxInputBytes) && options.maxInputBytes > 0
    ? options.maxInputBytes
    : DEFAULT_MAX_INPUT_BYTES;
  // Structured clone copies the bytes: the parent keeps its copy (never transferred).
  const payload = new Uint8Array(bytes);

  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let worker = null;
    let timer = null;
    let onTerminated = null;

    const finish = (fn) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };

    // The timer starts BEFORE the worker exists: startup counts against the budget.
    timer = setTimeout(() => {
      timedOut = true;
      const target = worker;
      const exited = new Promise((resolveExit) => { onTerminated = resolveExit; });
      target?.terminate().catch(() => {});
      const deadline = setTimeout(() => {
        onTerminated?.();
        target?.unref();
      }, WORKER_EXIT_DEADLINE_MS);
      deadline.unref?.();
      exited.then(() => {
        clearTimeout(deadline);
        finish(() => reject(new LegacyWorkerError('timeout', `legacy parse did not finish within ${timeoutMs}ms`)));
      });
    }, timeoutMs);

    try {
      worker = new Worker(WORKER_URL, {
        workerData: { format, bytes: payload, options: { timeoutMs, maxInputBytes } },
        resourceLimits: { ...LEGACY_WORKER_LIMITS },
      });
    } catch {
      finish(() => reject(new LegacyWorkerError('parse-failed', 'legacy worker could not be started')));
      return;
    }

    worker.on('message', (message) => {
      if (timedOut) return;
      if (message?.ok === true) {
        finish(() => resolve({ markdown: message.markdown }));
      } else {
        finish(() => reject(new LegacyWorkerError(message?.code ?? 'parse-failed', `legacy parse failed (${message?.code ?? 'parse-failed'})`)));
      }
    });
    worker.on('error', (error) => {
      if (timedOut) return;
      // Only the resource-limit signal is a memory limit; every other worker
      // error is an ordinary parse failure.
      const code = error?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'memory-limit' : 'parse-failed';
      finish(() => reject(new LegacyWorkerError(code, `legacy worker failed (${code})`)));
    });
    worker.on('exit', (code) => {
      if (onTerminated) {
        onTerminated();
        return;
      }
      if (timedOut) return;
      finish(() => reject(new LegacyWorkerError('parse-failed', `legacy worker exited before a result (exit ${code})`)));
    });
  });
}
