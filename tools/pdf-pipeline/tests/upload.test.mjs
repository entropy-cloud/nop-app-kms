// tests/upload.test.mjs — bounded streaming intake: content type, declared and
// actual size, magic across chunk boundaries, filename sanitization and a
// guaranteed no-temp-file outcome on every failure.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { normalizeTarget } from '../src/job.mjs';
import { UploadError, receivePdf, sanitizeFilename } from '../src/upload.mjs';

const PDF = Buffer.from(
  '%PDF-1.4\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n' +
    'trailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'latin1',
);

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-upload-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

class ChunkStream extends Readable {
  constructor(chunks, { headers = {}, failAfter = null, abortAfter = null, forbidRead = false } = {}) {
    super();
    this.headers = { 'content-type': 'application/pdf', ...headers };
    this.chunks = chunks;
    this.delivered = 0;
    this.failAfter = failAfter;
    this.abortAfter = abortAfter;
    this.forbidRead = forbidRead;
  }

  _read() {
    if (this.forbidRead) throw new Error('the body must not be read');
    if (this.failAfter !== null && this.delivered >= this.failAfter) {
      this.destroy(new Error('stream boom'));
      return;
    }
    if (this.abortAfter !== null && this.delivered >= this.abortAfter) {
      this.destroy();
      return;
    }
    if (this.delivered < this.chunks.length) {
      this.push(this.chunks[this.delivered]);
      this.delivered += 1;
      return;
    }
    this.push(null);
  }
}

function split(buffer, size) {
  const chunks = [];
  for (let offset = 0; offset < buffer.length; offset += size) chunks.push(buffer.subarray(offset, offset + size));
  return chunks;
}

async function assertRejectsWith(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof UploadError, `expected UploadError, got ${err?.name}`);
    assert.equal(err.code, code);
    return true;
  });
}

test('a valid upload returns the streamed file byte-identically with its hash', async (t) => {
  const tmpDir = await tempDir(t);
  const result = await receivePdf(new ChunkStream([PDF]), {
    tmpDir,
    maxBytes: PDF.length,
    rawFilename: 'manual.pdf',
  });

  assert.equal(result.size, PDF.length);
  assert.equal(result.sha256, sha256(PDF));
  assert.equal(result.filename, 'manual.pdf');
  assert.equal(result.contentType, 'application/pdf');
  assert.deepEqual(await readFile(result.path), PDF);
  assert.deepEqual(await readdir(tmpDir), [path.basename(result.path)]);
});

test('content type is case-insensitive, parameter-tolerant and otherwise a 415', async (t) => {
  const tmpDir = await tempDir(t);

  const accepted = await receivePdf(
    new ChunkStream([PDF], { headers: { 'content-type': 'Application/PDF; charset=binary' } }),
    { tmpDir, maxBytes: PDF.length, rawFilename: 'x.pdf' },
  );
  assert.equal(accepted.size, PDF.length);

  for (const contentType of ['application/json', 'text/plain', undefined]) {
    const headers = { 'content-type': contentType };
    await assertRejectsWith(
      receivePdf(new ChunkStream([PDF], { headers }), { tmpDir, maxBytes: PDF.length, rawFilename: 'x.pdf' }),
      'invalid-content-type',
    );
  }
  assert.deepEqual(await readdir(tmpDir), [path.basename(accepted.path)]);
});

test('a declared oversized body is refused before it is read', async (t) => {
  const tmpDir = await tempDir(t);
  const req = new ChunkStream([PDF], {
    headers: { 'content-length': String(PDF.length + 1) },
    forbidRead: true,
  });
  await assertRejectsWith(
    receivePdf(req, { tmpDir, maxBytes: PDF.length, rawFilename: 'x.pdf' }),
    'upload-too-large',
  );
  assert.equal(req.delivered, 0);
  assert.deepEqual(await readdir(tmpDir), []);
});

test('an actual oversized body is refused mid-stream and leaves no file', async (t) => {
  const tmpDir = await tempDir(t);
  const req = new ChunkStream([PDF, Buffer.alloc(10, 0x20)]);
  await assertRejectsWith(
    receivePdf(req, { tmpDir, maxBytes: PDF.length, rawFilename: 'x.pdf' }),
    'upload-too-large',
  );
  assert.equal(req.delivered, 2, 'the read stopped at the offending chunk');
  assert.deepEqual(await readdir(tmpDir), []);
});

test('an empty body is upload-empty', async (t) => {
  const tmpDir = await tempDir(t);
  await assertRejectsWith(
    receivePdf(new ChunkStream([]), { tmpDir, maxBytes: 1024, rawFilename: 'x.pdf' }),
    'upload-empty',
  );
  assert.deepEqual(await readdir(tmpDir), []);
});

test('the %PDF- magic is checked across chunk boundaries', async (t) => {
  const tmpDir = await tempDir(t);
  const result = await receivePdf(new ChunkStream(split(PDF, 2)), {
    tmpDir,
    maxBytes: PDF.length,
    rawFilename: 'x.pdf',
  });
  assert.deepEqual(await readFile(result.path), PDF);

  for (const chunks of [['%P', 'DF', 'x not a pdf'], ['he', 'llo'], ['%PD']]) {
    await assertRejectsWith(
      receivePdf(new ChunkStream(chunks.map((chunk) => Buffer.from(chunk))), {
        tmpDir,
        maxBytes: 1024,
        rawFilename: 'x.pdf',
      }),
      'invalid-pdf',
    );
  }
  assert.deepEqual(await readdir(tmpDir), [path.basename(result.path)]);
});

test('a multi-chunk stream reports the hash and size of the whole source', async (t) => {
  const tmpDir = await tempDir(t);
  const chunks = split(PDF, 5);
  assert.ok(chunks.length > 5, 'fixture really is multi-chunk');
  const result = await receivePdf(new ChunkStream(chunks), {
    tmpDir,
    maxBytes: PDF.length,
    rawFilename: 'x.pdf',
  });
  assert.equal(result.size, PDF.length);
  assert.equal(result.sha256, sha256(PDF));
});

test('client abort and stream error reject and leave no temp file', async (t) => {
  const tmpDir = await tempDir(t);

  await assert.rejects(
    receivePdf(new ChunkStream([PDF], { failAfter: 1 }), { tmpDir, maxBytes: 4096, rawFilename: 'x.pdf' }),
  );
  assert.deepEqual(await readdir(tmpDir), []);

  await assert.rejects(
    receivePdf(new ChunkStream([PDF], { abortAfter: 1 }), { tmpDir, maxBytes: 4096, rawFilename: 'x.pdf' }),
  );
  assert.deepEqual(await readdir(tmpDir), []);
});

test('sanitizeFilename reduces every input to one safe basename', () => {
  const cases = new Map([
    ['../../etc/passwd', 'passwd.pdf'],
    ['a\u0000b.pdf', 'ab.pdf'],
    ['report', 'report.pdf'],
    ['...pdf', '...pdf'],
    ['.hidden.pdf', '.hidden.pdf'],
    ['..pdf', '..pdf'],
    ['../x.pdf', 'x.pdf'],
    ['  spaced   name .pdf ', 'spaced name .pdf'],
    ['quote"name\'.pdf', 'quotename.pdf'],
    ['', 'upload.pdf'],
    ['.', 'upload.pdf'],
    ['..', 'upload.pdf'],
  ]);
  for (const [raw, expected] of cases) {
    assert.equal(sanitizeFilename(raw), expected, JSON.stringify(raw));
  }

  const long = sanitizeFilename(`${'a'.repeat(300)}.pdf`);
  assert.ok(Buffer.byteLength(long, 'utf8') <= 184);
  assert.ok(long.endsWith('.pdf'));

  const multibyte = sanitizeFilename(`${'汉'.repeat(100)}.pdf`);
  assert.ok(Buffer.byteLength(multibyte, 'utf8') <= 184);
  assert.ok(multibyte.endsWith('.pdf'));
  assert.equal(multibyte, `${'汉'.repeat(60)}.pdf`, 'truncated on a code-point boundary');

  for (const raw of ['../../etc/passwd', '...pdf', '.hidden.pdf', '..pdf', '../x.pdf', '汉'.repeat(100)]) {
    const name = sanitizeFilename(raw);
    assert.ok(!/[/\\]/.test(name), 'no separator');
    assert.ok(!/[\u0000-\u001f\u007f]/.test(name), 'no control character');
    const stem = name.slice(0, -4);
    assert.match(normalizeTarget(stem), /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  }
});
