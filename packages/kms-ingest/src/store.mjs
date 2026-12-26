// src/store.mjs — the durable, single-writer job store.
//
// Layout under one data root:
//   server.lock                  one writer per data root
//   tmp/                         staged uploads
//   jobs/<jobId>/job.json        the only status authority (atomic write)
//   jobs/<jobId>/input/<file>    the validated upload
//   jobs/<jobId>/events.jsonl    best-effort append-only evidence
//
// One in-process mutex serializes mutations; the process lock is the only
// cross-process guard (single writer by process lock, not per-record locking).

import { randomBytes } from 'node:crypto';
import { appendFile, copyFile, mkdir, open, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { JOB_STATES } from './contract.mjs';
import { resolveRepoPath } from './config.mjs';
import { IncompleteBatchError } from './batches.mjs';
import {
  ACTIVE_STATUSES,
  BATCH_ID_RE,
  CALLBACK_IMMUTABLE_FIELDS,
  JOB_ID_RE,
  TERMINAL_STATUSES,
  assertJobId,
  IllegalTransitionError,
  InvalidJobIdError,
  newDeliveryId,
  resetCallbackForRetry,
  validateJobRecord,
  validateProgress,
  withStatus,
} from './job.mjs';
import { DataRootLockedError, acquireDataRootLock, releaseDataRootLock } from './lock.mjs';
import { VERSION } from './version.mjs';

export { DataRootLockedError } from './lock.mjs';
export { IllegalTransitionError, InvalidJobIdError } from './job.mjs';

export class JobConflictError extends Error {
  constructor(id) {
    super(`Job already exists: ${id}`);
    this.name = 'JobConflictError';
    this.code = 'job-conflict';
    this.details = { id };
  }
}

export class JobNotFoundError extends Error {
  constructor(id) {
    super(`Job not found: ${id}`);
    this.name = 'JobNotFoundError';
    this.code = 'job-not-found';
    this.details = { id };
  }
}

export class CorruptJobRecordError extends Error {
  constructor(id) {
    super(`Job record is corrupt: ${id}`);
    this.name = 'CorruptJobRecordError';
    this.code = 'corrupt-job-record';
    this.details = { id };
  }
}

export class InvalidCursorError extends Error {
  constructor() {
    super('Malformed cursor');
    this.name = 'InvalidCursorError';
    this.code = 'invalid-cursor';
    this.details = { field: 'cursor' };
  }
}

export class RetryExhaustedError extends Error {
  constructor(id, attempts, maxAttempts) {
    super(`Job ${id} has exhausted its attempts (${attempts}/${maxAttempts})`);
    this.name = 'RetryExhaustedError';
    this.code = 'retry-exhausted';
    this.details = { id, attempts, maxAttempts };
  }
}

// The queue-depth cap is an admission decision, never a record state: the
// mutex has already counted `queued + running` when this is thrown.
export class QueueFullError extends Error {
  constructor(active, maxActive) {
    super(`Queue is full (${active}/${maxActive} active jobs)`);
    this.name = 'QueueFullError';
    this.code = 'queue-full';
    this.details = { active, maxActive };
  }
}

// A batch intent may not reuse an Idempotency-Key that already belongs to a
// single job: the two intents have different response shapes.
export class KeyUsedBySingleJobError extends Error {
  constructor(id) {
    super(`Idempotency-Key already belongs to single job ${id}`);
    this.name = 'KeyUsedBySingleJobError';
    this.code = 'key-used-by-single-job';
    this.details = { id, reason: 'key-used-by-single-job' };
  }
}

const noopLogger = Object.freeze({
  debug() {},
  info() {},
  warn() {},
  error() {},
  event() {},
});

const IMMUTABLE_FIELDS = Object.freeze([
  'id',
  'schemaVersion',
  'createdAt',
  'contentKey',
  'input',
  'options',
  'expiresAt',
  'idempotencyKeyHash',
  'batchId',
  'batchSize',
]);

const clone = (value) => structuredClone(value);

const sortByCreatedAtId = (a, b) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function encodeCursor(record) {
  return Buffer.from(`${record.createdAt}|${record.id}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || cursor === '') throw new InvalidCursorError();
  let text;
  try {
    text = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    throw new InvalidCursorError();
  }
  // Reject non-canonical encodings: Buffer.from is lenient about bad base64.
  if (Buffer.from(text, 'utf8').toString('base64url') !== cursor) throw new InvalidCursorError();
  const separator = text.indexOf('|');
  if (separator < 0) throw new InvalidCursorError();
  const createdAt = text.slice(0, separator);
  const id = text.slice(separator + 1);
  const ms = Date.parse(createdAt);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== createdAt) throw new InvalidCursorError();
  if (!JOB_ID_RE.test(id)) throw new InvalidCursorError();
  return { createdAt, id };
}

async function fsyncDir(dir) {
  let handle;
  try {
    handle = await open(dir, 'r');
    await handle.sync();
  } catch {
    // Directory fsync is not supported everywhere (notably not on macOS APFS).
    // The record rename is still atomic; only crash durability is weaker.
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function writeRecordAtomic(jobDir, record) {
  const finalPath = path.join(jobDir, 'job.json');
  const tmpPath = path.join(jobDir, `job.json.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  const text = `${JSON.stringify(record, null, 2)}\n`;
  let handle;
  try {
    handle = await open(tmpPath, 'wx');
    await handle.writeFile(text);
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(tmpPath, finalPath);
  } catch (err) {
    await handle?.close().catch(() => {});
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
  await fsyncDir(jobDir);
}

async function moveStagedInput(stagedInput, destination) {
  try {
    await rename(stagedInput, destination);
    return;
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
  }
  await copyFile(stagedInput, destination);
  const handle = await open(destination, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  await unlink(stagedInput);
}

async function appendEventBestEffort({ jobDir, jobId, type, data, at, log }) {
  try {
    const eventPath = path.join(jobDir, 'events.jsonl');
    let text = null;
    try {
      text = await readFile(eventPath, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    let seq = 0;
    if (text !== null) {
      const lines = text.split('\n').filter((line) => line.trim() !== '');
      const last = lines.at(-1);
      if (last !== undefined) {
        try {
          const parsed = JSON.parse(last);
          if (Number.isInteger(parsed?.seq) && parsed.seq >= 0) {
            seq = parsed.seq + 1;
          } else {
            log.warn({ event: 'store.event-corrupt', id: jobId, message: 'last event has no integer seq' });
          }
        } catch {
          log.warn({ event: 'store.event-corrupt', id: jobId, message: 'last event line is not JSON' });
        }
      }
    }
    const line = JSON.stringify({ seq, ts: new Date(at).toISOString(), type, jobId, data });
    await appendFile(eventPath, `${line}\n`);
  } catch (err) {
    // Events are evidence, never authority: a failed append never changes status.
    log.warn({ event: 'store.event-append-failed', id: jobId, message: err.message });
  }
}

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

// The single-writer lock has already been taken when this runs, so no upload
// can be in flight: every file under tmp/ is a leftover of a crashed request
// or a crashed batch build.
async function sweepTmpDir(tmpDir, log) {
  let entries;
  try {
    entries = await readdir(tmpDir);
  } catch (err) {
    if (err.code === 'ENOENT') return 0;
    throw err;
  }
  for (const name of entries) {
    await rm(path.join(tmpDir, name), { recursive: true, force: true });
  }
  if (entries.length > 0) log.info({ event: 'store.tmp-swept', count: entries.length });
  return entries.length;
}

export const JobStore = Object.freeze({
  async open({
    dataRoot,
    now = Date.now,
    host = os.hostname(),
    pid = process.pid,
    log = noopLogger,
  } = {}) {
    if (typeof dataRoot !== 'string' || dataRoot === '') throw new TypeError('dataRoot is required');
    const clock = typeof now === 'function' ? now : () => now;

    const root = resolveRepoPath(dataRoot);
    const tmpDir = path.join(root, 'tmp');
    const jobsDir = path.join(root, 'jobs');
    const lockPath = path.join(root, 'server.lock');

    await mkdir(root, { recursive: true });
    await mkdir(tmpDir, { recursive: true });
    await mkdir(jobsDir, { recursive: true });

    const lock = await acquireDataRootLock({ lockPath, pid, host, now: clock, version: VERSION });

    try {
      await sweepTmpDir(tmpDir, log);
    } catch (err) {
      await releaseDataRootLock({ lockPath, pid, startedAt: lock.startedAt });
      throw err;
    }

    const index = new Map();
    const corruptIds = new Set();
    const missingInputIds = new Set();
    let orphanCount = 0;

    try {
      const entries = await readdir(jobsDir, { withFileTypes: true });
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        const id = entry.name;
        const jobDir = path.join(jobsDir, id);
        if (!entry.isDirectory() || !JOB_ID_RE.test(id)) {
          corruptIds.add(id);
          log.warn({ event: 'store.record-corrupt', id, message: 'job entry is not a directory with a valid job id' });
          continue;
        }
        let raw;
        try {
          raw = await readFile(path.join(jobDir, 'job.json'), 'utf8');
        } catch (err) {
          if (err.code === 'ENOENT') {
            orphanCount += 1;
            log.warn({ event: 'store.record-orphan', id, message: 'job directory has no job.json' });
            continue;
          }
          corruptIds.add(id);
          log.warn({ event: 'store.record-corrupt', id, message: err.message });
          continue;
        }
        let record;
        try {
          record = JSON.parse(raw);
          validateJobRecord(record);
        } catch (err) {
          corruptIds.add(id);
          log.warn({ event: 'store.record-corrupt', id, message: err.message });
          continue;
        }
        if (record.id !== id) {
          corruptIds.add(id);
          log.warn({ event: 'store.record-corrupt', id, message: `record id ${record.id} does not match its directory` });
          continue;
        }
        // Records written before batch identity existed read as an explicit
        // null pair; no schemaVersion bump and no old record becomes corrupt.
        record.batchId ??= null;
        record.batchSize ??= null;
        record.callback ??= null;
        index.set(id, record);
        if (ACTIVE_STATUSES.includes(record.status)) {
          const inputPath = path.join(jobDir, 'input', record.input.filename);
          if (!(await pathExists(inputPath))) {
            missingInputIds.add(id);
            log.warn({ event: 'store.input-missing', id, filename: record.input.filename });
          }
        }
      }
    } catch (err) {
      await releaseDataRootLock({ lockPath, pid, startedAt: lock.startedAt });
      throw err;
    }

    let chain = Promise.resolve();
    function withMutex(fn) {
      const run = chain.then(fn, fn);
      chain = run.then(
        () => {},
        () => {},
      );
      return run;
    }

    let closed = false;

    function assertOpen() {
      if (closed) throw new Error('store is closed');
    }

    function jobDirOf(id) {
      return path.join(jobsDir, id);
    }

    function countByStatus() {
      const counts = Object.fromEntries(JOB_STATES.map((status) => [status, 0]));
      for (const record of index.values()) counts[record.status] += 1;
      return counts;
    }

    function activeCount() {
      let active = 0;
      for (const record of index.values()) {
        if (record.status === 'queued' || record.status === 'running') active += 1;
      }
      return active;
    }

    // Called under the mutex, and only where an active record would be created
    // (a replay or a retry of an already-terminated record is never refused):
    // the count and the decision cannot interleave with another writer.
    // `adding` is the number of active records the caller is about to create
    // (a batch counts every child, not just one).
    function assertQueueCapacity(maxActive, adding = 1) {
      if (maxActive === null || maxActive === undefined) return;
      if (!Number.isInteger(maxActive) || maxActive < 1) {
        throw new TypeError(`maxActive must be a positive integer, got ${JSON.stringify(maxActive)}`);
      }
      if (!Number.isInteger(adding) || adding < 1) {
        throw new TypeError(`adding must be a positive integer, got ${JSON.stringify(adding)}`);
      }
      const active = activeCount();
      if (active + adding > maxActive) throw new QueueFullError(active, maxActive);
    }

    // Delete-then-tombstone, shared by expire() and purgeExpired(). Assumes the
    // mutex is already held (so purgeExpired can never deadlock on itself).
    //
    // Artifacts are deleted first: if a deletion fails the record stays a
    // terminal record whose result routes answer 409, and the next sweep
    // retries the idempotent deletes. A crash between the deletes and the
    // tombstone has the same outcome. The tombstone is built by hand (the
    // expired transition accepts no fields), validated, and written atomically.
    async function expireLocked(record, { at }) {
      if (record.status === 'expired') {
        return { record: clone(record), deleted: [], failed: [] };
      }
      if (!TERMINAL_STATUSES.includes(record.status)) {
        throw new IllegalTransitionError(record.status, 'expired');
      }
      if (!(Date.parse(record.expiresAt) <= at)) {
        throw new IllegalTransitionError(record.status, 'expired');
      }

      const jobDir = jobDirOf(record.id);
      const artifacts = [
        path.join(jobDir, 'result.zip'),
        path.join(jobDir, 'result-manifest.json'),
        path.join(jobDir, 'worker.log'),
        path.join(jobDir, 'work'),
        path.join(jobDir, 'input'),
      ];
      const deleted = [];
      const failed = [];
      for (const artifact of artifacts) {
        try {
          await rm(artifact, { recursive: true, force: true });
          deleted.push(artifact);
        } catch (error) {
          failed.push({ path: artifact, reason: error.code ?? error.message });
        }
      }

      if (failed.length > 0) {
        return { record: clone(record), deleted, failed };
      }

      const stamp = new Date(at).toISOString();
      // A pending delivery for a record that is leaving the index would be
      // selected forever or fire for a state that no longer exists: it is
      // marked failed and nothing is sent. A delivered callback stays as it is.
      const callback =
        record.callback?.status === 'pending'
          ? { ...record.callback, status: 'failed', lastError: 'expired', nextAt: null }
          : (record.callback ?? null);
      const tombstone = {
        ...clone(record),
        status: 'expired',
        expiredAt: stamp,
        // Artifacts are gone: the outcome pointers must not survive them.
        result: null,
        callback,
        updatedAt: stamp,
      };
      validateJobRecord(tombstone);
      await writeRecordAtomic(jobDir, tombstone);
      index.set(record.id, clone(tombstone));
      await appendEventBestEffort({
        jobDir,
        jobId: record.id,
        type: 'job.expired',
        data: {},
        at,
        log,
      });
      return { record: clone(tombstone), deleted, failed };
    }

    const store = {
      dataRoot: root,
      tmpDir,
      lockPath,

      async findOrCreate({
        makeRecord,
        idempotencyKeyHash = null,
        contentKey,
        stagedInput,
        maxActive = null,
      }) {
        const at = clock();
        return withMutex(async () => {
          assertOpen();

          const matches = [];
          for (const record of index.values()) {
            if (record.status === 'expired') continue;
            // A single/raw upload never replays a batch child: its response is
            // a job, not a batch, and the single-file contract stays unchanged.
            if ((record.batchId ?? null) !== null) continue;
            if (!(Date.parse(record.expiresAt) > at)) continue;
            if (missingInputIds.has(record.id)) {
              log.warn({ event: 'store.replay-input-missing', id: record.id });
              continue;
            }
            if (idempotencyKeyHash !== null) {
              if (record.idempotencyKeyHash === idempotencyKeyHash) matches.push(record);
            } else if (
              ['queued', 'running', 'succeeded'].includes(record.status) &&
              record.contentKey === contentKey
            ) {
              matches.push(record);
            }
          }

          if (matches.length > 0) {
            matches.sort((a, b) =>
              a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1,
            );
            if (matches.length > 1) {
              log.warn({
                event: 'store.replay-ambiguous',
                contentKey,
                count: matches.length,
                chosen: matches[0].id,
              });
            }
            return { record: clone(matches[0]), replayed: true };
          }

          // Replay first, cap only when creating: an idempotent replay is never
          // refused, and the check happens before any directory is made.
          assertQueueCapacity(maxActive);

          const record = makeRecord();
          assertJobId(record.id);
          validateJobRecord(record);
          if (record.status !== 'queued') {
            throw new TypeError(`makeRecord must return a queued record, got ${record.status}`);
          }
          if ((record.idempotencyKeyHash ?? null) !== (idempotencyKeyHash ?? null)) {
            throw new TypeError('makeRecord changed idempotencyKeyHash');
          }
          if (record.contentKey !== contentKey) {
            throw new TypeError('makeRecord changed contentKey');
          }

          const jobDir = jobDirOf(record.id);
          try {
            await mkdir(jobDir);
          } catch (err) {
            if (err.code === 'EEXIST') throw new JobConflictError(record.id);
            throw err;
          }

          // From here on the directory is ours: any failure removes it again.
          try {
            await mkdir(path.join(jobDir, 'input'));
            await moveStagedInput(stagedInput, path.join(jobDir, 'input', record.input.filename));
            await writeRecordAtomic(jobDir, record);
            await appendEventBestEffort({ jobDir, jobId: record.id, type: 'job.created', data: {}, at, log });
          } catch (err) {
            await rm(jobDir, { recursive: true, force: true }).catch(() => {});
            throw err;
          }

          index.set(record.id, clone(record));
          return { record: clone(record), replayed: false };
        });
      },

      // One atomic group create: every child directory, record and index entry
      // is either committed together (against concurrent in-process writers,
      // under the mutex) or rolled back together. A crash between child writes
      // can still leave a partial group on disk; replay refuses it.
      async createBatch({ records, stagedInputs, maxActive = null, idempotencyKeyHash = null }) {
        if (!Array.isArray(records) || records.length === 0) {
          throw new TypeError('createBatch requires a non-empty records array');
        }
        if (!Array.isArray(stagedInputs) || stagedInputs.length !== records.length) {
          throw new TypeError('createBatch requires one staged input per record');
        }
        if (idempotencyKeyHash !== null && typeof idempotencyKeyHash !== 'string') {
          throw new TypeError('createBatch idempotencyKeyHash must be null or a string');
        }
        const batchId = records[0]?.batchId ?? null;
        const batchSize = records[0]?.batchSize ?? null;
        if (batchId === null || batchSize !== records.length) {
          throw new TypeError('createBatch records must carry one batchId and batchSize equal to their count');
        }
        const ids = new Set();
        for (const record of records) {
          validateJobRecord(record);
          if (record.status !== 'queued') {
            throw new TypeError(`createBatch records must be queued, got ${record.status}`);
          }
          if ((record.batchId ?? null) !== batchId || (record.batchSize ?? null) !== batchSize) {
            throw new TypeError('createBatch records must share one batchId and batchSize');
          }
          if ((record.idempotencyKeyHash ?? null) !== idempotencyKeyHash) {
            throw new TypeError('createBatch records must carry the request idempotencyKeyHash');
          }
          if (ids.has(record.id)) throw new TypeError(`duplicate record id: ${record.id}`);
          ids.add(record.id);
        }

        const at = clock();
        return withMutex(async () => {
          assertOpen();

          // Replay first: the batch intent is identified by any child carrying
          // the explicit key. A complete, fully live group replays; a partial
          // or partially expired one is a crash artifact and is refused.
          if (idempotencyKeyHash !== null) {
            const live = [...index.values()].filter(
              (record) =>
                record.idempotencyKeyHash === idempotencyKeyHash &&
                record.status !== 'expired' &&
                Date.parse(record.expiresAt) > at,
            );
            if (live.length > 0) {
              const chosen = [...live].sort(sortByCreatedAtId)[0];
              if ((chosen.batchId ?? null) === null) throw new KeyUsedBySingleJobError(chosen.id);
              const group = [...index.values()]
                .filter((record) => (record.batchId ?? null) === chosen.batchId)
                .sort(sortByCreatedAtId);
              const alive = group.filter(
                (record) => record.status !== 'expired' && Date.parse(record.expiresAt) > at,
              );
              if (group.length === batchSize && alive.length === group.length) {
                return { records: group.map(clone), replayed: true };
              }
              throw new IncompleteBatchError(batchSize, group.length, {
                batchId: chosen.batchId,
                expired: group.length - alive.length,
              });
            }
          }

          assertQueueCapacity(maxActive, records.length);

          const createdDirs = [];
          const addedIndexIds = [];
          try {
            for (let position = 0; position < records.length; position += 1) {
              const record = records[position];
              const jobDir = jobDirOf(record.id);
              try {
                await mkdir(jobDir);
              } catch (err) {
                if (err.code === 'EEXIST') throw new JobConflictError(record.id);
                throw err;
              }
              createdDirs.push(jobDir);
              await mkdir(path.join(jobDir, 'input'));
              await moveStagedInput(stagedInputs[position], path.join(jobDir, 'input', record.input.filename));
              await writeRecordAtomic(jobDir, record);
              await appendEventBestEffort({
                jobDir,
                jobId: record.id,
                type: 'job.created',
                data: { batchId },
                at,
                log,
              });
              index.set(record.id, clone(record));
              addedIndexIds.push(record.id);
            }
          } catch (error) {
            for (const dir of [...createdDirs].reverse()) {
              await rm(dir, { recursive: true, force: true }).catch(() => {});
            }
            for (const id of addedIndexIds) index.delete(id);
            throw error;
          }

          return { records: records.map(clone), replayed: false };
        });
      },

      async get(id) {
        assertJobId(id);
        if (corruptIds.has(id)) throw new CorruptJobRecordError(id);
        const record = index.get(id);
        return record ? clone(record) : null;
      },

      async list({ status, batchId, limit = 100, cursor } = {}) {
        if (status !== undefined && !JOB_STATES.includes(status)) {
          throw new TypeError(`unknown status: ${JSON.stringify(status)}`);
        }
        if (batchId !== undefined && (typeof batchId !== 'string' || !BATCH_ID_RE.test(batchId))) {
          throw new TypeError(`invalid batchId: ${JSON.stringify(batchId)}`);
        }
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new TypeError(`limit must be an integer in 1..100, got ${JSON.stringify(limit)}`);
        }
        const after = cursor === undefined || cursor === null ? null : decodeCursor(cursor);

        let records = [...index.values()];
        if (status !== undefined) records = records.filter((record) => record.status === status);
        if (batchId !== undefined) {
          records = records.filter((record) => (record.batchId ?? null) === batchId);
        }
        records.sort((a, b) =>
          a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : a.id > b.id ? -1 : a.id < b.id ? 1 : 0,
        );
        if (after !== null) {
          records = records.filter(
            (record) =>
              record.createdAt < after.createdAt ||
              (record.createdAt === after.createdAt && record.id < after.id),
          );
        }

        const total = records.length;
        const page = records.slice(0, limit);
        const nextCursor =
          records.length > page.length && page.length > 0 ? encodeCursor(page.at(-1)) : null;
        return { items: page.map(clone), nextCursor, total };
      },

      // The dead-letter view is a projection over the same index: terminal
      // failed/cancelled records, oldest first, with an exclusive cursor. It
      // never becomes a second ledger; `total` is every match, not the
      // remainder after the cursor.
      async deadLetterPage({ limit = 20, cursor } = {}) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new TypeError(`limit must be an integer in 1..100, got ${JSON.stringify(limit)}`);
        }
        const after = cursor === undefined || cursor === null ? null : decodeCursor(cursor);

        let records = [...index.values()].filter(
          (record) => record.status === 'failed' || record.status === 'cancelled',
        );
        records.sort(sortByCreatedAtId);
        const total = records.length;
        if (after !== null) {
          records = records.filter(
            (record) =>
              record.createdAt > after.createdAt ||
              (record.createdAt === after.createdAt && record.id > after.id),
          );
        }

        const page = records.slice(0, limit);
        const nextCursor =
          records.length > page.length && page.length > 0 ? encodeCursor(page.at(-1)) : null;
        return { items: page.map(clone), nextCursor, total };
      },

      async update(id, mutator) {
        assertJobId(id);
        if (typeof mutator !== 'function') throw new TypeError('update requires a mutator function');
        const at = clock();
        return withMutex(async () => {
          assertOpen();
          const current = index.get(id);
          if (!current) throw new JobNotFoundError(id);

          const draft = clone(current);
          const next = await mutator(draft);
          if (next === null || typeof next !== 'object') {
            throw new TypeError('mutator must return the next record');
          }
          validateJobRecord(next);
          if (next.status !== current.status) {
            throw new IllegalTransitionError(current.status, next.status);
          }
          for (const field of IMMUTABLE_FIELDS) {
            if (!isDeepStrictEqual(next[field], current[field])) {
              throw new TypeError(`update cannot change ${field}`);
            }
          }
          // Callback delivery writes the mutable delivery fields, but a
          // delivery can never repoint the URL or mint a new delivery id; the
          // retry transition is the one path that does (through withStatus).
          if (current.callback !== null) {
            for (const field of CALLBACK_IMMUTABLE_FIELDS) {
              if (!isDeepStrictEqual(next.callback?.[field], current.callback[field])) {
                throw new TypeError(`update cannot change callback.${field}`);
              }
            }
          } else if ((next.callback ?? null) !== null) {
            throw new TypeError('update cannot add a callback');
          }
          next.updatedAt = new Date(at).toISOString();
          validateJobRecord(next);

          await writeRecordAtomic(jobDirOf(id), next);
          index.set(id, clone(next));
          return clone(next);
        });
      },

      // One cancellation authority: a queued job is cancelled here, a running
      // job only gets the durable flag the worker polls (it writes the terminal
      // cancelled record when the child is gone).
      async requestCancel(id, { actor, at = clock() } = {}) {
        assertJobId(id);
        if (typeof actor !== 'string' || actor === '') throw new TypeError('requestCancel requires an actor');
        if (!Number.isFinite(at)) throw new TypeError('requestCancel requires a numeric `at` (milliseconds)');
        return withMutex(async () => {
          assertOpen();
          const current = index.get(id);
          if (!current) throw new JobNotFoundError(id);

          if (current.status === 'queued') {
            const next = withStatus(
              current,
              'cancelled',
              { error: { reason: 'cancelled', message: 'Job cancelled', exitCode: null, details: { actor } } },
              { at },
            );
            await writeRecordAtomic(jobDirOf(id), next);
            index.set(id, clone(next));
            await appendEventBestEffort({
              jobDir: jobDirOf(id),
              jobId: id,
              type: 'job.cancelled',
              data: { actor },
              at,
              log,
            });
            return clone(next);
          }

          if (current.status === 'running') {
            const next = clone(current);
            next.cancelRequested = true;
            next.updatedAt = new Date(at).toISOString();
            validateJobRecord(next);
            await writeRecordAtomic(jobDirOf(id), next);
            index.set(id, clone(next));
            await appendEventBestEffort({
              jobDir: jobDirOf(id),
              jobId: id,
              type: 'job.cancel-requested',
              data: { actor },
              at,
              log,
            });
            return clone(next);
          }

          throw new IllegalTransitionError(current.status, 'cancelled');
        });
      },

      // Requeue a failed/cancelled job. The caller owns the new expiresAt (the
      // store is opened without config); attempts are kept so the retry cap is
      // enforced here.
      async retry(id, { at = clock(), expiresAt, maxActive = null } = {}) {
        assertJobId(id);
        if (!Number.isFinite(at)) throw new TypeError('retry requires a numeric `at` (milliseconds)');
        const expiryMs = Date.parse(expiresAt);
        if (typeof expiresAt !== 'string' || !Number.isFinite(expiryMs) || expiryMs <= at) {
          throw new TypeError('retry requires an ISO expiresAt later than at');
        }
        return withMutex(async () => {
          assertOpen();
          const current = index.get(id);
          if (!current) throw new JobNotFoundError(id);
          if (current.status !== 'failed' && current.status !== 'cancelled') {
            throw new IllegalTransitionError(current.status, 'queued');
          }
          if (current.attempts >= current.maxAttempts) {
            throw new RetryExhaustedError(id, current.attempts, current.maxAttempts);
          }
          // The retried record is terminal, so it is not part of the active
          // count; the same cap as create applies under the same mutex.
          assertQueueCapacity(maxActive);
          const fields = { expiresAt };
          if (current.callback !== null) {
            // A retry is a new terminal sequence: fresh delivery identity,
            // attempt count and due time, same URL.
            fields.callback = resetCallbackForRetry(current.callback, {
              at,
              deliveryId: newDeliveryId(() => at),
            });
          }
          const next = withStatus(current, 'queued', fields, { at });
          await writeRecordAtomic(jobDirOf(id), next);
          index.set(id, clone(next));
          await appendEventBestEffort({
            jobDir: jobDirOf(id),
            jobId: id,
            type: 'job.retried',
            data: { attempts: next.attempts, maxAttempts: next.maxAttempts },
            at,
            log,
          });
          return clone(next);
        });
      },

      // The children of one batch in aggregate order. An unknown batch is an
      // empty array; the route decides 404 and completeness.
      batchSummary(batchId) {
        if (typeof batchId !== 'string' || !BATCH_ID_RE.test(batchId)) {
          throw new TypeError(`invalid batchId: ${JSON.stringify(batchId)}`);
        }
        return [...index.values()]
          .filter((record) => (record.batchId ?? null) === batchId)
          .sort(sortByCreatedAtId)
          .map(clone);
      },

      oldestQueuedAt() {        let oldest = null;
        for (const record of index.values()) {
          if (record.status !== 'queued') continue;
          if (oldest === null || record.createdAt < oldest) oldest = record.createdAt;
        }
        return oldest;
      },

      // Public retention primitive: one record, one mutex acquisition.
      async expire(id, { at = clock() } = {}) {
        assertJobId(id);
        if (!Number.isFinite(at)) throw new TypeError('expire requires a numeric `at` (milliseconds)');
        return withMutex(async () => {
          assertOpen();
          const current = index.get(id);
          if (!current) throw new JobNotFoundError(id);
          return expireLocked(current, { at });
        });
      },

      // One retention sweep: eligible terminal records ordered by expiresAt then
      // id, at most `limit` attempts. Never touches queued/running records.
      async purgeExpired({ at = clock(), limit = 100 } = {}) {
        if (!Number.isFinite(at)) throw new TypeError('purgeExpired requires a numeric `at` (milliseconds)');
        if (!Number.isInteger(limit) || limit < 1) {
          throw new TypeError(`purgeExpired requires a positive integer limit, got ${JSON.stringify(limit)}`);
        }
        return withMutex(async () => {
          assertOpen();
          const eligible = [...index.values()]
            .filter(
              (record) =>
                TERMINAL_STATUSES.includes(record.status) &&
                record.status !== 'expired' &&
                Date.parse(record.expiresAt) <= at,
            )
            .sort(
              (a, b) =>
                Date.parse(a.expiresAt) - Date.parse(b.expiresAt) ||
                (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
            );

          const purged = [];
          const failed = [];
          for (const candidate of eligible.slice(0, limit)) {
            // Re-check: a retry may have moved the record back to queued.
            const current = index.get(candidate.id);
            if (
              !current ||
              current.status === 'expired' ||
              !TERMINAL_STATUSES.includes(current.status) ||
              !(Date.parse(current.expiresAt) <= at)
            ) {
              continue;
            }
            let outcome;
            try {
              outcome = await expireLocked(current, { at });
            } catch (error) {
              // A tombstone write failure (for example a job directory removed
              // behind the store's back) is per-id evidence, not a dead sweep.
              failed.push({ id: current.id, reason: error.code ?? error.message });
              continue;
            }
            if (outcome.failed.length > 0) {
              failed.push({
                id: current.id,
                reason: outcome.failed.map((entry) => `${entry.path}: ${entry.reason}`).join('; '),
              });
            } else {
              purged.push(current.id);
            }
          }
          return { purged, failed };
        });
      },

      // The scheduler's one claim: the store owns the queued -> running write
      // (startedAt, attempts + 1 and the initial progress pointer).
      async claimNext({ at = clock(), totalStages } = {}) {
        if (!Number.isFinite(at)) throw new TypeError('claimNext requires a numeric `at` (milliseconds)');
        if (!Number.isInteger(totalStages) || totalStages < 1) {
          throw new TypeError(`claimNext requires a positive integer totalStages, got ${JSON.stringify(totalStages)}`);
        }
        return withMutex(async () => {
          assertOpen();
          const candidates = [...index.values()].filter((record) => record.status === 'queued');
          if (candidates.length === 0) return null;
          candidates.sort(
            (a, b) =>
              b.options.priority - a.options.priority ||
              (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) ||
              (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
          );
          const chosen = candidates[0];
          const next = withStatus(
            chosen,
            'running',
            {
              progress: {
                stage: null,
                stageIndex: 0,
                totalStages,
                updatedAt: new Date(at).toISOString(),
              },
            },
            { at },
          );

          await writeRecordAtomic(jobDirOf(chosen.id), next);
          index.set(chosen.id, clone(next));
          // The input-missing set is a scan-time snapshot; the worker re-checks
          // the file and fails the claim with `invalid-input` if it is gone.
          missingInputIds.delete(chosen.id);
          await appendEventBestEffort({
            jobDir: jobDirOf(chosen.id),
            jobId: chosen.id,
            type: 'job.started',
            data: { attempt: next.attempts },
            at,
            log,
          });
          return clone(next);
        });
      },

      // The worker's one terminal write. Only the fields the target status
      // allows are forwarded to withStatus.
      async finish(id, { status, at, exitCode = null, error = null, result = null } = {}) {
        assertJobId(id);
        if (!['succeeded', 'failed', 'cancelled'].includes(status)) {
          throw new TypeError(`finish requires a terminal status, got ${JSON.stringify(status)}`);
        }
        if (!Number.isFinite(at)) throw new TypeError('finish requires a numeric `at` (milliseconds)');
        return withMutex(async () => {
          assertOpen();
          const current = index.get(id);
          if (!current) throw new JobNotFoundError(id);
          if (current.status !== 'running') throw new IllegalTransitionError(current.status, status);

          const fields = {};
          if (status === 'succeeded') {
            if (result === null || typeof result !== 'object') {
              throw new TypeError('finish(succeeded) requires a result');
            }
            fields.exitCode = exitCode;
            fields.result = result;
          } else if (status === 'failed') {
            if (error === null || typeof error !== 'object') {
              throw new TypeError('finish(failed) requires an error');
            }
            fields.exitCode = exitCode;
            fields.error = error;
          } else {
            const expected = {
              reason: 'cancelled',
              message: 'Job cancelled',
              exitCode: null,
              details: { actor: error?.details?.actor },
            };
            if (!isDeepStrictEqual(error, expected)) {
              throw new TypeError('finish(cancelled) requires the exact cancelled error');
            }
            fields.error = error;
          }

          const next = withStatus(current, status, fields, { at });
          await writeRecordAtomic(jobDirOf(id), next);
          index.set(id, clone(next));
          await appendEventBestEffort({
            jobDir: jobDirOf(id),
            jobId: id,
            type: `job.${status}`,
            data:
              status === 'cancelled'
                ? { actor: next.error.details.actor }
                : { exitCode: next.exitCode },
            at,
            log,
          });
          return clone(next);
        });
      },

      // Stage progress for a running job. The store owns progress.updatedAt
      // (from `at`), so a caller can never backdate or forge the clock.
      async updateProgress(id, { stage, stageIndex, totalStages } = {}, { at = clock() } = {}) {
        assertJobId(id);
        if (!Number.isFinite(at)) throw new TypeError('updateProgress requires a numeric `at` (milliseconds)');
        const stamp = new Date(at).toISOString();
        const progress = validateProgress({ stage, stageIndex, totalStages, updatedAt: stamp });
        return withMutex(async () => {
          assertOpen();
          const current = index.get(id);
          if (!current) throw new JobNotFoundError(id);
          if (current.status !== 'running') throw new IllegalTransitionError(current.status, 'running');
          const previous = current.progress;
          if (
            previous !== null &&
            previous.stage === progress.stage &&
            previous.stageIndex === progress.stageIndex &&
            previous.totalStages === progress.totalStages
          ) {
            // No-op: an unchanged pointer never rewrites the record or its clock.
            return clone(current);
          }
          const next = clone(current);
          next.progress = progress;
          next.updatedAt = stamp;
          validateJobRecord(next);
          await writeRecordAtomic(jobDirOf(id), next);
          index.set(id, clone(next));
          return clone(next);
        });
      },

      // Every filesystem path a worker or packager derives from one record.
      // The record is validated first, so input.filename is a confined basename.
      async jobPaths(record) {
        assertJobId(record?.id);
        validateJobRecord(record);
        return withMutex(async () => {
          assertOpen();
          const jobDir = jobDirOf(record.id);
          const inputDir = path.join(jobDir, 'input');
          const inputPath = path.join(inputDir, record.input.filename);
          if (path.dirname(inputPath) !== inputDir) {
            throw new TypeError('input.filename escapes the job input directory');
          }
          return {
            jobDir,
            inputDir,
            inputPath,
            outputRoot: path.join(jobDir, 'work'),
            eventPath: path.join(jobDir, 'events.jsonl'),
            logPath: path.join(jobDir, 'worker.log'),
            resultPath: path.join(jobDir, 'result.zip'),
            manifestPath: path.join(jobDir, 'result-manifest.json'),
          };
        });
      },

      summary() {
        const counts = countByStatus();
        return Object.freeze({
          ...counts,
          corrupt: corruptIds.size,
          orphan: orphanCount,
          missingInput: missingInputIds.size,
        });
      },

      async close() {
        if (closed) return;
        closed = true;
        await chain.catch(() => {});
        await releaseDataRootLock({ lockPath, pid, startedAt: lock.startedAt });
      },
    };

    return store;
  },
});

export const NOOP_LOGGER = noopLogger;
