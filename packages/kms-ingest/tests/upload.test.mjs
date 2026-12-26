// tests/upload.test.mjs — bounded streaming intake: registered content type,
// filename/format identity, declared and actual size, container magic across
// chunk boundaries, per-format limits, filename sanitization and a guaranteed
// no-temp-file outcome on every failure.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  FORMATS,
  contentTypesFor,
  detectFormat,
  extensionFor,
  magicFor,
} from '../src/formats.mjs';
import { normalizeTarget } from '../src/job.mjs';
import { UploadError, receiveUpload, sanitizeFilename } from '../src/upload.mjs';

const PDF = Buffer.from(
  '%PDF-1.4\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n' +
    'trailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'latin1',
);

const DOCX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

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

async function captureRejection(promise) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof UploadError, `expected UploadError, got ${error?.name}`);
    return error;
  }
  assert.fail('expected the upload to be rejected');
}

async function assertRejectsWith(promise, code) {
  const error = await captureRejection(promise);
  assert.equal(error.code, code);
  return error;
}

function documentBody(format) {
  const magic = magicFor(format);
  const filler = Buffer.from(` body for ${format}\n`);
  return magic === null ? Buffer.from(`# ${format} text\n`) : Buffer.concat([magic, filler]);
}

test('a valid PDF upload returns the streamed file byte-identically with its hash', async (t) => {
  const tmpDir = await tempDir(t);
  const result = await receiveUpload(new ChunkStream([PDF]), {
    tmpDir,
    maxBytes: PDF.length,
    rawFilename: 'manual.pdf',
  });

  assert.equal(result.size, PDF.length);
  assert.equal(result.sha256, sha256(PDF));
  assert.equal(result.filename, 'manual.pdf');
  assert.equal(result.contentType, 'application/pdf');
  assert.equal(result.format, 'pdf');
  assert.equal(result.detectedBy, 'content-type+extension');
  assert.deepEqual(await readFile(result.path), PDF);
  assert.deepEqual(await readdir(tmpDir), [path.basename(result.path)]);
});

test('content type is case-insensitive and parameter-tolerant; unregistered types are 415', async (t) => {
  const tmpDir = await tempDir(t);

  const accepted = await receiveUpload(
    new ChunkStream([PDF], { headers: { 'content-type': 'Application/PDF; charset=binary' } }),
    { tmpDir, maxBytes: PDF.length, rawFilename: 'x.pdf' },
  );
  assert.equal(accepted.size, PDF.length);

  for (const contentType of ['application/json', undefined, 'text/html']) {
    const headers = { 'content-type': contentType };
    await assertRejectsWith(
      receiveUpload(new ChunkStream([PDF], { headers }), {
        tmpDir,
        maxBytes: PDF.length,
        rawFilename: 'x.pdf',
      }),
      'invalid-content-type',
    );
  }
  assert.deepEqual(await readdir(tmpDir), [path.basename(accepted.path)]);
});

test('every registered content type is accepted with its registered magic', async (t) => {
  const tmpDir = await tempDir(t);
  for (const entry of FORMATS) {
    for (const contentType of entry.contentTypes) {
      const body = documentBody(entry.format);
      const result = await receiveUpload(
        new ChunkStream([body], { headers: { 'content-type': contentType } }),
        {
          tmpDir,
          maxBytes: 1024,
          rawFilename: `sample${extensionFor(entry.format)}`,
        },
      );
      assert.equal(result.format, entry.format, contentType);
      assert.equal(result.contentType, contentTypesFor(entry.format)[0], contentType);
      assert.equal(result.detectedBy, 'content-type+extension', contentType);
      assert.deepEqual(await readFile(result.path), body);
    }
  }
});

test('a container magic that contradicts the identity is refused', async (t) => {
  const tmpDir = await tempDir(t);

  // The named case: a .docx that starts with the PDF magic.
  const docxAsPdf = await assertRejectsWith(
    receiveUpload(
      new ChunkStream([Buffer.from('%PDF-1.4 not a zip')], {
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
      }),
      { tmpDir, maxBytes: 1024, rawFilename: 'report.docx' },
    ),
    'invalid-format',
  );
  assert.deepEqual(docxAsPdf.details, {
    reason: 'magic-mismatch',
    format: 'docx',
  });

  for (const entry of FORMATS) {
    if (magicFor(entry.format) === null) continue;
    const wrongMagic = entry.format === 'pdf' ? Buffer.from('PK\x03\x04') : Buffer.from('%PDF-1.4');
    const error = await assertRejectsWith(
      receiveUpload(
        new ChunkStream([wrongMagic], { headers: { 'content-type': entry.contentTypes[0] } }),
        { tmpDir, maxBytes: 1024, rawFilename: `bad${extensionFor(entry.format)}` },
      ),
      entry.format === 'pdf' ? 'invalid-pdf' : 'invalid-format',
    );
    if (entry.format !== 'pdf') assert.equal(error.details.format, entry.format);
  }
  assert.deepEqual(await readdir(tmpDir), []);
});

test('a declared oversized body is refused before it is read', async (t) => {
  const tmpDir = await tempDir(t);
  const req = new ChunkStream([PDF], {
    headers: { 'content-length': String(PDF.length + 1) },
    forbidRead: true,
  });
  await assertRejectsWith(
    receiveUpload(req, { tmpDir, maxBytes: PDF.length, rawFilename: 'x.pdf' }),
    'upload-too-large',
  );
  assert.equal(req.delivered, 0);
  assert.deepEqual(await readdir(tmpDir), []);
});

test('an actual oversized body is refused mid-stream and leaves no file', async (t) => {
  const tmpDir = await tempDir(t);
  const req = new ChunkStream([PDF, Buffer.alloc(10, 0x20)]);
  await assertRejectsWith(
    receiveUpload(req, { tmpDir, maxBytes: PDF.length, rawFilename: 'x.pdf' }),
    'upload-too-large',
  );
  assert.equal(req.delivered, 2, 'the read stopped at the offending chunk');
  assert.deepEqual(await readdir(tmpDir), []);
});

test('the effective limit is resolved per format with maxUploadBytes as fallback', async (t) => {
  const tmpDir = await tempDir(t);
  const limits = { pdf: 8, docx: 4096 };

  const pdfTooBig = await assertRejectsWith(
    receiveUpload(new ChunkStream([PDF]), {
      tmpDir,
      maxBytes: 65536,
      maxBytesByFormat: limits,
      rawFilename: 'x.pdf',
    }),
    'upload-too-large',
  );
  assert.equal(pdfTooBig.details.maxBytes, 8);

  const docx = documentBody('docx');
  const accepted = await receiveUpload(
    new ChunkStream([docx], { headers: { 'content-type': DOCX_CONTENT_TYPE } }),
    {
      tmpDir,
      maxBytes: 65536,
      maxBytesByFormat: limits,
      rawFilename: 'x.docx',
    },
  );
  assert.equal(accepted.format, 'docx');

  // A format missing from the map falls back to the flat limit.
  const md = Buffer.from('# markdown\n');
  const mdHeaders = { 'content-type': 'text/markdown' };
  const fallback = await receiveUpload(new ChunkStream([md], { headers: mdHeaders }), {
    tmpDir,
    maxBytes: md.length,
    maxBytesByFormat: limits,
    rawFilename: 'x.md',
  });
  assert.equal(fallback.format, 'md');

  const mdTooBig = await assertRejectsWith(
    receiveUpload(new ChunkStream([md], { headers: mdHeaders }), {
      tmpDir,
      maxBytes: 4,
      maxBytesByFormat: limits,
      rawFilename: 'x.md',
    }),
    'upload-too-large',
  );
  assert.equal(mdTooBig.details.maxBytes, 4);
});

test('an empty body is upload-empty for every format', async (t) => {
  const tmpDir = await tempDir(t);
  for (const entry of FORMATS) {
    await assertRejectsWith(
      receiveUpload(new ChunkStream([], { headers: { 'content-type': entry.contentTypes[0] } }), {
        tmpDir,
        maxBytes: 1024,
        rawFilename: `x${extensionFor(entry.format)}`,
      }),
      'upload-empty',
    );
  }
  assert.deepEqual(await readdir(tmpDir), []);
});

test('the container magic is checked across chunk boundaries', async (t) => {
  const tmpDir = await tempDir(t);
  const result = await receiveUpload(new ChunkStream(split(PDF, 2)), {
    tmpDir,
    maxBytes: PDF.length,
    rawFilename: 'x.pdf',
  });
  assert.deepEqual(await readFile(result.path), PDF);

  for (const chunks of [['%P', 'DF', 'x not a pdf'], ['he', 'llo'], ['%PD']]) {
    await assertRejectsWith(
      receiveUpload(new ChunkStream(chunks.map((chunk) => Buffer.from(chunk))), {
        tmpDir,
        maxBytes: 1024,
        rawFilename: 'x.pdf',
      }),
      'invalid-pdf',
    );
  }

  const cfb = magicFor('doc');
  const docBytes = Buffer.concat([cfb, Buffer.from('body')]);
  const doc = await receiveUpload(
    new ChunkStream(split(docBytes, 3), { headers: { 'content-type': 'application/msword' } }),
    { tmpDir, maxBytes: 1024, rawFilename: 'x.doc' },
  );
  assert.equal(doc.format, 'doc');
  assert.deepEqual(await readFile(doc.path), docBytes);

  assert.equal((await readdir(tmpDir)).length, 2);
});

test('a multi-chunk stream reports the hash and size of the whole source', async (t) => {
  const tmpDir = await tempDir(t);
  const chunks = split(PDF, 5);
  assert.ok(chunks.length > 5, 'fixture really is multi-chunk');
  const result = await receiveUpload(new ChunkStream(chunks), {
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
    receiveUpload(new ChunkStream([PDF], { failAfter: 1 }), { tmpDir, maxBytes: 4096, rawFilename: 'x.pdf' }),
  );
  assert.deepEqual(await readdir(tmpDir), []);

  await assert.rejects(
    receiveUpload(new ChunkStream([PDF], { abortAfter: 1 }), { tmpDir, maxBytes: 4096, rawFilename: 'x.pdf' }),
  );
  assert.deepEqual(await readdir(tmpDir), []);
});

test('a content type and filename that disagree are ambiguous-format', async (t) => {
  const tmpDir = await tempDir(t);
  const error = await assertRejectsWith(
    receiveUpload(new ChunkStream([PDF]), {
      tmpDir,
      maxBytes: 1024,
      rawFilename: 'report.docx',
    }),
    'invalid-format',
  );
  assert.deepEqual(error.details, {
    reason: 'ambiguous-format',
    contentTypeFormat: 'pdf',
    filenameFormat: 'docx',
  });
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
});

test('sanitizeFilename keeps a registered extension and appends the format one otherwise', () => {
  assert.equal(sanitizeFilename('../../evil.txt'), 'evil.txt.pdf');
  assert.equal(sanitizeFilename('../../evil.txt', 'docx'), 'evil.txt.docx');
  assert.equal(sanitizeFilename('report', 'md'), 'report.md');
  assert.equal(sanitizeFilename('report.PDF'), 'report.PDF');
  assert.equal(sanitizeFilename('report.PDF', 'docx'), 'report.PDF');
  assert.equal(sanitizeFilename('..', 'xlsx'), 'upload.xlsx');
});

test('a long name stays inside the byte budget for every extension', () => {
  for (const entry of FORMATS) {
    const extension = extensionFor(entry.format);

    const withExtension = sanitizeFilename(`${'a'.repeat(300)}${extension}`, entry.format);
    assert.ok(Buffer.byteLength(withExtension, 'utf8') <= 184, entry.format);
    assert.ok(withExtension.endsWith(extension), entry.format);
    assert.equal(Buffer.byteLength(withExtension, 'utf8'), 184, entry.format);

    const withoutExtension = sanitizeFilename('a'.repeat(300), entry.format);
    assert.ok(Buffer.byteLength(withoutExtension, 'utf8') <= 184, entry.format);
    assert.ok(withoutExtension.endsWith(extension), entry.format);
    assert.equal(Buffer.byteLength(withoutExtension, 'utf8'), 184, entry.format);

    const multibyte = sanitizeFilename('汉'.repeat(100), entry.format);
    assert.ok(Buffer.byteLength(multibyte, 'utf8') <= 184, entry.format);
    assert.ok(multibyte.endsWith(extension), entry.format);
    assert.ok(!/[/\\]/.test(multibyte), 'no separator');
    assert.ok(!/[\u0000-\u001f\u007f]/.test(multibyte), 'no control character');
    assert.match(normalizeTarget(multibyte.slice(0, -extension.length)), /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  }
});

test('detectFormat is the single identity rule the upload uses', () => {
  assert.deepEqual(detectFormat({ filename: 'a.pdf', contentType: 'application/pdf' }), {
    format: 'pdf',
    detectedBy: 'content-type+extension',
  });
  assert.equal(detectFormat({ filename: 'a.docx', contentType: 'application/pdf' }).error, 'ambiguous-format');
});
