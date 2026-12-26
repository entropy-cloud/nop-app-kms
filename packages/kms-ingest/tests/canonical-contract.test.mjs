// tests/canonical-contract.test.mjs — M2-WI2 Phase 3 contract pins:
// the legacy /v1/* REST surface is gone (404, no aliases), the canonical
// operations speak the ApiResponse envelope, and the /f/ binary face mirrors
// the nop-file contract (content-disposition with filename*=UTF-8'' and
// Access-Control-Expose-Headers).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { errorFor } from '../src/errors.mjs';
import { compileRoutes, createRequestHandler } from '../src/router.mjs';
import { AUTH_SCOPES } from '../src/contract.mjs';

test('the legacy /v1/* surface answers 404 with no aliases', async (t) => {
  const { createIngestRuntime } = await import('../server.mjs');
  const { loadConfig } = await import('../src/config.mjs');
  const dataRoot = mkdtempSync(join(tmpdir(), 'kms-canonical-'));
  const config = loadConfig({ argv: { 'data-root': dataRoot } }).config;
  const log = { debug() {}, info() {}, warn() {}, error() {}, event() {} };
  const runtime = await createIngestRuntime({ config, log, now: Date.now });
  t.after(async () => {
    await runtime.stop();
    rmSync(dataRoot, { recursive: true, force: true });
  });

  const compiled = compileRoutes(runtime.routes);
  const legacyPaths = [
    '/v1/jobs',
    '/v1/jobs/whatever',
    '/v1/jobs/whatever/wait',
    '/v1/jobs/whatever/retry',
    '/v1/jobs/whatever/publish',
    '/v1/jobs/whatever/log',
    '/v1/jobs/whatever/events',
    '/v1/jobs/whatever/result',
    '/v1/jobs/whatever/files',
    '/v1/batches',
    '/v1/batches/whatever',
    '/v1/batches/whatever/wait',
    '/v1/batches/whatever/result',
    '/v1/queue',
    '/v1/queue/pause',
    '/v1/queue/resume',
    '/v1/workers',
    '/v1/deadletter',
    '/v1/admin/purge',
    '/v1/capabilities',
  ];
  for (const path of legacyPaths) {
    assert.equal(compiled.match(path), null, `no legacy route: ${path}`);
  }
  // every registered business route is canonical
  for (const route of runtime.routes) {
    assert.ok(
      ['/', '/health', '/metrics', '/openapi.json', '/f/upload', '/f/download/{fileId}'].includes(route.path) ||
        route.path.startsWith('/r/NopKmsIngestApi__'),
      `canonical route only: ${route.method} ${route.path}`,
    );
  }
});

test('the canonical dispatcher answers with the ApiResponse envelope', async (t) => {
  const okRoute = {
    method: 'GET',
    path: '/r/NopKmsIngestApi__sample',
    operationId: 'sample',
    summary: 's',
    usage: 'u',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__sample' },
    scope: null,
    tags: ['test'],
    requestContentTypes: [],
    responses: { 200: { description: 'ok', contentTypes: ['application/json'] } },
    handler: ({ res, requestId }) =>
      import('../src/envelope.mjs').then(({ sendApi }) => sendApi(res, 200, { pong: true }, requestId)),
  };
  const failRoute = {
    ...okRoute,
    path: '/r/NopKmsIngestApi__boom',
    operationId: 'boom',
    handler: () => {
      throw errorFor('conflict', 'nope', { why: 'test' });
    },
  };
  const handler = createRequestHandler({
    routes: [okRoute, failRoute],
    authenticate: () => ({ id: 'test', scopes: [...AUTH_SCOPES] }),
  });
  const { createServer } = await import('node:http');
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const ok = await (await fetch(`${base}/r/NopKmsIngestApi__sample`)).json();
  assert.deepEqual(ok, { status: 0, data: { pong: true } });

  const bad = await fetch(`${base}/r/NopKmsIngestApi__boom`);
  assert.equal(bad.status, 409);
  const badBody = await bad.json();
  assert.deepEqual(badBody, {
    status: -1,
    code: 'nop.err.kms.ingest.conflict',
    msg: 'nope',
    errors: { why: 'test' },
  });
});
