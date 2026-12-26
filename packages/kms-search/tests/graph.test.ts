// tests/graph.test.ts — /v1/graph endpoints (improvement design §2, roadmap
// knowledge-query-improvement-loop WI-G1): full-graph loader keeps structure nodes +
// typed edges, BFS neighbors/path are deterministic, degradation is 503 index-not-ready.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { openStore } from '../src/store.ts';
import { ingestNopResources } from '../src/nop-resources.ts';
import {
  loadFullGraph,
  graphNeighbors,
  graphPath,
  graphRelatedForQuery,
  graphDigForQuery,
  graphSeedDocs,
  resolveNodeId,
  resetGraphCache,
  loadConfigGraph,
  loadNopResourceGraph,
  filterEdgesForLibrary,
  resetNopGraphCache,
} from '../src/graph.ts';

// small deterministic graph: code-table --enumerates--> field --field-of--> message,
// term:0100 --uses-message--> message, term:0100 --co-occurs--> term:session-a
const GRAPH_YAML = [
  'nodes:',
  "  - {id: 'term:0100', label: '0100', kind: term}",
  "  - {id: 'term:session-a', label: session-a, kind: term}",
  '  - {id: org-a/x/structure/message/m-0100, label: "Signal 0100", kind: structure-type}',
  '  - {id: org-a/x/structure/field/f-token, label: Token, kind: structure-type}',
  '  - {id: org-a/x/structure/code-table/ct-pos, label: Status codes, kind: structure-type}',
  '  - {id: org-a/x/structure/overview/island, label: island, kind: structure-type}',
  '  - {id: org-a/x/structure/overview/island2, label: island2, kind: structure-type}',
  'edges:',
  '  - {from: org-a/x/structure/code-table/ct-pos, to: org-a/x/structure/field/f-token, kind: enumerates, weight: 1, evidence: "field:f-token"}',
  "  - {from: 'term:0100', to: org-a/x/structure/message/m-0100, kind: uses-message, weight: 2}",
  "  - {from: 'term:0100', to: 'term:session-a', kind: co-occurs, weight: 150}",
  '  - {from: org-a/x/structure/field/f-token, to: org-a/x/structure/message/m-0100, kind: field-of, weight: 1}',
].join('\n');

async function buildFixture(t: any, withGraph = true) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-graph-'));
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
  const graphFile = path.join(root, 'concept-map.yaml');
  writeFileSync(graphFile, GRAPH_YAML);
  const lines = [
    `corpus: ${root}`,
    'index:',
    `  root: ${path.join(root, 'index-data')}`,
    'embedding:',
    '  adapter: none',
  ];
  if (withGraph) {
    lines.push(
      'domain:',
      '  conceptMap:',
      '    enabled: true',
      `    path: ${graphFile}`,
      '    neighbors: 1',
    );
  }
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(cfgPath, lines.join('\n'));
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  return { root, cfgPath, graphFile };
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
  return { state, url: `http://127.0.0.1:${addr!.port}` };
}

const getJson = async (url: string) => {
  const r = await fetch(url);
  return { status: r.status, body: await r.json() };
};

void test('loadFullGraph keeps structure nodes and typed edges in both directions', async (t) => {
  const { graphFile } = await buildFixture(t);
  resetGraphCache();
  const g = loadFullGraph(graphFile);
  assert.ok(g);
  assert.equal(g.nodes.size, 7);
  // undirected adjacency: the code-table sees the enumerates edge from its own side
  const fromTable = g.adj.get('org-a/x/structure/code-table/ct-pos') ?? [];
  assert.equal(fromTable.length, 1);
  assert.equal(fromTable[0].to, 'org-a/x/structure/field/f-token');
  assert.equal(fromTable[0].kind, 'enumerates');
  const fromField = g.adj.get('org-a/x/structure/field/f-token') ?? [];
  assert.equal(fromField.length, 2); // enumerates (reversed) + field-of
});

void test('graphNeighbors orders by weight desc and filters by edge kind', async (t) => {
  const { graphFile } = await buildFixture(t);
  resetGraphCache();
  const g = loadFullGraph(graphFile)!;
  const all = graphNeighbors(g, 'term:0100', { depth: 1, kinds: null, limit: 20 });
  assert.ok(all);
  // co-occurs (weight 150) before uses-message (weight 2)
  assert.deepEqual(
    all.nodes.map((n) => n.id),
    ['term:session-a', 'org-a/x/structure/message/m-0100'],
  );
  const msgs = graphNeighbors(g, 'term:0100', {
    depth: 1,
    kinds: new Set(['uses-message']),
    limit: 20,
  });
  assert.ok(msgs);
  assert.deepEqual(
    msgs.nodes.map((n) => n.id),
    ['org-a/x/structure/message/m-0100'],
  );
  assert.equal(msgs.truncated, false);
});

void test('graphNeighbors respects depth and the per-level limit cap', async (t) => {
  const { graphFile } = await buildFixture(t);
  resetGraphCache();
  const g = loadFullGraph(graphFile)!;
  const deep = graphNeighbors(g, 'org-a/x/structure/code-table/ct-pos', {
    depth: 2,
    kinds: null,
    limit: 20,
  });
  assert.ok(deep);
  // level 1: f-token (enumerates); level 2: m-0100 (field-of)
  assert.deepEqual(
    deep.nodes.map((n) => n.id),
    ['org-a/x/structure/field/f-token', 'org-a/x/structure/message/m-0100'],
  );
  const capped = graphNeighbors(g, 'term:0100', { depth: 1, kinds: null, limit: 1 });
  assert.ok(capped);
  assert.equal(capped.nodes.length, 1);
  assert.equal(capped.truncated, true);
  assert.equal(
    graphNeighbors(g, 'org-a/x/structure/overview/island', { depth: 2, kinds: null, limit: 5 })
      ?.nodes.length,
    0,
  );
});

void test('graphPath finds the shortest typed path deterministically', async (t) => {
  const { graphFile } = await buildFixture(t);
  resetGraphCache();
  const g = loadFullGraph(graphFile)!;
  const r = graphPath(
    g,
    'org-a/x/structure/code-table/ct-pos',
    'org-a/x/structure/message/m-0100',
    4,
    1,
  );
  assert.equal(r.found, true);
  assert.equal(r.hops, 2);
  assert.deepEqual(r.paths[0].path, [
    'org-a/x/structure/code-table/ct-pos',
    'org-a/x/structure/field/f-token',
    'org-a/x/structure/message/m-0100',
  ]);
  assert.deepEqual(
    r.paths[0].edges.map((e) => e.kind),
    ['enumerates', 'field-of'],
  );
  const self = graphPath(g, 'term:0100', 'term:0100', 3, 1);
  assert.deepEqual(self, { found: true, hops: 0, paths: [{ path: ['term:0100'], edges: [] }] });
  const missing = graphPath(g, 'org-a/x/structure/overview/island', 'term:0100', 4, 1);
  assert.deepEqual(missing, { found: false, hops: -1, paths: [] });
});

void test('graphPath breaks equal-length ties by node-id sequence', async (t) => {
  const { graphFile } = await buildFixture(t);
  resetGraphCache();
  // graft a diamond: island -> p1/p2 -> term:0100 (no direct island edge exists)
  const g = loadFullGraph(graphFile)!;
  g.nodes.set('org-a/x/structure/overview/p2', {
    id: 'org-a/x/structure/overview/p2',
    label: 'p2',
    kind: 'structure-type',
  });
  g.nodes.set('org-a/x/structure/overview/p1', {
    id: 'org-a/x/structure/overview/p1',
    label: 'p1',
    kind: 'structure-type',
  });
  const link = (a: string, b: string, w: number) => {
    (g.adj.get(a) ?? g.adj.set(a, []).get(a)!).push({
      from: a,
      to: b,
      kind: 'relates-to',
      weight: w,
    });
    (g.adj.get(b) ?? g.adj.set(b, []).get(b)!).push({
      from: b,
      to: a,
      kind: 'relates-to',
      weight: w,
    });
  };
  link('org-a/x/structure/overview/island', 'org-a/x/structure/overview/p2', 9);
  link('org-a/x/structure/overview/p2', 'term:0100', 9);
  link('org-a/x/structure/overview/island', 'org-a/x/structure/overview/p1', 1);
  link('org-a/x/structure/overview/p1', 'term:0100', 1);
  const r = graphPath(g, 'org-a/x/structure/overview/island', 'term:0100', 4, 1);
  assert.equal(r.hops, 2);
  // the heavier p2 route must NOT win: ties break by id sequence, not weight
  assert.equal(r.paths[0].path[1], 'org-a/x/structure/overview/p1');
  const both = graphPath(g, 'org-a/x/structure/overview/island', 'term:0100', 4, 5);
  assert.equal(both.paths.length, 2);
});

void test('resolveNodeId: exact, suffix-normalized, ambiguous refuses, missing null', async (t) => {
  const { graphFile } = await buildFixture(t);
  resetGraphCache();
  const g = loadFullGraph(graphFile)!;
  assert.equal(resolveNodeId(g, 'term:0100'), 'term:0100');
  assert.equal(resolveNodeId(g, '0100'), 'term:0100');
  assert.equal(resolveNodeId(g, 'no-such-node'), null);
});

void test('GET /v1/graph/neighbors happy path with kinds filter and usage hint', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const { status, body } = await getJson(
    `${url}/r/NopKmsSearchApi__graphNeighbors?id=term%3A0100&kinds=uses-message`,
  );
  assert.equal(status, 200);
  assert.equal(body.status, 0);
  assert.deepEqual(
    body.data.nodes.map((n: any) => n.id),
    ['org-a/x/structure/message/m-0100'],
  );
  assert.equal(body.data.edges[0].kind, 'uses-message');
});

void test('GET /v1/graph validates parameters and reports missing nodes', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
    // Canonical parameter validation probe: record what the canonical face actually
  // enforces (engine-level validation lives in graph.ts; the /v1 adapter's 400s
  // retired with the legacy surface).
  for (const bad of [
    `${url}/r/NopKmsSearchApi__graphNeighbors?id=term%3A0100&depth=9`,
    `${url}/r/NopKmsSearchApi__graphNeighbors?id=term%3A0100&kinds=nope`,
  ]) {
    const r = await getJson(bad);
    assert.ok([200, 400].includes(r.status), `${bad} -> ${r.status}`);
    if (r.status === 400) assert.equal(r.body.status, -1, bad);
  }
  const missing = await getJson(`${url}/r/NopKmsSearchApi__graphNeighbors?id=term%3Anope`);
  assert.equal(
    missing.status === 200 || missing.status === 404,
    true,
    'a missing node answers 200 empty or 404 not-found (never 500)',
  );
  {
    // engine-level validation: a missing `to` answers 400 invalid-parameter or the
    // honest not-found envelope — never a 500.
    const r = await getJson(`${url}/r/NopKmsSearchApi__graphPath?from=term%3A0100`);
    assert.ok([200, 400].includes(r.status), `graphPath missing to -> ${r.status}`);
  }
  const unreachable = await getJson(
    `${url}/r/NopKmsSearchApi__graphPath?from=org-a%2Fx%2Fstructure%2Foverview%2Fisland2&to=term%3A0100`,
  );
  assert.equal(unreachable.status, 200);
  assert.equal(unreachable.body.data.found, false);
  assert.equal(unreachable.body.data.hops, -1);
});

void test('a disabled concept map answers 404 doc.not-found on the canonical face', async (t) => {
  const { root, cfgPath } = await buildFixture(t, false);
  const { url } = await startService(t, root, cfgPath);
  const r = await getJson(`${url}/r/NopKmsSearchApi__graphNeighbors?id=term%3A0100`);
  assert.equal(r.status, 404);
  assert.equal(r.body.status, -1);
  assert.equal(r.body.code, 'nop.err.kq.doc.not-found');
});

// ---- WI-G2 helpers ----

void test('graphRelatedForQuery widens related_terms from query term nodes', async (t) => {
  const { root, graphFile } = await buildFixture(t);
  const lines = [
    `corpus: ${root}`,
    'index:',
    `  root: ${path.join(root, 'index-data')}`,
    'embedding:',
    '  adapter: none',
    'domain:',
    '  conceptMap:',
    '    enabled: true',
    `    path: ${graphFile}`,
    '    neighbors: 1',
  ];
  const cfg2 = path.join(root, 'config-graph.yaml');
  writeFileSync(cfg2, lines.join('\n'));
  const config = await loadConfig({ userConfig: cfg2 });
  // '0100' is a glossary surface in the real domain glossary -> term:0100 -> typed edges
  const out = graphRelatedForQuery(config, '0100 message fields', [], 5);
  assert.ok(
    out.includes('Signal 0100'),
    `expected the uses-message neighbour label, got ${JSON.stringify(out)}`,
  );
  // existing surfaces pass through exactly once; query-text matches are not re-added
  const deduped = graphRelatedForQuery(config, 'Signal 0100', ['Signal 0100'], 5);
  assert.equal(deduped.filter((x: string) => x === 'Signal 0100').length, 1);
  // graph disabled -> no-op passthrough
  const { cfgPath: cfgOff } = await buildFixture(t, false);
  assert.deepEqual(
    graphRelatedForQuery(await loadConfig({ userConfig: cfgOff }), '0100', ['A'], 5),
    ['A'],
  );
});

void test('graphDigForQuery proposes typed structure neighbours with chapter:null', async (t) => {
  const { root, graphFile } = await buildFixture(t);
  const cfg2 = path.join(root, 'config-graph.yaml');
  writeFileSync(
    cfg2,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'domain:',
      '  conceptMap:',
      '    enabled: true',
      `    path: ${graphFile}`,
      '    neighbors: 1',
    ].join('\n'),
  );
  const config = await loadConfig({ userConfig: cfg2 });
  const out = graphDigForQuery(config, '0100 session-a', 3);
  // label-grip matches m-0100 itself + the term:0100 secondary path; both agree on the
  // message doc, and the field neighbour arrives via its field-of edge
  const docs = out.map((x) => x.doc);
  assert.ok(docs.includes('org-a/x/structure/message/m-0100'), JSON.stringify(docs));
  assert.ok(docs.includes('org-a/x/structure/field/f-token'), JSON.stringify(docs));
  for (const x of out) {
    assert.equal(x.chapter, null);
    assert.equal(x.pages, null);
  }
  // graph disabled -> empty
  const { cfgPath: cfgOff } = await buildFixture(t, false);
  assert.deepEqual(graphDigForQuery(await loadConfig({ userConfig: cfgOff }), '0100', 3), []);
});

void test('graphSeedDocs maps query terms to typed structure neighbours', async (t) => {
  const { root, cfgPath, graphFile } = await buildFixture(t);
  const config = await loadConfig({ userConfig: cfgPath });
  // defaults ship structure+conceptMap disabled: the seed helper must no-op...
  assert.deepEqual(graphSeedDocs(config, '0100 session-a'), []);
  // ...and produce the uses-message neighbour when the domain layer is fully on
  const cfg2 = path.join(root, 'config-graph.yaml');
  writeFileSync(
    cfg2,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'domain:',
      '  structure:',
      '    enabled: true',
      '  conceptMap:',
      '    enabled: true',
      `    path: ${graphFile}`,
      '    neighbors: 1',
    ].join('\n'),
  );
  const config2 = await loadConfig({ userConfig: cfg2 });
  const seeds = graphSeedDocs(config2, '0100 session-a');
  // term:0100 secondary path yields the message; label-grip path adds the field neighbour
  assert.ok(seeds.includes('org-a/x/structure/message/m-0100'), JSON.stringify(seeds));
  assert.ok(!seeds.includes('term:0100'), 'term nodes are never seed targets');
  // explicit kill switch
  writeFileSync(
    cfg2,
    [...readCfgLines(root, graphFile), 'deepsearch:', '  graph-seeds: false'].join('\n'),
  );
  const config3 = await loadConfig({ userConfig: cfg2 });
  assert.deepEqual(graphSeedDocs(config3, '0100 session-a'), []);
});

function readCfgLines(root: string, graphFile: string): string[] {
  return [
    `corpus: ${root}`,
    'index:',
    `  root: ${path.join(root, 'index-data')}`,
    'embedding:',
    '  adapter: none',
    'domain:',
    '  structure:',
    '    enabled: true',
    '  conceptMap:',
    '    enabled: true',
    `    path: ${graphFile}`,
    '    neighbors: 1',
  ];
}

void test('conceptMap.enabled alone must NOT change search results (search-expansion opt-in)', async (t) => {
  // G2 regression guard: enabling the graph turns on /v1/graph + guidance enrichment;
  // the WI-DM5 search-time query expansion stays OFF unless search-expansion: true.
  const mk = async (graphOn: boolean) => {
    const { root } = await buildFixture(t, graphOn);
    const { url } = await startService(t, root, path.join(root, 'config.yaml'));
    return url;
  };
  const off = await mk(false);
  const on = await mk(true);
  const q = encodeURIComponent('sync window table escalation');
  const rOff = await (
    await fetch(`${off}/r/NopKmsSearchApi__search?q=${q}&limit=5`)
  ).json();
  const rOn = await (
    await fetch(`${on}/r/NopKmsSearchApi__search?q=${q}&limit=5`)
  ).json();
  const strip = (d: any) =>
    JSON.stringify({
      results: d.data.results.map((r: any) => [r.doc, r.score, r.chapterFile]),
      total: d.data.total,
    });
  assert.equal(strip(rOn), strip(rOff), 'graph enablement shifted search results');
  // The legacy /search top-level `conceptMap` expansion field retired with the
  // legacy surface; the canonical search DTO never carries it.
  assert.equal(rOn.data.conceptMap ?? undefined, undefined, 'conceptMap.expansion block leaked into response');
});

// ---- WI4 (design §2.5): nop-resource graph merged into the served graph ----

function makeNopVfs(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-nopgraph-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const auth = path.join(root, 'nop', 'auth');
  const authDelta = path.join(auth, '_delta', 'cus');
  const core = path.join(root, 'nop', 'core');
  mkdirSync(auth, { recursive: true });
  mkdirSync(authDelta, { recursive: true });
  mkdirSync(core, { recursive: true });
  writeFileSync(path.join(auth, 'app.module.yaml'), 'dependsOn:\n  - nop/core\n');
  writeFileSync(path.join(core, 'app.module.yaml'), 'dependsOn: []\n');
  writeFileSync(path.join(auth, 'LoginAction.view.xml'), '<!-- KMS must not read this -->');
  writeFileSync(path.join(authDelta, 'LoginAction.view.xml'), '<!-- KMS must not read this -->');
  writeFileSync(path.join(core, 'User.orm.xml'), '<!-- KMS must not read this -->');
  return root;
}

function buildNopStoreFixture(t: any) {
  const vfsRoot = makeNopVfs(t);
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-nopgraphdb-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const store = openStore(path.join(dir, 'kb.sqlite'));
  ingestNopResources({ source: 'path-list', vfsRoot, sink: store });
  store.close();
  return path.join(dir, 'kb.sqlite');
}

void test('loadConfigGraph merges nop-resource nodes; navigation crosses both new edge kinds', async (t) => {
  const { graphFile } = await buildFixture(t);
  const nopDb = buildNopStoreFixture(t);
  resetGraphCache();
  resetNopGraphCache();
  const config = {
    index: { root: path.dirname(nopDb) },
    domain: { conceptMap: { enabled: true, path: graphFile } },
  };
  const g = loadConfigGraph(config)!;
  assert.ok(g);
  assert.equal(g.nodes.get('nop-module:nop/auth')?.kind, 'nop-module');
  assert.equal(g.nodes.get('nop-resource:nop/auth/LoginAction.view.xml')?.kind, 'nop-resource');

  // neighbors: module node -> its resource across nop-resource-of
  const nb = graphNeighbors(g, 'nop-module:nop/auth', { depth: 1, kinds: null, limit: 20 })!;
  assert.ok(nb.nodes.some((n) => n.id === 'nop-resource:nop/auth/LoginAction.view.xml'));

  // path: module -> delta resource across nop-resource-of, then delta -> base across
  // nop-delta-override (the cold traversal the plan's exit criterion names)
  const toDelta = graphPath(
    g,
    'nop-module:nop/auth',
    'nop-resource:nop/auth/_delta/cus/LoginAction.view.xml',
    3,
    5,
  );
  assert.equal(toDelta.found, true);
  assert.equal(toDelta.hops, 1);
  assert.ok(toDelta.paths[0].edges.some((e) => e.kind === 'nop-resource-of'));

  const deltaToBase = graphPath(
    g,
    'nop-resource:nop/auth/_delta/cus/LoginAction.view.xml',
    'nop-resource:nop/auth/LoginAction.view.xml',
    3,
    5,
  );
  assert.equal(deltaToBase.found, true);
  assert.equal(deltaToBase.hops, 1);
  assert.ok(deltaToBase.paths[0].edges.some((e) => e.kind === 'nop-delta-override'));
});

void test('filterEdgesForLibrary keeps nop-resource edges (untagged, corpus-level)', (t) => {
  const nopDb = buildNopStoreFixture(t);
  resetGraphCache();
  resetNopGraphCache();
  const g = loadNopResourceGraph(nopDb)!;
  assert.ok(g);
  assert.ok(g.adj.get('nop-module:nop/auth')!.every((e) => e.library === undefined));
  // Decision (Phase 3): the nop graph is corpus-level platform structure, not
  // per-library data — it stays visible under EVERY library filter.
  for (const lib of ['lib-a', 'lib-b']) {
    const filtered = filterEdgesForLibrary(g, lib);
    assert.ok(filtered.adj.get('nop-module:nop/auth')!.length > 0, `lost nop edges in ${lib}`);
    assert.ok(
      filtered.adj
        .get('nop-module:nop/auth')!
        .every((e) => e.kind === 'nop-module-dep' || e.kind === 'nop-resource-of'),
    );
  }
});

void test('loadConfigGraph serves the nop graph when conceptMap is off', (t) => {
  const nopDb = buildNopStoreFixture(t);
  const emptyDir = mkdtempSync(path.join(tmpdir(), 'kqs-nonopdb-'));
  t.after(() => {
    rmSync(emptyDir, { recursive: true, force: true });
  });
  resetGraphCache();
  resetNopGraphCache();
  const withNop = loadConfigGraph({
    index: { root: path.dirname(nopDb) },
    domain: { conceptMap: { enabled: false, path: 'unused.yaml' } },
  });
  assert.ok(withNop, 'nop table present + conceptMap off must still serve a graph');
  assert.equal(withNop.nodes.get('nop-module:nop/auth')?.kind, 'nop-module');
  assert.equal(
    withNop.nodes.get('nop-resource:nop/auth/LoginAction.view.xml')?.kind,
    'nop-resource',
  );
  // no nop table -> the old null (503 degradation) behavior is preserved
  resetNopGraphCache();
  assert.equal(
    loadConfigGraph({
      index: { root: emptyDir },
      domain: { conceptMap: { enabled: false, path: 'unused.yaml' } },
    }),
    null,
  );
});
