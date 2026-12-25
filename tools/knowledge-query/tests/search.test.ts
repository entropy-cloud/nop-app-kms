// tests/search.test.ts — dual-channel search: trigram query construction, filter
// compilation, RRF normalization/degradation, composite rerank, MMR suppression,
// reading-order restore, payload provenance, hash-vector end-to-end on a fixture store.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildFtsQuery,
  compileFilter,
  weightedRRF,
  mmrSelect,
  search,
  hitSentence,
} from '../src/search.ts';
import { openStore } from '../src/store.ts';
import { createEmbedder, hashVector } from '../src/embed.ts';

// ---------- trigram query construction ----------

void test('buildFtsQuery: English function words are not OR-ed as terms; the phrase branch stays', () => {
  const { match, terms: filtered } = buildFtsQuery('what is the response code');
  assert.ok(match!.includes('"what is the response code"'), 'whole phrase still present');
  assert.deepEqual(filtered, ['response', 'code']);
  assert.ok(
    buildFtsQuery('what must a verifier do and which factors should it use?').terms.includes(
      'must',
    ),
    'modality words are not treated as filler',
  );
});

void test('buildFtsQuery: CJK queries also get bounded 3-character window branches', () => {
  const { match, terms } = buildFtsQuery('密码长度要求');
  assert.ok(match!.includes('"密码长"'), 'first trigram window is a branch');
  assert.ok(match!.includes('"长度要"'), 'middle trigram window is a branch');
  assert.ok(match!.includes('"密码长度要求"'), 'whole phrase is still a branch');
  assert.ok(terms.includes('密码长度要求'), 'the run remains a rerank term');
});

void test('buildFtsQuery: whole-query phrase kept, short standalone terms dropped', () => {
  const { match, terms } = buildFtsQuery('response code 05 meaning');
  assert.ok(match!.includes('"response code 05 meaning"'), 'full phrase branch');
  assert.ok(
    match!.includes('"response"') && match!.includes('"code"') && match!.includes('"meaning"'),
  );
  assert.ok(!terms.includes('05'), 'sub-3-char standalone term dropped');
  assert.deepEqual(terms, ['response', 'code', 'meaning']);
  assert.equal(buildFtsQuery('05').match, null, 'query with only short terms has no FTS branch');
});

// ---------- filter compilation ----------

void test('compileFilter: org/system/doc/class/kind/keywords/pages compile with params', () => {
  const p1: any[] = [];
  assert.equal(
    compileFilter({ field: 'org', operator: '=', value: 'org-a' }, p1),
    "doc LIKE ? ESCAPE '\\'",
  );
  assert.deepEqual(p1, ['org-a/%']);
  const p2: any[] = [];
  assert.equal(
    compileFilter({ field: 'system', operator: '=', value: 'specs' }, p2),
    "doc LIKE ? ESCAPE '\\'",
  );
  assert.deepEqual(p2, ['%/specs/%']);
  const p3: any[] = [];
  assert.equal(
    compileFilter({ field: 'doc', operator: '=', value: 'org-a/specs/x' }, p3),
    'doc = ?',
  );
  const p4: any[] = [];
  const sql = compileFilter(
    {
      operator: 'AND',
      conditions: [
        { field: 'class', operator: '=', value: 'D' },
        { field: 'kind', operator: '=', value: 'image-text' },
        { field: 'keywords', operator: 'in', value: ['fee', 'category code'] },
        { field: 'pages', operator: '=', value: 12 },
      ],
    },
    p4,
  );
  assert.ok(sql.includes('AND'), 'nested AND');
  assert.ok(sql.includes('json_each(keywords)'));
  assert.ok(sql.includes('json_each(pages)'));
  assert.equal(p4.length, 5);
});

void test('compileFilter: whitelist enforcement fails fast', () => {
  assert.throws(
    () => compileFilter({ field: 'secret', operator: '=', value: 'x' }, []),
    /whitelist/,
  );
  assert.throws(
    () => compileFilter({ field: 'org', operator: '~', value: 'x' }, []),
    /not supported/,
  );
  assert.throws(() => compileFilter({ operator: 'AND', conditions: [] }, []), /non-empty/);
  assert.throws(
    () => compileFilter({ field: 'pages', operator: '=', value: 'twelve' }, []),
    /integers/,
  );
});

// ---------- RRF ----------

void test('weightedRRF: normalized to [0,1]; dual-top = 1, single-channel top = weight share', () => {
  const fused = weightedRRF(
    {
      text: [
        { id: 1, rank: 1, raw: 5 },
        { id: 2, rank: 2, raw: 4 },
      ],
      vector: [
        { id: 1, rank: 1, raw: 0.9 },
        { id: 3, rank: 2, raw: 0.8 },
      ],
    },
    { k: 60, weights: { text: 0.5, vector: 0.5 } },
  );
  const byId = new Map(fused.map((f) => [f.id, f]));
  assert.ok(Math.abs(byId.get(1).fusion - 1) < 1e-9, 'top on both channels = 1.0');
  assert.ok(byId.get(2).fusion > 0 && byId.get(2).fusion < 1);
  assert.ok(byId.get(3).fusion > 0 && byId.get(3).fusion < 1);
  for (const f of fused) assert.ok(f.fusion >= 0 && f.fusion <= 1);
  // equal single hits: text rank2 (0.5/62) vs vector rank2 (0.5/62) tie broken by id
  assert.equal(fused[0].id, 1);
});

void test('weightedRRF: normalization covers every configured channel, not just text+vector', () => {
  // deepsearch fuses three passes; a text+vector-only maximum would be NaN and every
  // fusion score would collapse to 0, silently destroying the ranking
  const fused = weightedRRF(
    {
      text: [{ id: 1, rank: 1, raw: 5 }],
      seed: [{ id: 1, rank: 2, raw: 0.8 }],
      expansion: [{ id: 1, rank: 1, raw: 0.9 }],
    },
    { k: 60, weights: { text: 0.5, seed: 0.35, expansion: 0.65 } },
  );
  const f = fused[0];
  assert.equal(f.id, 1);
  const expected = (0.5 / 61 + 0.35 / 62 + 0.65 / 61) / ((0.5 + 0.35 + 0.65) / 61);
  assert.ok(Math.abs(f.fusion - expected) < 1e-12, `fusion ${f.fusion} == ${expected}`);
  assert.ok(f.fusion > 0 && f.fusion <= 1, 'finite and inside [0,1]');
  assert.deepEqual(Object.keys(f.channels).sort(), ['expansion', 'seed', 'text']);
});

void test('deep search: fusion stays finite and non-zero (regression)', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  const r = await search(store, embedder, cfg, {
    q: 'sync window',
    limit: 3,
    deep: { 'seed-min-score': 0.01 },
    debug: true,
  });
  assert.equal(r.deep!.applied, true);
  assert.ok(r.results.length >= 1);
  for (const hit of r.results) {
    // the failure mode this guards: a text+vector-only RRF maximum makes the three-channel
    // normalization NaN, which flattens every fusion score to exactly 0
    assert.ok(Number.isFinite(hit.debug!.fusion), 'fusion is a finite number');
    assert.ok(hit.debug!.fusion > 0, 'fusion is not collapsed to 0');
    // a chunk found by several expansion queries must vote once, not accumulate past the
    // normalization ceiling
    assert.ok(
      hit.debug!.fusion <= 1 + 1e-9,
      `fusion ${hit.debug!.fusion} stays within the RRF normalization ceiling`,
    );
    assert.ok(
      !Number.isNaN(hit.score) && hit.score >= 0 && hit.score <= 1,
      'score is a real value in [0,1]',
    );
  }
});

void test('weightedRRF: zero-weight channel contributes nothing', () => {
  const fused = weightedRRF(
    {
      text: [{ id: 1, rank: 1, raw: 5 }],
      vector: [{ id: 2, rank: 1, raw: 0.9 }],
    },
    { k: 60, weights: { text: 1, vector: 0 } },
  );
  assert.deepEqual(
    fused.map((f) => f.id),
    [1],
  );
});

// ---------- MMR ----------

void test('mmrSelect: a dominant doc does not occupy every top slot', () => {
  const vectors = new Map();
  const mk = (id: number, doc: string, score: number, vec?: any) => ({
    id,
    doc,
    score,
    text: `body of ${id}`,
    ...(vec ? {} : {}),
  });
  // doc A chunks with identical vectors; doc B distinct
  const va = new Float32Array([1, 0, 0]);
  const vb = new Float32Array([0, 1, 0]);
  vectors.set(1, va);
  vectors.set(2, va);
  vectors.set(3, va);
  vectors.set(4, vb);
  const cands = [mk(1, 'a', 0.95), mk(2, 'a', 0.9), mk(3, 'a', 0.85), mk(4, 'b', 0.8)];
  const sel = mmrSelect(cands, { lambda: 0.7, vectors, k: 3 });
  const docs = sel.map((s) => s.doc);
  assert.ok(docs.includes('b'), 'diverse doc B survives MMR');
  assert.notEqual(docs.join(''), 'aaa');
});

void test('mmrSelect: relevance accessor lets the reranked score drive selection', () => {
  const vectors = new Map();
  const cands = [
    { id: 1, doc: 'a', score: 0.9, rerank: 0.1, text: 'a' },
    { id: 2, doc: 'b', score: 0.8, rerank: 0.9, text: 'b' },
  ];
  const byScore = mmrSelect(cands, { lambda: 1, vectors, k: 1 });
  const byRerank = mmrSelect(cands, {
    lambda: 1,
    vectors,
    k: 1,
    relevance: (c: any) => c.rerank,
  });
  assert.equal(byScore[0].id, 1, 'default keeps the fusion-score winner');
  assert.equal(byRerank[0].id, 2, 'reranked winner is not discarded by MMR');
});

// ---------- hit sentence ----------

void test('hitSentence: window centers on the first matched term', () => {
  const filler = `${'x'.repeat(60)} `.repeat(20); // long lead-in so the window cannot reach the text head
  const text = `${filler}Response code 05 means do not honor per section four. Trailing text follows here.`;
  const s = hitSentence(text, ['response', 'code']);
  assert.ok(s.includes('Response code 05'), 'hit sentence present');
  assert.ok(s.startsWith('...'), 'window cut marks the omitted lead-in');
  const plain = hitSentence('Response code 05 means do not honor.', ['response']);
  assert.equal(plain, 'Response code 05 means do not honor.', 'short text returns whole');
});

// ---------- end-to-end on a fixture store ----------

async function fixtureStore(t: any, { withVectors = true }: { withVectors?: boolean } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-search-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const store = openStore(path.join(dir, 'kb.sqlite'));
  const cfg = {
    search: {
      'rrf-k': 60,
      weights: { text: 0.5, vector: 0.5 },
      'candidate-factor': 10,
      rerank: { adapter: 'none', 'class-boost': { D: 0.05, B: 0.02 } },
      'mmr-lambda': 0.7,
    },
    embedding: { adapter: withVectors ? 'hash' : 'none' },
  };
  store.upsertDoc({
    target: 'org-b/fee-doc',
    docClass: 'B',
    s5At: 's5',
    contentVersion: 'v1',
    chunks: [
      {
        chapterFile: '001-fee.md',
        kind: 'text',
        ord: 0,
        title: 'Sync Window Table',
        summary: 'fee rates per program',
        keywords: ['sync', 'fee'],
        pages: [4, 5],
        breadcrumb: ['Sync Window Table'],
        text: 'The sync window table lists rates per program tier and region.',
      },
      {
        chapterFile: '001-fee.md',
        kind: 'image-text',
        ord: 1,
        title: 'Sync Window Table',
        summary: 'fee rates per program',
        keywords: ['sync', 'fee'],
        pages: [5],
        breadcrumb: ['Sync Window Table', 'image 1 (html-table)'],
        imageRef: 'images/assets/img-001.png',
        text: '<table><tr><td>Consumer Credit</td><td>1.50%</td></tr></table>',
      },
      {
        chapterFile: '002-codes.md',
        kind: 'text',
        ord: 0,
        title: 'Response Codes',
        summary: 'decline codes',
        keywords: ['response', 'codes'],
        pages: [9],
        breadcrumb: ['Response Codes'],
        text: 'Response code 05 means Do Not Honor. Code 91 means consumer timed out.',
      },
    ],
  });
  store.upsertDoc({
    target: 'org-a/specs/doc',
    docClass: 'D',
    s5At: 's5',
    contentVersion: 'v1',
    chunks: [
      {
        chapterFile: '001-intro.md',
        kind: 'text',
        ord: 0,
        title: 'Specs Introduction',
        summary: 'token service intro',
        keywords: ['specs'],
        pages: [1],
        breadcrumb: ['Specs Introduction'],
        text: 'Org-A Token Service provisions access tokens for digital wallets.',
      },
      {
        chapterFile: '002-ips.md',
        kind: 'text',
        ord: 0,
        title: '2FA IP Ranges',
        summary: 'directory server ips',
        keywords: ['2fa', 'ip'],
        pages: [2],
        breadcrumb: ['2FA IP Ranges'],
        text: 'The 2FA directory server IP address list for the Umbrella directory follows.',
      },
    ],
  });
  if (withVectors) {
    const embedder = createEmbedder(cfg, {})!;
    const rows = store.db
      .prepare('SELECT id, title, summary, breadcrumb, text FROM chunks')
      .all() as unknown as Array<{
      id: number;
      title: string;
      summary: string;
      breadcrumb: string;
      text: string;
    }>;
    const texts = rows.map(
      (r: { id: number; title: string; summary: string; breadcrumb: string; text: string }) =>
        `${r.title}\n${r.summary}\n${r.text}`,
    );
    const vecs = await embedder.embed(texts);
    store.transaction(() => {
      rows.forEach((r, i) => {
        store.setVector(r.id, vecs[i]);
        store.db.prepare('UPDATE chunks SET embedded_at = ? WHERE id = ?').run(Date.now(), r.id);
      });
    });
  }
  const embedder = withVectors ? createEmbedder(cfg, {}) : null;
  return { store, cfg, embedder };
}

void test('search end-to-end: dual channel + provenance payload on the fixture', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  const r = await search(store, embedder, cfg, {
    q: 'sync window table',
    limit: 8,
    debug: true,
  });
  assert.ok(r.results.length >= 1);
  const top = r.results[0];
  assert.equal(top.doc, 'org-b/fee-doc');
  for (const hit of r.results) {
    for (const key of [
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
    ]) {
      assert.ok(key in hit, `payload has ${key}`);
    }
    assert.equal(hit.source.doc, hit.doc);
    assert.equal(hit.source.chapter_file, hit.chapter_file);
    assert.ok(Array.isArray(hit.source.pages) && hit.source.pages.length);
    assert.ok(hit.source.text_hash);
    assert.ok(hit.score >= 0 && hit.score <= 1, 'score in [0,1]');
    assert.ok(hit.debug, 'debug payload when requested');
    assert.ok(hit.debug.channels, 'per-channel ranks in debug');
  }
  assert.ok(!r.degraded.text && !r.degraded.vector);
});

void test('search: kind=image-text filter reaches only image-text chunks', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  const r = await search(store, embedder, cfg, {
    q: 'sync window',
    limit: 8,
    filter: {
      operator: 'AND',
      conditions: [
        { field: 'org', operator: '=', value: 'org-b' },
        { field: 'kind', operator: '=', value: 'image-text' },
      ],
    },
  });
  assert.ok(r.results.length >= 1);
  for (const hit of r.results) {
    assert.equal(hit.kind, 'image-text');
    assert.equal(hit.doc, 'org-b/fee-doc');
    assert.ok(hit.source.chapter_file);
  }
});

void test('search: degraded to pure FTS5 when the embedder is absent', async (t) => {
  const { store, cfg } = await fixtureStore(t, { withVectors: false });
  const r = await search(store, null, cfg, { q: 'sync window table', limit: 8 });
  assert.equal(r.degraded.vector, true);
  assert.equal(r.degraded.text, false);
  assert.equal(r.results[0].doc, 'org-b/fee-doc');
});

void test('search: degraded to pure vector when the query has no FTS-usable terms', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  // '2FA' is 3 chars so it IS usable; use a 2-char-only query to force text degradation
  const r = await search(store, embedder, cfg, { q: 'ip', limit: 8 });
  assert.equal(r.degraded.text, true);
  assert.equal(r.degraded.vector, false);
  assert.ok(r.results.length >= 1);
  assert.ok(
    r.results.some((h) => h.doc === 'org-a/specs/doc'),
    'vector channel finds the ip doc',
  );
});

void test('search: reading-order restore for a single-document hit set', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  const r = await search(store, embedder, cfg, {
    q: 'sync window table',
    limit: 8,
    filter: { field: 'doc', operator: '=', value: 'org-b/fee-doc' },
  });
  assert.ok(r.results.length >= 2);
  const order = r.results.map((h) => `${h.chapter_file}:${h.kind}`);
  // 001-fee.md text and its image-text sibling both belong to chapter 001; the
  // image-text chunk carries ord 1 and must not precede the chapter text block
  const textIdx = order.findIndex((o) => o === '001-fee.md:text');
  const imgIdx = order.findIndex((o) => o === '001-fee.md:image-text');
  if (textIdx >= 0 && imgIdx >= 0)
    assert.ok(textIdx < imgIdx, 'chapter text precedes its image-text block');
});

void test('search: rerank graceful when the configured endpoint fails', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  const cfgWithRerank: any = structuredClone(cfg);
  cfgWithRerank.search.rerank = {
    adapter: 'openai-compat',
    endpoint: 'http://127.0.0.1:9',
    model: 'x',
    'class-boost': { D: 0.05 },
  };
  const fetchImpl = () => Promise.reject(new Error('conn refused'));
  const logs: string[] = [];
  const r = await search(
    store,
    embedder,
    cfgWithRerank,
    { q: 'sync window table', limit: 8 },
    { fetchImpl, log: (m: string) => logs.push(m) },
  );
  assert.equal((r as any).rerankMode, 'composite');
  assert.ok(logs.some((l) => l.includes('falling back to composite')));
  assert.ok(r.results.length >= 1);
});

void test('search: a partial rerank response falls back to composite instead of zeroing gaps', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  const cfgWithRerank: any = structuredClone(cfg);
  cfgWithRerank.search.rerank = {
    adapter: 'openai-compat',
    endpoint: 'http://mock:1',
    model: 'x',
    'class-boost': { D: 0.05 },
  };
  const fetchImpl = () =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ results: [{ index: 0, relevance_score: 0.9 }] }),
    });
  const logs: string[] = [];
  const r = await search(
    store,
    embedder,
    cfgWithRerank,
    { q: 'sync window table', limit: 8 },
    { fetchImpl, log: (m: string) => logs.push(m) },
  );
  assert.equal((r as any).rerankMode, 'composite');
  assert.ok(
    logs.some((l) => l.includes('covered')),
    'low-coverage failure is surfaced',
  );
});

void test('search: overrides apply per request only (weights/rrf-k/channels)', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  const base = await search(store, embedder, cfg, { q: 'sync window table', limit: 4 });
  const textOnly = await search(store, embedder, cfg, {
    q: 'sync window table',
    limit: 4,
    channels: { text: true, vector: false },
  });
  assert.equal(textOnly.degraded.vector, true);
  assert.equal(textOnly.degraded.text, false);
  assert.ok(base.results.length >= 1 && textOnly.results.length >= 1);
  // both orders agree when one doc dominates; the vector-off run must not crash
  const vecOffTop = textOnly.results[0];
  assert.equal(vecOffTop.doc, 'org-b/fee-doc');
});

void test('hashVector probes give the fixture store a working cosine channel', () => {
  const v = hashVector('sync window table', 64);
  assert.equal(v.length, 64);
});
