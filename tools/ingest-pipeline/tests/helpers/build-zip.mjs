// tests/helpers/build-zip.mjs — in-memory ZIP32 builder shared by the ZIP reader,
// Office asset extraction and Office conversion suites.
//
// Tests craft hostile or unusual archives with it (duplicate names, traversal
// names, lying declared sizes, encrypted flags) instead of committing binary
// fixtures; the committed OOXML fixtures stay the real-package samples.

import { crc32, deflateRawSync } from 'node:zlib';

/**
 * Build a ZIP32 archive in memory.
 * files: [{ name, data, method?, flags? }] (method defaults to 8 = deflate)
 */
export function buildZip(files, { comment = '' } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    const name = Buffer.from(file.name);
    const method = file.method ?? 8;
    const flags = file.flags ?? 0;
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const checksum = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const localRecord = Buffer.concat([local, name, compressed]);
    locals.push(localRecord);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));

    offset += localRecord.length;
  }
  const centralSize = centrals.reduce((total, record) => total + record.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  const commentBytes = Buffer.from(comment);
  eocd.writeUInt16LE(commentBytes.length, 20);
  return Buffer.concat([...locals, ...centrals, eocd, commentBytes]);
}

/** Byte offset of the first central-directory record (no archive comment). */
export function centralOffset(zip) {
  const eocd = zip.length - 22;
  return zip.readUInt32LE(eocd + 16);
}

/** Byte offsets of every central-directory record, in archive order. */
export function centralOffsets(zip) {
  const eocd = zip.length - 22 - zip.readUInt16LE(zip.length - 2);
  const count = zip.readUInt16LE(eocd + 10);
  const offsets = [];
  let offset = zip.readUInt32LE(eocd + 16);
  for (let index = 0; index < count; index += 1) {
    offsets.push(offset);
    offset += 46 + zip.readUInt16LE(offset + 28) + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
  }
  return offsets;
}
