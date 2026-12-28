// src/core/office-security.mjs - untrusted-input threat contract and archive pre-scan.
//
// One module owns the security decisions shared by the Office conversion paths:
// the threat table (one row per threat with its guard and observable outcome),
// the internal SecurityError vocabulary and the bounded archive inspection both
// the JVM adapter and the JS converters run before a parser sees the bytes.
//
// The internal codes are not the caller-facing ones: each conversion boundary
// maps them onto its own error type (see mapSecurityError in office-engine.mjs,
// office-assets.mjs and legacy-convert.mjs). Oversize/traversal/timeout/memory/
// JVM-heap rows already name the boundary code because their guard lives at the
// boundary, not in this module.

import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

import { ZIP_LIMITS, ZipError, openZip } from './zip-reader.mjs';

/** Internal pre-scan codes. Boundary error types map these onto their own. */
export const SECURITY_ERROR_CODES = Object.freeze([
  'zip-too-large',
  'zip-invalid',
  'xml-entity-unsupported',
  'archive-nested',
]);

/** Inner archives are descended at depths 1 and 2; an archive at depth 3 is refused.
 *  Depth 2 is legitimate business content: real documents nest OOXML packages
 *  (a docx embedding a docx that embeds an xlsx) — refusing depth 2 failed such
 *  inputs with archive-nested (2026-12-28; docs/bugs/ of the kms repo).
 *  The zip-bomb guard (per-entry ratio + total-bytes cap) still bounds every
 *  level the scan descends into. */
export const MAX_ARCHIVE_DEPTH = 3;

/** The OLE2 compound-file magic (legacy .doc/.xls/.ppt and embedded objects). */
export const OLE2_MAGIC = Object.freeze([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const ZIP_LOCAL_SIG = 0x04034b50;

export class SecurityError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'SecurityError';
    this.code = code;
    if (extra.detail !== undefined) this.detail = extra.detail;
    if (extra.parts !== undefined) this.parts = extra.parts;
  }
}

/**
 * The threat contract: one row per threat.
 *
 * `code` is the internal SecurityError code for the rows that this module can
 * raise (zip bomb, XML entity, nested archive); the other rows already name the
 * boundary code their guard produces. `appliesTo` is the parser family the
 * threat targets (`js`, `jvm` or `both`) and `fixture` names the hostile fixture
 * family in tests/corpus/office/hostile/manifest.yaml. The macro row has no code
 * at all: a macro-enabled file is detected, recorded in the log and never
 * extracted (a warning, not a refusal).
 */
export const THREATS = Object.freeze([
  Object.freeze({
    id: 'zip-bomb',
    threat: 'zip bomb',
    guard: 'per-entry compression ratio plus the existing ZIP caps',
    code: 'zip-too-large',
    appliesTo: 'both',
    fixture: 'ratio-bomb',
  }),
  Object.freeze({
    id: 'xml-entity',
    threat: 'XML entity expansion',
    guard: 'XML pre-scan refuses any part declaring DOCTYPE/ENTITY',
    code: 'xml-entity-unsupported',
    appliesTo: 'both',
    fixture: 'entity-utf16',
  }),
  Object.freeze({
    id: 'macro',
    threat: 'macro-enabled file',
    guard: 'detect, record in the log, never extract',
    code: null,
    record: 'macros',
    appliesTo: 'both',
    fixture: 'macro-docx + macro-odf',
  }),
  Object.freeze({
    id: 'oversize',
    threat: 'oversize input',
    guard: 'engines.office.max-input-bytes',
    code: 'input-invalid',
    appliesTo: 'both',
    fixture: 'oversize',
  }),
  Object.freeze({
    id: 'traversal',
    threat: 'path traversal',
    guard: 'single-segment media-name rule',
    code: 'asset-unsafe',
    appliesTo: 'js',
    fixture: 'traversal',
  }),
  Object.freeze({
    id: 'nested',
    threat: 'nested archive',
    guard: 'MAX_ARCHIVE_DEPTH',
    code: 'archive-nested',
    appliesTo: 'both',
    fixture: 'nested',
  }),
  Object.freeze({
    id: 'timeout',
    threat: 'parser timeout',
    guard: 'worker timeout',
    code: 'timeout',
    appliesTo: 'js',
    fixture: 'busy-loop',
  }),
  Object.freeze({
    id: 'memory',
    threat: 'memory exhaustion',
    guard: 'worker resource limit',
    code: 'memory-limit',
    appliesTo: 'js',
    fixture: 'heap-allocator',
  }),
  Object.freeze({
    id: 'jvm-heap',
    threat: 'JVM heap exhaustion',
    guard: "NOP_CLI_OPTS=-Xmx<heap>m plus the existing process-group kill",
    code: 'engine-failed',
    appliesTo: 'jvm',
    fixture: 'jvm-oom',
  }),
]);

/** One threat row by id. */
export function threat(id) {
  return THREATS.find((row) => row.id === id) ?? null;
}

/** True when `bytes` starts with the ZIP local-file-header magic. */
export function hasZipMagic(bytes) {
  return bytes.length >= 4 && bytes.readUInt32LE(0) === ZIP_LOCAL_SIG;
}

/** True when `bytes` starts with the OLE2 compound-file magic. */
export function hasOle2Magic(bytes) {
  return bytes.length >= OLE2_MAGIC.length && OLE2_MAGIC.every((byte, index) => bytes[index] === byte);
}

/**
 * Read at most `maxBytes` from a file.
 *
 * Refuses with the ZIP-cap code (detail `input-bytes`) when the file is bigger:
 * an input larger than the archive budget cannot be a valid archive anyway, and
 * the read itself must never be unbounded.
 */
export async function readFileBounded(file, maxBytes = ZIP_LIMITS.MAX_TOTAL_BYTES) {
  const handle = await open(file, 'r');
  try {
    const chunks = [];
    let total = 0;
    const chunk = Buffer.alloc(64 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new SecurityError('zip-too-large', `input exceeds ${maxBytes} bytes`, { detail: 'input-bytes' });
      }
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks);
  } finally {
    await handle.close();
  }
}

// ---------------------------------------------------------------------------
// Archive pre-scan (inspectArchive)
// ---------------------------------------------------------------------------

const XML_EXTENSIONS = Object.freeze(['.xml', '.rels', '.vml']);
const MACRO_PART_RE = /^(?:word|xl|ppt)\/vbaProject\.bin$/i;
const ODF_MACRO_PREFIXES = Object.freeze(['Basic/', 'Scripts/']);
const ENTITY_RE = /<!(?:DOCTYPE|ENTITY)\b/i;
const DECLARATION_BYTES = 256;
const SNIFF_BYTES = 512;
const CACHE_LIMIT = 64;

const INSPECTION_CACHE = new Map();

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Decode one XML-ish part by BOM or the XML declaration encoding. */
export function decodeXmlText(bytes) {
  let data = bytes;
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    return data.subarray(2).toString('utf16le');
  }
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    return swapPairs(data.subarray(2)).toString('utf16le');
  }
  if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    data = data.subarray(3);
  }
  // The declaration is ASCII-compatible in every supported encoding, so the
  // encoding name can be read before choosing the decoder.
  const head = data.subarray(0, DECLARATION_BYTES).toString('latin1');
  const declared = /<\?xml[^>]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1]?.toLowerCase();
  if (declared === 'utf-16' || declared === 'utf-16le') return data.toString('utf16le');
  if (declared === 'utf-16be') return swapPairs(data).toString('utf16le');
  return data.toString('utf8');
}

function swapPairs(bytes) {
  const even = bytes.length - (bytes.length % 2);
  const swapped = Buffer.alloc(even);
  for (let index = 0; index < even; index += 2) {
    swapped[index] = bytes[index + 1];
    swapped[index + 1] = bytes[index];
  }
  return swapped;
}

const isXmlPart = (name, text) => {
  const lower = name.toLowerCase();
  if (XML_EXTENSIONS.some((extension) => lower.endsWith(extension))) return true;
  const trimmed = text.trimStart();
  return trimmed.startsWith('<?xml') || trimmed.startsWith('<');
};

/**
 * Scan one in-memory archive tree and return what the guards observed.
 *
 * - `entries` is `[{name, compressedBytes, uncompressedBytes}]` from the
 *   central directory (declared sizes), for every archive level descended.
 * - `totalBytes` is the actual inflated byte count of the whole scan, nested
 *   levels included.
 * - `entityParts` lists the parts that declare DOCTYPE/ENTITY; the caller
 *   refuses them (`assertNoEntityParts`), so the scan itself can report all of
 *   them.
 * - `macros` is the sorted list of macro parts, `'undetected-legacy'` for an
 *   OLE2 compound file, or an empty list.
 *
 * A top-level archive with ZIP magic must parse: its ZipError becomes one
 * SecurityError. A nested entry with ZIP magic but an unparsable central
 * directory is opaque data - it is not descended into and not an error.
 */
export function inspectArchive(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const state = { entries: [], totalBytes: 0, entityParts: [], macroParts: [] };
  // An OLE2 compound file has no ZIP structure to scan: no CFB macro scanner
  // exists yet, so the only honest record is that macros are undetected there.
  const legacy = hasOle2Magic(bytes);
  if (!legacy) scanLevel(bytes, 0, state);
  return freezeInspection({
    macros: legacy ? 'undetected-legacy' : state.macroParts.sort(),
    entityParts: state.entityParts,
    entries: state.entries,
    totalBytes: state.totalBytes,
  });
}

function freezeInspection(result) {
  for (const entry of result.entries) Object.freeze(entry);
  if (Array.isArray(result.macros)) Object.freeze(result.macros);
  Object.freeze(result.entries);
  Object.freeze(result.entityParts);
  return Object.freeze(result);
}

function scanLevel(bytes, depth, state) {
  if (!hasZipMagic(bytes)) return;

  let zip;
  try {
    zip = openZip(bytes);
  } catch (error) {
    if (depth === 0 && error instanceof ZipError) throw toSecurityError(error);
    return; // nested, unparsable: opaque data, depth not increased
  }

  for (const entry of zip.entries.values()) {
    let data;
    try {
      data = zip.read(entry.name);
    } catch (error) {
      throw toSecurityError(error);
    }
    state.totalBytes += data.length;
    if (state.totalBytes > zip.limits.MAX_TOTAL_BYTES) {
      throw new SecurityError('zip-too-large', `pre-scan read ${state.totalBytes} bytes (cap ${zip.limits.MAX_TOTAL_BYTES})`, {
        detail: 'scan-bytes',
      });
    }
    state.entries.push({ name: entry.name, compressedBytes: entry.compressedSize, uncompressedBytes: entry.size });

    if (MACRO_PART_RE.test(entry.name)) state.macroParts.push(entry.name);
    if (ODF_MACRO_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) state.macroParts.push(entry.name);

    // Sniff on a decoded prefix first so a large binary media part is never
    // decoded into a full string just to be scanned.
    if (isXmlPart(entry.name, decodeXmlText(data.subarray(0, SNIFF_BYTES)))) {
      if (ENTITY_RE.test(decodeXmlText(data))) state.entityParts.push(entry.name);
    }

    if (hasZipMagic(data)) {
      const nextDepth = depth + 1;
      if (nextDepth >= MAX_ARCHIVE_DEPTH) {
        throw new SecurityError(
          'archive-nested',
          `nested archive at depth ${nextDepth} exceeds the limit ${MAX_ARCHIVE_DEPTH}: ${entry.name}`,
          { detail: 'depth' },
        );
      }
      scanLevel(data, nextDepth, state);
    }
  }
}

function toSecurityError(error) {
  if (error instanceof SecurityError) return error;
  if (error instanceof ZipError) {
    if (error.code === 'zip-too-large') {
      return new SecurityError('zip-too-large', error.message, { detail: error.detail ?? 'zip' });
    }
    // zip64-unsupported / zip-encrypted / zip-invalid all collapse to the one
    // boundary code; the detail keeps the original code for the caller.
    return new SecurityError('zip-invalid', error.message, { detail: error.code === 'zip-invalid' ? (error.detail ?? 'zip-invalid') : error.code });
  }
  return error;
}

/**
 * Cached `inspectArchive` keyed by the input sha256 within one run, so the
 * assets and engine call sites scan the same bytes once.
 */
export function inspectArchiveCached(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const key = sha256(bytes);
  const cached = INSPECTION_CACHE.get(key);
  if (cached) {
    if (cached.error) throw cached.error;
    return cached.value;
  }
  try {
    const value = inspectArchive(bytes);
    remember(key, { value });
    return value;
  } catch (error) {
    remember(key, { error });
    throw error;
  }
}

function remember(key, record) {
  if (INSPECTION_CACHE.size >= CACHE_LIMIT) {
    const oldest = INSPECTION_CACHE.keys().next().value;
    INSPECTION_CACHE.delete(oldest);
  }
  INSPECTION_CACHE.set(key, record);
}

/** Drop the per-run inspection cache (tests and long-lived processes). */
export function clearInspectionCache() {
  INSPECTION_CACHE.clear();
}

/** Refuse an inspection whose XML parts declare entities. */
export function assertNoEntityParts(inspection) {
  if (inspection.entityParts.length === 0) return inspection;
  throw new SecurityError(
    'xml-entity-unsupported',
    `XML part(s) declare a DOCTYPE/ENTITY: ${inspection.entityParts.join(', ')}`,
    { detail: 'xml-entity', parts: inspection.entityParts.slice() },
  );
}

/** The log value of an inspection's macro finding: true, false or 'undetected-legacy'. */
export function macroRecord(macros) {
  if (macros === 'undetected-legacy') return 'undetected-legacy';
  return Array.isArray(macros) && macros.length > 0;
}
