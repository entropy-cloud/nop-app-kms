// tests/console.test.ts — WI-6 regression: request-level overrides (whitelist + 400s),
// default /search contract compatibility, /stats v2 aggregates, /chapter gating and
// traversal protection, static hosting, /baseline truth parity.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer, parseSearchRequest } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { loadRegistry } from '../src/library.ts';
import { createMcpHandler } from '../src/mcp.ts';
import { loadWikiPages, lookupWikiKey, lookupWikiPage, wikiKey, wikiStatus } from '../src/wiki.ts';
import {
  KnowledgeObjectStore,
  type KnowledgeObject,
  type ObjectAnchor,
} from '../src/knowledge-objects.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');

async function startService(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-console-'));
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
    'The sync window table lists rates per program tier and region. Detailed tier two follows here.',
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
  const config = await loadConfig({ userConfig: cfgPath });
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const server = await startHttpServer(state, {
    port: 0,
    baselinePath: path.join(PKG, 'tests', 'fixtures', 'queries.yaml'),
  });
  t.after(() => {
    server.close();
    state.close();
  });
  const addr = server.address() as { port: number } | null;
  return { state, url: `http://127.0.0.1:${addr!.port}` };
}

const post = async (url: string, payload: any) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
};
const get = async (url: string) => {
  const r = await fetch(url);
  let body = null;
  const type = r.headers.get('content-type') || '';
  body = type.includes('json') ? await r.json() : await r.text();
  return { status: r.status, body, type };
};

void test('overrides: each whitelisted parameter changes the request, invalid values 400', async (t) => {
  const { url } = await startService(t);
  const base = { q: 'sync window table', limit: 3 };
  // valid overrides accepted
  for (const extra of [
    { channels: { text: true, vector: false } },
    { weights: { text: 1, vector: 0 } },
    { 'rrf-k': 30 },
    { 'candidate-factor': 5 },
    { 'mmr-lambda': 0.4 },
    { rerank: false },
    { debug: true },
  ]) {
    const r = await post(url + '/search', { ...base, ...extra });
    assert.equal(r.status, 200, `override accepted: ${JSON.stringify(extra)}`);
  }
  // invalid overrides rejected
  for (const extra of [
    { channels: { text: true, audio: true } },
    { channels: { text: 'yes' } },
    { weights: { text: -1 } },
    { weights: { text: 1, side: 0 } },
    { 'rrf-k': 0 },
    { 'rrf-k': 1.5 },
    { 'candidate-factor': -3 },
    { 'mmr-lambda': 1.4 },
    { rerank: 'off' },
  ]) {
    const r = await post(url + '/search', { ...base, ...extra });
    assert.equal(
      r.status,
      400,
      `override rejected: ${JSON.stringify(extra)} -> ${JSON.stringify(r.body)}`,
    );
  }
  // GET query-string overrides work too
  const g = await get(`${url}/search?q=sync&channels=text&rrf-k=45`);
  assert.equal(g.status, 200);
  const bad = await get(`${url}/search?q=sync&channels=audio`);
  assert.equal(bad.status, 400);
});

void test('default /search response keeps the WI-3 contract (byte-compatible field set)', async (t) => {
  const { url } = await startService(t);
  const r = await post(url + '/search', { q: 'sync window table', limit: 3 });
  assert.equal(r.status, 200);
  const keys = Object.keys(r.body).sort();
  // WI-DM3 amendment: a glossary HIT may add exactly one top-level field
  // (`understanding`); a miss must keep the WI-3 field set byte-identical
  const base = ['degraded', 'rerankMode', 'results', 'returned', 'timings', 'total', 'usage'];
  assert.ok(
    keys.every((k) => base.includes(k) || k === 'understanding') &&
      base.every((k) => keys.includes(k)),
    `contract + usage + returned (+ understanding on hit only), got ${keys.join(',')}`,
  );
  if (keys.includes('understanding')) {
    assert.deepEqual(Object.keys(r.body.understanding).sort(), ['expansions', 'terms']);
  }
  assert.equal(
    r.body.total,
    r.body.returned || r.body.results.length,
    'with embedding off, fused pool == returned',
  );
  for (const hit of r.body.results) {
    assert.equal('debug' in hit, false, 'no debug payload without debug=true');
    assert.deepEqual(Object.keys(hit).sort(), [
      'breadcrumb',
      'chapter_file',
      'class',
      'doc',
      'kind',
      'pages',
      'score',
      'source',
      'summary_snippet',
      'text_snippet',
      'title',
    ]);
  }
});

void test('debug=true carries the full per-hit and top-level debug schema', async (t) => {
  const { url } = await startService(t);
  const r = await post(url + '/search', { q: 'sync window table', limit: 3, debug: true });
  for (const key of ['degraded', 'rerankMode', 'timings'])
    assert.ok(key in r.body, `top-level ${key}`);
  for (const key of ['textMs', 'vectorMs', 'fusionMs', 'rerankMs', 'postMs', 'totalMs']) {
    assert.ok(key in r.body.timings, `timings.${key}`);
  }
  for (const hit of r.body.results) {
    const d = hit.debug;
    assert.ok(d, 'hit debug present');
    assert.ok(Number.isInteger(d.id));
    assert.ok(d.channels && Object.keys(d.channels).length >= 1);
    for (const ch of Object.values<any>(d.channels)) {
      assert.ok(ch.rank >= 1 && typeof ch.raw === 'number');
    }
    assert.ok(d.fusion >= 0 && d.fusion <= 1);
    assert.ok(d.rerank_score >= 0 && d.rerank_score <= 1);
    assert.equal(typeof d.mmr_kept, 'boolean');
  }
});

void test('/stats v2 aggregates: chunk kinds, vectors, bytes, build meta', async (t) => {
  const { url, state } = await startService(t);
  const r = await get(`${url}/stats`);
  assert.equal(r.status, 200);
  assert.equal(r.body.chunks.total, r.body.chunks.text + r.body.chunks.image_text);
  const countRow = state.store!.db.prepare('SELECT COUNT(*) n FROM chunks').get() as unknown as {
    n: number;
  };
  assert.equal(r.body.chunks.total, countRow.n);
  assert.deepEqual(r.body.vectors, { count: 0, dims: [] }, 'adapter none -> no vectors');
  assert.ok(r.body.index_bytes > 0);
  assert.ok(r.body.build.last_index_at);
  assert.ok(r.body.build.fts_tokenizer, 'trigram');
  // freshness contract (v1 fields) untouched
  assert.ok('indexed' in r.body.freshness && 'stale' in r.body.freshness);
  // walked is a COUNT, not the walk list — the console renders it as indexed/walked
  assert.equal(typeof r.body.freshness.walked, 'number', 'freshness.walked is a number');

  // coverage + distribution + service aggregates (console core statistics)
  assert.equal(r.body.coverage.chunks, r.body.chunks.total);
  assert.ok(r.body.coverage.pct >= 0 && r.body.coverage.pct <= 100, 'coverage pct in [0,100]');
  assert.ok(Array.isArray(r.body.distribution.byOrg), 'per-org distribution');
  for (const org of r.body.distribution.byOrg) {
    assert.ok(typeof org.org === 'string' && org.chunks > 0 && org.docs > 0);
  }
  assert.ok(Array.isArray(r.body.distribution.byClass) && r.body.distribution.byClass.length > 0);
  assert.ok(Array.isArray(r.body.distribution.byKind));
  assert.ok(typeof r.body.service.requests_served === 'number', 'service counters exposed');
  assert.ok(r.body.service.latency && 'p50' in r.body.service.latency);
});

void test('/chapter: happy path, S5 gate 404, traversal 403, sidecar meta included', async (t) => {
  const { url } = await startService(t);
  const ok = await get(`${url}/chapter?doc=org-b/fee-doc&file=001-fee.md`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.title, 'Sync Window Table');
  assert.deepEqual(ok.body.pages, [4, 5]);
  assert.ok(ok.body.text.includes('sync window table'));
  const gated = await get(`${url}/chapter?doc=nonexistent/doc&file=001-x.md`);
  assert.equal(gated.status, 404, 'S5-done gate');
  const trav1 = await get(`${url}/chapter?doc=org-b/fee-doc&file=../state.yaml`);
  assert.equal(trav1.status, 403, 'traversal blocked (non-md)');
  const trav2 = await get(`${url}/chapter?doc=org-b/fee-doc&file=..%2F..%2Fsecrets.md`);
  assert.ok([400, 403].includes(trav2.status), 'encoded traversal blocked');
  // doc-level traversal (2026-10-19 audit P2-1): the file check alone did not stop
  // doc=../.. — path.join normalizes it INTO an escape before the prefix check.
  const trav3 = await get(`${url}/chapter?doc=../..&file=whatever.md`);
  assert.equal(trav3.status, 400, 'doc traversal blocked');
  const missing = await get(`${url}/chapter?doc=org-b/fee-doc&file=999-nope.md`);
  assert.equal(missing.status, 404);
});

void test('/search kinds whitelist is the CHUNK_KINDS single source (audit P2-8)', async (t) => {
  const { url } = await startService(t);
  // question-view chunks are indexed + embedded (WI-EX9); before the single source they
  // were unreachable because the request whitelist was a hand-written 3-item list.
  const qv = await get(`${url}/search?q=sync&kinds=question-view`);
  assert.equal(qv.status, 200, 'question-view is requestable');
  const wiki = await get(`${url}/search?q=sync&kinds=wiki`);
  assert.equal(wiki.status, 200, 'wiki is requestable through the same single source');
  const bogus = await get(`${url}/search?q=x&kinds=bogus`);
  assert.equal(bogus.status, 400, 'unknown kind rejected');
  assert.ok(String(bogus.body.error ?? '').includes('bogus'), 'error names the offender');
});

void test('registry feature keys are closed: features.wiki is typed, unknown keys rejected', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-wiki-registry-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const registryPath = path.join(root, 'libraries.yaml');
  const config = {
    corpus: root,
    index: { root: path.join(root, 'index-data') },
    libraries: registryPath,
  };
  const write = (features: string) => {
    writeFileSync(
      registryPath,
      [
        'version: 1',
        'defaultLibrary: default',
        'libraries:',
        '  - id: default',
        '    name: Default',
        `    storage: { provider: filesystem, location: ${root} }`,
        '    layout: analyzed-pipeline-v1',
        '    profile: default',
        '    access: { default: true }',
        '    index: { path: index-data/default/kb.sqlite }',
        features,
      ].join('\n'),
    );
  };

  write('    features: { wiki: true, entryCondition: published-after-human-ruling }');
  const enabled = loadRegistry(config, root);
  assert.equal(enabled.libraries[0].features?.wiki, true);
  write('    features: { bogus: true }');
  assert.throws(() => loadRegistry(config, root), /unknown features key: bogus/);
  write('    features: { wiki: not-a-boolean }');
  assert.throws(() => loadRegistry(config, root), /features\.wiki must be a boolean/);
});

void test('features.wiki plumbs through index: only published anchored pages are searchable as kind=wiki', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-wiki-index-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const target = 'org-b/fee-doc';
  const doc = path.join(root, ...target.split('/'));
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  const body = 'The sync window table lists rates per program tier and region.';
  mkdirSync(path.join(doc, 'conversion'), { recursive: true });
  writeFileSync(
    path.join(doc, 'conversion', 'full.md'),
    `<a id="pdf-page-13"></a>${body}<a id="pdf-page-14"></a>\nnext\n`,
  );
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(path.join(ch, '001-fee.md'), 'chapter body');
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nsource: { pages: [13] }\n',
  );
  const wikiDir = path.join(root, 'wiki', ...target.split('/'));
  mkdirSync(path.join(wikiDir, 'pages'), { recursive: true });
  const uri = `analyzed://${target}/pdf-page-13#chars=0-${body.length}`;
  writeFileSync(
    path.join(wikiDir, 'pages', 'published.md'),
    `# Synced Window\n\nwikianchorunique published narrative.\n\n## Sources\n\n- \`${uri}\`\n`,
  );
  writeFileSync(path.join(wikiDir, 'pages', 'draft.md'), '# Draft\n\ndraft-leak-only\n');
  writeFileSync(
    path.join(wikiDir, 'wiki-state.yaml'),
    [
      'version: 1',
      'sourceKernel: sk-wiki',
      'compileKey: cp-wiki',
      'pages:',
      '  - { path: pages/published.md, trust: published }',
      '  - { path: pages/draft.md, trust: draft }',
      'lineage:',
      '  - { page: pages/published.md, sourceKernel: sk-wiki, compileKey: cp-wiki, publishRunId: run-wiki }',
    ].join('\n'),
  );
  const registryPath = path.join(root, 'libraries.yaml');
  writeFileSync(
    registryPath,
    [
      'version: 1',
      'defaultLibrary: default',
      'libraries:',
      '  - id: default',
      '    name: Default',
      `    storage: { provider: filesystem, location: ${root} }`,
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      '    index: { path: index-data/default/kb.sqlite }',
      '    features: { wiki: true, entryCondition: published-after-human-ruling }',
    ].join('\n'),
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
      `libraries: ${registryPath}`,
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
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
  const addr = server.address() as { port: number } | null;
  const hit = await get(`http://127.0.0.1:${addr!.port}/search?q=synced&kinds=wiki`);
  assert.equal(hit.status, 200, 'wiki passes the /search kinds whitelist');

  const rows = state
    .store!.db.prepare(
      "SELECT kind, chapter_file, pages, title, summary, keywords, text FROM chunks WHERE kind = 'wiki'",
    )
    .all() as any[];
  assert.equal(rows.length, 1, 'the published page produced exactly one wiki chunk');
  const row = rows[0];
  assert.equal(row.chapter_file, '001-fee.md', 'chapterFile hydrated from resolvable evidence');
  assert.deepEqual(JSON.parse(row.pages), [13]);
  assert.match(row.title, /^Wiki: /);
  assert.match(row.summary, /compileKey=cp-wiki/);
  assert.match(row.summary, /run=run-wiki/);
  assert.ok(JSON.parse(row.keywords).includes('wiki'));
  assert.match(row.text, /published narrative/);
  assert.equal(
    (
      state
        .store!.db.prepare("SELECT COUNT(*) n FROM chunks WHERE text LIKE '%draft-leak-only%'")
        .get() as { n: number }
    ).n,
    0,
    'under_review/ drafts never enter the index',
  );

  // Same corpus, no opt-in: the index has no wiki chunks at all.
  writeFileSync(
    registryPath,
    readFileSync(registryPath, 'utf8').replace(/^ {4}features: .*$/m, ''),
  );
  writeFileSync(cfgPath, readFileSync(cfgPath, 'utf8').replace('index-data', 'index-data-off'));
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  const offState = await ServiceState.open({
    config: await loadConfig({ userConfig: cfgPath }),
    root,
    indexRoot: path.join(root, 'index-data-off'),
    log: () => {},
  });
  t.after(() => {
    offState.close();
  });
  assert.equal(
    (
      offState.store!.db.prepare("SELECT COUNT(*) n FROM chunks WHERE kind = 'wiki'").get() as {
        n: number;
      }
    ).n,
    0,
    'without features.wiki the index is byte-identical to the pre-wiki build',
  );
});

void test('static hosting: the built bundle is served and nothing outside it is', async (t) => {
  const { url } = await startService(t);
  const built = existsSync(path.join(PKG, 'public', '_assets', 'index.html'));
  const page = await get(url + '/');
  if (built) {
    assert.equal(page.status, 200, 'bundle served when built');
    assert.equal(page.type, 'text/html; charset=utf-8');
    assert.ok(page.body.includes('root'), 'the React mount point is served');
    const js = page.body.match(/assets\/[A-Za-z0-9._-]+\.js/);
    assert.ok(js, 'the page references the bundle');
    const asset = await get(url + '/' + js[0]);
    assert.equal(asset.status, 200, 'the js bundle is served');
    assert.match(asset.type, /javascript/);
  } else {
    // a service started on a package whose bundle was never built must say so plainly
    assert.equal(page.status, 503, 'an unbuilt console reports a build instruction');
    assert.match(page.body.error || '', /build/i);
  }
  // nothing outside the assets dir is reachable, however it is encoded
  for (const p of [
    'assets/../src/config.ts',
    'assets/..%2fsrc%2fconfig.ts',
    'package.json',
    'src/config.ts',
  ]) {
    const r = await get(url + '/' + p);
    assert.ok([400, 403, 404].includes(r.status), `traversal blocked: ${p} -> ${r.status}`);
  }
});

void test('/baseline serves the parsed fixture; nested expectations survive', async (t) => {
  const { url } = await startService(t);
  const r = await get(url + '/baseline');
  assert.equal(r.status, 200);
  // parsed server-side: the nested expect blocks are the whole point, and a line-oriented
  // client parser silently mis-read them
  assert.ok(Array.isArray(r.body.queries), 'served as structured JSON');
  const byId = new Map<number, any>(r.body.queries.map((q: any): [number, any] => [q.id, q]));
  assert.equal(byId.get(1)!.q, 'sync window table');
  const crossLingual = byId.get(9)!;
  assert.equal(crossLingual.expect.top_doc, undefined, '#9 has no FTS-only expectation');
  // WI-DM4 unfroze the zero-total contract: cross-lingual sentinels now carry min_total
  assert.equal(crossLingual.expect.degraded.min_total, 1, 'degraded block parsed');
  assert.ok(crossLingual.expect.live.top_doc, 'live block parsed');
});

void test('parseSearchRequest: override channels reach opts.channels', () => {
  const opts = parseSearchRequest({}, { q: 'x', channels: { text: true, vector: false } });
  assert.deepEqual(opts.channels, { text: true, vector: false });
  assert.equal(opts.overrides.channels.text, true);
});

// ---------- /admin/reindex (console write surface) ----------

// A real child-process run over a throwaway corpus: the endpoint's contract is that a
// guarded async job starts, is single-flight, streams its log, and reloads the service's
// store + in-process vectors on success.
async function withReindex(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-reindex-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(ch, '001-ch.md'),
    'The sync window table lists rates per program tier and region. Detailed tier two follows here.',
  );
  writeFileSync(
    path.join(ch, '001-ch.yaml'),
    'seq: 1\nfile: 001-ch.md\ntitle: Sync Window Table\nsummary: fee rates per program\nkeywords: [sync, fee]\nsource: { pages: [4, 5] }\n',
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
  const config = await loadConfig({ userConfig: cfgPath });
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const { createReindexJob } = await import('../src/http.ts');
  const runner = createReindexJob(state, {
    indexScript: path.join(PKG, 'index.ts'),
    cwd: root,
    log: () => {},
    // pin the child at the throwaway corpus: without this the child inherits the package
    // defaults and rebuilds the REAL index
    args: ['--root', root, '--config', cfgPath],
  });
  const server = await startHttpServer(state, {
    port: 0,
    baselinePath: null,
    reindexRunner: runner,
  });
  t.after(() => {
    server.close();
    state.close();
  });
  const addr = server.address() as { port: number } | null;
  return { state, url: `http://127.0.0.1:${addr!.port}` };
}

async function waitJobDone(url: string, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const g = await get(`${url}/admin/reindex?tail=50`);
    if (g.body.status !== 'running') return g.body;
    if (Date.now() > deadline) throw new Error(`reindex still running after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

void test('/admin/reindex: unconfirmed POST is refused before any work happens', async (t) => {
  const { url } = await withReindex(t);
  const r = await post(`${url}/admin/reindex`, {});
  assert.equal(r.status, 400, 'no confirm -> 400');
  assert.match(r.body.error, /confirm/i);
  const r2 = await post(`${url}/admin/reindex`, { confirm: 'yes' });
  assert.equal(r2.status, 400, 'only boolean true counts');
});

void test('/admin/reindex: a run starts, streams its log, and completes', async (t) => {
  const { state, url } = await withReindex(t);
  const r = await post(`${url}/admin/reindex`, { confirm: true });
  assert.equal(r.status, 202, 'accepted');
  assert.equal(r.body.status, 'running');
  assert.equal(r.body.mode, 'incremental');

  const idle = await post(`${url}/admin/reindex`, { confirm: true });
  assert.equal(idle.status, 409, 'single flight while one is running');

  const untilDone = await waitJobDone(url);
  assert.equal(untilDone.status, 'done');
  assert.equal(untilDone.exit_code, 0);
  assert.ok(
    untilDone.lines.some((l: any) => l.includes('index:')),
    'child output captured',
  );
  assert.equal(state.reindex.status, 'done', 'service state updated');

  const cancelled = await fetch(`${url}/admin/reindex`, { method: 'DELETE' }).then((x) => x.json());
  assert.ok('error' in cancelled, 'DELETE with nothing running is a no-op error, not a crash');
});

void test('/admin/reindex: force mode requests a full rebuild', async (t) => {
  const { url } = await withReindex(t);
  const r = await post(`${url}/admin/reindex`, { confirm: true, force: true });
  assert.equal(r.status, 202);
  assert.equal(r.body.mode, 'force');
  const bad = await post(`${url}/admin/reindex`, { confirm: true, force: 'yes' });
  assert.equal(bad.status, 400, 'force must be boolean');
  // drain the child, or its stdio pipes keep the test process alive
  const done = await waitJobDone(url);
  assert.equal(done.status, 'done', 'the force run completes on this corpus');
});

void test('/admin/reindex: cancel moves a running job out of running', async (t) => {
  const { url } = await withReindex(t);
  await post(`${url}/admin/reindex`, { confirm: true, force: true });
  const del = await fetch(`${url}/admin/reindex`, { method: 'DELETE' }).then((x) => x.json());
  assert.ok(!del.error, 'DELETE on a running job succeeds');
  const after = await waitJobDone(url).catch(() => ({ status: 'unknown' }));
  assert.notEqual(after.status, 'running', 'the job is not left running after cancel');
  const idle = await fetch(`${url}/admin/reindex`, { method: 'DELETE' }).then((x) => x.json());
  assert.ok(idle.error, 'a second DELETE with nothing running is a clean no-op');
});

void test('/admin/reindex: 501 when the server has no runner attached', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-norunner-'));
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
  const addr = server.address() as { port: number } | null;
  const u = `http://127.0.0.1:${addr!.port}`;
  assert.equal((await post(`${u}/admin/reindex`, { confirm: true })).status, 501);
  assert.equal((await get(`${u}/admin/reindex`)).status, 501);
});

void test('reloadIndex: the in-process vector map is refreshed after an index update', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-reload-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org', 'doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org/doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  const sidecar = (seq: any, file: any, title: any) =>
    `seq: ${seq}\nfile: ${file}\ntitle: ${title}\nsummary: s\nkeywords: []\nsource: { pages: [${seq}] }\n`;
  // one chapter first: the service opens and caches exactly one vector
  writeFileSync(
    path.join(ch, '001-ch.md'),
    'The sync window table lists rates per program tier and region.',
  );
  writeFileSync(path.join(ch, '001-ch.yaml'), sidecar(1, '001-ch.md', 'Sync Window Table'));
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      // hash, not none: with none the service builds no vector map at all and there is
      // nothing to go stale
      '  adapter: hash',
    ].join('\n'),
  );

  assert.equal(
    await indexMain(['--root', root, '--config', cfgPath, '--json']),
    0,
    'index built first',
  );
  const config = await loadConfig({ userConfig: cfgPath });
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  t.after(() => {
    state.close();
  });
  assert.equal(state.store!.vectorCount(), 1, 'one vector in the built index');
  assert.equal(state.vectors!.size, 1, 'the service cached it in process');

  // now a second chapter lands, exactly as a reindex run would produce it
  writeFileSync(
    path.join(ch, '002-ch.md'),
    'Response code 05 means Do Not Honor per the session-b rules.',
  );
  writeFileSync(path.join(ch, '002-ch.yaml'), sidecar(2, '002-ch.md', 'Response Codes'));
  assert.equal(
    await indexMain(['--root', root, '--config', cfgPath, '--json']),
    0,
    'incremental refresh',
  );

  assert.equal(state.store!.vectorCount(), 2, 'the store reads the committed vector');
  assert.equal(state.vectors!.size, 1, 'but the in-process map is still stale — this is the bug');
  // so a search that relies on the cached map cannot see chunk 2
  // the stale map does not contain the new chunk. Search still returns it — the FTS channel
  // reads the store directly — so the effect is confined to the vector channel: a lower
  // score with no error, which is exactly why it goes unnoticed.
  const idRow = state
    .store!.db.prepare("SELECT id FROM chunks WHERE chapter_file = '002-ch.md'")
    .get() as unknown as { id: number };
  const newId = idRow.id;
  assert.ok(!state.vectors!.has(newId), 'the new chunk has no cached vector');
  assert.equal(state.store!.loadVectors().size, 2, 'the store itself sees both');

  const r = state.reloadIndex({ tokenizer: 'trigram' });
  assert.equal(r.vectors, 2, 'reloadIndex picks both vectors up');
  assert.equal(state.vectors!.size, 2, 'the in-process map is refreshed');
  assert.equal(state.walkCache, null, 'freshness cache invalidated so /stats re-walks');
  // the previous handle is parked, not closed — closing it would abort a search that is
  // mid-flight when reloadIndex runs from the job callback
  assert.equal(state.supersededStores.length, 1, 'the displaced handle is parked for shutdown');
  const parked = state.supersededStores[0];
  assert.equal(parked.vectorCount(), 2, 'the parked handle still answers its snapshot');
  state.close();
  assert.throws(() => parked.vectorCount(), /not open/, 'shutdown closes parked handles too');
});

// ---------- page contrast contract ----------

// The console was rebuilt as a light, business-facing theme after feedback that the dark
// palette was unreadable. What matters mechanically is that BOTH palettes keep every text
// token at >= 4.5:1 against the surface it is painted on (WCAG AA) — a text token that
// regresses below that is what "cannot be read clearly" looks like.
function contrast(fg: string, bg: string) {
  const lum = (h: string) => {
    const c = [1, 3, 5]
      .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

void test('page: both themes carry an AA-passing text palette', async () => {
  const css = await (
    await import('node:fs/promises')
  ).readFile(path.join(PKG, 'web', 'src', 'styles.css'), 'utf8');
  // light is :root, dark is the [data-theme="dark"] override block
  const darkStart = css.search(/\[data-theme=["']dark["']\]/);
  const bodyStart = css.search(/^\*\s*\{/m);
  const light = css.slice(css.indexOf(':root {'), darkStart);
  const dark = css.slice(darkStart, bodyStart);
  // string-concatenated regex (no backslash escapes, which a template literal would eat)
  const varOf = (block: string, name: string) => {
    const re = new RegExp('--' + name + ':[ ]*(#[0-9a-fA-F]{6})');
    const m = block.match(re);
    assert.ok(m, '--' + name + ' is defined as a 6-digit hex in this block');
    return m[1].toLowerCase();
  };
  for (const [label, block, surfaceVar, bgVar] of [
    ['light', light, 'surface', 'bg'],
    ['dark', dark, 'surface', 'bg'],
  ]) {
    const surface = varOf(block, surfaceVar);
    const bg = varOf(block, bgVar);
    const surface2 = varOf(block, 'surface-2');
    // text tokens: each must clear AA on every surface it can land on
    for (const token of ['text', 'text-2', 'muted', 'accent', 'ok', 'warn', 'bad']) {
      const fg = varOf(block, token);
      for (const [where, back] of [
        ['surface', surface],
        ['surface-2', surface2],
        ['bg', bg],
      ]) {
        const ratio = contrast(fg, back);
        assert.ok(
          ratio >= 4.5,
          `${label} --${token} (${fg}) on ${where} (${back}) is ${ratio.toFixed(2)}:1, below the 4.5:1 AA floor`,
        );
      }
    }
    // the sort order the panel relies on for legibility
    assert.ok(
      contrast(varOf(block, 'text'), surface) > contrast(varOf(block, 'muted'), surface),
      `${label}: primary text must outrank muted`,
    );
  }
});

void test('page: light is the default theme and the toggle is wired', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(path.join(PKG, 'web', 'index.html'), 'utf8');
  const main = await readFile(path.join(PKG, 'web', 'src', 'main.jsx'), 'utf8');
  const css = await readFile(path.join(PKG, 'web', 'src', 'styles.css'), 'utf8');
  assert.ok(html.includes('data-theme="light"'), 'light is the markup default');
  assert.ok(html.includes('/src/main.jsx'), 'the React entry is referenced');
  assert.ok(/\[data-theme=["']dark["']\]/.test(css), 'dark is the override block');
  assert.ok(/localStorage\.setItem\('kqs-theme'/.test(main), 'the theme is remembered locally');
  assert.ok(/get\('theme'\)/.test(main), 'the palette is deep-linkable');
  // the toggle is a component, not inline DOM
  assert.ok(/setDark/.test(main), 'the toggle drives state');
});

// ---------- WI6 wiki read module ----------

void test('wiki read module: published only; draft, traversal and cross-library refusal', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-wiki-read-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const target = 'org-b/fee-doc';
  const wikiDir = path.join(root, 'wiki', ...target.split('/'));
  mkdirSync(path.join(wikiDir, 'pages'), { recursive: true });
  writeFileSync(path.join(wikiDir, 'pages', 'published.md'), '# Published\n\nwiki-body-marker\n');
  writeFileSync(path.join(wikiDir, 'pages', 'draft.md'), '# Draft\n\ndraft-leak-only\n');
  writeFileSync(path.join(wikiDir, 'outside.md'), '# Outside\n');
  // symlink out of this library must not be followed (no cross-library read)
  const foreign = mkdtempSync(path.join(tmpdir(), 'kqs-wiki-foreign-'));
  t.after(() => {
    rmSync(foreign, { recursive: true, force: true });
  });
  writeFileSync(path.join(foreign, 'secret.md'), '# Foreign\n');
  symlinkSync(path.join(foreign, 'secret.md'), path.join(wikiDir, 'pages', 'linked.md'));
  writeFileSync(
    path.join(wikiDir, 'wiki-state.yaml'),
    [
      'version: 1',
      'sourceKernel: sk-read',
      'compileKey: cp-read',
      'pages:',
      '  - { path: pages/published.md, trust: published }',
      '  - { path: pages/draft.md, trust: draft }',
      '  - { path: outside.md, trust: published }',
      '  - { path: pages/../outside.md, trust: published }',
      '  - { path: pages/linked.md, trust: published }',
      'lineage:',
      '  - { page: pages/published.md, sourceKernel: sk-read, compileKey: cp-read, publishRunId: run-read }',
    ].join('\n'),
  );

  const skips: string[] = [];
  const pages = loadWikiPages(root, { onSkip: (s) => skips.push(s.reason) });
  assert.equal(pages.length, 1, 'only the published regular page is readable');
  assert.equal(pages[0].page, 'pages/published.md');
  assert.equal(pages[0].compileKey, 'cp-read');
  assert.equal(pages[0].publishRunId, 'run-read');
  assert.match(pages[0].text, /wiki-body-marker/);
  assert.ok(skips.includes('unpublished'), 'draft refused');
  assert.ok(skips.includes('wiki page escapes pages/'), 'outside pages/ refused');
  assert.ok(skips.includes('unsafe page path'), 'traversal refused');
  assert.ok(skips.includes('not a regular file'), 'symlink refused');

  const status = wikiStatus(root);
  assert.deepEqual(Object.keys(status).sort(), [
    'compileKey',
    'indexedChunks',
    'pageCount',
    'sourceKernel',
    'targets',
    'trustDistribution',
  ]);
  assert.equal(status.pageCount, 1);
  assert.equal(status.compileKey, 'cp-read');
  assert.equal(status.sourceKernel, 'sk-read');
  assert.equal(status.trustDistribution.draft, 1);
  assert.ok(status.trustDistribution.published >= 1);
  assert.equal(status.indexedChunks, null, 'no store handle -> no index count');

  const key = wikiKey(target, 'pages/published.md');
  assert.equal(lookupWikiKey(root, key).status, 'ok');
  const draft = lookupWikiKey(root, wikiKey(target, 'pages/draft.md'));
  assert.equal(draft.status, 'unpublished');
  assert.equal(draft.reason, 'page is not published');
  const missing = lookupWikiKey(root, 'no-such-key');
  assert.equal(missing.status, 'not-found');
  assert.equal(lookupWikiPage(root, target, 'pages/draft.md').status, 'unpublished');
  assert.equal(loadWikiPages(foreign).length, 0, 'a foreign corpus has no wiki pages');
});

void test('MCP tools/list exposes the three read-only wiki tools and no generation verb', async () => {
  const handle = createMcpHandler({ getState: () => ({}) });
  const reply: any = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const names = reply.result.tools.map((tool: any) => tool.name);
  for (const name of ['wiki_page', 'wiki_claims', 'wiki_status'])
    assert.ok(names.includes(name), `tool present: ${name}`);
  for (const name of names)
    assert.equal(/generate|publish|write|reindex/i.test(name), false, `no write verb: ${name}`);
  const pageTool = reply.result.tools.find((tool: any) => tool.name === 'wiki_page');
  assert.match(pageTool.description, /READ-ONLY/);
  assert.match(pageTool.description, /operator CLI/);
});
// ---------- WI10 console traceability views ----------

void test('WI10 console: api.js maps the traceability paths and workbenchUrl omits the absent fingerprint param', async () => {
  const { readFile } = await import('node:fs/promises');
  const api = await readFile(path.join(PKG, 'web', 'src', 'api.js'), 'utf8');
  const apiRows = api.replace(/\\/g, ''); // compare route text, not regex escapes
  // (a) all three WI8 endpoints map to their canonical operations (RPC_MODE=canonical
  // keeps the views working with zero component changes)
  for (const [pattern, op] of [
    ['/v1/traceability/requirement/', 'KnowledgeQueryApi__traceability'],
    ['/v1/traceability/gaps', 'KnowledgeQueryApi__traceabilityGaps'],
    ['/v1/traceability/symbol/', 'KnowledgeQueryApi__symbolTrace'],
  ] as const) {
    assert.ok(
      apiRows.includes(pattern) && api.includes(`'${op}'`),
      `api.js maps ${pattern} to ${op}`,
    );
  }
  // path segments become flat canonical parameters (the /r/ face takes flat args)
  assert.match(api, /\(\.\+\)\$/, 'trailing path segments are captured');
  assert.match(api, /'KnowledgeQueryApi__traceability', 'requirementId'/, 'flat param name');
  assert.match(api, /'KnowledgeQueryApi__symbolTrace', 'ref'/, 'flat param name');
  // the query string (e.g. ?kind=) travels to the canonical face too
  assert.match(api, /URLSearchParams\(query\)/, 'canonical mapping preserves the query string');

  const views = await readFile(
    path.join(PKG, 'web', 'src', 'components', 'traceability.jsx'),
    'utf8',
  );
  // (b) workbenchUrl appends the fingerprint param ONLY in non-absent states
  assert.match(
    views,
    /fingerprintState !== 'absent'/,
    'the absent state omits the fingerprint param',
  );
  assert.match(views, /\?fingerprint=/, 'non-absent states carry the fingerprint param');
  // the base is a single named constant with the placeholder Decision recorded
  assert.match(views, /export const WORKBENCH_URL_BASE =/, 'single workbench base constant');
  assert.match(views, /Swap procedure:/, 'the placeholder swap procedure is recorded');
});

void test('WI10 console source contract: four WI7 board columns, yes/no cells, workbenchUrl anchors, shared gaps fetch', async () => {
  const { readFile } = await import('node:fs/promises');
  const views = await readFile(
    path.join(PKG, 'web', 'src', 'components', 'traceability.jsx'),
    'utf8',
  );
  // (a) the board columns enumerate exactly the four WI7 kinds — no extra, no missing
  assert.match(
    views,
    /GAP_KINDS = \['unimplemented', 'untested', 'unresolved-link', 'degraded-anchor'\]/,
    'the closed WI7 union is the column source',
  );
  assert.match(views, /GAP_KINDS\.map\(/, 'the board renders its columns from the union');
  // (b) coverage cells are yes/no and no traceability source ever claims coverage truth
  assert.match(views, /const yesNo = /, 'implemented/verified render as yes/no');
  for (const source of [views]) {
    assert.equal(
      /complete/i.test(source),
      false,
      'no "complete" claim anywhere in the traceability sources',
    );
  }
  // (c) map anchors render through workbenchUrl with the absent badge
  assert.match(views, /href=\{workbenchUrl\(/, 'anchors are workbenchUrl links');
  assert.match(
    views,
    /anchorRef=\{leg\.anchor\.ref\}/,
    'map anchors pass the real ref via the anchorRef prop (never the reserved `ref` prop)',
  );
  assert.match(views, /absent-fingerprint/, 'the degraded-anchor badge is visible');
  // (d) matrix and board consume the same report fetch helper (one shared response)
  const helperUses = views.match(/fetchGapsReport\(/g)?.length ?? 0;
  assert.equal(helperUses, 2, 'defined once, called only by the container fetch');
  assert.match(
    views,
    /function CoverageMatrixView\(\{ report/,
    'matrix consumes the shared report',
  );
  assert.match(views, /function GapBoardView\(\{ report \}\)/, 'board consumes the shared report');
  // the stable DOM hook the suite pins
  assert.match(views, /id="traceability"/, 'container carries the stable DOM id');
});

void test('WI10 console HTTP: traceability envelopes the views consume (absent store answers honest empty)', async (t) => {
  const { url } = await startService(t);
  const gaps = await get(`${url}/v1/traceability/gaps`);
  assert.equal(gaps.status, 200);
  assert.deepEqual(gaps.body.requirements, [], 'absent store: empty list is the answer');
  assert.equal(gaps.body.total, 0);
  assert.deepEqual(gaps.body.kinds, [
    'unimplemented',
    'untested',
    'unresolved-link',
    'degraded-anchor',
  ]);
  const unknown = await get(`${url}/v1/traceability/requirement/nope-404`);
  assert.equal(unknown.status, 404, 'unknown requirement id is the single 404');
  assert.match(
    String(unknown.body.error?.message ?? ''),
    /requirement not found: nope-404/,
    'the 404 carries the msg the map view renders verbatim',
  );
});

// A seeded ko store drives the same envelopes with real legs, gaps of several kinds and
// absent-fingerprint anchors — the shapes the three views render.
const WI10_CAPTURED_AT = '2026-12-18T00:00:00.000Z';

function wi10Seed(
  store: KnowledgeObjectStore,
  input: {
    type: KnowledgeObject['type'];
    title: string;
    anchors?: ObjectAnchor[];
    links?: { type: any; to: string }[];
  },
): KnowledgeObject {
  return store.put({
    type: input.type,
    title: input.title,
    status: 'draft',
    provenance: {
      sourcePath: `fixture://wi10/${input.title}`,
      contentHash: `hash-wi10-${input.title}`,
      capturedAt: WI10_CAPTURED_AT,
      producer: 'wi10-console-test',
    },
    body: `body of ${input.title}`,
    anchors: input.anchors,
    links: input.links,
  }).object;
}

void test('WI10 console HTTP: seeded store answers the report and chain shapes the views render', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-console-wi10-'));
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
  writeFileSync(path.join(ch, '001-fee.md'), 'The sync window table lists rates per program tier.');
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nsource: { pages: [4] }\n',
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
  // Seed: R1 covered (anchor + implements + verifying test-result), R2 implemented but
  // untested. Absent fingerprint mode makes every anchor leg degraded-absent.
  const store = new KnowledgeObjectStore(path.join(root, 'ko.sqlite'), path.join(root, 'ko-blobs'));
  const r1 = wi10Seed(store, {
    type: 'requirement',
    title: 'R1 order flow',
    anchors: [{ kind: 'code-symbol', ref: 'nop-code:svc:order', confidence: 'heuristic' }],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  wi10Seed(store, {
    type: 'test-result',
    title: 'TR1 order tests',
    links: [{ type: 'verifies', to: r1.id }],
  });
  wi10Seed(store, {
    type: 'requirement',
    title: 'R2 no tests yet',
    links: [{ type: 'implements', to: 'nop-code:svc:billing' }],
  });
  store.close(); // the service opens its own handle lazily
  const config = await loadConfig({ userConfig: cfgPath });
  config['knowledge-objects'] = {
    db: path.join(root, 'ko.sqlite'),
    'blob-root': path.join(root, 'ko-blobs'),
  };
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
  const base = `http://127.0.0.1:${addr!.port}`;

  const gaps = await get(`${base}/v1/traceability/gaps`);
  assert.equal(gaps.status, 200);
  assert.equal(gaps.body.total, 2, 'both requirements reported');
  assert.deepEqual(gaps.body.kinds, [
    'unimplemented',
    'untested',
    'unresolved-link',
    'degraded-anchor',
  ]);
  const byId = new Map<string, any>(
    gaps.body.requirements.map((r: any): [string, any] => [r.requirementId, r]),
  );
  const r1Row = byId.get(r1.id);
  assert.ok(r1Row, 'R1 reported');
  assert.equal(r1Row.coverage.implemented, true, 'R1 implemented from the real anchor leg');
  assert.equal(r1Row.coverage.verified, true, 'R1 verified by the test-result leg');
  assert.equal(r1Row.fingerprintState, 'absent', 'shipped mode is absent');
  const kindsSeen = new Set(
    gaps.body.requirements.flatMap((r: any) => r.gaps.map((g: any) => g.kind)),
  );
  assert.ok(
    kindsSeen.size >= 2,
    `the seeded store carries >= 2 gap kinds: ${[...kindsSeen].join(',')}`,
  );
  assert.ok(kindsSeen.has('untested'), 'R2 is untested');

  const chain = await get(`${base}/v1/traceability/requirement/${encodeURIComponent(r1.id)}`);
  assert.equal(chain.status, 200);
  assert.equal(chain.body.requirementId, r1.id);
  assert.deepEqual(chain.body.coverage, { implemented: true, verified: true });
  assert.equal(chain.body.fingerprintState, 'absent');
  const legs = chain.body.chain;
  assert.ok(
    legs.some((l: any) => l.leg === 'verifies' && l.resolved),
    'verifying test-result leg resolved',
  );
  const anchorLeg = legs.find((l: any) => l.leg === 'code-symbol-anchor');
  assert.ok(anchorLeg, 'the anchor leg is in the chain');
  assert.equal(
    anchorLeg.anchor.ref,
    'nop-code:svc:order',
    'anchor carries the ref the view deep-links',
  );
  assert.equal(anchorLeg.anchor.fingerprintState, 'absent', 'anchor fingerprint is absent');

  const filtered = await get(`${base}/v1/traceability/gaps?kind=untested`);
  assert.equal(filtered.status, 200);
  assert.ok(filtered.body.total >= 1 && filtered.body.total <= 2, 'kind filter narrows the report');
  for (const row of filtered.body.requirements)
    assert.ok(
      row.gaps.some((g: any) => g.kind === 'untested'),
      'only matching rows reported',
    );
});
