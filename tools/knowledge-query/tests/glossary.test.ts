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
} from '../src/glossary.ts';
import { search } from '../src/search.ts';
import { openStore } from '../src/store.ts';
import { loadConfig } from '../src/config.ts';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';

const FIXTURE_GLOSSARY = {
  generated_at: '2026-10-17T00:00:00.000Z',
  terms: [
    {
      id: 'acme-direct',
      en: 'Acme Direct',
      'zh-Hans': 'Acme Direct',
      variants: ['acme direct'],
      category: 'product',
      confidence: 'EXTRACTED',
      'definition-en': 'A push-payment platform.',
      source: { chapters: ['x'] },
    },
    {
      id: 'interchange-fee',
      en: 'interchange fee',
      'zh-Hans': '交换费',
      variants: ['interchange'],
      category: 'fee',
      confidence: 'EXTRACTED',
      'definition-en': 'Fee paid between acquirer and issuer.',
      'definition-zh-Hans': '收单方与发卡方之间的费用。',
      source: { chapters: ['x'] },
    },
    {
      id: 'interchange',
      en: 'interchange',
      'zh-Hans': '交换',
      variants: [],
      category: 'fee',
      confidence: 'EXTRACTED',
      source: { chapters: ['x'] },
    },
    {
      id: 'settlement',
      en: 'settlement',
      'zh-Hans': '清算结算',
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
  const u = understandQuery(g, 'acme direct interchange', 5);
  assert.deepEqual(
    u.terms.map((t) => t.surface),
    ['acme direct', 'interchange'],
    '"acme direct" must win over "acme"-prefix overlap; no double-fire',
  );
});

void test('understandQuery: CJK surfaces match inside the query, ASCII need boundaries', () => {
  const g = fixtureGlossaryParse();
  const u = understandQuery(g, '交换费是什么', 5);
  assert.deepEqual(
    u.terms.map((t) => t.surface),
    ['交换费'],
    'CJK term matches without word boundaries',
  );
  const mid = understandQuery(g, 'xinterchangey', 5);
  assert.equal(mid.terms.length, 0, 'ASCII surface must not match mid-word');
});

void test('understandQuery: expansions are the hit term other surfaces, capped', () => {
  const g = fixtureGlossaryParse();
  const u = understandQuery(g, '交换费 费率', 1);
  assert.deepEqual(u.expansions, ['interchange fee'], 'zh query gains the English name, capped');
  const all = understandQuery(g, 'interchange fee', 10);
  assert.ok(all.terms.some((t) => t.surface === 'interchange fee'));
  assert.ok(
    all.expansions.includes('交换费'),
    'en query gains the zh name; surfaces already in the query are skipped',
  );
  assert.ok(!all.expansions.includes('interchange'), 'the query already contains it');
});

void test('understandQuery: code-like surfaces get kind=code', () => {
  const g = parseGlossary(
    {
      generated_at: 'x',
      terms: [
        {
          id: 'mti-0100',
          en: '0100',
          'zh-Hans': '0100 授权请求',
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
  const doc = path.join(root, 'mc', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: mc/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'The interchange fee table lists rates per program tier and region.',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Interchange Fee Table\nsummary: fee rates per program\nkeywords: [interchange, fee]\nsource: { pages: [4, 5] }\n',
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
    q: 'interchange fee',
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
    q: '交换费',
    channels: { text: true, vector: false },
  })) as any;
  assert.ok(r.understanding, 'hit => understanding block present');
  assert.deepEqual(
    r.understanding.terms.map((x: any) => x.surface),
    ['交换费'],
  );
  assert.ok(r.understanding.expansions.includes('interchange fee'), 'gains the English name');
  assert.ok(r.results.length >= 1, 'expansion branch made the zh query answerable');
  assert.equal(r.results[0].doc, 'mc/fee-doc');
  // same query, understanding off: plain FTS cannot match CJK against this corpus
  const off = { ...config, search: { ...config.search, queryUnderstanding: { enabled: false } } };
  const r2 = (await search(store, null, off, {
    q: '交换费',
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
    q: '交换费',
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
  const doc = path.join(root, 'mc', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: mc/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(path.join(ch, '001-fee.md'), 'The interchange fee table.');
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Interchange Fee Table\nkeywords: [interchange]\nsource: { pages: [4] }\n',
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
  assert.equal(filtered.terms[0].id, 'interchange-fee');
  const lookup = await (
    await fetch(`${url}/domain/glossary?q=${encodeURIComponent('交换费')}`)
  ).json();
  assert.equal(lookup.returned, 1);
  assert.equal(lookup.terms[0].id, 'interchange-fee');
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
      en: 'interchange fee',
      'zh-Hans': '交换费',
      region: 'cn',
      kind: 'term',
      confidence: 'EXTRACTED',
      source: 'test',
    },
    {
      en: 'chargeback',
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
    q: '交换费 费率',
    channels: { text: true, vector: false },
  })) as any;
  assert.ok(r.bilingual, 'bilingual trace present on hit');
  assert.ok(r.bilingual.expansions.includes('interchange fee'));
  assert.ok(
    r.results.length >= 1,
    'zh query answered via expansion while the vector channel is OFF',
  );
  assert.equal(r.results[0].doc, 'mc/fee-doc');
  assert.equal(r.understanding, undefined, 'glossary understanding untouched by bilingual path');
  // English queries never trigger the bilingual path (noise guard)
  const en = (await search(store, null, cfg, {
    q: 'interchange fee',
    channels: { text: true, vector: false },
  })) as any;
  assert.equal(en.bilingual, undefined);
  // switch off -> byte-identical miss
  const off = {
    ...cfg,
    domain: { ...cfg.domain, bilingual: { ...cfg.domain.bilingual, enabled: false } },
  };
  const r2 = (await search(store, null, off, {
    q: '交换费 费率',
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
        en: 'interchange fee',
        'zh-Hans': '交换费',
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
    { id: 'term:interchange-fee', label: 'interchange fee', kind: 'term' },
    { id: 'term:settlement', label: 'settlement', kind: 'term' },
    { id: 'mc/x/structure/field/1', label: 'DE 002', kind: 'structure-type' },
  ],
  edges: [
    {
      from: 'term:interchange-fee',
      to: 'term:settlement',
      kind: 'relates-to',
      confidence: 'AMBIGUOUS',
      evidence: 'fixture: clearing settles interchange',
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
    q: 'interchange fee',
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
    q: 'interchange fee',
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
      body: 'Net settlement of interchange obligations occurs at the clearing cycle.',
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
    q: 'interchange fee',
    channels: { text: true, vector: false },
  })) as any;
  assert.ok(r.conceptMap, 'neighbour trace present');
  assert.deepEqual(r.conceptMap.expanded, ['settlement']);
  const hit = r.results.find((x: any) => x.chapter_file === '002-settle.md');
  assert.ok(hit, 'the neighbour-only chapter became reachable');
});

// ---------- WI-DM6: /domain/terms + /domain/concepts ----------

void test('GET /domain/terms and /domain/concepts: read-only surfaces with whitelisted params', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-domain-http-'));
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
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(path.join(ch, '001-fee.md'), 'The interchange fee table.');
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Interchange Fee Table\nkeywords: [interchange]\nsource: { pages: [4] }\n',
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
  assert.deepEqual(one.neighbors, ['interchange-fee']);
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
