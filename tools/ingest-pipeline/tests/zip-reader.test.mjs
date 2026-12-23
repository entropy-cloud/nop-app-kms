// tests/zip-reader.test.mjs — the shared bounded ZIP reader in src/core.
//
// Every archive is crafted in memory by the shared build-zip helper; no real
// document, npm package or network is involved.

import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_COMPRESSION_RATIO, ZIP_LIMITS, ZipError, openZip } from '../src/core/zip-reader.mjs';
import { buildZip, centralOffset } from './helpers/build-zip.mjs';

const code = (expected) => (error) => {
  assert.ok(error instanceof ZipError, `expected ZipError, got ${error?.name}: ${error?.message}`);
  assert.equal(error.code, expected);
  return true;
};

test('lists entries in archive order and reads them back by exact name', () => {
  const zip = buildZip([
    { name: 'a.txt', data: 'hello' },
    { name: 'dir/b.bin', data: Buffer.from([0, 1, 2, 3]), method: 0 },
  ]);
  const reader = openZip(zip);

  assert.deepEqual([...reader.entries.keys()], ['a.txt', 'dir/b.bin']);
  assert.deepEqual(reader.names(), ['a.txt', 'dir/b.bin']);
  assert.equal(reader.read('a.txt').toString('utf8'), 'hello');
  assert.deepEqual([...reader.read('dir/b.bin')], [0, 1, 2, 3]);
  // Exact-name lookup: no case folding, no prefix matching.
  assert.equal(reader.entries.has('A.TXT'), false);
  assert.throws(() => reader.read('A.TXT'), (error) => error.code === 'zip-invalid' && error.detail === 'missing-entry');
});

test('a missing entry is refused as zip-invalid', () => {
  const reader = openZip(buildZip([{ name: 'a.txt', data: 'hello' }]));
  assert.throws(() => reader.read('nope.txt'), code('zip-invalid'));
});

test('the per-entry cap applies to stored and inflated entries', () => {
  const zip = buildZip([
    { name: 'stored.txt', data: 'hello world', method: 0 },
    { name: 'deflated.txt', data: 'x'.repeat(200) },
  ]);
  const reader = openZip(zip, { limits: { ...ZIP_LIMITS, MAX_ENTRY_BYTES: 1024 } });

  assert.throws(() => reader.read('stored.txt', { maxBytes: 4 }), (error) => error.code === 'zip-too-large' && error.detail === 'entry-cap');
  assert.throws(() => reader.read('deflated.txt', { maxBytes: 4 }), (error) => error.code === 'zip-too-large' && error.detail === 'inflated-entry');
  assert.equal(reader.read('stored.txt').toString('utf8'), 'hello world');

  // A cap above the archive limit never widens it: the declared size is a lie,
  // so only maxOutputLength can stop the 4096-byte inflation.
  const lying = buildZip([{ name: 'bomb.txt', data: Buffer.alloc(4096, 1) }]);
  lying.writeUInt32LE(10, centralOffset(lying) + 24);
  const lyingReader = openZip(lying, { limits: { ...ZIP_LIMITS, MAX_ENTRY_BYTES: 1024 } });
  assert.throws(() => lyingReader.read('bomb.txt', { maxBytes: 1 << 20 }), (error) => error.code === 'zip-too-large');
});

test('the total-bytes cap is enforced on the declared archive', () => {
  const zip = buildZip([
    { name: 'a.txt', data: 'aaaaa' },
    { name: 'b.txt', data: 'bbbbb' },
  ]);
  assert.throws(() => openZip(zip, { limits: { ...ZIP_LIMITS, MAX_TOTAL_BYTES: 8 } }), (error) => error.code === 'zip-too-large' && error.detail === 'total-bytes');
});

test('ZIP64 markers are refused as zip64-unsupported', () => {
  const many = buildZip([{ name: 'a.txt', data: 'hello' }]);
  many.writeUInt16LE(0xffff, many.length - 22 + 10);
  assert.throws(() => openZip(many), code('zip64-unsupported'));

  const sized = buildZip([{ name: 'a.txt', data: 'hello' }]);
  sized.writeUInt32LE(0xffffffff, centralOffset(sized) + 24);
  assert.throws(() => openZip(sized), code('zip64-unsupported'));
});

test('an encrypted entry is refused as zip-encrypted', () => {
  const zip = buildZip([{ name: 'secret.txt', data: 'secret', flags: 0x1 }]);
  assert.throws(() => openZip(zip), code('zip-encrypted'));
});

test('a truncated archive and a truncated entry are refused as zip-invalid', () => {
  assert.throws(() => openZip(Buffer.from('this is not a zip archive')), code('zip-invalid'));
  assert.throws(() => openZip(Buffer.from('tiny')), code('zip-invalid'));

  const zip = buildZip([{ name: 'a.txt', data: 'hello world' }]);
  zip.writeUInt32LE(0x0fffffff, centralOffset(zip) + 20); // compressed size past the archive end
  const reader = openZip(zip);
  assert.throws(() => reader.read('a.txt'), (error) => error.code === 'zip-invalid' && error.detail === 'entry-data');
});

test('a lying declared size is caught by maxOutputLength, not the header', () => {
  const zip = buildZip([{ name: 'bomb.txt', data: Buffer.alloc(4096, 1) }]);
  zip.writeUInt32LE(10, centralOffset(zip) + 24); // the central directory claims 10 bytes

  const reader = openZip(zip, { limits: { ...ZIP_LIMITS, MAX_ENTRY_BYTES: 100 } });
  assert.throws(() => reader.read('bomb.txt'), (error) => error.code === 'zip-too-large' && error.detail === 'inflated-entry');
});

test('duplicate central-directory names are refused instead of last-one-wins', () => {
  const zip = buildZip([
    { name: 'dup.txt', data: 'first' },
    { name: 'dup.txt', data: 'second' },
  ]);
  assert.throws(() => openZip(zip), (error) => error.code === 'zip-invalid' && error.detail === 'duplicate-entry');
});

test('a declared compression ratio above MAX_COMPRESSION_RATIO is refused before inflation', () => {
  assert.equal(MAX_COMPRESSION_RATIO, 100);
  // A normal document entry stays far below the cap.
  assert.doesNotThrow(() => openZip(buildZip([{ name: 'a.xml', data: '<a>normal text</a>' }])));
  const bomb = buildZip([{ name: 'bomb.bin', data: Buffer.alloc(1 << 20) }]);
  assert.throws(() => openZip(bomb), (error) => error.code === 'zip-too-large' && error.detail === 'compression-ratio');
});
