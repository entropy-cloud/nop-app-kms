// src/core/legacy-convert.mjs — legacy/ODF/RTF conversion through JS parsers.
//
// convertLegacy is the JS-library counterpart of convertOffice: it validates one
// input, runs the shared archive pre-scan, parses it through the worker-isolated
// adapter (legacy-worker.mjs + legacy-adapters.mjs), extracts ODF `Pictures/`
// media, scans the produced markdown, and publishes out.md + media/ +
// assets/manifest.yaml all-or-nothing with the same version-1 manifest the OOXML
// path uses (office-manifest.mjs owns that schema).
//
// Error contract: LegacyConvertError with the closed vocabulary below. Legacy
// conversion deliberately does not reuse the engine's OfficeEngineError.
//
// `signal` is checked before parsing and before publishing. The parse itself runs
// in a worker thread with a heap limit and a timeout, so a hung parser is
// terminated instead of blocking the process; an aborted signal surfaces as its
// own AbortError (Node's signal.reason) at the next check, never as a
// half-published output.
//
// Code -> raiser:
//   unsupported-format  dispatch with no library / a format outside the legacy set
//   parse-failed        the library throws
//   empty-output        the adapter produced no text
//   timeout             the parse worker exceeded engines.office.timeout-ms
//   memory-limit        the parse worker exhausted its heap limit
//   asset-unsafe        an ODF Pictures entry has an unsafe name or duplicates another case-insensitively
//   asset-too-large     an ODF Pictures entry exceeds the shared ZIP caps
//   archive-invalid     the ODF container is not a readable ZIP (or the pre-scan refused it)
//   asset-missing       markdown references media that was not extracted
//   manifest-invalid    the manifest shape (or an unresolvable image reference) is invalid
//   output-invalid      publish, target, outDir or a pre-existing destination
//   input-invalid       input checks (regular file, not a symlink, extension, size)

import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rmdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { OFFICE_ENGINE_DEFAULTS } from '../config.mjs';
import { adapterInfo } from './legacy-adapters.mjs';
import { LegacyWorkerError, parseLegacyInWorker } from './legacy-worker.mjs';
import {
  CONVERT_TARGETS,
  FORMATS,
  MEDIA_EXTENSIONS,
  OFFICE_MEDIA_PREFIXES,
  publishAtomically,
  scanImageRefs,
  writeManifest,
} from './office-manifest.mjs';
import {
  SecurityError,
  assertNoEntityParts,
  inspectArchiveCached,
  macroRecord,
} from './office-security.mjs';
import { ZipError, openZip } from './zip-reader.mjs';

/** The closed legacy format set (everything in FORMATS that is not OOXML). */
export const LEGACY_FORMATS = Object.freeze(['doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf']);

/** Closed conversion error vocabulary. */
export const LEGACY_CONVERT_ERROR_CODES = Object.freeze([
  'unsupported-format',
  'parse-failed',
  'empty-output',
  'asset-unsafe',
  'asset-too-large',
  'archive-invalid',
  'asset-missing',
  'manifest-invalid',
  'output-invalid',
  'input-invalid',
]);

/**
 * Codes the worker path adds. The base array stays the in-process refusal set;
 * the full legacy vocabulary is their union (LEGACY_ERROR_CODES).
 */
export const LEGACY_WORKER_ERROR_CODES = Object.freeze(['timeout', 'memory-limit']);
export const LEGACY_ERROR_CODES = Object.freeze([...LEGACY_CONVERT_ERROR_CODES, ...LEGACY_WORKER_ERROR_CODES]);

export class LegacyConvertError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'LegacyConvertError';
    this.code = code;
    if (extra.detail !== undefined) this.detail = extra.detail;
  }
}

/** Relative output layout under outDir (same contract as the OOXML entry). */
export const LEGACY_CONVERT_OUTPUT = Object.freeze({
  output: 'out.md',
  mediaDir: 'media',
  manifest: 'assets/manifest.yaml',
});

const STAGING_PREFIX = '.legacy-convert-';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function mapLegacyZipError(error) {
  if (!(error instanceof ZipError)) return error;
  if (error.code === 'zip-too-large') {
    return new LegacyConvertError('asset-too-large', error.message, { detail: error.detail ?? 'zip' });
  }
  return new LegacyConvertError('archive-invalid', error.message, { detail: error.detail ?? 'zip-invalid' });
}

// The pre-scan's internal codes at this boundary: the ZIP cap is the asset cap,
// everything else is one archive-invalid whose detail names the guard.
function mapSecurityError(error) {
  if (!(error instanceof SecurityError)) return error;
  if (error.code === 'zip-too-large') {
    return new LegacyConvertError('asset-too-large', error.message, { detail: error.detail ?? 'zip' });
  }
  const detail = error.code === 'zip-invalid'
    ? (error.detail ?? 'zip-invalid')
    : error.code === 'xml-entity-unsupported' ? 'xml-entity' : 'archive-nested';
  return new LegacyConvertError('archive-invalid', error.message, { detail });
}

async function pathExists(target) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function resolveMaxInputBytes(maxInputBytes) {
  if (Number.isInteger(maxInputBytes) && maxInputBytes > 0) return maxInputBytes;
  return OFFICE_ENGINE_DEFAULTS['max-input-bytes'];
}

async function validateInput({ inputPath, format, maxInputBytes }) {
  if (typeof inputPath !== 'string' || inputPath === '') {
    throw new LegacyConvertError('input-invalid', 'input path is required', { detail: 'missing' });
  }
  let info;
  try {
    info = await lstat(inputPath);
  } catch {
    throw new LegacyConvertError('input-invalid', 'input file does not exist', { detail: 'missing' });
  }
  if (info.isSymbolicLink()) {
    throw new LegacyConvertError('input-invalid', 'input must not be a symlink', { detail: 'symlink' });
  }
  if (!info.isFile()) {
    throw new LegacyConvertError('input-invalid', 'input must be a regular file', { detail: 'not-a-file' });
  }
  if (info.size < 1) {
    throw new LegacyConvertError('input-invalid', 'input file is empty', { detail: 'empty' });
  }
  if (info.size > maxInputBytes) {
    throw new LegacyConvertError('input-invalid', `input exceeds ${maxInputBytes} bytes`, { detail: 'too-large' });
  }
  const extension = path.extname(inputPath).slice(1).toLowerCase();
  if (extension !== format) {
    throw new LegacyConvertError('input-invalid', `input extension .${extension} does not match format ${format}`, { detail: 'extension' });
  }
}

async function assertDestinationsAbsent(outDir) {
  for (const [relative, detail] of [
    [LEGACY_CONVERT_OUTPUT.output, 'output-destination'],
    [LEGACY_CONVERT_OUTPUT.mediaDir, 'asset-destination'],
    ['assets', 'manifest-destination'],
  ]) {
    if (await pathExists(path.join(outDir, relative))) {
      throw new LegacyConvertError('output-invalid', `destination already exists: ${relative}`, { detail });
    }
  }
}

async function writeStaged(destination, bytes) {
  const temp = path.join(path.dirname(destination), `.${path.basename(destination)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, destination);
  } catch {
    await rm(temp, { force: true }).catch(() => {});
    throw new LegacyConvertError('output-invalid', 'media asset could not be staged', { detail: 'staging-write' });
  }
}

const isSingleSegment = (name) => typeof name === 'string'
  && name !== ''
  && name !== '.'
  && name !== '..'
  && !name.includes('\0')
  && !name.includes('/')
  && !name.includes('\\')
  && path.basename(name) === name;

/**
 * Extract the ODF `Pictures/` media part of one container.
 *
 * Accepted entries become `{ name, origin, bytes, sha256 }` sorted by name; a
 * non-media entry (for example `.svm` or `.bin`) is skipped and counted, never
 * published. Returns `{ assets, sourceMedia, skippedAssets }`.
 */
async function extractOdfPictures({ bytes, format, stagingDir }) {
  const prefix = OFFICE_MEDIA_PREFIXES[format];
  if (!prefix) return { assets: [], sourceMedia: 0, skippedAssets: 0 };
  let zip;
  try {
    zip = openZip(bytes);
  } catch (error) {
    throw mapLegacyZipError(error);
  }
  const root = path.resolve(stagingDir);
  await mkdir(root, { recursive: true });
  const names = [...zip.entries.keys()].filter((name) => name.startsWith(prefix)).sort();
  const seenLower = new Set();
  const assets = [];
  let skippedAssets = 0;
  for (const origin of names) {
    const name = origin.slice(prefix.length);
    if (!isSingleSegment(name)) {
      throw new LegacyConvertError('asset-unsafe', 'ODF media entry is not safe to extract', { detail: 'entry-name' });
    }
    if (!MEDIA_EXTENSIONS.includes(path.extname(name).toLowerCase())) {
      skippedAssets += 1;
      continue;
    }
    const lower = name.toLowerCase();
    if (seenLower.has(lower)) {
      throw new LegacyConvertError('asset-unsafe', 'ODF media entries collide case-insensitively', { detail: 'case-duplicate' });
    }
    seenLower.add(lower);
    let data;
    try {
      data = zip.read(origin);
    } catch (error) {
      throw mapLegacyZipError(error);
    }
    await writeStaged(path.join(root, name), data);
    assets.push({ name, origin, bytes: data.length, sha256: sha256(data) });
  }
  assets.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return { assets, sourceMedia: assets.length, skippedAssets };
}

// Adapters are registered below by the Phase 3 section: { name, version, parse }.
// `parse({ bytes, inputPath, format })` resolves to `{ text }` or throws.
const ADAPTERS = new Map();

/**
 * Convert one legacy/ODF/RTF document and publish its markdown, media and asset manifest.
 *
 * Resolves to `{ outputPath, mediaDir, manifestPath, assets, summary, provenance }`.
 * The returned summary carries `skippedAssets`; the committed manifest keeps the
 * exact version-1 shape without it. `maxInputBytes` defaults to the shipped
 * engines.office limit from config.mjs.
 */
export async function convertLegacy({
  inputPath,
  format,
  target = 'md',
  outDir,
  signal,
  maxInputBytes,
  timeoutMs,
  log = (message) => { process.stderr.write(`${message}\n`); },
} = {}) {
  if (!CONVERT_TARGETS.legacy.includes(target)) {
    throw new LegacyConvertError('output-invalid', `target ${String(target)} is not supported by convertLegacy`, { detail: 'target' });
  }
  if (!LEGACY_FORMATS.includes(format)) {
    throw new LegacyConvertError('unsupported-format', `no legacy converter for ${String(format)}`, { detail: 'format' });
  }
  if (typeof outDir !== 'string' || outDir === '') {
    throw new LegacyConvertError('output-invalid', 'outDir is required', { detail: 'out-dir' });
  }
  outDir = path.resolve(outDir);
  const maxInput = resolveMaxInputBytes(maxInputBytes);
  await validateInput({ inputPath, format, maxInputBytes: maxInput });
  signal?.throwIfAborted();

  const adapter = adapterInfo(format);
  if (!adapter) {
    throw new LegacyConvertError('unsupported-format', `no legacy converter for ${format}`, { detail: 'dispatch' });
  }

  const outDirExisted = await pathExists(outDir);
  try {
    await mkdir(outDir, { recursive: true });
  } catch {
    throw new LegacyConvertError('output-invalid', 'cannot create the output directory', { detail: 'out-dir' });
  }
  await assertDestinationsAbsent(outDir);

  let stageDir;
  try {
    stageDir = await mkdtemp(path.join(outDir, STAGING_PREFIX));
  } catch {
    throw new LegacyConvertError('output-invalid', 'cannot create the staging directory', { detail: 'out-dir' });
  }

  let completed = false;
  try {
    let bytes;
    try {
      bytes = await readFile(inputPath);
    } catch {
      throw new LegacyConvertError('input-invalid', 'input file could not be read', { detail: 'unreadable' });
    }
    // The archive pre-scan runs before any library parser sees the bytes. A
    // non-ZIP legacy input is opaque here (its parser is not an XML/ZIP reader
    // in this path) and an OLE2 file records that macros are undetectable.
    let inspection;
    try {
      inspection = inspectArchiveCached(bytes);
      assertNoEntityParts(inspection);
    } catch (error) {
      throw mapSecurityError(error);
    }
    const macros = macroRecord(inspection.macros);
    if (macros !== false) {
      log(`legacy-convert: warning: macros: ${macros} (macro parts are never extracted)`);
    }
    const sourceSha256 = sha256(bytes);

    const sourceMediaDir = path.join(stageDir, 'source-media');
    const pictures = await extractOdfPictures({ bytes, format, stagingDir: sourceMediaDir });

    // One library parse in an isolated worker with a heap limit and a
    // timeout; the parent keeps its state and cleans the staging dirs.
    let text;
    try {
      ({ markdown: text } = await parseLegacyInWorker({
        format,
        bytes,
        options: { timeoutMs, maxInputBytes: maxInput },
      }));
    } catch (error) {
      if (!(error instanceof LegacyWorkerError)) throw error;
      if (error.code === 'timeout') {
        throw new LegacyConvertError('timeout', `legacy parse exceeded ${timeoutMs ?? OFFICE_ENGINE_DEFAULTS['timeout-ms']}ms`, {
          detail: 'worker',
        });
      }
      if (error.code === 'memory-limit') {
        throw new LegacyConvertError('memory-limit', 'legacy parse exceeded the worker memory limit', { detail: 'worker' });
      }
      if (error.code === 'input-invalid' || error.code === 'unsupported-format') {
        throw new LegacyConvertError(error.code, error.message, { detail: 'worker' });
      }
      throw new LegacyConvertError('parse-failed', `${adapter.name} could not parse ${format}`, { detail: 'library' });
    }
    if (typeof text !== 'string' || text.trim() === '') {
      throw new LegacyConvertError('empty-output', `${adapter.name} produced no text for ${format}`, { detail: 'empty' });
    }

    const { refs, unsupported } = scanImageRefs(text);
    if (unsupported.length > 0) {
      throw new LegacyConvertError('manifest-invalid', 'markdown contains an image form the ref scanner cannot resolve', {
        detail: 'unsupported-ref-syntax',
      });
    }
    const assetNames = new Set(pictures.assets.map((asset) => asset.name));
    const missing = [...refs.keys()].filter((name) => !assetNames.has(name)).sort();
    if (missing.length > 0) {
      throw new LegacyConvertError('asset-missing', 'markdown references media that was not extracted', { detail: { missing } });
    }
    let totalRefs = 0;
    for (const count of refs.values()) totalRefs += count;
    const assets = pictures.assets.map((asset) => ({ ...asset, refs: refs.get(asset.name) ?? 0 }));
    const summary = {
      sourceMedia: pictures.sourceMedia,
      engineMedia: 0,
      extracted: assets.length,
      referenced: assets.filter((asset) => asset.refs > 0).length,
      unreferenced: assets.filter((asset) => asset.refs === 0).length,
      totalRefs,
      skippedAssets: pictures.skippedAssets,
    };

    signal?.throwIfAborted();

    const publishRoot = path.join(stageDir, 'publish');
    const publishMedia = path.join(publishRoot, LEGACY_CONVERT_OUTPUT.mediaDir);
    await mkdir(publishMedia, { recursive: true });
    for (const asset of assets) {
      try {
        await rename(path.join(sourceMediaDir, asset.name), path.join(publishMedia, asset.name));
      } catch {
        throw new LegacyConvertError('output-invalid', 'media asset could not be staged for publishing', { detail: 'staging-move' });
      }
    }
    try {
      await writeFile(path.join(publishRoot, LEGACY_CONVERT_OUTPUT.output), text, { flag: 'wx' });
    } catch {
      throw new LegacyConvertError('output-invalid', 'converted markdown could not be staged for publishing', { detail: 'staging-write' });
    }

    const { skippedAssets, ...manifestSummary } = summary;
    const manifestPath = await writeManifest({
      outDir: publishRoot,
      format,
      target,
      converter: { engine: adapter.name, version: adapter.version, argvTemplate: [] },
      source: { name: path.basename(inputPath), sha256: sourceSha256 },
      assets,
      summary: manifestSummary,
    });
    const manifestSha256 = sha256(await readFile(manifestPath));

    await publishAtomically({
      stagingDir: publishRoot,
      outDir,
      entries: [
        { stagingName: LEGACY_CONVERT_OUTPUT.mediaDir, finalName: LEGACY_CONVERT_OUTPUT.mediaDir, kind: 'dir' },
        { stagingName: 'assets', finalName: 'assets', kind: 'dir' },
        { stagingName: LEGACY_CONVERT_OUTPUT.output, finalName: LEGACY_CONVERT_OUTPUT.output, kind: 'file' },
      ],
    });
    completed = true;
    return {
      outputPath: path.join(outDir, LEGACY_CONVERT_OUTPUT.output),
      mediaDir: path.join(outDir, LEGACY_CONVERT_OUTPUT.mediaDir),
      manifestPath: path.join(outDir, LEGACY_CONVERT_OUTPUT.manifest),
      assets: assets.map(({ name, origin, bytes: size, sha256: hash, refs }) => ({ name, origin, bytes: size, sha256: hash, refs })),
      summary,
      provenance: {
        engine: adapter.name,
        engineVersion: adapter.version,
        format,
        target,
        argvTemplate: [],
        sourceSha256,
        manifestSha256,
      },
    };
  } finally {
    try {
      await rm(stageDir, { recursive: true, force: true });
    } catch {
      if (completed) {
        throw new LegacyConvertError('output-invalid', 'staging directory could not be removed', { detail: 'cleanup' });
      }
    }
    if (!completed && !outDirExisted) {
      await rmdir(outDir).catch(() => {});
    }
  }
}

/** The library behind one legacy format, or null when the format is not legacy. */
export function legacyAdapterInfo(format) {
  return adapterInfo(format);
}

// Keep the closed-set relationship explicit: every legacy format is a manifest format.
for (const legacyFormat of LEGACY_FORMATS) {
  if (!FORMATS.includes(legacyFormat)) throw new Error(`legacy format ${legacyFormat} is not in the manifest FORMATS set`);
}
