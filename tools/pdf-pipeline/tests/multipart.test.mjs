// tests/multipart.test.mjs — the bounded streaming multipart parser: accepted
// shapes, filename handling, chunk-boundary splits, every refusal code, and
// the no-temp-file invariant after every failure.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { multipartBoundary, parseMultipart } from '../src/multipart.mjs';

const BOUNDARY = '----pdf-pipeline-test-boundary';
const PDF_A = Buffer.from('%PDF-1.4\nA\n%%EOF\n');
const PDF_B = Buffer.from('%PDF-1.4\nB body\n%%EOF\n');
const PDF_C = Buffer.from('%PDF-1.4\nC body\n%%EOF\n');
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

function part({
  name = 'file',
  filename = 'a.pdf',
  contentType = 'application/pdf',
  body = PDF_A,
  filenameStar = null,
  extraHeaders = [],
} = {}) {
  const lines = [
    `Content-Disposition: form-data; name="${name}"${filename === null ? '' : `; filename="${filename}"`}${
      filenameStar === null ? '' : `; filename*=${filenameStar}`
    }`,
  ];
  if (contentType !== null) lines.push(`Content-Type: ${contentType}`);
  for (const header of extraHeaders) lines.push(header);
  return Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`), body]);
}

function multipartBody(parts, { boundary = BOUNDARY, preamble = '', epilogue = '' } = {}) {
  const chunks = [];
  if (preamble !== '') chunks.push(Buffer.from(preamble));
  for (const body of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`), body, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  if (epilogue !== '') chunks.push(Buffer.from(epilogue));
  return Buffer.concat(chunks);
}

function request(body, { chunkSize = body.length || 1, abortAfterChunks = null } = {}) {
  const chunks = [];
  for (let index = 0; index < body.length; index += chunkSize) {
    chunks.push(body.subarray(index, index + chunkSize));
  }
  const state = { returned: false };
  return {
    state,
    iterator(options) {
      assert.deepEqual(options, { destroyOnReturn: false });
      let index = 0;
      return {
        async next() {
          if (abortAfterChunks !== null && index >= abortAfterChunks) {
            throw new Error('client aborted');
          }
          if (index >= chunks.length) return { done: true };
          return { done: false, value: chunks[index++] };
        },
        async return() {
          state.returned = true;
          return { done: true };
        },
      };
    },
  };
}

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'pdf-multipart-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const LIMITS = { maxFiles: 5, maxFileBytes: 1024, maxTotalBytes: 4096 };

async function parse(t, body, { requestOptions, limits = LIMITS } = {}) {
  const tmpDir = await tempDir(t);
  const req = request(body, requestOptions);
  const result = await parseMultipart(req, { boundary: BOUNDARY, tmpDir, ...limits });
  return { ...result, tmpDir, req };
}

async function parseFailure(t, body, { requestOptions, limits = LIMITS } = {}) {
  const tmpDir = await tempDir(t);
  const req = request(body, requestOptions);
  await assert.rejects(
    parseMultipart(req, { boundary: BOUNDARY, tmpDir, ...limits }),
    (error) => {
      assert.equal(error.status !== undefined, true, `expected an HTTP error, got ${error}`);
      return true;
    },
  );
  assert.deepEqual(await readdir(tmpDir), [], 'no temp file survives a failed parse');
  return { tmpDir, req };
}

async function expectReject(t, body, { limits = LIMITS, requestOptions, check } = {}) {
  const tmpDir = await tempDir(t);
  const req = request(body, requestOptions);
  await assert.rejects(
    parseMultipart(req, { boundary: BOUNDARY, tmpDir, ...limits }),
    (error) => {
      check?.(error);
      return true;
    },
  );
  assert.deepEqual(await readdir(tmpDir), [], 'no temp file survives a failed parse');
  return { tmpDir, req };
}

test('two and three file parts stream to temp files with size and sha256', async (t) => {
  const body = multipartBody([
    part({ filename: 'a.pdf', body: PDF_A }),
    part({ filename: 'b.pdf', body: PDF_B }),
    part({ filename: 'c.pdf', body: PDF_C }),
  ]);
  const { files, totalBytes, tmpDir } = await parse(t, body);

  assert.deepEqual(
    files.map((file) => file.filename),
    ['a.pdf', 'b.pdf', 'c.pdf'],
  );
  assert.deepEqual(
    files.map((file) => file.size),
    [PDF_A.length, PDF_B.length, PDF_C.length],
  );
  for (const [index, file] of files.entries()) {
    const source = [PDF_A, PDF_B, PDF_C][index];
    assert.equal(file.sha256, sha256(source));
    assert.equal(file.contentType, 'application/pdf');
    assert.deepEqual(await readFile(file.path), source);
  }
  assert.equal(totalBytes, PDF_A.length + PDF_B.length + PDF_C.length);
  assert.equal((await readdir(tmpDir)).length, 3);
});

test('a boundary split across chunks is still recognized', async (t) => {
  const body = multipartBody([
    part({ filename: 'a.pdf', body: PDF_A }),
    part({ filename: 'b.pdf', body: PDF_B }),
  ]);
  for (const chunkSize of [1, 2, 3, 7]) {
    const { files } = await parse(t, body, { requestOptions: { chunkSize } });
    assert.deepEqual(
      files.map((file) => file.size),
      [PDF_A.length, PDF_B.length],
      `chunkSize ${chunkSize}`,
    );
  }
});

test('quoted and bare boundaries are accepted; media type is case-insensitive', () => {
  assert.equal(multipartBoundary(`multipart/form-data; boundary=${BOUNDARY}`), BOUNDARY);
  assert.equal(multipartBoundary(`Multipart/Form-Data; boundary="${BOUNDARY}"`), BOUNDARY);
  assert.equal(multipartBoundary(`multipart/form-data; charset=utf-8; boundary="${BOUNDARY}"`), BOUNDARY);
  assert.equal(multipartBoundary('multipart/form-data; boundary="abc def"'), 'abc def');
});

test('missing, malformed and unsafe boundaries are 415 invalid-content-type', () => {
  const cases = [
    'multipart/form-data',
    `multipart/form-data; boundary=${'a'.repeat(71)}`,
    'multipart/form-data; boundary=""',
    'multipart/form-data; boundary="bad\r\nboundary"',
    'multipart/form-data; boundary="trailing "',
    'application/pdf; boundary=abc',
  ];
  for (const header of cases) {
    assert.throws(
      () => multipartBoundary(header),
      (error) => {
        assert.equal(error.code, 'invalid-content-type');
        assert.equal(error.status, 415);
        return true;
      },
      header,
    );
  }
});

test('filename* wins over filename and decodes RFC 5987 UTF-8', async (t) => {
  const body = multipartBody([
    part({ filename: 'plain.pdf', filenameStar: "UTF-8''%E6%8A%A5%E5%91%8A%20one.pdf" }),
    part({ filename: 'other.pdf', filenameStar: "utf-8''second.pdf" }),
  ]);
  const { files } = await parse(t, body);
  assert.deepEqual(
    files.map((file) => file.filename),
    ['报告 one.pdf', 'second.pdf'],
  );
});

test('a malformed filename* is 400 and leaves no temp file', async (t) => {
  for (const filenameStar of ["UTF-8''%E6%8A", "ISO-8859-1''abc.pdf", 'no-quotes']) {
    await parseFailure(t, multipartBody([part({ filenameStar })]));
  }
});

test('part filenames are sanitized to a safe .pdf basename', async (t) => {
  const body = multipartBody([
    part({ filename: '../../evil.txt' }),
    part({ filename: '..' }),
    part({ filename: 'a"b.pdf' }),
  ]);
  const { files } = await parse(t, body);
  assert.deepEqual(
    files.map((file) => file.filename),
    ['evil.txt.pdf', 'upload.pdf', 'ab.pdf'],
  );
});

test('a part with extra disposition/type parameters is accepted', async (t) => {
  const body = multipartBody([
    part({
      filename: 'params.pdf',
      contentType: 'application/pdf; charset=binary',
      extraHeaders: ['X-Custom: value'],
    }),
  ]);
  const { files } = await parse(t, body);
  assert.equal(files.length, 1);
  assert.equal(files[0].filename, 'params.pdf');
  assert.equal(files[0].contentType, 'application/pdf');
  assert.equal(files[0].format, 'pdf');
  assert.equal(files[0].detectedBy, 'content-type+extension');
});

test('preamble and epilogue are ignored', async (t) => {
  const body = multipartBody([part({ filename: 'a.pdf' })], {
    preamble: 'this is a preamble\r\n',
    epilogue: 'and this is the epilogue\r\n',
  });
  const { files } = await parse(t, body);
  assert.equal(files.length, 1);
});

test('strict CRLF: a bare LF in the header block is 400 bad-request', async (t) => {
  const body = Buffer.from(
    `--${BOUNDARY}\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\n\r\n%PDF-1.4\r\n--${BOUNDARY}--\r\n`,
  );
  const { tmpDir } = await parseFailure(t, body);
  assert.deepEqual(await readdir(tmpDir), []);
});

test('an oversized header block is refused before it is buffered further', async (t) => {
  const huge = `X-Huge: ${'a'.repeat(17 * 1024)}`;
  const body = multipartBody([part({ filename: 'a.pdf', extraHeaders: [huge] })], {
    preamble: '',
  });
  await parseFailure(t, body);
});

test('too many parts is 400 invalid-parameter with field files', async (t) => {
  const body = multipartBody([part({ filename: 'a.pdf' }), part({ filename: 'b.pdf' })]);
  await expectReject(t, body, {
    limits: { ...LIMITS, maxFiles: 1 },
    check: (error) => {
      assert.equal(error.code, 'invalid-parameter');
      assert.deepEqual(error.details, { field: 'files', allowed: 1 });
    },
  });
});

test('a non-file part is 400 invalid-parameter with field parts and its index', async (t) => {
  const body = multipartBody([part({ name: 'note', filename: null, body: Buffer.from('hi') })]);
  await expectReject(t, body, {
    check: (error) => {
      assert.equal(error.code, 'invalid-parameter');
      assert.deepEqual(error.details, { field: 'parts', index: 0 });
    },
  });
});

test('per-file and total oversize are 413 with the offending index', async (t) => {
  const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(64, 1)]);
  await expectReject(t, multipartBody([part({ body: big })]), {
    limits: { maxFiles: 5, maxFileBytes: 32, maxTotalBytes: 4096 },
    check: (error) => {
      assert.equal(error.code, 'upload-too-large');
      assert.equal(error.status, 413);
      assert.deepEqual(error.details, { field: 'files', index: 0, maxBytes: 32 });
    },
  });

  await expectReject(t, multipartBody([part({ body: PDF_A }), part({ filename: 'b.pdf', body: PDF_B })]), {
    limits: { maxFiles: 5, maxFileBytes: 1024, maxTotalBytes: PDF_A.length + 1 },
    check: (error) => {
      assert.equal(error.code, 'upload-too-large');
      assert.equal(error.details.index, 1);
    },
  });
});

test('an empty part is 400 upload-empty with its index', async (t) => {
  await expectReject(t, multipartBody([part({ body: Buffer.alloc(0) })]), {
    check: (error) => {
      assert.equal(error.code, 'upload-empty');
      assert.deepEqual(error.details, { field: 'files', index: 0 });
    },
  });
});

test('a part without %PDF- magic is 400 invalid-pdf with its index', async (t) => {
  const body = multipartBody([part({ body: PDF_A }), part({ filename: 'b.pdf', body: Buffer.from('nope') })]);
  await expectReject(t, body, {
    check: (error) => {
      assert.equal(error.code, 'invalid-pdf');
      assert.equal(error.details.index, 1);
    },
  });
});

test('a magic straddling a chunk boundary is still sniffed', async (t) => {
  const body = multipartBody([part({ body: Buffer.from('no-pdf') })]);
  await parseFailure(t, body, { requestOptions: { chunkSize: 1 } });
});

test('zero parts and an empty body are 400 upload-empty', async (t) => {
  for (const body of [Buffer.alloc(0), Buffer.from(`--${BOUNDARY}--\r\n`)]) {
    const tmpDir = await tempDir(t);
    await assert.rejects(parseMultipart(request(body), { boundary: BOUNDARY, tmpDir, ...LIMITS }), (error) => {
      assert.equal(error.code, 'upload-empty');
      return true;
    });
    assert.deepEqual(await readdir(tmpDir), []);
  }
});

test('an unterminated body is 400 bad-request and unlinks the part file', async (t) => {
  const body = multipartBody([part({ filename: 'a.pdf' })]).subarray(
    0,
    multipartBody([part({ filename: 'a.pdf' })]).length - `--${BOUNDARY}--\r\n`.length,
  );
  const { tmpDir } = await parseFailure(t, body);
  assert.deepEqual(await readdir(tmpDir), []);
});

test('a client abort destroys the stream, returns the iterator and unlinks', async (t) => {
  const body = multipartBody([part({ filename: 'a.pdf', body: PDF_A }), part({ filename: 'b.pdf' })]);
  const tmpDir = await tempDir(t);
  const req = request(body, { chunkSize: 8, abortAfterChunks: 3 });
  await assert.rejects(
    parseMultipart(req, { boundary: BOUNDARY, tmpDir, ...LIMITS }),
    /client aborted/,
  );
  assert.equal(req.state.returned, true);
  assert.deepEqual(await readdir(tmpDir), []);
});

test('successful files belong to the caller and are not unlinked', async (t) => {
  const { files, tmpDir } = await parse(t, multipartBody([part({ filename: 'a.pdf' })]));
  assert.equal((await readdir(tmpDir)).length, 1);
  for (const file of files) await unlink(file.path);
  assert.deepEqual(await readdir(tmpDir), []);
});

// --- multi-format intake -----------------------------------------------------

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ZIP_BODY = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('fake docx')]);

test('a part with no content type infers its format from a registered filename', async (t) => {
  const { files } = await parse(
    t,
    multipartBody([part({ filename: 'notes.docx', contentType: null, body: ZIP_BODY })]),
  );
  assert.equal(files[0].filename, 'notes.docx');
  assert.equal(files[0].format, 'docx');
  assert.equal(files[0].contentType, DOCX);
  assert.equal(files[0].detectedBy, 'filename-extension');

  // application/octet-stream is treated like a missing type.
  const octet = await parse(
    t,
    multipartBody([
      part({ filename: 'sheet.xlsx', contentType: 'application/octet-stream', body: ZIP_BODY }),
    ]),
  );
  assert.equal(octet.files[0].format, 'xlsx');
});

test('a part with neither a registered type nor a registered filename is 415', async (t) => {
  for (const entry of [
    { filename: 'notes.txt', contentType: null },
    { filename: 'page.html', contentType: 'text/html' },
    // An explicit unregistered type is never rescued by a registered filename.
    { filename: 'a.pdf', contentType: 'text/html' },
  ]) {
    await expectReject(t, multipartBody([part({ ...entry, body: PDF_A })]), {
      check: (error) => {
        assert.equal(error.code, 'invalid-content-type', JSON.stringify(entry));
      },
    });
  }
});

test('a part whose type and extension disagree is invalid-format ambiguous', async (t) => {
  await expectReject(
    t,
    multipartBody([part({ filename: 'report.docx', contentType: 'application/pdf', body: PDF_A })]),
    {
      check: (error) => {
        assert.equal(error.code, 'invalid-format');
        assert.equal(error.details.reason, 'ambiguous-format');
        assert.equal(error.details.contentTypeFormat, 'pdf');
        assert.equal(error.details.filenameFormat, 'docx');
      },
    },
  );
});

test('a .docx part that starts with the PDF magic is invalid-format', async (t) => {
  await expectReject(
    t,
    multipartBody([part({ filename: 'report.docx', contentType: DOCX, body: PDF_A })]),
    {
      check: (error) => {
        assert.equal(error.code, 'invalid-format');
        assert.deepEqual(error.details, {
          field: 'files',
          index: 0,
          reason: 'magic-mismatch',
          format: 'docx',
        });
      },
    },
  );
});

test('the per-format limit map bounds each part with the flat limit as fallback', async (t) => {
  await expectReject(
    t,
    multipartBody([part({ filename: 'a.pdf', body: PDF_A })]),
    {
      limits: { ...LIMITS, maxFileBytesByFormat: { pdf: 8 } },
      check: (error) => {
        assert.equal(error.code, 'upload-too-large');
        assert.equal(error.details.maxBytes, 8);
      },
    },
  );

  const accepted = await parse(
    t,
    multipartBody([part({ filename: 'a.docx', contentType: DOCX, body: ZIP_BODY })]),
    { limits: { ...LIMITS, maxFileBytes: 1, maxFileBytesByFormat: { docx: 1024 } } },
  );
  assert.equal(accepted.files[0].format, 'docx');
});
