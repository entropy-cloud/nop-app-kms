// tests/jobs-api.test.mjs — the four WI2 job routes over real HTTP: upload,
// idempotent creation, list paging/filtering, read, queued cancel, discovery
// projections and health counts. In-process startServer on port 0, temp data root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildCapabilities } from '../src/capabilities.mjs';
import { loadConfig } from '../src/config.mjs';
import { AUTH_SCOPES } from '../src/contract.mjs';
import { probeHealth } from '../src/health.mjs';
import { createJobRecord, idempotencyKeyHash, normalizeTarget, withStatus } from '../src/job.mjs';
import { createJobsService } from '../src/jobs.mjs';
import { startServer } from '../src/lifecycle.mjs';
import { buildOpenApi } from '../src/openapi.mjs';
import { buildRoutes } from '../src/routes.mjs';
import { JobStore } from '../src/store.mjs';
import { VERSION } from '../src/version.mjs';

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
  return () => {
    value += 1;
    return value;
  };
}

async function harness(t, { configPatch, seed, log = noopLog } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-jobs-api-'));
  const dataRoot = path.join(root, 'data');
  const stubCli = path.join(root, 'ingest-stub.mjs');
  await writeFile(stubCli, '// stub ingest CLI\n');

  const { config } = loadConfig({ env: {} });
  config.storage.dataRoot = dataRoot;
  config.pipeline.ingestCli = stubCli;
  config.limits.minFreeBytes = 0;
  config.server.port = 0;
  configPatch?.(config);

  if (seed) await seed(dataRoot);

  const now = tickingClock();
  const store = await JobStore.open({ dataRoot, now, log });
  const jobs = createJobsService({ store, config, log, now });
  const startedAt = now();
  const health = () => probeHealth({ config, startedAt, now, summary: () => store.summary() });
  const routes = buildRoutes({ config, health, jobs, now });
  const running = await startServer({ config, log: noopLog, now, routes });

  t.after(async () => {
    await running.close();
    await store.close();
    await rm(root, { recursive: true, force: true });
  });

  return { root, dataRoot, stubCli, config, store, jobs, routes, url: running.url };
}

async function postPdf(url, { body = PDF, headers = {}, query = '' } = {}) {
  return fetch(`${url}/v1/jobs${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf', ...headers },
    body,
  });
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

test('POST /v1/jobs creates a 202 job with Location and GET serves the same resource', async (t) => {
  const h = await harness(t);
  const response = await postPdf(h.url);
  assert.equal(response.status, 202);
  assert.equal(response.headers.get('idempotent-replayed'), null);
  const body = await response.json();
  assert.equal(body.ok, true);
  const job = body.data.job;

  assert.equal(response.headers.get('location'), `/v1/jobs/${job.id}`);
  assert.equal(job.status, 'queued');
  assert.equal(job.input.filename, 'upload.pdf');
  assert.equal(job.input.contentType, 'application/pdf');
  assert.equal(job.input.size, PDF.length);
  assert.equal(job.input.sha256, sha256(PDF));
  assert.deepEqual(job.options, { until: 'S6', profile: 'default', target: 'upload', priority: 0 });
  assert.equal(job.attempts, 0);
  assert.equal(job.maxAttempts, 3);
  assert.equal(job.expiresAt, new Date(Date.parse(job.createdAt) + RETENTION).toISOString());
  assert.deepEqual(job.links, { self: `/v1/jobs/${job.id}`, cancel: `/v1/jobs/${job.id}` });

  const fetched = await fetch(`${h.url}/v1/jobs/${job.id}`);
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

test('GET /v1/jobs pages, filters and projects; bad paging input is 400', async (t) => {
  const h = await harness(t);
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await postPdf(h.url, { body: pdf(`% item ${index}\n`) })).status, 202);
  }

  const firstResponse = await fetch(`${h.url}/v1/jobs?limit=2`);
  assert.equal(firstResponse.status, 200);
  const first = (await firstResponse.json()).data;
  assert.equal(first.total, 3);
  assert.equal(first.items.length, 2);
  assert.equal(typeof first.nextCursor, 'string');
  assert.ok(first.items.every((item) => item.id && item.links.self));

  const second = (
    await (await fetch(`${h.url}/v1/jobs?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`)).json()
  ).data;
  assert.equal(second.items.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 3);

  const filtered = (await (await fetch(`${h.url}/v1/jobs?status=queued`)).json()).data;
  assert.equal(filtered.total, 3);
  const empty = (await (await fetch(`${h.url}/v1/jobs?status=cancelled`)).json()).data;
  assert.deepEqual(empty.items, []);

  const badCursor = await fetch(`${h.url}/v1/jobs?cursor=nope`);
  assert.equal(badCursor.status, 400);
  assert.deepEqual((await badCursor.json()).error.details, { field: 'cursor' });

  const badStatus = await fetch(`${h.url}/v1/jobs?status=nope`);
  assert.equal(badStatus.status, 400);
  const badStatusBody = await badStatus.json();
  assert.equal(badStatusBody.error.code, 'invalid-parameter');
  assert.equal(badStatusBody.error.details.field, 'status');
  assert.ok(Array.isArray(badStatusBody.error.details.allowed));

  for (const limit of ['0', '101', 'abc']) {
    const badLimit = await fetch(`${h.url}/v1/jobs?limit=${limit}`);
    assert.equal(badLimit.status, 400, limit);
    assert.equal((await badLimit.json()).error.details.field, 'limit');
  }
});

test('two concurrent identical uploads create exactly one job', async (t) => {
  const h = await harness(t);
  const responses = await Promise.all([postPdf(h.url), postPdf(h.url)]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 202]);

  const bodies = await Promise.all(responses.map((response) => response.json()));
  const ids = new Set(bodies.map((body) => body.data.job.id));
  assert.equal(ids.size, 1);
  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), [...ids]);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
  assert.equal(h.store.summary().queued, 1);

  const replay = responses.find((response) => response.status === 200);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.equal(replay.headers.get('location'), `/v1/jobs/${[...ids][0]}`);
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
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.equal(replay.headers.get('location'), `/v1/jobs/${seededId}`);
  const replayBody = await replay.json();
  assert.equal(replayBody.data.job.id, seededId);
  assert.equal(replayBody.data.job.status, 'failed');
  assert.equal(Object.hasOwn(replayBody.data, 'replayed'), false);

  const fresh = await postPdf(h.url);
  assert.equal(fresh.status, 202, 'a failed job is not a content-dedupe target');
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
    assert.equal((await response.json()).error.details.field, 'priority');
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
  assert.equal(accepted.status, 202);
  assert.equal((await accepted.json()).data.job.options.profile, 'fast');

  const rejected = await postPdf(h.url, { query: '?profile=slow' });
  assert.equal(rejected.status, 400);
  const body = await rejected.json();
  assert.equal(body.error.details.field, 'profile');
  assert.deepEqual(body.error.details.allowed, ['default', 'fast']);
});

test('invalid options are 400 with details.field before any temp file exists', async (t) => {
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
    assert.equal(body.error.code, 'invalid-parameter', field);
    assert.equal(body.error.details.field, field);
  }

  assert.deepEqual(await readdir(h.store.tmpDir), []);
  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), []);
});

test('oversize, wrong content type and bad magic leave no job and no temp file', async (t) => {
  const h = await harness(t, {
    configPatch: (config) => {
      config.limits.maxUploadBytes = 16;
    },
  });

  const oversize = await postPdf(h.url);
  assert.equal(oversize.status, 413);
  assert.equal((await oversize.json()).error.code, 'upload-too-large');

  const wrongType = await postPdf(h.url, { headers: { 'content-type': 'application/json' } });
  assert.equal(wrongType.status, 415);
  assert.equal((await wrongType.json()).error.code, 'invalid-content-type');

  const badMagic = await postPdf(h.url, { body: Buffer.from('hello world') });
  assert.equal(badMagic.status, 400);
  assert.equal((await badMagic.json()).error.code, 'invalid-pdf');

  assert.deepEqual(await readdir(path.join(h.dataRoot, 'jobs')), []);
  assert.deepEqual(await readdir(h.store.tmpDir), []);
});

test('DELETE cancels only a queued job and maps every outcome', async (t) => {
  const h = await harness(t);
  const job = (await (await postPdf(h.url)).json()).data.job;

  const cancelledResponse = await fetch(`${h.url}/v1/jobs/${job.id}`, { method: 'DELETE' });
  assert.equal(cancelledResponse.status, 202);
  const cancelled = (await cancelledResponse.json()).data.job;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.error.reason, 'cancelled');
  assert.deepEqual(cancelled.links, { self: `/v1/jobs/${job.id}` });

  const again = await fetch(`${h.url}/v1/jobs/${job.id}`, { method: 'DELETE' });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error.code, 'job-not-active');

  const absent = await fetch(`${h.url}/v1/jobs/job_20261221135500_eeeeeeee`, { method: 'DELETE' });
  assert.equal(absent.status, 404);
  assert.equal((await absent.json()).error.code, 'not-found');

  const invalid = await fetch(`${h.url}/v1/jobs/nope`, { method: 'DELETE' });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.details.field, 'id');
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
  for (const pair of ['POST /v1/jobs', 'GET /v1/jobs', 'GET /v1/jobs/{id}', 'DELETE /v1/jobs/{id}']) {
    assert.ok(pairs.includes(pair), pair);
  }

  const create = openapi.paths['/v1/jobs'].post;
  assert.equal(create.operationId, 'createJob');
  const parameterPairs = create.parameters.map((parameter) => `${parameter.in}:${parameter.name}`);
  assert.deepEqual(parameterPairs, [
    'query:until',
    'query:profile',
    'query:target',
    'query:priority',
    'query:filename',
    'header:X-Filename',
    'header:X-Priority',
    'header:Idempotency-Key',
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
  for (const status of ['200', '202', '400', '409', '413', '415']) {
    assert.ok(create.responses[status], `POST declares ${status}`);
  }
  assert.deepEqual(create.responses['202'].headers.Location, {
    description: 'Canonical path of the job resource',
    schema: { type: 'string' },
  });
  assert.ok(create.responses['200'].headers.Location);
  assert.ok(create.responses['200'].headers['Idempotent-Replayed']);

  const list = openapi.paths['/v1/jobs'].get;
  assert.deepEqual(
    list.parameters.map((parameter) => `${parameter.in}:${parameter.name}`),
    ['query:status', 'query:limit', 'query:cursor'],
  );
  const one = openapi.paths['/v1/jobs/{id}'].get;
  assert.deepEqual(one.parameters[0], {
    name: 'id',
    in: 'path',
    required: true,
    schema: { type: 'string' },
  });
  assert.ok(one.responses['200']);
  assert.ok(one.responses['404']);
  const remove = openapi.paths['/v1/jobs/{id}'].delete;
  for (const status of ['202', '400', '404', '409']) assert.ok(remove.responses[status], `DELETE declares ${status}`);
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

  await fetch(`${h.url}/v1/jobs/${job.id}`, { method: 'DELETE' });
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

  const list = (await (await fetch(`${h.url}/v1/jobs`)).json()).data;
  assert.deepEqual(list.items, []);
  assert.equal(list.total, 0);

  const get = await fetch(`${h.url}/v1/jobs/${corruptId}`);
  assert.equal(get.status, 500);
  const getBody = await get.json();
  assert.equal(getBody.error.code, 'internal-error');
  assert.deepEqual(getBody.error.details, { id: corruptId });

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

  const list = (await (await fetch(`${h.url}/v1/jobs`)).json()).data;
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
