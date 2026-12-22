// src/job.mjs — the durable job record: identity, content identity, target
// normalization and the per-status schema/transition rules. `job.json` is the
// only status authority; this module is the one place that defines its shape.

import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';

import {
  DETECTED_BY,
  JOB_STATES,
  PUBLISH_ERRORS,
  PUBLISH_INDEX_STATUSES,
  PUBLISH_STATUSES,
} from './contract.mjs';
import { FORMAT_NAMES, contentTypesFor, extensionsFor, isRegisteredFormat } from './formats.mjs';

export const SCHEMA_VERSION = 1;

export const JOB_ID_RE = /^job_\d{14}_[a-f0-9]{8}$/;

export const BATCH_ID_RE = /^bat_\d{14}_[a-f0-9]{8}$/;

export const TARGET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// One delivery identity per terminal sequence: a retry starts a new sequence
// and therefore a new id.
export const DELIVERY_ID_RE = /^dlv_\d{14}_[a-f0-9]{8}$/;

export const CALLBACK_STATUSES = Object.freeze(['pending', 'delivered', 'failed']);

// Fields the dispatcher may never change; the other callback fields are its
// delivery state. `store.update` enforces this list, while the retry
// transition (which mints a new delivery id) goes through withStatus.
export const CALLBACK_IMMUTABLE_FIELDS = Object.freeze(['url', 'deliveryId']);

export const CALLBACK_SECRET_ENV = 'PDF_PIPELINE_CALLBACK_SECRET';

const CALLBACK_URL_MAX_CHARS = 2048;

export const ACTIVE_STATUSES = Object.freeze(['queued', 'running']);

export const TERMINAL_STATUSES = Object.freeze(
  JOB_STATES.filter((status) => !ACTIVE_STATUSES.includes(status)),
);

// Closed set from the owner doc §Job resource.
export const ERROR_REASONS = Object.freeze([
  'pipeline-halt',
  'pipeline-failed',
  'timeout',
  'cancelled',
  'worker-lost',
  'packaging-failed',
  // Reserved: publication failures live in result.published, never here.
  'publish-failed',
  'invalid-input',
]);

const HASH_RE = /^[a-f0-9]{64}$/;

// Exactly the transitions the owner doc state machine allows in the record
// layer. `queued -> expired` and `running -> expired` are deliberately absent:
// a job expires only from a finished state.
const TRANSITIONS = Object.freeze({
  queued: Object.freeze(['running', 'cancelled']),
  running: Object.freeze(['succeeded', 'failed', 'cancelled']),
  succeeded: Object.freeze(['expired']),
  failed: Object.freeze(['queued', 'expired']),
  cancelled: Object.freeze(['queued', 'expired']),
  expired: Object.freeze([]),
});

// Fields a caller may pass to withStatus for a target status. Everything else
// is either auto-set by the transition or cleared by it.
const ALLOWED_FIELDS = Object.freeze({
  queued: Object.freeze(['expiresAt', 'callback']),
  running: Object.freeze(['progress']),
  succeeded: Object.freeze(['exitCode', 'result']),
  failed: Object.freeze(['exitCode', 'error']),
  cancelled: Object.freeze(['error']),
  expired: Object.freeze([]),
});

// Retry starts a fresh attempt of the same accepted job: the previous run's
// outcome fields are cleared, but attempts and identity are kept.
const RETRY_CLEARED_FIELDS = Object.freeze([
  'startedAt',
  'finishedAt',
  'exitCode',
  'error',
  'result',
  'progress',
  'expiredAt',
  'cancelRequested',
]);

export class InvalidJobIdError extends Error {
  constructor(id) {
    super(`Invalid job id: ${JSON.stringify(id)}`);
    this.name = 'InvalidJobIdError';
    this.code = 'invalid-job-id';
    this.id = id;
  }
}

export class IllegalTransitionError extends Error {
  constructor(from, to) {
    super(`Illegal job transition: ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
    this.code = 'illegal-transition';
    this.details = { from, to };
  }
}

export class InvalidJobRecordError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'InvalidJobRecordError';
    this.code = 'invalid-job-record';
    if (details !== undefined) this.details = details;
  }
}

function reject(message, details) {
  throw new InvalidJobRecordError(message, details);
}

export function defaultRandomHex(bytes) {
  return randomBytes(bytes).toString('hex');
}

function utcStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace('T', '').slice(0, 14);
}

// `now` is a clock function here (the store's convention); the record helpers
// below take a numeric `at` instead.
export function newJobId(now = Date.now, randomHex = defaultRandomHex) {
  const clock = typeof now === 'function' ? now : () => now;
  const ms = clock();
  if (!Number.isFinite(ms)) throw new TypeError('newJobId requires a finite timestamp');
  const hex = randomHex(4);
  if (typeof hex !== 'string' || !/^[a-f0-9]{8}$/.test(hex)) {
    throw new TypeError(`randomHex(4) must return 8 lowercase hex characters, got ${JSON.stringify(hex)}`);
  }
  return `job_${utcStamp(ms)}_${hex}`;
}

export function newBatchId(now = Date.now, randomHex = defaultRandomHex) {
  const clock = typeof now === 'function' ? now : () => now;
  const ms = clock();
  if (!Number.isFinite(ms)) throw new TypeError('newBatchId requires a finite timestamp');
  const hex = randomHex(4);
  if (typeof hex !== 'string' || !/^[a-f0-9]{8}$/.test(hex)) {
    throw new TypeError(`randomHex(4) must return 8 lowercase hex characters, got ${JSON.stringify(hex)}`);
  }
  return `bat_${utcStamp(ms)}_${hex}`;
}

export function assertJobId(id) {
  if (typeof id !== 'string' || !JOB_ID_RE.test(id)) throw new InvalidJobIdError(id);
  return id;
}

export function newDeliveryId(now = Date.now, randomHex = defaultRandomHex) {
  const clock = typeof now === 'function' ? now : () => now;
  const ms = clock();
  if (!Number.isFinite(ms)) throw new TypeError('newDeliveryId requires a finite timestamp');
  const hex = randomHex(4);
  if (typeof hex !== 'string' || !/^[a-f0-9]{8}$/.test(hex)) {
    throw new TypeError(`randomHex(4) must return 8 lowercase hex characters, got ${JSON.stringify(hex)}`);
  }
  return `dlv_${utcStamp(ms)}_${hex}`;
}

// http(s), no userinfo, bounded length. Host allow-listing is the route's job
// (it needs the service config); this is the record-level shape check.
export function isValidCallbackUrl(url) {
  if (typeof url !== 'string' || url === '' || url.length > CALLBACK_URL_MAX_CHARS) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  return parsed.hostname !== '';
}

// The intake value: one pending delivery, no attempt yet. `nextAt: null` means
// "due as soon as the dispatcher sees it"; the dispatcher stamps it when it
// selects the delivery.
export function createCallbackState({ url, deliveryId, at }) {
  if (!isValidCallbackUrl(url)) throw new TypeError(`invalid callback url: ${JSON.stringify(url)}`);
  return {
    url,
    status: 'pending',
    attempts: 0,
    nextAt: null,
    lastError: null,
    deliveredAt: null,
    deliveryId: deliveryId ?? newDeliveryId(() => at),
  };
}

// Retry is a new terminal sequence: the URL survives, the delivery identity and
// every attempt field do not.
export function resetCallbackForRetry(callback, { at, deliveryId } = {}) {
  if (callback === null || callback === undefined) return null;
  return {
    url: callback.url,
    status: 'pending',
    attempts: 0,
    nextAt: null,
    lastError: null,
    deliveredAt: null,
    deliveryId: deliveryId ?? newDeliveryId(() => at),
  };
}

// The public projection: status and outcomes, never the URL, delivery id,
// last error or next attempt time.
export function callbackSummary(callback) {
  if (callback === null || callback === undefined) return null;
  return {
    status: callback.status,
    attempts: callback.attempts,
    deliveredAt: callback.deliveredAt,
  };
}

export function callbackEventType(record) {
  if (!record?.callback) return null;
  if (record.status === 'succeeded') return 'job.succeeded';
  if (record.status === 'failed') return 'job.failed';
  if (record.status === 'cancelled') return 'job.cancelled';
  return null;
}

export class InvalidBatchIdError extends Error {
  constructor(id) {
    super(`Invalid batch id: ${JSON.stringify(id)}`);
    this.name = 'InvalidBatchIdError';
    this.code = 'invalid-batch-id';
    this.id = id;
  }
}

export function assertBatchId(id) {
  if (typeof id !== 'string' || !BATCH_ID_RE.test(id)) throw new InvalidBatchIdError(id);
  return id;
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalValue(value[key]);
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value));
}

// Dedupe identity is output identity: priority changes scheduling, not output.
export function contentKey({ sha256, until, profile, target }) {
  return createHash('sha256')
    .update(canonicalJson({ sha256, until, profile, target }))
    .digest('hex');
}

// A client-supplied target is a path segment. Normalize instead of rejecting
// so a PDF named "my report.pdf" or "报告.pdf" still gets a safe default.
export function normalizeTarget(raw) {
  let value = String(raw ?? '').replace(/[^A-Za-z0-9._-]+/g, '-');
  value = value.replace(/^[.-]+/, '').replace(/[.-]+$/, '');
  value = value.slice(0, 64);
  return TARGET_RE.test(value) ? value : 'upload';
}

export function idempotencyKeyHash(key) {
  if (typeof key !== 'string') throw new TypeError('idempotency key must be a string');
  return createHash('sha256').update(key).digest('hex');
}

export function createJobRecord({
  id,
  at,
  input,
  options,
  idempotencyKeyHash: keyHash = null,
  retentionMs,
  maxAttempts,
  batchId = null,
  batchSize = null,
  callbackUrl = null,
  deliveryId = null,
}) {
  assertJobId(id);
  if (!Number.isFinite(at)) throw new TypeError('createJobRecord requires a numeric `at` (milliseconds)');
  if (!Number.isInteger(retentionMs) || retentionMs <= 0) {
    throw new TypeError('createJobRecord requires a positive integer retentionMs');
  }
  const createdAt = new Date(at).toISOString();
  // The format pair is written only when intake supplies it, so a caller that
  // creates the original PDF-shaped record keeps that exact field set; the
  // validator and the resource projection apply the pdf defaults to old ones.
  const format = input.format ?? null;
  const record = {
    schemaVersion: SCHEMA_VERSION,
    id,
    status: 'queued',
    createdAt,
    updatedAt: createdAt,
    startedAt: null,
    finishedAt: null,
    input: {
      filename: input.filename,
      size: input.size,
      sha256: input.sha256,
      contentType:
        input.contentType ?? (format === null ? 'application/pdf' : contentTypesFor(format)?.[0]),
      ...(format === null
        ? {}
        : { format, detectedBy: input.detectedBy ?? 'content-type+extension' }),
    },
    options: {
      until: options.until,
      profile: options.profile,
      target: options.target,
      priority: options.priority,
    },
    progress: null,
    attempts: 0,
    maxAttempts,
    exitCode: null,
    error: null,
    result: null,
    cancelRequested: false,
    expiresAt: new Date(Date.parse(createdAt) + retentionMs).toISOString(),
    expiredAt: null,
    idempotencyKeyHash: keyHash,
    batchId,
    batchSize,
    // Always emitted: null is the explicit "no callback" value, so a client
    // never distinguishes a missing field from an old record.
    callback:
      callbackUrl === null
        ? null
        : createCallbackState({ url: callbackUrl, deliveryId, at }),
    contentKey: contentKey({
      sha256: input.sha256,
      until: options.until,
      profile: options.profile,
      target: options.target,
    }),
  };
  validateJobRecord(record);
  return record;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isIsoTimestamp(value) {
  if (typeof value !== 'string') return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

function isHash(value) {
  return typeof value === 'string' && HASH_RE.test(value);
}

function check(condition, message, details) {
  if (!condition) reject(message, details);
}

function validateErrorObject(error) {
  check(isPlainObject(error), 'error must be an object');
  check(ERROR_REASONS.includes(error.reason), `error.reason must be one of ${ERROR_REASONS.join(', ')}`);
  check(typeof error.message === 'string', 'error.message must be a string');
  check(error.exitCode === null || Number.isInteger(error.exitCode), 'error.exitCode must be null or an integer');
  check(error.details === undefined || isPlainObject(error.details), 'error.details must be an object when present');
}

// A workdir is the sanitized PDF stem: one path segment that may contain
// spaces and Unicode. It is never a path, so separators and control characters
// are refused and the byte length is bounded.
export function isSafeWorkdirSegment(value) {
  return (
    typeof value === 'string' &&
    value !== '' &&
    path.basename(value) === value &&
    !path.isAbsolute(value) &&
    value !== '.' &&
    value !== '..' &&
    !/[/\\\u0000-\u001f\u007f]/.test(value) &&
    Buffer.byteLength(value, 'utf8') <= 255
  );
}

// The ZIP filename is served in Content-Disposition, so it is a confined
// basename with no header-splitting characters.
function isSafeZipFilename(value) {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value.endsWith('.zip') &&
    path.basename(value) === value &&
    !/[/\\\u0000-\u001f\u007f"]/.test(value) &&
    Buffer.byteLength(value, 'utf8') <= 255
  );
}

// `result.published` is a path-free summary of the KMS handoff: the corpus
// target, the copy outcome, and the bounded index outcome. Both error fields
// draw from the closed vocabulary; details live only in the log.
function validatePublished(published) {
  check(PUBLISH_STATUSES.includes(published.status), `published.status must be one of ${PUBLISH_STATUSES.join(', ')}`);
  check(TARGET_RE.test(published.target), 'published.target must match the safe target pattern');
  // Additive field: an old record without it reads as the original PDF intake.
  const publishedFormat = published.format ?? 'pdf';
  check(
    isRegisteredFormat(publishedFormat),
    `published.format must be one of ${FORMAT_NAMES.join(', ')}`,
  );
  check(isIsoTimestamp(published.at), 'published.at must be an ISO-8601 UTC timestamp with milliseconds');
  check(
    published.error === null || PUBLISH_ERRORS.includes(published.error),
    `published.error must be null or one of ${PUBLISH_ERRORS.join(', ')}`,
  );
  check(
    (published.status === 'succeeded') === (published.error === null),
    'published.error must be set exactly when the publication failed',
  );

  check(isPlainObject(published.index), 'published.index must be an object');
  const index = published.index;
  check(PUBLISH_INDEX_STATUSES.includes(index.status), `published.index.status must be one of ${PUBLISH_INDEX_STATUSES.join(', ')}`);
  check(index.exitCode === null || Number.isInteger(index.exitCode), 'published.index.exitCode must be null or an integer');
  check(
    Number.isInteger(index.durationMs) && index.durationMs >= 0,
    'published.index.durationMs must be a non-negative integer',
  );
  check(
    index.error === null || PUBLISH_ERRORS.includes(index.error),
    `published.index.error must be null or one of ${PUBLISH_ERRORS.join(', ')}`,
  );
  if (index.status === 'succeeded') {
    check(index.exitCode === 0 && index.error === null, 'succeeded index: exitCode 0 and no error');
  }
  if (index.status === 'failed') {
    check(index.error !== null, 'failed index: error must be set');
  }
  if (index.status === 'skipped') {
    check(index.exitCode === null && index.error === null, 'skipped index: no exit code and no error');
  }
}

function validateResult(result) {
  check(isPlainObject(result), 'result must be an object');
  check(isSafeWorkdirSegment(result.workdir), 'result.workdir must be one safe path segment');
  check(isPlainObject(result.zip), 'result.zip must be an object');
  check(Number.isInteger(result.zip.size) && result.zip.size >= 0, 'result.zip.size must be a non-negative integer');
  check(isHash(result.zip.sha256), 'result.zip.sha256 must be 64 lowercase hex characters');
  check(isSafeZipFilename(result.zip.filename), 'result.zip.filename must be a safe .zip basename');
  check(isPlainObject(result.files), 'result.files must be an object');
  check(Number.isInteger(result.files.count) && result.files.count >= 0, 'result.files.count must be a non-negative integer');
  check(Number.isInteger(result.files.bytes) && result.files.bytes >= 0, 'result.files.bytes must be a non-negative integer');
  check(result.published === null || isPlainObject(result.published), 'result.published must be null or an object');
  if (result.published !== null) validatePublished(result.published);
  const converter = result.converter ?? null;
  check(converter === null || isConverterProvenance(converter), 'result.converter must be null or {engine, version}');
}

// Path-free converter identity read from conversion/meta.yaml. The reader
// already rejects malformed values; the record layer re-checks the shape.
export function isConverterProvenance(value) {
  return (
    isPlainObject(value) &&
    typeof value.engine === 'string' &&
    value.engine !== '' &&
    !/[/\\]/.test(value.engine) &&
    typeof value.version === 'string' &&
    value.version !== '' &&
    !/[/\\]/.test(value.version)
  );
}

// The progress record is the worker's stage pointer. `stageIndex` is 1-based
// over the configured stage list (S0 is index 1), so the initial "nothing ran
// yet" value is the only legal state with a null stage.
export function validateProgress(progress) {
  check(isPlainObject(progress), 'progress must be an object');
  check(
    progress.stage === null || (typeof progress.stage === 'string' && progress.stage !== ''),
    'progress.stage must be null or a non-empty string',
  );
  check(Number.isInteger(progress.stageIndex) && progress.stageIndex >= 0, 'progress.stageIndex must be a non-negative integer');
  check(Number.isInteger(progress.totalStages) && progress.totalStages >= 1, 'progress.totalStages must be a positive integer');
  check(progress.stageIndex <= progress.totalStages, 'progress.stageIndex must not exceed totalStages');
  check(
    (progress.stage === null) === (progress.stageIndex === 0),
    'progress.stage must be null exactly when stageIndex is 0',
  );
  check(isIsoTimestamp(progress.updatedAt), 'progress.updatedAt must be an ISO-8601 UTC timestamp with milliseconds');
  return progress;
}

export function validateJobRecord(record) {
  check(isPlainObject(record), 'job record must be an object');
  check(record.schemaVersion === SCHEMA_VERSION, `unsupported schemaVersion: ${JSON.stringify(record.schemaVersion)}`);

  assertJobId(record.id);
  check(JOB_STATES.includes(record.status), `unknown job status: ${JSON.stringify(record.status)}`);

  check(isIsoTimestamp(record.createdAt), 'createdAt must be an ISO-8601 UTC timestamp with milliseconds');
  check(isIsoTimestamp(record.updatedAt), 'updatedAt must be an ISO-8601 UTC timestamp with milliseconds');
  check(record.startedAt === null || isIsoTimestamp(record.startedAt), 'startedAt must be null or an ISO timestamp');
  check(record.finishedAt === null || isIsoTimestamp(record.finishedAt), 'finishedAt must be null or an ISO timestamp');
  check(record.expiresAt !== null && isIsoTimestamp(record.expiresAt), 'expiresAt must be an ISO timestamp');
  check(record.expiredAt === null || isIsoTimestamp(record.expiredAt), 'expiredAt must be null or an ISO timestamp');

  check(isPlainObject(record.input), 'input must be an object');
  check(
    typeof record.input.filename === 'string' && record.input.filename !== '',
    'input.filename must be a non-empty string',
  );
  check(!/[/\\]/.test(record.input.filename), 'input.filename must be a separator-free basename');
  check(!/[\u0000-\u001f\u007f]/.test(record.input.filename), 'input.filename must not contain control characters');
  check(
    Buffer.byteLength(record.input.filename, 'utf8') <= 184,
    'input.filename must be at most 184 UTF-8 bytes',
  );
  check(Number.isInteger(record.input.size) && record.input.size >= 1, 'input.size must be a positive integer');
  check(isHash(record.input.sha256), 'input.sha256 must be 64 lowercase hex characters');
  // Format fields are optional on old records: an absent pair reads as the
  // original PDF intake (no schemaVersion bump).
  const inputFormat = record.input.format ?? 'pdf';
  check(
    isRegisteredFormat(inputFormat),
    `input.format must be one of ${FORMAT_NAMES.join(', ')}`,
  );
  const inputDetectedBy = record.input.detectedBy ?? 'content-type+extension';
  check(
    DETECTED_BY.includes(inputDetectedBy),
    `input.detectedBy must be one of ${DETECTED_BY.join(', ')}`,
  );
  check(
    extensionsFor(inputFormat).some((extension) =>
      record.input.filename.toLowerCase().endsWith(`.${extension}`),
    ),
    `input.filename must end in a ${inputFormat} extension`,
  );
  check(
    contentTypesFor(inputFormat).includes(record.input.contentType),
    `input.contentType must be one of ${contentTypesFor(inputFormat).join(', ')}`,
  );

  check(isPlainObject(record.options), 'options must be an object');
  check(typeof record.options.until === 'string' && record.options.until !== '', 'options.until must be a non-empty string');
  check(typeof record.options.profile === 'string' && record.options.profile !== '', 'options.profile must be a non-empty string');
  check(TARGET_RE.test(record.options.target), 'options.target must match the safe target pattern');
  check(
    Number.isInteger(record.options.priority) && record.options.priority >= 0 && record.options.priority <= 9,
    'options.priority must be an integer in 0..9',
  );

  check(record.progress === null || isPlainObject(record.progress), 'progress must be null or an object');
  if (record.progress !== null) validateProgress(record.progress);
  check(Number.isInteger(record.attempts) && record.attempts >= 0, 'attempts must be a non-negative integer');
  check(Number.isInteger(record.maxAttempts) && record.maxAttempts >= 1, 'maxAttempts must be a positive integer');
  check(record.exitCode === null || Number.isInteger(record.exitCode), 'exitCode must be null or an integer');
  check(record.error === null || isPlainObject(record.error), 'error must be null or an object');
  check(record.result === null || isPlainObject(record.result), 'result must be null or an object');
  check(typeof record.cancelRequested === 'boolean', 'cancelRequested must be a boolean');
  check(record.idempotencyKeyHash === null || isHash(record.idempotencyKeyHash), 'idempotencyKeyHash must be null or 64 lowercase hex characters');
  check(isHash(record.contentKey), 'contentKey must be 64 lowercase hex characters');

  // Batch identity is one optional pair. A record written before the field
  // existed reads as null (no schemaVersion bump, no old record is corrupt).
  const batchId = record.batchId ?? null;
  const batchSize = record.batchSize ?? null;
  check(batchId === null || (typeof batchId === 'string' && BATCH_ID_RE.test(batchId)), 'batchId must be null or a batch id');
  check(batchSize === null || (Number.isInteger(batchSize) && batchSize >= 2), 'batchSize must be null or an integer >= 2');
  check((batchId === null) === (batchSize === null), 'batchId and batchSize must be set together');

  // Callback state is one optional field. A record written before it existed
  // reads as null (no schemaVersion bump, no old record is corrupt).
  const callback = record.callback ?? null;
  check(callback === null || isPlainObject(callback), 'callback must be null or an object');
  if (callback !== null) {
    check(isValidCallbackUrl(callback.url), 'callback.url must be an http(s) URL without userinfo (<= 2048 chars)');
    check(CALLBACK_STATUSES.includes(callback.status), `callback.status must be one of ${CALLBACK_STATUSES.join(', ')}`);
    check(Number.isInteger(callback.attempts) && callback.attempts >= 0, 'callback.attempts must be a non-negative integer');
    check(callback.nextAt === null || isIsoTimestamp(callback.nextAt), 'callback.nextAt must be null or an ISO timestamp');
    check(callback.lastError === null || typeof callback.lastError === 'string', 'callback.lastError must be null or a string');
    check(callback.deliveredAt === null || isIsoTimestamp(callback.deliveredAt), 'callback.deliveredAt must be null or an ISO timestamp');
    check(
      typeof callback.deliveryId === 'string' && DELIVERY_ID_RE.test(callback.deliveryId),
      'callback.deliveryId must match dlv_<14-digit UTC>_<8 lowercase hex>',
    );
    if (callback.status === 'delivered') {
      check(callback.deliveredAt !== null, 'delivered callback: deliveredAt must be set');
      check(callback.nextAt === null, 'delivered callback: nextAt must be null');
    }
    if (callback.status === 'failed') {
      check(callback.nextAt === null, 'failed callback: nextAt must be null');
    }
    if (callback.status === 'pending') {
      check(callback.deliveredAt === null, 'pending callback: deliveredAt must be null');
    }
  }

  switch (record.status) {
    case 'queued':
      check(record.startedAt === null, 'queued: startedAt must be null');
      check(record.finishedAt === null, 'queued: finishedAt must be null');
      check(record.exitCode === null, 'queued: exitCode must be null');
      check(record.error === null, 'queued: error must be null');
      check(record.result === null, 'queued: result must be null');
      check(record.expiredAt === null, 'queued: expiredAt must be null');
      break;
    case 'running':
      check(record.startedAt !== null, 'running: startedAt must be set');
      check(record.attempts >= 1, 'running: attempts must be at least 1');
      check(record.finishedAt === null, 'running: finishedAt must be null');
      check(record.exitCode === null, 'running: exitCode must be null');
      check(record.error === null, 'running: error must be null');
      check(record.result === null, 'running: result must be null');
      check(record.expiredAt === null, 'running: expiredAt must be null');
      break;
    case 'succeeded':
      check(record.startedAt !== null, 'succeeded: startedAt must be set');
      check(record.finishedAt !== null, 'succeeded: finishedAt must be set');
      check(record.attempts >= 1, 'succeeded: attempts must be at least 1');
      check(Number.isInteger(record.exitCode), 'succeeded: exitCode must be an integer');
      check(record.error === null, 'succeeded: error must be null');
      check(record.expiredAt === null, 'succeeded: expiredAt must be null');
      validateResult(record.result);
      break;
    case 'failed':
      check(record.finishedAt !== null, 'failed: finishedAt must be set');
      check(record.result === null, 'failed: result must be null');
      check(record.expiredAt === null, 'failed: expiredAt must be null');
      validateErrorObject(record.error);
      break;
    case 'cancelled':
      check(record.finishedAt !== null, 'cancelled: finishedAt must be set');
      check(record.result === null, 'cancelled: result must be null');
      check(record.expiredAt === null, 'cancelled: expiredAt must be null');
      validateErrorObject(record.error);
      check(record.error.reason === 'cancelled', 'cancelled: error.reason must be cancelled');
      check(record.error.exitCode === null, 'cancelled: error.exitCode must be null');
      check(
        isPlainObject(record.error.details) && typeof record.error.details.actor === 'string',
        'cancelled: error.details.actor must be a string',
      );
      break;
    case 'expired':
      check(record.finishedAt !== null, 'expired: finishedAt must be set');
      check(record.expiredAt !== null, 'expired: expiredAt must be set');
      // Tombstone exception: a purged record may keep or drop its old outcome.
      break;
    default:
      break;
  }
  return record;
}

// Returns a NEW validated record. `at` is a number (milliseconds).
export function withStatus(record, status, fields = {}, { at } = {}) {
  validateJobRecord(record);
  if (!Number.isFinite(at)) throw new TypeError('withStatus requires a numeric `at` (milliseconds)');
  const allowed = TRANSITIONS[record.status];
  if (!allowed || !allowed.includes(status)) throw new IllegalTransitionError(record.status, status);

  const allowedFields = ALLOWED_FIELDS[status] ?? [];
  for (const key of Object.keys(fields)) {
    if (!allowedFields.includes(key)) {
      throw new TypeError(`withStatus(${record.status} -> ${status}) does not accept field ${JSON.stringify(key)}`);
    }
  }

  const stamp = new Date(at).toISOString();
  const next = structuredClone(record);
  next.status = status;
  next.updatedAt = stamp;

  if (status === 'running') {
    next.startedAt = stamp;
    next.attempts = record.attempts + 1;
  } else if (status === 'queued') {
    for (const key of RETRY_CLEARED_FIELDS) {
      next[key] = key === 'cancelRequested' ? false : null;
    }
  } else if (status === 'expired') {
    next.expiredAt = stamp;
  } else {
    next.finishedAt = stamp;
  }

  for (const [key, value] of Object.entries(fields)) next[key] = value;

  validateJobRecord(next);
  return next;
}
