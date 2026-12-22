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

import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rmdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { dump as dumpYaml } from 'js-yaml';

import { OFFICE_ENGINE_DEFAULTS } from '../config.mjs';
import { OfficeEngineError } from './office-engine.mjs';
import {
  OFFICE_CONVERT_ERROR_CODES,
  OFFICE_MEDIA_EXTENSIONS,
  OFFICE_MEDIA_PREFIXES,
  OfficeConvertError,
  extractOfficeAssets,
  isAllowedMediaName,
  mediaExtensionOf,
} from './office-assets.mjs';

export { OFFICE_CONVERT_ERROR_CODES, OfficeConvertError };

/** Relative output layout under outDir. */
export const OFFICE_CONVERT_OUTPUT = Object.freeze({
  output: 'out.md',
  mediaDir: 'media',
  manifest: 'assets/manifest.yaml',
});

export const ASSET_MANIFEST_VERSION = 1;

/** Targets convertOffice can scan today (the ref grammar is markdown-only). */
export const OFFICE_CONVERT_TARGETS = Object.freeze(['md']);

/** The one markdown image form the scanner resolves: `![alt](media/<name>)` or `![alt](<media/<name>>)`. */
export const MEDIA_REF_GRAMMAR = Object.freeze(/!\[[^\]]*\]\(<?media\/([^)>]+)>?\)/g);

const HEX64 = /^[0-9a-f]{64}$/;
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

const unsupportedRef = () => new OfficeConvertError('manifest-invalid', 'markdown contains an image form the ref scanner cannot resolve', {
  detail: 'unsupported-ref-syntax',
});

/**
 * Remove fenced blocks and inline code spans so refs inside code are not scanned.
 *
 * This is a heuristic, not a full CommonMark parser: escaped backticks are
 * treated as literal text, but indented code blocks are not stripped, so a ref
 * there is counted rather than hidden. That direction is deliberate - the scan
 * may over-count, it never silently drops an image.
 */
export function stripCode(text) {
  const kept = [];
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
      continue;
    }
    kept.push(line);
  }
  // A backtick escaped by an odd backslash run is literal text, not a
  // delimiter: mask it before pairing, restore it afterwards.
  const MASK = '\u0000';
  const masked = kept.join('\n').replace(/(\\+)(`+)/g, (match, slashes, ticks) => (
    slashes.length % 2 === 1 ? `${slashes}${MASK}${ticks.slice(1)}` : match
  ));
  // A code span never crosses a blank line (CommonMark), so a stray backtick
  // cannot swallow a real reference further down the document.
  return masked.replace(/(`+)((?:[^\n]|\n(?!\s*\n))*?)\1/g, '').split(MASK).join('`');
}

/**
 * Scan the non-code body of a markdown document.
 * Returns { counts: Map<name, refs>, totalRefs }. Throws manifest-invalid
 * (detail unsupported-ref-syntax) for any `![` or `<img` form outside the
 * grammar, so no image form is silently ignored.
 */
export function scanMediaRefs(text) {
  const body = stripCode(text);
  const counts = new Map();
  let totalRefs = 0;
  const matchedAt = new Set();
  for (const match of body.matchAll(MEDIA_REF_GRAMMAR)) {
    matchedAt.add(match.index);
    counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
    totalRefs += 1;
  }
  for (let index = body.indexOf('!['); index !== -1; index = body.indexOf('![', index + 2)) {
    if (!matchedAt.has(index)) throw unsupportedRef();
  }
  if (/<img\b/i.test(body)) throw unsupportedRef();
  if (/^\s{0,3}\[[^\]]+\]:\s*<?media\//m.test(body)) throw unsupportedRef();
  return { counts, totalRefs };
}

function buildManifest({ format, target, engineResult, sourceName, sourceSha256, assets, summary }) {
  const provenance = engineResult.provenance ?? {};
  return {
    version: ASSET_MANIFEST_VERSION,
    format,
    target,
    converter: {
      engine: provenance.engine,
      version: provenance.engineVersion,
      argvTemplate: Array.isArray(provenance.argvTemplate) ? provenance.argvTemplate.slice() : [],
    },
    source: { name: sourceName, sha256: sourceSha256 },
    assets: assets.map((asset) => ({
      name: asset.name,
      path: `media/${asset.name}`,
      origin: asset.origin,
      bytes: asset.bytes,
      sha256: asset.sha256,
      status: asset.refs > 0 ? 'referenced' : 'unreferenced',
      refs: asset.refs,
    })),
    summary,
  };
}

function assertManifestRepresentable(manifest) {
  const fail = (why) => {
    throw new OfficeConvertError('manifest-invalid', `asset set is not representable: ${why}`, { detail: 'asset-set' });
  };
  if (manifest.version !== ASSET_MANIFEST_VERSION) fail('version');
  if (!OFFICE_MEDIA_PREFIXES[manifest.format]) fail('format');
  if (!OFFICE_CONVERT_TARGETS.includes(manifest.target)) fail('target');
  if (
    path.basename(manifest.source.name) !== manifest.source.name
    || manifest.source.name.includes('/')
    || manifest.source.name.includes('\\')
    || !HEX64.test(manifest.source.sha256)
  ) fail('source');
  if (!manifest.converter.engine || !manifest.converter.version || !Array.isArray(manifest.converter.argvTemplate)) fail('converter');
  if (manifest.converter.argvTemplate.some((argument) => typeof argument !== 'string' || path.isAbsolute(argument))) fail('converter-argv');
  const names = new Set();
  const lowerNames = new Set();
  for (const asset of manifest.assets) {
    if (names.has(asset.name)) fail(`duplicate ${asset.name}`);
    names.add(asset.name);
    const lower = asset.name.toLowerCase();
    if (lowerNames.has(lower)) fail(`case-duplicate ${asset.name}`);
    lowerNames.add(lower);
    if (!isAllowedMediaName(asset.name)) fail(`name ${asset.name}`);
    if (asset.path !== `media/${asset.name}`) fail(`path ${asset.path}`);
    if (!Number.isInteger(asset.bytes) || asset.bytes < 0) fail(`bytes ${asset.bytes}`);
    if (!HEX64.test(asset.sha256)) fail(`sha256 ${asset.sha256}`);
    if (!Number.isInteger(asset.refs) || asset.refs < 0) fail(`refs ${asset.refs}`);
    if (asset.status !== (asset.refs > 0 ? 'referenced' : 'unreferenced')) fail(`status ${asset.status}`);
  }
  const sortedNames = manifest.assets.map((asset) => asset.name);
  if (sortedNames.join('\n') !== [...sortedNames].sort().join('\n')) fail('sort order');
  const { summary } = manifest;
  if (summary.extracted !== manifest.assets.length) fail('extracted');
  if (summary.referenced !== manifest.assets.filter((asset) => asset.refs > 0).length) fail('referenced');
  if (summary.unreferenced !== summary.extracted - summary.referenced) fail('unreferenced');
  if (summary.totalRefs !== manifest.assets.reduce((total, asset) => total + asset.refs, 0)) fail('totalRefs');
  if (!Number.isInteger(summary.sourceMedia) || summary.sourceMedia < 0) fail('sourceMedia');
  if (!Number.isInteger(summary.engineMedia) || summary.engineMedia < 0) fail('engineMedia');
}

async function collectEngineMedia(engineResult) {
  const records = [];
  for (const asset of engineResult.assets ?? []) {
    if (!OFFICE_MEDIA_EXTENSIONS.includes(mediaExtensionOf(asset.name)) || !isAllowedMediaName(asset.name)) {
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

async function publish(stageDir, outDir) {
  const publishRoot = path.join(stageDir, 'publish');
  const destinations = {
    media: path.join(outDir, OFFICE_CONVERT_OUTPUT.mediaDir),
    assets: path.join(outDir, 'assets'),
    output: path.join(outDir, OFFICE_CONVERT_OUTPUT.output),
  };
  const sources = {
    media: path.join(publishRoot, 'media'),
    assets: path.join(publishRoot, 'assets'),
    output: path.join(publishRoot, OFFICE_CONVERT_OUTPUT.output),
  };
  await assertDestinationsAbsent(outDir);
  const moved = [];
  try {
    for (const key of ['media', 'assets', 'output']) {
      await rename(sources[key], destinations[key]);
      moved.push(destinations[key]);
    }
  } catch (error) {
    for (const destination of moved.reverse()) {
      await rm(destination, { recursive: true, force: true }).catch(() => {});
    }
    if (error instanceof OfficeConvertError || error instanceof OfficeEngineError) throw error;
    throw new OfficeConvertError('output-invalid', 'conversion output could not be published', { detail: 'publish' });
  }
}

async function convertInStaging({ engine, inputPath, format, target, outDir, stageDir, signal, validateOutput }) {
  const sourceMediaDir = path.join(stageDir, 'source-media');
  const engineOutDir = path.join(stageDir, 'engine-out');
  const publishRoot = path.join(stageDir, 'publish');
  const publishMedia = path.join(publishRoot, 'media');
  const publishAssets = path.join(publishRoot, 'assets');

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
  const manifest = buildManifest({
    format,
    target,
    engineResult,
    sourceName: path.basename(inputPath),
    sourceSha256,
    assets,
    summary,
  });
  assertManifestRepresentable(manifest);
  const manifestBytes = Buffer.from(dumpYaml(manifest, { lineWidth: -1, noRefs: true }));

  await mkdir(publishMedia, { recursive: true });
  await mkdir(publishAssets, { recursive: true });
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
  const manifestPath = path.join(publishAssets, 'manifest.yaml');
  const manifestTemp = `${manifestPath}.tmp`;
  try {
    await writeFile(manifestTemp, manifestBytes);
    await rename(manifestTemp, manifestPath);
  } catch {
    throw new OfficeConvertError('output-invalid', 'asset manifest could not be written', { detail: 'manifest-write' });
  }

  await publish(stageDir, outDir);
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
