// src/core/office-assets.mjs — OOXML media extraction for the Office conversion entry.
//
// Reads the media part of one OOXML package (word/media, ppt/media, xl/media)
// through the shared bounded ZIP reader and writes every accepted entry into a
// caller-provided staging directory under a single-segment name. Nothing about a
// hostile package can escape that directory: names are checked before any write,
// case-insensitive duplicates are refused (they would overwrite each other on
// macOS while the manifest listed two assets), and every write is atomic.

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { ZipError, openZip } from './zip-reader.mjs';

/** Source media part per OOXML format. */
export const OFFICE_MEDIA_PREFIXES = Object.freeze({
  docx: 'word/media/',
  pptx: 'ppt/media/',
  xlsx: 'xl/media/',
});

/** Media extensions the manifest can represent. */
export const OFFICE_MEDIA_EXTENSIONS = Object.freeze([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.svg', '.webp', '.emf', '.wmf', '.tif', '.tiff',
]);

/** Closed conversion error vocabulary (the engine's OfficeEngineError stays separate). */
export const OFFICE_CONVERT_ERROR_CODES = Object.freeze([
  'archive-invalid',
  'asset-unsafe',
  'asset-too-large',
  'asset-conflict',
  'asset-missing',
  'manifest-invalid',
  'output-invalid',
]);

export class OfficeConvertError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'OfficeConvertError';
    this.code = code;
    if (extra.detail !== undefined) this.detail = extra.detail;
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function isSingleSegment(name) {
  return typeof name === 'string'
    && name !== ''
    && name !== '.'
    && name !== '..'
    && !name.includes('\0')
    && !name.includes('/')
    && !name.includes('\\')
    && path.basename(name) === name;
}

export function mediaExtensionOf(name) {
  return path.extname(name).toLowerCase();
}

export function isAllowedMediaName(name) {
  return isSingleSegment(name) && OFFICE_MEDIA_EXTENSIONS.includes(mediaExtensionOf(name));
}

function assetUnsafe(detail) {
  return new OfficeConvertError('asset-unsafe', 'source media entry is not safe to extract', { detail });
}

/** Map the ZIP reader's refusal codes onto the conversion vocabulary. */
export function mapZipError(error) {
  if (!(error instanceof ZipError)) return error;
  if (error.code === 'zip-too-large') {
    return new OfficeConvertError('asset-too-large', error.message, { detail: error.detail ?? 'zip' });
  }
  if (error.code === 'zip64-unsupported') {
    return new OfficeConvertError('archive-invalid', error.message, { detail: 'zip64' });
  }
  if (error.code === 'zip-encrypted') {
    return new OfficeConvertError('archive-invalid', error.message, { detail: 'encrypted' });
  }
  return new OfficeConvertError('archive-invalid', error.message, { detail: error.detail ?? 'zip-invalid' });
}

async function writeStaged(destination, bytes) {
  const temp = path.join(path.dirname(destination), `.${path.basename(destination)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, destination);
  } catch {
    await rm(temp, { force: true }).catch(() => {});
    throw new OfficeConvertError('output-invalid', 'source media could not be staged', { detail: 'staging-write' });
  }
}

/**
 * Extract one OOXML package's media part into `stagingDir`.
 *
 * Returns `{ assets: [{ name, origin, bytes, sha256 }], sourceMedia }` sorted by
 * name. `origin` is the full archive entry name. Every refusal is one
 * OfficeConvertError: asset-unsafe (unsafe name, unlisted extension,
 * case-insensitive duplicate), asset-too-large, archive-invalid.
 */
export async function extractOfficeAssets({ sourcePath, format, stagingDir } = {}) {
  const prefix = OFFICE_MEDIA_PREFIXES[format];
  if (!prefix) {
    throw new OfficeConvertError('manifest-invalid', `unsupported OOXML format ${String(format)}`, { detail: 'format' });
  }
  if (typeof stagingDir !== 'string' || stagingDir === '') {
    throw new OfficeConvertError('output-invalid', 'stagingDir is required', { detail: 'staging-dir' });
  }

  let bytes;
  try {
    bytes = await readFile(sourcePath);
  } catch {
    throw new OfficeConvertError('archive-invalid', 'source archive could not be read', { detail: 'source-read' });
  }

  let zip;
  try {
    zip = openZip(bytes);
  } catch (error) {
    throw mapZipError(error);
  }

  const stagingRoot = path.resolve(stagingDir);
  try {
    await mkdir(stagingRoot, { recursive: true });
  } catch {
    throw new OfficeConvertError('output-invalid', 'staging directory could not be created', { detail: 'staging-dir' });
  }

  const mediaNames = [...zip.entries.keys()].filter((name) => name.startsWith(prefix)).sort();
  const seenLower = new Set();
  const assets = [];
  for (const origin of mediaNames) {
    const name = origin.slice(prefix.length);
    if (!isSingleSegment(name)) throw assetUnsafe('entry-name');
    if (!OFFICE_MEDIA_EXTENSIONS.includes(mediaExtensionOf(name))) throw assetUnsafe('media-extension');
    const lower = name.toLowerCase();
    if (seenLower.has(lower)) throw assetUnsafe('case-duplicate');
    seenLower.add(lower);

    const destination = path.join(stagingRoot, name);
    if (path.dirname(path.resolve(destination)) !== stagingRoot) throw assetUnsafe('entry-name');

    let data;
    try {
      data = zip.read(origin);
    } catch (error) {
      throw mapZipError(error);
    }
    await writeStaged(destination, data);
    assets.push({ name, origin, bytes: data.length, sha256: sha256(data) });
  }
  assets.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return { assets, sourceMedia: assets.length };
}
