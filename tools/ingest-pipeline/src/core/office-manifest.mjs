// src/core/office-manifest.mjs — the one asset-manifest, ref-scan and publish implementation.
//
// Both conversion entries share this module: the OOXML path (office-convert.mjs,
// engine-backed) and the legacy/ODF path (legacy-convert.mjs, JS-library-backed).
// It owns the version-1 manifest schema and its validation, the media-name rules,
// the markdown image-reference scan and the all-or-nothing publish. Dependencies
// run one way: office-assets.mjs and office-convert.mjs import from here, never
// the reverse.
//
// The manifest is `{version, format, target, converter, source, assets, summary}`,
// sorted by asset name and free of timestamps and absolute paths; `path` is
// always `media/<name>` and `status` is `referenced` (refs > 0) or `unreferenced`.

import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { dump as dumpYaml } from 'js-yaml';

/** Current manifest schema version. */
export const MANIFEST_VERSION = 1;

/**
 * Closed set of formats a converted document can have. `md` is a source format
 * served by the identity path (source-adapter.mjs): it extracts no media, so its
 * zero-asset manifest is representable here and S4 skips it.
 */
export const FORMATS = Object.freeze(['doc', 'xls', 'ppt', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'md']);

/** Media extensions the manifest can represent. */
export const MEDIA_EXTENSIONS = Object.freeze([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.svg', '.webp', '.emf', '.wmf', '.tif', '.tiff',
]);

/**
 * Asset roles the canonical manifest can carry (optional field).
 * WI13 owns the wider semantic set; this plan defines only these two.
 */
export const ASSET_ROLES = Object.freeze(['image', 'unknown']);

/** Closed set of role provenance values. `extension` is the only one defined here. */
export const ROLE_SOURCES = Object.freeze(['extension']);

/**
 * Default role for one media extension: `image` for representable media,
 * `unknown` otherwise. The canonical conversion copy always records a role,
 * so this is the single extension-to-role rule.
 */
export function defaultRole(extension) {
  return MEDIA_EXTENSIONS.includes(String(extension ?? '').toLowerCase()) ? 'image' : 'unknown';
}

/**
 * Source media part per format, keyed by file extension.
 * A format without an entry has no embedded media part (non-ZIP formats).
 */
export const OFFICE_MEDIA_PREFIXES = Object.freeze({
  docx: 'word/media/',
  pptx: 'ppt/media/',
  xlsx: 'xl/media/',
  odt: 'Pictures/',
  ods: 'Pictures/',
  odp: 'Pictures/',
});

/** Targets each conversion family can produce. shtml stays engine-only. */
export const CONVERT_TARGETS = Object.freeze({
  ooxml: Object.freeze(['md']),
  legacy: Object.freeze(['md']),
});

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
  return isSingleSegment(name) && MEDIA_EXTENSIONS.includes(mediaExtensionOf(name));
}

/** The one markdown image form the scanner resolves: `![alt](media/<name>)` or `![alt](<media/<name>>)`. */
export const IMAGE_REF_GRAMMAR = Object.freeze(/!\[[^\]]*\]\(<?media\/([^)>]+)>?\)/g);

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
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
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
  // Inline code spans pair runs of one or two backticks; a run of three or more
  // is a fence marker and must not swallow a body across lines.
  return masked.replace(/(?<!`)(`{1,2})(?!`)((?:[^\n]|\n(?!\s*\n))*?)(?<!`)\1(?!`)/g, '').split(MASK).join('`');
}

const RAW_IMAGE_REF = /!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])?/;
const IMG_TAG = /<img\b[^>]*>/gi;
const REF_DEFINITION = /^\s{0,3}\[[^\]]+\]:\s*<?media\/[^\n]*/gm;

/**
 * Scan the non-code body of a markdown document.
 *
 * Returns `{ refs: Map<name, count>, unsupported: string[] }`. `refs` counts
 * resolvable `media/<name>` references; `unsupported` carries the raw form of
 * every image reference the grammar cannot resolve (bare `![`, `<img>` tags and
 * `media/` reference definitions), so no image form is silently ignored. The
 * OOXML caller turns a non-empty list into `manifest-invalid`; the legacy
 * caller does the same.
 */
export function scanImageRefs(text) {
  const body = stripCode(String(text ?? ''));
  const refs = new Map();
  const unsupported = [];
  const matchedAt = new Set();
  for (const match of body.matchAll(IMAGE_REF_GRAMMAR)) {
    matchedAt.add(match.index);
    refs.set(match[1], (refs.get(match[1]) ?? 0) + 1);
  }
  for (let index = body.indexOf('!['); index !== -1; index = body.indexOf('![', index + 2)) {
    if (matchedAt.has(index)) continue;
    const rest = body.slice(index);
    unsupported.push(RAW_IMAGE_REF.exec(rest)?.[0] ?? rest.split('\n')[0]);
  }
  for (const match of body.matchAll(IMG_TAG)) unsupported.push(match[0]);
  for (const match of body.matchAll(REF_DEFINITION)) unsupported.push(match[0].trim());
  return { refs, unsupported };
}

const HEX64 = /^[0-9a-f]{64}$/;

const formatTargets = (format) => (
  ['docx', 'xlsx', 'pptx'].includes(format) ? CONVERT_TARGETS.ooxml : CONVERT_TARGETS.legacy
);

/**
 * Check that one manifest can be represented by the schema.
 *
 * Throws OfficeConvertError('manifest-invalid', detail 'asset-set'). A missing
 * media prefix means "no assets expected" for that format; it never makes the
 * format itself invalid.
 */
export function assertManifestRepresentable(manifest) {
  const fail = (why) => {
    throw new OfficeConvertError('manifest-invalid', `asset set is not representable: ${why}`, { detail: 'asset-set' });
  };
  if (manifest === null || typeof manifest !== 'object') fail('manifest');
  if (manifest.version !== MANIFEST_VERSION) fail('version');
  if (!FORMATS.includes(manifest.format)) fail('format');
  const mediaPrefix = OFFICE_MEDIA_PREFIXES[manifest.format];
  if (!formatTargets(manifest.format).includes(manifest.target)) fail('target');
  if (
    manifest.source === null
    || typeof manifest.source !== 'object'
    || typeof manifest.source.name !== 'string'
    || path.basename(manifest.source.name) !== manifest.source.name
    || manifest.source.name.includes('/')
    || manifest.source.name.includes('\\')
    || typeof manifest.source.sha256 !== 'string'
    || !HEX64.test(manifest.source.sha256)
  ) fail('source');
  if (
    manifest.converter === null
    || typeof manifest.converter !== 'object'
    || typeof manifest.converter.engine !== 'string'
    || manifest.converter.engine === ''
    || typeof manifest.converter.version !== 'string'
    || manifest.converter.version === ''
    || !Array.isArray(manifest.converter.argvTemplate)
  ) fail('converter');
  if (manifest.converter.argvTemplate.some((argument) => typeof argument !== 'string' || path.isAbsolute(argument))) fail('converter-argv');
  if (!Array.isArray(manifest.assets)) fail('assets');
  if (manifest.assets.length > 0 && !mediaPrefix) fail('media-prefix');
  const names = new Set();
  const lowerNames = new Set();
  for (const asset of manifest.assets) {
    if (asset === null || typeof asset !== 'object') fail('asset');
    if (names.has(asset.name)) fail(`duplicate ${asset.name}`);
    names.add(asset.name);
    const lower = String(asset.name).toLowerCase();
    if (lowerNames.has(lower)) fail(`case-duplicate ${asset.name}`);
    lowerNames.add(lower);
    if (!isAllowedMediaName(asset.name)) fail(`name ${asset.name}`);
    if (asset.path !== `media/${asset.name}`) fail(`path ${asset.path}`);
    if (!Number.isInteger(asset.bytes) || asset.bytes < 0) fail(`bytes ${asset.bytes}`);
    if (typeof asset.sha256 !== 'string' || !HEX64.test(asset.sha256)) fail(`sha256 ${asset.sha256}`);
    if (!Number.isInteger(asset.refs) || asset.refs < 0) fail(`refs ${asset.refs}`);
    if (asset.status !== (asset.refs > 0 ? 'referenced' : 'unreferenced')) fail(`status ${asset.status}`);
    // role/role-source are optional together: a WI4/WI5 manifest carries neither,
    // the canonical conversion copy carries both. A half pair is never valid.
    const hasRole = asset.role !== undefined;
    const hasRoleSource = asset['role-source'] !== undefined;
    if (hasRole !== hasRoleSource) fail(`role pairing ${asset.name}`);
    if (hasRole) {
      if (!ASSET_ROLES.includes(asset.role)) fail(`role ${asset.name}`);
      if (!ROLE_SOURCES.includes(asset['role-source'])) fail(`role-source ${asset.name}`);
    }
  }
  const sortedNames = manifest.assets.map((asset) => asset.name);
  if (sortedNames.join('\n') !== [...sortedNames].sort().join('\n')) fail('sort order');
  const { summary } = manifest;
  if (summary === null || typeof summary !== 'object') fail('summary');
  if (summary.extracted !== manifest.assets.length) fail('extracted');
  if (summary.referenced !== manifest.assets.filter((asset) => asset.refs > 0).length) fail('referenced');
  if (summary.unreferenced !== summary.extracted - summary.referenced) fail('unreferenced');
  if (summary.totalRefs !== manifest.assets.reduce((total, asset) => total + asset.refs, 0)) fail('totalRefs');
  if (!Number.isInteger(summary.sourceMedia) || summary.sourceMedia < 0) fail('sourceMedia');
  if (!Number.isInteger(summary.engineMedia) || summary.engineMedia < 0) fail('engineMedia');
}

/**
 * Build, validate and write `<outDir>/assets/manifest.yaml`.
 *
 * `assets` are `{name, origin, bytes, sha256, refs}` records; `converter` is
 * `{engine, version, argvTemplate}`; `source` is `{name, sha256}`. The caller
 * passes the staging root when it publishes atomically. Returns the manifest path.
 */
export async function writeManifest({
  outDir, format, target, converter, source, assets = [], summary,
} = {}) {
  if (typeof outDir !== 'string' || outDir === '') {
    throw new OfficeConvertError('output-invalid', 'outDir is required', { detail: 'out-dir' });
  }
  const manifest = {
    version: MANIFEST_VERSION,
    format,
    target,
    converter: {
      engine: converter?.engine,
      version: converter?.version,
      argvTemplate: Array.isArray(converter?.argvTemplate) ? converter.argvTemplate.slice() : [],
    },
    source: { name: source?.name, sha256: source?.sha256 },
    assets: assets.map((asset) => ({
      name: asset.name,
      path: `media/${asset.name}`,
      origin: asset.origin,
      bytes: asset.bytes,
      sha256: asset.sha256,
      status: asset.refs > 0 ? 'referenced' : 'unreferenced',
      refs: asset.refs,
      // Optional canonical fields: kept only when the caller supplied them, so the
      // WI4/WI5 converters keep writing the exact version-1 shape.
      ...(asset.role !== undefined ? { role: asset.role } : {}),
      ...(asset['role-source'] !== undefined ? { 'role-source': asset['role-source'] } : {}),
    })),
    summary,
  };
  assertManifestRepresentable(manifest);
  const manifestPath = path.join(outDir, 'assets', 'manifest.yaml');
  await mkdir(path.dirname(manifestPath), { recursive: true });
  const bytes = Buffer.from(dumpYaml(manifest, { lineWidth: -1, noRefs: true }));
  const temp = `${manifestPath}.tmp`;
  try {
    await writeFile(temp, bytes);
    await rename(temp, manifestPath);
  } catch {
    await rm(temp, { force: true }).catch(() => {});
    throw new OfficeConvertError('output-invalid', 'asset manifest could not be written', { detail: 'manifest-write' });
  }
  return manifestPath;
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

/**
 * Publish staged entries into outDir all-or-nothing.
 *
 * `entries` is `[{stagingName, finalName, kind: 'file' | 'dir'}]`, each name a
 * single path segment. Existing destinations are refused (never overwritten);
 * a failure removes everything already moved. Returns the final absolute paths
 * in entry order.
 */
export async function publishAtomically({ stagingDir, outDir, entries } = {}) {
  if (typeof stagingDir !== 'string' || stagingDir === '' || typeof outDir !== 'string' || outDir === '') {
    throw new OfficeConvertError('output-invalid', 'publish requires stagingDir and outDir', { detail: 'publish' });
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new OfficeConvertError('output-invalid', 'publish requires at least one entry', { detail: 'publish' });
  }
  const segment = (value) => typeof value === 'string'
    && value !== ''
    && value !== '.'
    && value !== '..'
    && !value.includes('/')
    && !value.includes('\\')
    && path.basename(value) === value;
  const resolvedStaging = path.resolve(stagingDir);
  const resolvedOut = path.resolve(outDir);
  const planned = entries.map((entry) => {
    if (entry === null || typeof entry !== 'object' || !segment(entry.stagingName) || !segment(entry.finalName)) {
      throw new OfficeConvertError('output-invalid', 'publish entry names must be single path segments', { detail: 'publish-entry' });
    }
    if (entry.kind !== 'file' && entry.kind !== 'dir') {
      throw new OfficeConvertError('output-invalid', `publish entry kind must be file or dir: ${entry.kind}`, { detail: 'publish-entry' });
    }
    return {
      source: path.join(resolvedStaging, entry.stagingName),
      destination: path.join(resolvedOut, entry.finalName),
      kind: entry.kind,
    };
  });
  for (const item of planned) {
    if (path.dirname(item.destination) !== resolvedOut) {
      throw new OfficeConvertError('output-invalid', 'publish destination escapes outDir', { detail: 'publish-entry' });
    }
    if (await pathExists(item.destination)) {
      throw new OfficeConvertError('output-invalid', `destination already exists: ${path.basename(item.destination)}`, { detail: 'publish-destination' });
    }
  }
  const moved = [];
  try {
    for (const item of planned) {
      await rename(item.source, item.destination);
      moved.push(item);
    }
  } catch (error) {
    for (const item of moved.reverse()) {
      await rm(item.destination, { recursive: item.kind === 'dir', force: true }).catch(() => {});
    }
    if (error instanceof OfficeConvertError) throw error;
    throw new OfficeConvertError('output-invalid', 'conversion output could not be published', { detail: 'publish' });
  }
  return planned.map((item) => item.destination);
}
