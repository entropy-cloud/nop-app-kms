// tests/discovery.test.mjs — the four discovery endpoints, the registry ⇔
// capabilities ⇔ OpenAPI equivalence, and honest health.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildCapabilities } from '../src/capabilities.mjs';
import { loadConfig, maxUploadBytesFor } from '../src/config.mjs';
import { AUTH_SCHEMES, AUTH_SCOPES, JOB_STATES } from '../src/contract.mjs';
import { ERROR_CODES, ERROR_STATUS } from '../src/errors.mjs';
import { FORMATS, uploadContentTypes } from '../src/formats.mjs';
import { probeHealth } from '../src/health.mjs';
import { buildOpenApi } from '../src/openapi.mjs';
import { createRequestHandler } from '../src/router.mjs';
import { buildRoutes } from '../src/routes.mjs';
import { VERSION } from '../src/version.mjs';

const fixedNow = () => 1700000000000;
const startedAt = 1699999999000;

function makeConfig(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'pdf-pipeline-discovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'data');
  const stubCli = path.join(root, 'ingest-stub.mjs');
  writeFileSync(stubCli, '// stub ingest CLI\n');
  const { config } = loadConfig({ env: {} });
  config.storage.dataRoot = dataRoot;
  config.pipeline.ingestCli = stubCli;
  config.limits.minFreeBytes = 0;
  return { root, dataRoot, stubCli, config };
}

function healthProbe(config) {
  return () => probeHealth({ config, startedAt, now: fixedNow });
}

const jobsStub = {
  createJob() {},
  listJobs() {},
  getJob() {},
  cancelJob() {},
};

function buildRegistry(config) {
  return buildRoutes({ config, health: healthProbe(config), jobs: jobsStub, now: fixedNow });
}

async function serve(t, config) {
  const routes = buildRegistry(config);
  const server = createServer(createRequestHandler({ routes, now: fixedNow }));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, routes };
}

function createCapture() {
  const state = { status: 200, headers: {}, body: '' };
  return {
    get status() {
      return state.status;
    },
    get headers() {
      return state.headers;
    },
    get body() {
      return state.body;
    },
    setHeader(name, value) {
      state.headers[String(name).toLowerCase()] = value;
    },
    getHeader(name) {
      return state.headers[String(name).toLowerCase()];
    },
    writeHead(status, headers) {
      state.status = status;
      for (const [key, value] of Object.entries(headers ?? {})) {
        state.headers[key.toLowerCase()] = value;
      }
    },
    write(chunk) {
      state.body += String(chunk);
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) state.body += String(chunk);
    },
  };
}

const sorted = (values) => [...values].sort();

function assertExampleShape(example, label) {
  assert.ok(example && typeof example === 'object' && !Array.isArray(example), `${label} example is an object`);
  assert.ok(typeof example.method === 'string' && example.method.length > 0, `${label} example method is nonempty`);
  assert.ok(typeof example.path === 'string' && example.path.startsWith('/'), `${label} example path is absolute`);
  if (example.headers !== undefined) {
    assert.ok(typeof example.headers === 'object' && !Array.isArray(example.headers), `${label} headers is an object`);
    for (const [name, value] of Object.entries(example.headers)) {
      assert.ok(typeof name === 'string' && name.length > 0, `${label} header name nonempty`);
      assert.equal(typeof value, 'string', `${label} header ${name} is a string`);
    }
  }
  if (example.body !== undefined) {
    assert.deepEqual(JSON.parse(JSON.stringify(example.body)), example.body, `${label} body is JSON-serializable`);
  }
}

test('every route declares nonempty usage and a well-formed executable example', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRegistry(config);

  for (const route of registry) {
    const label = `${route.method} ${route.path}`;
    assert.equal(typeof route.usage, 'string');
    assert.ok(route.usage.trim().length > 0, `${label} usage is nonempty`);
    assert.equal(route.example.method, route.method, `${label} example method matches the route`);
    assertExampleShape(route.example, label);
  }
});

test('capabilities endpoints project usage and example verbatim from the registry', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRegistry(config);
  const capabilities = buildCapabilities({ registry, config, version: VERSION });

  assert.equal(capabilities.endpoints.length, registry.length);
  for (const route of registry) {
    const endpoint = capabilities.endpoints.find(
      (entry) => entry.method === route.method && entry.path === route.path,
    );
    assert.ok(endpoint, `${route.method} ${route.path} projected`);
    assert.equal(endpoint.usage, route.usage, `${route.method} ${route.path} usage matches the registry`);
    assert.deepEqual(endpoint.example, route.example, `${route.method} ${route.path} example matches the registry`);
  }
});

test('OpenAPI operations mirror usage in description and the example as x-example', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRegistry(config);
  const openapi = buildOpenApi({ registry, config, version: VERSION });

  for (const route of registry) {
    const operation = openapi.paths[route.path][route.method.toLowerCase()];
    const label = `${route.method} ${route.path}`;
    assert.ok(operation, `${label} has an operation`);
    assert.equal(operation.description, route.usage, `${label} description carries the usage line`);
    assert.deepEqual(operation['x-example'], route.example, `${label} x-example matches the registry`);
    assertExampleShape(operation['x-example'], label);
  }
});

test('registry ⇔ capabilities endpoints ⇔ OpenAPI paths, no extras or duplicates', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRegistry(config);
  const capabilities = buildCapabilities({ registry, config, version: VERSION });
  const openapi = buildOpenApi({ registry, config, version: VERSION });

  const registryPairs = registry.map((route) => `${route.method} ${route.path}`);
  const capabilityPairs = capabilities.endpoints.map((entry) => `${entry.method} ${entry.path}`);
  const openapiPairs = Object.entries(openapi.paths).flatMap(([routePath, operations]) =>
    Object.keys(operations).map((method) => `${method.toUpperCase()} ${routePath}`),
  );

  assert.deepEqual(sorted(capabilityPairs), sorted(registryPairs));
  assert.deepEqual(sorted(openapiPairs), sorted(registryPairs));
  for (const pairs of [registryPairs, capabilityPairs, openapiPairs]) {
    assert.equal(new Set(pairs).size, pairs.length);
  }
});

test('registry content-type declarations are exactly what capabilities advertises', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRegistry(config);
  const capabilities = buildCapabilities({ registry, config, version: VERSION });

  // The advertised upload surface is the /f/upload intake only (canonical JSON
  // mutations are application/json bodies, not uploads).
  const requests = [
    ...new Set(
      registry
        .filter((route) => route.path === '/f/upload')
        .flatMap((route) => route.requestContentTypes ?? []),
    ),
  ];
  const responses = [
    ...new Set(
      registry.flatMap((route) =>
        Object.values(route.responses ?? {}).flatMap((response) => response.contentTypes ?? []),
      ),
    ),
  ];
  assert.deepEqual(capabilities.contentTypes.upload, requests);
  assert.deepEqual(capabilities.contentTypes.response, responses);
  assert.ok(capabilities.contentTypes.upload.includes('application/pdf'));
  assert.ok(capabilities.contentTypes.upload.includes('multipart/form-data'));
  assert.ok(capabilities.contentTypes.response.includes('application/json'));
});

test('batch limits and the multipart/batch operations are discoverable', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRegistry(config);
  const capabilities = buildCapabilities({ registry, config, version: VERSION });
  const openapi = buildOpenApi({ registry, config, version: VERSION });

  assert.equal(capabilities.limits.maxBatchFiles, config.limits.maxBatchFiles);
  assert.equal(capabilities.limits.maxBatchBytes, config.limits.maxBatchBytes);

  const upload = openapi.paths['/f/upload'].post;
  assert.deepEqual(upload.requestBody.content['application/pdf'].schema, {
    type: 'string',
    format: 'binary',
  });
  assert.deepEqual(upload.requestBody.content['multipart/form-data'].schema, {
    type: 'object',
    properties: { file: { type: 'array', items: { type: 'string', format: 'binary' } } },
  });

  const expected = [
    ['/r/NopKmsIngestApi__batch', 'batch'],
    ['/r/NopKmsIngestApi__waitBatch', 'waitBatch'],
    ['/f/download/{fileId}', 'downloadDocument'],
  ];
  for (const [routePath, operationId] of expected) {
    const operation = openapi.paths[routePath].get;
    assert.equal(operation.operationId, operationId);
    assert.ok(operation.summary);
    assert.ok(operation.responses['200'], `${operationId} 200`);
  }
  assert.ok(
    openapi.paths['/f/download/{fileId}'].get.responses['404'],
    'downloadDocument 404',
  );
  const batchOp = openapi.paths['/r/NopKmsIngestApi__batch'].get;
  assert.ok(batchOp.responses['400']);
  assert.ok(batchOp.responses['404']);
  assert.ok(batchOp.responses['409']);
});

test('closed sets match the owner doc', () => {
  assert.deepEqual([...AUTH_SCHEMES], ['bearer', 'x-api-key']);
  assert.deepEqual([...AUTH_SCOPES], ['jobs:read', 'jobs:write', 'queue:admin']);
  assert.deepEqual([...JOB_STATES], [
    'queued',
    'running',
    'succeeded',
    'failed',
    'cancelled',
    'expired',
  ]);
});

test('capabilities is JSON-serializable and OpenAPI is structurally complete', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRegistry(config);
  const capabilities = buildCapabilities({ registry, config, version: VERSION });
  const openapi = buildOpenApi({ registry, config, version: VERSION });

  assert.deepEqual(JSON.parse(JSON.stringify(capabilities)), capabilities);

  assert.equal(openapi.openapi, '3.1.0');
  assert.equal(openapi.info.version, VERSION);
  assert.ok(openapi.components.schemas.Health);
  assert.ok(openapi.components.schemas.Capabilities);

  for (const [routePath, operations] of Object.entries(openapi.paths)) {
    for (const [method, operation] of Object.entries(operations)) {
      const label = `${method.toUpperCase()} ${routePath}`;
      assert.ok(operation.operationId, `${label} has an operationId`);
      assert.ok(operation.summary, `${label} has a summary`);
      assert.ok(operation.responses, `${label} has responses`);
      assert.ok(operation.responses['400'], `${label} declares 400`);
      const route = registry.find(
        (entry) => entry.method === method.toUpperCase() && entry.path === routePath,
      );
      if (route.scope) {
        assert.deepEqual(
          operation.security,
          [{ bearerAuth: [] }, { apiKeyAuth: [] }],
          `${label} is scoped`,
        );
      } else {
        assert.deepEqual(operation.security, [], `${label} is public`);
      }
    }
  }

  const refs = [];
  (function walk(value) {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === '$ref') refs.push(child);
      else walk(child);
    }
  })(openapi);

  assert.ok(refs.length > 0);
  for (const ref of refs) {
    assert.ok(ref.startsWith('#/'), `local ref: ${ref}`);
    let cursor = openapi;
    for (const segment of ref.slice(2).split('/')) {
      cursor = cursor?.[segment.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    assert.notEqual(cursor, undefined, `unresolved $ref ${ref}`);
  }
});

test('all four discovery endpoints are live and /health is ready with a stub CLI', async (t) => {
  const { config } = makeConfig(t);
  const { url } = await serve(t, config);

  const health = await fetch(`${url}/health`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.data.ok, true);
  assert.deepEqual(healthBody.data.reasons, []);
  assert.equal(healthBody.data.service, 'pdf-pipeline');

  const capabilities = await fetch(`${url}/r/NopKmsIngestApi__capabilities`);
  assert.equal(capabilities.status, 200);
  const capabilitiesBody = await capabilities.json();
  assert.equal(capabilitiesBody.data.service, 'pdf-pipeline');

  const openapi = await fetch(`${url}/openapi.json`);
  assert.equal(openapi.status, 200);
  assert.equal((await openapi.json()).data.openapi, '3.1.0');
});

test('/ links are fetchable paths', async (t) => {
  const { config } = makeConfig(t);
  const { url } = await serve(t, config);
  const banner = await (await fetch(`${url}/`)).json();
  assert.equal(banner.data.service, 'pdf-pipeline');
  const links = Object.values(banner.data.links);
  assert.equal(links.length, 3);
  for (const link of links) {
    const response = await fetch(new URL(link, url));
    assert.equal(response.status, 200, `${link} is fetchable`);
  }
});

test('health projects the runner worker status and pause state', (t) => {
  const { config } = makeConfig(t);

  const busy = probeHealth({
    config,
    startedAt,
    now: fixedNow,
    workerStatus: () => ({ total: 3, busy: 2, paused: true }),
  });
  assert.deepEqual(busy.workers, { total: 3, busy: 2 });
  assert.equal(busy.queue.paused, true);

  const idle = probeHealth({ config, startedAt, now: fixedNow });
  assert.deepEqual(idle.workers, { total: config.workers.concurrency, busy: 0 });
  assert.equal(idle.queue.paused, false);
});

test('a missing ingest CLI is a 503 with the full health object in details', (t) => {
  const { config, root } = makeConfig(t);
  const missingConfig = {
    ...config,
    pipeline: { ...config.pipeline, ingestCli: path.join(root, 'missing-cli.mjs') },
  };
  const health = () =>
    probeHealth({
      config: missingConfig,
      startedAt,
      now: fixedNow,
      // the live filesystem can report a different free-byte count between two
      // probes; the health contract is pinned against a fixed storage reading
      statfs: () => ({ bavail: 1024, bsize: 4096 }),
    });
  const probe = health();
  assert.equal(probe.ok, false);
  assert.deepEqual(probe.reasons, ['pipeline-unavailable']);

  const routes = buildRoutes({ config: missingConfig, health, jobs: jobsStub, now: fixedNow });
  const healthRoute = routes.find((route) => route.path === '/health');
  const res = createCapture();
  healthRoute.handler({
    req: {},
    res,
    params: {},
    query: {},
    requestId: 'req_test_1234',
    url: new URL('http://localhost/health'),
    now: fixedNow,
  });

  assert.equal(res.status, 503);
  const body = JSON.parse(res.body);
  assert.equal(body.status, -1);
  assert.equal(body.code, 'nop.err.kms.ingest.service-unavailable');
  assert.equal(body.msg, 'Service is not ready');
  assert.deepEqual(body.errors.reasons, ['pipeline-unavailable']);
  assert.deepEqual(body.errors.health, probe);
});

test('deleting the ingest CLI after start turns the next /health into 503', async (t) => {
  const { config, stubCli } = makeConfig(t);
  const { url } = await serve(t, config);

  assert.equal((await fetch(`${url}/health`)).status, 200);

  unlinkSync(stubCli);

  const response = await fetch(`${url}/health`);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.status, -1);
  assert.ok(body.errors.reasons.includes('pipeline-unavailable'));
  assert.equal(body.errors.health.ok, false);
});

test('an unknown query parameter on /health is 400 invalid-parameter', async (t) => {
  const { config } = makeConfig(t);
  const { url } = await serve(t, config);
  const response = await fetch(`${url}/health?x=1`);
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.code, 'nop.err.kms.ingest.invalid-parameter');
  assert.deepEqual(body.errors, { field: 'x', allowed: [] });
});

test('the publication route is admin-scoped and discoverable', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRegistry(config);
  const capabilities = buildCapabilities({ registry, config, version: VERSION });
  const openapi = buildOpenApi({ registry, config, version: VERSION });

  const route = registry.find((entry) => entry.path === '/r/NopKmsIngestApi__publishJob');
  assert.equal(route.method, 'POST');
  assert.equal(route.scope, 'queue:admin');

  const endpoint = capabilities.endpoints.find((entry) => entry.path === '/r/NopKmsIngestApi__publishJob');
  assert.equal(endpoint.scope, 'queue:admin');
  assert.equal(openapi.paths['/r/NopKmsIngestApi__publishJob'].post.operationId, 'publishJob');
});

test('capabilities formats and the OpenAPI upload content map derive from the registry', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRegistry(config);
  const capabilities = buildCapabilities({ registry, config, version: VERSION });
  const openapi = buildOpenApi({ registry, config, version: VERSION });

  assert.deepEqual(
    capabilities.formats,
    FORMATS.map((entry) => ({
      format: entry.format,
      extensions: entry.extensions,
      contentTypes: entry.contentTypes,
      maxUploadBytes: maxUploadBytesFor(config, entry.format),
    })),
  );

  const expectedUpload = [...uploadContentTypes(), 'multipart/form-data'];
  assert.deepEqual(capabilities.contentTypes.upload, expectedUpload);
  const uploadRoute = registry.find((route) => route.method === 'POST' && route.path === '/f/upload');
  assert.deepEqual(uploadRoute.requestContentTypes, expectedUpload);

  const content = openapi.paths['/f/upload'].post.requestBody.content;
  assert.deepEqual(Object.keys(content), expectedUpload);
  for (const type of uploadContentTypes()) {
    assert.deepEqual(content[type].schema, { type: 'string', format: 'binary' }, type);
  }
  assert.equal(content['multipart/form-data'].schema.type, 'object');

  // The new intake code is part of the closed error set of the document.
  assert.ok(ERROR_CODES.includes('invalid-format'));
  assert.equal(ERROR_STATUS['invalid-format'], 400);
  assert.ok(openapi.components.schemas.Error.properties.code.enum.includes('invalid-format'));
});
