// src/jobs.mjs — the job API service over the durable store: option validation,
// bounded intake, idempotent creation, listing and queued cancellation.
//
// Every `job` value in every response body is toJobResource(record); internal
// fields (contentKey, idempotencyKeyHash, schemaVersion) never leave the store.

import { unlink } from 'node:fs/promises';

import { untilOptions } from './config.mjs';
import { JOB_STATES } from './contract.mjs';
import { HttpError, errorFor } from './errors.mjs';
import {
  InvalidJobIdError,
  TARGET_RE,
  assertJobId,
  contentKey,
  createJobRecord,
  idempotencyKeyHash,
  newJobId,
  normalizeTarget,
} from './job.mjs';
import {
  CorruptJobRecordError,
  IllegalTransitionError,
  InvalidCursorError,
  JobConflictError,
  JobNotFoundError,
} from './store.mjs';
import { receivePdf, sanitizeFilename } from './upload.mjs';

const IDEMPOTENCY_KEY_RE = /^[\x20-\x7E]{8,128}$/;
const DEFAULT_FILENAME = 'upload.pdf';
const DEFAULT_PROFILE = 'default';
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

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

export function toJobResource(record) {
  const links = { self: `/v1/jobs/${record.id}` };
  // Link capabilities are gated by registered routes: WI2 has cancel only, and
  // only a queued job can be cancelled.
  if (record.status === 'queued') links.cancel = `/v1/jobs/${record.id}`;
  return {
    id: record.id,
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

export function createJobsService({ store, config, log, now = Date.now }) {
  const clock = typeof now === 'function' ? now : () => now;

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
    return error;
  }

  async function createJob({ req, url, query, requestId }) {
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
      assertJobId(id);
      const record = await store.get(id);
      if (!record) throw errorFor('not-found', `Job not found: ${id}`, { id });
      return toJobResource(record);
    } catch (error) {
      throw translate(error);
    }
  }

  async function cancelJob({ params, requestId }) {
    try {
      const record = await store.cancel(params?.id, { actor: 'api' });
      return toJobResource(record);
    } catch (error) {
      throw translate(error);
    }
  }

  return { createJob, listJobs, getJob, cancelJob, toJobResource };
}
