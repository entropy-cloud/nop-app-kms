// tests/http.test.ts — REST surface on a real port: GET/POST /search contract +
// roundtrip consistency, /health, /stats freshness parity with the index CLI, 400/404/503
// paths, read-only index handle.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer, parseSearchRequest, openReadOnly } from '../src/http.ts';
import { openStore } from '../src/store.ts';
import { loadConfig } from '../src/config.ts';
import { buildOpenApiDocument } from '../src/openapi.ts';

async function buildFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-http-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-b', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'The sync window table lists rates per program tier and region.',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nsummary: fee rates per program\nkeywords: [sync, fee]\nsource: { pages: [4, 5] }\n',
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
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  return { root, cfgPath };
}

async function startService(
  t: any,
  root: string,
  cfgPath: string,
  { buildIndex = true }: { buildIndex?: boolean } = {},
) {
  if (buildIndex) await indexMain(['--root', root, '--config', cfgPath, '--json']);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0; // ephemeral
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
  return { state, url: `http://127.0.0.1:${addr!.port}`, config };
}

const get = async (url: string) => {
  const r = await fetch(url);
  return { status: r.status, body: await r.json() };
};
const post = async (url: string, payload: any) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
};

void test('/health returns 200 even without an index', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-http-noindex-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(cfgPath, `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\n`);
  const { url } = await startService(t, root, cfgPath, { buildIndex: false });
  const { status, body } = await get(`${url}/health`);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.index.present, false);
});

void test('/search without an index returns 503 with guidance', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-http-noindex2-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(cfgPath, `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\n`);
  const { url } = await startService(t, root, cfgPath, { buildIndex: false });
  const { status, body } = await get(`${url}/search?q=x`);
  assert.equal(status, 503);
  assert.match(body.error, /index\.ts/);
});

void test('GET and POST /search agree (roundtrip consistency)', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const got = await get(`${url}/search?q=${encodeURIComponent('sync window table')}&limit=3`);
  assert.equal(got.status, 200);
  assert.ok(got.body.results.length >= 1);
  const posted = await post(`${url}/search`, { q: 'sync window table', limit: 3 });
  assert.equal(posted.status, 200);
  // timings are naturally non-deterministic; the payload contract must roundtrip exactly
  assert.deepEqual(posted.body.results, got.body.results, 'results identical');
  assert.deepEqual(
    {
      degraded: posted.body.degraded,
      rerankMode: posted.body.rerankMode,
      total: posted.body.total,
    },
    { degraded: got.body.degraded, rerankMode: got.body.rerankMode, total: got.body.total },
  );
  const CONTRACT = [
    'doc',
    'class',
    'chapter_file',
    'kind',
    'title',
    'pages',
    'score',
    'summary_snippet',
    'text_snippet',
    'source',
  ];
  for (const hit of got.body.results) {
    for (const key of CONTRACT) assert.ok(key in hit, `contract field ${key}`);
    assert.ok(hit.source.text_hash && hit.source.pages.length >= 1, 'provenance in payload');
  }
});

void test('GET convenience filters (class/org/kind) compose into the filter', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const hit = await get(`${url}/search?q=sync%20window&org=org-b`);
  assert.equal(hit.status, 200);
  assert.ok(hit.body.results.length >= 1);
  assert.equal(hit.body.results[0].doc, 'org-b/fee-doc');
  const miss = await get(`${url}/search?q=sync%20window&org=org-a`);
  assert.equal(miss.body.total, 0, 'org filter excludes the doc');
});

void test('bad requests return 400 with reasons', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  assert.equal((await get(`${url}/search`)).status, 400, 'missing q');
  assert.equal((await get(`${url}/search?q=x&limit=0`)).status, 400, 'limit out of range');
  assert.equal(
    (await get(`${url}/search?q=x&filter=not-json`)).status,
    400,
    'malformed filter json',
  );
  const badFilter = await post(`${url}/search`, {
    q: 'x',
    filter: { field: 'evil', operator: '=', value: '1' },
  });
  assert.equal(badFilter.status, 400, 'whitelist violation');
  assert.equal((await get(`${url}/nope`)).status, 404, 'unknown route');
});

void test('/stats freshness matches what the index CLI produced', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url, state } = await startService(t, root, cfgPath);
  const { status, body } = await get(`${url}/stats`);
  assert.equal(status, 200);
  assert.equal(body.index.docs, 1);
  assert.equal(body.freshness.walked, 1);
  assert.equal(body.freshness.stale.length, 0);
  assert.equal(body.index.chunk_count, state.store!.docChunkCount('org-b/fee-doc'));
  assert.ok(body.index.chunk_count >= 1);
  assert.ok(body.freshness.last_index_at, 'last index timestamp present');
});

void test('parseSearchRequest: merges flat params with a filter json param', () => {
  const opts = parseSearchRequest(
    {
      q: 'fee',
      class: 'D',
      org: 'org-a',
      filter: JSON.stringify({ field: 'kind', operator: '=', value: 'image-text' }),
    },
    {},
  );
  assert.equal(opts.q, 'fee');
  assert.equal(opts.filter.operator, 'AND');
  // outer AND: [flat-AND(class, org), kind]
  assert.equal(opts.filter.conditions.length, 2);
  assert.equal(opts.filter.conditions[1].field, 'kind');
});

void test('the service index handle is read-only', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { state } = await startService(t, root, cfgPath);
  assert.throws(
    () =>
      state
        .store!.db.prepare('INSERT INTO docs VALUES (?,?,?,?,?,?)')
        .run('x', null, null, null, 0, 0),
    /readonly/,
  );
});

// The query service opens the index read-only while index.ts may be writing it
// incrementally (reachable from the analyzed-pipeline S5 handoff). A reader that collides
// with that writer must wait for busy_timeout rather than fail with SQLITE_BUSY — the
// read-only handle never runs SCHEMA, so the pragma has to be applied explicitly.
void test('openReadOnly: a read handle keeps working while a writer commits', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-concurrent-'));
  try {
    const dbPath = path.join(dir, 'kb.sqlite');
    const seed = openStore(dbPath);
    seed.upsertDoc({
      target: 'org-a/specs/doc',
      docClass: 'D',
      s5At: 's5',
      contentVersion: 'v1',
      chunks: [
        {
          chapterFile: '001.md',
          kind: 'text',
          ord: 0,
          title: 'VSS',
          summary: '',
          keywords: [],
          pages: [1],
          breadcrumb: [],
          text: 'VSS token service provisions access tokens.',
        },
      ],
    });
    seed.close();

    const reader = openReadOnly(dbPath, 'trigram');
    const writer = openStore(dbPath);
    writer.transaction(() => {
      writer.db.prepare("INSERT OR REPLACE INTO index_meta(key,value) VALUES ('probe','1')").run();
    });
    assert.equal(reader.docCount(), 1, 'read handle still answers after a concurrent commit');
    writer.close();
    reader.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- WI8 traceability surface (additive): /v1 scope mapping and machine-readable
// surface invariants. ----

void test('/v1/traceability routes require the search scope (403 without it)', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-http-tracescope-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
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
      '  auth-tokens:',
      '    - token: graph-only-tok',
      '      scopes: [graph]',
    ].join('\n'),
  );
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
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  const res = await fetch(`${base}/v1/traceability/gaps`, {
    headers: { authorization: 'Bearer graph-only-tok' },
  });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.error.code, 'permission-denied');
  assert.match(body.error.message, /'search' scope/);
});

void test('openapi.json describes the /v1/traceability surface with resolvable refs', () => {
  const doc = buildOpenApiDocument() as any;
  for (const p of [
    '/v1/traceability/requirement/{id}',
    '/v1/traceability/gaps',
    '/v1/traceability/symbol/{ref}',
  ]) {
    assert.ok(doc.paths[p], `missing openapi path ${p}`);
    assert.ok(doc.paths[p].get, `missing GET operation for ${p}`);
    assert.ok(doc.paths[p].get.responses['200'], `missing 200 response for ${p}`);
  }
  // every local $ref resolves inside components/schemas
  const walk = (node: any): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (typeof node.$ref === 'string') {
      assert.match(node.$ref, /^#\/components\/schemas\/(.+)$/);
      assert.ok(doc.components.schemas[node.$ref.split('/').pop()], `unresolved ref ${node.$ref}`);
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(doc);
});
