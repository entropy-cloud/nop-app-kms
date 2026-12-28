// src/files.mjs — the download-record registry for the /f/download/{fileId}
// face (nop-file mirror; docs/analysis/2026-12-26-nopfile-contract-research.md §3).
//
// A record describes a deliverable; it never pins mutable bytes. Each record
// carries a closed `kind` and the owner id, and the download route resolves the
// current bytes through the jobs service at read time:
//   job-input    the validated upload of one job   (paths.inputPath)
//   job-result   the packaged workdir ZIP          (paths.resultPath)
//   job-file     one manifest file of a finished job (workdir + path)
//   job-log      the worker log tail source        (paths.logPath)
//   batch-result the grouped batch ZIP (transient; rebuilt per download)
// Records persist as tiny JSON files under <dataRoot>/files/; a dead owner
// answers not-found at download, never a stale path read.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { errorFor } from './errors.mjs';
import { resolveRepoPath } from './config.mjs';

const KINDS = Object.freeze([
  'job-input',
  'job-result',
  'job-file',
  'job-log',
  'batch-result',
]);

function recordPath(dataRoot, fileId) {
  return path.join(dataRoot, 'files', `${fileId}.json`);
}

function validFileId(fileId) {
  return typeof fileId === 'string' && /^[0-9a-f-]{36}$/.test(fileId);
}

export function createFileRegistry({ dataRoot, now = Date.now } = {}) {
  if (!dataRoot) throw new TypeError('createFileRegistry requires the data root');
  // Resolve once against the repo root: the raw config value is relative
  // ("doc-data"), and a relative mkdir under a stale cwd spins the Node
  // mkdirp loop forever (2026-12-28 cpu-spin incident).
  const root = resolveRepoPath(dataRoot);

  async function put({ kind, ownerId, fileName, mimeType, path: subPath = null, sha256 = null, bizObjName, fieldName }) {
    if (!KINDS.includes(kind)) throw new TypeError(`unknown file record kind: ${kind}`);
    const record = {
      fileId: randomUUID(),
      kind,
      ownerId,
      fileName,
      mimeType,
      path: subPath,
      sha256,
      bizObjName,
      fieldName,
      isPublic: false,
      createdAt: now(),
    };
    const dir = path.join(root, 'files');
    await mkdir(dir, { recursive: true });
    const target = recordPath(root, record.fileId);
    const staging = `${target}.staging-${randomUUID()}`;
    await writeFile(staging, JSON.stringify(record, null, 2));
    await rename(staging, target);
    return record;
  }

  async function get(fileId) {
    if (!validFileId(fileId)) return null;
    try {
      const raw = await readFile(recordPath(root, fileId), 'utf8');
      const record = JSON.parse(raw);
      if (!KINDS.includes(record.kind)) return null;
      return record;
    } catch {
      return null;
    }
  }

  return { put, get };
}

export { KINDS as FILE_RECORD_KINDS };
