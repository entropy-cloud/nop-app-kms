// tests/discovery-consistency.test.ts — service-discovery convention gate
// (docs/architecture/service-discovery-convention.md §Consistency Testing):
// the single operation registry (src/api-catalog.ts), the capabilities projection
// (src/capabilities.ts) and the OpenAPI projection (src/openapi-projected.ts) must
// agree — any projection drift fails here, so no projection can silently become a
// second hand-maintained catalog. Also pins the wire-frozen GET /api view and the
// always-public property of the discovery endpoints.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiCatalog, OPERATIONS, API_DEPRECATION } from '../src/api-catalog.ts';
import { buildCapabilities } from '../src/capabilities.ts';
import { buildProjectedOpenApi } from '../src/openapi-projected.ts';
import { buildOpenApiDocument } from '../src/openapi.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
const HERE = path.dirname(fileURLToPath(import.meta.url));

void test('registry: every public operation is declared exactly once and structurally sound', () => {
  const ids = OPERATIONS.map((op) => op.id);
  assert.equal(new Set(ids).size, ids.length, 'operation ids are unique');
  const routes = OPERATIONS.map((op) => `${op.methods.join(',')} ${op.path}`);
  assert.equal(new Set(routes).size, routes.length, 'no operation is declared twice');
  for (const op of OPERATIONS) {
    assert.ok(op.methods.length > 0 && op.methods.every((m) => HTTP_METHODS.has(m)), `${op.id}: methods`);
    assert.ok(op.path.startsWith('/'), `${op.id}: path is server-relative`);
    assert.equal(op.scope === null || typeof op.scope === 'string', true, `${op.id}: scope`);
    assert.ok(op.usage.length > 0 && !op.usage.includes('\n'), `${op.id}: usage is one non-empty line`);
    assert.ok(op.summary.length > 0, `${op.id}: summary present`);
    assert.ok(op.example, `${op.id}: example present`);
    assert.ok(HTTP_METHODS.has(op.example.method), `${op.id}: example method`);
    assert.ok(op.methods.includes(op.example.method), `${op.id}: example method is served`);
    assert.ok(op.example.path.startsWith('/'), `${op.id}: example path`);
    // path template params must appear in the example path as concrete segments
    for (const m of op.path.matchAll(/\{([^}]+)\}/g)) {
      assert.ok(!op.example.path.includes(`{${m[1]}}`), `${op.id}: example path resolves {${m[1]}}`);
    }
    if (op.path.startsWith('/r/')) {
      assert.ok(op.rpc, `${op.id}: canonical RPC routes name their rpc operation`);
      assert.equal(op.rpc, op.path.slice('/r/'.length), `${op.id}: rpc matches path`);
    }
  }
});

void test('capabilities: pure projection of the registry (skeleton fields, per-method rows)', () => {
  const doc: any = buildCapabilities(OPERATIONS, { config: { server: {} } });
  const skeleton = ['service', 'version', 'apiVersion', 'description', 'auth', 'limits', 'endpoints', 'links'];
  for (const field of skeleton) assert.ok(field in doc, `capabilities has skeleton field ${field}`);
  assert.equal(doc.service, 'knowledge-query');
  assert.equal(doc.apiVersion, 'v1');
  assert.deepEqual(doc.links, { health: '/health', openapi: '/openapi.json', api: '/api' });
  assert.deepEqual(doc.auth.scopes, [...new Set(OPERATIONS.flatMap((o) => (o.scope ? [o.scope] : [])))]);
  assert.equal(doc.auth.required, false, 'no token configured -> auth.required false');
  assert.equal(
    buildCapabilities(OPERATIONS, { config: { server: { 'auth-token': 't' } } }).auth.required,
    true,
    'configured token -> auth.required true',
  );

  const rows = doc.endpoints;
  const expectedRows = OPERATIONS.reduce((n, op) => n + op.methods.length, 0);
  assert.equal(rows.length, expectedRows, 'one capabilities row per registry method');
  for (const op of OPERATIONS) {
    for (const method of op.methods) {
      const row = rows.find((r: any) => r.method === method && r.path === op.path);
      assert.ok(row, `capabilities lists ${method} ${op.path}`);
      assert.equal(row.summary, op.summary);
      assert.equal(row.usage, op.usage, `usage equality for ${op.id}`);
      assert.deepEqual(row.example, op.example, `example equality for ${op.id}`);
      assert.equal(row.scope, op.scope ?? null);
      if (op.params) assert.deepEqual(row.params, op.params);
    }
  }
});

void test('openapi: projects every registry path/method with usage and x-example equality', () => {
  const doc: any = buildProjectedOpenApi(OPERATIONS);  assert.equal(doc.openapi, '3.1.0');
  const registryPaths = [...new Set(OPERATIONS.map((op) => op.path))].sort();
  assert.deepEqual(Object.keys(doc.paths).sort(), registryPaths, 'openapi path set == registry path set');
  const errorEnvelope = doc.components.schemas.ErrorEnvelope;
  const codes = errorEnvelope.properties.error.properties.code.enum;
  for (const op of OPERATIONS) {
    const item = doc.paths[op.path];
    for (const method of op.methods) {
      const operation = item[method.toLowerCase()];
      assert.ok(operation, `openapi has ${method} ${op.path}`);
      assert.equal(operation.description, op.usage, `description == usage for ${op.id}`);
      assert.deepEqual(operation['x-example'], op.example, `x-example == example for ${op.id}`);
      assert.equal(operation.summary, op.summary);
      if (op.scope) {
        assert.deepEqual(operation.security, [{ bearerAuth: [] }], `${op.id}: scoped operation declares bearer`);
        for (const status of ['401', '403']) {
          assert.equal(
            operation.responses[status].content['application/json'].schema.$ref,
            '#/components/schemas/ErrorEnvelope',
          );
        }
      } else {
        assert.deepEqual(operation.security, [], `${op.id}: public operation has empty security`);
      }
      for (const status of ['400', '404', '405', '500', '503']) {
        assert.equal(
          operation.responses[status].content['application/json'].schema.$ref,
          '#/components/schemas/ErrorEnvelope',
          `${op.id}: error ${status} references the closed error-code schema`,
        );
      }
    }
  }
  assert.ok(codes.includes('invalid-parameter') && codes.includes('index-not-ready'), 'closed error-code set');
  assert.ok(doc.components.securitySchemes.bearerAuth, 'bearerAuth security scheme declared');
});

void test('GET /api stays identical to the frozen golden contract', () => {
  const golden = JSON.parse(readFileSync(path.join(HERE, 'fixtures', 'golden-legacy.json'), 'utf8'));
  // The golden normalizer strips every key named `endpoints` (it exists to mask
  // volatile /health counters), so the fixture pins the /api envelope only; the
  // endpoints[] listing itself is pinned byte-for-byte by the wire test below and
  // by tests/golden.test.ts record comparison against the live response.
  const projection = JSON.parse(JSON.stringify(apiCatalog()));
  delete projection.endpoints;
  assert.deepEqual(projection, golden.api.body, '/api envelope == golden');
  assert.equal(apiCatalog().endpoints.length, OPERATIONS.filter((o) => o.legacyCatalog !== false).length);
});

async function startService(t: any, { withAuthToken = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-discovery-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-a', 'acq', 'org-a-elektronisch');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-a/acq/org-a-elektronisch\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(path.join(ch, '001-intro.md'), 'The electronic acceptance overview.');
  writeFileSync(
    path.join(ch, '001-intro.yaml'),
    'seq: 1\nfile: 001-intro.md\ntitle: Introduction\nsummary: e-acceptance intro\nkeywords: [provider]\nsource: { pages: [1, 2] }\n',
  );
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      ...(withAuthToken ? ['server:', '  auth-token: tok-discovery-test'] : []),
    ].join('\n'),
  );
  const config = await loadConfig({ userConfig: cfgPath });
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, state };
}

void test('discovery endpoints serve over HTTP: public, projected, wire-frozen surfaces intact', async (t) => {
  const { url } = await startService(t);

  // capabilities: 200 anonymous, projected from the registry
  const caps = await fetch(`${url}/v1/capabilities`);
  assert.equal(caps.status, 200);
  // the route's state has no token sources and no registry db in this fixture,
  // so the served document must equal the pure no-state projection
  const capsBody = await caps.json();
  assert.deepEqual(capsBody, buildCapabilities(OPERATIONS, null));

  // openapi.json: 200 anonymous, equals the projection, OpenAPI 3.1
  const openapi = await fetch(`${url}/openapi.json`);
  assert.equal(openapi.status, 200);
  assert.deepEqual(await openapi.json(), buildProjectedOpenApi(OPERATIONS));

  // wire-frozen legacy surfaces still byte-equivalent to the direct builders
  const apiWire = await (await fetch(`${url}/api`)).text();
  assert.equal(apiWire, JSON.stringify(apiCatalog()), '/api wire bytes == apiCatalog()');
  const apiBody: any = JSON.parse(apiWire);
  assert.equal(apiBody.deprecated, true, '/api carries the deprecation marker');
  assert.equal(apiBody.successor, API_DEPRECATION.successor, '/api successor == registry declaration');
  assert.equal(apiBody.removalDeadline, API_DEPRECATION.removal, '/api removalDeadline == registry declaration');
  assert.deepEqual(apiBody.deprecations, [API_DEPRECATION], '/api deprecations[] == registry declaration');
  const successor = await fetch(`${url}${apiBody.successor}`);
  assert.equal(successor.status, 200, 'successor endpoint dereferences (200)');
  const openapiLegacyWire = await (await fetch(`${url}/v1/openapi.json`)).text();
  assert.equal(openapiLegacyWire, JSON.stringify(buildOpenApiDocument()), '/v1/openapi.json wire bytes unchanged');
});

void test('discovery endpoints stay public when auth is enforced', async (t) => {
  const { url } = await startService(t, { withAuthToken: true });
  const anon = async (p: string) => await fetch(`${url}${p}`);
  assert.equal((await anon('/api')).status, 401, 'legacy catalog is gated (auth on)');
  for (const p of ['/v1/capabilities', '/openapi.json']) {
    const r = await anon(p);
    assert.equal(r.status, 200, `${p} is anonymous-accessible with auth on`);
    assert.ok(await r.json(), `${p} serves a document`);
  }
});
