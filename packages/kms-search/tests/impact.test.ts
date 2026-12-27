// tests/impact.test.ts — T4 proof (requirements-traceability design §5.5): refs wire
// validation (dedupe + UTF-8 sort, scheme rejections, depth range), the five
// affected-requirement traversal rules, reverse depends-on dependent expansion with
// minimal depth / viaRequirementId / truncated, dependency-cycle detection and ordering,
// T2 regression mapping and sorting, constant + conditional warnings, and the /v1 +
// canonical + MCP-schema faces over a seeded service.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  KnowledgeObjectStore,
  type KnowledgeObject,
  type ObjectAnchor,
} from '../src/knowledge-objects.ts';
import {
  IMPACT_WARNING_DEPTH_TRUNCATED,
  IMPACT_WARNING_GRAPH_EDGES,
  ImpactParameterError,
  impactAnalysisFor,
  parseImpactParams,
} from '../src/impact.ts';
import { TEST_RESULT_FORMAT } from '../src/producers.ts';
import { traceabilityToolSchemas } from '../src/traceability-schemas.ts';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';

function fixtureStore(t: any): KnowledgeObjectStore {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-impact-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const store = new KnowledgeObjectStore(
    path.join(root, '_state', 'ko.sqlite'),
    path.join(root, '_state', 'blobs'),
  );
  t.after(() => {
    store.close();
  });
  return store;
}

const CAPTURED_AT = '2026-12-18T00:00:00.000Z';

function seed(
  store: KnowledgeObjectStore,
  input: {
    type: KnowledgeObject['type'];
    title: string;
    body?: string;
    logicalKey?: string;
    anchors?: ObjectAnchor[];
    links?: { type: any; to: string; evidence?: string }[];
  },
): KnowledgeObject {
  return store.put({
    type: input.type,
    title: input.title,
    status: 'draft',
    provenance: {
      sourcePath: `fixture://${input.type}/${input.title}`,
      contentHash: `hash-${input.type}-${input.title}-${Math.random()}`,
      capturedAt: CAPTURED_AT,
      producer: 't4-test-fixture',
    },
    body: input.body ?? `body of ${input.title}`,
    ...(input.logicalKey ? { logicalKey: input.logicalKey } : {}),
    anchors: input.anchors,
    links: input.links,
  }).object;
}

const REQ = (title: string) => ({ type: 'requirement' as const, title });
const REF = 'nop-code:svc:order';
const VFS = 'vfs:/app/nop/meta';

// ---- refs wire protocol ---------------------------------------------------------

void test('parseImpactParams dedupes, UTF-8 sorts and rejects every non-conforming shape', () => {
  assert.deepEqual(parseImpactParams({ refs: [VFS, REF, REF] }), {
    refs: [REF, VFS],
    depth: 1,
  });
  assert.deepEqual(parseImpactParams({ refs: [REF], depth: 3 }), { refs: [REF], depth: 3 });
  const bad: [unknown, string][] = [
    [[], 'refs'],
    [['ko_' + 'a'.repeat(32)], 'refs'],
    [['requirement:acme:r1'], 'refs'],
    [[''], 'refs'],
    [['nop-code:'], 'refs'],
    [['http://x'], 'refs'],
    [['plain-string'], 'refs'],
    [[42], 'refs'],
    ['nop-code:x', 'refs'],
    [undefined, 'refs'],
  ];
  for (const [refs, field] of bad) {
    assert.throws(
      () => parseImpactParams({ refs }),
      (e: unknown) => e instanceof ImpactParameterError && e.field === field,
      `expected rejection for ${JSON.stringify(refs)}`,
    );
  }
  for (const depth of [0, 4, 2.5, 'x', NaN]) {
    assert.throws(
      () => parseImpactParams({ refs: [REF], depth }),
      (e: unknown) => e instanceof ImpactParameterError && e.field === 'depth',
      `expected depth rejection for ${String(depth)}`,
    );
  }
});

void test('absent store answers the honest empty envelope after parameter validation', async () => {
  const result = await impactAnalysisFor(null as any, { refs: [REF] });
  assert.deepEqual(result, {
    refs: [REF],
    affectedRequirements: [],
    dependentRequirements: [],
    regressionTests: [],
    gaps: [],
    dependencyCycles: [],
    fingerprintState: 'absent',
    truncated: false,
    warnings: [IMPACT_WARNING_GRAPH_EDGES],
  });
  assert.throws(() => parseImpactParams({ refs: [] }), ImpactParameterError);
});

// ---- the five affected-requirement traversal rules ------------------------------

void test('rule 1 anchor + rule 2 implements-to-ref + rule 5 unresolved/unmatched gaps', async (t) => {
  const store = fixtureStore(t);
  const r1 = seed(store, {
    ...REQ('R1 锚点命中'),
    anchors: [{ kind: 'code-symbol', ref: REF, confidence: 'heuristic' }],
  });
  const r2 = seed(store, {
    ...REQ('R2 implements 命中'),
    links: [{ type: 'implements', to: REF }],
  });
  seed(store, {
    ...REQ('R3 未解析 vfs'),
    anchors: [{ kind: 'resource-path', ref: VFS, confidence: 'heuristic' }],
  });
  const result = await impactAnalysisFor(store, { refs: [REF, VFS, 'vfs:/nothing/here'] });
  assert.deepEqual(result.refs, [REF, 'vfs:/nothing/here', VFS].sort());
  const affected = new Map(result.affectedRequirements.map((r) => [r.requirementId, r]));
  // rule 1: the stored anchor counts (nop-code absent-mode = degraded, NOT unresolved)
  assert.ok(affected.has(r1.id));
  assert.deepEqual(affected.get(r1.id)!.via, [{ kind: 'anchor', ref: REF }]);
  // rule 2: the link-level implements ref counts (same degraded resolution)
  assert.ok(affected.has(r2.id));
  assert.deepEqual(affected.get(r2.id)!.via, [{ kind: 'implements', ref: REF }]);
  // rule 5: the vfs anchor is unresolved (no resource-path resolver) → gap, never affected
  const vfsGap = result.gaps.find((g) => g.ref === VFS);
  assert.ok(vfsGap);
  assert.equal(vfsGap!.kind, 'unresolved-link');
  // rule 5: unmatched ref → its own gap, still HTTP-shape 200 data
  const unmatched = result.gaps.find((g) => g.ref === 'vfs:/nothing/here');
  assert.ok(unmatched);
  assert.equal(unmatched!.kind, 'unresolved-link');
  assert.equal(result.affectedRequirements.some((r) => r.via.some((v) => v.ref === VFS)), false);
  // degraded (non-unresolved) anchors report degraded-anchor gaps and are counted
  assert.ok(result.gaps.some((g) => g.kind === 'degraded-anchor' && g.ref === REF));
  assert.deepEqual(result.warnings, [IMPACT_WARNING_GRAPH_EDGES]);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.dependencyCycles, []);
});

void test('rule 3 implements→ko-with-anchor and rule 4 affects via anchored object', async (t) => {
  const store = fixtureStore(t);
  const impl = seed(store, {
    type: 'design',
    title: '实现对象 X',
    anchors: [{ kind: 'code-symbol', ref: REF, confidence: 'heuristic' }],
  });
  const r1 = seed(store, {
    ...REQ('R1 implements→X'),
    links: [{ type: 'implements', to: impl.id }],
  });
  const r2 = seed(store, { ...REQ('R2 被 affects') });
  const watcher = seed(store, {
    type: 'analysis-finding',
    title: '观察对象 O',
    anchors: [{ kind: 'code-symbol', ref: REF, confidence: 'heuristic' }],
    links: [{ type: 'affects', to: r2.id }],
  });
  const result = await impactAnalysisFor(store, { refs: [REF] });
  const affected = new Map(result.affectedRequirements.map((r) => [r.requirementId, r]));
  assert.deepEqual(affected.get(r1.id)!.via, [
    { kind: 'implements', ref: REF, sourceObjectId: impl.id },
  ]);
  assert.deepEqual(affected.get(r2.id)!.via, [
    { kind: 'affects', ref: REF, sourceObjectId: watcher.id },
  ]);
});

void test('via dedupe + sort and affected requirementKey echo', async (t) => {
  const store = fixtureStore(t);
  const r1 = seed(store, {
    ...REQ('R1 双通道'),
    logicalKey: 'acme:r1',
    anchors: [{ kind: 'code-symbol', ref: REF, confidence: 'heuristic' }],
    links: [{ type: 'implements', to: REF }],
  });
  const result = await impactAnalysisFor(store, { refs: [REF] });
  assert.equal(result.affectedRequirements.length, 1);
  const row = result.affectedRequirements[0]!;
  assert.equal(row.requirementId, r1.id);
  assert.equal(row.requirementKey, 'acme:r1');
  assert.deepEqual(
    row.via.map((v) => v.kind),
    ['anchor', 'implements'],
    'via sorted by (kind, ref, sourceObjectId)',
  );
});

// ---- dependents, cycles, regression tests --------------------------------------

void test('reverse depends-on expansion: minimal depth, viaRequirementId, truncated', async (t) => {
  const store = fixtureStore(t);
  const r1 = seed(store, {
    ...REQ('R1 根因'),
    anchors: [{ kind: 'code-symbol', ref: REF, confidence: 'heuristic' }],
  });
  const r2 = seed(store, { ...REQ('R2 直接依赖方'), links: [{ type: 'depends-on', to: r1.id }] });
  const r3 = seed(store, { ...REQ('R3 二级依赖方'), links: [{ type: 'depends-on', to: r2.id }] });
  // depth=1: r2 at depth 1, r3 unexpanded → truncated + depth warning
  const d1 = await impactAnalysisFor(store, { refs: [REF], depth: 1 });
  assert.deepEqual(
    d1.dependentRequirements.map((r) => [r.requirementId, r.viaRequirementId, r.depth]),
    [[r2.id, r1.id, 1]],
  );
  assert.equal(d1.truncated, true);
  assert.deepEqual(d1.warnings, [IMPACT_WARNING_GRAPH_EDGES, IMPACT_WARNING_DEPTH_TRUNCATED]);
  // depth=2: r3 reached at depth 2 with viaRequirementId r2; nothing unexpanded
  const d2 = await impactAnalysisFor(store, { refs: [REF], depth: 2 });
  assert.deepEqual(
    d2.dependentRequirements.map((r) => [r.requirementId, r.viaRequirementId, r.depth]),
    [[r2.id, r1.id, 1], [r3.id, r2.id, 2]].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
  );
  assert.equal(d2.truncated, false);
  assert.deepEqual(d2.warnings, [IMPACT_WARNING_GRAPH_EDGES]);
});

void test('viaRequirementId takes the UTF-8-smallest parent at the minimal depth', async (t) => {
  const store = fixtureStore(t);
  const r1 = seed(store, {
    ...REQ('R1 根因'),
    anchors: [{ kind: 'code-symbol', ref: REF, confidence: 'heuristic' }],
  });
  const p1 = seed(store, { ...REQ('P1 依赖方'), links: [{ type: 'depends-on', to: r1.id }] });
  const p2 = seed(store, { ...REQ('P2 依赖方'), links: [{ type: 'depends-on', to: r1.id }] });
  const child = seed(store, {
    ...REQ('共同子依赖'),
    links: [
      { type: 'depends-on', to: p1.id },
      { type: 'depends-on', to: p2.id },
    ],
  });
  const result = await impactAnalysisFor(store, { refs: [REF], depth: 2 });
  const row = result.dependentRequirements.find((r) => r.requirementId === child.id)!;
  const minParent = [p1.id, p2.id].sort()[0]!;
  assert.equal(row.viaRequirementId, minParent);
  assert.equal(row.depth, 2);
});

void test('dependency cycles: sorted members, min id first, list sorted by first element', async (t) => {
  const store = fixtureStore(t);
  const r1 = seed(store, {
    ...REQ('R1 环内'),
    anchors: [{ kind: 'code-symbol', ref: REF, confidence: 'heuristic' }],
  });
  const c1 = seed(store, { ...REQ('C1'), links: [{ type: 'depends-on', to: r1.id }] });
  const c2 = seed(store, { ...REQ('C2'), links: [{ type: 'depends-on', to: c1.id }] });
  const c3 = seed(store, { ...REQ('C3'), links: [{ type: 'depends-on', to: c2.id }] });
  store.addLink(r1.id, { type: 'depends-on', to: c3.id });
  // c1 and r1 also form a direct two-cycle
  store.addLink(r1.id, { type: 'depends-on', to: c1.id });
  const result = await impactAnalysisFor(store, { refs: [REF], depth: 3 });
  // edges: c1→r1, c2→c1, c3→c2, r1→c3, r1→c1 (A→B = "A depends-on B"). Elementary
  // cycles over the visited subgraph: the four-cycle r1→c1→c2→c3→r1 and the direct
  // two-cycle r1→c1→r1.
  const normalize = (cycles: string[][]) => cycles.map((c) => [...c].sort()).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
  const expected = [
    [r1.id, c1.id, c2.id, c3.id],
    [r1.id, c1.id],
  ];
  assert.deepEqual(normalize(result.dependencyCycles), normalize(expected));
  // each cycle id list is UTF-8 sorted → the first element is the cycle minimum
  for (const cycle of result.dependencyCycles) {
    assert.deepEqual(cycle, [...cycle].sort());
  }
  // all cycle members visited → nothing unexpanded
  assert.equal(result.truncated, false);
  // an affected requirement never appears as a dependent row
  assert.equal(result.dependentRequirements.some((r) => r.requirementId === r1.id), false);
});

void test('regressionTests: T2 mapping, legacy mapping, objectId sort, multi-requirement dedupe', async (t) => {
  const store = fixtureStore(t);
  const r1 = seed(store, {
    ...REQ('R1'),
    anchors: [{ kind: 'code-symbol', ref: REF, confidence: 'heuristic' }],
  });
  const r2 = seed(store, { ...REQ('R2 依赖方'), links: [{ type: 'depends-on', to: r1.id }] });
  const v1Body = [
    `test-result-format: ${JSON.stringify(TEST_RESULT_FORMAT)}`,
    `outcome: ${JSON.stringify('passed')}`,
    `acs: ${JSON.stringify(['AC-1', 'AC-2'])}`,
    `rawEvidence: ${JSON.stringify('blob-evidence-ref')}`,
  ].join('\n');
  const tr1 = seed(store, {
    type: 'test-result',
    title: 'TR1 v1',
    body: v1Body,
    links: [
      { type: 'verifies', to: r1.id },
      { type: 'verifies', to: r2.id },
    ],
  });
  seed(store, {
    type: 'test-result',
    title: 'TR2 legacy',
    links: [{ type: 'verifies', to: r2.id }],
  });
  const result = await impactAnalysisFor(store, { refs: [REF] });
  const legacy = store.list({ type: 'test-result' }).find((o) => o.title === 'TR2 legacy')!;
  const rows = result.regressionTests.map((t) => [
    t.objectId,
    t.requirementId,
    t.outcome,
    t.acs,
    t.rawEvidence,
  ]);
  // UTF-8 sorted by objectId
  assert.deepEqual(
    [...rows].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    rows,
  );
  assert.deepEqual(
    rows.sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    [
      // legacy object: honest {outcome: unknown, acs: [], rawEvidence: bodyHash}
      [legacy.id, r2.id, 'unknown', [], legacy.bodyHash],
      [tr1.id, [r1.id, r2.id].sort()[0]!, 'passed', ['AC-1', 'AC-2'], 'blob-evidence-ref'],
    ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
  );
  // TR1 verified both r1 and r2 → exactly ONE row, requirementId = UTF-8-min
  assert.equal(result.regressionTests.filter((t) => t.objectId === tr1.id).length, 1);
});

// ---- /v1 + canonical + MCP schema faces ----------------------------------------

void test('impact_analysis MCP schema matches the golden snapshot byte gate', () => {
  const schemas = traceabilityToolSchemas();
  const golden = JSON.parse(
    readFileSync(
      new URL('./fixtures/traceability-tool-schemas.json', import.meta.url),
      'utf8',
    ),
  );
  assert.deepEqual(schemas.impact_analysis, golden.impact_analysis);
  assert.equal(
    schemas.impact_analysis.inputSchema.properties.refs.type,
    'array',
  );
  assert.deepEqual(schemas.impact_analysis.inputSchema.required, ['refs']);
  assert.deepEqual(schemas.impact_analysis.outputSchema, golden.impact_analysis.outputSchema);
});

void test('canonical /r/NopKmsSearchApi__impactAnalysis face over a seeded service', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-impact-svc-'));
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
  writeFileSync(path.join(ch, '001-fee.md'), 'JSON-CODE register.\n');
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: JSON-CODE\npages: [47, 47]\nsummary: s\nkeywords: []\nsource: { pages: [47, 47] }\n',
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

  const ko = new KnowledgeObjectStore(path.join(root, 'ko.sqlite'), path.join(root, 'ko-blobs'));
  const r1 = seed(ko, {
    ...REQ('R1 服务夹具'),
    anchors: [{ kind: 'code-symbol', ref: REF, confidence: 'heuristic' }],
  });
  seed(ko, { ...REQ('R2 服务依赖方'), links: [{ type: 'depends-on', to: r1.id }] });
  ko.close();

  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  config['knowledge-objects'] = { db: path.join(root, 'ko.sqlite'), 'blob-root': path.join(root, 'ko-blobs') };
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

  // canonical: invalid refs → the registered nop.err code
  const rpc = async (payload: any) =>
    (
      await fetch(`${base}/r/NopKmsSearchApi__impactAnalysis`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
    ).json();
  const bad = await rpc({ refs: ['requirement:acme:r1'] });
  assert.equal(bad.status, -1);
  assert.equal(bad.code, 'nop.err.kq.search.invalid-parameter');
  const badDepth = await rpc({ refs: [REF], depth: 9 });
  assert.equal(badDepth.code, 'nop.err.kq.search.invalid-parameter');

  // canonical: array passes through verbatim (dedupe + sort in the envelope echo)
  const good = await rpc({ refs: [VFS, REF, REF], depth: 2 });
  assert.equal(good.status, 0);
  assert.deepEqual(good.data.refs, [REF, VFS].sort());
  assert.equal(good.data.affectedRequirements.length, 1);
  assert.equal(good.data.dependentRequirements.length, 1);
  assert.deepEqual(good.data.warnings, [IMPACT_WARNING_GRAPH_EDGES]);

});

// ---- M2-WI9: `artifact:` scheme (artifact-graph traversal start points) ----------

import { loadArtifactGraph, resetArtifactGraphCache } from '../src/graph.ts';
import { DatabaseSync } from 'node:sqlite';
import { ensureArtifactGraphTables } from '../src/tables.ts';

function fixtureArtifactGraph(dir: string): string {
  const dbPath = path.join(dir, 'artifact-graph.sqlite');
  const db = new DatabaseSync(dbPath);
  ensureArtifactGraphTables(db);
  const nodes = [
    ['orm-entity:app.erp.sal.dao.entity.ErpSalOrder', 'orm-entity', 'ErpSalOrder'],
    ['orm-field:app.erp.sal.dao.entity.ErpSalOrder.approveStatus', 'orm-field', 'approveStatus'],
    ['xbiz-action:ErpSalOrder#approve', 'xbiz-action', 'approve'],
  ];
  for (const [id, type, label] of nodes)
    db.prepare('INSERT INTO artifact_nodes (id, type, label) VALUES (?,?,?)').run(id, type, label);
  db.prepare(
    'INSERT INTO artifact_edges (id, from_id, to_id, edge_kind, via, provenance, epistemic) VALUES (?,?,?,?,?,?,?)',
  ).run('ag-e1', 'xbiz-action:ErpSalOrder#approve', 'orm-field:app.erp.sal.dao.entity.ErpSalOrder.approveStatus', 'binds-by-name', '', 'structural', 'measured');
  db.prepare(
    'INSERT INTO artifact_edges (id, from_id, to_id, edge_kind, via, provenance, epistemic) VALUES (?,?,?,?,?,?,?)',
  ).run('ag-e2', 'orm-entity:app.erp.sal.dao.entity.ErpSalOrder', 'xbiz-action:ErpSalOrder#approve', 'binds-by-name', '', 'structural', 'measured');
  db.close();
  return dbPath;
}

void test('wi9: artifact: refs traverse the injected artifact graph, misses are gaps', async () => {
  resetArtifactGraphCache();
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-impact-ag-'));
  const dbPath = fixtureArtifactGraph(dir);
  const g = loadArtifactGraph(dbPath)!;
  assert.ok(g);

  // depth 0 semantics: the start node alone is reported at depth 0 with depth budget 1
  const hit = await impactAnalysisFor(null as any, { refs: ['artifact:orm-entity:app.erp.sal.dao.entity.ErpSalOrder'], depth: 2 }, { artifactGraph: g });
  assert.ok(hit.affectedArtifacts, 'affectedArtifacts present when non-empty');
  assert.deepEqual(hit.affectedArtifacts.map((a) => [a.id, a.depth]).sort(), [
    ['orm-entity:app.erp.sal.dao.entity.ErpSalOrder', 0],
    ['orm-field:app.erp.sal.dao.entity.ErpSalOrder.approveStatus', 2],
    ['xbiz-action:ErpSalOrder#approve', 1],
  ]);
  // the missing endpoint of the fixture edge is not fabricated (loader drops it)
  assert.equal(hit.gaps.length, 0);

  // unknown node → honest gap, empty traversal
  const miss = await impactAnalysisFor(null as any, { refs: ['artifact:orm-entity:nope'] }, { artifactGraph: g });
  assert.equal(miss.affectedArtifacts, undefined);
  assert.equal(miss.gaps.length, 1);
  assert.match(miss.gaps[0].reason, /artifact node not found/);

  // no graph at all → honest gap naming the absent surface
  const noGraph = await impactAnalysisFor(null as any, { refs: ['artifact:orm-entity:app.erp.sal.dao.entity.ErpSalOrder'] });
  assert.equal(noGraph.affectedArtifacts, undefined);
  assert.match(noGraph.gaps[0].reason, /no artifact graph available/);

  // the scheme is accepted by the wire regex; legacy behavior untouched
  assert.doesNotThrow(() => parseImpactParams({ refs: ['artifact:x'] }));
  assert.throws(() => parseImpactParams({ refs: ['ko_x'] }), (e: unknown) => e instanceof ImpactParameterError);
});
