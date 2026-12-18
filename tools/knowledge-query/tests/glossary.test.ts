// tests/glossary.test.ts — domain glossary query understanding (roadmap WI-DM3):
// surface matching (longest-first, CJK substring vs ASCII word boundary, span
// masking), expansion derivation, the strict byte-identity contract on a miss
// (decision appendix D #8), the use-for gates, and the /domain/glossary endpoint.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  parseGlossary,
  loadGlossary,
  understandQuery,
  resetGlossaryCache,
  resolveGlossaryPath,
  normalizeKey,
} from '../src/glossary.ts';
import { buildFtsQuery, expandQuery } from '../src/query-expansion.ts';
import { search } from '../src/search.ts';
import { openStore } from '../src/store.ts';
import { loadConfig } from '../src/config.ts';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';

const FIXTURE_GLOSSARY = {
  generated_at: '2026-10-17T00:00:00.000Z',
  terms: [
    {
      id: 'orga-direct',
      en: 'Orga Direct',
      'zh-Hans': 'Orga Direct',
      variants: ['orga direct'],
      category: 'product',
      confidence: 'EXTRACTED',
      'definition-en': 'A push-messaging platform.',
      source: { chapters: ['x'] },
    },
    {
      id: 'sync-fee',
      en: 'sync window',
      'zh-Hans': '同步窗口',
      variants: ['sync'],
      category: 'fee',
      confidence: 'EXTRACTED',
      'definition-en': 'Fee paid between provider and consumer.',
      'definition-zh-Hans': '提供方与消费方之间的费用。',
      source: { chapters: ['x'] },
    },
    {
      id: 'sync',
      en: 'sync',
      'zh-Hans': '同步',
      variants: [],
      category: 'fee',
      confidence: 'EXTRACTED',
      source: { chapters: ['x'] },
    },
    {
      id: 'settlement',
      en: 'settlement',
      'zh-Hans': '结算流程',
      variants: [],
      category: 'flow',
      confidence: 'EXTRACTED',
      source: { chapters: ['x'] },
    },
  ],
};

function fixtureGlossaryParse() {
  return parseGlossary(FIXTURE_GLOSSARY, 'fixture');
}

// ---------- understandQuery: matching ----------

void test('understandQuery: longest surface wins and masks overlaps', () => {
  const g = fixtureGlossaryParse();
  const u = understandQuery(g, 'orga direct sync', 5);
  assert.deepEqual(
    u.terms.map((t) => t.surface),
    ['orga direct', 'sync'],
    '"orga direct" must win over "orga"-prefix overlap; no double-fire',
  );
});

void test('understandQuery: CJK surfaces match inside the query, ASCII need boundaries', () => {
  const g = fixtureGlossaryParse();
  const u = understandQuery(g, '同步窗口是什么', 5);
  assert.deepEqual(
    u.terms.map((t) => t.surface),
    ['同步窗口'],
    'CJK term matches without word boundaries',
  );
  const mid = understandQuery(g, 'xinterchangey', 5);
  assert.equal(mid.terms.length, 0, 'ASCII surface must not match mid-word');
});

void test('understandQuery: expansions are the hit term other surfaces, capped', () => {
  const g = fixtureGlossaryParse();
  const u = understandQuery(g, '同步窗口 费率', 1);
  assert.deepEqual(u.expansions, ['sync window'], 'zh query gains the English name, capped');
  const all = understandQuery(g, 'sync window', 10);
  assert.ok(all.terms.some((t) => t.surface === 'sync window'));
  assert.ok(
    all.expansions.includes('同步窗口'),
    'en query gains the zh name; surfaces already in the query are skipped',
  );
  assert.ok(!all.expansions.includes('sync'), 'the query already contains it');
});

void test('understandQuery: code-like surfaces get kind=code', () => {
  const g = parseGlossary(
    {
      generated_at: 'x',
      terms: [
        {
          id: 'code-0100',
          en: '0100',
          'zh-Hans': '0100 状态请求',
          variants: [],
          category: 'message',
          confidence: 'EXTRACTED',
          source: { chapters: [] },
        },
      ],
    },
    'fixture',
  );
  const u = understandQuery(g, '0100 是什么');
  assert.equal(u.terms[0]?.kind, 'code');
});

// ---------- loadGlossary: degradation ----------

void test('loadGlossary: missing or broken file degrades to null, never throws', () => {
  assert.equal(loadGlossary('/nonexistent/glossary.yaml'), null);
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-glossary-'));
  const bad = path.join(dir, 'broken.yaml');
  writeFileSync(bad, 'terms: [ { id: unbalanced');
  resetGlossaryCache();
  assert.equal(loadGlossary(bad), null);
  rmSync(dir, { recursive: true, force: true });
});

// ---------- search() integration on a fixture index ----------

async function buildSearchFixture(
  t: any,
  extraChapters: { file: string; body: string; sidecar: string }[] = [],
) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-glossary-search-'));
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
  for (const extra of extraChapters) {
    writeFileSync(path.join(ch, extra.file), extra.body);
    writeFileSync(path.join(ch, extra.file.replace(/\.md$/, '.yaml')), extra.sidecar);
  }
  const glossaryPath = path.join(root, 'glossary.yaml');
  writeFileSync(glossaryPath, JSON.stringify(FIXTURE_GLOSSARY));
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'search:',
      '  queryUnderstanding:',
      '    enabled: false',
      'domain:',
      '  glossary:',
      `    path: ${glossaryPath}`,
      '  bilingual:',
      '    enabled: false',
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  const config = await loadConfig({ userConfig: cfgPath });
  const store = openStore(path.join(root, 'index-data', 'kb.sqlite'), {
    tokenizer: 'trigram',
  });
  t.after(() => {
    store.close();
  });
  return { config, store, root, glossaryPath };
}

void test('search: glossary miss is a strict no-op (byte-identical response)', async (t) => {
  const { config, store } = await buildSearchFixture(t);
  const on = {
    ...config,
    search: { ...config.search, queryUnderstanding: { enabled: true, 'max-expansions': 3 } },
  };
  const off = { ...config, search: { ...config.search, queryUnderstanding: { enabled: false } } };
  const strip = (r: any) => {
    const clone = { ...r }; // wall-clock is not part of the contract
    delete clone.timings;
    return JSON.parse(JSON.stringify(clone));
  };
  const a = await search(store, null, on, {
    q: 'zzz unseen widget',
    channels: { text: true, vector: false },
  });
  const b = await search(store, null, off, {
    q: 'zzz unseen widget',
    channels: { text: true, vector: false },
  });
  assert.deepEqual(strip(a), strip(b), 'miss => identical (modulo wall-clock timings)');
  // a hit query with the switch OFF must also stay identical to a no-glossary run
  const c = await search(store, null, off, {
    q: 'sync window',
    channels: { text: true, vector: false },
  });
  assert.equal((c as any).understanding, undefined, 'disabled => never an understanding block');
});

void test('search: glossary hit expands the FTS query and reports understanding', async (t) => {
  const { config, store } = await buildSearchFixture(t);
  const on = {
    ...config,
    search: { ...config.search, queryUnderstanding: { enabled: true, 'max-expansions': 3 } },
  };
  // the corpus text has no CJK: the zh query only answers after expansion
  const r = (await search(store, null, on, {
    q: '同步窗口',
    channels: { text: true, vector: false },
  })) as any;
  assert.ok(r.understanding, 'hit => understanding block present');
  assert.deepEqual(
    r.understanding.terms.map((x: any) => x.surface),
    ['同步窗口'],
  );
  assert.ok(r.understanding.expansions.includes('sync window'), 'gains the English name');
  assert.ok(r.results.length >= 1, 'expansion branch made the zh query answerable');
  assert.equal(r.results[0].doc, 'org-b/fee-doc');
  // same query, understanding off: plain FTS cannot match CJK against this corpus
  const off = { ...config, search: { ...config.search, queryUnderstanding: { enabled: false } } };
  const r2 = (await search(store, null, off, {
    q: '同步窗口',
    channels: { text: true, vector: false },
  })) as any;
  assert.equal(r2.results.length, 0, 'no expansion -> no hit on an English-only corpus');
  assert.equal(r2.understanding, undefined);
});

void test('search: use-for gates separately control expansion and rerank feature', async (t) => {
  const { config, store } = await buildSearchFixture(t);
  const gated = {
    ...config,
    search: { ...config.search, queryUnderstanding: { enabled: true, 'max-expansions': 3 } },
    domain: {
      ...config.domain,
      glossary: { ...config.domain.glossary, 'use-for': ['aspect-hints'] },
    },
  };
  const r = (await search(store, null, gated, {
    q: '同步窗口',
    channels: { text: true, vector: false },
  })) as any;
  // aspect-hints only (deepsearch-side): neither FTS expansion nor rerank feature runs,
  // but the hit is still reported so callers can observe what WOULD have been used
  assert.ok(r.understanding, 'hit still reported');
  assert.deepEqual(r.results, [], 'no query-expansion => no expanded FTS branch');
});

// ---------- /domain/glossary endpoint ----------

void test('GET /domain/glossary: whitelisted params, disabled artifact answers empty', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-glossary-http-'));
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
  writeFileSync(path.join(ch, '001-fee.md'), 'The sync window table.');
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nkeywords: [sync]\nsource: { pages: [4] }\n',
  );
  const glossaryPath = path.join(root, 'glossary.yaml');
  writeFileSync(glossaryPath, JSON.stringify(FIXTURE_GLOSSARY));
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'domain:',
      '  glossary:',
      `    path: ${glossaryPath}`,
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
  const url = `http://127.0.0.1:${addr.port}`;
  const full = await (await fetch(`${url}/domain/glossary`)).json();
  assert.equal(full.enabled, true);
  assert.equal(full.total, 4);
  assert.equal(full.returned, 4);
  const filtered = await (await fetch(`${url}/domain/glossary?category=fee&limit=1`)).json();
  assert.equal(filtered.returned, 1);
  assert.equal(filtered.terms[0].id, 'sync-fee');
  const lookup = await (
    await fetch(`${url}/domain/glossary?q=${encodeURIComponent('同步窗口')}`)
  ).json();
  assert.equal(lookup.returned, 1);
  assert.equal(lookup.terms[0].id, 'sync-fee');
  // disabled artifact: 200 + empty, never an error (design §9)
  config.domain.glossary.enabled = false;
  const off = await (await fetch(`${url}/domain/glossary`)).json();
  assert.equal(off.enabled, false);
  assert.equal(off.total, 0);
  // /health reports the domain layer
  const health = await (await fetch(`${url}/health`)).json();
  assert.equal(health.domain.glossary.enabled, false);
});

// ---------- WI-DM4: bilingual cross-lingual expansion (same FTS channel) ----------

const FIXTURE_BILINGUAL = {
  generated_at: '2026-10-17T00:00:00.000Z',
  pairs: [
    {
      en: 'sync window',
      'zh-Hans': '同步窗口',
      region: 'cn',
      kind: 'term',
      confidence: 'EXTRACTED',
      source: 'test',
    },
    {
      en: 'escalation',
      'zh-Hans': '拒付',
      'zh-Hant': '拒付',
      region: 'cn',
      kind: 'term',
      confidence: 'EXTRACTED',
      source: 'test',
    },
  ],
};

void test('bilingual: CJK query gains English counterparts on the FTS channel with vectors OFF', async (t) => {
  const { config, store, glossaryPath, root } = await buildSearchFixture(t);
  const blPath = path.join(root, 'bilingual.yaml');
  writeFileSync(blPath, JSON.stringify(FIXTURE_BILINGUAL));
  const cfg = {
    ...config,
    search: { ...config.search, queryUnderstanding: { enabled: false } }, // bilingual must work alone
    domain: {
      ...config.domain,
      glossary: { ...config.domain.glossary, path: glossaryPath, enabled: false },
      bilingual: { enabled: true, 'expand-queries': true, path: blPath },
    },
  };
  // the corpus text has no CJK: only the bilingual expansion can answer this query
  const r = (await search(store, null, cfg, {
    q: '同步窗口 费率',
    channels: { text: true, vector: false },
  })) as any;
  assert.ok(r.bilingual, 'bilingual trace present on hit');
  assert.ok(r.bilingual.expansions.includes('sync window'));
  assert.ok(
    r.results.length >= 1,
    'zh query answered via expansion while the vector channel is OFF',
  );
  assert.equal(r.results[0].doc, 'org-b/fee-doc');
  assert.equal(r.understanding, undefined, 'glossary understanding untouched by bilingual path');
  // English queries never trigger the bilingual path (noise guard)
  const en = (await search(store, null, cfg, {
    q: 'sync window',
    channels: { text: true, vector: false },
  })) as any;
  assert.equal(en.bilingual, undefined);
  // switch off -> byte-identical miss
  const off = {
    ...cfg,
    domain: { ...cfg.domain, bilingual: { ...cfg.domain.bilingual, enabled: false } },
  };
  const r2 = (await search(store, null, off, {
    q: '同步窗口 费率',
    channels: { text: true, vector: false },
  })) as any;
  assert.equal(r2.results.length, 0);
  assert.equal(r2.bilingual, undefined);
});

void test('bilingual: zh-Hant surface expands too (traditional-script queries)', async (t) => {
  const { config, store, glossaryPath, root } = await buildSearchFixture(t);
  const blPath = path.join(root, 'bilingual.yaml');
  const withHant = {
    generated_at: 'x',
    pairs: [
      {
        en: 'sync window',
        'zh-Hans': '同步窗口',
        'zh-Hant': '交換費',
        region: 'tw',
        kind: 'term',
        confidence: 'EXTRACTED',
        source: 'test',
      },
    ],
  };
  writeFileSync(blPath, JSON.stringify(withHant));
  const cfg = {
    ...config,
    search: { ...config.search, queryUnderstanding: { enabled: false } },
    domain: {
      ...config.domain,
      glossary: { ...config.domain.glossary, path: glossaryPath, enabled: false },
      bilingual: { enabled: true, 'expand-queries': true, path: blPath },
    },
  };
  const r = (await search(store, null, cfg, {
    q: '交換費',
    channels: { text: true, vector: false },
  })) as any;
  assert.ok(r.bilingual, 'traditional query hits the zh-Hant surface');
  assert.ok(r.results.length >= 1);
});

// ---------- WI-DM5: concept-map neighbour expansion (default OFF) ----------

const FIXTURE_CONCEPT_MAP = {
  generated_at: '2026-10-17T00:00:00.000Z',
  nodes: [
    { id: 'term:sync-fee', label: 'sync window', kind: 'term' },
    { id: 'term:settlement', label: 'settlement', kind: 'term' },
    { id: 'org-b/x/structure/field/1', label: 'DE 002', kind: 'structure-type' },
  ],
  edges: [
    {
      from: 'term:sync-fee',
      to: 'term:settlement',
      kind: 'relates-to',
      confidence: 'AMBIGUOUS',
      evidence: 'fixture: session-b settles sync',
    },
  ],
};

void test('conceptMap: default OFF keeps /search byte-identical even with glossary hits', async (t) => {
  const { config, store } = await buildSearchFixture(t);
  assert.equal(config.domain.conceptMap.enabled, false, 'shipped default is OFF');
  const withHit = {
    ...config,
    search: { ...config.search, queryUnderstanding: { enabled: true, 'max-expansions': 3 } },
  };
  const a = await search(store, null, withHit, {
    q: 'sync window',
    channels: { text: true, vector: false },
  });
  const noCm = {
    ...withHit,
    domain: {
      ...withHit.domain,
      conceptMap: { ...withHit.domain.conceptMap, enabled: true, path: '/nonexistent/cm.yaml' },
    },
  };
  const b = await search(store, null, noCm, {
    q: 'sync window',
    channels: { text: true, vector: false },
  });
  const strip = (r: any) => {
    const clone = { ...r };
    delete clone.timings;
    return JSON.parse(JSON.stringify(clone));
  };
  assert.deepEqual(strip(a), strip(b), 'missing map / disabled => identical');
});

void test('conceptMap: enabled + glossary hit expands 1-hop neighbours', async (t) => {
  const cmPath0 = path.join(
    tmpdir(),
    `cm-${Date.now()}-${Math.random().toString(36).slice(2)}.yaml`,
  );
  writeFileSync(cmPath0, JSON.stringify(FIXTURE_CONCEPT_MAP));
  t.after(() => {
    rmSync(cmPath0, { force: true });
  });
  // the corpus text has no "settlement": only the graph neighbour can reach it
  const { config, store, root } = await buildSearchFixture(t, [
    {
      file: '002-settle.md',
      body: 'Net settlement of sync obligations occurs at the session-b cycle.',
      sidecar:
        'seq: 2\nfile: 002-settle.md\ntitle: Settlement\nkeywords: [settlement]\nsource: { pages: [9] }\n',
    },
  ]);
  const cmPath = path.join(root, 'concept-map.yaml');
  writeFileSync(cmPath, JSON.stringify(FIXTURE_CONCEPT_MAP));
  const cfg = {
    ...config,
    search: { ...config.search, queryUnderstanding: { enabled: true, 'max-expansions': 3 } },
    domain: {
      ...config.domain,
      conceptMap: {
        enabled: true,
        path: cmPath,
        neighbors: 1,
        // G2 contract: search-time expansion is now opt-in (guidance-only by default)
        'search-expansion': true,
      },
    },
  };
  const r = (await search(store, null, cfg, {
    q: 'sync window',
    channels: { text: true, vector: false },
  })) as any;
  assert.ok(r.conceptMap, 'neighbour trace present');
  assert.deepEqual(r.conceptMap.expanded, ['settlement']);
  const hit = r.results.find((x: any) => x.chapter_file === '002-settle.md');
  assert.ok(hit, 'the neighbour-only chapter became reachable');
});

// ---------- M2-WI5: shipped nop-platform terminology pack ----------

// The shipped pack itself (extracted/domain/glossary.yaml), not a fixture: these tests
// pin the nop-platform entries' presence, bilingual surfaces, id/category convention,
// collision-free normalized surfaces, and the actual expansion behavior they produce.
const SHIPPED_GLOSSARY = resolveGlossaryPath('extracted/domain/glossary.yaml');

void test('shipped pack: nop-platform entries load bilingual with unique ids and surfaces', () => {
  resetGlossaryCache();
  const g = loadGlossary(SHIPPED_GLOSSARY);
  assert.ok(g, 'shipped glossary parses and loads non-null');
  const nop = g.terms.filter((t) => t.category === 'nop-platform');
  assert.deepEqual(
    nop.map((t) => t.id),
    ['nop-xdsl', 'nop-delta', 'nop-bizmodel', 'nop-flux', 'nop-xmeta', 'nop-orm', 'nop-vfs'],
    'the seven nop entries ship with stable nop-* ids',
  );
  assert.ok(
    nop.every((t) => t.en && t['zh-Hans'] && t.variants.length),
    'every nop entry carries en + zh-Hans surfaces and variants',
  );
  const owner = new Map<string, string>();
  for (const t of g.terms) {
    for (const s of [t.en, t['zh-Hans'], ...(t.variants ?? [])]) {
      const key = normalizeKey(s);
      if (!key) continue;
      const prev = owner.get(key);
      assert.ok(!prev || prev === t.id, `no duplicate normalized surface across terms: ${key}`);
      owner.set(key, t.id);
    }
  }
});

void test('shipped pack: nop queries understand terms in both language directions', () => {
  const g = loadGlossary(SHIPPED_GLOSSARY)!;
  const en = understandQuery(g, 'how does xmeta mapping work', 3);
  assert.deepEqual(
    en.terms.map((t) => t.surface),
    ['xmeta'],
  );
  assert.equal(en.terms[0].canonical, 'nop-xmeta');
  assert.ok(en.expansions.includes('nop 元数据模型（xmeta）'), 'en query gains the zh counterpart');
  assert.ok(en.expansions.length <= 3, 'maxExpansions respected');
  const zh = understandQuery(g, 'Delta 层覆盖 VFS 资源', 3);
  assert.deepEqual(
    zh.terms.map((t) => t.canonical).sort(),
    ['nop-delta', 'nop-vfs'],
    'raw nop tokens hit the pack',
  );
  assert.ok(
    zh.expansions.includes('Delta (nop Delta Layer)') &&
      zh.expansions.includes('VFS (nop Virtual File System)'),
    'zh query gains the English counterparts',
  );
  assert.deepEqual(
    understandQuery(g, 'zzz unseen widget', 3),
    { terms: [], expansions: [] },
    'miss stays a strict no-op on the shipped pack',
  );
});

void test('shipped pack: expandQuery adds FTS OR-branches and rerank terms on nop hits', async () => {
  const config = await loadConfig({});
  const q = 'how does xmeta mapping work';
  const base = buildFtsQuery(q);
  const expanded = expandQuery(q, config);
  assert.ok(expanded.ftsMatch, 'hit query keeps a match');
  assert.ok(expanded.ftsMatch.startsWith(base.match!), 'the original branch is retained');
  assert.ok(expanded.ftsMatch.includes(' OR '), 'expansion branches were appended');
  assert.ok(expanded.ftsMatch.includes('"xmeta.xml"'), 'the raw-token variant joins the match');
  assert.ok(
    config.domain.glossary['use-for'].includes('rerank-feature'),
    'shipped config feeds the rerank feature',
  );
  assert.ok(
    expanded.rerankTerms.some((t) => t.includes('xmeta')),
    'rerank terms carry the expansion tokens',
  );
  assert.ok(expanded.understanding?.terms.some((t) => t.canonical === 'nop-xmeta'));
  // strict no-op retained on the shipped pack: a miss stays byte-identical to the
  // plain FTS construction
  const missQ = 'zzz unseen widget';
  const missBase = buildFtsQuery(missQ);
  const miss = expandQuery(missQ, config);
  assert.equal(miss.ftsMatch, missBase.match, 'miss ftsMatch byte-identical');
  assert.deepEqual(miss.rerankTerms, missBase.terms, 'miss rerank terms byte-identical');
  assert.deepEqual(miss.understanding?.terms, []);
});

void test('shipped pack: an English nop query reaches Chinese-only corpus via expansion', async (t) => {
  const { config, store } = await buildSearchFixture(t, [
    {
      file: '002-delta.md',
      body: 'nop 差量层通过 VFS 资源覆盖 BizModel 字段。',
      sidecar:
        'seq: 2\nfile: 002-delta.md\ntitle: nop 差量层\nkeywords: [差量]\nsource: { pages: [7] }\n',
    },
  ]);
  const cfg = {
    ...config,
    search: { ...config.search, queryUnderstanding: { enabled: true, 'max-expansions': 3 } },
    domain: {
      ...config.domain,
      glossary: { ...config.domain.glossary, path: SHIPPED_GLOSSARY, enabled: true },
    },
  };
  // the query contains no CJK and the corpus chapter is Chinese-only: only the
  // glossary's zh expansion branch can reach it
  const on = (await search(store, null, cfg, {
    q: 'delta layer',
    channels: { text: true, vector: false },
  })) as any;
  assert.ok(on.understanding, 'nop hit reported as understood');
  assert.ok(on.understanding.expansions.includes('nop 差量（Delta）'), 'zh expansion derived');
  const hit = on.results.find((x: any) => x.chapter_file === '002-delta.md');
  assert.ok(hit, 'the zh-only chapter became reachable through the expansion branch');
  // same query, understanding off: raw FTS cannot cross the language gap
  const off = {
    ...cfg,
    search: { ...cfg.search, queryUnderstanding: { enabled: false } },
  };
  const r2 = (await search(store, null, off, {
    q: 'delta layer',
    channels: { text: true, vector: false },
  })) as any;
  assert.equal(
    r2.results.filter((x: any) => x.chapter_file === '002-delta.md').length,
    0,
    'no expansion -> the zh-only chapter stays unreachable',
  );
});

// ---------- WI-DM6: /domain/terms + /domain/concepts ----------

void test('GET /domain/terms and /domain/concepts: read-only surfaces with whitelisted params', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-domain-http-'));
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
  writeFileSync(path.join(ch, '001-fee.md'), 'The sync window table.');
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nkeywords: [sync]\nsource: { pages: [4] }\n',
  );
  const blPath = path.join(root, 'bilingual.yaml');
  writeFileSync(blPath, JSON.stringify(FIXTURE_BILINGUAL));
  const cmPath = path.join(root, 'cm.yaml');
  writeFileSync(cmPath, JSON.stringify(FIXTURE_CONCEPT_MAP));
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'domain:',
      '  bilingual:',
      `    path: ${blPath}`,
      '  conceptMap:',
      '    enabled: true',
      `    path: ${cmPath}`,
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
  const url = `http://127.0.0.1:${addr.port}`;
  const terms = await (await fetch(`${url}/domain/terms`)).json();
  assert.equal(terms.enabled, true);
  assert.equal(terms.total, 2);
  assert.ok(terms.pairs[0].en);
  const filtered = await (await fetch(`${url}/domain/terms?region=cn&limit=1`)).json();
  assert.equal(filtered.returned, 1);
  const concepts = await (await fetch(`${url}/domain/concepts`)).json();
  assert.equal(concepts.enabled, true);
  assert.equal(concepts.terms, 2);
  const one = await (await fetch(`${url}/domain/concepts?term=settlement`)).json();
  assert.equal(one.degree, 1);
  assert.deepEqual(one.neighbors, ['sync-fee']);
  // disabled artifact: 200 + empty, never an error
  const cmOff = { ...config };
  cmOff.domain = { ...config.domain, conceptMap: { ...config.domain.conceptMap, enabled: false } };
  const state2 = await ServiceState.open({
    config: cmOff,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const server2 = await startHttpServer(state2, { port: 0 });
  t.after(() => {
    server2.close();
    state2.close();
  });
  const addr2 = server2.address() as { port: number };
  const off = await (await fetch(`http://127.0.0.1:${addr2.port}/domain/concepts`)).json();
  assert.equal(off.enabled, false);
});
