// tests/v1.test.ts — /v1 contract (roadmap WI-A1, deployment design §2): guidance block,
// unified error taxonomy, OpenAPI document validity, and the old-route freeze (legacy
// responses must not leak /v1 fields).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { judgeCoverage, classifyThrown, buildGuidance, detectCorpusExternal } from '../src/v1.ts';
import { LlmError } from '../src/deepsearch/llm.ts';
import { FilterError } from '../src/search.ts';
import { buildOpenApiDocument } from '../src/openapi.ts';

async function buildFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-v1-'));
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
    'The sync window table lists escalation rates per program tier and region for the consumer and provider.',
  );
  writeFileSync(
    path.join(ch, '001-sync.yaml'),
    'seq: 1\nfile: 001-sync.md\ntitle: Sync Window Table\nsummary: fee rates per program\nkeywords: [sync, fee, escalation]\nsource: { pages: [4, 5] }\n',
  );
  writeFileSync(
    path.join(ch, '002-token.md'),
    'Token provisioning lifecycle events move a token from active to suspended state.',
  );
  writeFileSync(
    path.join(ch, '002-token.yaml'),
    'seq: 2\nfile: 002-token.md\ntitle: Token Lifecycle\nsummary: token states\nkeywords: [token, lifecycle]\nsource: { pages: [9] }\n',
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
  return { state, url: `http://127.0.0.1:${addr!.port}`, config };
}

const getJson = async (url: string, headers: any = {}) => {
  const r = await fetch(url, { headers });
  const text = await r.text();
  return { status: r.status, body: JSON.parse(text), text };
};

void test('GET /v1/search returns guidance with the deterministic contract', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const { status, body } = await getJson(
    `${url}/v1/search?q=${encodeURIComponent('sync window table')}&limit=3`,
  );
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.results) && body.results.length >= 1);
  const g = body.guidance;
  assert.equal(typeof g.coverage, 'string');
  assert.ok(['direct', 'related', 'sparse'].includes(g.coverage));
  assert.deepEqual(g.filters_seen, {});
  assert.ok(Array.isArray(g.dig_deeper) && g.dig_deeper.length >= 1);
  assert.equal(g.dig_deeper[0].doc, 'org-a/core-doc');
  assert.equal(g.dig_deeper[0].chapter, '001-sync.md');
  assert.deepEqual(g.dig_deeper[0].pages, [4, 5]);
  assert.ok(Array.isArray(g.follow_ups) && g.follow_ups.length >= 1);
  assert.ok(g.follow_ups[0].includes('Sync Window Table'));
  // usage + legacy fields still present on the versioned route
  assert.equal(typeof body.usage, 'string');
  assert.ok('total' in body);
});

void test('guidance.filters_seen echoes the flat filters that were applied', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const { status, body } = await getJson(
    `${url}/v1/search?q=${encodeURIComponent('sync window')}&org=org-a&system=core-doc`,
  );
  assert.equal(status, 200);
  assert.equal(body.guidance.filters_seen.org, 'org-a');
  assert.equal(body.guidance.filters_seen.system, 'core-doc');
});

void test('coverage rule: sparse on empty and weak top hit, direct on strong', () => {
  assert.equal(judgeCoverage([]), 'sparse');
  assert.equal(judgeCoverage(null), 'sparse');
  assert.equal(judgeCoverage([{ score: 0.49 }]), 'sparse');
  assert.equal(judgeCoverage([{ score: 0.5 }]), 'related');
  assert.equal(judgeCoverage([{ score: 0.6 }]), 'direct');
});

void test('guidance is omitted-friendly: no hits -> only coverage + filters_seen', () => {
  const g = buildGuidance('anything', [], {}, {});
  assert.equal(g.coverage, 'sparse');
  assert.equal(g.related_terms, undefined);
  assert.equal(g.follow_ups, undefined);
  assert.equal(g.dig_deeper, undefined);
});

void test('/v1 errors use the unified envelope; legacy routes keep the bare string', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const v1 = await getJson(`${url}/v1/search?q=`); // missing q -> 400
  assert.equal(v1.status, 400);
  assert.equal(v1.body.error.code, 'invalid-parameter');
  assert.equal(typeof v1.body.error.message, 'string');
  const legacy = await getJson(`${url}/search?q=`);
  assert.equal(legacy.status, 400);
  assert.equal(typeof legacy.body.error, 'string'); // frozen legacy shape
  const v1miss = await getJson(`${url}/v1/nope`);
  assert.equal(v1miss.status, 404);
  assert.equal(v1miss.body.error.code, 'not-found');
});

void test('/v1 without an index answers 503 index-not-ready', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-v1-noindex-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(cfgPath, `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\n`);
  const { url } = await startService(t, root, cfgPath);
  const { status, body } = await getJson(`${url}/v1/search?q=x`);
  assert.equal(status, 503);
  assert.equal(body.error.code, 'index-not-ready');
});

void test('/v1/chapter and /v1/domain/glossary answer through the v1 envelope', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const ch = await getJson(
    `${url}/v1/chapter?doc=org-a/core-doc&file=${encodeURIComponent('001-sync.md')}`,
  );
  assert.equal(ch.status, 200);
  assert.match(ch.body.text as string, /sync window table/i);
  const missing = await getJson(`${url}/v1/chapter?doc=org-a/core-doc&file=nope.md`);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'not-found');
  const gl = await getJson(`${url}/v1/domain/glossary?limit=5`);
  assert.equal(gl.status, 200);
  // in-repo the default glossary config resolves against the real artifact; the contract
  // shape is what the versioned surface pins down
  assert.equal(typeof gl.body.enabled, 'boolean');
  assert.equal(typeof gl.body.total, 'number');
  assert.ok(Array.isArray(gl.body.terms));
  assert.ok(gl.body.terms.length <= 5);
});

void test('/v1/openapi.json is a structurally valid OpenAPI 3.x document (Swagger-renderable)', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const { status, body } = await getJson(`${url}/v1/openapi.json`);
  assert.equal(status, 200);
  validateOpenApi(body as Record<string, any>);
  validateOpenApi(buildOpenApiDocument() as Record<string, any>);
});

function validateOpenApi(doc: Record<string, any>) {
  assert.match(String(doc.openapi), /^3\.\d+\.\d+$/);
  assert.ok(doc.info && doc.info.title && doc.info.version);
  assert.ok(doc.paths && typeof doc.paths === 'object');
  const schemas = doc.components?.schemas ?? {};
  const walk = (node: any, seen = new Set()) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach((n) => {
        walk(n, seen);
      });
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        assert.ok(value.startsWith('#/components/schemas/'), `external ref: ${value}`);
        const name = value.slice('#/components/schemas/'.length);
        assert.ok(schemas[name], `dangling $ref: ${value}`);
      }
      if (key === 'operationId') assert.equal(typeof value, 'string');
      walk(value as any, seen);
    }
  };
  walk(doc);
  for (const [p, item] of Object.entries(doc.paths)) {
    assert.match(p, /^\//);
    for (const [method, op] of Object.entries(item as any)) {
      assert.ok(['get', 'post', 'delete', 'put'].includes(method), `${method} ${p}`);
      assert.ok(
        (op as any).responses && Object.keys((op as any).responses).length,
        `${method} ${p}`,
      );
      for (const response of Object.values((op as any).responses))
        assert.ok((response as any).description, `${method} ${p} response missing description`);
    }
  }
}

void test('thrown errors classify onto the /v1 taxonomy (llm timeout = 503 llm-unavailable)', () => {
  const timeout = classifyThrown(new LlmError('timeout', 'llm call timed out after 60000 ms'));
  assert.equal(timeout.status, 503);
  assert.equal(timeout.code, 'llm-unavailable');
  const transport = classifyThrown(new LlmError('transport', 'connect ECONNREFUSED'));
  assert.equal(transport.status, 503);
  assert.equal(transport.code, 'llm-unavailable');
  const aborted = classifyThrown(new LlmError('aborted', 'llm call aborted'));
  assert.equal(aborted.status, 499);
  const badParam = classifyThrown(new FilterError('q is required'));
  assert.equal(badParam.status, 400);
  assert.equal(badParam.code, 'invalid-parameter');
  const unknown = classifyThrown(new Error('boom'));
  assert.equal(unknown.status, 500);
  assert.equal(unknown.code, 'internal-error');
});

void test('legacy /search never leaks guidance or the v1 error envelope', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const okLegacy = await getJson(`${url}/search?q=${encodeURIComponent('sync window table')}`);
  assert.equal(okLegacy.status, 200);
  assert.equal('guidance' in okLegacy.body, false);
  const badLegacy = await getJson(`${url}/search?q=`);
  assert.equal(typeof badLegacy.body.error, 'string');
});

void test('/v1/deepsearch boot-disabled answers 404 in the v1 envelope; /v1/stats proxies', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const ds = await fetch(`${url}/v1/deepsearch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'anything' }),
  });
  assert.equal(ds.status, 404); // fixture config has deepsearch disabled (no surface)
  const dsBody = await ds.json();
  assert.equal(dsBody.error.code, 'not-found');
  assert.equal(typeof dsBody.error.message, 'string');
  const stats = await getJson(`${url}/v1/stats`);
  assert.equal(stats.status, 200);
  assert.ok(stats.body.index.chunk_count >= 2);
  const statsErr = await fetch(`${url}/v1/stats`, { method: 'POST' });
  assert.equal(statsErr.status, 404);
  assert.equal((await statsErr.json()).error.code, 'not-found');
});

// ---- WI-S2 corpus-external honesty ----

void test('detectCorpusExternal: no lexical grip fires; expansions and code-bearing queries do not', () => {
  const noise = [
    {
      score: 0.49,
      title: 'Prepaid Installments',
      summary_snippet: 'card premium product code structure',
    },
    { score: 0.4, title: 'SMSR enhancements', summary_snippet: 'additional data smr' },
  ];
  // no alphabetic token of the query appears in any metadata -> corpus-external
  assert.equal(detectCorpusExternal('Org-A 2030 roadmap', noise), true);
  // metadata grip protects strong hits (score no longer vetoes: composite saturates on
  // the vector channel — a fabricated brand scored 0.77)
  assert.equal(
    detectCorpusExternal('sync window table', [
      { score: 0.75, title: 'Sync Window Table', summary_snippet: 'rates per program' },
    ]),
    false,
  );
  // a strong SCORE with zero metadata grip is still flagged honestly
  assert.equal(
    detectCorpusExternal('Zynqara banking network', [
      { score: 0.77, title: 'ledger fee group file', summary_snippet: 'fee processing' },
    ]),
    true,
  );
  // pure-digit/CJK queries are never judged (no deterministic lexical test)
  assert.equal(detectCorpusExternal('A组织与B组织的差异 0420 0100', noise), false);
  // acronym expansions give metadata grip: category code alone is absent, "category code" is not
  assert.equal(
    detectCorpusExternal('category code 5411 category', [
      { score: 0.44, title: 'category code manual', summary_snippet: 'category code listing' },
    ]),
    false,
  );
  assert.equal(
    detectCorpusExternal(
      'category code 5411 category',
      [{ score: 0.44, title: 'category code manual', summary_snippet: 'category code listing' }],
      ['category code'],
    ),
    false,
  );
  // text_snippet is deliberately not consulted: it is FTS-selected to contain query terms
  assert.equal(
    detectCorpusExternal('quantum blockchain 9999', [
      { score: 0.5, title: 'settlement', summary_snippet: 'session-b windows' },
    ]),
    true,
  );
});

void test('naturally empty /v1/search results carry the honest_empty marker', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const { status, body } = await getJson(`${url}/v1/search?q=zzqqxxyy%20nonsensequery999`);
  assert.equal(status, 200);
  assert.equal(body.results.length, 0);
  assert.equal(body.guidance.honest_empty, true);
  assert.equal(body.guidance.coverage, 'sparse');
  assert.equal(typeof body.guidance.note, 'string');
});

// ---- WI8 /v1/traceability/* compatibility adapters (additive): forward-only over the
// same internals as the canonical /r/ operations — equivalence is asserted per op. ----

async function buildKoFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-v1trace-'));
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
  const { KnowledgeObjectStore } = await import('../src/knowledge-objects.ts');
  const ko = new KnowledgeObjectStore(path.join(root, 'ko.sqlite'), path.join(root, 'ko-blobs'));
  const req = ko.put({
    type: 'requirement',
    title: 'R1 adapter flow',
    status: 'draft',
    provenance: {
      sourcePath: 'fixture://requirement/R1',
      contentHash: 'hash-r1',
      capturedAt: '2026-12-18T00:00:00.000Z',
      producer: 'wi8-test-fixture',
    },
    body: 'body of R1',
    anchors: [{ kind: 'code-symbol', ref: 'nop-code:svc:order', confidence: 'heuristic' }],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  }).object;
  ko.put({
    type: 'test-result',
    title: 'TR1 adapter tests',
    status: 'draft',
    provenance: {
      sourcePath: 'fixture://test-result/TR1',
      contentHash: 'hash-tr1',
      capturedAt: '2026-12-18T00:00:00.000Z',
      producer: 'wi8-test-fixture',
    },
    body: 'body of TR1',
    links: [{ type: 'verifies', to: req.id }],
  });
  ko.close();
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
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
  const addr = server.address() as { port: number };
  return { url: `http://127.0.0.1:${addr.port}`, requirementId: req.id };
}

const rpcPost = async (base: string, op: string, payload: any) => {
  const r = await fetch(`${base}/r/${op}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
};

void test('GET /v1/traceability/requirement/{id} equals the canonical operation on the same store', async (t) => {
  const { url, requirementId } = await buildKoFixture(t);
  const v1 = await getJson(`${url}/v1/traceability/requirement/${requirementId}`);
  assert.equal(v1.status, 200);
  assert.equal(typeof v1.body.usage, 'string');
  const canonical = await rpcPost(url, 'KnowledgeQueryApi__traceability', { requirementId });
  assert.equal(canonical.body.status, 0);
  // no drift: the adapter forwards, so the data beans are identical
  assert.deepEqual(v1.body, { usage: v1.body.usage, ...canonical.body.data });
  const unknown = await getJson(`${url}/v1/traceability/requirement/ko_${'0'.repeat(32)}`);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, 'not-found');
  assert.equal(unknown.body.error.message.includes('requirement not found'), true);
});

void test('GET /v1/traceability/gaps forwards kind filtering and translates unknown kinds to 400', async (t) => {
  const { url } = await buildKoFixture(t);
  const v1 = await getJson(`${url}/v1/traceability/gaps`);
  assert.equal(v1.status, 200);
  const canonical = await rpcPost(url, 'KnowledgeQueryApi__traceabilityGaps', {});
  assert.deepEqual(v1.body, { usage: v1.body.usage, ...canonical.body.data });
  assert.equal(v1.body.total, 1);
  assert.deepEqual(v1.body.kinds, [
    'unimplemented',
    'untested',
    'unresolved-link',
    'degraded-anchor',
  ]);
  // the fixture requirement is anchor-covered absent-mode (degraded-anchor gaps only),
  // so untested filters to an honest empty report — equivalence still holds
  const filtered = await getJson(`${url}/v1/traceability/gaps?kind=untested`);
  assert.equal(filtered.status, 200);
  const canonicalFiltered = await rpcPost(url, 'KnowledgeQueryApi__traceabilityGaps', {
    kind: 'untested',
  });
  assert.deepEqual(filtered.body, { usage: filtered.body.usage, ...canonicalFiltered.body.data });
  assert.equal(filtered.body.total, 0);
  assert.deepEqual(filtered.body.requirements, []);
  const badKind = await getJson(`${url}/v1/traceability/gaps?kind=stale-anchor`);
  assert.equal(badKind.status, 400);
  assert.equal(badKind.body.error.code, 'invalid-parameter');
  assert.deepEqual(badKind.body.error.detail, {
    field: 'kind',
    allowed: ['unimplemented', 'untested', 'unresolved-link', 'degraded-anchor'],
  });
});

void test('GET /v1/traceability/symbol/{ref} forwards the reverse trace and keeps empty as 200', async (t) => {
  const { url, requirementId } = await buildKoFixture(t);
  const v1 = await getJson(
    `${url}/v1/traceability/symbol/${encodeURIComponent('nop-code:svc:order')}`,
  );
  assert.equal(v1.status, 200);
  const canonical = await rpcPost(url, 'KnowledgeQueryApi__symbolTrace', {
    ref: 'nop-code:svc:order',
  });
  assert.deepEqual(v1.body, { usage: v1.body.usage, ...canonical.body.data });
  // the requirement carries BOTH the stored anchor and an implements link to the ref —
  // two honest legs (anchor + incoming-type link report)
  assert.equal(v1.body.total, 2);
  const koId = await getJson(`${url}/v1/traceability/symbol/${requirementId}`);
  const canonicalById = await rpcPost(url, 'KnowledgeQueryApi__symbolTrace', {
    ref: requirementId,
  });
  assert.deepEqual(koId.body, { usage: koId.body.usage, ...canonicalById.body.data });
  assert.equal(koId.body.objects[0].leg, 'verifies');
  const none = await getJson(`${url}/v1/traceability/symbol/nop-code%3Anever-stored`);
  assert.equal(none.status, 200);
  assert.deepEqual(none.body.objects, []);
  assert.equal(none.body.total, 0);
});
