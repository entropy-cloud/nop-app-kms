// src/batches.mjs — the derived batch view over grouped ordinary jobs.
//
// A batch owns no directory and no record: its identity lives on the children
// (batchId/batchSize) and every aggregate field is computed from them. The
// status decision table is first-match over the child counts, so every
// combination of states has exactly one outcome.

import { JOB_STATES } from './contract.mjs';
import { TERMINAL_STATUSES } from './job.mjs';

export class IncompleteBatchError extends Error {
  constructor(expected, actual, details = {}) {
    super(`Batch is incomplete: expected ${expected} children, found ${actual}`);
    this.name = 'IncompleteBatchError';
    this.code = 'incomplete-batch';
    this.details = { expected, actual, ...details };
  }
}

const COUNT_KEYS = Object.freeze([...JOB_STATES]);

const byCreatedAtId = (a, b) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function minTimestamp(values) {
  return values.reduce((min, value) => (value < min ? value : min));
}

function maxTimestamp(values) {
  return values.reduce((max, value) => (value > max ? value : max));
}

// children: job records sharing one batchId. Throws IncompleteBatchError when
// the group is not exactly the declared batchSize (a crash artifact, never a
// normal batch).
export function aggregateBatch(children) {
  if (!Array.isArray(children)) throw new TypeError('aggregateBatch requires an array of child records');
  const ordered = [...children].sort(byCreatedAtId);
  if (ordered.length === 0) throw new IncompleteBatchError(0, 0);

  const batchId = ordered[0].batchId ?? null;
  const batchSize = ordered[0].batchSize ?? null;
  if (batchId === null) {
    throw new IncompleteBatchError(0, ordered.length, { reason: 'missing-batch-id' });
  }
  for (const child of ordered) {
    if ((child.batchId ?? null) !== batchId) {
      throw new IncompleteBatchError(batchSize ?? 0, ordered.length, { reason: 'batch-id-mismatch' });
    }
    if ((child.batchSize ?? null) !== batchSize) {
      throw new IncompleteBatchError(batchSize ?? 0, ordered.length, { reason: 'batch-size-mismatch' });
    }
  }
  if (ordered.length !== batchSize) {
    throw new IncompleteBatchError(batchSize, ordered.length);
  }

  const counts = Object.fromEntries(COUNT_KEYS.map((key) => [key, 0]));
  for (const child of ordered) counts[child.status] += 1;
  counts.total = ordered.length;

  const n = ordered.length;
  const active = counts.queued + counts.running;
  const terminal = counts.succeeded + counts.failed + counts.cancelled + counts.expired;

  let status;
  if (counts.expired === n) status = 'expired';
  else if (active > 0) status = counts.queued === active && terminal === 0 ? 'queued' : 'running';
  else if (counts.succeeded === n) status = 'succeeded';
  else if (counts.cancelled === n) status = 'cancelled';
  else if (counts.succeeded > 0) status = 'partial';
  else status = 'failed';

  const jobs = ordered.map((child) => ({
    id: child.id,
    target: child.options.target,
    status: child.status,
    errorReason: child.error?.reason ?? null,
  }));
  const errorReason = jobs.find((entry) => entry.errorReason !== null)?.errorReason ?? null;

  return {
    id: batchId,
    status,
    counts,
    jobs,
    errorReason,
    createdAt: minTimestamp(ordered.map((child) => child.createdAt)),
    updatedAt: maxTimestamp(ordered.map((child) => child.updatedAt)),
    expiresAt: maxTimestamp(ordered.map((child) => child.expiresAt)),
  };
}

export function isBatchTerminal(children) {
  return children.length > 0 && children.every((child) => TERMINAL_STATUSES.includes(child.status));
}

// The grouped-manifest totals are computed over the *presented* inputs: a child
// whose workdir vanished is presented as expired, so it counts as failed and
// contributes no files or bytes.
export function summarizeBatchInputs(inputs) {
  const succeeded = inputs.filter((entry) => entry.status === 'succeeded');
  return {
    jobs: inputs.length,
    succeeded: succeeded.length,
    failed: inputs.length - succeeded.length,
    files: succeeded.reduce((sum, entry) => sum + entry.files.length, 0),
    bytes: succeeded.reduce(
      (sum, entry) => sum + entry.files.reduce((fileSum, file) => fileSum + file.size, 0),
      0,
    ),
  };
}
