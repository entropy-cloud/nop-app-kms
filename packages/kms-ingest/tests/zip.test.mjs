// tests/zip.test.mjs — the dependency-free ZIP writer: CRC vectors, a pure-JS
// roundtrip (EOCD -> central directory -> local headers -> inflate -> CRC),
// optional `unzip -t`, determinism, exclusions, extra entries, symlink refusal
// and injected 32-bit limits.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { ZipLimitError, ZipPathError, crc32, writeZip } from '../src/zip.mjs';

const FIXED_TIME = new Date('2026-12-21T13:55:00.000Z');

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-zip-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeFixed(root, relative, content) {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  await utimes(file, FIXED_TIME, FIXED_TIME);
  return file;
}

// Minimal independent reader: EOCD -> central directory -> local header -> inflate.
function readZip(buffer) {
  const eocdOffset = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(eocdOffset), 0x06054b50, 'EOCD signature');
  const total = buffer.readUInt16LE(eocdOffset + 10);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = [];
  let cursor = centralOffset;
  for (let i = 0; i < total; i += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, 'central header signature');
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');

    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50, 'local header signature');
    assert.equal(buffer.readUInt32LE(localOffset + 14), 0, 'local CRC is zeroed');
    assert.equal(buffer.readUInt32LE(localOffset + 18), 0, 'local compressed size is zeroed');
    assert.equal(buffer.readUInt32LE(localOffset + 22), 0, 'local uncompressed size is zeroed');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const payload = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? inflateRawSync(payload) : Buffer.from(payload);

    const descriptorOffset = dataStart + compressedSize;
    assert.equal(buffer.readUInt32LE(descriptorOffset), 0x08074b50, 'data descriptor signature');
    assert.equal(buffer.readUInt32LE(descriptorOffset + 4), crc, 'descriptor CRC');
    assert.equal(buffer.readUInt32LE(descriptorOffset + 8), compressedSize, 'descriptor compressed size');
    assert.equal(buffer.readUInt32LE(descriptorOffset + 12), uncompressedSize, 'descriptor uncompressed size');

    assert.equal(data.length, uncompressedSize, 'inflated size');
    entries.push({ name, flags, method, crc, data });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

test('crc32 matches the standard vectors', () => {
  assert.equal(crc32(Buffer.alloc(0)), 0);
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(crc32(Buffer.from('The quick brown fox jumps over the lazy dog')), 0x414fa339);
  const bytes = Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff]);
  assert.equal(crc32(bytes), crc32(Buffer.from(bytes)));
  assert.equal(crc32(bytes) >>> 0, crc32(bytes));
});

test('roundtrip: nested, empty, binary and Unicode files inflate to the source bytes', async (t) => {
  const root = await tempDir(t);
  const sources = {
    'b.txt': Buffer.from('bravo\n'),
    'a/nested/deep.md': Buffer.from('# deep\n'),
    'empty.bin': Buffer.alloc(0),
    'binary.dat': Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 37) % 256)),
    '目录/报告.txt': Buffer.from('unicode content\n'),
  };
  for (const [relative, content] of Object.entries(sources)) await writeFixed(root, relative, content);

  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));
  const result = await writeZip({ root, outPath });
  const archive = await readFile(outPath);

  assert.equal(result.entries, Object.keys(sources).length);
  assert.equal(result.bytes, archive.length);
  assert.equal(result.sha256, createHash('sha256').update(archive).digest('hex'));

  const entries = readZip(archive);
  assert.deepEqual(entries.map((entry) => entry.name), Object.keys(sources).sort());
  for (const entry of entries) {
    assert.equal(crc32(entry.data), entry.crc, entry.name);
    assert.deepEqual(entry.data, sources[entry.name], entry.name);
  }

  const ascii = entries.find((entry) => entry.name === 'a/nested/deep.md');
  const unicode = entries.find((entry) => entry.name === '目录/报告.txt');
  assert.equal(ascii.flags & 0x0800, 0, 'ASCII names do not set the UTF-8 flag');
  assert.equal(unicode.flags & 0x0800, 0x0800, 'non-ASCII names set the UTF-8 flag');
});

test('roundtrip is validated by unzip -t when available', async (t) => {
  const root = await tempDir(t);
  await writeFixed(root, 'a.txt', 'alpha');
  await writeFixed(root, 'nested/b.txt', 'bravo');
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));
  await writeZip({ root, outPath });

  const probe = spawnSync('unzip', ['-t', outPath], { encoding: 'utf8' });
  if (probe.error?.code === 'ENOENT') {
    t.skip('unzip is not installed; the pure-JS roundtrip covers inflate + CRC');
    return;
  }
  assert.equal(probe.status, 0, probe.stdout + probe.stderr);
  assert.match(probe.stdout, /No errors detected/);
});

test('two runs with fixed mtimes are byte-identical', async (t) => {
  const root = await tempDir(t);
  await writeFixed(root, 'one.txt', 'one');
  await writeFixed(root, 'dir/two.txt', 'two');
  const first = path.join(root, '..', `${path.basename(root)}-1.zip`);
  const second = path.join(root, '..', `${path.basename(root)}-2.zip`);
  t.after(() => rm(first, { force: true }));
  t.after(() => rm(second, { force: true }));

  const a = await writeZip({ root, outPath: first });
  const b = await writeZip({ root, outPath: second });
  assert.equal(a.sha256, b.sha256);
  assert.deepEqual(await readFile(first), await readFile(second));
});

test('exclude skips exact paths and directory prefixes', async (t) => {
  const root = await tempDir(t);
  await writeFixed(root, 'keep.txt', 'keep');
  await writeFixed(root, 'drop.txt', 'drop');
  await writeFixed(root, 'skip/a.txt', 'a');
  await writeFixed(root, 'skip/deep/b.txt', 'b');
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));

  await writeZip({ root, outPath, exclude: ['drop.txt', 'skip'] });
  assert.deepEqual(readZip(await readFile(outPath)).map((entry) => entry.name), ['keep.txt']);
});

test('extraEntries join the same sorted archive order', async (t) => {
  const root = await tempDir(t);
  await writeFixed(root, 'b.txt', 'b');
  const extra = path.join(root, '..', `${path.basename(root)}-manifest.json`);
  await writeFile(extra, '{"x":1}\n');
  await utimes(extra, FIXED_TIME, FIXED_TIME);
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));
  t.after(() => rm(extra, { force: true }));

  const result = await writeZip({
    root,
    outPath,
    extraEntries: [{ archivePath: '_pipeline/manifest.json', sourcePath: extra }],
  });
  const entries = readZip(await readFile(outPath));
  assert.equal(result.entries, 2);
  assert.deepEqual(entries.map((entry) => entry.name), ['_pipeline/manifest.json', 'b.txt']);
  assert.equal(entries[0].data.toString('utf8'), '{"x":1}\n');
});

test('extraEntries use their explicit timestamp, not the source mtime', async (t) => {
  const root = await tempDir(t);
  await writeFixed(root, 'a.txt', 'a');
  const extra = path.join(root, '..', `${path.basename(root)}-manifest.json`);
  await writeFile(extra, '{}\n');
  const first = path.join(root, '..', `${path.basename(root)}-1.zip`);
  const second = path.join(root, '..', `${path.basename(root)}-2.zip`);
  t.after(() => rm(extra, { force: true }));
  t.after(() => rm(first, { force: true }));
  t.after(() => rm(second, { force: true }));

  const extraEntries = [{ archivePath: '_pipeline/manifest.json', sourcePath: extra, mtimeMs: FIXED_TIME.getTime() }];
  await utimes(extra, new Date('2026-01-01T00:00:00.000Z'), new Date('2026-01-01T00:00:00.000Z'));
  const one = await writeZip({ root, outPath: first, extraEntries });
  await utimes(extra, new Date('2026-06-01T00:00:00.000Z'), new Date('2026-06-01T00:00:00.000Z'));
  const two = await writeZip({ root, outPath: second, extraEntries });

  assert.equal(one.sha256, two.sha256);
  assert.deepEqual(await readFile(first), await readFile(second));
});

test('an empty root is a valid empty archive', async (t) => {
  const root = await tempDir(t);
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));
  const result = await writeZip({ root, outPath });
  const archive = await readFile(outPath);
  assert.equal(result.entries, 0);
  assert.equal(archive.length, 22);
  assert.equal(archive.readUInt32LE(0), 0x06054b50);
  assert.equal(archive.readUInt16LE(10), 0);
  assert.deepEqual(readZip(archive), []);
});

test('symlinks are refused and a duplicate archive path is an error', async (t) => {
  const root = await tempDir(t);
  await writeFixed(root, 'real.txt', 'real');
  await symlink(path.join(root, 'real.txt'), path.join(root, 'link.txt'));
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));

  await assert.rejects(writeZip({ root, outPath }), (error) => {
    assert.ok(error instanceof ZipPathError);
    assert.deepEqual(error.details, { path: 'link.txt', reason: 'symlink' });
    return true;
  });

  await assert.rejects(
    writeZip({
      root,
      outPath,
      extraEntries: [{ archivePath: 'real.txt', sourcePath: path.join(root, 'real.txt') }],
    }),
    ZipPathError,
  );
});

test('injected limits refuse instead of truncating and remove the partial file', async (t) => {
  const root = await tempDir(t);
  await writeFixed(root, 'one.txt', 'one');
  await writeFixed(root, 'two.txt', 'two');
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));

  await assert.rejects(writeZip({ root, outPath, limits: { maxEntries: 1 } }), (error) => {
    assert.ok(error instanceof ZipLimitError);
    assert.equal(error.details.limit, 'maxEntries');
    return true;
  });
  await assert.rejects(stat(outPath), { code: 'ENOENT' });

  await assert.rejects(writeZip({ root, outPath, limits: { maxBytes: 2 } }), (error) => {
    assert.ok(error instanceof ZipLimitError);
    assert.equal(error.details.limit, 'maxBytes');
    return true;
  });
  await assert.rejects(stat(outPath), { code: 'ENOENT' });
});

test('writeZip requires exactly one of root or roots', async (t) => {
  const root = await tempDir(t);
  await writeFixed(root, 'a.txt', 'a');
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));

  await assert.rejects(writeZip({ outPath }), TypeError);
  await assert.rejects(writeZip({ root, roots: [{ prefix: 'x/', root }], outPath }), TypeError);
});

test('roots archive every file under its prefix and reject unsafe prefixes', async (t) => {
  const root = await tempDir(t);
  const second = await tempDir(t);
  await writeFixed(root, 'x.txt', 'x');
  await writeFixed(root, 'nested/deep.md', '# deep\n');
  await writeFixed(second, 'y/z.txt', 'z');
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));

  const result = await writeZip({
    roots: [
      { prefix: 'one/', root },
      { prefix: 'two/', root: second },
    ],
    outPath,
  });
  assert.equal(result.entries, 3);
  const entries = readZip(await readFile(outPath));
  assert.deepEqual(entries.map((entry) => entry.name), [
    'one/nested/deep.md',
    'one/x.txt',
    'two/y/z.txt',
  ]);
  assert.equal(entries.find((entry) => entry.name === 'two/y/z.txt').data.toString(), 'z');

  for (const prefix of ['plain', '/absolute/', 'a/../b/', 'a//b/', 'a/b', './a/', 'a/./b/']) {
    await assert.rejects(
      writeZip({ roots: [{ prefix, root }], outPath }),
      (error) => error instanceof ZipPathError,
      prefix,
    );
  }
});

test('roots exclude matches the final prefixed archive path', async (t) => {
  const root = await tempDir(t);
  const second = await tempDir(t);
  await writeFixed(root, 'keep.txt', 'keep');
  await writeFixed(root, 'drop.txt', 'drop');
  await writeFixed(second, 'keep.txt', 'second keep');
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));

  await writeZip({
    roots: [
      { prefix: 'one/', root },
      { prefix: 'two/', root: second },
    ],
    exclude: ['one/drop.txt'],
    outPath,
  });
  assert.deepEqual(
    readZip(await readFile(outPath)).map((entry) => entry.name),
    ['one/keep.txt', 'two/keep.txt'],
  );
});

test('duplicate archive paths across roots are a ZipPathError', async (t) => {
  const root = await tempDir(t);
  const second = await tempDir(t);
  await writeFixed(root, 'same.txt', 'one');
  await writeFixed(second, 'same.txt', 'two');
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));

  await assert.rejects(
    writeZip({
      roots: [
        { prefix: 'same/', root },
        { prefix: 'same/', root: second },
      ],
      outPath,
    }),
    (error) => {
      assert.ok(error instanceof ZipPathError);
      assert.equal(error.details.path, 'same/same.txt');
      return true;
    },
  );
});

test('an empty roots array plus an extra entry is a valid manifest-only archive', async (t) => {
  const dir = await tempDir(t);
  const manifest = path.join(dir, 'manifest.json');
  await writeFile(manifest, '{"batch":true}\n');
  await utimes(manifest, FIXED_TIME, FIXED_TIME);
  const outPath = path.join(dir, 'manifest-only.zip');
  t.after(() => rm(outPath, { force: true }));

  const result = await writeZip({
    roots: [],
    outPath,
    extraEntries: [{ archivePath: '_pipeline/batch-manifest.json', sourcePath: manifest }],
  });
  assert.equal(result.entries, 1);
  assert.deepEqual(
    readZip(await readFile(outPath)).map((entry) => entry.name),
    ['_pipeline/batch-manifest.json'],
  );
});

test('a roots entry that is not a real directory is a ZipPathError', async (t) => {
  const root = await tempDir(t);
  const file = await writeFixed(root, 'file.txt', 'x');
  const outPath = path.join(root, '..', `${path.basename(root)}.zip`);
  t.after(() => rm(outPath, { force: true }));

  for (const dir of [file, path.join(root, 'missing')]) {
    await assert.rejects(
      writeZip({ roots: [{ prefix: 'x/', root: dir }], outPath }),
      ZipPathError,
    );
  }
});
