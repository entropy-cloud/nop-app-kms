// src/health.mjs — runtime readiness probe. Startup fail-fast lives in server.mjs;
// this probe answers the same questions again at request time, because the ingest
// CLI can disappear and the disk can fill after the port is bound.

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

export function probeHealth({
  config,
  startedAt,
  now = Date.now,
  statfs = statfsSync,
  summary = () => emptySummary(),
  workerStatus = () => ({ total: config?.workers?.concurrency ?? 1, busy: 0, paused: false }),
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
    reasons,
  };
}
