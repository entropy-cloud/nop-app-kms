// tests/security.test.ts — WI-O2 security suite: bearer auth (401 paths, /health open),
// the ?token= query credential (browser page-level access, header wins), token-bucket
// rate limiting (429 + Retry-After), CORS allow/deny, non-loopback bind fail-fast, and
// the Authorization-header redaction regression.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { redact } from '../src/log.ts';
import { bearerFrom, corsHeadersFor, isLoopbackBind, RateLimiter } from '../src/auth.ts';

async function buildFixture(t: any, serverConfig: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-sec-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'mc', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: mc/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'The interchange fee table lists rates per program tier.',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Interchange Fee Table\nsummary: fee rates\nkeywords: [fee]\nsource: { pages: [4] }\n',
  );
  const cfgPath = path.join(root, 'config.yaml');
  const lines = [
    `corpus: ${root}`,
    'index:',
    `  root: ${path.join(root, 'index-data')}`,
    'embedding:',
    '  adapter: none',
  ];
  if (Object.keys(serverConfig).length) {
    lines.push('server:');
    for (const [k, v] of Object.entries(serverConfig)) lines.push(`  ${k}: ${v}`);
  }
  writeFileSync(cfgPath, `${lines.join('\n')}\n`);
  await indexMain(['--root', root, '--config', cfgPath, '--json']);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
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
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    state,
    config,
  };
}

const get = async (url: string, headers: Record<string, string> = {}) => {
  const r = await fetch(url, { headers });
  return { status: r.status, body: await r.json(), headers: r.headers };
};

void test('default deployment binds loopback with auth off (byte-compat defaults)', async () => {
  const config = await loadConfig({});
  assert.equal(config.server.bind || '127.0.0.1', '127.0.0.1');
  assert.ok(isLoopbackBind(config.server.bind || '127.0.0.1'));
  assert.ok(!config.server['auth-token']);
});

void test('non-loopback bind without a token is refused at startup (fail fast)', async () => {
  await assert.rejects(
    loadConfig({
      userConfig: {
        corpus: 'analyzed',
        server: { port: 8120, mcp: false, bind: '0.0.0.0' },
      },
    }),
    /non-loopback/,
  );
  // with a token the same bind is legal
  const config = await loadConfig({
    userConfig: {
      corpus: 'analyzed',
      server: { port: 8120, mcp: false, bind: '0.0.0.0', 'auth-token': 'sekret' },
    },
  });
  assert.equal(config.server['auth-token'], 'sekret');
});

void test('bearer auth: no/missing/wrong token -> 401 in the right shape; /health stays open', async (t) => {
  const { url } = await buildFixture(t, { 'auth-token': '"test-token-123"' });
  const noToken = await get(`${url}/v1/search?q=fee`);
  assert.equal(noToken.status, 401);
  assert.equal(noToken.body.error.code, 'auth-required');
  const wrong = await get(`${url}/v1/search?q=fee`, { authorization: 'Bearer wrong-token-xxx' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error.code, 'auth-required');
  const ok = await get(`${url}/v1/search?q=interchange fee`, {
    authorization: 'Bearer test-token-123',
  });
  assert.equal(ok.status, 200);
  // legacy route: 401 keeps the bare-string error shape
  const legacy = await get(`${url}/search?q=fee`);
  assert.equal(legacy.status, 401);
  assert.equal(typeof legacy.body.error, 'string');
  // admin write surface is protected too
  const admin = await get(`${url}/admin/reindex`);
  assert.equal(admin.status, 401);
  // liveness is never authenticated
  const health = await get(`${url}/health`);
  assert.equal(health.status, 200);
  // deepsearch jobs surface protected as well
  const jobs = await fetch(`${url}/v1/deepsearch/jobs`, { method: 'POST' });
  assert.equal(jobs.status, 401);
});

void test('rate limit: search bucket 429s with Retry-After; deepsearch bucket is separate', async (t) => {
  const { url } = await buildFixture(t, {
    'auth-token': '"test-token-123"',
    'rate-limit': '{ search-per-minute: 2, deepsearch-per-minute: 99 }',
  });
  const auth = { authorization: 'Bearer test-token-123' };
  const first = await get(`${url}/v1/search?q=fee`, auth);
  const second = await get(`${url}/v1/search?q=fee`, auth);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const third = await get(`${url}/v1/search?q=fee`, auth);
  assert.equal(third.status, 429);
  assert.equal(third.body.error.code, 'rate-limited');
  const retryAfter = Number(third.headers.get('retry-after'));
  assert.ok(
    Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60,
    `retry-after: ${retryAfter}`,
  );
  // the deepsearch bucket has its own budget: a POST that would 401/404 on content must
  // NOT be rate-limited by the search bucket
  const ds = await fetch(`${url}/v1/deepsearch`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'x' }),
  });
  assert.notEqual(ds.status, 429);
});

void test('rate limit unit: window resets and per-identity isolation', () => {
  const limiter = new RateLimiter(2, 2);
  const t0 = 1_000_000;
  assert.equal(limiter.take('search', 'a', t0).ok, true);
  assert.equal(limiter.take('search', 'a', t0 + 1).ok, true);
  const blocked = limiter.take('search', 'a', t0 + 2);
  if (blocked.ok) throw new Error('expected the bucket to block');
  assert.ok(blocked.retryAfterSeconds >= 1);
  // another identity is untouched
  assert.equal(limiter.take('search', 'b', t0 + 3).ok, true);
  // window rollover refills
  assert.equal(limiter.take('search', 'a', t0 + 61_000).ok, true);
});

void test('CORS: allowlisted origin gets headers, others get none; OPTIONS preflight', async (t) => {
  const { url } = await buildFixture(t, { 'cors-origins': '["http://127.0.0.1:5173"]' });
  const allowed = await fetch(`${url}/health`, { headers: { origin: 'http://127.0.0.1:5173' } });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');
  const denied = await fetch(`${url}/health`, { headers: { origin: 'http://evil.example' } });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  const preflight = await fetch(`${url}/v1/search?q=fee`, {
    method: 'OPTIONS',
    headers: { origin: 'http://127.0.0.1:5173' },
  });
  assert.equal(preflight.status, 204);
  const preflightDenied = await fetch(`${url}/v1/search?q=fee`, {
    method: 'OPTIONS',
    headers: { origin: 'http://evil.example' },
  });
  assert.equal(preflightDenied.status, 403);
});

void test('Authorization headers never leak through the log sink (redaction regression)', () => {
  const line =
    'http: 500 on GET /search (authorization: Bearer supersecrettoken123456): boom; api_key=abcdef123456';
  const out = redact(line, []);
  assert.doesNotMatch(out, /supersecrettoken123456/);
  assert.match(out, /\[REDACTED\]/);
  assert.equal(bearerFrom({ authorization: 'Bearer abc def' }), 'abc def');
  assert.equal(bearerFrom({ authorization: 'Basic xyz' }), null);
  assert.equal(bearerFrom({}), null);
});

void test('corsHeadersFor unit: no origin / empty allowlist -> no headers', () => {
  assert.deepEqual(corsHeadersFor(null, ['http://a']), {});
  assert.deepEqual(corsHeadersFor('http://a', []), {});
});

void test('?token= query parameter authenticates on every route (browser page access)', async (t) => {
  const { url } = await buildFixture(t, { 'auth-token': '"test-token-123"' });
  const viaQuery = await get(`${url}/v1/search?q=interchange fee&token=test-token-123`);
  assert.equal(viaQuery.status, 200, '/v1 accepts ?token=');
  const legacy = await get(`${url}/search?q=interchange fee&token=test-token-123`);
  assert.equal(legacy.status, 200, 'legacy route accepts ?token= too');
  const wrong = await get(`${url}/v1/search?q=fee&token=nope`);
  assert.equal(wrong.status, 401, 'a wrong query token is rejected');
  const both = await get(`${url}/v1/search?q=interchange fee&token=nope`, {
    authorization: 'Bearer test-token-123',
  });
  assert.equal(both.status, 200, 'the header wins when both credentials are present');
  // /health stays open regardless
  assert.equal((await get(`${url}/health?token=nope`)).status, 200);
  // unit: query fallback, blank query token ignored, Basic header falls through to it
  assert.equal(bearerFrom({}, new URL('http://x/?token=abc')), 'abc');
  assert.equal(bearerFrom({}, new URL('http://x/?token=%20')), null);
  assert.equal(bearerFrom({}, new URL('http://x/?q=fee')), null);
  assert.equal(bearerFrom({ authorization: 'Bearer hdr' }, new URL('http://x/?token=qry')), 'hdr');
  assert.equal(bearerFrom({ authorization: 'Basic xyz' }, new URL('http://x/?token=abc')), 'abc');
});
