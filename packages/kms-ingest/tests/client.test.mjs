// tests/client.test.mjs — the zero-dependency agent client: one stub fetch
// captures every request, the pinned --json payload per verb, token precedence,
// usage/server-error exits, download atomicity, files, doctor, the one-command
// chain, and one spawned client <-> live server round trip.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { main } from '../client.mjs';
import { PACKAGE_ROOT } from '../src/config.mjs';
import { FORMATS, contentTypesFor } from '../src/formats.mjs';

const JOB_ID = 'job_20261221135500_ab12cd34';
const SECOND_JOB_ID = 'job_20261221135500_ab12cd35';
const BATCH_ID = 'bat_20261221135500_ab12cd34';
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');

function memoryStream() {
  const chunks = [];
  return {
    write(chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    },
    text() {
      return Buffer.concat(chunks).toString('utf8');
    },
    buffer() {
      return Buffer.concat(chunks);
    },
  };
}

function jsonResponse(value, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function envelope(data) {
  return { status: 0, data };
}

function errorEnvelope(code, message, details) {
  return {
    status: -1,
    code,
    msg: message,
    ...(details === undefined ? {} : { errors: details }),
  };
}

function jobResource(overrides = {}) {
  const id = overrides.id ?? JOB_ID;
  return {
    id,
    status: 'queued',
    createdAt: '2026-12-21T13:55:00.123Z',
    updatedAt: '2026-12-21T13:55:00.123Z',
    startedAt: null,
    finishedAt: null,
    input: { filename: 'manual.pdf', size: PDF.length, sha256: 'a'.repeat(64), contentType: 'application/pdf' },
    options: { until: 'S6', profile: 'default', target: 'manual', priority: 0 },
    progress: null,
    attempts: 0,
    maxAttempts: 3,
    exitCode: null,
    error: null,
    result: null,
    cancelRequested: false,
    expiresAt: '2026-12-28T13:55:00.123Z',
    links: {
      self: `/r/NopKmsIngestApi__job?jobId=${id}`,
      wait: `/r/NopKmsIngestApi__waitJob?jobId=${id}`,
      cancel: `/r/NopKmsIngestApi__cancelJob`,
    },
    ...overrides,
  };
}

function batchAggregate(overrides = {}) {
  return {
    id: BATCH_ID,
    status: 'succeeded',
    counts: {
      queued: 0,
      running: 0,
      succeeded: 2,
      failed: 0,
      cancelled: 0,
      expired: 0,
      total: 2,
    },
    jobs: [
      { id: JOB_ID, target: 'a', status: 'succeeded', errorReason: null },
      { id: SECOND_JOB_ID, target: 'b', status: 'succeeded', errorReason: null },
    ],
    errorReason: null,
    createdAt: '2026-12-21T13:55:00.123Z',
    updatedAt: '2026-12-21T13:56:00.123Z',
    expiresAt: '2026-12-28T13:55:00.123Z',
    ...overrides,
  };
}

function stubFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const call = {
      url: String(url),
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      body: init.body,
      signal: init.signal,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { fetchImpl, calls };
}

function defaultHandler(call) {
  const { pathname } = new URL(call.url);
  if (pathname === '/f/upload' && call.method === 'POST') {
    const contentType = String(call.headers['Content-Type'] ?? call.headers['content-type'] ?? '');
    if (contentType.startsWith('multipart/form-data')) {
      return jsonResponse(
        envelope({
          value: null,
          filename: null,
          batchId: BATCH_ID,
          batch: {
            id: BATCH_ID,
            jobIds: [JOB_ID, SECOND_JOB_ID],
            createdAt: '2026-12-21T13:55:00.123Z',
            batchSize: 2,
          },
          jobIds: [JOB_ID, SECOND_JOB_ID],
          jobs: [jobResource(), jobResource({ id: SECOND_JOB_ID, options: { until: 'S6', profile: 'default', target: 'b', priority: 0 } })],
        }),
      );
    }
    return jsonResponse(envelope({ value: '/f/download/00000000-0000-0000-0000-00000000000a', filename: 'manual.pdf', jobId: JOB_ID, job: jobResource() }));
  }
  if (pathname === '/r/NopKmsIngestApi__findJobs') {
    return jsonResponse(envelope({ items: [jobResource()], nextCursor: null, total: 1 }));
  }
  if (pathname === '/r/NopKmsIngestApi__job' && call.method === 'GET') {
    return jsonResponse(envelope({ job: jobResource() }));
  }
  if (pathname === '/r/NopKmsIngestApi__cancelJob' && call.method === 'POST') {
    return jsonResponse(envelope({ job: jobResource({ status: 'cancelled' }) }));
  }
  if (pathname === '/r/NopKmsIngestApi__waitJob') {
    return jsonResponse(envelope({ job: jobResource(), timedOut: false }));
  }
  if (pathname === '/r/NopKmsIngestApi__retryJob') {
    return jsonResponse(envelope({ job: jobResource() }));
  }
  if (pathname === '/r/NopKmsIngestApi__publishJob' && call.method === 'POST') {
    return jsonResponse(envelope({ job: jobResource({ status: 'succeeded' }) }));
  }
  if (pathname === '/r/NopKmsIngestApi__queue' && call.method === 'GET') {
    return jsonResponse(
      envelope({
        paused: false,
        counts: { queued: 0, running: 0 },
        workers: { total: 1, busy: 0 },
        oldestQueuedAt: null,
        activeJobIds: [],
      }),
    );
  }
  if (pathname === '/r/NopKmsIngestApi__pauseQueue' || pathname === '/r/NopKmsIngestApi__resumeQueue') {
    return jsonResponse(envelope({ paused: pathname.endsWith('pause') }));
  }
  if (pathname === '/r/NopKmsIngestApi__purgeJobs') {
    return jsonResponse(envelope({ purged: [], failed: [] }));
  }
  if (pathname === '/metrics') {
    return jsonResponse(envelope({ uptimeMs: 1, http: { requests: 0 } }));
  }
  if (pathname === '/r/NopKmsIngestApi__batch') {
    return jsonResponse(envelope({ batch: batchAggregate(), result: { value: '/f/download/00000000-0000-0000-0000-00000000000b', filename: 'batch.zip' } }));
  }
  if (pathname === '/r/NopKmsIngestApi__waitBatch') {
    return jsonResponse(envelope({ batch: batchAggregate(), timedOut: false }));
  }
  if (pathname === '/f/download/00000000-0000-0000-0000-00000000000b') {
    return new Response(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), { status: 200 });
  }
  if (pathname === '/f/download/00000000-0000-0000-0000-00000000000a') {
    return new Response(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), { status: 200 });
  }
  if (pathname === '/r/NopKmsIngestApi__jobFiles') {
    return jsonResponse(envelope({
      jobId: JOB_ID,
      input: { value: '/f/download/00000000-0000-0000-0000-00000000000a', filename: 'manual.pdf' },
      log: { value: '/f/download/00000000-0000-0000-0000-00000000000c', filename: `${JOB_ID}.log` },
      result: { value: '/f/download/00000000-0000-0000-0000-00000000000d', filename: 'manual-result.zip' },
      files: [{ path: 'chapter 1/报告.md', size: 6, sha256: 'c'.repeat(64), value: '/f/download/00000000-0000-0000-0000-00000000000e', filename: '报告.md' }],
      total: 1,
      manifest: { createdAt: '2026-12-21T13:56:00.000Z', generator: 'test', zip: {}, input: {}, converter: null, assets: {} },
    }));
  }
  if (pathname === '/f/download/00000000-0000-0000-0000-00000000000d' || pathname === '/f/download/00000000-0000-0000-0000-00000000000e') {
    return new Response(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), { status: 200 });
  }
  throw new Error(`unexpected request: ${call.method} ${call.url}`);
}

async function invoke(
  argv,
  { handler = defaultHandler, env = {}, cwd = process.cwd() } = {},
) {
  const stdout = memoryStream();
  const stderr = memoryStream();
  const stub = stubFetch(handler);
  const code = await main(argv, { env, fetchImpl: stub.fetchImpl, stdout, stderr, cwd });
  return {
    code,
    stdout: stdout.text(),
    stderr: stderr.text(),
    stdoutBuffer: stdout.buffer(),
    calls: stub.calls,
  };
}

async function withTempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'pdf-client-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function withPdf(t, content = PDF) {
  const dir = await withTempDir(t);
  const file = path.join(dir, 'manual.pdf');
  await writeFile(file, content);
  return { dir, file };
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

// Splits a built multipart body into its parts so a test can assert each part's
// own headers and payload bytes.
function multipartParts(body, boundary) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const delimiter = Buffer.from(`--${boundary}`);
  const parts = [];
  let index = buffer.indexOf(delimiter);
  while (index >= 0) {
    const next = buffer.indexOf(delimiter, index + delimiter.length);
    if (next < 0) break;
    const chunk = buffer.subarray(index + delimiter.length, next);
    const headerEnd = chunk.indexOf('\r\n\r\n');
    if (headerEnd >= 0) {
      const headers = {};
      for (const line of chunk.subarray(2, headerEnd).toString('latin1').split('\r\n')) {
        const colon = line.indexOf(':');
        if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
      }
      parts.push({ headers, payload: chunk.subarray(headerEnd + 4, chunk.length - 2) });
    }
    index = next;
  }
  return parts;
}

test('verbs send the pinned method, path, query and headers', async (t) => {
  const { dir, file } = await withPdf(t);
  const cases = [
    { argv: ['upload', file], method: 'POST', pathname: '/f/upload' },
    {
      argv: [
        'upload',
        file,
        '--until',
        'S2',
        '--profile',
        'alt',
        '--target',
        't1',
        '--priority',
        '3',
        '--filename',
        'x.pdf',
        '--idempotency-key',
        'abcdefgh',
      ],
      method: 'POST',
      pathname: '/f/upload',
      query: { until: 'S2', profile: 'alt', target: 't1', priority: '3', filename: 'x.pdf' },
      idempotencyKey: 'abcdefgh',
    },
    { argv: ['status', JOB_ID], method: 'GET', pathname: '/r/NopKmsIngestApi__job' },
    {
      argv: ['wait', JOB_ID],
      method: 'GET',
      pathname: '/r/NopKmsIngestApi__waitJob',
      query: { jobId: JOB_ID, timeout: '120' },
    },
    {
      argv: ['wait', JOB_ID, '--wait-timeout', '5'],
      method: 'GET',
      pathname: '/r/NopKmsIngestApi__waitJob',
      query: { jobId: JOB_ID, timeout: '5' },
    },
    { argv: ['list'], method: 'GET', pathname: '/r/NopKmsIngestApi__findJobs' },
    {
      argv: ['list', '--status', 'queued', '--limit', '5', '--cursor', 'abc'],
      method: 'GET',
      pathname: '/r/NopKmsIngestApi__findJobs',
      query: { status: 'queued', limit: '5', cursor: 'abc' },
    },
    { argv: ['cancel', JOB_ID], method: 'POST', pathname: '/r/NopKmsIngestApi__cancelJob' },
    { argv: ['retry', JOB_ID], method: 'POST', pathname: '/r/NopKmsIngestApi__retryJob' },
    { argv: ['publish', JOB_ID], method: 'POST', pathname: '/r/NopKmsIngestApi__publishJob' },
    { argv: ['queue'], method: 'GET', pathname: '/r/NopKmsIngestApi__queue' },
    { argv: ['pause'], method: 'POST', pathname: '/r/NopKmsIngestApi__pauseQueue' },
    { argv: ['resume'], method: 'POST', pathname: '/r/NopKmsIngestApi__resumeQueue' },
    { argv: ['purge'], method: 'POST', pathname: '/r/NopKmsIngestApi__purgeJobs' },
    { argv: ['metrics'], method: 'GET', pathname: '/metrics' },
  ];

  for (const entry of cases) {
    const result = await invoke(entry.argv, { cwd: dir });
    assert.equal(result.code, 0, `${entry.argv.join(' ')}: ${result.stderr}`);
    assert.equal(result.calls.length, 1, entry.argv.join(' '));
    const [call] = result.calls;
    assert.equal(call.method, entry.method, entry.argv.join(' '));
    const url = new URL(call.url);
    assert.equal(url.pathname, entry.pathname, entry.argv.join(' '));
    for (const [key, value] of Object.entries(entry.query ?? {})) {
      assert.equal(url.searchParams.get(key), value, `${entry.argv.join(' ')} ${key}`);
    }
    if (entry.query) {
      assert.deepEqual(
        [...url.searchParams.keys()].sort(),
        Object.keys(entry.query).sort(),
        entry.argv.join(' '),
      );
    }
    assert.equal(call.headers.Authorization, undefined);
    assert.equal(call.headers['Idempotency-Key'], entry.idempotencyKey);
    assert.ok(call.signal instanceof AbortSignal, 'every request carries an abort signal');
    if (entry.method === 'POST' && entry.pathname === '/f/upload') {
      assert.equal(call.headers['Content-Type'], 'application/pdf');
      assert.deepEqual(Buffer.from(call.body), PDF);
    } else if (
      entry.method === 'POST' &&
      ['/r/NopKmsIngestApi__cancelJob', '/r/NopKmsIngestApi__retryJob', '/r/NopKmsIngestApi__publishJob'].includes(entry.pathname)
    ) {
      // cancel/retry/publish carry a flat {jobId} body.
      assert.deepEqual(JSON.parse(String(call.body ?? '{}')), { jobId: JOB_ID });
      assert.equal(call.headers['Content-Type'], 'application/json');
    } else {
      assert.equal(call.body, undefined);
      assert.equal(call.headers['Content-Type'], undefined);
    }
  }
});

test('--json prints the parsed server envelope verbatim', async (t) => {
  const { dir, file } = await withPdf(t);
  const ENV = envelope({
    job: jobResource(),
    items: [],
    nextCursor: null,
    total: 0,
    paused: false,
    purged: [],
    failed: [],
    timedOut: false,
  });
  const handler = () => jsonResponse(ENV);
  const cases = [
    ['upload', file],
    ['status', JOB_ID],
    ['wait', JOB_ID],
    ['list'],
    ['cancel', JOB_ID],
    ['retry', JOB_ID],
    ['publish', JOB_ID],
    ['queue'],
    ['pause'],
    ['resume'],
    ['purge'],
    ['metrics'],
  ];
  for (const argv of cases) {
    const result = await invoke([...argv, '--json'], { cwd: dir, handler });
    assert.equal(result.code, 0, `${argv.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, `${JSON.stringify(ENV, null, 2)}\n`, argv.join(' '));
  }
});

test('human output is a job block, a list table and a queue table', async (t) => {
  const { dir } = await withPdf(t);

  const status = await invoke(['status', JOB_ID], { cwd: dir });
  assert.equal(status.code, 0);
  assert.match(status.stdout, /^id: job_/m);
  assert.match(status.stdout, /^status: queued$/m);
  assert.match(status.stdout, /^stage: -$/m);
  assert.match(status.stdout, /^attempts: 0$/m);
  assert.match(status.stdout, /^createdAt: 2026-12-21T13:55:00\.123Z$/m);
  assert.match(status.stdout, /links: self=\/r\/NopKmsIngestApi__job\?jobId=/);

  const list = await invoke(['list'], { cwd: dir });
  assert.equal(list.code, 0);
  assert.match(list.stdout, /^ID\s+STATUS\s+ATTEMPTS\s+CREATED$/m);
  assert.match(list.stdout, /^total: 1$/m);
  assert.match(list.stdout, /^nextCursor: -$/m);

  const queue = await invoke(['queue'], { cwd: dir });
  assert.equal(queue.code, 0);
  assert.match(queue.stdout, /^paused\s+false$/m);
  assert.match(queue.stdout, /^counts\s+\{"queued":0,"running":0\}$/m);
});

test('token precedence is --token > --token-file > env token > env token file', async (t) => {
  const dir = await withTempDir(t);
  await writeFile(path.join(dir, 'token.txt'), '  file-token\n');
  await writeFile(path.join(dir, 'env-token.txt'), 'env-file-token\n');

  const cases = [
    {
      argv: ['status', JOB_ID, '--token', 'cli-token'],
      env: { PDF_PIPELINE_TOKEN: 'env-token' },
      expected: 'cli-token',
    },
    {
      argv: ['status', JOB_ID, '--token-file', 'token.txt'],
      env: { PDF_PIPELINE_TOKEN: 'env-token' },
      expected: 'file-token',
    },
    {
      argv: ['status', JOB_ID],
      env: { PDF_PIPELINE_TOKEN: 'env-token', PDF_PIPELINE_TOKEN_FILE: 'env-token.txt' },
      expected: 'env-token',
    },
    {
      argv: ['status', JOB_ID],
      env: { PDF_PIPELINE_TOKEN_FILE: 'env-token.txt' },
      expected: 'env-file-token',
    },
  ];

  for (const entry of cases) {
    const result = await invoke(entry.argv, { cwd: dir, env: entry.env });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.calls[0].headers.Authorization, `Bearer ${entry.expected}`);
  }

  const none = await invoke(['status', JOB_ID], { cwd: dir, env: {} });
  assert.equal(none.calls[0].headers.Authorization, undefined);
});

test('the token never appears in output or an error', async () => {
  const token = 'tok-super-secret-value';
  const result = await invoke(['status', JOB_ID, '--token', token], {
    handler: () =>
      jsonResponse(errorEnvelope('unauthorized', 'Missing or invalid credentials'), {
        status: 401,
      }),
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /unauthorized/);
  assert.equal(result.stdout.includes(token), false);
  assert.equal(result.stderr.includes(token), false);
});

test('server envelopes map to exit 1 carrying the server code', async () => {
  for (const [status, code] of [
    [401, 'unauthorized'],
    [404, 'not-found'],
  ]) {
    const result = await invoke(['status', JOB_ID], {
      handler: () => jsonResponse(errorEnvelope(code, 'request refused'), { status }),
    });
    assert.equal(result.code, 1, code);
    assert.match(result.stderr, new RegExp(code));
    assert.match(result.stderr, /request refused/);
  }
});

test('usage errors exit 2, print to stderr and send no request', async (t) => {
  const { dir, file } = await withPdf(t);
  const cases = [
    ['nope'],
    ['status'],
    ['status', JOB_ID, '--bogus'],
    ['upload'],
    ['upload', file, '--priority', '10'],
    ['upload', file, '--until', 'S9'],
    ['list', '--limit', '0'],
    ['wait', JOB_ID, '--wait-timeout', '121'],
    ['wait', JOB_ID, '--wait-timeout', 'abc'],
    ['--url', 'not a url', 'status', JOB_ID],
    ['--url', 'ftp://example.com', 'status', JOB_ID],
    ['--request-timeout', '0', 'status', JOB_ID],
    ['download', JOB_ID],
    ['upload', file, '--download', 'x.zip'],
    ['status', JOB_ID, '--token-file', path.join(dir, 'missing.txt')],
  ];
  for (const argv of cases) {
    const result = await invoke(argv, { cwd: dir });
    assert.equal(result.code, 2, argv.join(' '));
    assert.notEqual(result.stderr, '', argv.join(' '));
    assert.equal(result.calls.length, 0, `no request for ${argv.join(' ')}`);
  }
});

test('--request-timeout aborts a stub fetch that observes its signal', { timeout: 20000 }, async () => {
  // AbortSignal.timeout uses an unref'ed timer in Node 22; without another ref'ed
  // handle the test runner sees an empty event loop before the 50ms abort fires and
  // cancels this test plus every following top-level test in the file.
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    for (let i = 0; i < 10; i += 1) {
      const result = await invoke(['status', JOB_ID, '--request-timeout', '0.05'], {
        handler: (call) => {
          assert.ok(call.signal instanceof AbortSignal);
          return new Promise((_, reject) => {
            call.signal.addEventListener('abort', () => reject(new Error('aborted by stub')), {
              once: true,
            });
          });
        },
      });
      assert.equal(result.code, 1);
      assert.match(result.stderr, /net-error/);
      assert.match(result.stderr, /timed out/);
    }
  } finally {
    clearTimeout(keepAlive);
  }
});

function manifestResponse() {
  return {
    jobId: JOB_ID,
    input: { value: '/f/download/00000000-0000-0000-0000-00000000000a', filename: 'manual.pdf' },
    log: { value: '/f/download/00000000-0000-0000-0000-00000000000c', filename: `${JOB_ID}.log` },
    result: { value: '/f/download/00000000-0000-0000-0000-00000000000d', filename: 'manual-result.zip' },
    files: [{ path: 'chapter 1/报告.md', size: 6, sha256: 'c'.repeat(64), value: '/f/download/00000000-0000-0000-0000-00000000000e', filename: '报告.md' }],
    total: 1,
    manifest: { createdAt: '2026-12-21T13:55:00.000Z', generator: 'test', zip: {}, input: {}, converter: null, assets: {} },
  };
}

test('download streams to a temp file, renames atomically and reports sha256', async (t) => {
  const dir = await withTempDir(t);
  const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xff]);
  const out = path.join(dir, 'result.zip');
  const zipResponse = () => new Response(zipBytes, { status: 200 });
  const handler = (call) => {
    const { pathname } = new URL(call.url);
    if (pathname === '/r/NopKmsIngestApi__jobFiles') return jsonResponse(envelope(manifestResponse()));
    return zipResponse();
  };

  const result = await invoke(['download', JOB_ID, '--out', out, '--json'], { cwd: dir, handler });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    path: out,
    bytes: zipBytes.length,
    sha256: sha256(zipBytes),
  });
  assert.deepEqual(await readFile(out), zipBytes);
  assert.deepEqual(
    (await readdir(dir)).filter((name) => name.includes('.tmp.')),
    [],
  );
  assert.equal(new URL(result.calls[0].url).pathname, '/r/NopKmsIngestApi__jobFiles');
  assert.equal(new URL(result.calls[1].url).pathname, '/f/download/00000000-0000-0000-0000-00000000000d');

  const refused = await invoke(['download', JOB_ID, '--out', out], { cwd: dir, handler });
  assert.equal(refused.code, 2);
  assert.equal(refused.calls.length, 0, 'an existing destination is refused before the request');
  assert.match(refused.stderr, /--force/);

  const forced = await invoke(['download', JOB_ID, '--out', out, '--force', '--json'], {
    cwd: dir,
    handler: (call) => {
      const { pathname } = new URL(call.url);
      if (pathname === '/r/NopKmsIngestApi__jobFiles') return jsonResponse(envelope(manifestResponse()));
      return zipResponse();
    },
  });
  assert.equal(forced.code, 0, forced.stderr);
  assert.deepEqual(await readFile(out), zipBytes);

  const missingParent = await invoke(
    ['download', JOB_ID, '--out', path.join(dir, 'missing', 'x.zip')],
    {
      cwd: dir,
      handler: (call) => {
        const { pathname } = new URL(call.url);
        if (pathname === '/r/NopKmsIngestApi__jobFiles') return jsonResponse(envelope(manifestResponse()));
        return zipResponse();
      },
    },
  );
  assert.equal(missingParent.code, 2);
  assert.equal(missingParent.calls.length, 0);
});

test('a failed download leaves no partial file', async (t) => {
  const dir = await withTempDir(t);
  const out = path.join(dir, 'result.zip');
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.error(new Error('stream boom'));
    },
  });
  const result = await invoke(['download', JOB_ID, '--out', out], {
    cwd: dir,
    handler: (call) => {
      const { pathname } = new URL(call.url);
      if (pathname === '/r/NopKmsIngestApi__jobFiles') return jsonResponse(envelope(manifestResponse()));
      return new Response(stream);
    },
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /stream boom/);
  assert.deepEqual(await readdir(dir), []);
});

test('files prints the manifest, fetches one file and enforces --json with --out', async (t) => {
  const dir = await withTempDir(t);
  const manifest = {
    jobId: JOB_ID,
    files: [{ path: 'chapter 1/报告.md', size: 4, sha256: 'b'.repeat(64) }],
    total: 1,
    manifest: { createdAt: '2026-12-21T13:55:10.000Z', generator: { service: 'pdf-pipeline' }, zip: {} },
  };

  const listed = await invoke(['files', JOB_ID, '--json'], {
    cwd: dir,
    handler: () => jsonResponse(envelope(manifest)),
  });
  assert.equal(listed.code, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), envelope(manifest));
  assert.equal(new URL(listed.calls[0].url).pathname, '/r/NopKmsIngestApi__jobFiles');

  const content = Buffer.from([0, 1, 2, 255]);
  const out = path.join(dir, 'one-file.bin');
  const fetched = await invoke(['files', JOB_ID, 'chapter 1/报告.md', '--out', out, '--json'], {
    cwd: dir,
    handler: (call) => {
      const { pathname } = new URL(call.url);
      if (pathname === '/r/NopKmsIngestApi__jobFiles') {
        return jsonResponse(envelope({
          jobId: JOB_ID,
          files: [{ path: 'chapter 1/报告.md', size: 4, sha256: 'b'.repeat(64), value: '/f/download/00000000-0000-0000-0000-00000000000e', filename: '报告.md' }],
          total: 1,
          manifest: {},
        }));
      }
      return new Response(content);
    },
  });
  assert.equal(fetched.code, 0, fetched.stderr);
  assert.deepEqual(JSON.parse(fetched.stdout), { path: out, bytes: content.length });
  assert.deepEqual(await readFile(out), content);
  assert.equal(
    new URL(fetched.calls[1].url).pathname,
    '/f/download/00000000-0000-0000-0000-00000000000e',
  );

  const raw = await invoke(['files', JOB_ID, 'chapter 1/报告.md'], {
    cwd: dir,
    handler: (call) => {
      const { pathname } = new URL(call.url);
      if (pathname === '/r/NopKmsIngestApi__jobFiles') {
        return jsonResponse(envelope({
          jobId: JOB_ID,
          files: [{ path: 'chapter 1/报告.md', size: 4, sha256: 'b'.repeat(64), value: '/f/download/00000000-0000-0000-0000-00000000000e', filename: '报告.md' }],
          total: 1,
          manifest: {},
        }));
      }
      return new Response(content);
    },
  });
  assert.equal(raw.code, 0, raw.stderr);
  assert.deepEqual(raw.stdoutBuffer, content);

  const refused = await invoke(['files', JOB_ID, 'chapter 1/报告.md', '--json'], {
    cwd: dir,
    handler: () => new Response(content),
  });
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /--out/);
});

function doctorHandler({ authRequired = true, queueStatus = 200, healthOk = true } = {}) {
  const health = {
    ok: healthOk,
    service: 'pdf-pipeline',
    version: '0.1.0',
    uptimeMs: 5,
    queue: { queued: 0, running: 0, paused: false },
    workers: { total: 1, busy: 0 },
    jobs: { succeeded: 0, failed: 0, cancelled: 0, expired: 0, corrupt: 0, orphan: 0, missingInput: 0 },
    storage: { dataRoot: '/tmp/data', freeBytes: 10, minFreeBytes: 1, ok: true },
    pipeline: { ingestCli: '/x/cli.mjs', available: true },
    auth: { required: authRequired },
    reasons: healthOk ? [] : ['pipeline-unavailable'],
  };
  return (call) => {
    const { pathname } = new URL(call.url);
    if (pathname === '/health') {
      if (healthOk) return jsonResponse({ ok: true, data: health, requestId: 'req_test_0001' });
      return jsonResponse(
        {
          status: -1,
          code: 'nop.err.kms.ingest.service-unavailable',
          msg: 'Service is not ready',
          errors: { reasons: health.reasons, health },
        },
        { status: 503 },
      );
    }
    if (pathname === '/r/NopKmsIngestApi__capabilities') {
      return jsonResponse(envelope({ service: 'pdf-pipeline', version: '0.1.0' }));
    }
    if (pathname === '/r/NopKmsIngestApi__queue') {
      if (queueStatus === 200) {
        return jsonResponse(envelope({ paused: false, counts: {}, workers: {} }));
      }
      if (queueStatus === 401) {
        return jsonResponse(errorEnvelope('unauthorized', 'Missing or invalid credentials'), {
          status: 401,
        });
      }
      if (queueStatus === 403) {
        return jsonResponse(errorEnvelope('forbidden', 'Token lacks the required scope'), {
          status: 403,
        });
      }
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  };
}

test('doctor classifies auth and exits 0 only when health and auth are fine', async () => {
  const OK_TOKEN = { env: { PDF_PIPELINE_TOKEN: 'tok' } };

  const allOk = await invoke(['doctor', '--json'], {
    handler: doctorHandler(),
    ...OK_TOKEN,
  });
  assert.equal(allOk.code, 0, allOk.stderr);
  const allOkPayload = JSON.parse(allOk.stdout);
  assert.equal(allOkPayload.ok, true);
  assert.deepEqual(
    allOkPayload.checks.map((check) => check.name),
    ['service', 'version', 'health', 'auth', 'ingestCli', 'dataRoot'],
  );
  assert.equal(allOkPayload.checks.find((check) => check.name === 'auth').detail, 'ok');

  const noAuthNeeded = await invoke(['doctor', '--json'], {
    handler: doctorHandler({ authRequired: false }),
    env: {},
  });
  assert.equal(noAuthNeeded.code, 0, noAuthNeeded.stderr);
  assert.equal(
    JSON.parse(noAuthNeeded.stdout).checks.find((check) => check.name === 'auth').detail,
    'not-required',
  );

  const cases = [
    { label: 'health-not-ok', options: { healthOk: false }, env: OK_TOKEN.env, detail: null },
    { label: 'missing-token', options: {}, env: {}, detail: 'missing-token' },
    { label: 'invalid-token', options: { queueStatus: 401 }, env: OK_TOKEN.env, detail: 'invalid-token' },
    { label: 'insufficient-scope', options: { queueStatus: 403 }, env: OK_TOKEN.env, detail: 'insufficient-scope' },
  ];
  for (const entry of cases) {
    const result = await invoke(['doctor', '--json'], {
      handler: doctorHandler(entry.options),
      env: entry.env,
    });
    assert.equal(result.code, 1, entry.label);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, false, entry.label);
    if (entry.detail) {
      assert.equal(
        payload.checks.find((check) => check.name === 'auth').detail,
        entry.detail,
        entry.label,
      );
    }
  }
});

test('upload --wait --download is the one-command agent loop', async (t) => {
  const { dir, file } = await withPdf(t);
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x0a, 0x00]);
  const out = path.join(dir, 'result.zip');
  const succeeded = jobResource({
    status: 'succeeded',
    attempts: 1,
    exitCode: 0,
    result: {
      workdir: 'manual',
      zip: { size: zip.length, sha256: sha256(zip), filename: `manual-${JOB_ID.slice(-8)}.zip` },
      files: { count: 2, bytes: 10 },
      published: null,
    },
  });
  const handler = (call) => {
    const { pathname } = new URL(call.url);
    if (pathname === '/f/upload' && call.method === 'POST') {
      return jsonResponse(envelope({ job: jobResource() }), { status: 202 });
    }
    if (pathname === '/r/NopKmsIngestApi__waitJob') {
      return jsonResponse(envelope({ job: succeeded, timedOut: false }));
    }
    if (pathname === '/r/NopKmsIngestApi__jobFiles') {
      return jsonResponse(envelope({
        jobId: JOB_ID,
        input: { value: '/f/download/00000000-0000-0000-0000-00000000000a', filename: 'x.pdf' },
        log: { value: '/f/download/00000000-0000-0000-0000-00000000000c', filename: 'x.log' },
        result: { value: '/f/download/00000000-0000-0000-0000-00000000000d', filename: 'result.zip' },
        files: [], total: 0, manifest: {},
      }));
    }
    if (pathname === '/f/download/00000000-0000-0000-0000-00000000000d') return new Response(zip, { status: 200 });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  };

  const result = await invoke(['upload', file, '--wait', '--download', out, '--json'], {
    cwd: dir,
    handler,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    job: succeeded,
    download: { path: out, bytes: zip.length, sha256: sha256(zip) },
  });
  assert.deepEqual(await readFile(out), zip);
});

test('upload --wait --download does not download a failed job and exits 1', async (t) => {
  const { dir, file } = await withPdf(t);
  const out = path.join(dir, 'result.zip');
  const failed = jobResource({
    status: 'failed',
    attempts: 1,
    exitCode: 3,
    error: { reason: 'pipeline-failed', message: 'boom', exitCode: 3 },
  });
  const handler = (call) => {
    const { pathname } = new URL(call.url);
    if (pathname === '/f/upload' && call.method === 'POST') {
      return jsonResponse(envelope({ job: jobResource() }), { status: 202 });
    }
    if (pathname === '/r/NopKmsIngestApi__waitJob') {
      return jsonResponse(envelope({ job: failed, timedOut: false }));
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  };

  const result = await invoke(['upload', file, '--wait', '--download', out, '--json'], {
    cwd: dir,
    handler,
  });
  assert.equal(result.code, 1);
  assert.deepEqual(JSON.parse(result.stdout), { job: failed, download: null });
  assert.equal(result.calls.some((call) => call.url.includes('/result')), false);
});

test('upload --wait without --download prints the wait envelope', async (t) => {
  const { dir, file } = await withPdf(t);
  const waited = envelope({ job: jobResource({ status: 'succeeded' }), timedOut: false });
  const handler = (call) => {
    const { pathname } = new URL(call.url);
    if (pathname === '/f/upload' && call.method === 'POST') {
      return jsonResponse(envelope({ job: jobResource() }), { status: 202 });
    }
    if (pathname === '/r/NopKmsIngestApi__waitJob') return jsonResponse(waited);
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  };

  const result = await invoke(['upload', file, '--wait', '--json'], { cwd: dir, handler });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), waited);
});

test('spawned client <-> live server: upload, wait and download with a token', { timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pdf-client-integration-'));
  const dataRoot = path.join(dir, 'data');
  const configPath = path.join(dir, 'config.json');
  await writeFile(configPath, JSON.stringify({ auth: { required: true }, limits: { minFreeBytes: 1 } }));
  const token = `tok-${randomBytes(6).toString('hex')}`;
  const pdfPath = path.join(dir, 'manual.pdf');
  await writeFile(pdfPath, PDF);
  const zipPath = path.join(dir, 'result.zip');

  const server = spawn(
    process.execPath,
    [
      path.join(PACKAGE_ROOT, 'server.mjs'),
      'serve',
      '--port',
      '0',
      '--data-root',
      dataRoot,
      '--config',
      configPath,
      '--ingest-cli',
      path.join(PACKAGE_ROOT, 'tests', 'fixtures', 'fake-ingest.mjs'),
    ],
    {
      cwd: PACKAGE_ROOT,
      env: { ...process.env, PDF_PIPELINE_TOKEN: token, FAKE_INGEST_MODE: 'success' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let serverStderr = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`server.started not seen within 10s; stderr:\n${serverStderr}`));
    }, 10000);
    timer.unref();
    server.stderr.on('data', (chunk) => {
      serverStderr += chunk.toString();
      let index;
      while ((index = serverStderr.indexOf('\n')) >= 0) {
        const line = serverStderr.slice(0, index);
        serverStderr = serverStderr.slice(index + 1);
        let parsed = null;
        try {
          parsed = JSON.parse(line);
        } catch {
          parsed = null;
        }
        if (parsed?.event === 'server.started') {
          clearTimeout(timer);
          resolve(`http://127.0.0.1:${parsed.port}`);
        }
      }
    });
    server.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with ${code}`));
    });
  });

  t.after(async () => {
    if (server.exitCode === null) {
      server.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => server.kill('SIGKILL'), 5000);
        server.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    await rm(dir, { recursive: true, force: true });
  });

  const client = spawn(
    process.execPath,
    [
      path.join(PACKAGE_ROOT, 'client.mjs'),
      'upload',
      pdfPath,
      '--url',
      url,
      '--token',
      token,
      '--wait',
      '--download',
      zipPath,
      '--json',
    ],
    { cwd: PACKAGE_ROOT, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let stdout = '';
  let clientStderr = '';
  client.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  client.stderr.on('data', (chunk) => {
    clientStderr += chunk.toString();
  });
  const killTimer = setTimeout(() => client.kill('SIGKILL'), 60000);
  const code = await new Promise((resolve, reject) => {
    client.once('error', reject);
    client.once('exit', resolve);
  });
  clearTimeout(killTimer);

  assert.equal(code, 0, clientStderr);
  const payload = JSON.parse(stdout);
  assert.equal(payload.job.status, 'succeeded');
  assert.equal(payload.download.path, zipPath);
  const zipBytes = await readFile(zipPath);
  assert.equal(zipBytes.subarray(0, 4).toString('latin1'), 'PK\x03\x04');
  assert.equal(zipBytes.length, payload.download.bytes);
  assert.equal(sha256(zipBytes), payload.download.sha256);

  const unzip = spawnSync('unzip', ['-t', zipPath]);
  if (unzip.error?.code === 'ENOENT') {
    t.diagnostic('unzip not installed; ZIP integrity check skipped');
  } else {
    assert.equal(unzip.status, 0, String(unzip.stderr));
  }

  assert.equal(stdout.includes(token), false);
  assert.equal(clientStderr.includes(token), false);
});

// ---------------------------------------------------------------------------
// M3-WI8: multi-file upload and the batch verbs
// ---------------------------------------------------------------------------

test('two files send one multipart body with both filenames and byte sequences', async (t) => {
  const dir = await withTempDir(t);
  const firstBytes = Buffer.from('%PDF-1.4\nfirst\n%%EOF\n');
  const secondBytes = Buffer.from('%PDF-1.4\nsecond\n%%EOF\n');
  const first = path.join(dir, 'first.pdf');
  const second = path.join(dir, 'second.pdf');
  await writeFile(first, firstBytes);
  await writeFile(second, secondBytes);

  const result = await invoke(['upload', first, second, '--json'], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  const call = result.calls[0];
  const contentType = String(call.headers['Content-Type']);
  const match = /^multipart\/form-data; boundary=(.+)$/.exec(contentType);
  assert.ok(match, contentType);
  const boundary = match[1];
  const body = Buffer.isBuffer(call.body) ? call.body : Buffer.from(call.body);

  assert.ok(body.includes(Buffer.from('name="file"; filename="first.pdf"')));
  assert.ok(body.includes(Buffer.from('name="file"; filename="second.pdf"')));
  assert.ok(body.includes(firstBytes));
  assert.ok(body.includes(secondBytes));
  assert.equal(body.toString('latin1').split('Content-Type: application/pdf').length - 1, 2);
  assert.ok(body.toString('latin1').endsWith(`--${boundary}--\r\n`));
  assert.equal(JSON.parse(result.stdout).data.batch.id, BATCH_ID);
});

test('one file still sends the raw application/pdf body', async (t) => {
  const { file } = await withPdf(t);
  const result = await invoke(['upload', file, '--json'], { cwd: process.cwd() });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.calls[0].headers['Content-Type'], 'application/pdf');
  assert.deepEqual(Buffer.from(result.calls[0].body), PDF);
});

test('every registered format uploads with its canonical content type', async (t) => {
  const dir = await withTempDir(t);
  for (const entry of FORMATS) {
    const extension = `.${entry.extensions[0]}`;
    const first = path.join(dir, `first-${entry.format}${extension}`);
    const second = path.join(dir, `second-${entry.format}${extension}`);
    const firstBytes = Buffer.from(`first ${entry.format}`);
    const secondBytes = Buffer.from(`second ${entry.format}`);
    await writeFile(first, firstBytes);
    await writeFile(second, secondBytes);
    const canonical = contentTypesFor(entry.format)[0];

    const raw = await invoke(['upload', first, '--json'], { cwd: dir });
    assert.equal(raw.code, 0, `${entry.format}: ${raw.stderr}`);
    assert.equal(raw.calls.length, 1, entry.format);
    assert.equal(raw.calls[0].headers['Content-Type'], canonical, entry.format);
    assert.deepEqual(Buffer.from(raw.calls[0].body), firstBytes, entry.format);

    const batch = await invoke(['upload', first, second, '--json'], { cwd: dir });
    assert.equal(batch.code, 0, `${entry.format}: ${batch.stderr}`);
    const boundary = /boundary=(.+)$/.exec(String(batch.calls[0].headers['Content-Type']))?.[1];
    assert.ok(boundary, entry.format);
    const parts = multipartParts(batch.calls[0].body, boundary);
    assert.equal(parts.length, 2, entry.format);
    for (const part of parts) {
      assert.equal(part.headers['content-type'], canonical, entry.format);
      assert.match(
        part.headers['content-disposition'],
        new RegExp(`filename="[^"]+${extension.replace('.', '\\.')}"`),
        entry.format,
      );
    }
    assert.deepEqual(parts.map((part) => part.payload), [firstBytes, secondBytes], entry.format);
  }
});

test('a mixed docx+pdf batch is one grouped multipart upload', async (t) => {
  const dir = await withTempDir(t);
  const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const docxBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('docx body')]);
  const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n');
  const docx = path.join(dir, 'report.docx');
  const pdf = path.join(dir, 'manual.pdf');
  await writeFile(docx, docxBytes);
  await writeFile(pdf, pdfBytes);

  const aggregate = batchAggregate();
  const parts = [];
  const handler = (call) => {
    const { pathname } = new URL(call.url);
    if (pathname === '/f/upload' && call.method === 'POST') {
      const boundary = /boundary=(.+)$/.exec(String(call.headers['Content-Type']))[1];
      parts.push(...multipartParts(call.body, boundary));
      return jsonResponse(
        envelope({
          batch: { id: BATCH_ID, jobIds: [JOB_ID, SECOND_JOB_ID], createdAt: aggregate.createdAt, batchSize: 2 },
          jobs: [
            jobResource({
              input: {
                filename: 'report.docx',
                size: docxBytes.length,
                sha256: sha256(docxBytes),
                contentType: DOCX_TYPE,
                format: 'docx',
                detectedBy: 'content-type+extension',
              },
            }),
            jobResource({
              id: SECOND_JOB_ID,
              input: {
                filename: 'manual.pdf',
                size: pdfBytes.length,
                sha256: sha256(pdfBytes),
                contentType: 'application/pdf',
                format: 'pdf',
                detectedBy: 'content-type+extension',
              },
            }),
          ],
        }),
        { status: 202 },
      );
    }
    if (pathname === '/r/NopKmsIngestApi__waitBatch') {
      return jsonResponse(envelope({ batch: aggregate, timedOut: false }));
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  };

  const result = await invoke(['upload', docx, pdf, '--wait', '--json'], { cwd: dir, handler });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.calls.length, 2, 'one create, one batch wait');
  assert.deepEqual(
    parts.map((part) => part.headers['content-type']),
    [DOCX_TYPE, 'application/pdf'],
  );
  assert.deepEqual(parts.map((part) => part.payload), [docxBytes, pdfBytes]);
  assert.deepEqual(JSON.parse(result.stdout), envelope({ batch: aggregate, timedOut: false }));
});

test('an unregistered extension is refused before any request', async (t) => {
  const dir = await withTempDir(t);
  const html = path.join(dir, 'page.html');
  await writeFile(html, '<html></html>');
  const result = await invoke(['upload', html], { cwd: dir });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /unsupported file type: page\.html/);
  assert.equal(result.calls.length, 0);
});

test('--filename is normalized to the uploaded format extension', async (t) => {
  const dir = await withTempDir(t);
  const pdf = path.join(dir, 'manual.pdf');
  const docx = path.join(dir, 'report.docx');
  await writeFile(pdf, PDF);
  await writeFile(docx, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('docx')]));

  for (const [file, given, expected] of [
    [pdf, 'renamed.docx', 'renamed.pdf'],
    [pdf, 'renamed', 'renamed.pdf'],
    [pdf, 'a.b.c', 'a.b.pdf'],
    [docx, 'renamed.pdf', 'renamed.docx'],
    [docx, 'renamed', 'renamed.docx'],
  ]) {
    const result = await invoke(['upload', file, '--filename', given, '--json'], { cwd: dir });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      new URL(result.calls[0].url).searchParams.get('filename'),
      expected,
      `${path.basename(file)} --filename ${given}`,
    );
  }
});

test('batch status, wait and download print their pinned payloads', async (t) => {
  const dir = await withTempDir(t);
  const out = path.join(dir, 'batch.zip');

  const status = await invoke(['batch', 'status', BATCH_ID, '--json']);
  assert.equal(status.code, 0, status.stderr);
  assert.deepEqual(JSON.parse(status.stdout), envelope({ batch: batchAggregate(), result: { value: '/f/download/00000000-0000-0000-0000-00000000000b', filename: 'batch.zip' } }));
  assert.equal(new URL(status.calls[0].url).pathname, '/r/NopKmsIngestApi__batch');

  const wait = await invoke(['batch', 'wait', BATCH_ID, '--json']);
  assert.equal(wait.code, 0, wait.stderr);
  assert.deepEqual(JSON.parse(wait.stdout), envelope({ batch: batchAggregate(), timedOut: false }));
  assert.equal(new URL(wait.calls[0].url).pathname, '/r/NopKmsIngestApi__waitBatch');

  const download = await invoke(['batch', 'download', BATCH_ID, '--out', out, '--json'], { cwd: dir });
  assert.equal(download.code, 0, download.stderr);
  const zipBytes = await readFile(out);
  assert.deepEqual(JSON.parse(download.stdout), {
    path: out,
    bytes: zipBytes.length,
    sha256: sha256(zipBytes),
  });

  const missingOut = await invoke(['batch', 'download', BATCH_ID]);
  assert.equal(missingOut.code, 2);
  assert.equal(missingOut.calls.length, 0);
});

test('upload --wait --download chains a batch and prints {batch, download}', async (t) => {
  const { dir, file } = await withPdf(t);
  const second = path.join(dir, 'second.pdf');
  await writeFile(second, Buffer.from('%PDF-1.4\nsecond\n%%EOF\n'));
  const out = path.join(dir, 'batch.zip');
  const aggregate = batchAggregate();

  const result = await invoke(['upload', file, second, '--wait', '--download', out, '--json'], {
    cwd: dir,
    handler: (call) => {
      const { pathname } = new URL(call.url);
      if (pathname === '/f/upload' && call.method === 'POST') {
        return jsonResponse(
          envelope({
            value: null,
            filename: null,
            batchId: BATCH_ID,
            batch: { id: BATCH_ID, jobIds: [JOB_ID, SECOND_JOB_ID], createdAt: aggregate.createdAt, batchSize: 2 },
            jobIds: [JOB_ID, SECOND_JOB_ID],
            jobs: [jobResource(), jobResource({ id: SECOND_JOB_ID })],
          }),
        );
      }
      if (pathname === '/r/NopKmsIngestApi__waitBatch') {
        return jsonResponse(envelope({ batch: aggregate, timedOut: false }));
      }
      if (pathname === '/r/NopKmsIngestApi__batch') {
        return jsonResponse(envelope({ batch: aggregate, result: { value: '/f/download/00000000-0000-0000-0000-00000000000b', filename: 'batch.zip' } }));
      }
      if (pathname === '/f/download/00000000-0000-0000-0000-00000000000b') {
        return new Response(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x09]), { status: 200 });
      }
      throw new Error(`unexpected request: ${call.method} ${call.url}`);
    },
  });
  assert.equal(result.code, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.deepEqual(payload.batch, aggregate);
  assert.equal(payload.download.path, out);
  assert.deepEqual(await readFile(out), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x09]));
});

test('upload with zero files is a usage error and sends nothing', async () => {
  const result = await invoke(['upload']);
  assert.equal(result.code, 2);
  assert.equal(result.calls.length, 0);
  assert.match(result.stderr, /missing argument: file/);
});

// M3-WI9: callback upload option, raw event streaming and dead-letter.

test('upload --callback-url carries the callback in the upload query', async (t) => {
  const { file } = await withPdf(t);
  const out = await invoke(['upload', file, '--callback-url', 'http://127.0.0.1:9/hook']);
  assert.equal(out.code, 0, out.stderr);
  const url = new URL(out.calls[0].url);
  assert.equal(url.pathname, '/f/upload');
  assert.equal(url.searchParams.get('callbackUrl'), 'http://127.0.0.1:9/hook');
});

test('events writes the raw NDJSON stream with no abort by default', async () => {
  const handler = (call) => {
    const url = new URL(call.url);
    assert.equal(url.pathname, '/r/NopKmsIngestApi__jobEvents');
    assert.equal(url.searchParams.get('jobId'), JOB_ID);
    assert.equal(url.searchParams.get('since'), '-1');
    assert.equal(url.searchParams.get('jobId'), JOB_ID);
    assert.equal(url.searchParams.get('follow'), null);
    assert.equal(call.headers.Accept, 'application/x-ndjson');
    assert.equal(call.signal, undefined);
    return new Response('{"seq":0}\n{"seq":1}\n', { status: 200 });
  };
  const out = await invoke(['events', JOB_ID, '--since=-1'], { handler });
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout, '{"seq":0}\n{"seq":1}\n');
});

test('events --follow asks for SSE and only a passed --request-timeout installs an abort', async () => {
  const calls = [];
  const handler = (call) => {
    calls.push(call);
    return new Response('id: 0\nevent: job.created\ndata: {}\n\n', { status: 200 });
  };

  const plain = await invoke(['events', JOB_ID, '--follow'], { handler });
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(new URL(calls[0].url).searchParams.get('follow'), '1');
  assert.equal(calls[0].headers.Accept, 'text/event-stream');
  assert.equal(calls[0].signal, undefined);

  const bounded = await invoke(['events', JOB_ID, '--follow', '--request-timeout', '5'], {
    handler,
  });
  assert.equal(bounded.code, 0, bounded.stderr);
  assert.notEqual(calls[1].signal, undefined);
});

test('events validates --since and exits 2 below -1', async () => {
  for (const value of ['-2', 'abc', '1.5']) {
    const out = await invoke(['events', JOB_ID, `--since=${value}`]);
    assert.equal(out.code, 2, value);
    assert.match(out.stderr, /--since/);
    assert.equal(out.calls.length, 0, value);
  }
});

test('events surfaces a server error envelope', async () => {
  const handler = () =>
    jsonResponse(errorEnvelope('not-found', 'Job not found', { id: JOB_ID }), { status: 404 });
  const out = await invoke(['events', JOB_ID], { handler });
  assert.equal(out.code, 1);
  assert.match(out.stderr, /not-found/);
});

test('deadletter prints the envelope with --json and a compact table by default', async () => {
  const handler = (call) => {
    const url = new URL(call.url);
    assert.equal(url.pathname, '/r/NopKmsIngestApi__deadLetter');
    assert.equal(url.searchParams.get('limit'), '5');
    assert.equal(url.searchParams.get('cursor'), 'abc');
    return jsonResponse(
      envelope({
        items: [
          {
            job: jobResource({ status: 'failed', error: { reason: 'pipeline-failed' } }),
            errorReason: 'pipeline-failed',
            retryable: true,
          },
        ],
        nextCursor: null,
        total: 1,
      }),
    );
  };

  const machine = await invoke(['deadletter', '--limit', '5', '--cursor', 'abc', '--json'], {
    handler,
  });
  assert.equal(machine.code, 0, machine.stderr);
  assert.equal(JSON.parse(machine.stdout).data.total, 1);

  const human = await invoke(['deadletter', '--limit', '5', '--cursor', 'abc'], { handler });
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /ID\s+STATUS\s+ERROR\s+RETRYABLE/);
  assert.match(human.stdout, new RegExp(JOB_ID));
  assert.match(human.stdout, /pipeline-failed/);
  assert.match(human.stdout, /true/);
  assert.match(human.stdout, /total: 1/);
});
