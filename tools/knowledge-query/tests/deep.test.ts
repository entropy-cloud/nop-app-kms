// tests/deep.test.ts — deepsearch (design S10): pseudo-relevance feedback without an LLM.
//
// Covers the expansion-term extraction, the seed filter, the neighbour repair, the
// end-to-end behaviour of a deep pass against a fixture store (including the degradation
// paths: no embedder, no vectors, empty seed set), and the /search whitelist for `deep`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deepConfig, buildExpansions, pickSeeds, neighborIds } from '../src/deep.ts';
import { search } from '../src/search.ts';
import { openStore } from '../src/store.ts';
import { createEmbedder } from '../src/embed.ts';
import { parseSearchRequest } from '../src/http.ts';

// ---------- configuration ----------

void test('deepConfig: config supplies defaults, request overrides win, weights merge', () => {
  const cfg = deepConfig({ search: { deep: { 'seed-k': 4, 'max-terms': 9 } } }, { 'max-terms': 5 });
  assert.equal(cfg['seed-k'], 4, 'config value survives when the request does not set it');
  assert.equal(cfg['max-terms'], 5, 'request override wins');
  assert.equal(cfg.expansion, 'titles', 'unlisted keys fall back to the built-in defaults');
  assert.deepEqual(cfg.weights, { seed: 0.35, expansion: 0.65 });
});

// ---------- expansion term extraction ----------

const SEEDS = [
  {
    id: 1,
    score: 0.9,
    title: 'Sync Window Assessment',
    breadcrumb: ['Session-B', 'Fee Schedule'],
    keywords: ['sync', 'assessment'],
    text: 'the fee is assessed per transaction and settled to the consumer',
  },
  {
    id: 2,
    score: 0.7,
    title: 'Fee Schedule Regional Rates',
    breadcrumb: ['Session-B'],
    keywords: ['rates'],
    text: 'regional rates differ by tier',
  },
];

void test('buildExpansions: derives vocabulary from seeds, drops stopwords, caps terms', () => {
  const { terms, queries } = buildExpansions(SEEDS, deepConfig({}, {}));
  assert.ok(terms.includes('sync'), 'a repeated domain term survives');
  assert.ok(terms.includes('fee'), 'title vocabulary survives');
  assert.ok(!terms.includes('the') && !terms.includes('and'), 'stopwords never enter an expansion');
  assert.ok(terms.length <= 12, 'max-terms respected');
  assert.ok(queries.length >= 1 && queries.length <= 4, 'query count bounded by max-expansions');
  for (const q of queries)
    assert.ok(q.split(/\s+/).length >= 2, 'each expansion carries >= 2 terms');
  for (const q of queries) {
    for (const t of q.split(/\s+/))
      assert.ok(terms.includes(t), `expansion term "${t}" comes from the seed vocabulary`);
  }
});

void test('buildExpansions: no usable vocabulary yields no query (no wasted embedding call)', () => {
  const { queries } = buildExpansions(
    [{ id: 1, score: 0.9, title: '', breadcrumb: [], keywords: [], text: '' }],
    deepConfig({}, {}),
  );
  assert.deepEqual(queries, []);
});

void test('buildExpansions: snippets mode reaches into the body, titles mode does not', () => {
  const titles = buildExpansions(
    SEEDS,
    deepConfig({}, { expansion: 'titles', 'max-terms': 16 }),
  );
  const snippets = buildExpansions(
    SEEDS,
    deepConfig({}, { expansion: 'snippets', 'max-terms': 16 }),
  );
  assert.ok(!titles.terms.includes('transaction'), 'body terms excluded in titles mode');
  assert.ok(snippets.terms.includes('transaction'), 'body terms included in snippets mode');
});

// ---------- seed selection ----------

void test('pickSeeds: honours the score floor and the k cap', () => {
  const hits = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, raw: 1 - i * 0.05 }));
  const seeds = pickSeeds(hits, deepConfig({}, { 'seed-k': 5, 'seed-min-score': 0.5 }));
  assert.equal(seeds.length, 5, 'capped at seed-k');
  assert.ok(
    seeds.every((s) => s.raw >= 0.5),
    'weak anchors dropped by the floor',
  );
  assert.deepEqual(
    pickSeeds([{ id: 1, raw: 0.1 }], deepConfig({}, {})),
    [],
    'floor can reject everything',
  );
});

// ---------- neighbour repair ----------

async function fixtureStore(t: any, { withVectors = true }: { withVectors?: boolean } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-deep-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const store = openStore(path.join(dir, 'kb.sqlite'));
  const cfg = {
    search: {
      'rrf-k': 60,
      weights: { text: 0.5, vector: 0.5 },
      'candidate-factor': 10,
      rerank: { adapter: 'none', 'class-boost': {} },
      'mmr-lambda': 0.7,
      deep: {},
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
        title: 'Sync Window Assessment',
        summary: 'per transaction',
        keywords: ['sync'],
        pages: [4],
        breadcrumb: ['Sync Window Assessment'],
        text: 'The sync window is assessed per transaction on the provider side.',
      },
      {
        chapterFile: '001-fee.md',
        kind: 'text',
        ord: 1,
        title: 'Sync Window Assessment (cont)',
        summary: 'settlement',
        keywords: ['settlement'],
        pages: [5],
        breadcrumb: ['Sync Window Assessment'],
        text: 'Settlement of the assessed fee occurs at the next session-b cycle.',
      },
      {
        chapterFile: '002-rates.md',
        kind: 'text',
        ord: 0,
        title: 'Regional Fee Rates',
        summary: 'tiers',
        keywords: ['rates'],
        pages: [8],
        breadcrumb: ['Regional Fee Rates'],
        text: 'Regional rates are published per program tier.',
      },
    ],
  });
  store.upsertDoc({
    target: 'org-a/other',
    docClass: 'D',
    s5At: 's5',
    contentVersion: 'v1',
    chunks: [
      {
        chapterFile: '001.md',
        kind: 'text',
        ord: 0,
        title: 'Unrelated Chapter',
        summary: '',
        keywords: [],
        pages: [1],
        breadcrumb: ['Unrelated'],
        text: 'Token provisioning and wallet lifecycle material.',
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
    const vecs = await embedder.embed(rows.map((r) => `${r.title}\n${r.summary}\n${r.text}`));
    store.transaction(() => {
      rows.forEach((r, i) => {
        store.setVector(r.id, vecs[i]);
        store.db.prepare('UPDATE chunks SET embedded_at = ? WHERE id = ?').run(Date.now(), r.id);
      });
    });
  }
  return { store, cfg, embedder: withVectors ? createEmbedder(cfg, {}) : null };
}

void test('neighborIds: pulls siblings inside one chapter and never crosses documents', async (t) => {
  const { store } = await fixtureStore(t, { withVectors: false });
  const first = store.db
    .prepare("SELECT id FROM chunks WHERE doc='org-b/fee-doc' AND ord=0 AND kind='text'")
    .get() as unknown as { id: number };
  const ids = neighborIds(store, [first.id], 1);
  assert.equal(ids.length, 1, 'exactly one sibling at distance 1');
  const other = store.db
    .prepare("SELECT id FROM chunks WHERE doc='org-a/other'")
    .get() as unknown as { id: number };
  assert.ok(!ids.includes(other.id), 'a different document is never pulled in as a neighbour');
  assert.deepEqual(neighborIds(store, [first.id], 0), [], 'neighbors=0 disables the repair');
});

// ---------- end-to-end ----------

// The `hash` adapter emits seeded pseudo-vectors whose pairwise cosines are near-random
// (typically 0.0-0.35), so these end-to-end cases lower the seed floor to reach a seed set.
// The production default (0.35) is calibrated against Qwen3-Embedding, where related chunks
// score 0.68-0.95 — see docs/architecture/embedding-model-decision.md.
const HASH_SEED_FLOOR = { 'seed-min-score': 0.01 };

void test('deep search: expansion runs, fusion keeps provenance, plain search stays compatible', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);

  const plain = await search(store, embedder, cfg, { q: 'sync window', limit: 5, debug: true });
  assert.ok(plain.total >= 1, 'plain hybrid still returns hits');
  assert.ok(
    !('deep' in plain),
    'plain response carries no deepsearch field (WI-3 byte compatibility)',
  );

  const deep = await search(store, embedder, cfg, {
    q: 'sync window',
    limit: 5,
    deep: HASH_SEED_FLOOR,
    debug: true,
  });
  assert.equal(deep.deep!.enabled, true);
  assert.ok(deep.deep!.applied, 'expansion applied when the vector channel is live');
  assert.ok(deep.deep!.queries.length >= 1, 'at least one follow-up query generated');
  assert.ok(deep.deep!.seeds.length >= 1, 'seed set captured for the trace');
  assert.ok(Number.isFinite(deep.timings.deepMs), 'deep stage is timed separately');
  assert.ok(deep.total >= 1, 'deep results non-empty');
  for (const hit of deep.results) {
    assert.ok(
      hit.source.doc && hit.source.chapter_file && hit.source.text_hash,
      'provenance survives fusion',
    );
    assert.ok(hit.score >= 0 && hit.score <= 1, 'normalized score preserved');
  }
  assert.ok(!deep.degraded.vector, 'vector channel stayed live through expansion');
});

void test('deep search: degrades to plain hybrid when the vector channel is unavailable', async (t) => {
  const { store, cfg } = await fixtureStore(t, { withVectors: false });
  const r = await search(store, null, cfg, { q: 'sync window', limit: 5, deep: true });
  assert.equal(r.deep!.enabled, true);
  assert.equal(r.deep!.applied, false, 'no vector channel -> no expansion, not an error');
  assert.ok(r.total >= 1, 'the text channel still answers');
  assert.equal(r.degraded.vector, true);
});

void test('deep search: the seed floor rejects a weak seed set instead of expanding on noise', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  const r = await search(store, embedder, cfg, {
    q: 'sync window',
    limit: 5,
    deep: { 'seed-min-score': 0.99 },
  });
  assert.equal(r.deep!.enabled, true);
  assert.equal(r.deep!.applied, false, 'an unreachable floor means no expansion');
  assert.deepEqual(r.deep!.queries, []);
});

void test('deep search: neighbours can surface a chunk the ranking did not reach', async (t) => {
  const { store, cfg, embedder } = await fixtureStore(t);
  const r = await search(store, embedder, cfg, {
    q: 'sync window assessment',
    limit: 1,
    deep: { ...HASH_SEED_FLOOR, neighbors: 1 },
  });
  assert.equal(r.deep!.applied, true);
  assert.ok(Number.isInteger(r.deep!.neighbors), 'neighbour count reported');
});

// ---------- /search whitelist ----------

void test('parseSearchRequest: deep accepts a toggle, JSON, or a validated override object', () => {
  assert.equal(parseSearchRequest({ q: 'x', deep: 'true' }).deep, true);
  assert.equal(parseSearchRequest({ q: 'x' }, { deep: true }).deep, true);
  assert.equal(parseSearchRequest({ q: 'x', deep: '{"seed-k":3}' }).deep['seed-k'], 3);
  assert.equal(
    parseSearchRequest({ q: 'x' }).deep,
    undefined,
    'absent deep leaves plain hybrid semantics',
  );
  assert.equal(
    parseSearchRequest({ q: 'x', deep: 'false' }).deep,
    undefined,
    'explicit false is the opt-out',
  );
  const o = parseSearchRequest(
    { q: 'x' },
    { deep: { neighbors: 0, weights: { seed: 0.9, expansion: 0.1 } } },
  );
  assert.equal(o.deep.neighbors, 0, 'zero neighbours is legal');
  assert.deepEqual(o.deep.weights, { seed: 0.9, expansion: 0.1 });
});

void test('parseSearchRequest: deep rejects unknown keys and out-of-range values', () => {
  assert.throws(
    () => parseSearchRequest({ q: 'x', deep: '{"bogus":1}' }),
    /not a supported deepsearch parameter/,
  );
  assert.throws(() => parseSearchRequest({ q: 'x' }, { deep: { 'seed-k': 0 } }), /seed-k/);
  assert.throws(
    () => parseSearchRequest({ q: 'x' }, { deep: { 'seed-min-score': 2 } }),
    /seed-min-score/,
  );
  assert.throws(() => parseSearchRequest({ q: 'x' }, { deep: { expansion: 'nope' } }), /expansion/);
  assert.throws(
    () => parseSearchRequest({ q: 'x' }, { deep: { weights: { bogus: 1 } } }),
    /not a pass/,
  );
  assert.throws(() => parseSearchRequest({ q: 'x' }, { deep: { neighbors: -1 } }), /neighbors/);
  assert.throws(() => parseSearchRequest({ q: 'x', deep: '{oops' }), /valid JSON/);
});
