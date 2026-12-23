// src/health.mjs — runtime readiness probe. Startup fail-fast lives in server.mjs;
// this probe answers the same questions again at request time, because the ingest
// CLI can disappear and the disk can fill after the port is bound.
//
// It also projects the startup dependency probe (node, java, nop-cli, mineru and
// the JS packages): the probe is advisory, path-free and never changes readiness
// or the HTTP status. It runs once at startup, so its answer can be stale.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { resolveRepoPath } from './config.mjs';
import { SERVICE_NAME, VERSION } from './version.mjs';

function probeWritable(dataRoot) {
  try {
    mkdirSync(dataRoot, { recursive: true });
    // random suffix: concurrent /health requests must not unlink each other's probe
    const probe = path.join(dataRoot, `.probe-${process.pid}-${randomBytes(4).toString('hex')}`);
    writeFileSync(probe, '');
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function freeBytesOf(dataRoot, statfs) {
  try {
    const stats = statfs(dataRoot);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    // Fail open: a filesystem that cannot report free space is not evidence of a
    // full disk, and the writability probe below is the real storage check.
    return null;
  }
}

export function emptySummary() {
  return Object.freeze({
    queued: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    expired: 0,
    corrupt: 0,
    orphan: 0,
    missingInput: 0,
  });
}

/** The closed dependency status vocabulary, best to worst. */
export const DEPENDENCY_STATUS_KEYS = Object.freeze([
  'ok',
  'missing',
  'version-mismatch',
  'checksum-mismatch',
]);

function emptyDependencyCounts() {
  return { ok: 0, missing: 0, 'version-mismatch': 0, 'checksum-mismatch': 0 };
}

/**
 * Path-free projection of the probe record: names, required flags and the
 * closed status vocabulary only. A record that never ran reads as an empty ok
 * summary; a probe that failed to produce a record is degraded with no items.
 */
export function projectDependencies(record) {
  const counts = emptyDependencyCounts();
  const items = [];
  const entries = Array.isArray(record?.dependencies) ? record.dependencies : [];
  for (const entry of entries) {
    const status = DEPENDENCY_STATUS_KEYS.includes(entry?.status) ? entry.status : 'missing';
    counts[status] += 1;
    items.push({
      name: String(entry?.name ?? 'unknown'),
      required: Boolean(entry?.required),
      status,
    });
  }
  return {
    status: record === null || record === undefined || record.status === 'ok' ? 'ok' : 'degraded',
    counts,
    items,
  };
}

/**
 * Spawn `process.execPath <ingestCli> --doctor --json` once at startup and
 * return its parsed record. The service never imports an ingest module: the CLI
 * is the one contract. A disabled probe returns null; a failed or timed-out
 * probe returns a degraded empty record (never a path or command output).
 *
 * `env` is the caller's environment; server.mjs passes DOC_PIPELINE_FORMATS
 * written from the service format registry.
 */
export function createDependencyProbe({
  config,
  spawnImpl = spawn,
  env = process.env,
  timeoutMs = config?.dependencies?.timeoutMs ?? 10000,
  maxStdoutBytes = 1024 * 1024,
} = {}) {
  return async function probe() {
    if (config?.dependencies?.probe !== true) return null;
    const ingestCli = resolveRepoPath(String(config?.pipeline?.ingestCli ?? ''));
    if (ingestCli === '' || !existsSync(ingestCli)) return null;

    return new Promise((resolve) => {
      let stdout = '';
      let settled = false;
      let timer = null;
      let child;
      const finish = (record) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        resolve(record);
      };
      try {
        child = spawnImpl(process.execPath, [ingestCli, '--doctor', '--json'], {
          env,
          stdio: ['ignore', 'pipe', 'ignore'],
          shell: false,
          windowsHide: true,
        });
      } catch {
        resolve({ status: 'missing', dependencies: [] });
        return;
      }
      timer = setTimeout(() => {
        try {
          child?.kill?.('SIGKILL');
        } catch {
          // already gone
        }
        finish({ status: 'missing', dependencies: [] });
      }, timeoutMs);
      child.stdout?.on('data', (chunk) => {
        if (stdout.length < maxStdoutBytes) stdout += String(chunk);
      });
      child.once('error', () => finish({ status: 'missing', dependencies: [] }));
      child.once('close', () => {
        try {
          const record = JSON.parse(stdout);
          if (record && typeof record === 'object' && Array.isArray(record.dependencies)) {
            finish(record);
            return;
          }
        } catch {
          // not the pinned record: degraded, never fatal
        }
        finish({ status: 'missing', dependencies: [] });
      });
    });
  };
}

export function probeHealth({
  config,
  startedAt,
  now = Date.now,
  statfs = statfsSync,
  summary = () => emptySummary(),
  workerStatus = () => ({ total: config?.workers?.concurrency ?? 1, busy: 0, paused: false }),
  dependencies = () => null,
}) {
  const clock = typeof now === 'function' ? now : () => now;
  const dataRoot = resolveRepoPath(String(config?.storage?.dataRoot ?? 'pipeline-data'));
  const ingestCli = resolveRepoPath(String(config?.pipeline?.ingestCli ?? ''));
  const minFreeBytes = Number(config?.limits?.minFreeBytes ?? 0);
  const counts = summary() ?? emptySummary();
  const workers = workerStatus() ?? {
    total: Number(config?.workers?.concurrency ?? 1),
    busy: 0,
    paused: false,
  };
  const dependencyRecord = typeof dependencies === 'function' ? dependencies() : dependencies;

  const writable = probeWritable(dataRoot);
  const freeBytes = freeBytesOf(dataRoot, statfs);

  const storageOk = writable && (freeBytes === null || freeBytes >= minFreeBytes);
  const pipelineAvailable = ingestCli !== '' && existsSync(ingestCli);

  const reasons = [];
  if (!writable) reasons.push('data-root-unwritable');
  if (freeBytes !== null && freeBytes < minFreeBytes) reasons.push('disk-below-floor');
  if (!pipelineAvailable) reasons.push('pipeline-unavailable');

  return {
    ok: storageOk && pipelineAvailable,
    service: SERVICE_NAME,
    version: VERSION,
    uptimeMs: Math.max(0, Number(clock()) - Number(startedAt)),
    queue: {
      queued: Number(counts.queued ?? 0),
      running: Number(counts.running ?? 0),
      paused: Boolean(workers.paused),
    },
    workers: {
      total: Number(workers.total ?? config?.workers?.concurrency ?? 1),
      busy: Number(workers.busy ?? 0),
    },
    // Corrupt/orphan/missingInput are informational: they never add a reason.
    jobs: {
      succeeded: Number(counts.succeeded ?? 0),
      failed: Number(counts.failed ?? 0),
      cancelled: Number(counts.cancelled ?? 0),
      expired: Number(counts.expired ?? 0),
      corrupt: Number(counts.corrupt ?? 0),
      orphan: Number(counts.orphan ?? 0),
      missingInput: Number(counts.missingInput ?? 0),
    },
    storage: { dataRoot, freeBytes, minFreeBytes, ok: storageOk },
    pipeline: { ingestCli, available: pipelineAvailable },
    auth: { required: Boolean(config?.auth?.required) },
    dependencies: projectDependencies(dependencyRecord),
    reasons,
  };
}
