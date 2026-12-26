// src/jobs.mjs — the job API service over the durable store: option validation,
// bounded intake, idempotent creation, listing, cancellation, retry, queue
// administration and result delivery.
//
// Every `job` value in every response body is toJobResource(record); internal
// fields (contentKey, idempotencyKeyHash, schemaVersion) never leave the store.

import { createHash, randomBytes } from 'node:crypto';
import { lstat, open, readFile, readdir, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  IncompleteBatchError,
  aggregateBatch,
  isBatchTerminal,
  summarizeBatchInputs,
} from './batches.mjs';
import { untilOptions } from './config.mjs';
import { JOB_STATES } from './contract.mjs';
import { HttpError, errorFor } from './errors.mjs';
import {
  SSE_END_FRAME,
  SSE_HEARTBEAT_FRAME,
  SSE_TIMEOUT_FRAME,
  formatNdjson,
  formatSse,
  isTerminalEvent,
  readEvents,
} from './events.mjs';
import {
  InvalidBatchIdError,
  InvalidJobIdError,
  TARGET_RE,
  TERMINAL_STATUSES,
  assertBatchId,
  assertJobId,
  callbackSummary,
  contentKey,
  createJobRecord,
  idempotencyKeyHash,
  isSafeWorkdirSegment,
  newBatchId,
  newJobId,
  normalizeTarget,
} from './job.mjs';
import {
  detectFormat,
  extensionFor,
  formatOfContentType,
  normalizeContentType,
  sourceStem,
} from './formats.mjs';
import { multipartBoundary, parseMultipart } from './multipart.mjs';
import { normalizeManifest } from './packager.mjs';
import { PublicationError } from './publish.mjs';
import {
  CorruptJobRecordError,
  IllegalTransitionError,
  InvalidCursorError,
  JobConflictError,
  JobNotFoundError,
  KeyUsedBySingleJobError,
  QueueFullError,
  RetryExhaustedError,
} from './store.mjs';
import { receiveUpload, sanitizeFilename } from './upload.mjs';
import { listArchiveFiles, writeZip } from './zip.mjs';

const IDEMPOTENCY_KEY_RE = /^[\x20-\x7E]{8,128}$/;
const DEFAULT_PROFILE = 'default';
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_LOG_TAIL = 200;
const MAX_LOG_TAIL = 2000;
const MAX_LOG_READ_BYTES = 256 * 1024;
const MANIFEST_SCHEMA_VERSION = 1;
const BATCH_MANIFEST_SCHEMA_VERSION = 1;
const BATCH_MANIFEST_ARCHIVE_PATH = '_pipeline/batch-manifest.json';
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

// `since` is the one signed query parameter: -1 (the default) includes the
// store's first event (seq 0), so it cannot use the unsigned parser.
const SIGNED_INTEGER_RE = /^-?\d+$/;

function parseSignedInteger(raw, { field, min, max }) {
  if (typeof raw !== 'string' || !SIGNED_INTEGER_RE.test(raw)) {
    throw errorFor('invalid-parameter', `${field} must be an integer in ${min}..${max}`, { field });
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw errorFor('invalid-parameter', `${field} must be an integer in ${min}..${max}`, { field });
  }
  return value;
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
  // Canonical links (map §1): the job resource links point at /r/ operations;
  // binary deliverables ride the /f/ face through the manifest links.
  const links = {
    self: `/r/NopKmsIngestApi__job?jobId=${id}`,
    wait: `/r/NopKmsIngestApi__waitJob?jobId=${id}`,
  };
  if (record.status === 'queued' || record.status === 'running') {
    links.cancel = `/r/NopKmsIngestApi__cancelJob`;
  }
  if (record.status === 'running' || TERMINAL_WITH_LOG.has(record.status)) {
    links.log = `/r/NopKmsIngestApi__jobFiles?jobId=${id}`;
  }
  if (record.status === 'succeeded') {
    links.files = `/r/NopKmsIngestApi__jobFiles?jobId=${id}`;
  }
  if (
    (record.status === 'failed' || record.status === 'cancelled') &&
    record.attempts < record.maxAttempts
  ) {
    links.retry = `/r/NopKmsIngestApi__retryJob`;
  }
  // The format pair is always emitted: an old record reads as the original
  // PDF intake, exactly like a missing batchId reads as null.
  const input = {
    ...structuredClone(record.input),
    format: record.input.format ?? 'pdf',
    detectedBy: record.input.detectedBy ?? 'content-type+extension',
  };
  let result = null;
  if (record.result !== null) {
    result = { ...structuredClone(record.result), converter: record.result.converter ?? null };
    // The publication format is additive: an old record reads as a PDF.
    if (result.published !== null && result.published !== undefined) {
      result.published = { ...result.published, format: result.published.format ?? 'pdf' };
    }
  }
  return {
    id,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    input,
    options: structuredClone(record.options),
    progress: record.progress === null ? null : structuredClone(record.progress),
    attempts: record.attempts,
    maxAttempts: record.maxAttempts,
    exitCode: record.exitCode,
    error: record.error === null ? null : structuredClone(record.error),
    result,
    cancelRequested: record.cancelRequested,
    expiresAt: record.expiresAt,
    // Always emitted: null is the explicit "single job" value, so a client
    // never has to distinguish a missing field from a single upload.
    batchId: record.batchId ?? null,
    batchSize: record.batchSize ?? null,
    // The callback summary is always present (null without a callback); the
    // URL, delivery id, last error and next attempt stay in the store.
    callback: callbackSummary(record.callback),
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
  callbacks = null,
  publisher = null,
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
    if (error instanceof IncompleteBatchError) {
      return errorFor('conflict', error.message, {
        reason: 'incomplete-batch',
        expected: error.details?.expected,
        actual: error.details?.actual,
      });
    }
    if (error instanceof KeyUsedBySingleJobError) {
      return errorFor('conflict', error.message, { ...error.details });
    }
    if (error instanceof InvalidBatchIdError) {
      return errorFor('invalid-parameter', 'Invalid batch id', { field: 'id' });
    }
    if (error instanceof QueueFullError) {
      return errorFor('queue-full', error.message, { ...error.details });
    }
    if (error instanceof PublicationError) {
      if (error.reason === 'not-found') {
        return errorFor('not-found', error.message, { ...error.details });
      }
      return errorFor('conflict', error.message, { ...error.details });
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
      // Additive manifest fields (input.format/detectedBy, converter, assets)
      // read with defaults, so a legacy manifest is served, never rejected.
      return normalizeManifest(validateManifest(JSON.parse(text), record.id));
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

  // Early queue summary: a fast refusal before the body is read. A request
  // with an explicit Idempotency-Key skips it, because the store must decide
  // replay first (a replay is never refused by the cap); a content-only
  // upload cannot be recognized as a replay before its bytes are hashed.
  function assertEarlyQueueCapacity(keyHash) {
    if (keyHash !== null) return;
    const summary = store.summary();
    const active = Number(summary.queued ?? 0) + Number(summary.running ?? 0);
    if (active >= config.limits.maxQueueDepth) {
      throw errorFor('queue-full', 'Queue is full', {
        active,
        maxActive: config.limits.maxQueueDepth,
      });
    }
  }

  function resolveTarget(rawTarget, filename) {
    if (rawTarget === undefined) return normalizeTarget(sourceStem(filename));
    if (TARGET_RE.test(rawTarget)) return rawTarget;
    throw errorFor('invalid-parameter', 'target must be a safe path segment', { field: 'target' });
  }

  // --- callback intake -----------------------------------------------------

  const CALLBACK_URL_MAX_CHARS = 2048;

  function splitHostPort(entry) {
    const text = String(entry).toLowerCase();
    if (text.startsWith('[')) {
      const close = text.indexOf(']');
      if (close < 0) return null;
      const host = text.slice(0, close + 1);
      const rest = text.slice(close + 1);
      if (rest === '') return { host, port: null };
      if (/^:\d{1,5}$/.test(rest)) return { host, port: Number(rest.slice(1)) };
      return null;
    }
    const colon = text.indexOf(':');
    if (colon < 0) return { host: text, port: null };
    const portText = text.slice(colon + 1);
    if (!/^\d{1,5}$/.test(portText)) return null;
    return { host: text.slice(0, colon), port: Number(portText) };
  }

  function callbackUrlHost(url) {
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    const defaultPort = url.protocol === 'https:' ? 443 : 80;
    const port = url.port === '' ? defaultPort : Number(url.port);
    return { host, port, defaultPort };
  }

  // Entry with no port matches the scheme's default port only; entry with a
  // port must match exactly. Trailing dots are normalized away on both sides.
  function callbackHostAllowed(url, allowedHosts) {
    const { host, port, defaultPort } = callbackUrlHost(url);
    for (const entry of allowedHosts) {
      const parsed = splitHostPort(entry);
      if (parsed === null) continue;
      const entryHost = parsed.host.replace(/\.$/, '');
      if (entryHost !== host) continue;
      if (parsed.port === null ? port === defaultPort : parsed.port === port) return true;
    }
    return false;
  }

  function resolveCallbackUrl({ req, params, config }) {
    const raw = firstValue(params?.callbackUrl) ?? headerValue(req, 'x-callback-url');
    if (raw === undefined) return null;
    if (!config.callbacks.enabled) {
      throw errorFor('invalid-parameter', 'Callback URLs are not enabled', { field: 'callbackUrl' });
    }
    const value = String(raw);
    let url = null;
    try {
      url = new URL(value);
    } catch {
      url = null;
    }
    const authority = value.includes('//')
      ? value.slice(value.indexOf('//') + 2).split(/[/?#]/)[0]
      : '';
    const valid =
      url !== null &&
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.username === '' &&
      url.password === '' &&
      url.hostname !== '' &&
      value.length <= CALLBACK_URL_MAX_CHARS &&
      !/[^\x00-\x7F]/.test(authority);
    if (!valid) {
      throw errorFor(
        'invalid-parameter',
        'callbackUrl must be an http(s) URL without userinfo (<= 2048 chars)',
        { field: 'callbackUrl' },
      );
    }
    if (!callbackHostAllowed(url, config.callbacks.allowedHosts)) {
      throw errorFor('invalid-parameter', 'callbackUrl host is not allowed', {
        field: 'callbackUrl',
        allowedHosts: [...config.callbacks.allowedHosts],
      });
    }
    return value;
  }

  // One validated file -> one ordinary job (the unchanged single contract).
  async function createSingleJob({ file, until, priority, profile, keyHash, target, callbackUrl = null }) {
    const key = contentKey({ sha256: file.sha256, until, profile, target });
    const at = clock();
    const outcome = await store.findOrCreate({
      idempotencyKeyHash: keyHash,
      contentKey: key,
      stagedInput: file.path,
      maxActive: config.limits.maxQueueDepth,
      makeRecord: () =>
        createJobRecord({
          id: newJobId(() => at),
          at,
          input: {
            filename: file.filename,
            size: file.size,
            sha256: file.sha256,
            format: file.format,
            detectedBy: file.detectedBy,
          },
          options: { until, profile, target, priority },
          idempotencyKeyHash: keyHash,
          retentionMs: config.limits.retentionMs,
          maxAttempts: config.limits.maxAttempts,
          callbackUrl,
        }),
    });
    if (outcome.replayed) await unlink(file.path).catch(() => {});
    else safeNotify(outcome.record);
    metrics?.inc?.('uploads.accepted');
    metrics?.inc?.('uploads.bytes', file.size);
    return { kind: 'job', job: toJobResource(outcome.record), replayed: outcome.replayed };
  }

  // Several files -> one grouped create: one batch identity, one clock read,
  // shared options, one atomic store call.
  async function createBatchFromFiles({ files, until, priority, profile, keyHash, callbackUrl = null }) {
    const at = clock();
    const batchId = newBatchId(() => at);
    const batchSize = files.length;
    const records = files.map((file) =>
      createJobRecord({
        id: newJobId(() => at),
        at,
        input: {
          filename: file.filename,
          size: file.size,
          sha256: file.sha256,
          format: file.format,
          detectedBy: file.detectedBy,
        },
        options: {
          until,
          profile,
          target: normalizeTarget(sourceStem(file.filename)),
          priority,
        },
        idempotencyKeyHash: keyHash,
        retentionMs: config.limits.retentionMs,
        maxAttempts: config.limits.maxAttempts,
        batchId,
        batchSize,
        callbackUrl,
      }),
    );

    const outcome = await store.createBatch({
      records,
      stagedInputs: files.map((file) => file.path),
      maxActive: config.limits.maxQueueDepth,
      idempotencyKeyHash: keyHash,
    });

    if (outcome.replayed) {
      // The replay path moves nothing, so the caller owns every staged file.
      for (const file of files) await unlink(file.path).catch(() => {});
    } else {
      for (const record of outcome.records) safeNotify(record);
    }
    for (const file of files) metrics?.inc?.('uploads.accepted');
    metrics?.inc?.('uploads.bytes', files.reduce((sum, file) => sum + file.size, 0));

    // One order for the create response, the replay response and the aggregate:
    // (createdAt, id). A replay therefore returns the same jobIds sequence.
    const group = [...outcome.records].sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    return {
      kind: 'batch',
      replayed: outcome.replayed,
      jobs: group.map(toJobResource),
      batch: {
        id: group[0].batchId,
        jobIds: group.map((record) => record.id),
        createdAt: group[0].createdAt,
        batchSize: group[0].batchSize,
      },
    };
  }

  async function createMultipartUpload({ req, params, until, priority, profile, keyHash, callbackUrl, boundary }) {
    const rawTarget = firstValue(params.target);
    const rawFilename = headerValue(req, 'x-filename') ?? firstValue(params.filename);
    assertEarlyQueueCapacity(keyHash);

    const parsed = await parseMultipart(req, {
      boundary,
      tmpDir: store.tmpDir,
      maxFiles: config.limits.maxBatchFiles,
      maxFileBytes: config.limits.maxUploadBytes,
      maxFileBytesByFormat: config.limits.maxUploadBytesByFormat,
      maxTotalBytes: config.limits.maxBatchBytes,
    });
    const staged = parsed.files.map((file) => file.path);
    try {
      if (parsed.files.length === 1) {
        const filename = sanitizeFilename(
          rawFilename ?? parsed.files[0].filename,
          parsed.files[0].format,
        );
        // An explicit X-Filename/filename query is client input, not the part's
        // own identity: a registered extension that disagrees with the part's
        // content type is a refusal, never a record the validator rejects
        // later as a 500.
        const identity = detectFormat({
          filename,
          contentType: parsed.files[0].contentType,
        });
        if (identity.error === 'ambiguous-format') {
          throw errorFor('invalid-format', 'Filename extension disagrees with the part content type', {
            field: 'filename',
            reason: 'ambiguous-format',
            contentTypeFormat: identity.contentTypeFormat,
            filenameFormat: identity.filenameFormat,
          });
        }
        return await createSingleJob({
          file: parsed.files[0],
          until,
          priority,
          profile,
          keyHash,
          target: resolveTarget(rawTarget, filename),
          callbackUrl,
        });
      }
      // A batch is one submission intent: each child derives its own target
      // from its own part filename, so per-request target/filename would be
      // ambiguous.
      if (rawTarget !== undefined) {
        throw errorFor('invalid-parameter', 'target is not allowed for a multi-file batch', {
          field: 'target',
        });
      }
      if (rawFilename !== undefined) {
        throw errorFor('invalid-parameter', 'filename is not allowed for a multi-file batch', {
          field: 'filename',
        });
      }
      return await createBatchFromFiles({ files: parsed.files, until, priority, profile, keyHash, callbackUrl });
    } catch (error) {
      for (const stagedPath of staged) await unlink(stagedPath).catch(() => {});
      throw translate(error);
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

    // Header/query validation is complete before any body byte is read.
    const callbackUrl = resolveCallbackUrl({ req, params, config });

    const mediaType = normalizeContentType(headerValue(req, 'content-type'));
    if (mediaType === 'multipart/form-data') {
      const boundary = multipartBoundary(headerValue(req, 'content-type'));
      return createMultipartUpload({ req, params, until, priority, profile, keyHash, callbackUrl, boundary });
    }

    // The raw Content-Type must be registered; a request with none stays
    // invalid-content-type (receiveUpload raises it). The default filename
    // follows the format so it never contradicts the content type.
    const format = formatOfContentType(mediaType) ?? 'pdf';
    const filename = sanitizeFilename(
      headerValue(req, 'x-filename') ?? firstValue(params.filename) ?? `upload${extensionFor(format)}`,
      format,
    );
    const target = resolveTarget(firstValue(params.target), filename);

    assertEarlyQueueCapacity(keyHash);

    // Cheap header/query validation is complete before any bytes are read.
    const received = await receiveUpload(req, {
      tmpDir: store.tmpDir,
      maxBytes: config.limits.maxUploadBytes,
      maxBytesByFormat: config.limits.maxUploadBytesByFormat,
      rawFilename: filename,
    });

    try {
      return await createSingleJob({
        file: received,
        until,
        priority,
        profile,
        keyHash,
        target,
        callbackUrl,
      });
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

  // Dead-letter view: a projection over terminal failed/cancelled records, no
  // second status store. `retryable` uses the job attempt cap, not the
  // callback delivery cap.
  async function getDeadLetter({ query }) {
    try {
      const rawLimit = firstValue(query?.limit);
      const limit =
        rawLimit === undefined
          ? DEFAULT_LIMIT
          : parseStrictInteger(rawLimit, { field: 'limit', min: 1, max: MAX_LIMIT });
      const page = await store.deadLetterPage({ limit, cursor: firstValue(query?.cursor) });
      return {
        items: page.items.map((record) => ({
          job: toJobResource(record),
          errorReason: record.error?.reason ?? null,
          retryable: record.attempts < record.maxAttempts,
        })),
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

  // -------------------------------------------------------------------------
  // Batch aggregate, wait and grouped result
  // -------------------------------------------------------------------------

  // One build per batch at a time; the entry is removed when the tail settles
  // so the map never grows with finished batches.
  const batchLocks = new Map();
  function withBatchLock(id, fn) {
    const previous = batchLocks.get(id) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.then(
      () => {},
      () => {},
    );
    batchLocks.set(id, tail);
    void tail.finally(() => {
      if (batchLocks.get(id) === tail) batchLocks.delete(id);
    });
    return run;
  }

  async function requireBatch(id) {
    assertBatchId(id);
    const children = await store.batchSummary(id);
    if (children.length === 0) throw errorFor('not-found', `Batch not found: ${id}`, { id });
    return children;
  }

  async function getBatch({ params }) {
    try {
      const children = await requireBatch(params?.id);
      return { batch: aggregateBatch(children) };
    } catch (error) {
      throw translate(error);
    }
  }

  async function waitForBatch({ params, query, sleep = defaultSleep, now = Date.now } = {}) {
    const id = params?.id;
    try {
      assertBatchId(id);
      const rawTimeout = firstValue(query?.timeout);
      const timeout =
        rawTimeout === undefined
          ? DEFAULT_WAIT_TIMEOUT_SEC
          : parseStrictInteger(rawTimeout, {
              field: 'timeout',
              min: 1,
              max: MAX_WAIT_TIMEOUT_SEC,
            });
      let children = await store.batchSummary(id);
      if (children.length === 0) throw errorFor('not-found', `Batch not found: ${id}`, { id });
      // Fail fast on a crash-partial group instead of waiting for a batch that
      // can never be presented as complete.
      aggregateBatch(children);
      const deadline = now() + timeout * 1000;
      while (!isBatchTerminal(children)) {
        const remaining = deadline - now();
        if (remaining <= 0) return { batch: aggregateBatch(children), timedOut: true };
        await sleep(Math.min(WAIT_POLL_MS, remaining));
        children = await store.batchSummary(id);
        if (children.length === 0) throw errorFor('not-found', `Batch not found: ${id}`, { id });
      }
      return { batch: aggregateBatch(children), timedOut: false };
    } catch (error) {
      throw translate(error);
    }
  }

  async function findChildWorkdir(record) {
    const paths = await store.jobPaths(record);
    let entries;
    try {
      entries = await readdir(paths.outputRoot, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    const directories = entries.filter((entry) => entry.isDirectory());
    return directories.length === 1 ? path.join(paths.outputRoot, directories[0].name) : null;
  }

  async function describeWorkdirFiles(workdir) {
    const files = await listArchiveFiles(workdir);
    const described = [];
    for (const file of files) {
      const bytes = await readFile(file.sourcePath);
      described.push({
        path: file.archivePath,
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
    return described;
  }

  // One derived grouped ZIP: per succeeded child a prefixed workdir root plus
  // one batch manifest. A child whose workdir vanished (retention race) is
  // presented as expired with no files instead of failing the whole download.
  async function buildBatchZip({ id, children }) {
    const aggregate = aggregateBatch(children);
    const ordered = [...children].sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    // finishedAt is a finish time, never updatedAt: retention rewrites
    // updatedAt when a child expires, but the expired child's finishedAt keeps
    // the instant its run ended. Every terminal child has a finishedAt.
    const finishedAt = ordered.reduce(
      (max, child) =>
        child.finishedAt !== null && child.finishedAt > max ? child.finishedAt : max,
      ordered[0].finishedAt ?? aggregate.createdAt,
    );
    const zipPath = path.join(store.tmpDir, `batch-${id}-${randomBytes(8).toString('hex')}.zip`);
    const manifestPath = `${zipPath}.manifest.json`;
    const roots = [];
    const inputs = [];
    let ok = false;
    try {
      for (const child of ordered) {
        let status = child.status;
        let files = [];
        if (child.status === 'succeeded') {
          const workdir = await findChildWorkdir(child);
          if (workdir === null) {
            status = 'expired';
          } else {
            files = await describeWorkdirFiles(workdir);
            roots.push({
              prefix: `jobs/${child.options.target}-${child.id.slice(-8)}/`,
              root: workdir,
            });
          }
        }
        inputs.push({
          jobId: child.id,
          target: child.options.target,
          status,
          errorReason: child.error?.reason ?? null,
          files,
        });
      }

      const manifest = {
        schemaVersion: BATCH_MANIFEST_SCHEMA_VERSION,
        batchId: id,
        createdAt: aggregate.createdAt,
        finishedAt,
        inputs,
        totals: summarizeBatchInputs(inputs),
      };
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

      const zip = await writeZip({
        roots,
        outPath: zipPath,
        extraEntries: [
          {
            archivePath: BATCH_MANIFEST_ARCHIVE_PATH,
            sourcePath: manifestPath,
            mtimeMs: Date.parse(aggregate.updatedAt),
          },
        ],
      });
      ok = true;
      return {
        path: zipPath,
        filename: `batch-${id.slice(-8)}.zip`,
        size: zip.bytes,
        sha256: zip.sha256,
        cleanup: async () => {
          await unlink(zipPath).catch(() => {});
        },
      };
    } finally {
      // The manifest is consumed by writeZip; the ZIP is removed by the
      // delivery callback (or here when the build failed).
      await unlink(manifestPath).catch(() => {});
      if (!ok) await unlink(zipPath).catch(() => {});
    }
  }

  async function getBatchResult({ params, req }) {
    const id = params?.id;
    try {
      const children = await requireBatch(id);
      const aggregate = aggregateBatch(children);
      if (!isBatchTerminal(children)) {
        throw errorFor('result-unavailable', 'Batch result is not available', {
          status: aggregate.status,
        });
      }
      const built = await withBatchLock(id, () => buildBatchZip({ id, children }));
      const method = req?.method === 'HEAD' ? 'HEAD' : 'GET';
      if (method === 'GET') {
        metrics?.inc?.('downloads.count');
        metrics?.inc?.('downloads.bytes', built.size);
      }
      return {
        status: 200,
        filePath: built.path,
        contentType: 'application/zip',
        method,
        headers: {
          'Content-Disposition': `attachment; filename="${built.filename}"`,
          'Content-Length': String(built.size),
          'X-Content-Sha256': built.sha256,
        },
        onDone: built.cleanup,
      };
    } catch (error) {
      throw translate(error);
    }
  }

  // Manual publication / handoff repair: the admin route. The state table and
  // the per-job mutex live in the publisher; this method only resolves the job
  // and translates its refusals into the closed HTTP envelope.
  async function publishJob({ params }) {
    try {
      const record = await requireJob(params?.id);
      if (publisher === null) {
        throw errorFor('service-unavailable', 'Publication is not configured', {
          reason: 'publication-unavailable',
        });
      }
      // A manual publish when publication is disabled could only be a silent
      // no-op; refuse it explicitly instead.
      if (config.publish?.enabled !== true) {
        throw errorFor('conflict', 'Publication is disabled', { reason: 'publication-disabled' });
      }
      return toJobResource(await publisher.publish(record, { route: true }));
    } catch (error) {
      throw translate(error);
    }
  }

  async function cancelJob({ params }) {    try {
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
          input: manifest.input,
          converter: manifest.converter,
          assets: manifest.assets,
        },
      };
    } catch (error) {
      throw translate(error);
    }
  }

  // Canonical /f/ face seam: resolve the current deliverable descriptors of one
  // job so the download route can mint/resolve file records. Path-shaped data
  // never leaves this method's callers' hands except to stream bytes.
  const MANIFEST_MIME = Object.freeze({
    '.md': 'text/markdown',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
  });

  function manifestFileMime(p) {
    return MANIFEST_MIME[path.extname(String(p)).toLowerCase()] ?? 'application/octet-stream';
  }

  async function mintDeliverables({ params }) {
    const id = params?.id;
    try {
      assertJobId(id);
      const record = await store.get(id);
      if (!record) throw errorFor('not-found', `Job not found: ${id}`, { id });
      const paths = await store.jobPaths(record);
      const input = {
        kind: 'job-input',
        filePath: paths.inputPath,
        fileName: record.input.filename,
        mimeType: record.input.format === 'pdf' ? 'application/pdf' : 'application/octet-stream',
        sha256: record.input.sha256,
      };
      let result = null;
      let files = [];
      if (record.status === 'succeeded' && record.result !== null) {
        result = {
          kind: 'job-result',
          filePath: paths.resultPath,
          fileName: record.result.zip.filename,
          mimeType: 'application/zip',
          sha256: record.result.zip.sha256,
        };
        const manifest = await loadManifest(record, paths);
        const workdir = path.resolve(paths.outputRoot, record.result.workdir);
        files = manifest.files.map((file) => ({
          path: file.path,
          kind: 'job-file',
          filePath: path.resolve(workdir, file.path),
          fileName: path.basename(file.path),
          mimeType: manifestFileMime(file.path),
          sha256: file.sha256,
        }));
      }
      const log = { kind: 'job-log', filePath: paths.logPath, fileName: `${id}.log`, mimeType: 'text/plain; charset=utf-8' };
      return { jobId: id, input, result, log, files };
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

  // Event trail: a snapshot as NDJSON, or a bounded SSE follow. The store read
  // takes no mutex and nothing is held across sleeps. After the headers are
  // written this handler owns the response: its own errors end the stream and
  // are never re-serialized as a second error response.
  async function getJobEvents({
    req,
    res,
    params,
    query,
    requestId,
    sleep = defaultSleep,
    now = clock,
  } = {}) {
    const id = params?.id;
    try {
      assertJobId(id);
    } catch (error) {
      throw translate(error);
    }
    const rawSince = firstValue(query?.since);
    const since =
      rawSince === undefined
        ? -1
        : parseSignedInteger(rawSince, { field: 'since', min: -1, max: Number.MAX_SAFE_INTEGER });
    const rawFollow = firstValue(query?.follow);
    if (rawFollow !== undefined && rawFollow !== '0' && rawFollow !== '1') {
      throw errorFor('invalid-parameter', 'follow must be 0 or 1', { field: 'follow' });
    }
    const follow = rawFollow === '1';
    const record = await store.get(id);
    if (!record) throw errorFor('not-found', `Job not found: ${id}`, { id });
    const paths = await store.jobPaths(record);
    const isHead = req?.method === 'HEAD';

    if (!follow) {
      const lines = [];
      for await (const event of readEvents(paths.eventPath, { since, final: true, jobId: id, log })) {
        lines.push(formatNdjson(event));
      }
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'x-request-id': requestId,
      });
      res.end(lines.join(''));
      return;
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-request-id': requestId,
    });
    // HEAD is the GET header set only: the follow loop is never entered (the
    // capture response has no stream methods). The captured body is empty, so
    // the HEAD content-length is 0 while the GET is chunked; that asymmetry is
    // accepted and asserted.
    if (isHead) {
      res.end();
      return;
    }
    let aborted = false;
    const onClose = () => {
      aborted = true;
    };
    if (typeof res.on === 'function') res.on('close', onClose);
    const startedAt = now();
    let lastBeat = startedAt;
    let lastSeq = since;
    let terminalSent = false;
    let finished = false;
    try {
      for await (const event of readEvents(paths.eventPath, { since, final: true, jobId: id, log })) {
        lastSeq = Math.max(lastSeq, event.seq);
        if (aborted) return;
        res.write(formatSse(event));
        if (isTerminalEvent(event.type)) terminalSent = true;
      }
      if (aborted) return;
      if (terminalSent || TERMINAL_STATUSES.includes(record.status)) {
        res.write(SSE_END_FRAME);
        res.end();
        return;
      }
      for await (const event of readEvents(paths.eventPath, {
        since: lastSeq,
        final: false,
        jobId: id,
        log,
        pollMs: config.events.followPollMs,
        sleep,
        onPoll: () => {
          if (aborted) return 'end';
          const at = now();
          if (at - startedAt >= config.events.maxFollowMs) {
            res.write(SSE_TIMEOUT_FRAME);
            res.end();
            finished = true;
            return 'end';
          }
          if (at - lastBeat >= config.events.heartbeatMs) {
            res.write(SSE_HEARTBEAT_FRAME);
            lastBeat = at;
          }
          return null;
        },
      })) {
        if (aborted) break;
        res.write(formatSse(event));
        lastSeq = event.seq;
        if (isTerminalEvent(event.type)) {
          terminalSent = true;
          break;
        }
      }
      if (!aborted && !finished) {
        res.write(SSE_END_FRAME);
        res.end();
      }
    } catch (error) {
      log?.error?.({ event: 'jobs.events-stream-failed', id, message: error?.message ?? String(error) });
      try {
        res.end();
      } catch {
        // The response is gone; the stream is over either way.
      }
    } finally {
      if (typeof res.off === 'function') res.off('close', onClose);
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
    return metrics.snapshot({
      store,
      runner,
      config,
      callbacks: typeof callbacks === 'function' ? callbacks() : callbacks,
    });
  }

  return {
    createJob,
    listJobs,
    getDeadLetter,
    getJob,
    waitForJob,
    getBatch,
    waitForBatch,
    getBatchResult,
    publishJob,
    cancelJob,
    retryJob,
    getResult,
    getFiles,
    mintDeliverables,
    getFile,
    getQueue,
    getWorkers,
    getLog,
    getJobEvents,
    pauseQueue,
    resumeQueue,
    runPurge,
    getMetrics,
    toJobResource,
  };
}
