// src/packager.mjs — turns one finished workdir into the public result: a
// deterministic ZIP plus a machine-readable manifest.
//
// The manifest lives at `_pipeline/manifest.json` inside the archive (injected
// as an extra entry) and is mirrored byte-for-byte at `<jobDir>/result-manifest.json`.
// The ZIP is written to a sibling temp file and renamed into place, so a result
// is either absent or complete. The public projection carries no filesystem path.

import { createHash } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { SERVICE_NAME, VERSION } from './version.mjs';
import { listArchiveFiles, writeZip } from './zip.mjs';

export const MANIFEST_SCHEMA_VERSION = 1;
export const MANIFEST_ARCHIVE_PATH = '_pipeline/manifest.json';

// The two workdir roots whose regular files are summarized as `assets`.
// `images/assets/` is where PDF-extracted images live; converted documents put
// their media under `media/`. The summary is a subset view of the archived
// files, never a second file list.
export const ASSET_ROOTS = Object.freeze(['media', 'images/assets']);

export class PackagingError extends Error {
  constructor(reason, message, details = {}) {
    super(message);
    this.name = 'PackagingError';
    this.code = 'packaging-failed';
    this.reason = reason;
    this.details = { reason, ...details };
  }
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function discoverWorkdir(outputRoot) {
  let entries;
  try {
    entries = await readdir(outputRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new PackagingError('workdir-missing', `No pipeline workdir under ${outputRoot}`);
    }
    throw error;
  }
  const directories = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  if (directories.length === 0) {
    throw new PackagingError('workdir-missing', `No pipeline workdir under ${outputRoot}`);
  }
  if (directories.length > 1) {
    throw new PackagingError('workdir-ambiguous', `More than one pipeline workdir under ${outputRoot}`, {
      workdirs: directories.sort(),
    });
  }
  return path.join(outputRoot, directories[0]);
}

async function describedFiles(workdir) {
  const files = await listArchiveFiles(workdir);
  const described = [];
  for (const file of files) {
    const bytes = await readFile(file.sourcePath);
    described.push({ path: file.archivePath, size: bytes.length, sha256: sha256(bytes) });
  }
  return described.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

async function countAssets(dir, summary) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await countAssets(full, summary);
    else if (entry.isFile()) {
      summary.count += 1;
      summary.bytes += (await stat(full)).size;
    }
  }
}

// Recursive regular-file count/bytes over the asset roots; a missing root is
// zero. Symlinks are not regular files, so they are not counted.
async function summarizeAssets(workdir) {
  const summary = { count: 0, bytes: 0 };
  for (const relative of ASSET_ROOTS) {
    await countAssets(path.join(workdir, relative), summary);
  }
  return summary;
}

function normalizeConverter(converter) {
  if (converter === null || converter === undefined) return null;
  if (
    typeof converter !== 'object' ||
    typeof converter.engine !== 'string' ||
    converter.engine === '' ||
    /[/\\]/.test(converter.engine) ||
    typeof converter.version !== 'string' ||
    converter.version === '' ||
    /[/\\]/.test(converter.version)
  ) {
    throw new TypeError('packageJob converter must be null or a path-free {engine, version}');
  }
  return { engine: converter.engine, version: converter.version };
}

// Additive manifest fields are optional on disk: a manifest written before
// they existed reads with these documented defaults, so no reader rejects an
// old result (the schema version stays 1 for the same reason).
export function normalizeManifest(manifest) {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return manifest;
  }
  const input = manifest.input ?? {};
  return {
    ...manifest,
    input: {
      ...input,
      format: input.format ?? 'pdf',
      detectedBy: input.detectedBy ?? 'content-type+extension',
    },
    converter: manifest.converter ?? null,
    assets: manifest.assets ?? { count: 0, bytes: 0 },
  };
}

async function writeFileAtomic(filePath, text) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  let handle;
  try {
    handle = await open(tmpPath, 'wx');
    await handle.writeFile(text);
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(tmpPath, filePath);
  } catch (error) {
    await handle?.close().catch(() => {});
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function packageJob({ store, job, config, at, converter = null }) {
  if (!store || typeof store.jobPaths !== 'function') throw new TypeError('packageJob requires the job store');
  if (!job || typeof job !== 'object') throw new TypeError('packageJob requires the claimed job record');
  if (!Number.isFinite(at)) throw new TypeError('packageJob requires a numeric `at` (milliseconds)');

  const paths = await store.jobPaths(job);
  const workdir = await discoverWorkdir(paths.outputRoot);
  const files = await describedFiles(workdir);
  const assets = await summarizeAssets(workdir);
  if (files.some((file) => file.path === MANIFEST_ARCHIVE_PATH)) {
    throw new PackagingError(
      'manifest-collision',
      `The workdir already contains ${MANIFEST_ARCHIVE_PATH}`,
      { path: MANIFEST_ARCHIVE_PATH },
    );
  }

  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    jobId: job.id,
    target: job.options.target,
    input: {
      filename: job.input.filename,
      sha256: job.input.sha256,
      size: job.input.size,
      // Old records read as the original PDF intake, exactly like the job
      // resource projection.
      format: job.input.format ?? 'pdf',
      detectedBy: job.input.detectedBy ?? 'content-type+extension',
    },
    converter: normalizeConverter(converter),
    assets,
    options: {
      until: job.options.until,
      profile: job.options.profile,
      target: job.options.target,
    },
    pipeline: { stages: [...config.pipeline.stages] },
    createdAt: job.createdAt,
    finishedAt: new Date(at).toISOString(),
    files,
    generator: { service: SERVICE_NAME, version: VERSION },
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestSha256 = sha256(Buffer.from(manifestText, 'utf8'));

  const stagingDir = path.join(paths.jobDir, '.manifest');
  const stagedManifest = path.join(stagingDir, 'manifest.json');
  const tmpZip = `${paths.resultPath}.tmp`;
  const filename = `${job.options.target}-${job.id.slice(-8)}.zip`;
  let renamed = false;

  try {
    await mkdir(stagingDir, { recursive: true });
    await writeFile(stagedManifest, manifestText);

    const zip = await writeZip({
      root: workdir,
      outPath: tmpZip,
      extraEntries: [
        { archivePath: MANIFEST_ARCHIVE_PATH, sourcePath: stagedManifest, mtimeMs: at },
      ],
    });
    await rename(tmpZip, paths.resultPath);
    renamed = true;
    await writeFileAtomic(paths.manifestPath, manifestText);

    return {
      workdir,
      zip: { size: zip.bytes, sha256: zip.sha256, filename },
      files: {
        count: files.length,
        bytes: files.reduce((sum, file) => sum + file.size, 0),
      },
      manifest: { path: paths.manifestPath, sha256: manifestSha256 },
    };
  } catch (error) {
    await rm(tmpZip, { force: true }).catch(() => {});
    if (renamed) await rm(paths.resultPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}
