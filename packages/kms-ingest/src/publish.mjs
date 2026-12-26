// src/publish.mjs — opt-in publication of a succeeded workdir into the analyzed
// corpus plus the optional retrieval-index handoff.
//
// The record is the only report: `result.published` carries a closed, path-free
// summary, while raw filesystem errors and the index stderr tail go to the log
// with the job id. The copy is always a copy (the job keeps its workdir so the
// result/files routes stay valid), it never overwrites an existing target, and
// an index failure never changes the copy outcome.
//
// All filesystem and child-process I/O happens OUTSIDE the store mutex: the
// store is read once for the observed record and written once at the end by a
// compare-and-set mutator.

import { spawn } from 'node:child_process';
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { REPO_ROOT, resolveRepoPath } from './config.mjs';
import { TARGET_RE } from './job.mjs';

const INDEX_TAIL_BYTES = 4096;
const TARGET_MAX = 64;

// Module-level per-job publication mutex. The service path serializes through
// createPublisher's own per-job lock; raw publishJob callers (tests, the
// CLI seam) get the same guarantee here so a loser that loses the copy race
// can never CAS-write `failed` over a winner's `succeeded` record.
const publishLocks = new Map();

async function withPublishLock(id, fn) {
  const previous = publishLocks.get(id) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.then(
    () => {},
    () => {},
  );
  publishLocks.set(id, tail);
  void tail.finally(() => {
    if (publishLocks.get(id) === tail) publishLocks.delete(id);
  });
  return run;
}

// Service credentials are never inherited by a child the service spawns.
const SECRET_ENV_NAMES = Object.freeze([
  'PDF_PIPELINE_TOKEN',
  'PDF_PIPELINE_TOKEN_PREVIOUS',
  'PDF_PIPELINE_CALLBACK_SECRET',
]);

// A state-table refusal (the route maps it to 409) or a lost compare-and-set.
// Never a copy failure: those are recorded on the job, not thrown.
export class PublicationError extends Error {
  constructor(reason, message, details = {}) {
    super(message);
    this.name = 'PublicationError';
    this.code = 'publication-conflict';
    this.reason = reason;
    this.details = { reason, ...details };
  }
}

function clockOf(now) {
  return typeof now === 'function' ? now : () => now;
}

function skippedIndex() {
  return { status: 'skipped', exitCode: null, durationMs: 0, error: null };
}

// Suffix candidates reserve room for the whole suffix, so a long target never
// produces a candidate that TARGET_RE would reject after the copy.
export function suffixTargets(base, id8) {
  const candidates = [];
  for (const suffix of [`-${id8}`, `-${id8}-1`, `-${id8}-2`, `-${id8}-3`]) {
    const trimmed = base.slice(0, Math.max(1, TARGET_MAX - suffix.length));
    const candidate = `${trimmed}${suffix}`;
    if (TARGET_RE.test(candidate)) candidates.push(candidate);
  }
  return candidates;
}

// Atomic reservation of ONE candidate: an exclusive mkdir is the compare-and-swap.
// There is no `pathExists` → `rename` window any more, and the suffix candidates are
// reserved in declared order. POSIX directory `rename` onto an EMPTY directory would
// silently replace it; exclusive mkdir makes a concurrent empty target an EEXIST.
// Returns null when every candidate is already owned by another publisher.
async function reserveTarget(analyzedRoot, candidates) {
  for (const candidate of candidates) {
    const destination = path.join(analyzedRoot, candidate);
    try {
      await mkdir(destination);
      return { target: candidate, destination };
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
  }
  return null;
}

// The destination directory is reserved atomically, then the workdir is copied INTO it.
// On any failure only this call's own reservation is removed; a foreign target (empty
// or not) is never touched. `onConflict: fail|suffix` and the path-free error
// enumeration (`target-exists` / `copy-failed`) are unchanged.
async function copyToCorpus({ source, analyzedRoot, target, onConflict, id8 }) {
  const candidates =
    onConflict === 'suffix' ? [target, ...suffixTargets(target, id8)] : [target];
  let reserved = null;
  let published = false;
  try {
    await mkdir(analyzedRoot, { recursive: true });
    reserved = await reserveTarget(analyzedRoot, candidates);
    if (reserved === null) return { ok: false, target, error: 'target-exists' };
    const { target: finalTarget, destination } = reserved;
    try {
      // The reserved directory is empty and owned by this call; force:false keeps
      // an unexpected same-name file from being silently overwritten.
      await cp(source, destination, { recursive: true, force: false });
    } catch (error) {
      if (error.code === 'EEXIST' || error.code === 'ENOTEMPTY') {
        return { ok: false, target: finalTarget, error: 'target-exists' };
      }
      return { ok: false, target: finalTarget, error: 'copy-failed', cause: error };
    }
    published = true;
    return { ok: true, target: finalTarget, destination };
  } catch (error) {
    if (error.code === 'EEXIST') return { ok: false, target, error: 'target-exists' };
    return { ok: false, target, error: 'copy-failed', cause: error };
  } finally {
    // A failed reservation leaves a directory that did not exist before this call;
    // a successful one is the published corpus target and must survive.
    if (reserved !== null && !published) {
      await rm(reserved.destination, { recursive: true, force: true }).catch(() => {});
    }
  }
}

function substitute(argv, values) {
  return argv.map((element) => {
    let out = String(element);
    for (const [token, value] of Object.entries(values)) {
      out = out.split(`{${token}}`).join(value);
    }
    return out;
  });
}

function indexEnv(config) {
  const env = { ...process.env };
  for (const name of SECRET_ENV_NAMES) delete env[name];
  const callbackSecret = config?.callbacks?.secretEnv;
  if (typeof callbackSecret === 'string') delete env[callbackSecret];
  return env;
}

// Runs the configured index command: argv tokens substituted, secrets stripped,
// bounded by `timeoutMs`, SIGKILL on expiry, at most 4 KiB of output tail kept
// for the log (never for the record).
async function runIndexHandoff({
  config,
  target,
  analyzedRoot,
  analyzedPath,
  timeoutMs,
  spawnImpl,
  log,
  jobId,
  clock,
}) {
  const index = config.publish.index;
  const argv = substitute(index.command, {
    target,
    repoRoot: REPO_ROOT,
    analyzedRoot,
    analyzedPath,
  });
  const startedAt = clock();
  let child;
  try {
    child = spawnImpl(argv[0], argv.slice(1), {
      cwd: REPO_ROOT,
      env: indexEnv(config),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    log?.warn?.({ event: 'publish.index-spawn-failed', id: jobId, message: error.message });
    return {
      status: 'failed',
      exitCode: null,
      durationMs: Math.max(0, clock() - startedAt),
      error: 'index-spawn-failed',
    };
  }

  let tail = '';
  const collect = (chunk) => {
    tail = `${tail}${chunk.toString()}`.slice(-INDEX_TAIL_BYTES);
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);

  let timedOut = false;
  let spawnError = null;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone; close settles the run.
    }
  }, Math.max(1, timeoutMs));

  const { code } = await new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    child.once('error', (error) => {
      spawnError = error;
      settle({ code: null, signal: null });
    });
    child.once('close', (code, signal) => settle({ code, signal }));
  });

  clearTimeout(timer);
  const durationMs = Math.max(0, clock() - startedAt);

  if (tail !== '') {
    log?.warn?.({ event: 'publish.index-output', id: jobId, tail });
  }
  if (timedOut) {
    log?.error?.({ event: 'publish.index-timeout', id: jobId, timeoutMs });
    return { status: 'failed', exitCode: null, durationMs, error: 'index-timeout' };
  }
  if (spawnError) {
    log?.warn?.({ event: 'publish.index-spawn-failed', id: jobId, message: spawnError.message });
    return { status: 'failed', exitCode: null, durationMs, error: 'index-spawn-failed' };
  }
  if (code === 0) return { status: 'succeeded', exitCode: 0, durationMs, error: null };
  log?.warn?.({ event: 'publish.index-failed', id: jobId, exitCode: code });
  return {
    status: 'failed',
    exitCode: Number.isInteger(code) ? code : null,
    durationMs,
    error: 'index-failed',
  };
}

// `format` names the published document's intake format, so one publication
// record is self-describing for PDF and Office targets alike. It is additive:
// an old record without it projects as `pdf`.
function publicationResult({ status, target, at, format, index, error }) {
  return { status, target, at, format, index, error };
}

function observedOf(record) {
  const published = record?.result?.published ?? null;
  return {
    target: published?.target ?? null,
    status: published?.status ?? null,
    indexStatus: published?.index?.status ?? null,
  };
}

function sameObserved(a, b) {
  return a.target === b.target && a.status === b.status && a.indexStatus === b.indexStatus;
}

// The single record write. The mutator compare-and-sets the observed publication
// so a concurrent writer that landed first is never clobbered.
async function writePublished({ store, jobId, observed, published }) {
  return store.update(jobId, (draft) => {
    if (!sameObserved(observedOf(draft), observed)) {
      throw new PublicationError(
        'publication-changed',
        'The publication changed while this one was running',
        { id: jobId },
      );
    }
    draft.result = { ...draft.result, published };
    return draft;
  });
}

// Full publication of one succeeded record: copy (conflict policy), then the
// index handoff, then one compare-and-set write. Returns the updated record
// clone; a disabled publication returns the record unchanged.
export async function publishJob({
  store,
  job,
  config,
  log,
  now = Date.now,
  spawnImpl = spawn,
  indexTimeoutMs = null,
} = {}) {
  if (!store) throw new TypeError('publishJob requires the job store');
  if (!job || typeof job !== 'object') throw new TypeError('publishJob requires a job record');
  const publish = config?.publish;
  if (!publish?.enabled) return job;
  if (job.status !== 'succeeded' || job.result === null) return job;

  const clock = clockOf(now);
  const paths = await store.jobPaths(job);
  const source = path.join(paths.jobDir, 'work', job.result.workdir);
  const analyzedRoot = resolveRepoPath(publish.analyzedRoot);
  const id8 = job.id.slice(-8);
  const observed = observedOf(job);
  const at = new Date(clock()).toISOString();
  const format = job.input.format ?? 'pdf';

  return withPublishLock(job.id, async () => {
    const copied = await copyToCorpus({
      source,
      analyzedRoot,
      target: job.options.target,
      onConflict: publish.onConflict,
      id8,
    });

    if (!copied.ok) {
      log?.warn?.({
        event: 'publish.copy-failed',
        id: job.id,
        target: copied.target,
        error: copied.error,
        message: copied.cause?.message ?? null,
        code: copied.cause?.code ?? null,
      });
      return writePublished({
        store,
        jobId: job.id,
        observed,
        published: publicationResult({
          status: 'failed',
          target: copied.target,
          at,
          format,
          index: skippedIndex(),
          error: copied.error,
        }),
      });
    }

    let index = skippedIndex();
    if (publish.index?.enabled) {
      const timeoutMs = Math.min(
        publish.index.timeoutMs,
        indexTimeoutMs === null ? publish.index.timeoutMs : indexTimeoutMs,
      );
      index = await runIndexHandoff({
        config,
        target: copied.target,
        analyzedRoot,
        analyzedPath: copied.destination,
        timeoutMs,
        spawnImpl,
        log,
        jobId: job.id,
        clock,
      });
    }

    return writePublished({
      store,
      jobId: job.id,
      observed,
      published: publicationResult({
        status: 'succeeded',
        target: copied.target,
        at,
        format,
        index,
        error: null,
      }),
    });
  });
}

// One publisher per server: a per-job promise-chain mutex serializes every
// publication of one job, so the state table is re-applied inside the lock and
// two concurrent requests never copy twice.
export function createPublisher({ store, config, log, now = Date.now, spawnImpl = spawn } = {}) {
  if (!store) throw new TypeError('createPublisher requires the job store');
  const clock = clockOf(now);
  const locks = new Map();

  function withJobLock(id, fn) {
    const previous = locks.get(id) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.then(
      () => {},
      () => {},
    );
    locks.set(id, tail);
    void tail.finally(() => {
      if (locks.get(id) === tail) locks.delete(id);
    });
    return run;
  }

  function routeTimeout() {
    const index = config?.publish?.index;
    if (!index) return null;
    return Math.min(index.timeoutMs, index.routeTimeoutMs);
  }

  function requireSucceeded(record, id) {
    if (!record) throw new PublicationError('not-found', `Job not found: ${id}`, { id });
    if (record.status !== 'succeeded' || record.result === null) {
      throw new PublicationError('job-not-succeeded', 'Job has no packaged result to publish', {
        id,
        status: record.status,
      });
    }
  }

  function requireIndexEnabled() {
    if (!config?.publish?.index?.enabled) {
      throw new PublicationError('index-disabled', 'The retrieval index handoff is disabled');
    }
  }

  // Index-only repair for the recorded target: no copy, target/status untouched.
  async function indexOnlyInner(record, { route }) {
    requireSucceeded(record, record?.id);
    const published = record.result.published;
    if (published === null || published.status !== 'succeeded') {
      throw new PublicationError('not-published', 'Job has no successful publication to repair', {
        id: record.id,
      });
    }
    if (published.index.status === 'succeeded') {
      throw new PublicationError('already-published', 'Publication and index already succeeded', {
        id: record.id,
      });
    }
    requireIndexEnabled();

    const analyzedRoot = resolveRepoPath(config.publish.analyzedRoot);
    const analyzedPath = path.join(analyzedRoot, published.target);
    const index = await runIndexHandoff({
      config,
      target: published.target,
      analyzedRoot,
      analyzedPath,
      timeoutMs: route ? routeTimeout() : config.publish.index.timeoutMs,
      spawnImpl,
      log,
      jobId: record.id,
      clock,
    });

    const observed = observedOf(record);
    return store.update(record.id, (draft) => {
      if (!sameObserved(observedOf(draft), observed)) {
        throw new PublicationError(
          'publication-changed',
          'The publication changed while this one was running',
          { id: record.id },
        );
      }
      draft.result = {
        ...draft.result,
        published: { ...draft.result.published, index },
      };
      return draft;
    });
  }

  // The state table, re-applied inside the mutex before any copy:
  //   published null/failed            -> full publication
  //   succeeded + index succeeded     -> already-published
  //   succeeded + index skipped/failed + index enabled -> index-only
  //   succeeded + index disabled      -> index-disabled
  async function publish(job, { route = false } = {}) {
    return withJobLock(job.id, async () => {
      const current = await store.get(job.id);
      requireSucceeded(current, job.id);
      const published = current.result.published;
      if (published !== null && published.status === 'succeeded') {
        if (published.index.status === 'succeeded') {
          throw new PublicationError('already-published', 'Job is already published', {
            id: job.id,
          });
        }
        requireIndexEnabled();
        return indexOnlyInner(current, { route });
      }
      return publishJob({
        store,
        job: current,
        config,
        log,
        now,
        spawnImpl,
        indexTimeoutMs: route ? routeTimeout() : null,
      });
    });
  }

  async function publishIndexOnly(job, { route = false } = {}) {
    return withJobLock(job.id, async () => {
      const current = await store.get(job.id);
      return indexOnlyInner(current, { route });
    });
  }

  return { publish, publishIndexOnly };
}
