// src/core/office-convert.mjs — Office conversion with complete asset extraction.
//
// One entry combines the WI3 engine adapter with the source-side media layer:
// source media is extracted from the OOXML package, the engine converts the
// document, both media sets are reconciled, every markdown image reference is
// resolved against the merged set, and out.md + media/ + assets/manifest.yaml
// are published all-or-nothing into a fresh outDir.
//
// Error contract: OfficeConvertError (closed vocabulary below) or the engine's
// OfficeEngineError unchanged. The markdown ref scan covers md only; an shtml
// consumer reopens the target enum with its own scan.

import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rmdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { OFFICE_ENGINE_DEFAULTS } from '../config.mjs';
import { OfficeEngineError } from './office-engine.mjs';
import {
  CONVERT_TARGETS,
  IMAGE_REF_GRAMMAR,
  MANIFEST_VERSION,
  MEDIA_EXTENSIONS,
  OFFICE_MEDIA_PREFIXES,
  OfficeConvertError,
  isAllowedMediaName,
  mediaExtensionOf,
  publishAtomically,
  scanImageRefs,
  stripCode,
  writeManifest,
} from './office-manifest.mjs';
import { extractOfficeAssets } from './office-assets.mjs';

export { OFFICE_CONVERT_ERROR_CODES, OfficeConvertError } from './office-manifest.mjs';
export { stripCode };

/** Relative output layout under outDir. */
export const OFFICE_CONVERT_OUTPUT = Object.freeze({
  output: 'out.md',
  mediaDir: 'media',
  manifest: 'assets/manifest.yaml',
});

export const ASSET_MANIFEST_VERSION = MANIFEST_VERSION;

/** Targets convertOffice can scan today (the ref grammar is markdown-only). */
export const OFFICE_CONVERT_TARGETS = CONVERT_TARGETS.ooxml;

/** The one markdown image form the scanner resolves: `![alt](media/<name>)` or `![alt](<media/<name>>)`. */
export const MEDIA_REF_GRAMMAR = IMAGE_REF_GRAMMAR;

const STAGING_PREFIX = '.office-convert-';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function pathExists(target) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

// The engine validates the same way before copying; convertOffice needs the
// size ceiling before it reads the whole container into memory.
async function validateInput({ inputPath, format, maxInputBytes }) {
  if (typeof inputPath !== 'string' || inputPath === '') {
    throw new OfficeEngineError('input-invalid', 'input path is required', { detail: 'missing' });
  }
  let info;
  try {
    info = await lstat(inputPath);
  } catch {
    throw new OfficeEngineError('input-invalid', 'input file does not exist', { detail: 'missing' });
  }
  if (info.isSymbolicLink()) {
    throw new OfficeEngineError('input-invalid', 'input must not be a symlink', { detail: 'symlink' });
  }
  if (!info.isFile()) {
    throw new OfficeEngineError('input-invalid', 'input must be a regular file', { detail: 'not-a-file' });
  }
  if (info.size < 1) {
    throw new OfficeEngineError('input-invalid', 'input file is empty', { detail: 'empty' });
  }
  if (info.size > maxInputBytes) {
    throw new OfficeEngineError('input-invalid', `input exceeds ${maxInputBytes} bytes`, { detail: 'too-large' });
  }
  const extension = path.extname(inputPath).slice(1).toLowerCase();
  if (extension !== format) {
    throw new OfficeEngineError('input-invalid', `input extension .${extension} does not match format ${format}`, { detail: 'extension' });
  }
}

function resolveMaxInputBytes(engine, maxInputBytes) {
  if (Number.isInteger(maxInputBytes) && maxInputBytes > 0) return maxInputBytes;
  if (Number.isInteger(engine?.maxInputBytes) && engine.maxInputBytes > 0) return engine.maxInputBytes;
  return OFFICE_ENGINE_DEFAULTS['max-input-bytes'];
}

/**
 * Scan the non-code body of a markdown document.
 * Returns { counts: Map<name, refs>, totalRefs }. Throws manifest-invalid
 * (detail unsupported-ref-syntax) for any `![` or `<img` form outside the
 * grammar, so no image form is silently ignored.
 */
export function scanMediaRefs(text) {
  const { refs, unsupported } = scanImageRefs(text);
  if (unsupported.length > 0) {
    throw new OfficeConvertError('manifest-invalid', 'markdown contains an image form the ref scanner cannot resolve', {
      detail: 'unsupported-ref-syntax',
    });
  }
  let totalRefs = 0;
  for (const count of refs.values()) totalRefs += count;
  return { counts: refs, totalRefs };
}

async function collectEngineMedia(engineResult) {
  const records = [];
  for (const asset of engineResult.assets ?? []) {
    if (!MEDIA_EXTENSIONS.includes(mediaExtensionOf(asset.name)) || !isAllowedMediaName(asset.name)) {
      throw new OfficeConvertError('manifest-invalid', `engine media ${asset.name} is not a representable image`, {
        detail: 'engine-media-extension',
      });
    }
    records.push({
      name: asset.name,
      origin: `engine:${asset.name}`,
      bytes: asset.bytes,
      sha256: asset.sha256,
      file: path.join(engineResult.assetsDir, asset.name),
    });
  }
  return records;
}

async function assertDestinationsAbsent(outDir) {
  for (const [relative, detail] of [
    [OFFICE_CONVERT_OUTPUT.output, 'output-destination'],
    [OFFICE_CONVERT_OUTPUT.mediaDir, 'asset-destination'],
    ['assets', 'manifest-destination'],
  ]) {
    if (await pathExists(path.join(outDir, relative))) {
      throw new OfficeConvertError('output-invalid', `destination already exists: ${relative}`, { detail });
    }
  }
}

async function convertInStaging({ engine, inputPath, format, target, outDir, stageDir, signal, validateOutput }) {
  const sourceMediaDir = path.join(stageDir, 'source-media');
  const engineOutDir = path.join(stageDir, 'engine-out');
  const publishRoot = path.join(stageDir, 'publish');
  const publishMedia = path.join(publishRoot, 'media');

  let sourceBytes;
  try {
    sourceBytes = await readFile(inputPath);
  } catch {
    throw new OfficeEngineError('input-invalid', 'input file could not be read', { detail: 'unreadable' });
  }
  const sourceSha256 = sha256(sourceBytes);
  const sourceResult = await extractOfficeAssets({ sourcePath: inputPath, format, stagingDir: sourceMediaDir });
  const engineResult = await engine.convert({
    inputPath,
    format,
    target,
    outDir: engineOutDir,
    signal,
    validateOutput,
  });
  const engineMedia = await collectEngineMedia(engineResult);

  // Merge policy: source-only keeps the archive origin; engine-only is
  // `engine:<name>`; equal hash is one asset with the archive origin; a
  // different hash for the same name is a conflict, never a silent pick.
  const merged = new Map();
  for (const asset of sourceResult.assets) {
    merged.set(asset.name, { ...asset, file: path.join(sourceMediaDir, asset.name) });
  }
  for (const asset of engineMedia) {
    const existing = merged.get(asset.name);
    if (!existing) {
      merged.set(asset.name, asset);
      continue;
    }
    if (existing.sha256 !== asset.sha256) {
      throw new OfficeConvertError('asset-conflict', `source and engine media differ for ${asset.name}`, {
        detail: { conflict: [asset.name] },
      });
    }
  }
  const mergedAssets = [...merged.values()].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  const outputText = await readFile(engineResult.outputPath, 'utf8');
  const { counts, totalRefs } = scanMediaRefs(outputText);
  const missing = [...counts.keys()].filter((name) => !merged.has(name)).sort();
  if (missing.length > 0) {
    throw new OfficeConvertError('asset-missing', 'markdown references media that was not extracted', { detail: { missing } });
  }

  const assets = mergedAssets.map((asset) => ({ ...asset, refs: counts.get(asset.name) ?? 0 }));
  const summary = {
    sourceMedia: sourceResult.sourceMedia,
    engineMedia: engineMedia.length,
    extracted: assets.length,
    referenced: assets.filter((asset) => asset.refs > 0).length,
    unreferenced: assets.filter((asset) => asset.refs === 0).length,
    totalRefs,
  };
  const provenance = engineResult.provenance ?? {};
  const manifestPath = await writeManifest({
    outDir: publishRoot,
    format,
    target,
    converter: {
      engine: provenance.engine,
      version: provenance.engineVersion,
      argvTemplate: provenance.argvTemplate,
    },
    source: { name: path.basename(inputPath), sha256: sourceSha256 },
    assets,
    summary,
  });
  const manifestBytes = await readFile(manifestPath);

  await mkdir(publishMedia, { recursive: true });
  for (const asset of assets) {
    try {
      await rename(asset.file, path.join(publishMedia, asset.name));
    } catch {
      throw new OfficeConvertError('output-invalid', 'media asset could not be staged for publishing', { detail: 'staging-move' });
    }
  }
  try {
    await rename(engineResult.outputPath, path.join(publishRoot, OFFICE_CONVERT_OUTPUT.output));
  } catch {
    throw new OfficeConvertError('output-invalid', 'converted markdown could not be staged for publishing', { detail: 'staging-move' });
  }
  await publishAtomically({
    stagingDir: publishRoot,
    outDir,
    entries: [
      { stagingName: OFFICE_CONVERT_OUTPUT.mediaDir, finalName: OFFICE_CONVERT_OUTPUT.mediaDir, kind: 'dir' },
      { stagingName: 'assets', finalName: 'assets', kind: 'dir' },
      { stagingName: OFFICE_CONVERT_OUTPUT.output, finalName: OFFICE_CONVERT_OUTPUT.output, kind: 'file' },
    ],
  });
  return { assets, summary, manifestBytes, engineResult, sourceSha256 };
}

/**
 * Convert one OOXML document and publish its markdown, media and asset manifest.
 *
 * Resolves to { outputPath, mediaDir, manifestPath, assets, summary, provenance }
 * with every path absolute under outDir. `maxInputBytes` is optional: it should
 * carry the resolved engines.office limit when the engine was configured with a
 * non-default one.
 */
export async function convertOffice({
  engine,
  inputPath,
  format,
  target = 'md',
  outDir,
  signal,
  validateOutput,
  maxInputBytes,
} = {}) {
  if (!OFFICE_CONVERT_TARGETS.includes(target)) {
    throw new OfficeConvertError('output-invalid', `target ${String(target)} is not supported by convertOffice`, { detail: 'target' });
  }
  if (!OFFICE_MEDIA_PREFIXES[format]) {
    throw new OfficeConvertError('manifest-invalid', `unsupported OOXML format ${String(format)}`, { detail: 'format' });
  }
  if (typeof outDir !== 'string' || outDir === '') {
    throw new OfficeConvertError('output-invalid', 'outDir is required', { detail: 'out-dir' });
  }
  outDir = path.resolve(outDir);
  await validateInput({ inputPath, format, maxInputBytes: resolveMaxInputBytes(engine, maxInputBytes) });

  const outDirExisted = await pathExists(outDir);
  try {
    await mkdir(outDir, { recursive: true });
  } catch {
    throw new OfficeConvertError('output-invalid', 'cannot create the output directory', { detail: 'out-dir' });
  }
  await assertDestinationsAbsent(outDir);

  let stageDir;
  try {
    stageDir = await mkdtemp(path.join(outDir, STAGING_PREFIX));
  } catch {
    throw new OfficeConvertError('output-invalid', 'cannot create the staging directory', { detail: 'out-dir' });
  }

  let completed = false;
  try {
    const staged = await convertInStaging({ engine, inputPath, format, target, outDir, stageDir, signal, validateOutput });
    const manifestSha256 = sha256(staged.manifestBytes);
    const provenance = staged.engineResult.provenance ?? {};
    completed = true;
    return {
      outputPath: path.join(outDir, OFFICE_CONVERT_OUTPUT.output),
      mediaDir: path.join(outDir, OFFICE_CONVERT_OUTPUT.mediaDir),
      manifestPath: path.join(outDir, OFFICE_CONVERT_OUTPUT.manifest),
      assets: staged.assets.map(({ name, origin, bytes, sha256: hash, refs }) => ({ name, origin, bytes, sha256: hash, refs })),
      summary: staged.summary,
      provenance: {
        engine: provenance.engine,
        engineVersion: provenance.engineVersion,
        format,
        target,
        argvTemplate: Array.isArray(provenance.argvTemplate) ? provenance.argvTemplate.slice() : [],
        sourceSha256: staged.sourceSha256,
        manifestSha256,
      },
    };
  } finally {
    try {
      await rm(stageDir, { recursive: true, force: true });
    } catch {
      if (completed) {
        throw new OfficeConvertError('output-invalid', 'staging directory could not be removed', { detail: 'cleanup' });
      }
    }
    if (!completed && !outDirExisted) {
      await rmdir(outDir).catch(() => {});
    }
  }
}
