// src/core/asset-registry.mjs — the one asset-registry contract for every source format.
//
// Both registry producers normalize into this module:
//   - the converted-source path (S4 non-PDF) through registryFromManifest()
//     over <workdir>/assets/manifest.yaml + media/ + conversion/full.md;
//   - the MinerU path (S2, then S4) through registryFromMineru() over the
//     mineru-locator image references.
//
// The registry is `images/image-registry.yaml`:
//
//   doc, source, source-format, source-sha256 (12 hex), source-sha256-full (64 hex),
//   tool-version, images[], discarded[], stats{total, by-format, deduped, dangling,
//   missing, disposition{...}}
//
// Identity is content-addressed for extracted assets (`asset-<sha256>`) and
// locator-derived for MinerU entries (`asset-loc-<sha256(normalizedLocator)>`).
// A MinerU entry keeps its locator identity after S4 exports the crop, so a
// merge can carry the vision verdict forward; the exported bytes are recorded
// separately in `sha256`/`bytes`. `shortId` is the first 12 hash characters for
// display only and collision suffixes never re-key an asset.
//
// `resolveRef` is the single ref matcher (validation and S4): `doc:...` and
// `mineru-locator::doc:...` normalize to the same form, and a ref matches
// `file`, `asset-ref` or `aliases`.
//
// Base stats (total, by-format, deduped, dangling, missing) are registry-owned;
// the disposition block is S4-owned and never replaces them. `discarded` is the
// top-level array of removed assets; `stats.disposition.discarded` is its count.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  assertManifestRepresentable,
  defaultRole,
  mediaExtensionOf,
  stripCode,
} from './office-manifest.mjs';

/** Schema version of the unified asset registry (independent of the v1 manifest). */
export const ASSET_REGISTRY_VERSION = 1;

/** Tool identity written by the registry normalizers. */
export const REGISTRY_TOOL_VERSION = 'analyzed-pipeline asset-registry v1';

/**
 * Top-level registry schema: type, default, producer and consumer of every field.
 * `consumer: null` records a field kept for provenance only (no code reads it).
 */
export const REGISTRY_FIELDS = Object.freeze({
  doc: Object.freeze({ type: 'string', default: null, producer: 'S2, S4 (workdir identity)', consumer: 'S4 (merge identity)' }),
  source: Object.freeze({ type: 'string', default: null, producer: 'S2, S4', consumer: null }),
  'source-format': Object.freeze({ type: 'string', default: null, producer: 'S2 (pdf), S4 (manifest format)', consumer: 'S4 (producer branch evidence)' }),
  'source-sha256': Object.freeze({ type: 'string(12 hex)', default: null, producer: 'S2, S4', consumer: null }),
  'source-sha256-full': Object.freeze({ type: 'string(64 hex)', default: null, producer: 'S2, S4', consumer: 'validation / merge' }),
  'tool-version': Object.freeze({ type: 'string', default: REGISTRY_TOOL_VERSION, producer: 'S2, S4', consumer: null }),
  images: Object.freeze({ type: 'object[]', default: Object.freeze([]), producer: 'S2, S4', consumer: 'S4, knowledge-query' }),
  discarded: Object.freeze({ type: 'object[]', default: Object.freeze([]), producer: 'S4', consumer: 'S4 (disposition count), tests' }),
  stats: Object.freeze({ type: 'object', default: null, producer: 'registry, S4', consumer: 'S4 (log), tests' }),
});

/** Field order of a written registry (determinism). */
export const REGISTRY_FIELD_ORDER = Object.freeze(Object.keys(REGISTRY_FIELDS));

/**
 * Image entry schema: type, default, producer and consumer of every field.
 * `page`, `seq` and `asset-ref` are the fields the query reads; `file` and
 * `asset-ref` are the fields S4 reads.
 */
export const IMAGE_FIELDS = Object.freeze({
  assetId: Object.freeze({ type: 'string', default: null, producer: 'registry', consumer: 'merge, S4, tests' }),
  shortId: Object.freeze({ type: 'string', default: null, producer: 'registry (derived)', consumer: 'display, tests' }),
  file: Object.freeze({ type: 'string', default: null, producer: 'registry', consumer: 'resolveRef, S4' }),
  aliases: Object.freeze({ type: 'string[]', default: Object.freeze([]), producer: 'registry (dedupe/merge)', consumer: 'resolveRef' }),
  origin: Object.freeze({ type: 'string', default: null, producer: 'registry', consumer: null }),
  bytes: Object.freeze({ type: 'integer', default: null, producer: 'registry, S4 (export)', consumer: 'validation' }),
  sha256: Object.freeze({ type: 'string(64 hex)', default: null, producer: 'registry, S4 (export)', consumer: 'validation, dedupe' }),
  format: Object.freeze({ type: 'string', default: 'unknown', producer: 'registry', consumer: 'S4 (mime type), stats' }),
  role: Object.freeze({ type: 'string', default: 'unknown', producer: 'registry', consumer: 'WI13 (planned)' }),
  page: Object.freeze({ type: 'integer', default: null, producer: 'S2', consumer: 'S4 (prompt), knowledge-query' }),
  refs: Object.freeze({ type: 'integer', default: 0, producer: 'registry scan', consumer: 'stats, tests' }),
  seq: Object.freeze({ type: 'integer', default: null, producer: 'S2, S4', consumer: 'S4 (crop name, sidecar), knowledge-query' }),
  'asset-ref': Object.freeze({ type: 'string', default: null, producer: 'S4', consumer: 'S4 (sidecar), knowledge-query' }),
  classification: Object.freeze({ type: 'string', default: null, producer: 'S4', consumer: 'S4 (disposition, sidecar)' }),
  action: Object.freeze({ type: 'string', default: null, producer: 'S4', consumer: 'S4 (disposition, sidecar)' }),
  converted: Object.freeze({ type: 'object', default: null, producer: 'S4', consumer: 'S4 (sidecar)' }),
  verification: Object.freeze({
    type: 'object',
    default: Object.freeze({ status: 'pending', confidence: null, notes: '' }),
    producer: 'S2, S4',
    consumer: 'S4, tests',
  }),
});

/** Field order of a written image entry (determinism). */
export const IMAGE_FIELD_ORDER = Object.freeze(Object.keys(IMAGE_FIELDS));

/** Fields of one normalized verification record. */
export const VERIFICATION_FIELDS = Object.freeze(['status', 'confidence', 'notes']);

/**
 * Closed verification status set. `pending`/`extracted`/`verified` come from a
 * producer, `missing`/`mismatch` from file verification, and the rest are S4
 * dispositions.
 */
export const VERIFICATION_STATUSES = Object.freeze([
  'pending', 'extracted', 'verified', 'missing', 'mismatch', 'unsupported', 'unclassified',
  'classified', 'textified', 'kept', 'removed',
]);

/** S4 disposition values recorded on an entry. */
export const ASSET_ACTIONS = Object.freeze(['kept', 'converted', 'removed', 'review']);

/** Base stat counters (registry-owned). */
export const BASE_STATS_FIELDS = Object.freeze(['total', 'by-format', 'deduped', 'dangling', 'missing']);

/** Disposition counters (S4-owned; exactly S4's existing keys). */
export const DISPOSITION_FIELDS = Object.freeze([
  'converted', 'textified', 'kept', 'removed', 'review', 'unclassified', 'unsupported', 'byClass', 'discarded',
]);

/** Ref forms the registry grammar recognizes. */
export const REGISTRY_REF_FORMS = Object.freeze(['media/<name>', 'doc:<locator>', 'mineru-locator::doc:<locator>', 'images/assets/<name>']);

/** Closed registry error vocabulary. */
export const ASSET_REGISTRY_ERROR_CODES = Object.freeze([
  'registry-invalid',
  'asset-missing',
  'dangling-reference',
  'hash-mismatch',
  'manifest-invalid',
]);

/** Closed problem-id -> error-code mapping used by validateRegistry. */
export const PROBLEM_CODES = Object.freeze({
  'registry-shape': 'registry-invalid',
  'registry-entry': 'registry-invalid',
  'registry-duplicate-asset': 'registry-invalid',
  'registry-path': 'registry-invalid',
  'asset-file-missing': 'asset-missing',
  'asset-ref-missing': 'asset-missing',
  'asset-bytes-mismatch': 'hash-mismatch',
  'asset-hash-mismatch': 'hash-mismatch',
  'ref-dangling': 'dangling-reference',
  'manifest-shape': 'manifest-invalid',
});

export class AssetRegistryError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'AssetRegistryError';
    this.code = code;
    if (extra.detail !== undefined) this.detail = extra.detail;
  }
}

const HASH64 = /^[0-9a-f]{64}$/;
const ASSET_ID = /^asset-(?:loc-)?[0-9a-f]{64}$/;

export const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');

function assertWorkdir(workdir) {
  if (typeof workdir !== 'string' || workdir === '') {
    throw new AssetRegistryError('registry-invalid', 'workdir is required', { detail: 'workdir' });
  }
  return path.resolve(workdir);
}

/** A ref that names a MinerU locator instead of a workdir file. */
export function isLocatorRef(ref) {
  return /^(?:mineru-locator::)?doc:/.test(String(ref ?? ''));
}

/**
 * Canonical form used to compare refs: strip an optional angle-bracket wrapper,
 * normalize separators and `./`, and drop the `mineru-locator::` transport
 * prefix so `doc:x` and `mineru-locator::doc:x` are the same reference.
 */
export function normalizeRef(ref) {
  let value = String(ref ?? '').trim();
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1);
  value = value.replace(/\\/g, '/');
  while (value.startsWith('./')) value = value.slice(2);
  return value.replace(/^mineru-locator::/, '');
}

/** Normalized locator: no transport prefix, forward slashes, no leading `./`. */
export function normalizeLocator(locator) {
  return normalizeRef(locator);
}

/** Lowercase extension of the last path segment, or `unknown`. */
export function formatOf(nameOrLocator) {
  const base = String(nameOrLocator ?? '').split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : 'unknown';
}

function sortedUnique(values) {
  return [...new Set(values.map(String))].sort();
}

function byAssetId(left, right) {
  if (left.assetId === right.assetId) return 0;
  return left.assetId < right.assetId ? -1 : 1;
}

export function assetIdFromSha256(sha256) {
  const value = String(sha256 ?? '');
  if (!HASH64.test(value)) {
    throw new AssetRegistryError('registry-invalid', 'content asset id needs a 64-hex sha256', { detail: 'sha256' });
  }
  return `asset-${value}`;
}

export function assetIdFromLocator(locator) {
  const normalized = normalizeLocator(locator);
  if (normalized === '') {
    throw new AssetRegistryError('registry-invalid', 'locator asset id needs a non-empty locator', { detail: 'locator' });
  }
  return `asset-loc-${sha256Hex(normalized)}`;
}

/** First 12 hash characters of an asset id, for display only. */
export function shortIdOf(assetId) {
  const match = ASSET_ID.exec(String(assetId ?? ''));
  if (!match) return null;
  return match[0].replace(/^asset-(?:loc-)?/, '').slice(0, 12);
}

/**
 * Assign display short ids: unique bases stay unchanged, and a colliding group
 * gets `-1`, `-2`, ... after sorting by assetId. Display only: identity is
 * always the full assetId, so a later collision never re-keys an asset.
 */
export function assignShortIds(images) {
  const groups = new Map();
  for (const image of images) {
    const base = shortIdOf(image.assetId);
    if (base === null) continue;
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(image);
  }
  for (const group of groups.values()) {
    if (group.length === 1) {
      group[0].shortId = shortIdOf(group[0].assetId);
      continue;
    }
    group.sort(byAssetId).forEach((image, index) => {
      image.shortId = `${shortIdOf(image.assetId)}-${index + 1}`;
    });
  }
  return images;
}

export function emptyVerification() {
  return { status: 'pending', confidence: null, notes: '' };
}

export function emptyDisposition() {
  return {
    converted: 0, textified: 0, kept: 0, removed: 0, review: 0, unclassified: 0, unsupported: 0, byClass: {}, discarded: 0,
  };
}

function normalizeDisposition(value) {
  const out = emptyDisposition();
  if (value === null || typeof value !== 'object') return out;
  for (const key of ['converted', 'textified', 'kept', 'removed', 'review', 'unclassified', 'unsupported', 'discarded']) {
    if (Number.isInteger(value[key]) && value[key] >= 0) out[key] = value[key];
  }
  if (value.byClass && typeof value.byClass === 'object') {
    for (const key of Object.keys(value.byClass).sort()) {
      if (Number.isInteger(value.byClass[key]) && value.byClass[key] >= 0) out.byClass[key] = value.byClass[key];
    }
  }
  return out;
}

function isEmptyDisposition(value) {
  return JSON.stringify(normalizeDisposition(value)) === JSON.stringify(emptyDisposition());
}

export function emptyStats() {
  return { total: 0, 'by-format': {}, deduped: 0, dangling: 0, missing: 0, disposition: emptyDisposition() };
}

function countByFormat(images) {
  const counts = {};
  for (const image of images) {
    const key = image.format ?? 'unknown';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const sorted = {};
  for (const key of Object.keys(counts).sort()) sorted[key] = counts[key];
  return sorted;
}

function dedupedOf(registry) {
  const images = Array.isArray(registry?.images) ? registry.images : [];
  const aliased = images.reduce((total, image) => total + (Array.isArray(image.aliases) ? image.aliases.length : 0), 0);
  // A merge that already happened cannot be un-merged by re-validation, so the
  // recorded count is monotonic.
  const recorded = Number.isInteger(registry?.stats?.deduped) ? registry.stats.deduped : 0;
  return Math.max(aliased, recorded);
}

/** Registry-owned base counters plus the S4-owned disposition block. */
export function baseStats(registry, { dangling = 0, missing = 0 } = {}) {
  const images = Array.isArray(registry?.images) ? registry.images : [];
  return {
    total: images.length,
    'by-format': countByFormat(images),
    deduped: dedupedOf(registry),
    dangling: Number.isInteger(dangling) ? dangling : 0,
    missing: Number.isInteger(missing) ? missing : 0,
    disposition: normalizeDisposition(registry?.stats?.disposition),
  };
}

/** S4-owned disposition block derived from the entries and the discarded array. */
export function dispositionOf(registry) {
  const out = emptyDisposition();
  for (const image of registry?.images ?? []) {
    if (image.action === 'converted') out.converted += 1;
    if (image.action === 'kept') out.kept += 1;
    if (image.action === 'removed') out.removed += 1;
    if (image.action === 'review') out.review += 1;
    if (!image.classification) out.unclassified += 1;
    if (image.verification?.status === 'textified') out.textified += 1;
    if (image.verification?.status === 'unsupported') out.unsupported += 1;
    if (image.classification) out.byClass[image.classification] = (out.byClass[image.classification] ?? 0) + 1;
  }
  const byClass = {};
  for (const key of Object.keys(out.byClass).sort()) byClass[key] = out.byClass[key];
  out.byClass = byClass;
  out.discarded = Array.isArray(registry?.discarded) ? registry.discarded.length : 0;
  return out;
}

function problem(id, message, detail) {
  const code = PROBLEM_CODES[id];
  if (!code) throw new Error(`unmapped registry problem id ${id}`);
  const out = { id, code, message };
  if (detail !== undefined) out.detail = detail;
  return out;
}

function displayPath(relative) {
  const value = String(relative ?? '');
  return path.isAbsolute(value) ? path.basename(value) : value;
}

function resolveInside(root, relative) {
  if (typeof relative !== 'string' || relative === '') return null;
  if (path.isAbsolute(relative)) return null;
  const resolved = path.resolve(root, relative);
  const rel = path.relative(root, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolved;
}

/**
 * Scan the non-code body for the registry ref grammar.
 * Returns `{ refs: Map<rawRef, count>, unsupported: string[] }`; the code-fence
 * policy is office-manifest's stripCode, the same one scanImageRefs uses.
 */
export const ASSET_REF_GRAMMAR = /!\[[^\]]*\]\(<?((?:mineru-locator::)?doc:[^)>\s]+|media\/[^)>\s]+|images\/assets\/[^)>\s]+)>?(?:\s+"[^"]*")?\)/g;

export function scanAssetRefs(text) {
  // stripCode (office-manifest) is the fence/inline-code policy owner.
  const body = stripCode(String(text ?? ''));
  const refs = new Map();
  const unsupported = [];
  const matchedAt = new Set();
  for (const match of body.matchAll(ASSET_REF_GRAMMAR)) {
    matchedAt.add(match.index);
    refs.set(match[1], (refs.get(match[1]) ?? 0) + 1);
  }
  for (let index = body.indexOf('!['); index !== -1; index = body.indexOf('![', index + 2)) {
    if (matchedAt.has(index)) continue;
    const rest = body.slice(index);
    unsupported.push(/!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])?/.exec(rest)?.[0] ?? rest.split('\n')[0]);
  }
  for (const match of body.matchAll(/<img\b[^>]*>/gi)) unsupported.push(match[0]);
  for (const match of body.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?(?:media|images\/assets)\/[^\n]*/gm)) unsupported.push(match[0].trim());
  return { refs, unsupported };
}

/** Resolve one ref against a registry through file, asset-ref or aliases. */
export function resolveRef(ref, registry) {
  const wanted = normalizeRef(ref);
  if (wanted === '') return null;
  for (const image of registry?.images ?? []) {
    if (normalizeRef(image.file) === wanted) return image;
    if (image['asset-ref'] && normalizeRef(image['asset-ref']) === wanted) return image;
    if ((image.aliases ?? []).some((alias) => normalizeRef(alias) === wanted)) return image;
  }
  return null;
}

function ensureAssetId(entry) {
  if (typeof entry.assetId === 'string' && ASSET_ID.test(entry.assetId)) return entry.assetId;
  if (isLocatorRef(entry.file)) return assetIdFromLocator(entry.file);
  if (HASH64.test(String(entry.sha256 ?? ''))) return assetIdFromSha256(entry.sha256);
  // Last-resort legacy fallback: the name is the only stable identity left, so
  // it is hashed under the locator prefix and never re-keyed afterwards.
  return assetIdFromLocator(normalizeRef(entry.file ?? ''));
}

function normalizeVerification(value) {
  const out = emptyVerification();
  if (value === null || typeof value !== 'object') return out;
  if (VERIFICATION_STATUSES.includes(value.status)) out.status = value.status;
  if (Number.isFinite(value.confidence)) out.confidence = value.confidence;
  if (typeof value.notes === 'string') out.notes = value.notes;
  return out;
}

/** One entry in the pinned field order with every default applied. */
export function finalizeEntry(entry = {}) {
  const assetId = ensureAssetId(entry);
  const file = entry.file === undefined ? null : entry.file;
  const aliases = sortedUnique((Array.isArray(entry.aliases) ? entry.aliases : []).filter((alias) => alias !== file));
  const verification = normalizeVerification(entry.verification);
  if (
    entry.verification === undefined
    && (entry.classification !== undefined || entry.mimeType !== undefined || entry.action !== undefined)
  ) {
    // Legacy S4 records kept confidence/rationale beside the classification.
    verification.status = entry.action === 'removed'
      ? 'removed'
      : entry.action === 'converted'
        ? 'textified'
        : entry.classification
          ? 'classified'
          : 'pending';
    if (Number.isFinite(entry['classification-confidence'])) verification.confidence = entry['classification-confidence'];
    if (typeof entry['classification-rationale'] === 'string') verification.notes = entry['classification-rationale'];
  }
  const out = {};
  for (const field of IMAGE_FIELD_ORDER) {
    switch (field) {
      case 'assetId': out[field] = assetId; break;
      case 'shortId': out[field] = shortIdOf(assetId); break;
      case 'file': out[field] = file; break;
      case 'aliases': out[field] = aliases; break;
      case 'format': out[field] = typeof entry.format === 'string' && entry.format !== '' ? entry.format : formatOf(file); break;
      case 'role': out[field] = typeof entry.role === 'string' && entry.role !== '' ? entry.role : defaultRole(mediaExtensionOf(String(file ?? ''))); break;
      case 'page': out[field] = Number.isInteger(entry.page) ? entry.page : null; break;
      case 'refs': out[field] = Number.isInteger(entry.refs) && entry.refs >= 0 ? entry.refs : 0; break;
      case 'seq': out[field] = Number.isInteger(entry.seq) ? entry.seq : null; break;
      case 'verification': out[field] = verification; break;
      default: {
        const fallback = IMAGE_FIELDS[field].default;
        out[field] = entry[field] === undefined ? fallback : entry[field];
      }
    }
  }
  return out;
}

function normalizeDiscarded(discarded, images) {
  const idByFile = new Map();
  for (const image of images) {
    idByFile.set(normalizeRef(image.file), image.assetId);
    if (image['asset-ref']) idByFile.set(normalizeRef(image['asset-ref']), image.assetId);
  }
  const byId = new Map();
  for (const raw of Array.isArray(discarded) ? discarded : []) {
    if (raw === null || typeof raw !== 'object') continue;
    const file = raw.file === undefined ? null : raw.file;
    const assetId = typeof raw.assetId === 'string' && ASSET_ID.test(raw.assetId)
      ? raw.assetId
      : idByFile.get(normalizeRef(file)) ?? assetIdFromLocator(normalizeRef(file ?? ''));
    if (!byId.has(assetId)) {
      byId.set(assetId, {
        assetId,
        seq: Number.isInteger(raw.seq) ? raw.seq : null,
        file,
        classification: raw.classification ?? null,
      });
    }
  }
  return [...byId.values()].sort(byAssetId);
}

/** The registry in the pinned field order, images sorted by assetId. */
export function finalizeRegistry(registry = {}) {
  const images = (Array.isArray(registry.images) ? registry.images : []).map(finalizeEntry).sort(byAssetId);
  assignShortIds(images);
  // A missing seq is filled in assetId order so every entry has a stable crop
  // position: the position is assigned once and preserved by later merges.
  let nextSeq = images.reduce((max, image) => Math.max(max, Number.isInteger(image.seq) ? image.seq : 0), 0);
  for (const image of images) {
    if (!Number.isInteger(image.seq)) image.seq = ++nextSeq;
  }
  const discarded = normalizeDiscarded(registry.discarded, images);
  const out = {};
  for (const field of REGISTRY_FIELD_ORDER) {
    if (field === 'images') { out.images = images; continue; }
    if (field === 'discarded') { out.discarded = discarded; continue; }
    if (field === 'stats') continue;
    out[field] = registry[field] === undefined ? REGISTRY_FIELDS[field].default : registry[field];
  }
  out.stats = baseStats({ ...out, stats: registry.stats }, {
    dangling: Number.isInteger(registry?.stats?.dangling) ? registry.stats.dangling : 0,
    missing: Number.isInteger(registry?.stats?.missing) ? registry.stats.missing : 0,
  });
  // Keep the pinned top-level order with stats last.
  return {
    doc: out.doc,
    source: out.source,
    'source-format': out['source-format'],
    'source-sha256': out['source-sha256'],
    'source-sha256-full': out['source-sha256-full'],
    'tool-version': out['tool-version'],
    images: out.images,
    discarded: out.discarded,
    stats: out.stats,
  };
}

/** An empty registry with every field at its default. */
export function emptyRegistry(fields = {}) {
  return finalizeRegistry({
    doc: null,
    source: null,
    'source-format': null,
    'source-sha256': null,
    'source-sha256-full': null,
    'tool-version': REGISTRY_TOOL_VERSION,
    images: [],
    discarded: [],
    ...fields,
  });
}

async function readFullMd(root) {
  for (const relative of ['conversion/full.md', 'full.md']) {
    try {
      return await readFile(path.join(root, relative), 'utf8');
    } catch {
      // Try the next canonical location.
    }
  }
  return '';
}

async function verifyFile(root, relative, { bytes, sha256 } = {}) {
  const resolved = resolveInside(root, relative);
  if (!resolved) return { status: 'missing', confidence: null, notes: 'path is not workdir-relative' };
  let data;
  try {
    data = await readFile(resolved);
  } catch {
    return { status: 'missing', confidence: null, notes: '' };
  }
  const digest = sha256Hex(data);
  if ((Number.isInteger(bytes) && data.length !== bytes) || (typeof sha256 === 'string' && digest !== sha256)) {
    return {
      status: 'mismatch',
      confidence: null,
      notes: `expected ${bytes ?? '?'} bytes / ${sha256 ?? '?'}, found ${data.length} bytes / ${digest}`,
    };
  }
  return { status: 'verified', confidence: null, notes: '' };
}

/**
 * Normalize one already-written registry (S2's output or a legacy S4 registry).
 *
 * A legacy entry without `assetId` is assigned one on read while `seq` and
 * `asset-ref` are kept; when the entry is file-backed and carries no sha256 the
 * file is hashed under `workdir` so the identity is content-addressed exactly
 * like a fresh build. `workdir` is optional: without it the id falls back to the
 * locator/name form.
 */
export async function normalizeRegistry(registry, { workdir = null } = {}) {
  if (registry === null || typeof registry !== 'object') return null;
  const root = typeof workdir === 'string' && workdir !== '' ? path.resolve(workdir) : null;
  const images = [];
  for (const raw of Array.isArray(registry.images) ? registry.images : []) {
    if (raw === null || typeof raw !== 'object') continue;
    const entry = { ...raw };
    if (!(typeof entry.assetId === 'string' && ASSET_ID.test(entry.assetId))) {
      if (root && typeof entry.file === 'string' && entry.file !== '' && !isLocatorRef(entry.file) && !HASH64.test(String(entry.sha256 ?? ''))) {
        const resolved = resolveInside(root, entry.file);
        if (resolved) {
          try {
            const data = await readFile(resolved);
            entry.sha256 = sha256Hex(data);
            entry.bytes = data.length;
          } catch {
            // Keep the fallback identity: the file is validated later.
          }
        }
      }
      entry.assetId = ensureAssetId(entry);
    }
    images.push(entry);
  }
  return finalizeRegistry({
    ...registry,
    images,
    stats: {
      ...(registry.stats ?? {}),
      deduped: dedupedOf(registry),
      disposition: normalizeDisposition(registry.stats?.disposition),
    },
  });
}

/**
 * Build the registry from a canonical manifest workdir.
 *
 * Entries carry origin, bytes, sha256, format, role (defaultRole), refs from the
 * markdown scan and per-file verification. Assets with the same content are one
 * entry: the first sorted name stays `file`, the rest become sorted aliases, so
 * an alias ref still resolves.
 */
export async function registryFromManifest({ workdir, manifest } = {}) {
  const root = assertWorkdir(workdir);
  if (manifest === null || typeof manifest !== 'object') {
    throw new AssetRegistryError('manifest-invalid', 'asset manifest is required', { detail: 'manifest' });
  }
  try {
    assertManifestRepresentable(manifest);
  } catch (error) {
    throw new AssetRegistryError('manifest-invalid', error.message, { detail: error.detail ?? 'asset-set' });
  }
  const fullMd = await readFullMd(root);
  const scanned = scanAssetRefs(fullMd);
  const refCounts = new Map();
  for (const [ref, count] of scanned.refs) refCounts.set(normalizeRef(ref), count);

  const groups = new Map();
  for (const asset of manifest.assets) {
    const name = String(asset.name);
    const sha256 = String(asset.sha256);
    if (!groups.has(sha256)) {
      groups.set(sha256, { names: [], origin: asset.origin ?? null, bytes: asset.bytes, sha256 });
    }
    const group = groups.get(sha256);
    group.names.push(name);
    if (group.origin === null && asset.origin !== undefined) group.origin = asset.origin;
  }

  const ordered = [...groups.values()].sort((left, right) => {
    const a = [...left.names].sort()[0];
    const b = [...right.names].sort()[0];
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const images = [];
  let seq = 0;
  for (const group of ordered) {
    const names = [...group.names].sort();
    const file = `media/${names[0]}`;
    const aliases = names.slice(1).map((name) => `media/${name}`);
    const refs = names.reduce((total, name) => total + (refCounts.get(`media/${name}`) ?? 0), 0);
    seq += 1;
    images.push(finalizeEntry({
      assetId: assetIdFromSha256(group.sha256),
      file,
      aliases,
      origin: group.origin,
      bytes: group.bytes,
      sha256: group.sha256,
      format: formatOf(file),
      role: defaultRole(mediaExtensionOf(names[0])),
      page: null,
      refs,
      seq,
      verification: await verifyFile(root, file, { bytes: group.bytes, sha256: group.sha256 }),
    }));
  }

  const registry = finalizeRegistry({
    doc: path.basename(root),
    source: manifest.source?.name ?? null,
    'source-format': manifest.format ?? null,
    'source-sha256': String(manifest.source?.sha256 ?? '').slice(0, 12) || null,
    'source-sha256-full': manifest.source?.sha256 ?? null,
    'tool-version': REGISTRY_TOOL_VERSION,
    images,
    discarded: [],
    stats: {
      deduped: manifest.assets.length - groups.size,
      missing: images.filter((image) => image.verification.status === 'missing').length,
      disposition: emptyDisposition(),
    },
  });
  return registry;
}

/**
 * Normalize a MinerU registry (S2's locator entries) into the unified schema.
 *
 * Each locator entry gets a locator-derived assetId, its normalized locator as
 * origin, its page, its extension as format, zero refs (no markdown input here)
 * and its verification preserved. Repeated locators are deduped keeping the
 * minimum seq and the union of refs.
 */
export function registryFromMineru({ workdir, registry, source, sourceFormat } = {}) {
  const root = assertWorkdir(workdir);
  if (registry === null || typeof registry !== 'object') {
    throw new AssetRegistryError('registry-invalid', 'MinerU registry is required', { detail: 'registry' });
  }
  const sha256Full = String(source?.sha256Full ?? '').toLowerCase();
  if (!HASH64.test(sha256Full)) {
    throw new AssetRegistryError('registry-invalid', 'source.sha256Full must be 64 hex characters', { detail: 'source-sha256-full' });
  }
  if (typeof sourceFormat !== 'string' || sourceFormat === '') {
    throw new AssetRegistryError('registry-invalid', 'sourceFormat is required', { detail: 'source-format' });
  }
  const grouped = new Map();
  let merged = 0;
  for (const raw of Array.isArray(registry.images) ? registry.images : []) {
    const file = String(raw?.file ?? '');
    if (!isLocatorRef(file)) {
      throw new AssetRegistryError('registry-invalid', `MinerU image file is not a locator: ${displayPath(file)}`, { detail: 'image-file' });
    }
    const locator = normalizeLocator(file);
    const seq = Number.isInteger(raw.seq) ? raw.seq : null;
    const refs = Number.isInteger(raw.refs) && raw.refs >= 0 ? raw.refs : 0;
    const prior = grouped.get(locator);
    if (!prior) {
      grouped.set(locator, {
        seq,
        refs,
        page: Number.isInteger(raw.page) ? raw.page : null,
        verification: raw.verification,
        aliases: [],
      });
      continue;
    }
    merged += 1;
    if (seq !== null && (prior.seq === null || seq < prior.seq)) prior.seq = seq;
    prior.refs += refs;
    if (prior.verification === undefined && raw.verification !== undefined) prior.verification = raw.verification;
    const rawAlias = String(file);
    if (normalizeRef(rawAlias) !== normalizeRef(`mineru-locator::${locator}`) && !prior.aliases.includes(rawAlias)) {
      prior.aliases.push(rawAlias);
    }
  }

  const images = [...grouped.entries()].map(([locator, group]) => finalizeEntry({
    assetId: assetIdFromLocator(locator),
    file: `mineru-locator::${locator}`,
    aliases: group.aliases,
    origin: locator,
    bytes: null,
    sha256: null,
    format: formatOf(locator),
    role: defaultRole(mediaExtensionOf(locator)),
    page: group.page,
    refs: group.refs,
    seq: group.seq,
    verification: group.verification,
  }));

  return finalizeRegistry({
    doc: registry.doc ?? path.basename(root),
    source: source?.name ?? registry.source ?? null,
    'source-format': sourceFormat,
    'source-sha256': sha256Full.slice(0, 12),
    'source-sha256-full': sha256Full,
    'tool-version': registry['tool-version'] ?? REGISTRY_TOOL_VERSION,
    images,
    discarded: Array.isArray(registry.discarded) ? registry.discarded : [],
    stats: {
      deduped: merged,
      disposition: normalizeDisposition(registry.stats?.disposition),
    },
  });
}

function definedOnly(object) {
  const out = {};
  for (const [key, value] of Object.entries(object ?? {})) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function mergeEntry(base, incoming) {
  const merged = { ...base, ...definedOnly(incoming) };
  merged.assetId = base.assetId;
  merged.seq = base.seq ?? incoming.seq ?? null;
  merged['asset-ref'] = base['asset-ref'] ?? incoming['asset-ref'] ?? null;
  merged.aliases = sortedUnique([...(base.aliases ?? []), ...(incoming.aliases ?? [])]);
  if (merged.bytes == null) merged.bytes = base.bytes ?? incoming.bytes ?? null;
  if (merged.sha256 == null) merged.sha256 = base.sha256 ?? incoming.sha256 ?? null;
  const incomingClassification = incoming.classification !== undefined && incoming.classification !== null;
  if (!incomingClassification) {
    merged.verification = base.verification ?? incoming.verification;
    merged.classification = base.classification ?? incoming.classification ?? null;
    merged.action = base.action ?? incoming.action ?? null;
    merged.converted = base.converted ?? incoming.converted ?? null;
    merged.refs = Number.isInteger(base.refs) ? base.refs : incoming.refs;
  }
  return merged;
}

/**
 * Merge two registries keyed by assetId.
 *
 * Incoming structural fields win, except that `seq` and `asset-ref` are always
 * preserved and `verification`, `classification`, `action`, `converted` and
 * `refs` survive unless the incoming entry carries a new classification. Aliases are unioned
 * and sorted, top-level `discarded` is unioned and deduped by assetId, base
 * stats stay registry-owned while `stats.disposition` is S4-owned, and images
 * are ordered by assetId. Merging twice equals merging once.
 */
export function mergeRegistry(existing, incoming) {
  const left = existing ? finalizeRegistry(existing) : null;
  const right = incoming ? finalizeRegistry(incoming) : null;
  if (!left && !right) return emptyRegistry();
  const byId = new Map();
  for (const entry of left?.images ?? []) byId.set(entry.assetId, entry);
  for (const entry of right?.images ?? []) {
    const base = byId.get(entry.assetId);
    byId.set(entry.assetId, base ? mergeEntry(base, entry) : entry);
  }
  const images = [...byId.values()].sort(byAssetId);
  // A preserved seq must win over an incoming one: reserve every seq owned by
  // the base registry first, then renumber only the colliding new entries.
  const baseIds = new Set((left?.images ?? []).map((entry) => entry.assetId));
  const used = new Set();
  let next = Math.max(0, ...images.map((entry) => (Number.isInteger(entry.seq) ? entry.seq : 0))) + 1;
  for (const entry of images) {
    if (!baseIds.has(entry.assetId)) continue;
    if (Number.isInteger(entry.seq)) used.add(entry.seq);
  }
  for (const entry of images) {
    if (baseIds.has(entry.assetId)) continue;
    if (Number.isInteger(entry.seq) && !used.has(entry.seq)) {
      used.add(entry.seq);
      continue;
    }
    entry.seq = next;
    used.add(next);
    next += 1;
  }
  const disposition = isEmptyDisposition(right?.stats?.disposition)
    ? normalizeDisposition(left?.stats?.disposition)
    : normalizeDisposition(right?.stats?.disposition);
  return finalizeRegistry({
    doc: right?.doc ?? left?.doc ?? null,
    source: right?.source ?? left?.source ?? null,
    'source-format': right?.['source-format'] ?? left?.['source-format'] ?? null,
    'source-sha256': right?.['source-sha256'] ?? left?.['source-sha256'] ?? null,
    'source-sha256-full': right?.['source-sha256-full'] ?? left?.['source-sha256-full'] ?? null,
    'tool-version': right?.['tool-version'] ?? left?.['tool-version'] ?? REGISTRY_TOOL_VERSION,
    images,
    discarded: [...(left?.discarded ?? []), ...(right?.discarded ?? [])],
    stats: {
      deduped: Math.max(left?.stats?.deduped ?? 0, right?.stats?.deduped ?? 0),
      dangling: right?.stats?.dangling ?? left?.stats?.dangling ?? 0,
      missing: right?.stats?.missing ?? left?.stats?.missing ?? 0,
      disposition,
    },
  });
}

/** Re-count markdown refs per entry after a merge or a markdown rewrite. */
export function refreshRefs(registry, fullMd) {
  const counts = new Map();
  for (const [ref, count] of scanAssetRefs(fullMd).refs) {
    const entry = resolveRef(ref, registry);
    if (!entry) continue;
    counts.set(entry.assetId, (counts.get(entry.assetId) ?? 0) + count);
  }
  for (const image of registry?.images ?? []) image.refs = counts.get(image.assetId) ?? 0;
  return registry;
}

/**
 * Validate one registry against the workdir and the current markdown.
 *
 * Returns `{ stats, problems }`; `problems` is the pinned problem->code mapping
 * (registry-invalid / asset-missing / hash-mismatch / dangling-reference) and a
 * count never throws. `workdir` is the explicit root for workdir-relative entry
 * paths; it is never inferred from `fullMd` (the markdown text).
 */
export async function validateRegistry(registry, { workdir, fullMd } = {}) {
  const problems = [];
  if (registry === null || typeof registry !== 'object' || Array.isArray(registry)) {
    return {
      stats: emptyStats(),
      problems: [problem('registry-shape', 'registry must be an object')],
    };
  }
  let root = null;
  if (typeof workdir !== 'string' || workdir === '') {
    problems.push(problem('registry-shape', 'workdir is required to validate entry paths'));
  } else {
    root = path.resolve(workdir);
  }
  if (typeof fullMd !== 'string') {
    problems.push(problem('registry-shape', 'fullMd must be the markdown text'));
  }
  if (!Array.isArray(registry.images)) {
    problems.push(problem('registry-shape', 'registry.images must be an array'));
  }

  const seen = new Set();
  let missing = 0;
  for (const [index, entry] of (registry.images ?? []).entries()) {
    if (entry === null || typeof entry !== 'object') {
      problems.push(problem('registry-entry', `image ${index} is not an object`));
      continue;
    }
    if (typeof entry.assetId !== 'string' || !ASSET_ID.test(entry.assetId)) {
      problems.push(problem('registry-entry', `image ${index} has no valid assetId`, entry.assetId ?? null));
    } else if (seen.has(entry.assetId)) {
      problems.push(problem('registry-duplicate-asset', `duplicate assetId ${entry.assetId}`));
    } else {
      seen.add(entry.assetId);
    }
    const label = entry.assetId ?? `image ${index}`;
    if (entry.file == null && entry['asset-ref'] == null) {
      problems.push(problem('registry-entry', `${label} has neither file nor asset-ref`));
    }
    const checked = new Set();
    for (const [kind, relative] of [['file', entry.file], ['asset-ref', entry['asset-ref']]]) {
      if (typeof relative !== 'string' || relative === '' || isLocatorRef(relative)) continue;
      if (checked.has(relative)) continue;
      checked.add(relative);
      const display = displayPath(relative);
      if (!root) continue;
      const resolved = resolveInside(root, relative);
      if (!resolved) {
        problems.push(problem('registry-path', `${display} is not workdir-relative`, display));
        missing += 1;
        continue;
      }
      let data;
      try {
        data = await readFile(resolved);
      } catch {
        problems.push(problem(kind === 'file' ? 'asset-file-missing' : 'asset-ref-missing', `${display} does not exist`, display));
        missing += 1;
        continue;
      }
      if (kind !== 'file') continue;
      if (Number.isInteger(entry.bytes) && data.length !== entry.bytes) {
        problems.push(problem('asset-bytes-mismatch', `${display} is ${data.length} bytes, registry says ${entry.bytes}`, display));
      }
      if (typeof entry.sha256 === 'string' && sha256Hex(data) !== entry.sha256) {
        problems.push(problem('asset-hash-mismatch', `${display} sha256 does not match the registry`, display));
      }
    }
  }

  let dangling = 0;
  if (typeof fullMd === 'string') {
    for (const ref of scanAssetRefs(fullMd).refs.keys()) {
      if (resolveRef(ref, registry)) continue;
      problems.push(problem('ref-dangling', `markdown reference does not resolve: ${displayPath(ref)}`, displayPath(ref)));
      dangling += 1;
    }
  }
  return { stats: baseStats(registry, { dangling, missing }), problems };
}
