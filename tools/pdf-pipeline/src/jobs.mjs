// src/jobs.mjs — the job API service over the durable store: option validation,
// bounded intake, idempotent creation, listing, cancellation, retry, queue
// administration and result delivery.
//
// Every `job` value in every response body is toJobResource(record); internal
// fields (contentKey, idempotencyKeyHash, schemaVersion) never leave the store.

import { lstat, open, readFile, realpath, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

import { untilOptions } from './config.mjs';
import { JOB_STATES } from './contract.mjs';
import { HttpError, errorFor } from './errors.mjs';
import {
  InvalidJobIdError,
  TARGET_RE,
  TERMINAL_STATUSES,
  assertJobId,
  contentKey,
  createJobRecord,
  idempotencyKeyHash,
  isSafeWorkdirSegment,
  newJobId,
  normalizeTarget,
} from './job.mjs';
import {
  CorruptJobRecordError,
  IllegalTransitionError,
  InvalidCursorError,
  JobConflictError,
  JobNotFoundError,
  QueueFullError,
  RetryExhaustedError,
} from './store.mjs';
import { receivePdf, sanitizeFilename } from './upload.mjs';

const IDEMPOTENCY_KEY_RE = /^[\x20-\x7E]{8,128}$/;
const DEFAULT_FILENAME = 'upload.pdf';
const DEFAULT_PROFILE = 'default';
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_LOG_TAIL = 200;
const MAX_LOG_TAIL = 2000;
const MAX_LOG_READ_BYTES = 256 * 1024;
const MANIFEST_SCHEMA_VERSION = 1;
const SHA256_RE = /^[a-f0-9]{64}$/;
const WAIT_POLL_MS = 200;
const DEFAULT_WAIT_TIMEOUT_SEC = 30;
const MAX_WAIT_TIMEOUT_SEC = 120;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const FILE_CONTENT_TYPES = new Map([
  ['.md', 'text/markdown'],
  ['.json', 'application/json'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
]);

const TERMINAL_WITH_LOG = new Set(['succeeded', 'failed', 'cancelled']);

function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function headerValue(req, name) {
  const raw = req?.headers?.[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

function parseStrictInteger(raw, { field, min, max }) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw errorFor('invalid-parameter', `${field} must be an integer in ${min}..${max}`, { field });
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw errorFor('invalid-parameter', `${field} must be an integer in ${min}..${max}`, { field });
  }
  return value;
}

function pdfStem(filename) {
  return filename.toLowerCase().endsWith('.pdf') ? filename.slice(0, -4) : filename;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// A manifest path is relative, POSIX, normalized and inside the workdir.
function isSafeRelativePath(value) {
  if (typeof value !== 'string' || value === '') return false;
  if (value.startsWith('/') || value.includes('\\')) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function validateManifest(manifest, id) {
  if (!isPlainObject(manifest)) throw new Error('manifest is not an object');
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    throw new Error(`unsupported manifest schemaVersion: ${JSON.stringify(manifest.schemaVersion)}`);
  }
  if (manifest.jobId !== id) throw new Error('manifest jobId does not match the job');
  if (!Array.isArray(manifest.files)) throw new Error('manifest files must be an array');
  const seen = new Set();
  for (const file of manifest.files) {
    if (!isPlainObject(file)) throw new Error('manifest file entry is not an object');
    if (!isSafeRelativePath(file.path)) {
      throw new Error(`unsafe manifest path: ${JSON.stringify(file.path)}`);
    }
    if (seen.has(file.path)) throw new Error(`duplicate manifest path: ${file.path}`);
    seen.add(file.path);
    if (!Number.isInteger(file.size) || file.size < 0) {
      throw new Error(`invalid manifest size for ${file.path}`);
    }
    if (typeof file.sha256 !== 'string' || !SHA256_RE.test(file.sha256)) {
      throw new Error(`invalid manifest sha256 for ${file.path}`);
    }
  }
  return manifest;
}

// Bounded tail: a huge log is read from its last MAX_LOG_READ_BYTES only.
async function readTailLines(filePath, tail) {
  let handle;
  try {
    handle = await open(filePath, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
  try {
    const info = await handle.stat();
    if (info.size === 0) return '';
    const bytes = Math.min(info.size, MAX_LOG_READ_BYTES);
    const buffer = Buffer.alloc(bytes);
    await handle.read(buffer, 0, bytes, info.size - bytes);
    let text = buffer.toString('utf8');
    if (info.size > bytes) {
      const newline = text.indexOf('\n');
      text = newline >= 0 ? text.slice(newline + 1) : '';
    }
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const selected = lines.slice(-tail);
    return selected.length > 0 ? `${selected.join('\n')}\n` : '';
  } finally {
    await handle.close();
  }
}

export function toJobResource(record) {
  const id = record.id;
  const links = { self: `/v1/jobs/${id}`, wait: `/v1/jobs/${id}/wait` };
  // Capability-gated: a link appears only when its route exists and applies to
  // the job's current state.
  if (record.status === 'queued' || record.status === 'running') links.cancel = `/v1/jobs/${id}`;
  if (record.status === 'running' || TERMINAL_WITH_LOG.has(record.status)) links.log = `/v1/jobs/${id}/log`;
  if (record.status === 'succeeded') {
    links.result = `/v1/jobs/${id}/result`;
    links.files = `/v1/jobs/${id}/files`;
  }
  if (
    (record.status === 'failed' || record.status === 'cancelled') &&
    record.attempts < record.maxAttempts
  ) {
    links.retry = `/v1/jobs/${id}/retry`;
  }
  return {
    id,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    input: structuredClone(record.input),
    options: structuredClone(record.options),
    progress: record.progress === null ? null : structuredClone(record.progress),
    attempts: record.attempts,
    maxAttempts: record.maxAttempts,
    exitCode: record.exitCode,
    error: record.error === null ? null : structuredClone(record.error),
    result: record.result === null ? null : structuredClone(record.result),
    cancelRequested: record.cancelRequested,
    expiresAt: record.expiresAt,
    links,
  };
}

export function createJobsService({
  store,
  config,
  log,
  now = Date.now,
  notify = () => {},
  runner = null,
  retention = null,
  metrics = null,
  rateLimiter = null,
  diskGuard = null,
}) {
  const clock = typeof now === 'function' ? now : () => now;

  // Intake wakes execution, but a broken listener never turns a durable create
  // into an error: the record is already committed.
  function safeNotify(record) {
    try {
      const outcome = notify(record);
      if (outcome && typeof outcome.catch === 'function') {
        outcome.catch((error) => {
          log?.warn?.({ event: 'jobs.notify-failed', id: record.id, message: error?.message ?? String(error) });
        });
      }
    } catch (error) {
      log?.warn?.({ event: 'jobs.notify-failed', id: record.id, message: error?.message ?? String(error) });
    }
  }

  function translate(error) {
    if (error instanceof HttpError) return error;
    if (error instanceof InvalidJobIdError) {
      return errorFor('invalid-parameter', 'Invalid job id', { field: 'id' });
    }
    if (error instanceof InvalidCursorError) {
      return errorFor('invalid-parameter', 'Malformed cursor', { field: 'cursor' });
    }
    if (error instanceof CorruptJobRecordError) {
      log?.error?.({ event: 'jobs.record-corrupt', id: error.details?.id ?? null });
      return errorFor('internal-error', 'Internal server error', { id: error.details?.id ?? null });
    }
    if (error instanceof JobConflictError) {
      return errorFor('conflict', error.message, { id: error.details?.id ?? null });
    }
    if (error instanceof JobNotFoundError) {
      return errorFor('not-found', error.message, { id: error.details?.id ?? null });
    }
    if (error instanceof IllegalTransitionError) {
      return errorFor('job-not-active', 'Job is not active in the requested way', {
        ...error.details,
      });
    }
    if (error instanceof QueueFullError) {
      return errorFor('queue-full', error.message, { ...error.details });
    }
    return error;
  }

  function runnerStatus() {
    if (runner) return runner.status();
    return {
      running: false,
      paused: false,
      total: config.workers.concurrency,
      busy: 0,
      slots: [],
      currentJobIds: [],
      claimed: 0,
      completed: 0,
      failed: 0,
    };
  }

  async function requireJob(id) {
    assertJobId(id);
    const record = await store.get(id);
    if (!record) throw errorFor('not-found', `Job not found: ${id}`, { id });
    return record;
  }

  async function requireResult(record) {
    if (record.status !== 'succeeded' || record.result === null) {
      throw errorFor('result-unavailable', 'Result is not available', { status: record.status });
    }
    return store.jobPaths(record);
  }

  async function loadManifest(record, paths) {
    let text;
    try {
      text = await readFile(paths.manifestPath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw errorFor('result-unavailable', 'Result manifest is not available', {
          status: record.status,
        });
      }
      log?.error?.({ event: 'jobs.manifest-read-failed', id: record.id, message: error.message });
      throw errorFor('internal-error', 'Internal server error', { id: record.id });
    }
    try {
      return validateManifest(JSON.parse(text), record.id);
    } catch (error) {
      log?.error?.({ event: 'jobs.manifest-corrupt', id: record.id, message: error.message });
      throw errorFor('internal-error', 'Internal server error', { id: record.id });
    }
  }

  function assertManifestFile(manifest, requested) {
    if (!isSafeRelativePath(requested)) {
      throw errorFor('path-not-allowed', 'Requested path is not allowed', { path: requested });
    }
    const entry = manifest.files.find((file) => file.path === requested);
    if (!entry) throw errorFor('not-found', `File not found: ${requested}`, { path: requested });
    return entry;
  }

  async function createJob(args) {
    try {
      return await createJobInner(args);
    } catch (error) {
      // Every refusal this service produces for POST /v1/jobs is counted here;
      // router-level 401/403 never reach the handler and are auth.rejected.
      metrics?.inc?.('uploads.rejected');
      throw error;
    }
  }

  async function createJobInner({ req, url, query, requestId }) {
    // Admission order: rate limit -> disk guard -> parameter/header validation
    // -> early queue summary -> body upload -> atomic cap in the store. The
    // first failing check wins.
    if (rateLimiter) {
      const key = req?.socket?.remoteAddress ?? 'unknown';
      const decision = rateLimiter.check(key);
      if (!decision.allowed) {
        throw errorFor(
          'rate-limited',
          'Upload rate limit exceeded',
          { limit: config.limits.uploadRatePerMinute, retryAfterSec: decision.retryAfterSec },
          { 'Retry-After': String(decision.retryAfterSec) },
        );
      }
    }

    if (diskGuard) {
      const disk = diskGuard.check();
      if (!disk.ok) {
        throw errorFor('disk-full', 'Insufficient free disk space', {
          freeBytes: disk.freeBytes,
          minFreeBytes: disk.minFreeBytes,
        });
      }
    }

    const params = query ?? {};

    const rawKey = headerValue(req, 'idempotency-key');
    let keyHash = null;
    if (rawKey !== undefined) {
      if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_RE.test(rawKey)) {
        throw errorFor('invalid-parameter', 'Idempotency-Key must be 8-128 printable ASCII characters', {
          field: 'idempotency-key',
        });
      }
      keyHash = idempotencyKeyHash(rawKey);
    }

    const allowedUntil = untilOptions(config);
    const until = firstValue(params.until) ?? config.pipeline.defaultUntil;
    if (!allowedUntil.includes(until)) {
      throw errorFor('invalid-parameter', `until must be one of ${allowedUntil.join(', ')}`, {
        field: 'until',
        allowed: allowedUntil,
      });
    }

    const rawPriority = firstValue(params.priority) ?? headerValue(req, 'x-priority');
    const priority =
      rawPriority === undefined
        ? 0
        : parseStrictInteger(String(rawPriority), { field: 'priority', min: 0, max: 9 });

    const profiles = config.pipeline.profiles ?? {};
    const profile = firstValue(params.profile) ?? DEFAULT_PROFILE;
    if (profile !== DEFAULT_PROFILE && !Object.hasOwn(profiles, profile)) {
      throw errorFor('invalid-parameter', `profile must be default or a configured profile`, {
        field: 'profile',
        allowed: [DEFAULT_PROFILE, ...Object.keys(profiles)],
      });
    }

    const filename = sanitizeFilename(
      headerValue(req, 'x-filename') ?? firstValue(params.filename) ?? DEFAULT_FILENAME,
    );

    const rawTarget = firstValue(params.target);
    let target;
    if (rawTarget === undefined) {
      target = normalizeTarget(pdfStem(filename));
    } else if (TARGET_RE.test(rawTarget)) {
      target = rawTarget;
    } else {
      throw errorFor('invalid-parameter', 'target must be a safe path segment', { field: 'target' });
    }

    // Early queue summary: a fast refusal before the body is read. A request
    // with an explicit Idempotency-Key skips it, because the store must decide
    // replay first (a replay is never refused by the cap); a content-only
    // upload cannot be recognized as a replay before its bytes are hashed.
    if (keyHash === null) {
      const summary = store.summary();
      const active = Number(summary.queued ?? 0) + Number(summary.running ?? 0);
      if (active >= config.limits.maxQueueDepth) {
        throw errorFor('queue-full', 'Queue is full', {
          active,
          maxActive: config.limits.maxQueueDepth,
        });
      }
    }

    // Cheap header/query validation is complete before any bytes are read.
    const received = await receivePdf(req, {
      tmpDir: store.tmpDir,
      maxBytes: config.limits.maxUploadBytes,
      rawFilename: filename,
    });

    try {
      const key = contentKey({
        sha256: received.sha256,
        until,
        profile,
        target,
      });
      const at = clock();
      const outcome = await store.findOrCreate({
        idempotencyKeyHash: keyHash,
        contentKey: key,
        stagedInput: received.path,
        maxActive: config.limits.maxQueueDepth,
        makeRecord: () =>
          createJobRecord({
            id: newJobId(() => at),
            at,
            input: {
              filename: received.filename,
              size: received.size,
              sha256: received.sha256,
            },
            options: { until, profile, target, priority },
            idempotencyKeyHash: keyHash,
            retentionMs: config.limits.retentionMs,
            maxAttempts: config.limits.maxAttempts,
          }),
      });
      if (outcome.replayed) await unlink(received.path).catch(() => {});
      else safeNotify(outcome.record);
      metrics?.inc?.('uploads.accepted');
      metrics?.inc?.('uploads.bytes', received.size);
      return { job: toJobResource(outcome.record), replayed: outcome.replayed };
    } catch (error) {
      await unlink(received.path).catch(() => {});
      throw translate(error);
    }
  }

  async function listJobs({ query }) {
    const params = query ?? {};

    let limit = DEFAULT_LIMIT;
    const rawLimit = firstValue(params.limit);
    if (rawLimit !== undefined) {
      limit = parseStrictInteger(rawLimit, { field: 'limit', min: 1, max: MAX_LIMIT });
    }

    const status = firstValue(params.status);
    if (status !== undefined && !JOB_STATES.includes(status)) {
      throw errorFor('invalid-parameter', 'status must be a known job state', {
        field: 'status',
        allowed: [...JOB_STATES],
      });
    }

    try {
      const page = await store.list({ status, limit, cursor: firstValue(params.cursor) });
      return {
        items: page.items.map(toJobResource),
        nextCursor: page.nextCursor,
        total: page.total,
      };
    } catch (error) {
      throw translate(error);
    }
  }

  async function getJob({ params }) {
    const id = params?.id;
    try {
      const record = await requireJob(id);
      return toJobResource(record);
    } catch (error) {
      throw translate(error);
    }
  }

  // Long-poll by bounded polling: durable across worker restarts, no coupling
  // from the store to the runner. The store read takes no mutex, so nothing is
  // held while sleeping. `sleep`/`now` are injectable for a deterministic clock.
  async function waitForJob({ params, query, sleep = defaultSleep, now = Date.now } = {}) {
    const id = params?.id;
    try {
      assertJobId(id);
      const rawTimeout = firstValue(query?.timeout);
      const timeout =
        rawTimeout === undefined
          ? DEFAULT_WAIT_TIMEOUT_SEC
          : parseStrictInteger(rawTimeout, {
              field: 'timeout',
              min: 1,
              max: MAX_WAIT_TIMEOUT_SEC,
            });
      let record = await store.get(id);
      if (!record) throw errorFor('not-found', `Job not found: ${id}`, { id });
      const deadline = now() + timeout * 1000;
      while (!TERMINAL_STATUSES.includes(record.status)) {
        const remaining = deadline - now();
        if (remaining <= 0) return { job: toJobResource(record), timedOut: true };
        await sleep(Math.min(WAIT_POLL_MS, remaining));
        record = await store.get(id);
        if (!record) throw errorFor('not-found', `Job not found: ${id}`, { id });
      }
      return { job: toJobResource(record), timedOut: false };
    } catch (error) {
      throw translate(error);
    }
  }

  async function cancelJob({ params }) {
    try {
      const record = await store.requestCancel(params?.id, { actor: 'api', at: clock() });
      return toJobResource(record);
    } catch (error) {
      throw translate(error);
    }
  }

  async function retryJob({ params }) {
    const id = params?.id;
    try {
      const at = clock();
      const expiresAt = new Date(at + config.limits.retentionMs).toISOString();
      const record = await store.retry(id, {
        at,
        expiresAt,
        maxActive: config.limits.maxQueueDepth,
      });
      // A retried job is claimable again: wake the loop instead of waiting for
      // the idle poll.
      safeNotify(record);
      return toJobResource(record);
    } catch (error) {
      if (error instanceof RetryExhaustedError || error instanceof IllegalTransitionError) {
        const message =
          error instanceof RetryExhaustedError
            ? `Job has exhausted its attempts (${error.details.attempts}/${error.details.maxAttempts})`
            : `Job is not retryable in status ${error.details?.from ?? 'unknown'}`;
        throw errorFor('job-not-retryable', message, {
          ...(error.details ?? {}),
        });
      }
      throw translate(error);
    }
  }

  // Delivery methods return a descriptor: the pinned signatures carry no
  // response object, so the route performs the actual sendFile.
  async function getResult({ params, req }) {
    try {
      const record = await requireJob(params?.id);
      const paths = await requireResult(record);
      let info;
      try {
        info = await stat(paths.resultPath);
      } catch (error) {
        if (error.code === 'ENOENT') {
          throw errorFor('result-unavailable', 'Result is not available', {
            status: record.status,
          });
        }
        throw error;
      }
      if (info.size !== record.result.zip.size) {
        throw errorFor('result-unavailable', 'Result ZIP does not match the record', {
          reason: 'size-mismatch',
        });
      }
      const method = req?.method === 'HEAD' ? 'HEAD' : 'GET';
      if (method === 'GET') {
        metrics?.inc?.('downloads.count');
        metrics?.inc?.('downloads.bytes', info.size);
      }
      return {
        status: 200,
        filePath: paths.resultPath,
        contentType: 'application/zip',
        method,
        headers: {
          'Content-Disposition': `attachment; filename="${record.result.zip.filename}"`,
          'Content-Length': String(info.size),
          'X-Content-Sha256': record.result.zip.sha256,
        },
      };
    } catch (error) {
      throw translate(error);
    }
  }

  async function getFiles({ params }) {
    try {
      const record = await requireJob(params?.id);
      const paths = await requireResult(record);
      const manifest = await loadManifest(record, paths);
      return {
        jobId: record.id,
        files: manifest.files.map((file) => ({
          path: file.path,
          size: file.size,
          sha256: file.sha256,
        })),
        total: manifest.files.length,
        manifest: {
          createdAt: manifest.createdAt,
          generator: manifest.generator,
          zip: structuredClone(record.result.zip),
        },
      };
    } catch (error) {
      throw translate(error);
    }
  }

  async function getFile({ params, req }) {
    const id = params?.id;
    const requested = params?.path;
    try {
      const record = await requireJob(id);
      const paths = await requireResult(record);
      const manifest = await loadManifest(record, paths);
      const entry = assertManifestFile(manifest, requested);

      if (!isSafeWorkdirSegment(record.result.workdir)) {
        throw errorFor('internal-error', 'Internal server error', { id });
      }
      const workdir = path.resolve(paths.jobDir, 'work', record.result.workdir);
      const joined = path.resolve(workdir, requested);
      if (!joined.startsWith(`${workdir}${path.sep}`)) {
        throw errorFor('path-not-allowed', 'Requested path is not allowed', { path: requested });
      }

      let linkInfo;
      try {
        linkInfo = await lstat(joined);
      } catch (error) {
        if (error.code === 'ENOENT') {
          throw errorFor('not-found', `File not found: ${requested}`, { path: requested });
        }
        throw error;
      }
      if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) {
        throw errorFor('path-not-allowed', 'Requested path is not allowed', { path: requested });
      }

      let realBase;
      let realTarget;
      try {
        realBase = await realpath(workdir);
        realTarget = await realpath(joined);
      } catch (error) {
        if (error.code === 'ENOENT') {
          throw errorFor('not-found', `File not found: ${requested}`, { path: requested });
        }
        throw error;
      }
      if (
        realTarget !== path.resolve(realBase, requested) ||
        !realTarget.startsWith(`${realBase}${path.sep}`)
      ) {
        throw errorFor('path-not-allowed', 'Requested path is not allowed', { path: requested });
      }

      const info = await stat(joined);
      if (info.size !== entry.size) {
        throw errorFor('result-unavailable', 'Result file does not match the manifest', {
          reason: 'size-mismatch',
        });
      }

      const method = req?.method === 'HEAD' ? 'HEAD' : 'GET';
      if (method === 'GET') {
        metrics?.inc?.('downloads.count');
        metrics?.inc?.('downloads.bytes', info.size);
      }
      return {
        status: 200,
        filePath: joined,
        contentType:
          FILE_CONTENT_TYPES.get(path.extname(entry.path).toLowerCase()) ??
          'application/octet-stream',
        method,
        headers: {
          'Content-Length': String(info.size),
          'X-Content-Sha256': entry.sha256,
        },
      };
    } catch (error) {
      throw translate(error);
    }
  }

  function getQueue() {
    const status = runnerStatus();
    return {
      paused: status.paused,
      counts: store.summary(),
      workers: { total: status.total, busy: status.busy },
      oldestQueuedAt: store.oldestQueuedAt(),
      activeJobIds: [...status.currentJobIds],
    };
  }

  function getWorkers() {
    const status = runnerStatus();
    return { total: status.total, busy: status.busy, workers: status.slots.map((slot) => ({ ...slot })) };
  }

  async function getLog({ params, query }) {
    const id = params?.id;
    try {
      assertJobId(id);
      const record = await store.get(id);
      if (!record) throw errorFor('not-found', `Job not found: ${id}`, { id });
      const rawTail = firstValue(query?.tail);
      const tail =
        rawTail === undefined
          ? DEFAULT_LOG_TAIL
          : parseStrictInteger(rawTail, { field: 'tail', min: 1, max: MAX_LOG_TAIL });
      const paths = await store.jobPaths(record);
      return readTailLines(paths.logPath, tail);
    } catch (error) {
      throw translate(error);
    }
  }

  function pauseQueue() {
    return { paused: runner ? runner.pause() : false };
  }

  function resumeQueue() {
    return { paused: runner ? runner.resume() : false };
  }

  async function runPurge() {
    if (!retention) return { purged: [], failed: [] };
    return retention.sweep();
  }

  // The snapshot reads the live store and runner authorities; counters only
  // cover the events those authorities cannot derive.
  function getMetrics() {
    if (!metrics) throw errorFor('internal-error', 'Metrics are not configured');
    return metrics.snapshot({ store, runner, config });
  }

  return {
    createJob,
    listJobs,
    getJob,
    waitForJob,
    cancelJob,
    retryJob,
    getResult,
    getFiles,
    getFile,
    getQueue,
    getWorkers,
    getLog,
    pauseQueue,
    resumeQueue,
    runPurge,
    getMetrics,
    toJobResource,
  };
}
