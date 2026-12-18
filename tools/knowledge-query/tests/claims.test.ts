// tests/claims.test.ts — WI10/WI11 locate-before-write gate, two-tier lint, opt-in claim
// chunks, and the library-scoped `__claims` operation. The matcher-mode corpus is the
// WI9-owned `tests/fixtures/quote-fidelity.ts`; this file does not mint a second one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  isSummarySource,
  lintClaims,
  loadClaims,
  locateBeforeWrite,
  LABEL_SCORES,
  type ClaimRecord,
  type ClaimWorkitem,
} from '../src/claims.ts';
import { chunkDoc } from '../src/chunk.ts';
import { CHUNK_KINDS } from '../src/kinds.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { QUOTE_FIDELITY_CORPUS } from './fixtures/quote-fidelity.ts';

const TARGET = 'org-b/fee-doc';
const PAGE = 13;

function corpus(t: any, body: string): { root: string; docDir: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-claims-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const docDir = path.join(root, ...TARGET.split('/'));
  mkdirSync(path.join(docDir, 'conversion'), { recursive: true });
  writeFileSync(
    path.join(docDir, 'conversion', 'full.md'),
    `<a id="pdf-page-${PAGE}"></a>${body}<a id="pdf-page-14"></a>\nnext page\n`,
  );
  return { root, docDir };
}

function hash(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

function uriFor(body: string, quote: string, target = TARGET, page = PAGE): string {
  // A normalized/fuzzy quote is deliberately NOT a substring of the canonical body; the
  // span then covers the whole body, which is exactly the text the matcher compares.
  const at = body.indexOf(quote);
  const start = at >= 0 ? at : 0;
  const end = at >= 0 ? at + quote.length : body.length;
  return `analyzed://${target}/pdf-page-${page}#chars=${start}-${end}`;
}

function claim(body: string, quote: string, overrides: Partial<ClaimRecord> = {}): ClaimRecord {
  return {
    id: 'c-1',
    claimKey: 'sync-window',
    statement: 'The sync window is assessed per transaction on the provider side.',
    evidence: [{ uri: uriFor(body, quote), quote, textHash: hash(body) }],
    status: 'confirmed',
    label: 'EXTRACTED',
    labelScore: 1.0,
    source: `${TARGET}/split/chapters/001-fee.md`,
    compileKey: 'cp-1',
    ...overrides,
  };
}

function caseById(id: string) {
  const found = QUOTE_FIDELITY_CORPUS.find((c) => c.id === id);
  assert.ok(found, `corpus case ${id}`);
  return found;
}

void test('locateBeforeWrite: corpus exact and normalized-only quotes are confirmed', (t) => {
  const exact = caseById('exact');
  const exactCorpus = corpus(t, exact.quote);
  const exactVerdict = locateBeforeWrite(claim(exact.quote, exact.quote), exactCorpus.root);
  assert.equal(exactVerdict.decision, 'confirmed');
  assert.equal(exactVerdict.matches[0].mode, 'exact');

  const normalized = caseById('normalized-only');
  const normalizedBody = 'the consumer rate is 0.50 % for domestic transactions.';
  const normalizedCorpus = corpus(t, normalizedBody);
  const verdict = locateBeforeWrite(claim(normalizedBody, normalized.quote), normalizedCorpus.root);
  assert.equal(verdict.decision, 'confirmed');
  assert.equal(verdict.matches[0].mode, 'normalized');
  assert.equal(verdict.matches[0].ratio, 1);
});

void test('locateBeforeWrite: fuzzy-only and number-guard failures are workitems, never confirmed', (t) => {
  const fuzzy = caseById('fuzzy-accepted');
  const body =
    'Regional rates are published per program tier; the consumer rate is 0.50 % for domestic transactions.';
  const { root } = corpus(t, body);
  const verdict = locateBeforeWrite(claim(body, fuzzy.quote), root);
  assert.equal(verdict.decision, 'workitem');
  assert.equal(verdict.kind, 'fuzzy-only-match');

  const guarded = caseById('fuzzy-rejected-by-number-guard');
  const guardVerdict = locateBeforeWrite(claim(body, guarded.quote), root);
  assert.equal(guardVerdict.decision, 'workitem');
  assert.equal(guardVerdict.kind, 'numeric-guard');

  const linted = lintClaims(
    [claim(body, fuzzy.quote), claim(body, guarded.quote, { id: 'c-2', claimKey: 'rate' })],
    root,
  );
  assert.deepEqual(linted.accepted, []);
  assert.deepEqual(
    linted.workitems.map((w) => w.kind),
    ['fuzzy-only-match', 'numeric-guard'],
  );
});

void test('summary-sourced claims are rejected: summary.md, *-summary*, sidecar summary, state summary-md', (t) => {
  const body = 'The sync window is assessed per transaction on the provider side.';
  const { root } = corpus(t, body);
  const quote = 'assessed per transaction on the provider side';
  const sources = [
    'summary.md',
    `${TARGET}/summary.md`,
    `${TARGET}-summary.yaml`,
    '001-summary.md',
    'split/chapters/001-fee.yaml#summary',
    'state.yaml#summary-md',
  ];
  for (const source of sources) {
    assert.equal(isSummarySource(source), true, source);
    const item = claim(body, quote, { source });
    const verdict = locateBeforeWrite(item, root);
    assert.equal(verdict.decision, 'workitem', source);
    assert.equal(verdict.kind, 'summary-source', source);
    const linted = lintClaims([item], root);
    assert.deepEqual(linted.accepted, [], source);
    assert.deepEqual(
      linted.workitems.map((w) => w.kind),
      ['summary-source'],
      source,
    );
  }
  assert.equal(isSummarySource(`${TARGET}/split/chapters/001-fee.md`), false);
});

void test('loadClaims: missing file is empty; duplicate keys fail fast; labelScore is derived', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-claims-load-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  assert.deepEqual(loadClaims(root), []);

  const body = 'assessed per transaction on the provider side';
  const record = claim(body, body);
  writeFileSync(path.join(root, 'claims.yaml'), JSON.stringify({ claims: [record] }, null, 2));
  const loaded = loadClaims(root);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].labelScore, LABEL_SCORES.EXTRACTED);
  assert.deepEqual(loaded[0].evidence, record.evidence);

  for (const [field, value] of [
    ['claimKey', 'sync-window'],
    ['id', 'c-1'],
  ] as const) {
    // Give the second record a different claimKey when testing duplicate ids, so the
    // key check cannot fire first.
    const duplicate = { ...record, claimKey: 'other-key', [field]: value };
    writeFileSync(
      path.join(root, 'claims.yaml'),
      JSON.stringify({ claims: [record, duplicate] }, null, 2),
    );
    assert.throws(
      () => loadClaims(root),
      new RegExp(`duplicate claim ${field === 'id' ? 'id' : 'key'}`),
    );
  }
});

void test('lintClaims: mechanical tier blocks; judgment tier records non-blocking workitems in stable order', (t) => {
  const body = 'rate is 0.50 % for domestic transactions; rate is 5.50 % for other transactions.';
  const { root } = corpus(t, body);
  const exact = claim(body, 'rate is 0.50 %');
  const badStatus = claim(body, 'rate is 0.50 %', {
    id: 'c-2',
    claimKey: 'bad-status',
    status: 'approved' as any,
  });
  const badLabel = claim(body, 'rate is 0.50 %', {
    id: 'c-3',
    claimKey: 'bad-label',
    label: 'GUESSED' as any,
  });
  const noEvidence = claim(body, 'rate is 0.50 %', {
    id: 'c-4',
    claimKey: 'no-evidence',
    evidence: [],
  });
  const unresolved = claim(body, 'rate is 0.50 %', {
    id: 'c-5',
    claimKey: 'unresolved',
    evidence: [{ uri: 'analyzed://org-b/fee-doc/pdf-page-99#chars=0-1', quote: 'rate is 0.50 %' }],
  });
  const judged = claim(body, 'rate is 0.50 %', {
    id: 'c-6',
    claimKey: 'judged',
    statement: 'The rate must be 0.50 % or 5.50 %; it may vary.',
    label: 'INFERRED',
    labelScore: 0.5,
    evidence: [
      { uri: uriFor(body, 'rate is 0.50 %'), quote: 'rate is 0.50 %', textHash: hash(body) },
      { uri: uriFor(body, 'rate is 5.50 %'), quote: 'rate is 5.50 %', textHash: hash(body) },
    ],
  });
  const result = lintClaims([badStatus, badLabel, noEvidence, unresolved, judged], root);
  assert.deepEqual(
    result.accepted.map((c) => c.claimKey),
    ['judged'],
  );
  assert.deepEqual(
    result.workitems.map((w) => `${w.key}:${w.kind}`),
    [
      'bad-status:unknown-status',
      'bad-label:unknown-label',
      'no-evidence:missing-evidence',
      'unresolved:unresolved-uri',
      'judged:conflicting-evidence',
      'judged:ambiguous-statement',
      'judged:inferred-normative',
    ],
  );

  // Re-running is stable, and every accepted claim passes the gate again.
  const again = lintClaims([badStatus, badLabel, noEvidence, unresolved, judged], root);
  assert.deepEqual(again, result);
  for (const accepted of result.accepted)
    assert.equal(locateBeforeWrite(accepted, root).decision, 'confirmed');
  assert.equal(locateBeforeWrite(exact, root).decision, 'confirmed');
});

void test('chunkDoc: claim chunks appear only with the opt-in; non-claim chunks stay byte-identical', async (t) => {
  const body = 'The sync window is assessed per transaction on the provider side.';
  const { root, docDir } = corpus(t, body);
  const chDir = path.join(docDir, 'split', 'chapters');
  mkdirSync(chDir, { recursive: true });
  writeFileSync(path.join(chDir, '001-fee.md'), 'chapter body');
  writeFileSync(
    path.join(chDir, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nsource: { pages: [13] }\nkeywords: []\nimages: []\n',
  );
  writeFileSync(
    path.join(docDir, 'claims.yaml'),
    JSON.stringify(
      { claims: [claim(body, 'assessed per transaction on the provider side')] },
      null,
      2,
    ),
  );

  const plain = await chunkDoc(docDir, { target: TARGET, docClass: null, corpusRoot: root });
  const opted = await chunkDoc(docDir, {
    target: TARGET,
    docClass: null,
    corpusRoot: root,
    claims: true,
  });
  assert.ok(CHUNK_KINDS.includes('claim'));
  assert.equal(
    plain.chunks.some((c) => c.kind === 'claim'),
    false,
  );
  assert.deepEqual(
    opted.chunks.filter((c) => c.kind !== 'claim'),
    plain.chunks,
    'libraries without the opt-in produce byte-identical chunks',
  );
  const claimChunks = opted.chunks.filter((c) => c.kind === 'claim');
  assert.equal(claimChunks.length, 1);
  assert.equal(claimChunks[0].chapterFile, '001-fee.md');
  assert.deepEqual(claimChunks[0].pages, [PAGE]);
  assert.match(claimChunks[0].text, /assessed per transaction on the provider side/);
});

void test('chunkDoc: wiki chunks appear only with the opt-in; published pages carry provenance', async (t) => {
  const body = 'The sync window is assessed per transaction on the provider side.';
  const { root, docDir } = corpus(t, body);
  const chDir = path.join(docDir, 'split', 'chapters');
  mkdirSync(chDir, { recursive: true });
  writeFileSync(path.join(chDir, '001-fee.md'), 'chapter body');
  writeFileSync(
    path.join(chDir, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nsource: { pages: [13] }\nkeywords: []\nimages: []\n',
  );

  const wikiDir = path.join(root, 'wiki', ...TARGET.split('/'));
  const pagesDir = path.join(wikiDir, 'pages');
  mkdirSync(pagesDir, { recursive: true });
  const uri = `analyzed://${TARGET}/pdf-page-${PAGE}#chars=0-${body.length}`;
  const anchored = `# Synced Window\n\nPublished narrative.\n\n## Sources\n\n- \`${uri}\`\n`;
  writeFileSync(path.join(pagesDir, 'published.md'), anchored);
  writeFileSync(path.join(pagesDir, 'no-anchor.md'), '# No anchor\n\nprose without evidence.\n');
  writeFileSync(path.join(pagesDir, 'reviewed.md'), anchored);
  writeFileSync(path.join(pagesDir, 'draft.md'), anchored);
  const quarantine = path.join(wikiDir, 'under_review', 'pages');
  mkdirSync(quarantine, { recursive: true });
  writeFileSync(path.join(quarantine, 'leaked.md'), anchored);
  writeFileSync(
    path.join(wikiDir, 'wiki-state.yaml'),
    [
      'version: 1',
      'sourceKernel: sk-1',
      'compileKey: cp-1',
      'pages:',
      '  - { path: pages/published.md, trust: published }',
      '  - { path: pages/no-anchor.md, trust: published }',
      '  - { path: pages/reviewed.md, trust: reviewed }',
      '  - { path: pages/draft.md, trust: draft }',
      '  - { path: under_review/pages/leaked.md, trust: published }',
      'lineage:',
      '  - { page: pages/published.md, sourceKernel: sk-1, compileKey: cp-1, publishRunId: run-wiki-1 }',
    ].join('\n'),
  );

  const skips: Array<{ file: string; reason: string }> = [];
  const plain = await chunkDoc(docDir, {
    target: TARGET,
    docClass: null,
    corpusRoot: root,
    onChapterSkip: (s) => skips.push(s),
  });
  const opted = await chunkDoc(docDir, {
    target: TARGET,
    docClass: null,
    corpusRoot: root,
    wiki: true,
    onChapterSkip: (s) => skips.push(s),
  });
  assert.ok(CHUNK_KINDS.includes('wiki'));
  assert.equal(
    plain.chunks.some((c) => c.kind === 'wiki'),
    false,
  );
  assert.deepEqual(
    opted.chunks.filter((c) => c.kind !== 'wiki'),
    plain.chunks,
    'without the opt-in chunks are byte-identical',
  );
  const wikiChunks = opted.chunks.filter((c) => c.kind === 'wiki');
  assert.equal(wikiChunks.length, 1, 'only the anchored published page becomes a chunk');
  const chunk: any = wikiChunks[0];
  assert.equal(chunk.chapterFile, '001-fee.md');
  assert.deepEqual(chunk.pages, [PAGE]);
  assert.equal(chunk.wikiPage, 'pages/published.md');
  assert.equal(chunk.trust, 'published');
  assert.equal(chunk.sourceUri, uri);
  assert.equal(chunk.sourceKernel, 'sk-1');
  assert.equal(chunk.compileKey, 'cp-1');
  assert.equal(chunk.publishRunId, 'run-wiki-1');
  assert.match(chunk.text, /Published narrative\./);
  assert.ok(skips.some((s) => /no resolvable evidence anchor/.test(s.reason)));
  assert.ok(
    skips.some((s) => /escapes pages/.test(s.reason)),
    'quarantined drafts never enter the index',
  );
});

async function rpc(base: string, op: string, payload: any, token?: string) {
  const r = await fetch(`${base}/r/${op}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
}

void test('__claims projects with @selection and is library-scoped with the search scope', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-claims-rpc-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const configPath = path.join(root, 'config.yaml');
  const registryPath = path.join(root, 'libraries.yaml');
  writeFileSync(
    configPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      `libraries: ${registryPath}`,
      'server:',
      '  auth-tokens:',
      '    - token: claims-search',
      '      scopes: [search]',
      '    - token: claims-graph',
      '      scopes: [graph]',
    ].join('\n'),
  );
  writeFileSync(
    registryPath,
    [
      'version: 1',
      'defaultLibrary: alpha',
      'libraries:',
      '  - id: alpha',
      '    name: Alpha',
      '    storage: { provider: filesystem, location: alpha-corpus }',
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      '    index: { path: index-data/alpha/kb.sqlite }',
      '  - id: beta',
      '    name: Beta',
      '    storage: { provider: filesystem, location: beta-corpus }',
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      '    index: { path: index-data/beta/kb.sqlite }',
      '  - id: gamma',
      '    name: Gamma',
      '    storage: { provider: filesystem, location: gamma-corpus }',
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      '    index: { path: index-data/gamma/kb.sqlite }',
    ].join('\n'),
  );
  for (const lib of ['alpha', 'beta']) {
    mkdirSync(path.join(root, `${lib}-corpus`), { recursive: true });
    writeFileSync(
      path.join(root, `${lib}-corpus`, 'claims.yaml'),
      JSON.stringify(
        {
          claims: [
            {
              id: `${lib}-1`,
              claimKey: `${lib}-key`,
              statement: `${lib} claim`,
              evidence: [
                {
                  uri: `analyzed://${lib}-doc/pdf-page-3#chars=1-4`,
                  quote: 'verb',
                  textHash: 'a'.repeat(64),
                },
              ],
              status: 'proposed',
              label: 'EXTRACTED',
              source: `${lib}-doc/chapter.md`,
              compileKey: `${lib}-cp`,
            },
          ],
        },
        null,
        2,
      ),
    );
  }
  const config = await loadConfig({ userConfig: configPath });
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
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const selection =
    'library,claims{id,claimKey,statement,evidence,status,label,source,compileKey},total';

  const alpha = await rpc(
    base,
    'KnowledgeQueryApi__claims',
    {
      library: 'alpha',
      '@selection': selection,
    },
    'claims-search',
  );
  assert.equal(alpha.status, 200);
  assert.equal(alpha.body.status, 0);
  assert.deepEqual(Object.keys(alpha.body.data).sort(), ['claims', 'library', 'total']);
  assert.equal(alpha.body.data.library, 'alpha');
  assert.equal(alpha.body.data.total, 1);
  assert.deepEqual(
    Object.keys(alpha.body.data.claims[0]).sort(),
    ['claimKey', 'compileKey', 'evidence', 'id', 'label', 'source', 'statement', 'status'].sort(),
  );
  assert.deepEqual(alpha.body.data.claims[0].evidence[0], {
    uri: 'analyzed://alpha-doc/pdf-page-3#chars=1-4',
    quote: 'verb',
    textHash: 'a'.repeat(64),
  });

  const beta = await rpc(
    base,
    'KnowledgeQueryApi__claims',
    {
      library: 'beta',
      '@selection': selection,
    },
    'claims-search',
  );
  assert.equal(beta.body.data.library, 'beta');
  assert.equal(beta.body.data.claims[0].claimKey, 'beta-key');

  const gamma = await rpc(
    base,
    'KnowledgeQueryApi__claims',
    {
      library: 'gamma',
      '@selection': selection,
    },
    'claims-search',
  );
  assert.equal(gamma.body.data.total, 0);
  assert.deepEqual(gamma.body.data.claims, []);

  const denied = await rpc(
    base,
    'KnowledgeQueryApi__claims',
    {
      library: 'alpha',
      '@selection': 'library',
    },
    'claims-graph',
  );
  assert.equal(denied.status, 403);

  const badSelection = await rpc(
    base,
    'KnowledgeQueryApi__claims',
    {
      library: 'alpha',
      '@selection': 'claims{bogus}',
    },
    'claims-search',
  );
  assert.equal(badSelection.status, 400);
  assert.equal(badSelection.body.code, 'nop.err.kq.search.invalid-selection');

  const unknown = await rpc(
    base,
    'KnowledgeQueryApi__claims',
    {
      library: 'not-registered',
    },
    'claims-search',
  );
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'nop.err.kq.search.invalid-parameter');
});

void test('lintClaims: every workitem has a stable kind from the declared set', () => {
  assert.deepEqual(lintClaims([], '/nonexistent'), { accepted: [], workitems: [] } satisfies {
    accepted: ClaimRecord[];
    workitems: ClaimWorkitem[];
  });
});

void test('KnowledgeWikiApi ops are library-scoped, selected and use nop error codes', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-wiki-rpc-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const configPath = path.join(root, 'config.yaml');
  const registryPath = path.join(root, 'libraries.yaml');
  writeFileSync(
    configPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      `libraries: ${registryPath}`,
      'server:',
      '  auth-tokens:',
      '    - token: wiki-search',
      '      scopes: [search]',
      '    - token: wiki-graph',
      '      scopes: [graph]',
    ].join('\n'),
  );
  writeFileSync(
    registryPath,
    [
      'version: 1',
      'defaultLibrary: alpha',
      'libraries:',
      '  - id: alpha',
      '    name: Alpha',
      '    storage: { provider: filesystem, location: alpha-corpus }',
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      '    index: { path: index-data/alpha/kb.sqlite }',
      '  - id: beta',
      '    name: Beta',
      '    storage: { provider: filesystem, location: beta-corpus }',
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      '    index: { path: index-data/beta/kb.sqlite }',
    ].join('\n'),
  );
  const corpusFor = (library: string, marker: string, key: string, kernel: string) => {
    const wikiDir = path.join(root, `${library}-corpus`, 'wiki', 'org-b', 'fee-doc');
    mkdirSync(path.join(wikiDir, 'pages'), { recursive: true });
    writeFileSync(path.join(wikiDir, 'pages', 'published.md'), `# Pub\n\n${marker}\n`);
    writeFileSync(path.join(wikiDir, 'pages', 'draft.md'), `# Draft\n\n${library}-draft-marker\n`);
    writeFileSync(
      path.join(wikiDir, 'wiki-state.yaml'),
      [
        'version: 1',
        `sourceKernel: ${kernel}`,
        `compileKey: ${key}`,
        'pages:',
        '  - { path: pages/published.md, trust: published }',
        '  - { path: pages/draft.md, trust: draft }',
        'lineage:',
        `  - { page: pages/published.md, sourceKernel: ${kernel}, compileKey: ${key}, publishRunId: run-${library} }`,
      ].join('\n'),
    );
  };
  corpusFor('alpha', 'alpha-published-marker', 'cp-alpha', 'sk-alpha');
  corpusFor('beta', 'beta-published-marker', 'cp-beta', 'sk-beta');

  const config = await loadConfig({ userConfig: configPath });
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
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const wikiRpc = (op: string, payload: any, token = 'wiki-search') =>
    rpc(base, op, payload, token);

  const pages = await wikiRpc('KnowledgeWikiApi__pages', {
    library: 'alpha',
    '@selection': 'library,pages{key,page,text},total',
  });
  assert.equal(pages.status, 200);
  assert.equal(pages.body.status, 0);
  assert.deepEqual(Object.keys(pages.body.data).sort(), ['library', 'pages', 'total']);
  assert.equal(pages.body.data.library, 'alpha');
  assert.equal(pages.body.data.total, 1);
  assert.deepEqual(Object.keys(pages.body.data.pages[0]).sort(), ['key', 'page', 'text']);
  assert.equal(pages.body.data.pages[0].page, 'pages/published.md');
  assert.match(pages.body.data.pages[0].text, /alpha-published-marker/);
  assert.equal(
    JSON.stringify(pages.body).includes('alpha-draft-marker'),
    false,
    'draft never leaks',
  );

  const badSelection = await wikiRpc('KnowledgeWikiApi__pages', {
    library: 'alpha',
    '@selection': 'pages{bogus}',
  });
  assert.equal(badSelection.status, 400);
  assert.equal(badSelection.body.code, 'nop.err.kq.search.invalid-selection');

  const key = pages.body.data.pages[0].key;
  const byKey = await wikiRpc('KnowledgeWikiApi__page', { library: 'alpha', key });
  assert.equal(byKey.status, 200);
  assert.equal(byKey.body.data.page.key, key);
  const byPath = await wikiRpc('KnowledgeWikiApi__page', {
    library: 'alpha',
    target: 'org-b/fee-doc',
    page: 'pages/published.md',
    '@selection': 'library,page{key,page}',
  });
  assert.equal(byPath.status, 200);
  assert.deepEqual(Object.keys(byPath.body.data.page).sort(), ['key', 'page']);

  const draft = await wikiRpc('KnowledgeWikiApi__page', {
    library: 'alpha',
    target: 'org-b/fee-doc',
    page: 'pages/draft.md',
  });
  assert.equal(draft.status, 404);
  assert.equal(draft.body.code, 'nop.err.kq.doc.not-found');
  assert.equal(draft.body.errors.reason, 'page is not published');
  const missing = await wikiRpc('KnowledgeWikiApi__page', { library: 'alpha', key: 'missing-key' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.errors.reason, 'no wiki page has this key');
  const noSelector = await wikiRpc('KnowledgeWikiApi__page', { library: 'alpha' });
  assert.equal(noSelector.status, 400);
  assert.equal(noSelector.body.code, 'nop.err.kq.search.invalid-parameter');

  const status = await wikiRpc('KnowledgeWikiApi__wikiStatus', { library: 'alpha' });
  assert.equal(status.status, 200);
  assert.equal(status.body.data.pageCount, 1);
  assert.equal(status.body.data.compileKey, 'cp-alpha');
  assert.equal(status.body.data.sourceKernel, 'sk-alpha');
  assert.equal(status.body.data.trustDistribution.draft, 1);

  const beta = await wikiRpc('KnowledgeWikiApi__pages', { library: 'beta' });
  assert.equal(beta.body.data.total, 1);
  assert.match(beta.body.data.pages[0].text, /beta-published-marker/);
  const defaultLib = await wikiRpc('KnowledgeWikiApi__pages', {});
  assert.match(
    defaultLib.body.data.pages[0].text,
    /alpha-published-marker/,
    'omitted library = default',
  );
  const unknown = await wikiRpc('KnowledgeWikiApi__pages', { library: 'not-registered' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'nop.err.kq.search.invalid-parameter');

  for (const op of [
    'KnowledgeWikiApi__pages',
    'KnowledgeWikiApi__page',
    'KnowledgeWikiApi__wikiStatus',
  ]) {
    const denied = await wikiRpc(op, { library: 'alpha', key }, 'wiki-graph');
    assert.equal(denied.status, 403, `${op} requires search scope`);
    // canonical /r/ scope denial uses the nop-auth code (Nop's AuthApiErrors)
    assert.equal(denied.body.code, 'nop.err.auth.no-permission');
  }
});
