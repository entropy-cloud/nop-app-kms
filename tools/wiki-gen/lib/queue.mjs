// lib/queue.mjs — durable per-page run queue (G3 host loop). `<wiki>/meta/run.json`
// is the single home for run progress: one ordered job per planned page, with a
// baseline snapshot taken from wiki-state.yaml, an attempt log and a status.
// Page completion records (fingerprint, trust, completion run) stay in
// wiki-state.yaml; the queue only references them as a baseline, so there is no
// parallel status ledger. Every write is atomic (temp file + rename) and
// byte-stable: no timestamps, no random ids, fixed key order.

import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isLockedPagePath } from './schema.mjs';
import { readPlan, readWikiState, writeWikiState } from './state.mjs';

export const RUN_FILE = 'meta/run.json';
export const QUEUE_VERSION = 1;
export const JOB_STATUSES = new Set(['pending', 'active', 'done', 'failed']);

/** Stable refusal codes; the CLI exposes them in --json envelopes. */
export const QUEUE_CODES = Object.freeze({
  unsafePath: 'QT001',
  unknownPage: 'QT002',
  duplicateSubmit: 'QT003',
  notActive: 'QT004',
  invalidQueue: 'QT005',
  unfinished: 'QT006',
  invalidResult: 'QT007',
  noTargetPage: 'QT008',
});

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export class QueueError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'QueueError';
    this.code = code;
  }
}

function sha256(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

export function runQueuePath(wikiDir) {
  return path.join(wikiDir, ...RUN_FILE.split('/'));
}

/** Non-escaping file key for a locked page path. Empty means unsafe. */
export function safeJobKey(pagePath) {
  if (!isLockedPagePath(pagePath)) return '';
  const key = String(pagePath)
    .replace(/\.md$/i, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return SAFE_KEY.test(key) ? key : '';
}

function snapshotPath(wikiDir, pagePath) {
  const key = safeJobKey(pagePath);
  if (!key) throw new QueueError(QUEUE_CODES.unsafePath, `unsafe page path: ${String(pagePath)}`);
  return path.join(wikiDir, 'meta', 'snapshots', `${key}.json`);
}

function draftPathFor(wikiDir, pagePath) {
  return path.join(wikiDir, 'under_review', ...String(pagePath).split('/'));
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** Deterministic JSON serialization: fixed field order, two-space indent. */
function serialize(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function atomicWrite(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
  await writeFile(temp, text, 'utf8');
  await rename(temp, file);
}

async function atomicWriteJson(file, value) {
  await atomicWrite(file, serialize(value));
}

function baselineFor(page, record) {
  const input = typeof page?.input === 'string' ? page.input : '';
  const recorded = input ? record?.fingerprints?.[input] : undefined;
  let inputHash = typeof recorded === 'string' && recorded ? recorded : '';
  if (!inputHash && typeof page?.fingerprint === 'string' && page.fingerprint) inputHash = page.fingerprint;
  if (!inputHash && input) inputHash = sha256(input);
  return {
    inputHash,
    pageVersion: Number.isInteger(record?.pageVersion) ? record.pageVersion : 1,
    completedRunId: String(record?.completedRunId ?? 'unknown'),
  };
}

/** Validate and normalize a queue object; never trust the bytes on disk. */
export function assertRunQueue(value) {
  const invalid = (reason) => { throw new QueueError(QUEUE_CODES.invalidQueue, `run queue is invalid: ${reason}`); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('expected a mapping');
  if (value.version !== QUEUE_VERSION) invalid(`version must be ${QUEUE_VERSION}`);
  if (typeof value.runId !== 'string' || !value.runId) invalid('runId must be a non-empty string');
  if (value.phase !== 'generating' && value.phase !== 'complete') invalid('phase must be generating|complete');
  if (!Array.isArray(value.jobs)) invalid('jobs must be a list');
  const seen = new Set();
  for (const [index, job] of value.jobs.entries()) {
    if (!job || typeof job !== 'object' || Array.isArray(job)) invalid(`jobs[${index}] must be a mapping`);
    if (!isLockedPagePath(job.path)) invalid(`jobs[${index}].path is not a locked page path`);
    if (seen.has(job.path)) invalid(`jobs[${index}].path duplicates ${job.path}`);
    seen.add(job.path);
    if (!JOB_STATUSES.has(job.status)) invalid(`jobs[${index}].status is not a known status`);
    const baseline = job.baseline;
    if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) invalid(`jobs[${index}].baseline must be a mapping`);
    if (typeof baseline.inputHash !== 'string' || typeof baseline.pageVersion !== 'number'
      || typeof baseline.completedRunId !== 'string') invalid(`jobs[${index}].baseline has invalid fields`);
    if (!Array.isArray(job.attempts)) invalid(`jobs[${index}].attempts must be a list`);
    for (const attempt of job.attempts) {
      if (!attempt || typeof attempt !== 'object' || Array.isArray(attempt)
        || typeof attempt.runId !== 'string' || typeof attempt.ok !== 'boolean') {
        invalid(`jobs[${index}].attempts has an invalid entry`);
      }
    }
  }
  return value;
}

export async function readRunQueue(wikiDir) {
  if (!wikiDir) throw new Error('readRunQueue: wikiDir is required');
  let text;
  try {
    text = await readFile(runQueuePath(wikiDir), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new QueueError(QUEUE_CODES.invalidQueue, `run queue is malformed at ${runQueuePath(wikiDir)}`);
  }
  return assertRunQueue(value);
}

/** Atomic, byte-stable write of the complete queue. */
export async function writeRunQueue(wikiDir, queue) {
  if (!wikiDir) throw new Error('writeRunQueue: wikiDir is required');
  assertRunQueue(queue);
  await atomicWriteJson(runQueuePath(wikiDir), queue);
  return queue;
}

/**
 * Create the ordered queue from PLAN + wiki-state. Run progress has exactly
 * one home (`meta/run.json`); the baseline is a read-only snapshot of the
 * matching wiki-state record, not a second completion ledger.
 */
export async function createRunQueue(wikiDir, plan, state, runId) {
  if (!wikiDir) throw new Error('createRunQueue: wikiDir is required');
  if (!plan || !Array.isArray(plan.pages)) throw new Error('createRunQueue: plan.pages must be a list');
  if (!state || !Array.isArray(state.pages)) throw new Error('createRunQueue: state.pages must be a list');
  if (typeof runId !== 'string' || !runId) throw new Error('createRunQueue: runId is required');
  if (!plan.pages.length) throw new Error('createRunQueue: plan.pages must not be empty');

  const seen = new Set();
  const jobs = plan.pages.map((page, index) => {
    const pagePath = page?.path;
    if (!isLockedPagePath(pagePath)) {
      throw new QueueError(QUEUE_CODES.unsafePath, `plan.pages[${index}].path is not a locked page path: ${String(pagePath)}`);
    }
    if (seen.has(pagePath)) throw new QueueError(QUEUE_CODES.unsafePath, `duplicate page path ${pagePath}`);
    seen.add(pagePath);
    const record = state.pages.find((item) => item?.path === pagePath) ?? null;
    return {
      path: pagePath,
      status: 'pending',
      baseline: baselineFor(page, record),
      attempts: [],
    };
  });

  const queue = { version: QUEUE_VERSION, runId, phase: 'generating', jobs };
  await writeRunQueue(wikiDir, queue);
  return queue;
}

/** Create the queue only when absent, so existing progress is never reset. */
export async function ensureRunQueue(wikiDir, { runId = 'run-local' } = {}) {
  const existing = await readRunQueue(wikiDir);
  if (existing) return existing;
  const plan = await readPlan(wikiDir);
  const state = await readWikiState(wikiDir);
  return createRunQueue(wikiDir, plan, state, runId);
}

async function readDraft(file) {
  try {
    return { exists: true, text: await readFile(file, 'utf8') };
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, text: null };
    throw error;
  }
}

/**
 * Capture the bytes that a failed submit must restore. Only the first
 * activation snapshots: a crash re-drive (`active` -> `active`) keeps the
 * original snapshot instead of overwriting it with a partial draft.
 */
async function captureSnapshot(wikiDir, job) {
  const state = await readWikiState(wikiDir);
  const record = state.pages.find((item) => item?.path === job.path) ?? null;
  await atomicWriteJson(snapshotPath(wikiDir, job.path), {
    version: QUEUE_VERSION,
    path: job.path,
    draft: await readDraft(draftPathFor(wikiDir, job.path)),
    stateRecord: record,
  });
}

async function restoreSnapshot(wikiDir, pagePath) {
  const file = snapshotPath(wikiDir, pagePath);
  let snap;
  try {
    snap = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return;
  }
  if (snap?.draft && typeof snap.draft.exists === 'boolean') {
    const draft = draftPathFor(wikiDir, pagePath);
    if (snap.draft.exists) await atomicWrite(draft, String(snap.draft.text ?? ''));
    else await rm(draft, { force: true });
  }
  if (snap?.stateRecord && typeof snap.stateRecord === 'object') {
    const state = await readWikiState(wikiDir);
    const pages = Array.isArray(state.pages) ? state.pages : [];
    const nextState = {
      ...state,
      pages: pages.map((record) => (record?.path === pagePath ? snap.stateRecord : record)),
    };
    await writeWikiState(wikiDir, nextState);
  }
  await rm(file, { force: true });
}

async function dropSnapshot(wikiDir, pagePath) {
  await rm(snapshotPath(wikiDir, pagePath), { force: true });
}

/**
 * Return the next uncompleted job (pending, or active after a crash) and mark
 * it active. No active/failed page is skipped or silently retried by this
 * function: a `failed` job stays terminal and routes to workitems/.
 */
export async function nextPage(wikiDir) {
  const queue = await readRunQueue(wikiDir);
  if (!queue) throw new QueueError(QUEUE_CODES.invalidQueue, 'no run queue exists; call plan then next-page');
  const job = queue.jobs.find((item) => item.status === 'pending' || item.status === 'active') ?? null;
  if (!job) return { ok: true, status: 'complete', job: null, queue };
  if (job.status === 'pending') {
    job.status = 'active';
    await captureSnapshot(wikiDir, job);
    await writeRunQueue(wikiDir, queue);
  }
  return { ok: true, status: 'active', job: { ...job }, queue };
}

function normalizeResult(result) {
  if (result === true) return { ok: true };
  if (result === false) return { ok: false, code: 'submit-failed', reason: '' };
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  if (typeof result.ok !== 'boolean') return null;
  return {
    ok: result.ok,
    code: typeof result.code === 'string' && result.code ? result.code : 'submit-failed',
    reason: typeof result.reason === 'string' ? result.reason : '',
  };
}

/**
 * Advance an active job to `done`, or record `failed` and restore the snapshot
 * captured at activation. Duplicate submits and unsafe paths are refused with
 * stable codes and leave every byte on disk unchanged.
 */
export async function submitPage(wikiDir, pagePath, result) {
  const queue = await readRunQueue(wikiDir);
  if (!queue) throw new QueueError(QUEUE_CODES.invalidQueue, 'no run queue exists; call plan then next-page');
  const refuse = (code, reason) => ({ ok: false, code, reason, status: null, job: null, queue });

  if (!isLockedPagePath(pagePath)) {
    return refuse(QUEUE_CODES.unsafePath, `unsafe page path refused without path escape: ${String(pagePath)}`);
  }
  if (!safeJobKey(pagePath)) return refuse(QUEUE_CODES.unsafePath, 'unsafe page key refused');
  const job = queue.jobs.find((item) => item.path === pagePath);
  if (!job) return refuse(QUEUE_CODES.unknownPage, `page is not in the run queue: ${pagePath}`);
  if (job.status === 'done') return refuse(QUEUE_CODES.duplicateSubmit, `page already submitted: ${pagePath}`);
  if (job.status !== 'active') return refuse(QUEUE_CODES.notActive, `page is not active; call next-page first: ${pagePath}`);

  const normalized = normalizeResult(result);
  if (!normalized) return refuse(QUEUE_CODES.invalidResult, 'submit result must carry a boolean ok');

  const attempt = normalized.ok
    ? { runId: queue.runId, ok: true }
    : { runId: queue.runId, ok: false, code: normalized.code, reason: normalized.reason };
  job.attempts.push(attempt);
  job.status = normalized.ok ? 'done' : 'failed';

  if (normalized.ok) await dropSnapshot(wikiDir, pagePath);
  else await restoreSnapshot(wikiDir, pagePath);
  await writeRunQueue(wikiDir, queue);
  return { ok: true, status: job.status, job: { ...job }, queue };
}

/** Refuse completion while any job is unfinished (pending/active/failed). */
export async function finishRun(wikiDir) {
  const queue = await readRunQueue(wikiDir);
  if (!queue) throw new QueueError(QUEUE_CODES.invalidQueue, 'no run queue exists; call plan then next-page');
  const unfinished = queue.jobs
    .filter((job) => job.status !== 'done')
    .map((job) => ({ path: job.path, status: job.status }));
  if (unfinished.length) {
    return {
      ok: false,
      code: QUEUE_CODES.unfinished,
      reason: `${unfinished.length} page(s) unfinished`,
      unfinished,
      queue,
    };
  }
  queue.phase = 'complete';
  await writeRunQueue(wikiDir, queue);
  return { ok: true, code: null, reason: '', unfinished: [], queue };
}
