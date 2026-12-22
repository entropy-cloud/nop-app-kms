// src/zip.mjs — the dependency-free ZIP writer.
//
// One deterministic pass: regular files under a real root (and explicitly
// injected extra entries) are archived in sorted POSIX path order with a local
// header, a data descriptor and a central directory. Entries are deflated when
// that shrinks them, stored otherwise. ZIP64 is deliberately refused through
// `limits` instead of silently truncating.

import { createHash } from 'node:crypto';
import { lstat, open, readdir, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

const LOCAL_HEADER_SIG = 0x04034b50;
const CENTRAL_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const DATA_DESCRIPTOR_SIG = 0x08074b50;

const VERSION_NEEDED = 20;
const VERSION_MADE_BY = 20;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

const DEFAULT_LIMITS = Object.freeze({ maxEntries: 65535, maxBytes: 0xffffffff });

const ROOT_PREFIX_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*\/$/;

export class ZipPathError extends Error {
  constructor(archivePath, reason) {
    super(`Cannot archive ${JSON.stringify(archivePath)}: ${reason}`);
    this.name = 'ZipPathError';
    this.code = 'zip-path-error';
    this.details = { path: archivePath, reason };
  }
}

export class ZipLimitError extends Error {
  constructor(limit, max, actual) {
    super(`ZIP limit ${limit} exceeded: ${actual} > ${max}`);
    this.name = 'ZipLimitError';
    this.code = 'zip-limit-exceeded';
    this.details = { limit, max, actual };
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function isExcluded(archivePath, exclude) {
  for (const raw of exclude) {
    if (typeof raw !== 'string' || raw === '') continue;
    const pattern = raw.split(path.sep).join('/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (pattern === '') continue;
    if (archivePath === pattern || archivePath.startsWith(`${pattern}/`)) return true;
  }
  return false;
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

async function walkFiles(root, dir, out) {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const archivePath = toPosix(path.relative(root, full));
    if (entry.isSymbolicLink()) throw new ZipPathError(archivePath, 'symlink');
    if (entry.isDirectory()) {
      await walkFiles(root, full, out);
    } else if (entry.isFile()) {
      const info = await lstat(full);
      out.push({ archivePath, sourcePath: full, mtimeMs: info.mtimeMs });
    }
  }
}

// Every regular file under `root`, sorted by POSIX relative path. Shared with
// the packager so the manifest and the archive enumerate the same set.
export async function listArchiveFiles(root) {
  const files = [];
  await walkFiles(root, root, files);
  return files.sort((a, b) => (a.archivePath < b.archivePath ? -1 : a.archivePath > b.archivePath ? 1 : 0));
}

function dosDateTime(ms) {
  const date = new Date(ms);
  let year = date.getUTCFullYear();
  let month = date.getUTCMonth() + 1;
  let day = date.getUTCDate();
  let hour = date.getUTCHours();
  let minute = date.getUTCMinutes();
  let second = Math.floor(date.getUTCSeconds() / 2);
  if (year < 1980) {
    year = 1980;
    month = 1;
    day = 1;
    hour = 0;
    minute = 0;
    second = 0;
  } else if (year > 2107) {
    year = 2107;
    month = 12;
    day = 31;
    hour = 23;
    minute = 59;
    second = 29;
  }
  const time = (hour << 11) | (minute << 5) | second;
  const dayValue = ((year - 1980) << 9) | (month << 5) | day;
  return { time, date: dayValue };
}

function isNonAscii(value) {
  return /[^\x00-\x7f]/.test(value);
}

export async function writeZip({
  root = null,
  roots = null,
  outPath,
  exclude = [],
  extraEntries = [],
  limits = {},
} = {}) {
  if ((root === null) === (roots === null)) {
    throw new TypeError('writeZip requires exactly one of root or roots');
  }
  if (root !== null && (typeof root !== 'string' || root === '')) {
    throw new TypeError('writeZip root must be a non-empty directory path');
  }
  if (roots !== null && !Array.isArray(roots)) {
    throw new TypeError('writeZip roots must be an array of {prefix, root}');
  }
  if (typeof outPath !== 'string' || outPath === '') throw new TypeError('writeZip requires an outPath');
  const maxEntries = limits.maxEntries ?? DEFAULT_LIMITS.maxEntries;
  const maxBytes = limits.maxBytes ?? DEFAULT_LIMITS.maxBytes;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TypeError('limits.maxEntries must be a positive integer');
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError('limits.maxBytes must be a positive integer');
  }

  let workdirFiles = [];
  if (root !== null) {
    workdirFiles = await listArchiveFiles(root);
  } else {
    for (let index = 0; index < roots.length; index += 1) {
      const entry = roots[index];
      const prefix = entry?.prefix;
      if (
        typeof prefix !== 'string' ||
        !ROOT_PREFIX_RE.test(prefix) ||
        prefix.split('/').some((segment) => segment === '.' || segment === '..')
      ) {
        throw new ZipPathError(String(prefix ?? ''), `invalid root prefix at index ${index}`);
      }
      const dir = entry?.root;
      if (typeof dir !== 'string' || dir === '') {
        throw new TypeError(`roots[${index}].root must be a directory path`);
      }
      let info;
      try {
        info = await stat(dir);
      } catch {
        throw new ZipPathError(prefix, 'root is not a directory');
      }
      if (!info.isDirectory()) throw new ZipPathError(prefix, 'root is not a directory');
      for (const file of await listArchiveFiles(dir)) {
        workdirFiles.push({ ...file, archivePath: prefix + file.archivePath });
      }
    }
    workdirFiles.sort((a, b) =>
      a.archivePath < b.archivePath ? -1 : a.archivePath > b.archivePath ? 1 : 0,
    );
  }
  workdirFiles = workdirFiles.filter((entry) => !isExcluded(entry.archivePath, exclude));

  const extras = [];
  for (const extra of extraEntries) {
    const archivePath = toPosix(String(extra?.archivePath ?? ''));
    const sourcePath = String(extra?.sourcePath ?? '');
    if (archivePath === '' || sourcePath === '') {
      throw new TypeError('extraEntries require archivePath and sourcePath');
    }
    const info = await lstat(sourcePath);
    if (info.isSymbolicLink()) throw new ZipPathError(archivePath, 'symlink');
    if (!info.isFile()) throw new ZipPathError(archivePath, 'not a regular file');
    // Extra entries carry an explicit timestamp when the caller gives one:
    // a staged file's mtime would make otherwise identical archives differ.
    extras.push({
      archivePath,
      sourcePath,
      mtimeMs: Number.isFinite(extra.mtimeMs) ? extra.mtimeMs : 0,
    });
  }

  const entries = [...workdirFiles, ...extras].sort((a, b) =>
    a.archivePath < b.archivePath ? -1 : a.archivePath > b.archivePath ? 1 : 0,
  );
  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i].archivePath === entries[i - 1].archivePath) {
      throw new ZipPathError(entries[i].archivePath, 'duplicate archive path');
    }
  }
  if (entries.length > maxEntries) throw new ZipLimitError('maxEntries', maxEntries, entries.length);

  const handle = await open(outPath, 'w');
  const hash = createHash('sha256');
  const central = [];
  let offset = 0;
  let totalUncompressed = 0;

  async function write(buffer) {
    let written = 0;
    while (written < buffer.length) {
      const { bytesWritten } = await handle.write(buffer, written, buffer.length - written);
      written += bytesWritten;
    }
    hash.update(buffer);
    offset += buffer.length;
  }

  try {
    for (const entry of entries) {
      const data = await readFile(entry.sourcePath);
      totalUncompressed += data.length;
      if (totalUncompressed > maxBytes) {
        throw new ZipLimitError('maxBytes', maxBytes, totalUncompressed);
      }
      const checksum = crc32(data);
      const deflated = deflateRawSync(data);
      const stored = deflated.length >= data.length;
      const payload = stored ? data : deflated;
      const method = stored ? METHOD_STORE : METHOD_DEFLATE;

      if (data.length > MAX_UINT32 || payload.length > MAX_UINT32 || offset > MAX_UINT32) {
        throw new ZipLimitError('maxBytes', MAX_UINT32, Math.max(offset, data.length));
      }

      const name = Buffer.from(entry.archivePath, 'utf8');
      const flags = FLAG_DATA_DESCRIPTOR | (isNonAscii(entry.archivePath) ? FLAG_UTF8 : 0);
      const { time, date } = dosDateTime(entry.mtimeMs);
      const localOffset = offset;

      const local = Buffer.alloc(30);
      local.writeUInt32LE(LOCAL_HEADER_SIG, 0);
      local.writeUInt16LE(VERSION_NEEDED, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      // CRC and sizes stay zero in the local header: the data descriptor owns them.
      local.writeUInt32LE(0, 14);
      local.writeUInt32LE(0, 18);
      local.writeUInt32LE(0, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);

      await write(local);
      await write(name);
      await write(payload);

      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(DATA_DESCRIPTOR_SIG, 0);
      descriptor.writeUInt32LE(checksum, 4);
      descriptor.writeUInt32LE(payload.length, 8);
      descriptor.writeUInt32LE(data.length, 12);
      await write(descriptor);

      const record = Buffer.alloc(46);
      record.writeUInt32LE(CENTRAL_HEADER_SIG, 0);
      record.writeUInt16LE(VERSION_MADE_BY, 4);
      record.writeUInt16LE(VERSION_NEEDED, 6);
      record.writeUInt16LE(flags, 8);
      record.writeUInt16LE(method, 10);
      record.writeUInt16LE(time, 12);
      record.writeUInt16LE(date, 14);
      record.writeUInt32LE(checksum, 16);
      record.writeUInt32LE(payload.length, 20);
      record.writeUInt32LE(data.length, 24);
      record.writeUInt16LE(name.length, 28);
      record.writeUInt16LE(0, 30);
      record.writeUInt16LE(0, 32);
      record.writeUInt16LE(0, 34);
      record.writeUInt16LE(0, 36);
      record.writeUInt32LE((0o100644 << 16) >>> 0, 38);
      record.writeUInt32LE(localOffset, 42);
      central.push(Buffer.concat([record, name]));
    }

    if (entries.length > MAX_UINT16) throw new ZipLimitError('maxEntries', MAX_UINT16, entries.length);
    const centralOffset = offset;
    for (const record of central) await write(record);
    const centralSize = offset - centralOffset;
    if (centralOffset > MAX_UINT32 || centralSize > MAX_UINT32) {
      throw new ZipLimitError('maxBytes', MAX_UINT32, Math.max(centralOffset, centralSize));
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(EOCD_SIG, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(centralOffset, 16);
    eocd.writeUInt16LE(0, 20);
    await write(eocd);

    await handle.sync();
    await handle.close();
    return { entries: entries.length, bytes: offset, sha256: hash.digest('hex') };
  } catch (error) {
    await handle.close().catch(() => {});
    await unlink(outPath).catch(() => {});
    throw error;
  }
}
