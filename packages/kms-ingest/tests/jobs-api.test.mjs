// tests/jobs-api.test.mjs — the four WI2 job routes over real HTTP: upload,
// idempotent creation, list paging/filtering, read, queued cancel, discovery
// projections and health counts. In-process startServer on port 0, temp data root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildCapabilities } from '../src/capabilities.mjs';
import { loadConfig } from '../src/config.mjs';
import { AUTH_SCOPES } from '../src/contract.mjs';
import { createDiskGuard, createRateLimiter } from '../src/guards.mjs';
import { SSE_END_FRAME, SSE_HEARTBEAT_FRAME, SSE_TIMEOUT_FRAME } from '../src/events.mjs';
import { FORMATS, extensionFor } from '../src/formats.mjs';
import { probeHealth } from '../src/health.mjs';
import { createJobRecord, idempotencyKeyHash, normalizeTarget, validateJobRecord, withStatus } from '../src/job.mjs';
import { createJobsService } from '../src/jobs.mjs';
import { startServer } from '../src/lifecycle.mjs';
import { createLogger } from '../src/log.mjs';
import { createMetrics } from '../src/metrics.mjs';
import { buildOpenApi } from '../src/openapi.mjs';
import { createPublisher } from '../src/publish.mjs';
import { buildRoutes } from '../src/routes.mjs';
import { createRetentionSweeper } from '../src/retention.mjs';
import { failClosedAuthenticate } from '../src/router.mjs';
import { createRunner } from '../src/runner.mjs';
import { JobStore } from '../src/store.mjs';
import { VERSION } from '../src/version.mjs';
import { createWorker } from '../src/worker.mjs';

const AT = Date.parse('2026-12-21T13:55:00.123Z');
const RETENTION = 604800000;

const PDF_BASE = Buffer.from(
  '%PDF-1.4\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n' +
    'trailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'latin1',
);

const PDF = PDF_BASE;
const pdf = (extra = '') => Buffer.concat([PDF_BASE, Buffer.from(extra, 'latin1')]);
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

const noopLog = Object.freeze({
  debug() {},
  info() {},
  warn() {},
  error() {},
  event() {},
});

function tickingClock(start = AT) {
  let value = start;
  const now = () => {
    value += 1;
    return value;
  };
  now.advance = (ms) => {
    value += ms;
    return value;
  };
  return now;
}

async function harness(
  t,
  { configPatch, seed, log = noopLog, statfs, authenticate, logger } = {},
) {
  const root = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-jobs-api-'));
  const dataRoot = path.join(root, 'data');
  const stubCli = path.join(root, 'ingest-stub.mjs');
  await writeFile(stubCli, '// stub ingest CLI\n');

  const { config } = loadConfig({ env: {} });
  config.storage.dataRoot = dataRoot;
  config.pipeline.ingestCli = stubCli;
  config.limits.minFreeBytes = 0;
  config.server.port = 0;
  // Every test's analyzed root is a temp directory; the real corpus is never in reach.
  config.publish.analyzedRoot = path.join(root, 'analyzed');
  configPatch?.(config);

  if (seed) await seed(dataRoot);

  const now = tickingClock();
  const startedAt = now();
  const metrics = createMetrics({ startedAt, now });
  const store = await JobStore.open({ dataRoot, now, log });
  const worker = createWorker({ store, config, log, now });
  // The runner is created but NOT started: queued-state assertions stay valid.
  // A test that needs execution calls `startRunner(h)` in its own block.
  const runner = createRunner({ store, config, log, now, worker, metrics });
  const retention = createRetentionSweeper({
    store,
    intervalMs: config.limits.retentionSweepMs,
    log,
    now,
    metrics,
  });
  const rateLimiter = createRateLimiter({
    limitPerMinute: config.limits.uploadRatePerMinute,
    burst: config.limits.uploadBurst,
    now,
  });
  // A deterministic disk by default: tests never read the real data root.
  const diskGuard = createDiskGuard({
    dataRoot,
    minFreeBytes: config.limits.minFreeBytes,
    statfs: statfs ?? (() => ({ bavail: 1024 * 1024, bsize: 4096 })),
    log,
  });
  const publisher = createPublisher({ store, config, log, now });
  const jobs = createJobsService({
    store,
    config,
    log,
    now,
    notify: () => runner.wake(),
    runner,
    retention,
    metrics,
    rateLimiter,
    diskGuard,
    publisher,
  });
  const health = () =>
    probeHealth({ config, startedAt, now, summary: () => store.summary(), workerStatus: () => runner.status() });
  const routes = buildRoutes({ config, health, jobs, now });
  const running = await startServer({
    config,
    log: logger ?? noopLog,
    now,
    routes,
    authenticate: authenticate ?? (() => ({ id: 'test-operator', scopes: [...AUTH_SCOPES] })),
    metrics,
  });

  t.after(async () => {
    retention.stop();
    await runner.stop();
    await running.close();
    await store.close();
    await rm(root, { recursive: true, force: true });
  });

  return {
    root,
    dataRoot,
    stubCli,
    config,
    store,
    jobs,
    routes,
    runner,
    retention,
    now,
    metrics,
    rateLimiter,
    diskGuard,
    publisher,
    url: running.url,
  };
}

// Start the shared runner inside one test block; t.after stops it before the
// harness cleanup closes the store.
async function startRunner(t, h) {
  await h.runner.start();
  t.after(() => h.runner.stop());
}

async function postPdf(url, { body = PDF, headers = {}, query = '' } = {}) {
  return fetch(`${url}/f/upload${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf', ...headers },
    body,
  });
}

// Canonical op helpers (map §1): flat job id argument, ApiResponse envelope.
const jobGet = (h, id, query = '') =>
  fetch(`${h.url}/r/NopKmsIngestApi__job?jobId=${encodeURIComponent(id)}${query}`);
const jobWait = (h, id, query = '') =>
  fetch(`${h.url}/r/NopKmsIngestApi__waitJob?jobId=${encodeURIComponent(id)}${query}`);
const jobCancel = (h, id) =>
  fetch(`${h.url}/r/NopKmsIngestApi__cancelJob`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jobId: id }),
  });
const jobRetry = (h, id) =>
  fetch(`${h.url}/r/NopKmsIngestApi__retryJob`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jobId: id }),
  });
const jobPublish = (h, id) =>
  fetch(`${h.url}/r/NopKmsIngestApi__publishJob`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jobId: id }),
  });
const jobFiles = (h, id, extra = '') =>
  fetch(
    `${h.url}/r/NopKmsIngestApi__jobFiles?jobId=${encodeURIComponent(id)}${
      extra ? (extra.startsWith('?') ? `&${extra.slice(1)}` : `&${extra}`) : ''
    }`,
  );
const jobEvents = (h, id, query = '') =>
  fetch(
    `${h.url}/r/NopKmsIngestApi__jobEvents?jobId=${encodeURIComponent(id)}${
      query ? (query.startsWith('?') ? `&${query.slice(1)}` : `&${query}`) : ''
    }`,
  );
const jobList = (h, query = '') => fetch(`${h.url}/r/NopKmsIngestApi__findJobs${query}`);
const batchGet = (h, id, query = '') =>
  fetch(`${h.url}/r/NopKmsIngestApi__batch?batchId=${encodeURIComponent(id)}${query}`);
const batchWait = (h, id, query = '') =>
  fetch(`${h.url}/r/NopKmsIngestApi__waitBatch?batchId=${encodeURIComponent(id)}${query}`);
const deadLetter = (h, query = '') => fetch(`${h.url}/r/NopKmsIngestApi__deadLetter${query}`);
const queueGet = (h) => fetch(`${h.url}/r/NopKmsIngestApi__queue`);
const workersGet = (h) => fetch(`${h.url}/r/NopKmsIngestApi__workers`);
const queueVerb = (h, verb) =>
  fetch(`${h.url}/r/NopKmsIngestApi__${verb === 'pause' ? 'pauseQueue' : 'resumeQueue'}`, {
    method: 'POST',
  });
const purgePost = (h) =>
  fetch(`${h.url}/r/NopKmsIngestApi__purgeJobs`, { method: 'POST' });
async function headResultZip(h, id) {
  const manifest = await (await jobFiles(h, id)).json();
  const value = manifest.data.result.value;
  return fetch(`${h.url}${value}`, { method: 'HEAD' });
}

async function downloadValue(h, value) {
  const response = await fetch(`${h.url}${value}`);
  assert.equal(response.status, 200, `download ${value}`);
  return response;
}

function multipartBody(files, { boundary = '----jobs-api-test-boundary' } = {}) {
  const chunks = [];
  for (const file of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.name ?? 'file'}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType ?? 'application/pdf'}\r\n\r\n`,
      ),
    );
    chunks.push(file.body ?? PDF);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function postMultipart(url, files, { headers = {}, query = '', boundary } = {}) {
  const { body, contentType } = multipartBody(files, { boundary });
  return fetch(`${url}/f/upload${query}`, {
    method: 'POST',
    headers: { 'content-type': contentType, ...headers },
    body,
  });
}

const TWO_FILES = [
  { filename: 'a.pdf', body: PDF },
  { filename: 'b.pdf', body: pdf('% second\n') },
];

async function readZipNames(zipPath) {
  const listing = spawnSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
  assert.equal(listing.status, 0, String(listing.stderr));
  return String(listing.stdout)
    .split('\n')
    .filter((line) => line !== '');
}

async function readZipEntry(zipPath, entry) {
  const extracted = spawnSync('unzip', ['-p', zipPath, entry], { encoding: 'buffer' });
  assert.equal(extracted.status, 0, String(extracted.stderr));
  return extracted.stdout;
}

async function downloadZip(h, zipPath, urlPath) {
  const response = await fetch(`${h.url}${urlPath}`);
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  await writeFile(zipPath, bytes);
  return { response, bytes };
}

function recordFor({ id, at = AT, options = {}, sha = sha256(PDF), keyHash = null }) {
  return createJobRecord({
    id,
    at,
    input: { filename: 'upload.pdf', size: PDF.length, sha256: sha },
    options: { until: 'S6', profile: 'default', target: 'upload', priority: 0, ...options },
    idempotencyKeyHash: keyHash,
    retentionMs: RETENTION,
    maxAttempts: 3,
  });
}

async function seedRecord(dataRoot, record, { withInput = true, rawRecord = null } = {}) {
  const dir = path.join(dataRoot, 'jobs', record.id);
  await mkdir(path.join(dir, 'input'), { recursive: true });
  if (withInput) await writeFile(path.join(dir, 'input', record.input.filename), '%PDF-1.4 seed');
  await writeFile(path.join(dir, 'job.json'), rawRecord ?? `${JSON.stringify(record, null, 2)}\n`);
  return dir;
}

const JOB_RESOURCE_KEYS = [
  'attempts',
  'batchId',
  'batchSize',
  'callback',
  'cancelRequested',
  'createdAt',
  'error',
  'exitCode',
  'expiresAt',
  'finishedAt',
  'id',
  'input',
  'links',
  'maxAttempts',
  'options',
  'progress',
  'result',
  'startedAt',
  'status',
  'updatedAt',
];

test('POST /f/upload creates a job and GET /r/NopKmsIngestApi__job serves the same resource', async (t) => {
  const h = await harness(t);
  const response = await postPdf(h.url);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 0);
  const job = body.data.job;
  assert.equal(job.status, 'queued');
  assert.equal(job.input.filename, 'upload.pdf');
  assert.equal(job.input.contentType, 'application/pdf');
  assert.equal(job.input.size, PDF.length);
  assert.equal(job.input.sha256, sha256(PDF));
  assert.deepEqual(job.options, { until: 'S6', profile: 'default', target: 'upload', priority: 0 });
  assert.equal(job.attempts, 0);
  assert.equal(job.maxAttempts, 3);
  assert.equal(job.expiresAt, new Date(Date.parse(job.createdAt) + RETENTION).toISOString());
  assert.deepEqual(job.links, {
    self: `/r/NopKmsIngestApi__job?jobId=${job.id}`,
    wait: `/r/NopKmsIngestApi__waitJob?jobId=${job.id}`,
    cancel: `/r/NopKmsIngestApi__cancelJob`,
  });

  const fetched = await jobGet(h, job.id);
  assert.equal(fetched.status, 200);
  assert.deepEqual((await fetched.json()).data.job, job);
});

test('the job resource is the owner-doc projection without internal fields', async (t) => {
  const h = await harness(t);
  const job = (await (await postPdf(h.url)).json()).data.job;
  assert.deepEqual(Object.keys(job).sort(), JOB_RESOURCE_KEYS);
  for (const internal of ['contentKey', 'idempotencyKeyHash', 'schemaVersion', 'expiredAt']) {
    assert.equal(Object.hasOwn(job, internal), false, internal);
  }
});

test('GET /r/NopKmsIngestApi__findJobs pages, filters and projects; bad paging input is 400', async (t) => {
  const h = await harness(t);
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await postPdf(h.url, { body: pdf(`% item ${index}\n`) })).status, 200);
  }

  const firstResponse = await jobList(h, `?limit=2`);
  assert.equal(firstResponse.status, 200);
  const first = (await firstResponse.json()).data;
  assert.equal(first.total, 3);
  assert.equal(first.items.length, 2);
  assert.equal(typeof first.nextCursor, 'string');
  assert.ok(first.items.every((item) => item.id && item.links.self));

  const second = (
    await (await jobList(h, `?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`)).json()
  ).data;
  assert.equal(second.items.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 3);

  const filtered = (await (await jobList(h, `?status=queued`)).json()).data;
  assert.equal(filtered.total, 3);
  const empty = (await (await jobList(h, `?status=cancelled`)).json()).data;
  assert.deepEqual(empty.items, []);

  const badCursor = await jobList(h, `?cursor=nope`);
  assert.equal(badCursor.status, 400);
  assert.deepEqual((await badCursor.json()).errors, { field: 'cursor' });

  const badStatus = await jobList(h, `?status=nope`);
  assert.equal(badStatus.status, 400);
  const badStatusBody = await badStatus.json();
  assert.equal(badStatusBody.code, 'nop.err.kms.ingest.invalid-parameter');
  assert.equal(badStatusBody.errors.field, 'status');
  assert.ok(Array.isArray(badStatusBody.errors.allowed));

  for (const limit of ['0', '101', 'abc']) {
    const badLimit = await jobList(h, `?limit=${limit}`);
    assert.equal(badLimit.status, 400, limit);
    assert.equal((await badLimit.json()).errors.field, 'limit');
  }
});

test('two concurrent identical uploads create exactly one job', async (t) => {
  const h = await harness(t);
  const responses = await Promise.all([postPdf(h.url), postPdf(h.url)]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 200]);

  const bodies = await Promise.all(responses.map((response) => response.json()));
  const ids = new Set(bodies.map((body) => body.data.job.id));
  assert.equal(ids.size, 1);
  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), [...ids]);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
  assert.equal(h.store.summary().queued, 1);

  const replay = responses.find((response) => response.status === 200);
});

test('an explicit key replays a failed job; content dedupe never hides a failure', async (t) => {
  const KEY = 'idem-key-12345678';
  const seededId = 'job_20261221135500_fa11fa11';
  const queued = recordFor({ id: seededId, keyHash: idempotencyKeyHash(KEY) });
  const running = withStatus(queued, 'running', {}, { at: AT + 1000 });
  const failed = withStatus(
    running,
    'failed',
    { exitCode: 3, error: { reason: 'pipeline-failed', message: 'boom', exitCode: 3 } },
    { at: AT + 2000 },
  );

  const h = await harness(t, {
    seed: (dataRoot) => seedRecord(dataRoot, failed),
  });

  const replay = await postPdf(h.url, { headers: { 'Idempotency-Key': KEY } });
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.equal(replayBody.data.job.id, seededId);
  assert.equal(replayBody.data.job.status, 'failed');
  assert.equal(Object.hasOwn(replayBody.data, 'replayed'), false);

  const fresh = await postPdf(h.url);
  assert.equal(fresh.status, 200, 'a failed job is not a content-dedupe target');
  const freshJob = (await fresh.json()).data.job;
  assert.notEqual(freshJob.id, seededId);

  const priorityReplay = await postPdf(h.url, { headers: { 'X-Priority': '9' } });
  assert.equal(priorityReplay.status, 200);
  const priorityJob = (await priorityReplay.json()).data.job;
  assert.equal(priorityJob.id, freshJob.id, 'priority is excluded from dedupe identity');
  assert.equal(priorityJob.options.priority, 0);
});

test('filename precedence is X-Filename, then the filename query, then upload.pdf', async (t) => {
  const h = await harness(t);

  const headerJob = (
    await (await postPdf(h.url, { headers: { 'X-Filename': 'header.pdf' }, query: '?filename=query.pdf' })).json()
  ).data.job;
  assert.equal(headerJob.input.filename, 'header.pdf');
  assert.equal(headerJob.options.target, 'header');

  const queryJob = (await (await postPdf(h.url, { query: '?filename=other.pdf' })).json()).data.job;
  assert.equal(queryJob.input.filename, 'other.pdf');
  assert.equal(queryJob.options.target, 'other');

  const fallback = (await (await postPdf(h.url)).json()).data.job;
  assert.equal(fallback.input.filename, 'upload.pdf');
  assert.equal(fallback.options.target, 'upload');
});

test('priority precedence is query, then X-Priority, then 0; invalid values are 400', async (t) => {
  const h = await harness(t);

  const headerOnly = (
    await (await postPdf(h.url, { headers: { 'X-Priority': '7' }, query: '?target=header-only' })).json()
  ).data.job;
  assert.equal(headerOnly.options.priority, 7);

  const queryWins = (
    await (await postPdf(h.url, { headers: { 'X-Priority': '7' }, query: '?target=query-wins&priority=3' })).json()
  ).data.job;
  assert.equal(queryWins.options.priority, 3);

  for (const header of ['10', 'abc', '-1']) {
    const response = await postPdf(h.url, { headers: { 'X-Priority': header } });
    assert.equal(response.status, 400, header);
    assert.equal((await response.json()).errors.field, 'priority');
  }
});

test('the default target is the normalized PDF stem, never a raw or dot-leading name', async (t) => {
  const h = await harness(t);
  // HTTP header values are byte strings, so the Unicode case travels in the query.
  const cases = [
    { filename: 'my report.pdf', expected: 'my-report', via: 'header' },
    { filename: '报告.pdf', expected: 'upload', via: 'query' },
    { filename: '..pdf', expected: 'upload', via: 'header' },
    { filename: '.hidden.pdf', expected: 'hidden', via: 'header' },
  ];
  for (const [index, { filename, expected, via }] of cases.entries()) {
    const response =
      via === 'header'
        ? await postPdf(h.url, { body: pdf(`% target ${index}\n`), headers: { 'X-Filename': filename } })
        : await postPdf(h.url, {
            body: pdf(`% target ${index}\n`),
            query: `?filename=${encodeURIComponent(filename)}`,
          });
    const job = (await response.json()).data.job;
    assert.equal(job.input.filename, filename, filename);
    assert.equal(job.options.target, expected, filename);
    assert.equal(job.options.target, normalizeTarget(filename.slice(0, -4)));
  }
});

test('a configured profile is accepted and an unknown one is 400', async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.profiles = { fast: 'profiles/fast.json' };
    },
  });

  const accepted = await postPdf(h.url, { query: '?profile=fast' });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).data.job.options.profile, 'fast');

  const rejected = await postPdf(h.url, { query: '?profile=slow' });
  assert.equal(rejected.status, 400);
  const body = await rejected.json();
  assert.equal(body.errors.field, 'profile');
  assert.deepEqual(body.errors.allowed, ['default', 'fast']);
});

test('invalid options are 400 with errors.field before any temp file exists', async (t) => {
  const h = await harness(t);
  const cases = [
    { query: '?until=S9', field: 'until' },
    { query: '?priority=10', field: 'priority' },
    { query: '?priority=1.5', field: 'priority' },
    { query: '?profile=nope', field: 'profile' },
    { query: '?target=../x', field: 'target' },
    { headers: { 'Idempotency-Key': 'short' }, field: 'idempotency-key' },
  ];

  for (const { query = '', headers = {}, field } of cases) {
    const response = await postPdf(h.url, { query, headers });
    assert.equal(response.status, 400, field);
    const body = await response.json();
    assert.equal(body.code, 'nop.err.kms.ingest.invalid-parameter', field);
    assert.equal(body.errors.field, field);
  }

  assert.deepEqual(await readdir(h.store.tmpDir), []);
  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), []);
});

test('oversize, wrong content type and bad magic leave no job and no temp file', async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.maxUploadBytesByFormat.pdf = 16;
    },
  });

  const oversize = await postPdf(h.url);
  assert.equal(oversize.status, 413);
  assert.equal((await oversize.json()).code, 'nop.err.kms.ingest.upload-too-large');

  const wrongType = await postPdf(h.url, { headers: { 'content-type': 'application/json' } });
  assert.equal(wrongType.status, 415);
  assert.equal((await wrongType.json()).code, 'nop.err.kms.ingest.invalid-content-type');

  const badMagic = await postPdf(h.url, { body: Buffer.from('hello world') });
  assert.equal(badMagic.status, 400);
  assert.equal((await badMagic.json()).code, 'nop.err.kms.ingest.invalid-pdf');

  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), []);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('DELETE cancels a queued job, flags a running one and maps every outcome', async (t) => {
  const h = await harness(t);
  const job = (await (await postPdf(h.url)).json()).data.job;

  const cancelledResponse = await jobCancel(h, job.id);
  assert.equal(cancelledResponse.status, 200);
  const cancelled = (await cancelledResponse.json()).data.job;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.error.reason, 'cancelled');
  assert.deepEqual(cancelled.links, {
    self: `/r/NopKmsIngestApi__job?jobId=${job.id}`,
    wait: `/r/NopKmsIngestApi__waitJob?jobId=${job.id}`,
    log: `/r/NopKmsIngestApi__jobFiles?jobId=${job.id}`,
    retry: `/r/NopKmsIngestApi__retryJob`,
  });

  const again = await jobCancel(h, job.id);
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, 'nop.err.kms.ingest.job-not-active');

  const absent = await jobCancel(h, 'job_20261221135500_eeeeeeee');
  assert.equal(absent.status, 404);
  assert.equal((await absent.json()).code, 'nop.err.kms.ingest.not-found');

  const invalid = await jobCancel(h, 'nope');
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).errors.field, 'id');
});

test('capabilities and OpenAPI project the four job operations from the registry', async (t) => {
  const h = await harness(t);
  const capabilities = buildCapabilities({ registry: h.routes, config: h.config, version: VERSION });
  const openapi = buildOpenApi({ registry: h.routes, config: h.config, version: VERSION });

  const pairs = h.routes.map((route) => `${route.method} ${route.path}`);
  const capabilityPairs = capabilities.endpoints.map((entry) => `${entry.method} ${entry.path}`);
  const openapiPairs = Object.entries(openapi.paths).flatMap(([routePath, operations]) =>
    Object.keys(operations).map((method) => `${method.toUpperCase()} ${routePath}`),
  );
  assert.deepEqual([...capabilityPairs].sort(), [...pairs].sort());
  assert.deepEqual([...openapiPairs].sort(), [...pairs].sort());

  assert.ok(capabilities.contentTypes.upload.includes('application/pdf'));
  assert.deepEqual(capabilities.auth.scopes, [...AUTH_SCOPES]);
  for (const pair of ['POST /f/upload', 'GET /r/NopKmsIngestApi__findJobs', 'GET /r/NopKmsIngestApi__job']) {
    assert.ok(pairs.includes(pair), pair);
  }

  const create = openapi.paths['/f/upload'].post;
  assert.equal(create.operationId, 'uploadDocument');
  const parameterPairs = create.parameters.map((parameter) => `${parameter.in}:${parameter.name}`);
  assert.deepEqual(parameterPairs, [
    'query:until',
    'query:profile',
    'query:target',
    'query:priority',
    'query:filename',
    'query:callbackUrl',
    'query:bizObjName',
    'query:fieldName',
    'header:X-Filename',
    'header:X-Priority',
    'header:Idempotency-Key',
    'header:X-Callback-Url',
  ]);
  for (const parameter of create.parameters) {
    assert.equal(parameter.required, false);
    assert.deepEqual(parameter.schema, { type: 'string' });
    assert.equal(typeof parameter.description, 'string');
  }
  assert.deepEqual(create.requestBody.content['application/pdf'].schema, {
    type: 'string',
    format: 'binary',
  });
  for (const status of ['200', '400', '409', '413', '415']) {
    assert.ok(create.responses[status], `POST declares ${status}`);
  }
  assert.ok(create.responses['200']);
  assert.equal(create.responses['202'], undefined);


  const retry = openapi.paths['/r/NopKmsIngestApi__retryJob'].post;
  assert.ok(retry.responses['503'], 'retry declares 503 queue-full');

  const metricsRoute = openapi.paths['/metrics'].get;
  assert.equal(metricsRoute.operationId, 'getMetrics');
  assert.ok(metricsRoute.summary);
  assert.ok(metricsRoute.responses['200']);
  const metricsEndpoint = capabilities.endpoints.find((entry) => entry.path === '/metrics');
  assert.equal(metricsEndpoint.method, 'GET');
  assert.equal(metricsEndpoint.path, '/metrics');
  assert.equal(metricsEndpoint.scope, null);
  assert.equal(metricsEndpoint.summary, 'JSON metrics snapshot');
  assert.equal(metricsEndpoint.usage, openapi.paths['/metrics'].get.description);
  assert.deepEqual(metricsEndpoint.example, openapi.paths['/metrics'].get['x-example']);

  const list = openapi.paths['/r/NopKmsIngestApi__findJobs'].get;
  assert.deepEqual(
    list.parameters.map((parameter) => parameter.name).sort(),
    ['@selection', 'cursor', 'limit', 'status'],
  );
  const one = openapi.paths['/r/NopKmsIngestApi__job'].get;
  assert.deepEqual(
    one.parameters.map((parameter) => `${parameter.in}:${parameter.name}`),
    ['query:jobId', 'query:@selection'],
  );
  assert.ok(one.responses['200']);
  assert.ok(one.responses['404']);
  const remove = openapi.paths['/r/NopKmsIngestApi__cancelJob'].post;
  for (const status of ['200', '400', '404', '409']) assert.ok(remove.responses[status], `POST declares ${status}`);
});

test('health counts jobs and never treats corrupt state as unready', async (t) => {
  const h = await harness(t);
  const readHealth = async () => (await (await fetch(`${h.url}/health`)).json()).data;

  const initial = await readHealth();
  assert.deepEqual(initial.queue, { queued: 0, running: 0, paused: false });
  assert.deepEqual(initial.jobs, {
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    expired: 0,
    corrupt: 0,
    orphan: 0,
    missingInput: 0,
  });

  const job = (await (await postPdf(h.url)).json()).data.job;
  const afterCreate = await readHealth();
  assert.equal(afterCreate.queue.queued, 1);
  assert.equal(afterCreate.ok, true);

  await jobCancel(h, job.id);
  const afterCancel = await readHealth();
  assert.equal(afterCancel.queue.queued, 0);
  assert.equal(afterCancel.jobs.cancelled, 1);
  assert.equal(afterCancel.ok, true);
});

test('a corrupt record seeded before open is excluded, counted and still ready', async (t) => {
  const corruptId = 'job_20261221135500_deadbeef';
  const h = await harness(t, {
    seed: async (dataRoot) => {
      const dir = path.join(dataRoot, 'jobs', corruptId);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'job.json'), '{not json');
    },
  });

  const list = (await (await jobList(h)).json()).data;
  assert.deepEqual(list.items, []);
  assert.equal(list.total, 0);

  const get = await jobGet(h, corruptId);
  assert.equal(get.status, 500);
  const getBody = await get.json();
  assert.equal(getBody.code, 'nop.err.kms.ingest.internal-error');
  assert.deepEqual(getBody.errors, { id: corruptId });

  const health = (await (await fetch(`${h.url}/health`)).json()).data;
  assert.equal(health.ok, true);
  assert.equal(health.jobs.corrupt, 1);
  assert.deepEqual(health.reasons, []);
});

test('a missingInput job stays listed and counted while health stays ready', async (t) => {
  const missing = recordFor({ id: 'job_20261221135500_cafe0001' });
  const h = await harness(t, {
    seed: (dataRoot) => seedRecord(dataRoot, missing, { withInput: false }),
  });

  const list = (await (await jobList(h)).json()).data;
  assert.deepEqual(
    list.items.map((item) => item.id),
    [missing.id],
  );

  const health = (await (await fetch(`${h.url}/health`)).json()).data;
  assert.equal(health.ok, true);
  assert.equal(health.queue.queued, 1);
  assert.equal(health.jobs.missingInput, 1);
  assert.deepEqual(health.reasons, []);
});

// ---------------------------------------------------------------------------
// M1-WI4: runner-backed delivery, queue management and retention
// ---------------------------------------------------------------------------

const FAKE_CLI = 'packages/kms-ingest/tests/fixtures/fake-ingest.mjs';

// One restore hook per test: later calls only update the env, so the original
// values are never overwritten by an intermediate snapshot.
const envSnapshots = new WeakMap();
function setEnv(t, values) {
  let previous = envSnapshots.get(t);
  if (!previous) {
    previous = new Map();
    envSnapshots.set(t, previous);
    t.after(() => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
  }
  for (const [key, value] of Object.entries(values)) {
    if (!previous.has(key)) previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = String(value);
  }
}

async function upload(h, options = {}) {
  const response = await postPdf(h.url, options);
  const text = await response.text();
  return { response, body: text === '' ? null : JSON.parse(text) };
}

async function waitFor(predicate, { timeout = 2000, interval = 20, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`waitFor timed out: ${label}`);
}

async function waitForJob(h, id, statuses, { timeout = 20000 } = {}) {
  const deadline = Date.now() + timeout;
  let job = null;
  while (Date.now() < deadline) {
    job = (await (await jobGet(h, id)).json()).data.job;
    if (statuses.includes(job.status)) return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${statuses.join('|')}: ${JSON.stringify(job)}`);
}

async function runOne(h, options = {}) {
  const { body } = await upload(h, options);
  return waitForJob(h, body.data.job.id, ['succeeded', 'failed', 'cancelled']);
}

test('result delivery: ZIP, manifest and one nested file are served with exact headers', { timeout: 30000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
    },
  });
  await startRunner(t, h);
  const done = await runOne(h);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));

  const resultResponse = await (async () => { const m = await (await jobFiles(h, done.id)).json(); return downloadValue(h, m.data.result.value); })();
  assert.equal(resultResponse.status, 200);
  assert.equal(resultResponse.headers.get('content-type'), 'application/zip');
  const zipName = done.result.zip.filename;
  const zipAscii = zipName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  assert.equal(
    resultResponse.headers.get('content-disposition'),
    `attachment; filename="${zipAscii}"; filename*=UTF-8''${encodeURIComponent(zipName)}`,
  );
  assert.equal(
    resultResponse.headers.get('access-control-expose-headers'),
    'content-disposition',
  );
  assert.equal(resultResponse.headers.get('x-content-sha256'), done.result.zip.sha256);
  const resultBytes = Buffer.from(await resultResponse.arrayBuffer());
  assert.equal(Number(resultResponse.headers.get('content-length')), resultBytes.length);
  assert.equal(resultBytes.length, done.result.zip.size);
  assert.equal(createHash('sha256').update(resultBytes).digest('hex'), done.result.zip.sha256);

  const zipPath = path.join(h.root, 'downloaded.zip');
  await writeFile(zipPath, resultBytes);
  const unzip = spawnSync('unzip', ['-t', zipPath]);
  if (unzip.code !== 'ENOENT') {
    assert.equal(unzip.status, 0, String(unzip.stderr));
  }
  const listing = spawnSync('unzip', ['-l', zipPath]);
  if (listing.code !== 'ENOENT') {
    assert.equal(listing.status, 0, String(listing.stderr));
    assert.match(String(listing.stdout), /_pipeline\/manifest\.json/);
  }

  const filesResponse = await jobFiles(h, done.id);
  assert.equal(filesResponse.status, 200);
  const filesBody = (await filesResponse.json()).data;
  assert.equal(filesBody.jobId, done.id);
  assert.equal(filesBody.total, done.result.files.count);
  assert.deepEqual(filesBody.manifest.zip, done.result.zip);
  assert.equal(typeof filesBody.manifest.createdAt, 'string');
  assert.equal(filesBody.manifest.generator.service, 'pdf-pipeline');
  assert.ok(filesBody.files.every((file) => file.path && file.sha256 && Number.isInteger(file.size)));

  const nested = filesBody.files.find((file) => file.path.includes('/'));
  assert.ok(nested, 'the fake workdir has a nested file');
  const fileResponse = await (async () => { const m = await (await jobFiles(h, done.id)).json(); const e = m.data.files.find((f) => f.path === nested.path); return downloadValue(h, e.value); })();
  assert.equal(fileResponse.status, 200);
  assert.equal(fileResponse.headers.get('content-type'), 'text/markdown');
  assert.equal(fileResponse.headers.get('x-content-sha256'), nested.sha256);
  const fileBytes = Buffer.from(await fileResponse.arrayBuffer());
  assert.equal(Number(fileResponse.headers.get('content-length')), fileBytes.length);
  assert.equal(fileBytes.length, nested.size);
  const onDisk = await readFile(
    path.join(h.dataRoot, 'jobs', done.id, 'work', done.result.workdir, ...nested.path.split('/')),
  );
  assert.deepEqual(fileBytes, onDisk);
  assert.equal(createHash('sha256').update(fileBytes).digest('hex'), nested.sha256);

  const headResult = await headResultZip(h, done.id);
  assert.equal(headResult.status, 200);
  assert.equal(headResult.headers.get('content-length'), String(done.result.zip.size));
  assert.equal(headResult.headers.get('x-content-sha256'), done.result.zip.sha256);
  const headName = done.result.zip.filename;
  assert.equal(
    headResult.headers.get('content-disposition'),
    `attachment; filename="${headName}"; filename*=UTF-8''${encodeURIComponent(headName)}`,
  );

  assert.equal(await headResult.text(), '');

  const headManifest = await (await jobFiles(h, done.id)).json();
  const headEntry = headManifest.data.files.find((f) => f.path === nested.path);
  const headFile = await fetch(`${h.url}${headEntry.value}`, { method: 'HEAD' });
  assert.equal(headFile.status, 200);
  assert.equal(headFile.headers.get('content-length'), String(nested.size));
  assert.equal(headFile.headers.get('x-content-sha256'), nested.sha256);
  assert.equal(await headFile.text(), '');
});

test('result delivery errors: unfinished is 409, unknown is 404, invalid id is 400', async (t) => {
  const h = await harness(t);
  const id = (await upload(h)).body.data.job.id;

  {
    // An unfinished job exposes input + log links and a null result link.
    const response = await jobFiles(h, id);
    assert.equal(response.status, 200);
    const body = (await response.json()).data;
    assert.equal(body.result, null);
    assert.deepEqual(body.files, []);
    assert.match(body.input.value, /^\/f\/download\/[0-9a-f-]{36}$/);
  }
  {
    const response = await jobFiles(h, 'job_20261221135500_eeeeeeee');
    assert.equal(response.status, 404);
  }
  {
    const response = await jobFiles(h, 'nope');
    assert.equal(response.status, 400);
    assert.equal((await response.json()).errors.field, 'id');
  }
});

test('result files: confinement, manifest cross-checks and artifact failures', { timeout: 30000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
    },
  });
  await startRunner(t, h);
  const done = await runOne(h);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));

  const jobDir = path.join(h.dataRoot, 'jobs', done.id);
  const workdir = path.join(jobDir, 'work', done.result.workdir);
  const manifestPath = path.join(jobDir, 'result-manifest.json');
  const manifestText = await readFile(manifestPath, 'utf8');
  const filesBody = (await (await jobFiles(h, done.id)).json()).data;
  const nested = filesBody.files.find((file) => file.path.includes('/'));
  assert.ok(nested);

  // The canonical face only ever hands out manifest value links, so path
  // traversal shapes never enter the surface: they are simply not listed.
  for (const bad of ['..%2Fjob.json', '%2Fetc%2Fpasswd', 'chapters%5Cchapter-01.md', `${nested.path}%00`]) {
    const decoded = decodeURIComponent(bad).replace('%00', '');
    const entry = (await (await jobFiles(h, done.id)).json()).data.files.find((f) => f.path === decoded);
    assert.equal(entry, undefined, bad);
  }
  // An unknown fileId is the only unlisted-shape download attempt left.
  const unlistedShape = await fetch(`${h.url}/f/download/00000000-0000-0000-0000-000000000000`);
  assert.equal(unlistedShape.status, 404);
  assert.equal((await unlistedShape.json()).code, 'nop.err.kms.ingest.not-found');

  const unlisted = await fetch(`${h.url}/f/download/00000000-0000-0000-0000-000000000001`);
  assert.equal(unlisted.status, 404);
  assert.equal((await unlisted.json()).code, 'nop.err.kms.ingest.not-found');

  const target = path.join(workdir, ...nested.path.split('/'));
  const sibling = `${target}.real`;
  await rename(target, sibling);
  await symlink(sibling, target);
  const symlinked = await (async () => {
    const m = await (await jobFiles(h, done.id)).json();
    const e = m.data.files.find((f) => f.path === nested.path);
    return fetch(`${h.url}${e.value}`);
  })();
  assert.equal(symlinked.status, 400);
  assert.equal((await symlinked.json()).code, 'nop.err.kms.ingest.path-not-allowed');
  await unlink(target);
  await rename(sibling, target);

  await unlink(target);
  {
    const m = await (await jobFiles(h, done.id)).json();
    const e = m.data.files.find((f) => f.path === nested.path);
    const missing = await fetch(`${h.url}${e.value}`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'nop.err.kms.ingest.not-found');
  }

  await writeFile(path.join(jobDir, 'result.zip'), 'not the packaged zip');
  const mismatchedLink = (await (await jobFiles(h, done.id)).json()).data.result.value;
  const mismatched = await fetch(`${h.url}${mismatchedLink}`);
  assert.equal(mismatched.status, 409);
  assert.deepEqual((await mismatched.json()).errors, { reason: 'size-mismatch' });

  await unlink(path.join(jobDir, 'result.zip'));
  const noZipLink = (await (await jobFiles(h, done.id)).json()).data.result.value;
  const noZip = await fetch(`${h.url}${noZipLink}`);
  assert.equal(noZip.status, 409);
  assert.equal((await noZip.json()).code, 'nop.err.kms.ingest.result-unavailable');

  await writeFile(manifestPath, '{not json');
  const corrupt = await jobFiles(h, done.id);
  assert.equal(corrupt.status, 500);
  assert.deepEqual((await corrupt.json()).errors, { id: done.id });

  const wrongJob = JSON.parse(manifestText);
  wrongJob.jobId = 'job_20261221135500_eeeeeeee';
  await writeFile(manifestPath, JSON.stringify(wrongJob));
  const wrongJobResponse = await jobFiles(h, done.id);
  assert.equal(wrongJobResponse.status, 500);

  const record = await h.store.get(done.id);
  for (const workdir of ['../x', 'a/b', 'a\\b', 'a\u0000b', '.', '..']) {
    assert.throws(
      () => validateJobRecord({ ...record, result: { ...record.result, workdir } }),
      undefined,
      workdir,
    );
  }
  assert.doesNotThrow(() =>
    validateJobRecord({ ...record, result: { ...record.result, workdir: 'my report 报告' } }),
  );
});

test('link sets are capability-gated per job state', { timeout: 30000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
      config.workers.pollMs = 20;
    },
  });

  const queued = (await upload(h)).body.data.job;
  assert.deepEqual(queued.links, {
    self: `/r/NopKmsIngestApi__job?jobId=${queued.id}`,
    wait: `/r/NopKmsIngestApi__waitJob?jobId=${queued.id}`,
    cancel: `/r/NopKmsIngestApi__cancelJob`,
  });
  await jobCancel(h, queued.id);

  setEnv(t, { FAKE_INGEST_MODE: 'hold' });
  await startRunner(t, h);
  const held = (await upload(h)).body.data.job;
  await waitForJob(h, held.id, ['running']);
  const running = (await (await jobGet(h, held.id)).json()).data.job;
  assert.deepEqual(running.links, {
    self: `/r/NopKmsIngestApi__job?jobId=${held.id}`,
    wait: `/r/NopKmsIngestApi__waitJob?jobId=${held.id}`,
    cancel: `/r/NopKmsIngestApi__cancelJob`,
    log: `/r/NopKmsIngestApi__jobFiles?jobId=${held.id}`,
  });

  await jobCancel(h, held.id);
  const cancelled = await waitForJob(h, held.id, ['cancelled']);
  assert.deepEqual(cancelled.links, {
    self: `/r/NopKmsIngestApi__job?jobId=${held.id}`,
    wait: `/r/NopKmsIngestApi__waitJob?jobId=${held.id}`,
    log: `/r/NopKmsIngestApi__jobFiles?jobId=${held.id}`,
    retry: `/r/NopKmsIngestApi__retryJob`,
  });

  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  const done = await runOne(h);
  assert.deepEqual(done.links, {
    self: `/r/NopKmsIngestApi__job?jobId=${done.id}`,
    wait: `/r/NopKmsIngestApi__waitJob?jobId=${done.id}`,
    files: `/r/NopKmsIngestApi__jobFiles?jobId=${done.id}`,
    log: `/r/NopKmsIngestApi__jobFiles?jobId=${done.id}`,
  });
});

test('result files: a legacy manifest without the additive fields still serves', { timeout: 20000 }, async (t) => {
  const id = 'job_20261221135500_cafe0011';
  const running = withStatus(recordFor({ id }), 'running', {}, { at: AT + 1000 });
  const succeeded = withStatus(
    running,
    'succeeded',
    {
      exitCode: 0,
      result: {
        workdir: 'upload',
        zip: { size: 10, sha256: 'b'.repeat(64), filename: `upload-${id.slice(-8)}.zip` },
        files: { count: 1, bytes: 6 },
        published: null,
      },
    },
    { at: AT + 2000 },
  );
  // The pre-WI11 manifest shape: no input.format/detectedBy, converter or assets.
  const legacyManifest = {
    schemaVersion: 1,
    jobId: id,
    target: 'upload',
    input: { filename: 'upload.pdf', sha256: sha256(PDF), size: PDF.length },
    options: { until: 'S6', profile: 'default', target: 'upload' },
    pipeline: { stages: ['S0-structure-source'] },
    createdAt: running.createdAt,
    finishedAt: new Date(AT + 2000).toISOString(),
    files: [{ path: 'state.yaml', size: 6, sha256: 'c'.repeat(64) }],
    generator: { service: 'pdf-pipeline', version: VERSION },
  };
  const h = await harness(t, {
    seed: async (dataRoot) => {
      const dir = await seedRecord(dataRoot, succeeded);
      await writeFile(path.join(dir, 'result-manifest.json'), `${JSON.stringify(legacyManifest)}\n`);
    },
  });

  const response = await jobFiles(h, id);
  assert.equal(response.status, 200);
  const body = (await response.json()).data;
  // Every manifest entry gains its nop-file {value, filename} link projection.
  assert.deepEqual(
    body.files.map((file) => ({ path: file.path, sha256: file.sha256, size: file.size })),
    legacyManifest.files,
  );
  for (const file of body.files) {
    assert.match(file.value, /^\/f\/download\/[0-9a-f-]{36}$/);
    assert.equal(file.filename, 'state.yaml');
  }
  assert.equal(body.manifest.input.format, 'pdf');
  assert.equal(body.manifest.input.detectedBy, 'content-type+extension');
  assert.equal(body.manifest.converter, null);
  assert.deepEqual(body.manifest.assets, { count: 0, bytes: 0 });
});

test('wait returns a terminal job immediately with timedOut false', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const job = (await upload(h)).body.data.job;
  const cancelled = (await (await jobCancel(h, job.id)).json())
    .data.job;
  assert.equal(cancelled.status, 'cancelled');

  const response = await jobWait(h, job.id, '&timeout=120');
  assert.equal(response.status, 200);
  const body = (await response.json()).data;
  assert.equal(body.timedOut, false);
  assert.deepEqual(body.job, cancelled);
});

test('wait on a queued job resolves when the worker reaches a terminal state', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
    },
  });
  await startRunner(t, h);
  const job = (await upload(h)).body.data.job;

  const response = await jobWait(h, job.id, '&timeout=120');
  assert.equal(response.status, 200);
  const body = (await response.json()).data;
  assert.equal(body.timedOut, false);
  assert.equal(body.job.id, job.id);
  assert.equal(body.job.status, 'succeeded');
});

test('wait times out on an injected clock without real waiting', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  h.runner.pause();
  assert.equal(h.runner.status().paused, true);
  const job = (await upload(h)).body.data.job;

  let fakeNow = 0;
  const sleeps = [];
  const sleep = async (ms) => {
    sleeps.push(ms);
    fakeNow += ms;
  };
  const outcome = await h.jobs.waitForJob({
    params: { id: job.id },
    query: { timeout: '1' },
    sleep,
    now: () => fakeNow,
  });

  assert.equal(outcome.timedOut, true);
  assert.equal(outcome.job.id, job.id);
  assert.equal(outcome.job.status, 'queued');
  assert.deepEqual(sleeps, [200, 200, 200, 200, 200]);
});

test('a waiting request holds no store lock: a concurrent write lands and is observed', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const job = (await upload(h)).body.data.job;

  let fakeNow = 0;
  let wrote = false;
  const sleep = async (ms) => {
    fakeNow += ms;
    if (!wrote) {
      wrote = true;
      await h.store.requestCancel(job.id, { actor: 'api', at: Date.parse(job.createdAt) + 1 });
    }
  };
  const outcome = await h.jobs.waitForJob({
    params: { id: job.id },
    query: { timeout: '30' },
    sleep,
    now: () => fakeNow,
  });

  assert.equal(wrote, true);
  assert.equal(outcome.timedOut, false);
  assert.equal(outcome.job.status, 'cancelled');
});

test('wait validates the id, existence, timeout and query parameters', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const job = (await upload(h)).body.data.job;

  const invalid = await jobWait(h, 'nope');
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).errors.field, 'id');

  const absent = await jobWait(h, 'job_20261221135500_eeeeeeee');
  assert.equal(absent.status, 404);
  assert.equal((await absent.json()).code, 'nop.err.kms.ingest.not-found');

  for (const timeout of ['0', '121', 'abc', '1.5']) {
    const response = await jobWait(h, job.id, `&timeout=${timeout}`);
    assert.equal(response.status, 400, timeout);
    const body = await response.json();
    assert.equal(body.code, 'nop.err.kms.ingest.invalid-parameter');
    assert.equal(body.errors.field, 'timeout');
  }

  const unknown = await jobWait(h, job.id, '&bogus=1');
  assert.equal(unknown.status, 400);
  const unknownBody = await unknown.json();
  assert.equal(unknownBody.code, 'nop.err.kms.ingest.invalid-parameter');
  assert.equal(unknownBody.errors.field, 'bogus');
  assert.deepEqual(unknownBody.errors.allowed, ['jobId', 'timeout', '@selection']);
});

test('the wait link is present on GET and list', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const job = (await upload(h)).body.data.job;

  const fetched = (await (await jobGet(h, job.id)).json()).data.job;
  assert.equal(fetched.links.wait, `/r/NopKmsIngestApi__waitJob?jobId=${job.id}`);

  const list = (await (await jobList(h)).json()).data;
  assert.ok(list.items.length >= 1);
  for (const item of list.items) {
    assert.equal(item.links.wait, `/r/NopKmsIngestApi__waitJob?jobId=${item.id}`);
  }
});

test('retry requeues a failed job, rejects queued/exhausted jobs and runs again', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
      config.workers.pollMs = 20;
    },
  });
  setEnv(t, { FAKE_INGEST_MODE: 'fail' });
  await startRunner(t, h);
  const failed = await runOne(h);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.attempts, 1);
  assert.deepEqual(failed.links, {
    self: `/r/NopKmsIngestApi__job?jobId=${failed.id}`,
    wait: `/r/NopKmsIngestApi__waitJob?jobId=${failed.id}`,
    log: `/r/NopKmsIngestApi__jobFiles?jobId=${failed.id}`,
    retry: `/r/NopKmsIngestApi__retryJob`,
  });
  assert.notEqual(failed.progress, null);

  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  const retryResponse = await jobRetry(h, failed.id);
  assert.equal(retryResponse.status, 200);
  const retried = (await retryResponse.json()).data.job;
  assert.equal(retried.status, 'queued');
  assert.equal(retried.attempts, 1);
  assert.equal(retried.progress, null, 'a retried job has no stale stage pointer');
  assert.notEqual(retried.expiresAt, failed.expiresAt, 'retry refreshes the retention deadline');
  const again = await waitForJob(h, failed.id, ['succeeded']);
  assert.equal(again.attempts, 2);

  h.runner.pause();
  const queued = (await upload(h)).body.data.job;
  const notRetryable = await jobRetry(h, queued.id);
  assert.equal(notRetryable.status, 409);
  assert.equal((await notRetryable.json()).code, 'nop.err.kms.ingest.job-not-retryable');
  h.runner.resume();

  const exhaustedId = 'job_20261221135500_e0a00001';
  const seeded = recordFor({ id: exhaustedId });
  const seededRunning = withStatus(seeded, 'running', {}, { at: AT + 1000 });
  const seededFailed = withStatus(
    seededRunning,
    'failed',
    { exitCode: 3, error: { reason: 'pipeline-failed', message: 'boom', exitCode: 3 } },
    { at: AT + 2000 },
  );
  seededFailed.attempts = seededFailed.maxAttempts;
  const h2 = await harness(t, {
    seed: (dataRoot) => seedRecord(dataRoot, seededFailed),
  });
  const exhausted = await jobRetry(h2, exhaustedId);
  assert.equal(exhausted.status, 409);
  const exhaustedBody = await exhausted.json();
  assert.equal(exhaustedBody.code, 'nop.err.kms.ingest.job-not-retryable');
  assert.match(exhaustedBody.msg, /exhausted/i);
});

test('DELETE on a running job requests cancellation and the worker completes it', { timeout: 30000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
      config.workers.pollMs = 20;
    },
  });
  setEnv(t, { FAKE_INGEST_MODE: 'hold' });
  await startRunner(t, h);
  const job = (await upload(h)).body.data.job;
  await waitForJob(h, job.id, ['running']);

  const response = await jobCancel(h, job.id);
  assert.equal(response.status, 200);
  const requested = (await response.json()).data.job;
  assert.equal(requested.status, 'running');
  assert.equal(requested.cancelRequested, true);

  const cancelled = await waitForJob(h, job.id, ['cancelled']);
  assert.equal(cancelled.error.reason, 'cancelled');
  assert.deepEqual(cancelled.error.details, { actor: 'api' });

  const again = await jobCancel(h, job.id);
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, 'nop.err.kms.ingest.job-not-active');
});

test('queue, workers, log tail and pause/resume are one consistent surface', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
      config.workers.pollMs = 20;
    },
  });

  const queue0 = (await (await queueGet(h)).json()).data;
  assert.deepEqual(queue0, {
    paused: false,
    counts: {
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      expired: 0,
      corrupt: 0,
      orphan: 0,
      missingInput: 0,
    },
    workers: { total: 1, busy: 0 },
    oldestQueuedAt: null,
    activeJobIds: [],
  });
  const workers0 = (await (await workersGet(h)).json()).data;
  assert.deepEqual(workers0, {
    total: 1,
    busy: 0,
    workers: [{ id: 'slot-1', busy: false, jobId: null }],
  });

  for (const expected of [true, true]) {
    const response = await queueVerb(h, 'pause');
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { paused: expected });
  }
  const paused = (await (await queueGet(h)).json()).data;
  assert.equal(paused.paused, true);
  const healthPaused = (await (await fetch(`${h.url}/health`)).json()).data;
  assert.equal(healthPaused.queue.paused, true, 'the queue view and health agree');

  await startRunner(t, h);
  const job = (await upload(h)).body.data.job;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal((await (await jobGet(h, job.id)).json()).data.job.status, 'queued');
  const queue1 = (await (await queueGet(h)).json()).data;
  assert.equal(queue1.counts.queued, 1);
  assert.equal(queue1.oldestQueuedAt, job.createdAt);
  const health1 = (await (await fetch(`${h.url}/health`)).json()).data;
  assert.equal(health1.queue.queued, queue1.counts.queued, 'queue view and health agree');
  assert.equal(health1.queue.paused, queue1.paused);
  assert.equal(health1.workers.total, queue1.workers.total);

  // The worker log rides the /f/ face through the manifest; a queued job has
  // never run a worker, so the minted log link answers 404 not-found.
  const emptyLogLink = (await (await jobFiles(h, job.id)).json()).data.log;
  const emptyLog = await fetch(`${h.url}${emptyLogLink.value}`);
  assert.equal(emptyLog.status, 404);
  assert.equal((await emptyLog.json()).code, 'nop.err.kms.ingest.not-found');

  for (const expected of [false, false]) {
    const response = await queueVerb(h, 'resume');
    assert.deepEqual((await response.json()).data, { paused: expected });
  }
  const succeeded = await waitForJob(h, job.id, ['succeeded']);
  assert.equal(succeeded.status, 'succeeded');

  // The /f/ download streams the raw worker log (nop-file has no tail notion;
  // the old ?tail=N projection retired with the legacy route).
  const tail = await downloadValue(h, (await (await jobFiles(h, job.id)).json()).data.log.value);
  assert.equal(tail.status, 200);
  assert.equal(tail.headers.get('content-type'), 'text/plain; charset=utf-8');
  const tailText = await tail.text();
  assert.ok(tailText.trim().length > 0, 'the finished job has a non-empty log');
  // tail validation moved off the JSON face with the dedicated log route: the
  // manifest face takes only jobId (unknown query parameters are the 400 path).
  {
    const response = await jobFiles(h, job.id, '?bogus=1');
    assert.equal(response.status, 400);
    assert.equal((await response.json()).errors.field, 'bogus');
  }
  {
    const response = await jobFiles(h, 'nope');
    assert.equal(response.status, 400);
  }
  assert.equal((await jobFiles(h, 'job_20261221135500_eeeeeeee')).status, 404);

  setEnv(t, { FAKE_INGEST_MODE: 'hold' });
  // Distinct content: an identical upload would replay the succeeded job.
  const held = (await upload(h, { body: pdf('% held job\n') })).body.data.job;
  await waitForJob(h, held.id, ['running']);
  // The durable record is written inside claimNext before the runner marks its
  // slot busy, so a poll can observe `running` with `busy: 0` for a few ms.
  // Wait (bounded) for the slot to catch up, then assert the exact state: a
  // persistent mismatch still fails.
  await waitFor(
    async () => {
      const workers = (await (await workersGet(h)).json()).data;
      return workers.busy === 1 && workers.workers[0]?.jobId === held.id;
    },
    { timeout: 2000, interval: 20, label: 'runner slot busy for the running job' },
  );
  const busyWorkers = (await (await workersGet(h)).json()).data;
  assert.equal(busyWorkers.busy, 1);
  assert.deepEqual(busyWorkers.workers, [{ id: 'slot-1', busy: true, jobId: held.id }]);
  const busyQueue = (await (await queueGet(h)).json()).data;
  assert.deepEqual(busyQueue.activeJobIds, [held.id]);
  assert.equal(busyQueue.workers.busy, 1);
  await jobCancel(h, held.id);
  await waitForJob(h, held.id, ['cancelled']);
});

test('admin purge expires a succeeded job, keeps active jobs and lets a replay create a new one', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
      config.workers.pollMs = 20;
      config.limits.retentionMs = 5000;
    },
  });
  await startRunner(t, h);
  const done = await runOne(h);
  assert.equal(done.status, 'succeeded');

  h.now.advance(20000);
  const purgeResponse = await purgePost(h);
  assert.equal(purgeResponse.status, 200);
  const purge = (await purgeResponse.json()).data;
  assert.deepEqual(purge.purged, [done.id]);
  assert.deepEqual(purge.failed, []);

  const expired = (await (await jobGet(h, done.id)).json()).data.job;
  assert.equal(expired.status, 'expired');
  assert.equal(expired.result, null);
  // The public projection has no expiredAt; the tombstone on disk does.
  assert.equal(typeof (await h.store.get(done.id)).expiredAt, 'string');

  // An expired job keeps an input/log manifest face with a null result link.
  const expiredManifest = (await (await jobFiles(h, done.id)).json()).data;
  assert.equal(expiredManifest.result, null, 'files');
  const jobDir = path.join(h.dataRoot, 'jobs', done.id);
  for (const artifact of ['result.zip', 'result-manifest.json', 'worker.log', 'work', 'input']) {
    assert.equal(existsSync(path.join(jobDir, artifact)), false, artifact);
  }

  const replay = await postPdf(h.url);
  assert.equal(replay.status, 200);
  const replayJob = (await replay.json()).data.job;
  assert.notEqual(replayJob.id, done.id, 'an expired job is never replayed');
  // Let the replay finish before the hold mode takes over the single slot.
  await waitForJob(h, replayJob.id, ['succeeded']);

  setEnv(t, { FAKE_INGEST_MODE: 'hold' });
  const active = (await upload(h, { body: pdf('% active after purge\n') })).body.data.job;
  await waitForJob(h, active.id, ['running']);
  h.now.advance(20000);
  const secondPurge = (await (await purgePost(h)).json()).data;
  assert.equal(secondPurge.purged.includes(active.id), false, 'an active job is never purged');
  assert.equal((await (await jobGet(h, active.id)).json()).data.job.status, 'running');
  await jobCancel(h, active.id);
  await waitForJob(h, active.id, ['cancelled']);
});

// ---------------------------------------------------------------------------
// M2-WI5: admission guards, auth, metrics and the access log
// ---------------------------------------------------------------------------

test('upload rate limit: burst+1 is 429 with Retry-After and no temp file', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.uploadBurst = 2;
    },
  });
  for (let index = 0; index < 2; index += 1) {
    assert.equal((await postPdf(h.url, { body: pdf(`% rate ${index}\n`) })).status, 200);
  }
  const refused = await postPdf(h.url, { body: pdf('% rate 2\n') });
  assert.equal(refused.status, 429);
  const retryAfter = refused.headers.get('retry-after');
  assert.match(retryAfter, /^\d+$/);
  assert.ok(Number(retryAfter) >= 1);
  const body = await refused.json();
  assert.equal(body.code, 'nop.err.kms.ingest.rate-limited');
  assert.deepEqual(body.errors, { limit: 30, retryAfterSec: Number(retryAfter) });
  assert.deepEqual(await readdir(h.store.tmpDir), []);

  // 429 outranks a handler-level 400.
  const rateLimitedBadParam = await postPdf(h.url, { query: '?until=S9', body: pdf('% rate 3\n') });
  assert.equal(rateLimitedBadParam.status, 429);

  h.now.advance(4000);
  assert.equal((await postPdf(h.url, { body: pdf('% rate 4\n') })).status, 200);
});

test('a low disk is 507 disk-full and leaves no temp file', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.minFreeBytes = 1000;
    },
    statfs: () => ({ bavail: 1, bsize: 1 }),
  });
  const response = await postPdf(h.url);
  assert.equal(response.status, 507);
  const body = await response.json();
  assert.equal(body.code, 'nop.err.kms.ingest.disk-full');
  assert.deepEqual(body.errors, { freeBytes: 1, minFreeBytes: 1000 });
  assert.deepEqual(await readdir(h.store.tmpDir), []);
  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), []);
});

test('the queue cap refuses a distinct upload, then the queue drains and accepts again', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.maxQueueDepth = 1;
      config.pipeline.ingestCli = FAKE_CLI;
    },
  });
  const first = (await upload(h)).body.data.job;
  const refused = await postPdf(h.url, { body: pdf('% distinct queue\n') });
  assert.equal(refused.status, 503);
  const body = await refused.json();
  assert.equal(body.code, 'nop.err.kms.ingest.queue-full');
  assert.deepEqual(body.errors, { active: 1, maxActive: 1 });
  assert.deepEqual(await readdir(h.store.tmpDir), []);

  await startRunner(t, h);
  await waitForJob(h, first.id, ['succeeded']);
  assert.equal((await postPdf(h.url, { body: pdf('% after drain\n') })).status, 200);
});

test('two concurrent uploads with cap 1: exactly one 202, one 503 and one job directory', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.maxQueueDepth = 1;
    },
  });
  const [a, b] = await Promise.all([
    postPdf(h.url, { body: pdf('% concurrent a\n') }),
    postPdf(h.url, { body: pdf('% concurrent b\n') }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 503]);
  assert.equal((await readdir(path.join(h.dataRoot, 'jobs'))).length, 1);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('a keyed replay is served even when the queue is full', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.maxQueueDepth = 1;
    },
  });
  const key = 'idem-queue-full-1';
  const first = await postPdf(h.url, { headers: { 'Idempotency-Key': key } });
  assert.equal(first.status, 200);
  const firstJob = (await first.json()).data.job;

  const replay = await postPdf(h.url, {
    body: pdf('% a different body under the same key\n'),
    headers: { 'Idempotency-Key': key },
  });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).data.job.id, firstJob.id);
});

test('parameter validation wins over a full queue', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.maxQueueDepth = 1;
    },
  });
  await upload(h);
  const response = await postPdf(h.url, { query: '?until=S9', body: pdf('% bad param\n') });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).errors.field, 'until');
});

test('retry is refused with 503 queue-full when the queue is at the cap', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.maxQueueDepth = 1;
      config.pipeline.ingestCli = FAKE_CLI;
      config.workers.pollMs = 20;
    },
  });
  setEnv(t, { FAKE_INGEST_MODE: 'fail' });
  await startRunner(t, h);
  const failed = await runOne(h);
  assert.equal(failed.status, 'failed');

  h.runner.pause();
  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  const queued = (await upload(h, { body: pdf('% fills the queue\n') })).body.data.job;
  const response = await jobRetry(h, failed.id);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'nop.err.kms.ingest.queue-full');

  h.runner.resume();
  await waitForJob(h, queued.id, ['succeeded']);
});

test('/metrics is a public snapshot: 200 without credentials; scoped ops stay 401', { timeout: 20000 }, async (t) => {
  const closed = await harness(t, { authenticate: failClosedAuthenticate });
  const unauthorized = await fetch(`${closed.url}/metrics`);
  assert.equal(unauthorized.status, 200, 'metrics stays a public snapshot');
  const denied = await queueGet(closed);
  assert.equal(denied.status, 401);
});

test('/metrics moves after upload, run and download; HEAD is not a download', { timeout: 30000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
    },
  });
  await startRunner(t, h);
  const done = await runOne(h);
  assert.equal(done.status, 'succeeded');

  assert.equal((await (async () => { const m = await (await jobFiles(h, done.id)).json(); return downloadValue(h, m.data.result.value); })()).status, 200);
  const head = await headResultZip(h, done.id);
  assert.equal(head.status, 200);

  const snapshot = (await (await fetch(`${h.url}/metrics`)).json()).data;
  assert.equal(snapshot.uploads.accepted, 1);
  assert.equal(snapshot.uploads.bytes, PDF.length);
  assert.equal(snapshot.uploads.rejected, 0);
  assert.equal(snapshot.pipeline.runs, 1);
  assert.equal(snapshot.pipeline.succeeded, 1);
  assert.equal(snapshot.downloads.count, 1, 'the HEAD request is not a download');
  assert.equal(snapshot.downloads.bytes, done.result.zip.size);
  assert.ok(snapshot.http.requests > 0);
  assert.ok(snapshot.http.byStatus['200'] >= 1);
  assert.ok(snapshot.http.byOperation.job >= 1, 'the poll of GET /r/NopKmsIngestApi__job is counted');
  assert.equal(snapshot.http.durationMs.count, snapshot.http.requests);
  assert.equal(snapshot.auth.enabled, false);
  assert.deepEqual(snapshot.jobs, h.store.summary());
  assert.equal(snapshot.workers.total, 1);
  assert.equal(snapshot.queue.paused, false);
});

test('the access log names the route template and no input value', { timeout: 20000 }, async (t) => {
  const captured = [];
  const stderr = {
    write(text) {
      captured.push(String(text));
      return true;
    },
  };
  const logger = createLogger({ stderr, now: () => AT });
  const h = await harness(t, { logger });
  const job = (await upload(h)).body.data.job;
  captured.length = 0;

  const response = await jobGet(h, job.id);
  assert.equal(response.status, 200);

  const lines = captured
    .join('')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const access = lines.filter((line) => line.event === 'http.request');
  assert.equal(access.length, 1);
  assert.equal(access[0].route, '/r/NopKmsIngestApi__job');
  assert.equal(access[0].operationId, 'job');
  assert.equal(access[0].method, 'GET');
  assert.equal(access[0].status, 200);
  assert.equal(access[0].tokenId, 'test-operator');
  const text = JSON.stringify(access[0]);
  assert.equal(text.includes(job.id), false);
});

test('a token-shaped X-Request-Id and a token value never appear in captured logs', { timeout: 20000 }, async (t) => {
  const TOKEN = 'super-sekret-token';
  const captured = [];
  const stderr = {
    write(text) {
      captured.push(String(text));
      return true;
    },
  };
  const logger = createLogger({ stderr, secrets: [TOKEN], now: () => AT });
  const h = await harness(t, {
    logger,
    authenticate: () => ({ id: 'operator', scopes: [...AUTH_SCOPES] }),
  });

  const requestId = `req-${TOKEN}-0001`;
  const response = await fetch(`${h.url}/r/NopKmsIngestApi__queue`, {
    headers: { 'X-Request-Id': requestId, Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-request-id'), requestId);

  const text = captured.join('');
  assert.equal(text.includes(TOKEN), false, text);
  assert.ok(text.includes('[redacted]'));
});

// ---------------------------------------------------------------------------
// M3-WI8: multipart batch intake, aggregate view and grouped ZIP
// ---------------------------------------------------------------------------

const SEED_BATCH = 'bat_20261221135500_ab12cd34';

// A group seeded directly in the store so tests can pin expiry/size differences
// that the HTTP intake would never produce for one batch.
async function seedBatch(h, { key = null, count = 2, expiresStep = 0 } = {}) {
  const keyHash = key === null ? null : idempotencyKeyHash(key);
  const records = Array.from({ length: count }, (_, index) =>
    createJobRecord({
      id: `job_20261221135500_${(0xcd000000 + index).toString(16)}`,
      at: AT,
      input: { filename: `seed-${index}.pdf`, size: 10, sha256: (index === 0 ? 'a' : 'b').repeat(64) },
      options: { until: 'S6', profile: 'default', target: `seed-${index}`, priority: 0 },
      idempotencyKeyHash: keyHash,
      retentionMs: RETENTION,
      maxAttempts: 3,
      batchId: SEED_BATCH,
      batchSize: count,
    }),
  );
  if (expiresStep > 0) {
    records[count - 1] = {
      ...records[count - 1],
      expiresAt: new Date(AT + RETENTION + expiresStep).toISOString(),
    };
  }
  const staged = records.map((record, index) => path.join(h.store.tmpDir, `seed-${index}.pdf`));
  for (const stagedPath of staged) await writeFile(stagedPath, '%PDF-1.4 seed');
  await h.store.createBatch({ records, stagedInputs: staged, maxActive: 1000, idempotencyKeyHash: keyHash });
  return records;
}

async function waitForBatch(h, id, statuses, { timeout = 20000 } = {}) {
  const deadline = Date.now() + timeout;
  let batch = null;
  while (Date.now() < deadline) {
    const response = await batchGet(h, id);
    if (response.status !== 200) throw new Error(`batch read failed: ${response.status} ${await response.text()}`);
    batch = (await response.json()).data.batch;
    if (statuses.includes(batch.status)) return batch;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for batch ${statuses.join('|')}: ${JSON.stringify(batch)}`);
}

async function createBatch(h, options = {}) {
  const response = await postMultipart(h.url, TWO_FILES, options);
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  return body.data;
}

test('multipart intake: two parts create one batch of two ordinary jobs', async (t) => {
  const h = await harness(t);
  const response = await postMultipart(h.url, TWO_FILES);
  assert.equal(response.status, 200);
  const body = await response.json();
  const { batch, jobs } = body.data;

  assert.match(batch.id, /^bat_\d{14}_[a-f0-9]{8}$/);
  assert.equal(batch.batchSize, 2);
  assert.deepEqual(batch.jobIds, jobs.map((job) => job.id));
  assert.equal(batch.createdAt, jobs[0].createdAt);

  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs.map((job) => job.options.target).sort(), ['a', 'b']);
  assert.deepEqual(jobs.map((job) => job.input.filename).sort(), ['a.pdf', 'b.pdf']);
  for (const job of jobs) {
    assert.equal(job.batchId, batch.id);
    assert.equal(job.batchSize, 2);
    assert.equal(job.status, 'queued');
  }

  assert.deepEqual(
    (await readdir(path.join(h.dataRoot, 'jobs'))).sort(),
    jobs.map((job) => job.id).sort(),
  );
  for (const job of jobs) {
    const entries = await readdir(path.join(h.dataRoot, 'jobs', job.id));
    assert.ok(entries.includes('input'), 'input exists at intake');
    assert.equal(entries.includes('work'), false, 'the workdir only exists after the worker runs');
  }
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('multipart intake: an explicit key replays the same batch and creates no jobs', async (t) => {
  const h = await harness(t);
  const key = 'batch-idem-key-1';
  const first = await createBatch(h, { headers: { 'Idempotency-Key': key } });

  const replay = await postMultipart(h.url, TWO_FILES, { headers: { 'Idempotency-Key': key } });
  assert.equal(replay.status, 200);
  const body = await replay.json();
  assert.equal(body.data.batch.id, first.batch.id);
  assert.deepEqual(body.data.batch.jobIds, first.batch.jobIds);
  assert.equal((await readdir(path.join(h.dataRoot, 'jobs'))).length, 2);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('multipart intake: concurrent identical keyed uploads create one batch', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const key = 'batch-concurrent-key';
  const responses = await Promise.all([
    postMultipart(h.url, TWO_FILES, { headers: { 'Idempotency-Key': key } }),
    postMultipart(h.url, TWO_FILES, { headers: { 'Idempotency-Key': key } }),
  ]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 200]);
  const bodies = await Promise.all(responses.map((response) => response.json()));
  assert.equal(new Set(bodies.map((body) => body.data.batch.id)).size, 1);
  assert.equal(new Set(bodies.flatMap((body) => body.data.batch.jobIds)).size, 2);
  assert.equal((await readdir(path.join(h.dataRoot, 'jobs'))).length, 2);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('multipart intake: a partially expired group is 409 on replay', async (t) => {
  const h = await harness(t);
  const key = 'batch-partial-key';
  const records = await seedBatch(h, { key, expiresStep: 10000 });
  h.now.advance(RETENTION + 1000);
  await h.store.requestCancel(records[0].id, { actor: 'api', at: h.now() });
  await h.store.expire(records[0].id, { at: h.now() });

  const response = await postMultipart(h.url, TWO_FILES, { headers: { 'Idempotency-Key': key } });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, 'nop.err.kms.ingest.conflict');
  assert.equal(body.errors.reason, 'incomplete-batch');
  assert.equal(body.errors.expected, 2);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('multipart intake: target and filename are refused for more than one part', async (t) => {
  const h = await harness(t);
  const cases = [
    { query: '?target=explicit', field: 'target' },
    { query: '?filename=explicit.pdf', field: 'filename' },
    { headers: { 'X-Filename': 'explicit.pdf' }, field: 'filename' },
  ];
  for (const entry of cases) {
    const response = await postMultipart(h.url, TWO_FILES, entry);
    assert.equal(response.status, 400, JSON.stringify(entry));
    assert.equal((await response.json()).errors.field, entry.field);
  }
  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), []);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('multipart intake: the queue cap counts N parts and creates nothing', { timeout: 20000 }, async (t) => {
  const h = await harness(t, { configPatch: (config) => { config.limits.maxQueueDepth = 1; } });
  const response = await postMultipart(h.url, TWO_FILES);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'nop.err.kms.ingest.queue-full');
  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), []);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('multipart intake: a mid-batch store failure rolls back the first child', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const original = h.store.createBatch.bind(h.store);
  let attemptedIds = null;
  h.store.createBatch = async (args) => {
    attemptedIds = args.records.map((record) => record.id);
    await mkdir(path.join(h.dataRoot, 'jobs', args.records[1].id));
    return original(args);
  };

  const response = await postMultipart(h.url, TWO_FILES);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'nop.err.kms.ingest.conflict');
  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), [attemptedIds[1]]);
  assert.equal(await h.store.get(attemptedIds[0]), null);
  assert.equal(h.store.summary().queued, 0);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('multipart intake: a batch child cancels and retries through the normal routes', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
    },
  });
  const { jobs } = await createBatch(h);
  const [first, second] = jobs;

  const cancelled = await jobCancel(h, first.id);
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).data.job.status, 'cancelled');
  const queued = await jobRetry(h, first.id);
  assert.equal(queued.status, 200);
  assert.equal((await queued.json()).data.job.status, 'queued');

  await startRunner(t, h);
  assert.equal((await waitForJob(h, first.id, ['succeeded'])).status, 'succeeded');
  assert.equal((await waitForJob(h, second.id, ['succeeded'])).status, 'succeeded');
});

test('multipart intake: a timeout is an ordinary per-child failure and retry runs again', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
      config.limits.maxJobDurationMs = 300;
      config.workers.killGraceMs = 100;
      config.workers.pollMs = 20;
    },
  });
  setEnv(t, { FAKE_INGEST_MODE: 'hang' });
  const { batch, jobs } = await createBatch(h);
  await startRunner(t, h);

  for (const job of jobs) {
    const failed = await waitForJob(h, job.id, ['failed'], { timeout: 20000 });
    assert.equal(failed.error.reason, 'timeout');
  }
  assert.equal((await waitForBatch(h, batch.id, ['failed'])).status, 'failed');

  setEnv(t, { FAKE_INGEST_MODE: 'success' });
  const retried = await jobRetry(h, jobs[0].id);
  assert.equal(retried.status, 200);
  assert.equal((await waitForJob(h, jobs[0].id, ['succeeded'])).status, 'succeeded');
});

test('multipart intake: one part is a plain job and a raw PDF is unchanged', async (t) => {
  const h = await harness(t);
  const single = await postMultipart(h.url, [{ filename: 'solo.pdf', body: PDF }]);
  assert.equal(single.status, 200);
  const singleBody = (await single.json()).data;
  assert.equal(Object.hasOwn(singleBody, 'batch'), false);
  assert.equal(singleBody.job.batchId, null);
  assert.equal(singleBody.job.batchSize, null);
  assert.equal(singleBody.job.options.target, 'solo');

  const raw = await postPdf(h.url);
  assert.equal(raw.status, 200);
  const rawJob = (await raw.json()).data.job;
  assert.equal(rawJob.batchId, null);
  assert.equal(rawJob.batchSize, null);
});

test('multipart intake: single/raw replay isolation and a batch key on a single job', async (t) => {
  const h = await harness(t);
  const batchKey = 'batch-isolation-key';
  const batch = await createBatch(h, { headers: { 'Idempotency-Key': batchKey } });

  // A single upload never replays a batch child.
  const raw = await postPdf(h.url, {
    headers: { 'Idempotency-Key': batchKey },
    body: pdf('% an unrelated raw body\n'),
  });
  assert.equal(raw.status, 200);
  const rawJob = (await raw.json()).data.job;
  assert.equal(rawJob.batchId, null);
  assert.equal(batch.batch.jobIds.includes(rawJob.id), false);

  // The reverse direction is an explicit conflict.
  const singleKey = 'single-owner-key-1';
  const single = await postPdf(h.url, {
    headers: { 'Idempotency-Key': singleKey },
    body: pdf('% owns the key\n'),
  });
  assert.equal(single.status, 200);
  const conflict = await postMultipart(h.url, TWO_FILES, {
    headers: { 'Idempotency-Key': singleKey },
  });
  assert.equal(conflict.status, 409);
  const conflictBody = await conflict.json();
  assert.equal(conflictBody.code, 'nop.err.kms.ingest.conflict');
  assert.equal(conflictBody.errors.reason, 'key-used-by-single-job');
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('multipart intake: an old record without batch fields reads null', async (t) => {
  const legacy = recordFor({ id: 'job_20261221135500_cafe0002' });
  delete legacy.batchId;
  delete legacy.batchSize;
  const h = await harness(t, { seed: (dataRoot) => seedRecord(dataRoot, legacy) });

  const response = await jobGet(h, legacy.id);
  assert.equal(response.status, 200);
  const job = (await response.json()).data.job;
  assert.equal(job.batchId, null);
  assert.equal(job.batchSize, null);
});

test('batch: wait, aggregate and grouped ZIP after both children succeed', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
    },
  });
  await startRunner(t, h);
  const { batch, jobs } = await createBatch(h);

  const waitedResponse = await batchWait(h, batch.id, `&timeout=30`);
  assert.equal(waitedResponse.status, 200);
  const waited = (await waitedResponse.json()).data;
  assert.equal(waited.timedOut, false);
  assert.equal(waited.batch.status, 'succeeded');
  assert.deepEqual(waited.batch.counts, {
    queued: 0,
    running: 0,
    succeeded: 2,
    failed: 0,
    cancelled: 0,
    expired: 0,
    total: 2,
  });
  // Workdirs are asserted only after the children are terminal.
  for (const job of jobs) {
    assert.ok(existsSync(path.join(h.dataRoot, 'jobs', job.id, 'work')));
  }

  const one = (await (await batchGet(h, batch.id)).json()).data.batch;
  assert.equal(one.status, 'succeeded');
  assert.equal(one.id, batch.id);

  const zipPath = path.join(h.root, 'batch.zip');
    const batchManifest = await (await batchGet(h, batch.id)).json();
  const { response, bytes } = await downloadZip(h, zipPath, batchManifest.data.result.value);
  assert.equal(response.headers.get('content-type'), 'application/zip');
  const batchZipName = `batch-${batch.id.slice(-8)}.zip`;
  assert.equal(
    response.headers.get('content-disposition'),
    `attachment; filename="${batchZipName}"; filename*=UTF-8''${encodeURIComponent(batchZipName)}`,
  );
  assert.equal(Number(response.headers.get('content-length')), bytes.length);
  assert.equal(response.headers.get('x-content-sha256'), sha256(bytes));

  const names = await readZipNames(zipPath);
  assert.ok(names.includes('_pipeline/batch-manifest.json'));
  for (const job of jobs) {
    const prefix = `jobs/${job.options.target}-${job.id.slice(-8)}/`;
    assert.ok(names.some((name) => name.startsWith(prefix)), `${prefix} in ${names.join(',')}`);
  }
  const manifest = JSON.parse((await readZipEntry(zipPath, '_pipeline/batch-manifest.json')).toString('utf8'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.batchId, batch.id);
  assert.deepEqual(manifest.totals.jobs, 2);
  assert.equal(manifest.totals.succeeded, 2);
  assert.equal(manifest.totals.failed, 0);
  assert.ok(manifest.totals.files > 0);
  assert.ok(manifest.totals.bytes > 0);
  assert.deepEqual(manifest.inputs.map((entry) => entry.jobId), batch.jobIds.slice().sort());

  await waitFor(async () => (await readdir(h.store.tmpDir)).length === 0, { label: 'batch zip cleanup' });

    const headManifest = await (await batchGet(h, batch.id)).json();
  const head = await fetch(`${h.url}${headManifest.data.result.value}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  const headZipName = `batch-${batch.id.slice(-8)}.zip`;
  assert.equal(
    head.headers.get('content-disposition'),
    `attachment; filename="${headZipName}"; filename*=UTF-8''${encodeURIComponent(headZipName)}`,
  );
  assert.ok(head.headers.get('x-content-sha256'));
  assert.equal(await head.text(), '');
  await waitFor(async () => (await readdir(h.store.tmpDir)).length === 0, { label: 'head cleanup' });
});

test('batch: one failed child makes the aggregate partial and the ZIP keeps the manifest entry', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
    },
  });
  setEnv(t, { FAKE_INGEST_FAIL_NAME: 'a.pdf' });
  await startRunner(t, h);
  const { batch } = await createBatch(h);

  const waited = (await (await batchWait(h, batch.id, `&timeout=30`)).json()).data;
  assert.equal(waited.timedOut, false);
  assert.equal(waited.batch.status, 'partial');
  assert.equal(waited.batch.counts.succeeded, 1);
  assert.equal(waited.batch.counts.failed, 1);

  const zipPath = path.join(h.root, 'partial.zip');
    const bm = await (await batchGet(h, batch.id)).json();
  await downloadZip(h, zipPath, bm.data.result.value);
  const manifest = JSON.parse((await readZipEntry(zipPath, '_pipeline/batch-manifest.json')).toString('utf8'));
  const failed = manifest.inputs.find((entry) => entry.target === 'a');
  const succeeded = manifest.inputs.find((entry) => entry.target === 'b');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorReason, 'pipeline-failed');
  assert.deepEqual(failed.files, []);
  assert.equal(succeeded.status, 'succeeded');
  assert.ok(succeeded.files.length > 0);
  assert.equal(manifest.totals.succeeded, 1);
  assert.equal(manifest.totals.failed, 1);
});

test('batch: wait times out with the latest aggregate', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const { batch } = await createBatch(h);
  const started = Date.now();
  const waited = (await (await batchWait(h, batch.id, `&timeout=1`)).json()).data;
  assert.equal(waited.timedOut, true);
  assert.equal(waited.batch.status, 'queued');
  assert.ok(Date.now() - started >= 900);
});

test('batch: the grouped-ZIP link is absent while a child is active', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const { batch } = await createBatch(h);
  const aggregate = (await (await batchGet(h, batch.id)).json()).data;
  assert.equal(aggregate.result, null, 'no result link while the group is incomplete');
});

test('batch: unknown and invalid ids map on every route', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  for (const suffix of ['', '/wait', '/result']) {
    const invalid = await batchGet(h, 'nope', suffix);
    assert.equal(invalid.status, 400, suffix);
    assert.equal((await invalid.json()).errors.field, 'id', suffix);
    const unknown = await batchGet(h, 'bat_20261221135500_ffffffff', suffix.startsWith('?') ? `&${suffix.slice(1)}` : '');
    assert.equal(unknown.status, 404, suffix);
    assert.equal((await unknown.json()).code, 'nop.err.kms.ingest.not-found', suffix);
  }
});

test('batch: a crash-partial group is 409 conflict on every route', { timeout: 20000 }, async (t) => {
  const record = recordFor({ id: 'job_20261221135500_da000001' });
  record.batchId = SEED_BATCH;
  // One child declares two: the sibling was lost between child writes.
  record.batchSize = 2;
  const h = await harness(t, {
    seed: (dataRoot) => seedRecord(dataRoot, record),
  });
  for (const suffix of ['', '/wait?timeout=1', '/result']) {
    const response = await batchGet(h, SEED_BATCH, suffix.startsWith('?') ? `&${suffix.slice(1)}` : '');
    assert.equal(response.status, 409, suffix);
    const body = await response.json();
    assert.equal(body.code, 'nop.err.kms.ingest.conflict', suffix);
    assert.equal(body.errors.reason, 'incomplete-batch', suffix);
    assert.equal(body.errors.expected, 2, suffix);
    assert.equal(body.errors.actual, 1, suffix);
  }
});

test('batch: the temp ZIP is removed after an aborted download', { timeout: 40000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.pipeline.ingestCli = FAKE_CLI;
    },
  });
  await startRunner(t, h);
  const { batch } = await createBatch(h);
  await waitForBatch(h, batch.id, ['succeeded']);

  const httpManifest = await (await batchGet(h, batch.id)).json();
  await new Promise((resolve, reject) => {
    const request = http.get(`${h.url}${httpManifest.data.result.value}`, (response) => {
      response.once('data', () => {
        response.destroy();
        resolve();
      });
      response.on('error', () => {});
    });
    request.on('error', reject);
  });

  await waitFor(async () => (await readdir(h.store.tmpDir)).length === 0, {
    timeout: 5000,
    label: 'aborted batch zip cleanup',
  });
});

test('batch: manifest finishedAt is a child finish time, never the expiry updatedAt', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const batchId = 'bat_20261221135500_ee000001';
  const first = createJobRecord({
    id: 'job_20261221135500_ee000001',
    at: AT,
    input: { filename: 'a.pdf', size: PDF.length, sha256: sha256(PDF) },
    options: { until: 'S6', profile: 'default', target: 'a', priority: 0 },
    retentionMs: RETENTION,
    maxAttempts: 3,
    batchId,
    batchSize: 2,
  });
  const second = {
    ...createJobRecord({
      id: 'job_20261221135500_ee000002',
      at: AT,
      input: { filename: 'b.pdf', size: PDF.length, sha256: sha256(PDF) },
      options: { until: 'S6', profile: 'default', target: 'b', priority: 0 },
      retentionMs: RETENTION,
      maxAttempts: 3,
      batchId,
      batchSize: 2,
    }),
    expiresAt: new Date(AT + RETENTION + 60000).toISOString(),
  };
  const staged = [path.join(h.store.tmpDir, 'ee1.pdf'), path.join(h.store.tmpDir, 'ee2.pdf')];
  for (const stagedPath of staged) await writeFile(stagedPath, '%PDF-1.4 seed');
  await h.store.createBatch({ records: [first, second], stagedInputs: staged, maxActive: 100 });

  await h.store.requestCancel(second.id, { actor: 'api', at: AT + 3000 });
  const claimed = await h.store.claimNext({ at: AT + 1000, totalStages: 8 });
  assert.equal(claimed.id, first.id);
  await h.store.finish(first.id, {
    status: 'succeeded',
    at: AT + 2000,
    exitCode: 0,
    result: {
      workdir: 'a',
      zip: { size: 10, sha256: 'b'.repeat(64), filename: 'a-ee000001.zip' },
      files: { count: 1, bytes: 5 },
      published: null,
    },
  });
  await mkdir(path.join(h.dataRoot, 'jobs', first.id, 'work', 'a'), { recursive: true });
  await writeFile(
    path.join(h.dataRoot, 'jobs', first.id, 'work', 'a', 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\n',
  );

  h.now.advance(RETENTION + 120000);
  const expiredAt = h.now();
  const expired = await h.store.expire(second.id, { at: expiredAt });
  assert.equal(expired.record.status, 'expired');
  assert.equal(expired.record.updatedAt, new Date(expiredAt).toISOString());
  assert.notEqual(expired.record.finishedAt, expired.record.updatedAt);

  const response = await (async () => { const m = await (await batchGet(h, batchId)).json(); return downloadValue(h, m.data.result.value); })();
  assert.equal(response.status, 200);
  const zipPath = path.join(h.root, 'expired-child.zip');
  await writeFile(zipPath, Buffer.from(await response.arrayBuffer()));
  const manifest = JSON.parse(
    (await readZipEntry(zipPath, '_pipeline/batch-manifest.json')).toString('utf8'),
  );
  const finishedFirst = await h.store.get(first.id);
  const expectedFinishedAt = [finishedFirst.finishedAt, expired.record.finishedAt].sort().at(-1);
  assert.equal(manifest.finishedAt, expectedFinishedAt);
  assert.notEqual(manifest.finishedAt, expired.record.updatedAt);
  assert.equal(manifest.totals.succeeded, 1);
  assert.equal(manifest.totals.failed, 1);
});

// M3-WI9: the event trail route (NDJSON snapshot and SSE follow).

function fakeSseResponse() {
  const chunks = [];
  let closeHandler = null;
  return {
    status: null,
    headers: null,
    ended: false,
    writeHeadCalls: 0,
    writeHead(status, headers) {
      this.writeHeadCalls += 1;
      this.status = status;
      this.headers = headers;
    },
    write(chunk) {
      chunks.push(String(chunk));
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(String(chunk));
      this.ended = true;
    },
    on(event, handler) {
      if (event === 'close') closeHandler = handler;
    },
    off() {},
    close() {
      closeHandler?.();
    },
    text() {
      return chunks.join('');
    },
  };
}

test('events: NDJSON starts at seq 0 and since is exclusive', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const job = (await upload(h)).body.data.job;
  const paths = await h.store.jobPaths(await h.store.get(job.id));
  await appendFile(
    paths.eventPath,
    `${JSON.stringify({ seq: 1, ts: new Date(AT + 1).toISOString(), type: 'job.started', jobId: job.id, data: {} })}\n`,
  );

  const response = await jobEvents(h, job.id, ``);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/x-ndjson/);
  const all = (await response.text())
    .trim()
    .split('\n')
    .map((entry) => JSON.parse(entry));
  assert.deepEqual(all.map((entry) => entry.seq), [0, 1]);
  assert.equal(all[0].type, 'job.created');
  assert.equal(all[0].jobId, job.id);

  const filtered = (await (await jobEvents(h, job.id, `?since=0`)).text())
    .trim()
    .split('\n')
    .map((entry) => JSON.parse(entry));
  assert.deepEqual(filtered.map((entry) => entry.seq), [1]);
});

test('events: follow sends new events and ends on a terminal event', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.events.followPollMs = 50;
    },
  });
  const job = (await upload(h)).body.data.job;
  const paths = await h.store.jobPaths(await h.store.get(job.id));

  const pending = jobEvents(h, job.id, `?follow=1`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  await appendFile(
    paths.eventPath,
    `${JSON.stringify({ seq: 1, ts: new Date(AT + 1).toISOString(), type: 'job.started', jobId: job.id, data: { attempt: 1 } })}\n` +
      `${JSON.stringify({ seq: 2, ts: new Date(AT + 2).toISOString(), type: 'job.succeeded', jobId: job.id, data: { exitCode: 0 } })}\n`,
  );

  const response = await pending;
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(response.headers.get('cache-control'), 'no-cache');
  const text = await response.text();
  assert.ok(text.includes('id: 0\nevent: job.created\n'));
  assert.ok(text.includes('id: 1\nevent: job.started\n'));
  assert.ok(text.includes('id: 2\nevent: job.succeeded\n'));
  assert.ok(text.endsWith(SSE_END_FRAME));
});

test('events: an already-terminal job with since past every event ends immediately', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const job = (await upload(h)).body.data.job;
  await jobCancel(h, job.id);

  const response = await jobEvents(h, job.id, `?follow=1&since=1`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), SSE_END_FRAME);
});

test('events: injected now/sleep reaches the heartbeat and timeout frames', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.events.followPollMs = 100;
      config.events.heartbeatMs = 100;
      config.events.maxFollowMs = 1000;
    },
  });
  h.runner.pause();
  const job = (await upload(h)).body.data.job;

  const res = fakeSseResponse();
  let fakeNow = 0;
  const sleeps = [];
  const sleep = async (ms) => {
    sleeps.push(ms);
    fakeNow += ms;
  };
  await h.jobs.getJobEvents({
    req: { method: 'GET' },
    res,
    params: { id: job.id },
    query: { since: '0', follow: '1' },
    requestId: 'req_events_clock',
    sleep,
    now: () => fakeNow,
  });

  const text = res.text();
  assert.ok(text.includes(SSE_HEARTBEAT_FRAME), 'heartbeat frame');
  assert.ok(text.endsWith(SSE_TIMEOUT_FRAME), 'timeout frame');
  assert.equal(res.ended, true);
  assert.deepEqual(sleeps, Array.from({ length: 10 }, () => 100));
});

test('events: after a client abort no further sleep happens and the handler settles', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.events.followPollMs = 100;
      config.events.heartbeatMs = 100;
      config.events.maxFollowMs = 1000;
    },
  });
  h.runner.pause();
  const job = (await upload(h)).body.data.job;

  const res = fakeSseResponse();
  let sleeps = 0;
  const sleep = async () => {
    sleeps += 1;
    if (sleeps === 3) res.close();
  };
  await h.jobs.getJobEvents({
    req: { method: 'GET' },
    res,
    params: { id: job.id },
    query: { since: '0', follow: '1' },
    requestId: 'req_events_abort',
    sleep,
    now: () => sleeps * 100,
  });

  assert.equal(sleeps, 3);
  assert.equal(res.ended, false);
});

test('events: HEAD returns the GET headers and no body for both modes', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const job = (await upload(h)).body.data.job;

  const ndjson = await fetch(`${h.url}/r/NopKmsIngestApi__jobEvents?jobId=${job.id}`, { method: 'HEAD' });
  assert.equal(ndjson.status, 200);
  assert.match(ndjson.headers.get('content-type'), /^application\/x-ndjson/);
  assert.equal(await ndjson.text(), '');

  const sse = await fetch(`${h.url}/r/NopKmsIngestApi__jobEvents?jobId=${job.id}&follow=1`, { method: 'HEAD' });
  assert.equal(sse.status, 200);
  assert.match(sse.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(sse.headers.get('cache-control'), 'no-cache');
  assert.equal(sse.headers.get('content-length'), '0');
  assert.equal(await sse.text(), '');
});

test('events: a read error after the headers ends the stream without a second error', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const job = (await upload(h)).body.data.job;
  const paths = await h.store.jobPaths(await h.store.get(job.id));
  await rm(paths.eventPath);
  await mkdir(paths.eventPath);

  const res = fakeSseResponse();
  await h.jobs.getJobEvents({
    req: { method: 'GET' },
    res,
    params: { id: job.id },
    query: { follow: '1' },
    requestId: 'req_events_error',
  });

  assert.equal(res.writeHeadCalls, 1);
  assert.equal(res.status, 200);
  assert.equal(res.ended, true);
});

test('events: invalid id/since/follow are 400, unknown job 404, no events file 200 empty', { timeout: 20000 }, async (t) => {
  const seeded = 'job_20261221000000_aaaaaaaa';
  const h = await harness(t, {
    seed: async (dataRoot) => {
      await seedRecord(dataRoot, recordFor({ id: seeded }));
    },
  });
  const job = (await upload(h)).body.data.job;

  const invalidId = await jobEvents(h, 'nope');
  assert.equal(invalidId.status, 400);
  assert.equal((await invalidId.json()).errors.field, 'id');

  for (const query of ['since=-2', 'since=abc', 'since=1.5', 'follow=2', 'follow=true']) {
    const response = await jobEvents(h, job.id, `?${query}`);
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).code, 'nop.err.kms.ingest.invalid-parameter', query);
  }

  const absent = await jobEvents(h, 'job_20261221135500_eeeeeeee');
  assert.equal(absent.status, 404);

  const empty = await jobEvents(h, seeded, ``);
  assert.equal(empty.status, 200);
  assert.equal(await empty.text(), '');
});

test('events: the route projects into capabilities and OpenAPI', async (t) => {
  const h = await harness(t);
  const capabilities = buildCapabilities({ registry: h.routes, config: h.config, version: VERSION });
  assert.ok(capabilities.contentTypes.response.includes('application/x-ndjson'));
  assert.ok(capabilities.contentTypes.response.includes('text/event-stream'));

  const openapi = buildOpenApi({ registry: h.routes, config: h.config, version: VERSION });
  const route = openapi.paths['/r/NopKmsIngestApi__jobEvents'].get;
  assert.equal(route.operationId, 'jobEvents');
  assert.ok(route.summary);
  assert.deepEqual(
    route.parameters.map((parameter) => `${parameter.in}:${parameter.name}`),
    ['query:jobId', 'query:since', 'query:follow'],
  );
  assert.deepEqual(Object.keys(route.responses['200'].content).sort(), [
    'application/x-ndjson',
    'text/event-stream',
  ]);
  assert.ok(route.responses['400']);
  assert.ok(route.responses['404']);
});


// M3-WI9: callback intake and the public callback summary.

const callbackConfig = (config) => {
  config.callbacks.enabled = true;
  config.callbacks.allowedHosts = ['127.0.0.1', 'example.com:8443'];
};

test('callback intake: query and header are accepted, stored and summarized', { timeout: 20000 }, async (t) => {
  const h = await harness(t, { configPatch: callbackConfig });

  const viaQuery = await (
    await postPdf(h.url, { query: `?callbackUrl=${encodeURIComponent('http://127.0.0.1/hook')}` })
  ).json();
  const queryJob = viaQuery.data.job;
  assert.deepEqual(queryJob.callback, { status: 'pending', attempts: 0, deliveredAt: null });
  const queryRecord = await h.store.get(queryJob.id);
  assert.equal(queryRecord.callback.url, 'http://127.0.0.1/hook');
  assert.match(queryRecord.callback.deliveryId, /^dlv_\d{14}_[a-f0-9]{8}$/);
  assert.equal(queryRecord.callback.nextAt, null);

  const viaHeader = await (
    await postPdf(h.url, {
      body: pdf('% header\n'),
      headers: { 'x-callback-url': 'http://example.com:8443/header' },
    })
  ).json();
  const headerJob = viaHeader.data.job;
  assert.equal((await h.store.get(headerJob.id)).callback.url, 'http://example.com:8443/header');

  // The query wins over the header.
  const both = await (
    await postPdf(h.url, {
      body: pdf('% both\n'),
      headers: { 'x-callback-url': 'http://example.com:8443/header' },
      query: `?callbackUrl=${encodeURIComponent('http://127.0.0.1/query')}`,
    })
  ).json();
  assert.equal((await h.store.get(both.data.job.id)).callback.url, 'http://127.0.0.1/query');
});

test('callback intake: disabled, disallowed host and invalid URL are 400 before the body', { timeout: 20000 }, async (t) => {
  const disabled = await harness(t);
  const refused = await postPdf(disabled.url, { query: '?callbackUrl=http%3A%2F%2F127.0.0.1%2Fhook' });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).errors.field, 'callbackUrl');

  const h = await harness(t, { configPatch: callbackConfig });
  for (const bad of [
    'http://127.0.0.1:9999/hook',
    'http://evil.example/hook',
    'not-a-url',
    'ftp://127.0.0.1/hook',
    'http://user:pass@127.0.0.1/hook',
    `http://127.0.0.1/${'a'.repeat(2048)}`,
  ]) {
    const response = await postPdf(h.url, { query: `?callbackUrl=${encodeURIComponent(bad)}` });
    assert.equal(response.status, 400, bad);
    const body = await response.json();
    assert.equal(body.code, 'nop.err.kms.ingest.invalid-parameter', bad);
    assert.equal(body.errors.field, 'callbackUrl', bad);
  }

  const unknown = await postPdf(h.url, { query: '?bogus=1' });
  assert.equal(unknown.status, 400);
  assert.deepEqual((await unknown.json()).errors.allowed, [
    'until',
    'profile',
    'target',
    'priority',
    'filename',
    'callbackUrl',
    'bizObjName',
    'fieldName',
  ]);
});

test('callback intake: a batch applies the callback to every child with its own delivery id', { timeout: 20000 }, async (t) => {
  const h = await harness(t, { configPatch: callbackConfig });
  const response = await postMultipart(h.url, TWO_FILES, {
    query: `?callbackUrl=${encodeURIComponent('http://127.0.0.1/batch-hook')}`,
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.jobs.length, 2);
  const deliveryIds = new Set();
  for (const job of body.data.jobs) {
    assert.deepEqual(job.callback, { status: 'pending', attempts: 0, deliveredAt: null });
    const record = await h.store.get(job.id);
    assert.equal(record.callback.url, 'http://127.0.0.1/batch-hook');
    deliveryIds.add(record.callback.deliveryId);
  }
  assert.equal(deliveryIds.size, 2);
});

test('callback resource: the summary is always present and hides the URL and delivery state', { timeout: 20000 }, async (t) => {
  const h = await harness(t, { configPatch: callbackConfig });
  const job = (await (await postPdf(h.url)).json()).data.job;
  assert.equal(job.callback, null);
  assert.equal(Object.hasOwn(job, 'callback'), true);

  const record = await h.store.get(job.id);
  assert.equal(record.callback, null);

  const withCallback = await (
    await postPdf(h.url, {
      body: pdf('% callback\n'),
      query: `?callbackUrl=${encodeURIComponent('http://127.0.0.1/hook')}`,
    })
  ).json();
  const callbackJob = withCallback.data.job;
  assert.deepEqual(Object.keys(callbackJob.callback).sort(), ['attempts', 'deliveredAt', 'status']);
  for (const hidden of ['url', 'deliveryId', 'lastError', 'nextAt']) {
    assert.equal(Object.hasOwn(callbackJob.callback, hidden), false, hidden);
    assert.equal(JSON.stringify(callbackJob).includes('127.0.0.1/hook'), false, hidden);
  }

  await h.store.update(callbackJob.id, (draft) => ({
    ...draft,
    callback: {
      ...draft.callback,
      status: 'delivered',
      attempts: 1,
      deliveredAt: new Date(AT + 1000).toISOString(),
      nextAt: null,
    },
  }));
  const fetched = (await (await jobGet(h, callbackJob.id)).json()).data.job;
  assert.deepEqual(fetched.callback, {
    status: 'delivered',
    attempts: 1,
    deliveredAt: new Date(AT + 1000).toISOString(),
  });
});

test('callback intake: a re-upload with a different callbackUrl replays the original unchanged', { timeout: 20000 }, async (t) => {
  const h = await harness(t, { configPatch: callbackConfig });
  const first = await postPdf(h.url, {
    query: `?callbackUrl=${encodeURIComponent('http://127.0.0.1/first')}`,
  });
  const original = (await first.json()).data.job;
  const before = await h.store.get(original.id);

  const replay = await postPdf(h.url, {
    query: `?callbackUrl=${encodeURIComponent('http://127.0.0.1/second')}`,
  });
  assert.equal(replay.status, 200);
  const replayed = (await replay.json()).data.job;
  assert.equal(replayed.id, original.id);

  const after = await h.store.get(original.id);
  assert.deepEqual(after.callback, before.callback);
  assert.equal(after.callback.url, 'http://127.0.0.1/first');
});

// M3-WI9: the dead-letter route.

test('deadletter: failed and cancelled jobs appear oldest-first and others do not', { timeout: 20000 }, async (t) => {
  const h = await harness(t);

  const failed = (await upload(h)).body.data.job;
  await h.store.claimNext({ at: h.now(), totalStages: 8 });
  await h.store.finish(failed.id, {
    status: 'failed',
    at: h.now(),
    exitCode: 1,
    error: { reason: 'pipeline-failed', message: 'boom', exitCode: 1 },
  });

  const cancelled = (await upload(h)).body.data.job;
  await jobCancel(h, cancelled.id);

  const queued = (await upload(h)).body.data.job;
  const succeeded = (await upload(h)).body.data.job;
  await h.store.claimNext({ at: h.now(), totalStages: 8 });
  await h.store.finish(succeeded.id, {
    status: 'succeeded',
    at: h.now(),
    exitCode: 0,
    result: {
      workdir: 'upload',
      zip: { size: 10, sha256: 'b'.repeat(64), filename: `upload-${succeeded.id.slice(-8)}.zip` },
      files: { count: 1, bytes: 5 },
      published: null,
    },
  });
  await h.store.expire(succeeded.id, { at: Date.parse(succeeded.expiresAt) });

  const response = await deadLetter(h);
  assert.equal(response.status, 200);
  const body = (await response.json()).data;
  assert.deepEqual(
    body.items.map((entry) => entry.job.id),
    [failed.id, cancelled.id],
  );
  assert.equal(body.total, 2);
  assert.equal(body.nextCursor, null);
  assert.equal(body.items[0].errorReason, 'pipeline-failed');
  assert.equal(body.items[0].retryable, true);
  assert.equal(body.items[1].errorReason, 'cancelled');
  assert.equal(body.items.some((entry) => entry.job.id === queued.id), false);
  assert.equal(body.items.some((entry) => entry.job.id === succeeded.id), false);

  // Exhausted attempts are not retryable.
  await h.store.update(failed.id, (draft) => ({ ...draft, attempts: draft.maxAttempts }));
  const exhausted = (await (await deadLetter(h)).json()).data;
  assert.equal(exhausted.items[0].retryable, false);
});

test('deadletter: limit, cursor and query validation', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  for (let index = 0; index < 3; index += 1) {
    const job = (await upload(h, { body: pdf(`% dead ${index}\n`) })).body.data.job;
    await jobCancel(h, job.id);
  }

  const first = (await (await deadLetter(h, '?limit=2')).json()).data;
  assert.equal(first.items.length, 2);
  assert.equal(first.total, 3);
  assert.equal(typeof first.nextCursor, 'string');

  const second = (
    await (await deadLetter(h, `?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`)).json()
  ).data;
  assert.equal(second.items.length, 1);
  assert.equal(second.total, 3, 'total is every match, not the remainder');
  assert.equal(second.nextCursor, null);

  const malformed = await deadLetter(h, '?cursor=nope');
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).errors.field, 'cursor');

  const badLimit = await deadLetter(h, '?limit=0');
  assert.equal(badLimit.status, 400);
  assert.equal((await badLimit.json()).errors.field, 'limit');

  const unknown = await deadLetter(h, '?bogus=1');
  assert.equal(unknown.status, 400);
  assert.deepEqual((await unknown.json()).errors.allowed, ['limit', 'cursor', '@selection']);
});

// --- M3-WI10: the admin publication route -----------------------------------

async function makeSucceededJob(h, { target = 'manual', body = PDF } = {}) {
  const job = (await upload(h, { body, headers: { 'x-filename': `${target}.pdf` } })).body.data.job;
  await h.store.claimNext({ at: h.now(), totalStages: 8 });
  const paths = await h.store.jobPaths(await h.store.get(job.id));
  await mkdir(path.join(paths.outputRoot, target), { recursive: true });
  await writeFile(path.join(paths.outputRoot, target, 'state.yaml'), 'pipeline: analyzed-pipeline-v1\n');
  await writeFile(path.join(paths.outputRoot, target, 'chapter.md'), '# chapter\n');
  return h.store.finish(job.id, {
    status: 'succeeded',
    at: h.now(),
    exitCode: 0,
    result: {
      workdir: target,
      zip: { size: 10, sha256: 'b'.repeat(64), filename: `${target}-${job.id.slice(-8)}.zip` },
      files: { count: 2, bytes: 20 },
      published: null,
    },
  });
}

async function postPublish(h, id) {
  const response = await jobPublish(h, id);
  return { response, body: await response.json() };
}

test('publish route: a succeeded job publishes; the path-free result is projected', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.publish.enabled = true;
    },
  });
  const record = await makeSucceededJob(h);

  const { response, body } = await postPublish(h, record.id);
  assert.equal(response.status, 200);
  const job = body.data.job;
  assert.equal(job.status, 'succeeded');
  assert.equal(job.result.published.status, 'succeeded');
  assert.equal(job.result.published.target, 'manual');
  assert.deepEqual(job.result.published.index, {
    status: 'skipped',
    exitCode: null,
    durationMs: 0,
    error: null,
  });
  assert.equal(JSON.stringify(job).includes(h.root), false);
  assert.equal(existsSync(path.join(h.root, 'analyzed', 'manual', 'state.yaml')), true);

  // With the index handoff disabled a repeated publish has nothing to repair.
  const again = await postPublish(h, record.id);
  assert.equal(again.response.status, 409);
  assert.equal(again.body.errors.reason, 'index-disabled');
});

test('publish route: a second publish after a successful index is already-published', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.publish.enabled = true;
      config.publish.index = {
        ...config.publish.index,
        enabled: true,
        command: [process.execPath, '-e', 'process.exit(0)'],
      };
    },
  });
  const record = await makeSucceededJob(h);

  const first = await postPublish(h, record.id);
  assert.equal(first.response.status, 200);
  assert.equal(first.body.data.job.result.published.index.status, 'succeeded');

  const second = await postPublish(h, record.id);
  assert.equal(second.response.status, 409);
  assert.equal(second.body.errors.reason, 'already-published');
  assert.equal((await h.store.get(record.id)).result.published.status, 'succeeded');
});

test('publish route: a failed index is repaired index-only, without a second copy', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.publish.enabled = true;
    },
  });
  const control = path.join(h.root, 'index-control');
  const calls = path.join(h.root, 'index-calls');
  const stub = path.join(h.root, 'index-stub.mjs');
  await writeFile(control, 'fail');
  await writeFile(
    stub,
    [
      "import { appendFileSync, readFileSync } from 'node:fs';",
      `appendFileSync(${JSON.stringify(calls)}, 'call\\n');`,
      `process.exit(readFileSync(${JSON.stringify(control)}, 'utf8').trim() === 'fail' ? 3 : 0);`,
      '',
    ].join('\n'),
  );
  h.config.publish.index = {
    ...h.config.publish.index,
    enabled: true,
    command: [process.execPath, stub],
  };

  const record = await makeSucceededJob(h);
  const first = await postPublish(h, record.id);
  assert.equal(first.response.status, 200);
  const firstPublished = first.body.data.job.result.published;
  assert.equal(firstPublished.status, 'succeeded');
  assert.equal(firstPublished.index.status, 'failed');
  assert.equal(firstPublished.index.exitCode, 3);

  await writeFile(control, 'ok');
  const second = await postPublish(h, record.id);
  assert.equal(second.response.status, 200);
  const secondPublished = second.body.data.job.result.published;
  assert.equal(secondPublished.status, 'succeeded');
  assert.equal(secondPublished.target, firstPublished.target);
  assert.equal(secondPublished.at, firstPublished.at, 'no second copy: the publication instant is unchanged');
  assert.equal(secondPublished.index.status, 'succeeded');

  const callLines = (await readFile(calls, 'utf8')).trim().split('\n');
  assert.equal(callLines.length, 2, 'the stub ran once per publication, the copy only once');
});

test('publish route: two concurrent requests give one 200 and one 409', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.publish.enabled = true;
      config.publish.index = {
        ...config.publish.index,
        enabled: true,
        command: [process.execPath, '-e', 'process.exit(0)'],
      };
    },
  });
  const record = await makeSucceededJob(h);

  const [a, b] = await Promise.all([postPublish(h, record.id), postPublish(h, record.id)]);
  assert.deepEqual([a.response.status, b.response.status].sort(), [200, 409]);
  const recordAfter = await h.store.get(record.id);
  assert.equal(recordAfter.result.published.status, 'succeeded');
  assert.equal(recordAfter.result.published.index.status, 'succeeded');
});

test('publish route: a non-succeeded job is 409, unknown 404, malformed 400', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.publish.enabled = true;
    },
  });
  const queued = (await upload(h)).body.data.job;
  const conflict = await postPublish(h, queued.id);
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.body.errors.reason, 'job-not-succeeded');
  assert.equal((await postPublish(h, 'job_20261221135500_00000000')).response.status, 404);
  assert.equal((await postPublish(h, 'not-an-id')).response.status, 400);
});

test('publish route: publication disabled is an explicit 409', { timeout: 20000 }, async (t) => {
  const h = await harness(t);
  const record = await makeSucceededJob(h);
  const { response, body } = await postPublish(h, record.id);
  assert.equal(response.status, 409);
  assert.equal(body.errors.reason, 'publication-disabled');
  assert.equal((await h.store.get(record.id)).result.published, null);
});

test('publish route: the publication format is projected, with a pdf default for old records', { timeout: 20000 }, async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.publish.enabled = true;
    },
  });
  const record = await makeSucceededJob(h);
  const published = (await postPublish(h, record.id)).body.data.job.result.published;
  assert.equal(published.format, 'pdf');

  // Both record shapes validate: the field is additive and optional on disk.
  const stored = await h.store.get(record.id);
  assert.doesNotThrow(() => validateJobRecord(stored));
  const legacy = structuredClone(stored);
  delete legacy.result.published.format;
  assert.doesNotThrow(() => validateJobRecord(legacy));
  assert.equal(h.jobs.toJobResource(legacy).result.published.format, 'pdf');

  const docx = structuredClone(stored);
  docx.result.published.format = 'docx';
  assert.doesNotThrow(() => validateJobRecord(docx));
  assert.equal(h.jobs.toJobResource(docx).result.published.format, 'docx');
  assert.throws(() =>
    validateJobRecord({
      ...docx,
      result: { ...docx.result, published: { ...docx.result.published, format: 'html' } },
    }),
  );
});

// ---------------------------------------------------------------------------
// M1-WI10: multi-format intake contract
// ---------------------------------------------------------------------------

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('fake docx body')]);

function postRaw(url, { body, contentType, filename, query = '' }) {
  const headers = { 'content-type': contentType };
  if (filename !== undefined) headers['x-filename'] = filename;
  return fetch(`${url}/f/upload${query}`, { method: 'POST', headers, body });
}

test('a non-PDF job carries its format from intake to the job resource', async (t) => {
  const h = await harness(t);
  const response = await postRaw(h.url, {
    body: DOCX,
    contentType: DOCX_TYPE,
    filename: 'report.docx',
  });
  assert.equal(response.status, 200);
  const job = (await response.json()).data.job;
  assert.equal(job.input.filename, 'report.docx');
  assert.equal(job.input.contentType, DOCX_TYPE);
  assert.equal(job.input.format, 'docx');
  assert.equal(job.input.detectedBy, 'content-type+extension');
  assert.equal(job.options.target, 'report');

  const fetched = (await (await jobGet(h, job.id)).json()).data.job;
  assert.deepEqual(fetched.input, job.input);
  const record = await h.store.get(job.id);
  assert.equal(record.input.format, 'docx');
  assert.equal(record.input.detectedBy, 'content-type+extension');
});

test('a multipart part carries its own format and canonical content type', async (t) => {
  const h = await harness(t);
  const response = await postMultipart(h.url, [
    { filename: 'notes.docx', contentType: DOCX_TYPE, body: DOCX },
  ]);
  assert.equal(response.status, 200);
  const job = (await response.json()).data.job;
  assert.equal(job.input.filename, 'notes.docx');
  assert.equal(job.input.format, 'docx');
  assert.equal(job.input.contentType, DOCX_TYPE);
  assert.equal(job.options.target, 'notes');
});

test('a mixed docx+pdf multipart upload is one grouped batch', async (t) => {
  const h = await harness(t);
  const response = await postMultipart(h.url, [
    { filename: 'report.docx', contentType: DOCX_TYPE, body: DOCX },
    { filename: 'manual.pdf', body: PDF },
  ]);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.batch.batchSize, 2);
  assert.deepEqual(
    body.data.jobs.map((job) => job.input.format).sort(),
    ['docx', 'pdf'],
  );
  const aggregate = (await (await batchGet(h, body.data.batch.id)).json()).data.batch;
  assert.equal(aggregate.counts.total, 2);
  assert.equal(aggregate.status, 'queued');
});

test('a multipart filename override that disagrees with the part is invalid-format', async (t) => {
  const h = await harness(t);
  const response = await postMultipart(
    h.url,
    [{ filename: 'notes.docx', contentType: DOCX_TYPE, body: DOCX }],
    { headers: { 'X-Filename': 'notes.pdf' } },
  );
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.code, 'nop.err.kms.ingest.invalid-format');
  assert.equal(body.errors.reason, 'ambiguous-format');
  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), []);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('a registered extension is case-insensitive in the job record', async (t) => {
  const h = await harness(t);
  const response = await postPdf(h.url, { headers: { 'X-Filename': 'report.PDF' } });
  assert.equal(response.status, 200);
  const job = (await response.json()).data.job;
  assert.equal(job.input.filename, 'report.PDF');
  assert.equal(job.input.format, 'pdf');
  assert.equal(job.options.target, 'report');
});

test('an old record without format fields reads the PDF defaults', async (t) => {
  const legacy = recordFor({ id: 'job_20261221135500_cafe0003' });
  delete legacy.input.format;
  delete legacy.input.detectedBy;
  const h = await harness(t, { seed: (dataRoot) => seedRecord(dataRoot, legacy) });

  const job = (await (await jobGet(h, legacy.id)).json()).data.job;
  assert.equal(job.input.format, 'pdf');
  assert.equal(job.input.detectedBy, 'content-type+extension');
  assert.equal((await h.store.get(legacy.id)).input.format, undefined);
});

test('validateJobRecord accepts every registered pair and rejects unsafe input', () => {
  const base = recordFor({ id: 'job_20261221135500_cafe0004' });
  for (const entry of FORMATS) {
    const record = {
      ...base,
      input: {
        ...base.input,
        filename: `report${extensionFor(entry.format)}`,
        contentType: entry.contentTypes[0],
        format: entry.format,
        detectedBy: 'content-type+extension',
      },
    };
    assert.doesNotThrow(() => validateJobRecord(record), entry.format);
  }
  assert.doesNotThrow(() =>
    validateJobRecord({ ...base, input: { ...base.input, filename: 'report.PDF' } }),
  );

  const bad = [
    { filename: '../report.pdf' },
    { filename: 'a\u0000b.pdf' },
    { filename: `${'a'.repeat(181)}.pdf` },
    { format: 'html' },
    { contentType: 'text/html' },
    { filename: 'report.docx' },
    { detectedBy: 'guess' },
  ];
  for (const patch of bad) {
    assert.throws(
      () => validateJobRecord({ ...base, input: { ...base.input, ...patch } }),
      undefined,
      JSON.stringify(patch),
    );
  }
});

test('route-level refusals: invalid-format is 400, html stays 415, no job or temp file', async (t) => {
  const h = await harness(t);

  const mismatch = await postRaw(h.url, {
    body: PDF,
    contentType: DOCX_TYPE,
    filename: 'report.docx',
  });
  assert.equal(mismatch.status, 400);
  const mismatchBody = await mismatch.json();
  assert.equal(mismatchBody.code, 'nop.err.kms.ingest.invalid-format');
  assert.equal(mismatchBody.errors.reason, 'magic-mismatch');

  const ambiguous = await postRaw(h.url, {
    body: PDF,
    contentType: 'application/pdf',
    filename: 'report.docx',
  });
  assert.equal(ambiguous.status, 400);
  assert.equal((await ambiguous.json()).errors.reason, 'ambiguous-format');

  const html = await postRaw(h.url, {
    body: Buffer.from('<html></html>'),
    contentType: 'text/html',
    filename: 'page.html',
  });
  assert.equal(html.status, 415);
  assert.equal((await html.json()).code, 'nop.err.kms.ingest.invalid-content-type');

  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), []);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});
