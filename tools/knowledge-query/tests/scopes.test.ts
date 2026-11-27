// tests/scopes.test.ts — WI-E1 token scopes (improvement design §8): scoped entries gate
// the /v1 face by path prefix with 403 permission-denied; the env/single token keeps full
// access; unknown tokens still 401; the rate-limit key stays the token.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { codeForStatus } from '../src/v1.ts';
import { checkVisibility, type LibraryRegistry } from '../src/library.ts';

async function buildFixture(t: any, extraServer: string[]) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-scopes-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-a', 'core-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-a/core-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(
    path.join(ch, '001-sync.md'),
    'The sync window table lists escalation rates per program tier and region.',
  );
  writeFileSync(
    path.join(ch, '001-sync.yaml'),
    'seq: 1\nfile: 001-sync.md\ntitle: Sync Window Table\nsummary: fee rates per program\nkeywords: [sync, fee]\nsource: { pages: [4] }\n',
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
      'server:',
      ...(extraServer.length ? extraServer : ['  {}']),
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  return { root, cfgPath };
}

async function startService(t: any, root: string, cfgPath: string) {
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
  const addr = server.address() as { port: number } | null;
  return `http://127.0.0.1:${addr!.port}`;
}

const SCOPED = [
  '  auth-tokens:',
  '    - token: search-only-tok',
  '      scopes: [search]',
  '    - token: ds-tok',
  '      scopes: [search, deepsearch]',
];

void test('codeForStatus maps 403 to permission-denied', () => {
  assert.equal(codeForStatus(403), 'permission-denied');
});

void test('scoped token: allowed scope passes, missing scope 403s with the taxonomy envelope', async (t) => {
  const { root, cfgPath } = await buildFixture(t, SCOPED);
  const url = await startService(t, root, cfgPath);
  const auth = (tok: string) => ({ authorization: `Bearer ${tok}` });

  const ok = await fetch(`${url}/v1/search?q=sync&limit=2`, {
    headers: auth('search-only-tok'),
  });
  assert.equal(ok.status, 200);

  const denied = await fetch(`${url}/v1/deepsearch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('search-only-tok') },
    body: JSON.stringify({ q: 'x' }),
  });
  assert.equal(denied.status, 403);
  const body = await denied.json();
  assert.equal(body.error.code, 'permission-denied');
  assert.equal(body.error.detail?.scope, 'deepsearch');

  // deepsearch-scoped token passes where the search-only one was denied
  const okDs = await fetch(`${url}/v1/deepsearch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('ds-tok') },
    body: JSON.stringify({ q: 'x' }),
  });
  // deepsearch is unavailable without an LLM in this fixture — 503 is the availability
  // envelope, NOT a scope denial; the point is it got past 403
  assert.notEqual(okDs.status, 403);

  // graph scope: a scoped entry without graph 403s on /v1/graph
  const g = await fetch(`${url}/v1/graph/neighbors?id=term%3A0100`, {
    headers: auth('search-only-tok'),
  });
  assert.equal(g.status, 403);
});

void test('env single token keeps full access; unknown token still 401s', async (t) => {
  const { root, cfgPath } = await buildFixture(t, [...SCOPED, '  auth-token: master-tok']);
  const url = await startService(t, root, cfgPath);
  const auth = (tok: string) => ({ authorization: `Bearer ${tok}` });

  // the env token passes the scope gate (full access compat); the endpoint itself may
  // still 503 (concept map disabled in this fixture) — anything but 401/403 proves it
  const ok = await fetch(`${url}/v1/graph/neighbors?id=term%3A0100`, {
    headers: auth('master-tok'),
  });
  assert.notEqual(ok.status, 401);
  assert.notEqual(ok.status, 403);

  const bad = await fetch(`${url}/v1/search?q=x`, { headers: auth('nope') });
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).error.code, 'auth-required');

  // no token at all -> 401 on the /v1 face
  const none = await fetch(`${url}/v1/search?q=x`);
  assert.equal(none.status, 401);
});

void test('scoped config validates: duplicate tokens and unknown scopes fail at load', async (t) => {
  const { root } = await buildFixture(t, []);
  const bad1 = path.join(root, 'config-dup.yaml');
  writeFileSync(
    bad1,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data-1')}`,
      'embedding:',
      '  adapter: none',
      'server:',
      '  auth-tokens:',
      '    - token: a',
      '      scopes: [search]',
      '    - token: a',
      '      scopes: [graph]',
    ].join('\n'),
  );
  await assert.rejects(() => loadConfig({ userConfig: bad1 }), /unique tokens/);

  const bad2 = path.join(root, 'config-scope.yaml');
  writeFileSync(
    bad2,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data-2')}`,
      'embedding:',
      '  adapter: none',
      'server:',
      '  auth-tokens:',
      '    - token: a',
      '      scopes: [search, root]',
    ].join('\n'),
  );
  await assert.rejects(
    () => loadConfig({ userConfig: bad2 }),
    /subset of search\|deepsearch\|graph\|domain\|admin/,
  );
});

// WI-E2: HTTP MCP surface (JSON-RPC over POST), opt-in via server.mcp-http
void test('HTTP /mcp: initialize + tools/list over POST; notifications 204; parse error -32700', async (t) => {
  const { root, cfgPath } = await buildFixture(t, ['  mcp-http: true']);
  const url = await startService(t, root, cfgPath);
  const post = async (payload: any) =>
    fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });

  const init = await (
    await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
  ).json();
  assert.equal(init.id, 1);
  assert.ok(init.result?.serverInfo?.name, 'serverInfo present');

  const list = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
  assert.ok(Array.isArray(list.result?.tools) && list.result.tools.length >= 5);

  const notification = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notification.status, 204);

  const bad = await post('{not json');
  const badBody = await bad.json();
  assert.equal(badBody.error?.code, -32700);
});

void test('HTTP /mcp stays dark unless server.mcp-http is set', async (t) => {
  const { root, cfgPath } = await buildFixture(t, []);
  const url = await startService(t, root, cfgPath);
  const res = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  // no route -> the legacy 404 envelope (mcp-http defaults off)
  assert.equal(res.status, 404);
});

// ---- WI8: resource-level visibility (operation + subdomain + identity -> verdict) ----

const policyRegistry = (): LibraryRegistry =>
  ({
    version: 1,
    defaultLibrary: 'open',
    libraries: [
      { id: 'open', name: 'Open', access: { default: true } },
      { id: 'closed', name: 'Closed', access: { default: 'deny' } },
      {
        id: 'gated',
        name: 'Gated',
        access: { default: 'require-approval', readers: ['alice'], departments: ['finance'] },
      },
    ],
  }) as unknown as LibraryRegistry;

void test('checkVisibility honours default allow, deny, approval, readers, departments and admin', () => {
  const reg = policyRegistry();
  assert.equal(checkVisibility(reg, 'open', 'KnowledgeQueryApi__search'), 'allow');
  assert.equal(checkVisibility(reg, 'closed', 'KnowledgeQueryApi__search'), 'deny');
  // legacy boolean "not the default library" is not a deny policy
  const legacy = policyRegistry();
  legacy.libraries[0]!.access.default = false;
  assert.equal(checkVisibility(legacy, 'open', 'KnowledgeQueryApi__search'), 'allow');

  assert.equal(checkVisibility(reg, 'gated', 'KnowledgeQueryApi__search'), 'require-approval');
  assert.equal(
    checkVisibility(reg, 'gated', 'KnowledgeQueryApi__search', { user: 'alice' }),
    'allow',
  );
  assert.equal(
    checkVisibility(reg, 'gated', 'KnowledgeQueryApi__search', { department: 'finance' }),
    'allow',
  );
  assert.equal(
    checkVisibility(reg, 'gated', 'KnowledgeQueryApi__search', null, ['admin']),
    'allow',
  );
  assert.equal(checkVisibility(reg, 'unknown', 'KnowledgeQueryApi__search'), 'deny');
});

async function visibilityFixture(t: any) {
  const { root, cfgPath } = await buildFixture(t, []);
  const corpus = path.join(root, 'org-a', 'core-doc');
  const indexFile = path.join(root, 'index-data', 'kb.sqlite');
  const registryPath = path.join(root, 'libraries.yaml');
  writeFileSync(
    registryPath,
    [
      'version: 1',
      'defaultLibrary: open',
      'libraries:',
      ...['open', 'closed', 'gated'].map(
        (id) =>
          `  - id: ${id}\n    name: Library ${id}\n    storage: { provider: filesystem, location: ${root} }\n    profile: default\n    access: { default: ${id === 'open' ? 'true' : id === 'closed' ? 'deny' : 'require-approval'} }\n    index: { path: ${indexFile} }`,
      ),
      '',
    ].join('\n'),
  );
  const serviceCfg = path.join(root, 'service-visibility.yaml');
  writeFileSync(
    serviceCfg,
    [
      `corpus: ${root}`,
      `libraries: ${registryPath}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'telemetry:',
      `  root: ${path.join(root, 'telemetry')}`,
    ].join('\n'),
  );
  // Reuse the already-built index: all three libraries bind the same file.
  const config = await loadConfig({ userConfig: serviceCfg });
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
  const addr = server.address() as { port: number } | null;
  return { base: `http://127.0.0.1:${addr!.port}`, corpusRoot: root };
}

void test('library-scoped canonical ops map deny and require-approval to stable 403 codes', async (t) => {
  const { base, corpusRoot } = await visibilityFixture(t);
  const rpc = async (op: string, payload: any) => {
    const r = await fetch(`${base}/r/${op}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  const ok = await rpc('KnowledgeQueryApi__search', {
    q: 'sync',
    library: 'open',
    '@selection': 'total',
  });
  assert.equal(ok.status, 200, 'default policy still allows the open library');

  const denied = await rpc('KnowledgeQueryApi__search', { q: 'sync', library: 'closed' });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'nop.err.kq.policy.denied');

  const approval = await rpc('KnowledgeQueryApi__search', { q: 'sync', library: 'gated' });
  assert.equal(approval.status, 403);
  assert.equal(approval.body.code, 'nop.err.kq.policy.approval-required');
  const key = approval.body.errors?.workitemKey;
  assert.match(String(key), /^approval-gated-[0-9a-f]{16}$/);
  const workdir = path.join(corpusRoot, 'workitems');
  assert.ok(existsSync(workdir), 'workitem written under the library workdir');
  const files = readdirSync(workdir).filter((f) => f.endsWith('.yaml'));
  assert.ok(files.includes(`${key}.yaml`));
  const yamlText = readFileSync(path.join(workdir, `${key}.yaml`), 'utf8');
  assert.match(yamlText, /kind: policy-approval/);
  assert.match(yamlText, /library: "gated"/);

  // A repeated request reuses the same stable key — no duplicate workitem.
  const again = await rpc('KnowledgeQueryApi__search', { q: 'sync', library: 'gated' });
  assert.equal(again.body.errors?.workitemKey, key);
  assert.equal(readdirSync(workdir).filter((f) => f.endsWith('.yaml')).length, 1);

  // Selection operations filter by the same verdict.
  const libs = await rpc('KnowledgeQueryApi__libraries', {
    '@selection': 'default,libraries{id}',
  });
  assert.equal(libs.status, 200);
  assert.deepEqual(
    libs.body.data.libraries.map((l: any) => l.id),
    ['open'],
  );
});
