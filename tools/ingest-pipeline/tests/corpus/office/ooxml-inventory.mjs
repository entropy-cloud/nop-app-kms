#!/usr/bin/env node
/**
 * Minimal, dependency-free OOXML source inventory.
 *
 * Reads an OOXML package (docx/xlsx/pptx) from memory with a small ZIP
 * central-directory reader on node:zlib and reports the structural counts the
 * format support matrix compares a conversion against. Nothing is extracted to
 * disk and no npm package is involved.
 *
 * Refusal codes (ZipError.code), stable for callers and tests:
 *   zip-invalid        not a ZIP, a truncated archive, or an inconsistent entry
 *   zip64-unsupported  ZIP64 markers (not needed by the corpus, not parsed)
 *   zip-encrypted      an encrypted entry
 *   zip-too-large      over one of the named caps
 */
import { inflateRawSync } from 'node:zlib';

/** Named caps: enforced on the declared sizes and on the actual inflated output. */
export const ZIP_LIMITS = Object.freeze({
  MAX_ENTRIES: 4096,
  MAX_ENTRY_BYTES: 64 * 1024 * 1024,
  MAX_TOTAL_BYTES: 256 * 1024 * 1024,
});

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EXTRA_ID = 0x0001;
const EOCD_MIN_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
const CENTRAL_HEADER_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const FLAG_ENCRYPTED = 0x1;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

export class ZipError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
    this.detail = detail ?? null;
  }
}

function hasZip64Extra(bytes, start, length) {
  let offset = start;
  const end = start + length;
  while (offset + 4 <= end) {
    const id = bytes.readUInt16LE(offset);
    const size = bytes.readUInt16LE(offset + 2);
    if (id === ZIP64_EXTRA_ID) return true;
    offset += 4 + size;
  }
  return false;
}

function findEocd(bytes) {
  const first = Math.max(0, bytes.length - (EOCD_MIN_BYTES + MAX_COMMENT_BYTES));
  for (let offset = bytes.length - EOCD_MIN_BYTES; offset >= first; offset -= 1) {
    if (bytes.readUInt32LE(offset) !== EOCD_SIG) continue;
    if (offset + EOCD_MIN_BYTES + bytes.readUInt16LE(offset + 20) === bytes.length) return offset;
  }
  throw new ZipError('zip-invalid', 'no end-of-central-directory record', 'eocd');
}

/**
 * Parse the central directory of an in-memory ZIP.
 * Returns { entries: Map<name, meta>, read(name), limits }.
 */
export function openZip(input, { limits = ZIP_LIMITS } = {}) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const eocd = findEocd(bytes);
  const entryCount = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  const hasLocator = eocd >= 20 && bytes.readUInt32LE(eocd - 20) === ZIP64_LOCATOR_SIG;
  if (hasLocator || entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new ZipError('zip64-unsupported', 'ZIP64 archives are not supported', 'zip64');
  }
  if (entryCount > limits.MAX_ENTRIES) {
    throw new ZipError('zip-too-large', `archive declares ${entryCount} entries (cap ${limits.MAX_ENTRIES})`, 'entries');
  }
  if (centralOffset + centralSize > bytes.length) {
    throw new ZipError('zip-invalid', 'central directory extends past the archive end', 'central-directory');
  }

  const entries = new Map();
  const state = { readBytes: 0 };
  let declaredTotal = 0;
  let offset = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + CENTRAL_HEADER_BYTES > bytes.length || bytes.readUInt32LE(offset) !== CENTRAL_SIG) {
      throw new ZipError('zip-invalid', `central directory entry ${index} is truncated`, 'central-entry');
    }
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const size = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    const next = offset + CENTRAL_HEADER_BYTES + nameLength + extraLength + commentLength;
    if (next > bytes.length) {
      throw new ZipError('zip-invalid', `central directory entry ${index} extends past the archive end`, 'central-entry');
    }
    const name = bytes.toString('utf8', offset + CENTRAL_HEADER_BYTES, offset + CENTRAL_HEADER_BYTES + nameLength);
    if (
      compressedSize === 0xffffffff ||
      size === 0xffffffff ||
      localOffset === 0xffffffff ||
      hasZip64Extra(bytes, offset + CENTRAL_HEADER_BYTES + nameLength, extraLength)
    ) {
      throw new ZipError('zip64-unsupported', `entry uses ZIP64 fields: ${name}`, 'zip64-entry');
    }
    if (flags & FLAG_ENCRYPTED) {
      throw new ZipError('zip-encrypted', `entry is encrypted: ${name}`, 'encrypted');
    }
    if (method !== METHOD_STORED && method !== METHOD_DEFLATE) {
      throw new ZipError('zip-invalid', `unsupported compression method ${method}: ${name}`, 'method');
    }
    if (size > limits.MAX_ENTRY_BYTES) {
      throw new ZipError('zip-too-large', `${name} declares ${size} bytes (cap ${limits.MAX_ENTRY_BYTES})`, 'entry-bytes');
    }
    declaredTotal += size;
    if (declaredTotal > limits.MAX_TOTAL_BYTES) {
      throw new ZipError('zip-too-large', `archive declares ${declaredTotal} bytes (cap ${limits.MAX_TOTAL_BYTES})`, 'total-bytes');
    }
    // Directory entries carry no data; keeping them out of the map keeps
    // media/slide/sheet counting honest.
    if (!name.endsWith('/')) {
      entries.set(name, { name, method, compressedSize, size, localOffset });
    }
    offset = next;
  }

  return {
    entries,
    limits,
    names: () => [...entries.keys()],
    read(name) {
      const entry = entries.get(name);
      if (!entry) throw new ZipError('zip-invalid', `missing entry: ${name}`, 'missing-entry');
      const start = entry.localOffset;
      if (start + LOCAL_HEADER_BYTES > bytes.length || bytes.readUInt32LE(start) !== LOCAL_SIG) {
        throw new ZipError('zip-invalid', `local header is truncated: ${name}`, 'local-header');
      }
      const nameLength = bytes.readUInt16LE(start + 26);
      const extraLength = bytes.readUInt16LE(start + 28);
      const dataStart = start + LOCAL_HEADER_BYTES + nameLength + extraLength;
      const dataEnd = dataStart + entry.compressedSize;
      if (dataEnd > bytes.length) {
        throw new ZipError('zip-invalid', `entry data is truncated: ${name}`, 'entry-data');
      }
      const data = bytes.subarray(dataStart, dataEnd);
      let output;
      if (entry.method === METHOD_STORED) {
        if (entry.size !== data.length) {
          throw new ZipError('zip-invalid', `stored entry size mismatch: ${name}`, 'size-mismatch');
        }
        output = data;
      } else {
        try {
          output = inflateRawSync(data, { maxOutputLength: limits.MAX_ENTRY_BYTES });
        } catch (err) {
          if (err.code === 'ERR_BUFFER_TOO_LARGE') {
            throw new ZipError('zip-too-large', `${name} inflates beyond ${limits.MAX_ENTRY_BYTES} bytes`, 'inflated-entry');
          }
          throw new ZipError('zip-invalid', `cannot inflate ${name}: ${err.message}`, 'inflate');
        }
        if (output.length !== entry.size) {
          throw new ZipError('zip-invalid', `inflated size mismatch for ${name}`, 'size-mismatch');
        }
      }
      state.readBytes += output.length;
      if (state.readBytes > limits.MAX_TOTAL_BYTES) {
        throw new ZipError('zip-too-large', `read ${state.readBytes} bytes (cap ${limits.MAX_TOTAL_BYTES})`, 'read-bytes');
      }
      return output;
    },
  };
}

// ---------------------------------------------------------------------------
// OOXML inventory
// ---------------------------------------------------------------------------

/**
 * Strip XML namespace prefixes and comments so one local-name regex works for
 * every producer (`w:p`, `x:c`, `a:tbl`, ...).
 */
function normalizeXml(xml) {
  return xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<(\/?)([A-Za-z_][\w.-]*):/g, '<$1')
    .replace(/(\s)([A-Za-z_][\w.-]*):([A-Za-z_][\w.-]*)=/g, '$1$3=');
}

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9A-Fa-f]+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : entity.startsWith('#') ? Number.parseInt(entity.slice(1), 10) : NaN;
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
    }
  });
}

function count(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function emptyInventory() {
  return {
    mediaCount: 0,
    mediaNames: [],
    slides: 0,
    sheets: 0,
    sheetNames: [],
    nonEmptySheets: 0,
    headingStyles: 0,
    tables: 0,
    paragraphs: 0,
    mergedCells: 0,
  };
}

function mediaNames(zip, prefix) {
  return [...zip.entries.keys()].filter((name) => name.startsWith(prefix)).sort();
}

function readOptional(zip, name) {
  return zip.entries.has(name) ? zip.read(name).toString('utf8') : null;
}

function readRequired(zip, name) {
  if (!zip.entries.has(name)) throw new ZipError('zip-invalid', `missing required part: ${name}`, 'missing-part');
  return zip.read(name).toString('utf8');
}

/**
 * word/styles.xml -> Map<styleId, heading level>.
 * A style is a heading when its paragraph properties carry outlineLvl 0-8 or
 * its name/ID is Heading[1-6]/heading N.
 */
export function parseHeadingStyles(stylesXml) {
  const levels = new Map();
  if (!stylesXml) return levels;
  for (const chunk of normalizeXml(stylesXml).split(/<style\b/).slice(1)) {
    const end = chunk.indexOf('</style>');
    const body = end >= 0 ? chunk.slice(0, end) : chunk;
    const styleId = /\bstyleId="([^"]*)"/.exec(chunk)?.[1];
    if (!styleId) continue;
    let level = null;
    const outline = /\boutlineLvl\b[^>]*\bval="(\d+)"/.exec(body);
    if (outline && Number(outline[1]) <= 8) level = Number(outline[1]) + 1;
    if (level === null) {
      const name = /\bname\b[^>]*\bval="([^"]*)"/.exec(body)?.[1] ?? '';
      const named = /^heading\s+([1-6])$/i.exec(name.trim());
      const idMatch = /^Heading([1-6])$/.exec(styleId);
      if (named) level = Number(named[1]);
      else if (idMatch) level = Number(idMatch[1]);
    }
    if (level !== null) levels.set(styleId, level);
  }
  return levels;
}

function inventoryDocx(zip) {
  const documentXml = normalizeXml(readRequired(zip, 'word/document.xml'));
  const styleLevels = parseHeadingStyles(readOptional(zip, 'word/styles.xml'));
  const chunks = documentXml.split(/<p\b/).slice(1);
  let headingStyles = 0;
  for (const chunk of chunks) {
    const end = chunk.indexOf('</p>');
    const body = end >= 0 ? chunk.slice(0, end) : chunk;
    const direct = /\boutlineLvl\b[^>]*\bval="(\d+)"/.exec(body)?.[1];
    if (direct !== undefined) {
      if (Number(direct) <= 8) headingStyles += 1;
      continue;
    }
    const style = /\bpStyle\b[^>]*\bval="([^"]*)"/.exec(body)?.[1];
    if (style && styleLevels.has(style)) headingStyles += 1;
  }
  const names = mediaNames(zip, 'word/media/');
  return {
    ...emptyInventory(),
    mediaCount: names.length,
    mediaNames: names,
    headingStyles,
    tables: count(documentXml, /<tbl\b/g),
    paragraphs: chunks.length,
  };
}

function inventoryPptx(zip) {
  const slideNames = [...zip.entries.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  let tables = 0;
  for (const name of slideNames) {
    tables += count(normalizeXml(zip.read(name).toString('utf8')), /<tbl\b/g);
  }
  const names = mediaNames(zip, 'ppt/media/');
  return {
    ...emptyInventory(),
    mediaCount: names.length,
    mediaNames: names,
    slides: slideNames.length,
    tables,
  };
}

function parseSharedStrings(zip) {
  const xml = readOptional(zip, 'xl/sharedStrings.xml');
  if (!xml) return [];
  const strings = [];
  for (const match of normalizeXml(xml).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const text = [...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((part) => part[1]).join('');
    strings.push(decodeEntities(text));
  }
  return strings;
}

function sheetHasValue(xml, sharedStrings) {
  for (const match of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = match[1];
    const body = match[2] ?? '';
    const type = /\bt="([^"]*)"/.exec(attrs)?.[1];
    if (type === 'inlineStr') {
      const text = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((part) => part[1]).join('');
      if (decodeEntities(text).trim() !== '') return true;
      continue;
    }
    const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
    if (raw === undefined) continue;
    const value = type === 's' ? (sharedStrings[Number(raw)] ?? '') : decodeEntities(raw);
    if (value.trim() !== '') return true;
  }
  return false;
}

function inventoryXlsx(zip) {
  const workbook = normalizeXml(readRequired(zip, 'xl/workbook.xml'));
  const sheetNames = [...workbook.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((match) => decodeEntities(match[1]));
  const sharedStrings = parseSharedStrings(zip);
  const worksheetNames = [...zip.entries.keys()].filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name)).sort();
  let mergedCells = 0;
  let nonEmptySheets = 0;
  for (const name of worksheetNames) {
    const xml = normalizeXml(zip.read(name).toString('utf8'));
    mergedCells += count(xml, /<mergeCell\b/g);
    if (sheetHasValue(xml, sharedStrings)) nonEmptySheets += 1;
  }
  const names = mediaNames(zip, 'xl/media/');
  return {
    ...emptyInventory(),
    mediaCount: names.length,
    mediaNames: names,
    sheets: sheetNames.length,
    sheetNames,
    nonEmptySheets,
    mergedCells,
  };
}

/**
 * Inventory one OOXML package.
 * `sheetNames` is included beside `sheets` because the matrix's sheet-heading
 * marker compares converted headings against the real workbook sheet names.
 */
export function inventoryOoxml(input, format) {
  const zip = openZip(input);
  if (format === 'docx') return inventoryDocx(zip);
  if (format === 'xlsx') return inventoryXlsx(zip);
  if (format === 'pptx') return inventoryPptx(zip);
  throw new ZipError('zip-invalid', `not an OOXML format: ${format}`, 'format');
}
