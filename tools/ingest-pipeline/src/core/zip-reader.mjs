// src/core/zip-reader.mjs — bounded, dependency-free ZIP reader (node:zlib only).
//
// The single ZIP reader in the repo: the OOXML source inventory and the Office
// asset extractor both import it instead of carrying their own copy. It parses
// the central directory of an in-memory ZIP32 archive and inflates entries on
// demand under named caps, so a hostile or corrupt package is refused instead
// of exhausting memory.
//
// Refusal codes (ZipError.code), stable for callers and tests:
//   zip-invalid        not a ZIP, a truncated archive, an inconsistent entry, or
//                      a duplicate central-directory name
//   zip64-unsupported  ZIP64 markers (not needed by the corpus, not parsed)
//   zip-encrypted      an encrypted entry
//   zip-too-large      over one of the named caps

import { inflateRawSync } from 'node:zlib';

/**
 * Maximum declared `uncompressed / compressed` ratio of one entry.
 *
 * A ZIP bomb is a small archive that declares (and inflates to) a huge payload;
 * the byte caps alone let a 64 MiB entry hide behind a few kilobytes. A normal
 * document entry stays far below this (text is the worst case at roughly 10-30x,
 * media is already compressed); anything above it is refused before the entry is
 * inflated. The actual-output cap stays the backstop for a lying header.
 */
export const MAX_COMPRESSION_RATIO = 100;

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
 * Returns { entries: Map<name, meta>, limits, names(), read(name, { maxBytes }) }.
 *
 * `read` caps one entry at `min(maxBytes ?? MAX_ENTRY_BYTES, MAX_ENTRY_BYTES)` and
 * the archive at `MAX_TOTAL_BYTES` across all reads.
 */
export function openZip(input, { limits = ZIP_LIMITS } = {}) {
  let bytes;
  try {
    bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  } catch {
    throw new ZipError('zip-invalid', 'input is not a byte archive', 'input');
  }
  if (bytes.length < EOCD_MIN_BYTES) {
    throw new ZipError('zip-invalid', 'no end-of-central-directory record', 'eocd');
  }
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
    if (size > 0 && (compressedSize === 0 || size / compressedSize > MAX_COMPRESSION_RATIO)) {
      throw new ZipError(
        'zip-too-large',
        `${name} declares a ${compressedSize === 0 ? 'infinite' : Math.floor(size / compressedSize)}x compression ratio (cap ${MAX_COMPRESSION_RATIO}x)`,
        'compression-ratio',
      );
    }
    declaredTotal += size;
    if (declaredTotal > limits.MAX_TOTAL_BYTES) {
      throw new ZipError('zip-too-large', `archive declares ${declaredTotal} bytes (cap ${limits.MAX_TOTAL_BYTES})`, 'total-bytes');
    }
    // Directory entries carry no data; keeping them out of the map keeps
    // media/slide/sheet counting honest. A repeated file name is refused: the
    // last one must never silently win.
    if (!name.endsWith('/')) {
      if (entries.has(name)) {
        throw new ZipError('zip-invalid', `duplicate central-directory entry: ${name}`, 'duplicate-entry');
      }
      entries.set(name, { name, method, compressedSize, size, localOffset });
    }
    offset = next;
  }

  return {
    entries,
    limits,
    names: () => [...entries.keys()],
    read(name, { maxBytes } = {}) {
      const entry = entries.get(name);
      if (!entry) throw new ZipError('zip-invalid', `missing entry: ${name}`, 'missing-entry');
      const requested = Number.isInteger(maxBytes) && maxBytes > 0 ? maxBytes : limits.MAX_ENTRY_BYTES;
      const cap = Math.min(requested, limits.MAX_ENTRY_BYTES);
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
        if (data.length > cap) {
          throw new ZipError('zip-too-large', `${name} is ${data.length} bytes (cap ${cap})`, 'entry-cap');
        }
        output = data;
      } else {
        try {
          output = inflateRawSync(data, { maxOutputLength: cap });
        } catch (err) {
          if (err.code === 'ERR_BUFFER_TOO_LARGE') {
            throw new ZipError('zip-too-large', `${name} inflates beyond ${cap} bytes`, 'inflated-entry');
          }
          throw new ZipError('zip-invalid', `cannot inflate ${name}: ${err.message}`, 'inflate');
        }
        if (output.length !== entry.size) {
          throw new ZipError('zip-invalid', `inflated size mismatch for ${name}`, 'size-mismatch');
        }
        if (output.length > cap) {
          throw new ZipError('zip-too-large', `${name} inflates to ${output.length} bytes (cap ${cap})`, 'entry-cap');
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
