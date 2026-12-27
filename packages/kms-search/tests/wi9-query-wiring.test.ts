// tests/wi9-query-wiring.test.ts — M2-WI9 query wiring (audit E-9): CHUNK_KINDS
// registration + package/runtime retrievability through /search's engine, the `artifact:`
// impact scheme against the REAL data plane (wiring-impact-symbol), the MCP
// graph_neighbors/graph_path tools (wiring-mcp-graph, 14 → 16 tools), and the
// direction-truthful artifact-graph edges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CHUNK_KINDS } from '../src/kinds.ts';
import { main as indexMain } from '../index.ts';
import { openStore } from '../src/store.ts';
import { search } from '../src/search.ts';
import { loadConfig } from '../src/config.ts';
import {
  loadArtifactGraph,
  loadConfigGraph,
  graphPath,
  resetArtifactGraphCache,
} from '../src/graph.ts';
import { impactAnalysisFor } from '../src/impact.ts';
import { openKnowledgeStore } from '../src/knowledge-store.ts';
import { createMcpHandler } from '../src/mcp.ts';
import { createLocalCodeGraphResolver } from '../src/local-code-graph.ts';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- Phase 1 fixture corpus ------------------------------------------------------

const CT_CONFIGS = 'module-contract/erp-ct-service/src/main/java/app/erp/ct/service/ErpCtConfigs.java';

function makeConfigPackage(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const write = (name: string, value: unknown) => {
    writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2) + '\n');
  };
  write('manifest.json', { pipeline: 'model-package-v1', packageKind: 'config' });
  write('config-keys.json', {
    keys: [
      {
        key: 'erp-ct.approval-enabled',
        defaultValue: 'false',
        declarations: [
          {
            file: CT_CONFIGS, line: 20, fieldName: 'CFG_APPROVAL_ENABLED', holderClass: 'ErpCtConfigs',
            kind: 'constant', comment: '', commentStyle: 'none', sourceScope: 'main',
          },
        ],
        consumers: [],
        applicationDefaults: [],
      },
    ],
    candidates: [],
  });
  write('dictionaries.json', { dictionaries: [] });
  write('voucher-templates.json', { balanceInputs: [], templates: [] });
  write('indexes.json', { keyToFile: {}, dictToOrmRefs: {}, entityToFields: {}, consumerToKeys: {} });
}

function makeRuntimePackage(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      pipeline: 'runtime-capture-v1',
      packageKind: 'runtime',
      source: { baseUrl: 'http://127.0.0.1:8012', locale: 'zh-CN', fetchedAt: 'T0', completedAt: 'T1' },
      sitemap: { displayName: 'Fixture', nodes: 1, pageResources: 1 },
      pages: { captured: 1, failed: 0, validationFailures: 0 },
      security: {
        rulesVersion: 'secret-rules-v1',
        matches: 0,
        decisions: { allow: 0, redact: 0, drop: 0, quarantine: 0 },
        quarantined: [],
      },
      files: [],
    }),
  );
  writeFileSync(
    path.join(dir, 'sitemap-summary.json'),
    JSON.stringify({
      displayName: 'Fixture',
      resources: [
        { url: 'http://127.0.0.1:8012/pages/ErpMdCurrency/main.page.json', displayName: 'Currency', modulePath: 'erp/md' },
      ],
    }),
  );
  writeFileSync(path.join(dir, 'sitemap.json'), JSON.stringify({ data: { children: [], resources: [] } }));
  writeFileSync(path.join(dir, 'runtime-analysis.json'), JSON.stringify({ pages: [] }));
}

void test('wi9 phase1: CHUNK_KINDS registers every real producer kind', () => {
  for (const kind of [
    'annotation', 'orm-entity', 'model-artifact',
    'config-key', 'dictionary', 'voucher-template',
    'assembly-bean', 'xlib-tag', 'biz-action',
    'runtime-summary', 'runtime-page', 'runtime-finding',
  ])
    assert.ok(CHUNK_KINDS.includes(kind as any), `missing kind ${kind}`);
});

void test('wi9 phase1: package and runtime chunks are indexed and retrievable/filterable through search', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-wi9-index-'));
  try {
    makeConfigPackage(path.join(root, 'erp-config'));
    makeRuntimePackage(path.join(root, 'erp-runtime-capture-fixture'));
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
    const store = openStore(path.join(root, 'index-data', 'kb.sqlite'));
    const config = await loadConfig({ userConfig: cfgPath });
    // explicit kinds filter reaches package chunks
    const cfgSearch = await search(store, null, config, { q: 'approval-enabled', kinds: ['config-key'] });
    assert.ok(cfgSearch.results.length >= 1, 'config-key chunk must be searchable');
    assert.equal(cfgSearch.results[0].kind, 'config-key');
    const rtSearch = await search(store, null, config, {
      q: 'Currency',
      kinds: ['runtime-page', 'runtime-summary'],
    });
    assert.ok(rtSearch.results.length >= 1, 'runtime chunks must be searchable via the indexer dispatch');
    assert.ok(['runtime-page', 'runtime-summary'].includes(String(rtSearch.results[0].kind)));
    // default kinds stay [text, image-text]: package chunks are opt-in via kinds=
    const def = await search(store, null, config, { q: 'approval-enabled' });
    for (const hit of def.results) assert.notEqual(hit.kind, 'config-key');
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- Phase 2: wiring-impact-symbol (real data plane) ------------------------------

const KO_DB = path.join(PKG_ROOT, 'index-data', 'knowledge-objects.sqlite');
const SYMBOL_REF =
  'artifact:java-method:app.erp.sal.service.statemachine.ErpSalOrderApprovalStateMachine.assertCanApprove';

void test('wiring-impact-symbol: artifact: Java-symbol impact returns non-empty on the real data plane', async () => {
  if (!existsSync(KO_DB)) {
    console.log('# SKIP wiring-impact-symbol: knowledge-objects db not present');
    return;
  }
  resetArtifactGraphCache();
  const g = loadArtifactGraph(path.join(PKG_ROOT, 'index-data', 'artifact-graph.sqlite'));
  const store = openKnowledgeStore(KO_DB, path.join(PKG_ROOT, 'index-data', 'blobs'));
  try {
    const result = await impactAnalysisFor(
      store,
      { refs: [SYMBOL_REF], depth: 2 },
      { artifactGraph: g },
    );
    assert.ok(result.affectedArtifacts, 'affectedArtifacts present for an artifact: ref');
    assert.ok(result.affectedArtifacts.length >= 1, 'impact for the guard symbol must be non-empty');
    assert.equal(result.affectedArtifacts[0].id, SYMBOL_REF.slice('artifact:'.length));
    // callers of the guard reach the approving Processor side and the matrix test
    const ids = result.affectedArtifacts.map((a) => a.id).join('\n');
    assert.ok(ids.includes('ErpSalOrderApproveProcessor'), 'caller Processor must be reachable');
    assert.ok(ids.includes('TestErpSalOrderApprovalStateMachineMatrix'), 'caller test must be reachable');
  } finally {
    store.close();
  }
});

// ---- Phase 3: wiring-mcp-graph ----------------------------------------------------

void test('wiring-mcp-graph: MCP surface carries 29 tools with first 17 positions frozen', async () => {
  const handler = createMcpHandler({ getState: () => ({}) });
  const list: any = await handler({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const names = list.result.tools.map((tool: any) => tool.name);
  assert.equal(names.length, 29);
  assert.ok(names.includes('graph_neighbors'));
  assert.ok(names.includes('graph_path'));
  // additive only: the original 14 keep their positions
  assert.deepEqual(names.slice(0, 14), [
    'search', 'deepsearch', 'domain', 'chapter', 'stats',
    'wiki_page', 'wiki_claims', 'wiki_status',
    'traceability_requirement', 'traceability_gaps', 'symbol_trace',
    'impact_analysis', 'model_checks', 'derived_knowledge',
  ]);
  assert.deepEqual(names.slice(14, 17), ['graph_neighbors', 'graph_path', 'field_impact']);
  assert.deepEqual(names.slice(17), [
    'capability_denominator', 'capability_coverage', 'semantic_validate',
    'semantic_prove', 'semantic_analyze_change', 'field_certificate',
    'field_channel_negation', 'runtime_differential', 'quantity_obligations',
    'derived_family', 'unified_change_plan', 'draft_validate',
  ]);
});

const E9_PAGE = 'page:module-sales/erp-sal-web/src/main/resources/_vfs/erp/sal/pages/ErpSalOrder/ErpSalOrder.view.xml';
const E9_GUARD =
  'java-method:app.erp.sal.service.statemachine.ErpSalOrderApprovalStateMachine.assertCanApprove';
const E9_PROCESSOR = 'bean:app.erp.sal.service.processor.ErpSalOrderApproveProcessor';

void test('wiring-mcp-graph: graph_neighbors answers audit E-9 five neighbor classes from ErpSalOrder', async () => {
  const config = await loadConfig({});
  const handler = createMcpHandler({ getState: () => ({ config }) });
  const call = async (name: string, args: any): Promise<any> => {
    const reply: any = await handler({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    return JSON.parse(reply.result.content[0].text);
  };
  if (!loadConfigGraph(config)) {
    console.log('# SKIP wiring-mcp-graph: no graph data plane');
    return;
  }
  const nb = await call('graph_neighbors', { id: E9_PAGE, depth: 4, limit: 100 });
  assert.equal(nb.node.id, E9_PAGE);
  const kinds = new Set(nb.nodes.map((n: any) => n.kind));
  for (const expected of ['orm-field', 'xbiz-action', 'bean', 'java-method', 'test'])
    assert.ok(kinds.has(expected), `E-9 neighbor class missing: ${expected}`);
  // every reported artifact edge carries its truthful direction
  const artifactEdges = nb.edges.filter((e: any) => e.direction !== undefined);
  assert.ok(artifactEdges.length >= 1);
  for (const e of artifactEdges) assert.ok(['out', 'in'].includes(e.direction));

  // guard (守卫) and Processor are path-reachable from the same start node
  const toGuard = await call('graph_path', { from: E9_PAGE, to: E9_GUARD, maxHops: 6 });
  assert.equal(toGuard.found, true);
  assert.ok(toGuard.hops >= 1 && toGuard.hops <= 6);
  const toProcessor = await call('graph_path', { from: E9_PAGE, to: E9_PROCESSOR, maxHops: 6 });
  assert.equal(toProcessor.found, true);
  // a missing endpoint is an honest found:false, never an error
  const miss = await call('graph_path', { from: E9_PAGE, to: 'orm-entity:nope', maxHops: 4 });
  assert.equal(miss.found, false);
});

void test('wi9: artifact-graph edges report direction, curated edges never do', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-wi9-dir-'));
  try {
    const dbPath = path.join(dir, 'artifact-graph.sqlite');
    const { DatabaseSync } = await import('node:sqlite');
    const { ensureArtifactGraphTables } = await import('../src/tables.ts');
    const db = new DatabaseSync(dbPath);
    ensureArtifactGraphTables(db);
    db.prepare('INSERT INTO artifact_nodes (id, type, label) VALUES (?,?,?)').run('a', 'bean', 'A');
    db.prepare('INSERT INTO artifact_nodes (id, type, label) VALUES (?,?,?)').run('b', 'bean', 'B');
    db.prepare(
      'INSERT INTO artifact_edges (id, from_id, to_id, edge_kind, via, provenance, epistemic) VALUES (?,?,?,?,?,?,?)',
    ).run('e1', 'a', 'b', 'injects', '', 'structural', 'measured');
    db.close();
    resetArtifactGraphCache();
    const g = loadArtifactGraph(dbPath)!;
    const fromA = (g.adj.get('a') ?? [])[0];
    const fromB = (g.adj.get('b') ?? [])[0];
    assert.equal(fromA.direction, 'out');
    assert.equal(fromB.direction, 'in');
    // traversal is still undirected: the path engine uses both incidences
    const p = graphPath(g, 'b', 'a', 3, 1);
    assert.equal(p.found, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Phase 2: local NopCodeResolver default implementation ------------------------

void test('wi9: createLocalCodeGraphResolver reads the erp-codegraph export join-only', async () => {
  const dir = path.join(PKG_ROOT, '..', '..', 'analyzed', 'erp-codegraph');
  if (!existsSync(path.join(dir, 'symbols.ndjson'))) {
    console.log('# SKIP local codegraph resolver: analyzed/erp-codegraph not present');
    return;
  }
  const resolver = createLocalCodeGraphResolver(dir);
  const guard = resolver.lookupSymbol('nop-code:app.erp.sal.service.statemachine.ErpSalOrderApprovalStateMachine.assertCanApprove');
  const hit = await guard;
  assert.equal(hit.found, true);
  const callers = await resolver.callers!(
    'nop-code:app.erp.sal.service.statemachine.ErpSalOrderApprovalStateMachine.assertCanApprove',
  );
  assert.equal(callers.found, true);
  assert.ok(callers.relations.length >= 1);
  assert.ok(callers.relations.every((r) => r.direction === 'caller' && r.approx === 'exact'));
  assert.ok(
    callers.relations.some((r) => r.qualifiedName.includes('ErpSalOrderApproveProcessor')),
    'Processor caller must appear',
  );
  // an unknown ref is an honest miss on every method
  assert.equal((await resolver.lookupSymbol('nop-code:no.such.Symbol')).found, false);
  const none = await resolver.subtypes!('nop-code:no.such.Symbol');
  assert.deepEqual(none, { found: false, ref: 'nop-code:no.such.Symbol', relations: [] });
});
