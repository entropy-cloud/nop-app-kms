// tests/rpc.test.ts — canonical /r/{operationName} wire contract:
// ApiResponse envelope, @selection projection, optional structural attributes,
// nop-style error codes, and readChapter. Legacy routes stay untouched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';

async function fixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-rpc-'));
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
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'JSON-CODE is a special register.\n\n<a id="pdf-page-47"></a>\n\n01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0.\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: JSON-CODE\npages: [47, 47]\nsummary: JSON-CODE definition\nkeywords: [json, register]\nsource: { pages: [47, 47] }\n',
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
  config.server.port = 0;
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => server.close());
  const address = server.address() as any;
  return { base: `http://127.0.0.1:${address.port}` };
}

async function rpc(base: string, op: string, payload: any) {
  const r = await fetch(`${base}/r/${op}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
}

void test('canonical search returns ApiResponse with selected structural attributes', async (t) => {
  const { base } = await fixture(t);
  const res = await rpc(base, 'KnowledgeQueryApi__search', {
    q: 'JSON-CODE',
    limit: 2,
    '@selection':
      'results{doc,chapterFile,pageNumbers,textSnippet,text,chapterText,summary,keywords,source},total,returned',
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 0);
  assert.equal(res.body.code, undefined);
  const data = res.body.data;
  assert.equal(typeof data.total, 'number');
  assert.equal(data.results.length, 1);
  const hit = data.results[0];
  assert.deepEqual(
    Object.keys(hit).sort(),
    [
      'chapterFile',
      'chapterText',
      'doc',
      'keywords',
      'pageNumbers',
      'source',
      'summary',
      'text',
      'textSnippet',
    ].sort(),
  );
  assert.deepEqual(hit.pageNumbers, [47]);
  assert.match(hit.text, /01 JSON-CODE PICTURE S9\(9\)/);
  assert.match(hit.chapterText, /01 JSON-CODE PICTURE S9\(9\)/);
  assert.deepEqual(hit.keywords, ['json', 'register']);
});

void test('unknown @selection field is a nop-style hard failure', async (t) => {
  const { base } = await fixture(t);
  const res = await rpc(base, 'KnowledgeQueryApi__search', {
    q: 'JSON-CODE',
    '@selection': 'results{bogus}',
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.status, -1);
  assert.equal(res.body.code, 'nop.err.kq.search.invalid-selection');
  assert.match(res.body.msg, /bogus/);
});

void test('readChapter returns full chapter Markdown through the canonical operation', async (t) => {
  const { base } = await fixture(t);
  const r = await fetch(
    `${base}/r/KnowledgeQueryApi__readChapter?doc=org-b/fee-doc&file=001-fee.md&@selection=doc,chapterFile,text`,
  );
  const body = await r.json();
  assert.equal(body.status, 0);
  assert.deepEqual(Object.keys(body.data).sort(), ['chapterFile', 'doc', 'text']);
  assert.match(body.data.text, /01 JSON-CODE PICTURE S9\(9\)/);
});

void test('legacy /search stays byte-compatible (no ApiResponse envelope)', async (t) => {
  const { base } = await fixture(t);
  const body = await (await fetch(`${base}/search?q=JSON-CODE&limit=2`)).json();
  assert.equal(body.status, undefined);
  assert.ok(Array.isArray(body.results));
  assert.equal(typeof body.results[0].text_snippet, 'string');
  assert.equal(body.results[0].text, undefined);
});

void test('synthesize validates mode and reports an unavailable LLM with nop error codes', async (t) => {
  const { base } = await fixture(t);
  const bad = await rpc(base, 'KnowledgeQueryApi__synthesize', { q: 'JSON-CODE', mode: 'bogus' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.status, -1);
  assert.equal(bad.body.code, 'nop.err.kq.search.invalid-parameter');
  const noLlm = await rpc(base, 'KnowledgeQueryApi__synthesize', {
    q: 'JSON-CODE',
    mode: 'compact',
  });
  assert.equal(noLlm.status, 503);
  assert.equal(noLlm.body.code, 'nop.err.kq.analysis.llm-unavailable');
});

void test('evaluate returns nop-style metrics for gold pages and answer anchors', async (t) => {
  const { base } = await fixture(t);
  const res = await rpc(base, 'KnowledgeQueryApi__evaluate', {
    cases: [
      { q: 'JSON-CODE', gold: [47], anchors: ['01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0'] },
    ],
    limit: 5,
    k: 5,
    '@selection': 'cases{q,metrics,answer_anchor_coverage},aggregate',
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 0);
  const data = res.body.data;
  assert.equal(data.cases.length, 1);
  assert.equal(data.cases[0].answer_anchor_coverage, 1);
  assert.deepEqual(Object.keys(data.aggregate).sort(), [
    'answer_anchor_coverage',
    'ap',
    'hit_rate',
    'mrr',
    'ndcg',
    'precision',
    'recall',
  ]);
  assert.equal(data.aggregate.hit_rate, 1);
});

// ---- WI8 canonical traceability operations (additive; envelope-shape assertions on the
// no-ko-store fixture: a missing requirement id stays the single not-found error case,
// and the failure envelope carries code+msg with `data` absent) ----

void test('canonical traceability reports an unknown requirement id as ApiResponse not-found', async (t) => {
  const { base } = await fixture(t);
  const res = await rpc(base, 'KnowledgeQueryApi__traceability', {
    requirementId: 'ko_' + '0'.repeat(32),
  });
  assert.equal(res.status, 404);
  assert.equal(res.body.status, -1);
  assert.equal(res.body.code, 'nop.err.kq.doc.not-found');
  assert.equal(res.body.data, undefined);
  const missing = await rpc(base, 'KnowledgeQueryApi__traceability', {});
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'nop.err.kq.search.invalid-parameter');
  assert.match(missing.body.msg, /requirementId or requirementKey is required/);
});

void test('canonical traceabilityGaps rejects an unknown kind with the allowed closed union', async (t) => {
  const { base } = await fixture(t);
  const res = await rpc(base, 'KnowledgeQueryApi__traceabilityGaps', { kind: 'stale-anchor' });
  assert.equal(res.status, 400);
  assert.equal(res.body.status, -1);
  assert.equal(res.body.code, 'nop.err.kq.search.invalid-parameter');
  // detail-carrying failures may carry the optional `errors` key on the envelope
  assert.deepEqual(res.body.errors.allowed, [
    'unimplemented',
    'untested',
    'unresolved-link',
    'degraded-anchor',
  ]);
});
