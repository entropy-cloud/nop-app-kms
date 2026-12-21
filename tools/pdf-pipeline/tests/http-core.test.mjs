// tests/http-core.test.mjs — router on a real ephemeral port: path/method
// matching, HEAD, request ids, query rejection, error serialization.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { errorFor } from '../src/errors.mjs';
import { sendJson } from '../src/envelope.mjs';
import { createRequestHandler } from '../src/router.mjs';

function route(overrides) {
  return {
    scope: null,
    tags: ['test'],
    query: undefined,
    requestContentTypes: [],
    responses: { 200: { description: 'ok', contentTypes: ['application/json'] } },
    ...overrides,
  };
}

const routes = [
  route({
    method: 'GET',
    path: '/ping',
    operationId: 'ping',
    summary: 'Ping',
    handler: ({ res, requestId }) => sendJson(res, 200, { pong: true }, requestId),
  }),
  route({
    method: 'GET',
    path: '/mixed',
    operationId: 'mixedGet',
    summary: 'Mixed GET',
    handler: ({ res, requestId }) => sendJson(res, 200, { mixed: 'get' }, requestId),
  }),
  route({
    method: 'POST',
    path: '/mixed',
    operationId: 'mixedPost',
    summary: 'Mixed POST',
    handler: ({ res, requestId }) => sendJson(res, 200, { mixed: 'post' }, requestId),
  }),
  route({
    method: 'POST',
    path: '/only-post',
    operationId: 'onlyPost',
    summary: 'Only post',
    handler: ({ res, requestId }) => sendJson(res, 200, { posted: true }, requestId),
  }),
  route({
    method: 'GET',
    path: '/items/{id}',
    operationId: 'getItem',
    summary: 'Get item',
    handler: ({ res, params, requestId }) => sendJson(res, 200, { id: params.id }, requestId),
  }),
  route({
    method: 'GET',
    path: '/search',
    operationId: 'search',
    summary: 'Search',
    query: ['q'],
    handler: ({ res, query, requestId }) => sendJson(res, 200, { q: query.q }, requestId),
  }),
  route({
    method: 'GET',
    path: '/boom-http',
    operationId: 'boomHttp',
    summary: 'Throws HttpError',
    handler: () => {
      throw errorFor('conflict', 'already here', { why: 'test' });
    },
  }),
  route({
    method: 'GET',
    path: '/boom-plain',
    operationId: 'boomPlain',
    summary: 'Throws plain Error',
    handler: () => {
      throw new Error('failed reading /secret/path/file.txt');
    },
  }),
];

async function startServer(t) {
  const handler = createRequestHandler({
    routes,
    now: () => 1700000000000,
    log: () => {},
  });
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('happy GET returns the success envelope and matching request id header', async (t) => {
  const url = await startServer(t);
  const response = await fetch(`${url}/ping`, { headers: { 'X-Request-Id': 'client-req-1' } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ['data', 'ok', 'requestId']);
  assert.equal(body.ok, true);
  assert.deepEqual(body.data, { pong: true });
  assert.equal(body.requestId, 'client-req-1');
  assert.equal(response.headers.get('x-request-id'), 'client-req-1');
});

test('path parameters are matched and percent-decoded', async (t) => {
  const url = await startServer(t);
  const body = await (await fetch(`${url}/items/a%20b`)).json();
  assert.equal(body.data.id, 'a b');
});

test('unknown path is 404 not-found with the exact error envelope keys', async (t) => {
  const url = await startServer(t);
  const response = await fetch(`${url}/nope`);
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ['error', 'ok', 'requestId']);
  assert.equal(body.ok, false);
  assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message']);
  assert.equal(body.error.code, 'not-found');
});

test('wrong method is 405 with the exact Allow list including HEAD', async (t) => {
  const url = await startServer(t);
  const ping = await fetch(`${url}/ping`, { method: 'POST' });
  assert.equal(ping.status, 405);
  assert.equal(ping.headers.get('allow'), 'GET, HEAD');
  assert.equal((await ping.json()).error.code, 'method-not-allowed');

  const mixed = await fetch(`${url}/mixed`, { method: 'DELETE' });
  assert.equal(mixed.headers.get('allow'), 'GET, HEAD, POST');

  const onlyPost = await fetch(`${url}/only-post`);
  assert.equal(onlyPost.status, 405);
  assert.equal(onlyPost.headers.get('allow'), 'POST');
});

test('HEAD sends the GET status and headers with no body', async (t) => {
  const url = await startServer(t);
  const headers = { 'X-Request-Id': 'head-test-1' };
  const get = await fetch(`${url}/ping`, { headers });
  const head = await fetch(`${url}/ping`, { method: 'HEAD', headers });
  assert.equal(head.status, get.status);
  assert.equal(head.headers.get('content-type'), get.headers.get('content-type'));
  assert.equal(head.headers.get('content-length'), get.headers.get('content-length'));
  assert.equal(head.headers.get('x-request-id'), 'head-test-1');
  assert.equal(await head.text(), '');
});

test('a valid request id is echoed, an invalid one is replaced', async (t) => {
  const url = await startServer(t);
  const valid = 'Abc_123.xy-z';
  const echoed = await fetch(`${url}/ping`, { headers: { 'X-Request-Id': valid } });
  assert.equal(echoed.headers.get('x-request-id'), valid);

  const invalid = await fetch(`${url}/ping`, { headers: { 'X-Request-Id': 'short' } });
  const generated = invalid.headers.get('x-request-id');
  assert.notEqual(generated, 'short');
  assert.match(generated, /^req_[0-9a-z]+_[0-9a-f]{8}$/);
});

test('unknown query parameter is rejected on a route with no query declaration', async (t) => {
  const url = await startServer(t);
  const response = await fetch(`${url}/ping?x=1`);
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error.code, 'invalid-parameter');
  assert.deepEqual(body.error.details, { field: 'x', allowed: [] });
});

test('unknown query parameter is rejected on a route with a query declaration', async (t) => {
  const url = await startServer(t);
  const bad = await fetch(`${url}/search?q=hi&z=1`);
  assert.equal(bad.status, 400);
  const badBody = await bad.json();
  assert.deepEqual(badBody.error.details, { field: 'z', allowed: ['q'] });

  const good = await fetch(`${url}/search?q=hi`);
  assert.equal(good.status, 200);
  assert.equal((await good.json()).data.q, 'hi');
});

test('a thrown HttpError keeps its code, status and details', async (t) => {
  const url = await startServer(t);
  const response = await fetch(`${url}/boom-http`);
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error.code, 'conflict');
  assert.equal(body.error.message, 'already here');
  assert.deepEqual(body.error.details, { why: 'test' });
});

test('a plain thrown Error maps to 500 internal-error without leaking its message', async (t) => {
  const url = await startServer(t);
  const response = await fetch(`${url}/boom-plain`);
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.error.code, 'internal-error');
  assert.equal(body.error.message, 'Internal server error');
  assert.ok(!JSON.stringify(body).includes('secret'));
});
