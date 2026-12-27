// artifact-graph.test.mjs — M2-WI5 (plan Phase 3). Fixture-driven coverage of the
// erp-artifact-graph-v1 builder: node/edge extraction, the epistemic decision table
// (incl. fail-fast on unmapped tiers), content-addressed id idempotence + byte-level
// determinism, explicit unresolved joins, name-match query-filterability, empty-input
// fail-before-replace, and the ruling-6 guarantee that the builder never writes
// nop_resources / nop_resource_edges. Storage runs through the real
// openStore/Store.replaceArtifactGraph seam (not a stub db).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync, mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import {
  ARTIFACT_EDGE_KINDS,
  ARTIFACT_NODE_TYPES,
  artifactEdgeId,
  buildArtifactGraph,
  stringBindingEpistemic,
} from '../build-artifact-graph.mjs';
import { loadArtifactGraph, resetArtifactGraphCache } from '../../packages/kms-search/src/graph.ts';

// ---- mini data-face fixture ----------------------------------------------------

function writeFixture(root, { unknownTier = false } = {}) {
  const f = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    if (rel.endsWith('.ndjson')) writeFileSync(path.join(root, rel), body);
    else writeFileSync(path.join(root, rel), `${JSON.stringify(body, null, 2)}\n`);
  };
  // erp-orm
  f('erp-orm/m1.json', {
    module: 'm1',
    entities: [
      {
        name: 'app.m1.dao.entity.Order',
        displayName: '订单',
        i18n: { 'en:displayName': 'Order' },
        source: { file: 'm1/model/order.orm.xml' },
        fields: [
          { name: 'status', displayName: '状态', source: { file: 'm1/model/order.orm.xml' } },
          { name: 'amount', displayName: '金额', source: { file: 'm1/model/order.orm.xml' } },
        ],
      },
    ],
    dicts: [{ name: 'm1/order-status', label: '订单状态', source: { file: 'm1/model/order.orm.xml' } }],
  });
  // erp-config: dict ormRefs (structural) + config key with a test consumer
  f('erp-config/dictionaries.json', {
    dictionaries: [
      {
        name: 'erp/order-status',
        label: '单据状态',
        ormRefs: [{ entity: 'app.m1.dao.entity.Order', prop: 'status', file: 'm1', line: 1 }],
      },
    ],
  });
  f('erp-config/config-keys.json', {
    keys: [
      {
        key: 'M1_JOB_CRON',
        consumers: [
          { fieldName: 'M1_JOB_CRON', file: 'm1/svc/Job.java', symbol: 'run', via: 'constant' },
          { fieldName: 'M1_JOB_CRON', file: 'm1/test/TestJob.java', symbol: 'reset', via: 'constant' },
        ],
      },
    ],
  });
  // erp-model: xmeta (one declared ref + one dangling), view page with base col
  f('erp-model/m1.json', {
    module: 'm1',
    meta: {
      Order: {
        entityName: 'app.m1.dao.entity.Order',
        fields: [
          {
            name: 'status',
            source: { file: 'm1/meta/order.xmeta', entity: 'app.m1.dao.entity.Order', field: 'status' },
          },
          { name: 'ghost', source: { file: 'm1/meta/order.xmeta', entity: 'app.m1.dao.entity.Order', field: 'nonexistent' } },
        ],
      },
    },
    view: {
      Order: {
        bizObjName: 'Order',
        grids: [
          {
            id: 'list',
            cols: [
              {
                id: 'status',
                source: { file: 'm1/web/order.view.xml', entity: 'Order', field: 'status', layer: 'base' },
              },
            ],
          },
        ],
      },
    },
  });
  // erp-assembly: bean + action with permission label
  f('erp-assembly/beans.json', {
    files: [
      {
        file: 'm1/beans.xml',
        beans: [{ id: 'app.m1.svc.OrderApproveProcessor', class: 'app.m1.svc.OrderApproveProcessor' }],
      },
    ],
  });
  f('erp-assembly/actions.json', {
    actions: [
      {
        entity: 'Order',
        name: 'approve',
        kind: 'mutation',
        permissions: ['Order:approve'],
        file: 'm1/model/Order.xbiz',
      },
    ],
  });
  // erp-string-bindings: one edge per type + tier coverage
  const sbEdges = [
    {
      type: 'view-action',
      from: 'm1/web/order.view.xml:10',
      to: 'Order__approve',
      via: 'mutation-ref',
      resolutionTier: 'xbiz-declared',
      epistemic: 'measured',
    },
    {
      type: 'action-bean',
      from: 'Order#approve',
      to: 'app.m1.svc.OrderApproveProcessor',
      via: 'inject',
      epistemic: 'measured',
    },
    { type: 'feature-action', from: 'FEAT-1', to: 'Order#approve', via: 'feat-attr', epistemic: 'measured' },
    { type: 'action-action', from: 'Order#approve', to: 'Order#ghost', via: 'thisObj-invoke', epistemic: 'measured' },
  ];
  if (unknownTier) sbEdges.push({ type: 'view-action', from: 'x:1', to: 'Order__approve', via: 'mutation-ref', resolutionTier: 'future-tier', epistemic: 'measured' });
  f('erp-string-bindings/edges.json', { schemaVersion: '1', note: 'fixture', edges: sbEdges });
  // erp-feature-registry
  f('erp-feature-registry/features.json', {
    features: [{ id: 'FEAT-1', title: '订单审批', status: 'accepted', source: 'm1.features.yaml' }],
  });
  f('erp-feature-registry/test-cases.json', {
    testCases: [{ id: 'TC-M1-0001', features: ['FEAT-1'], automation: 'automated', status: 'active', type: 'e2e' }],
  });
  // erp-codegraph: class + method + call + inheritance + a test-side java class
  f(
    'erp-codegraph/symbols.ndjson',
    [
      { id: 'c1', symbolId: 'c1', kind: 'CLASS', name: 'OrderApproveProcessor', qualifiedName: 'app.m1.svc.OrderApproveProcessor', filePath: 'm1/svc/OrderApproveProcessor.java' },
      { id: 'm1x', symbolId: 'm1x', kind: 'METHOD', name: 'approve', qualifiedName: 'app.m1.svc.OrderApproveProcessor.approve', filePath: 'm1/svc/OrderApproveProcessor.java' },
      { id: 'm2x', symbolId: 'm2x', kind: 'METHOD', name: 'validate', qualifiedName: 'app.m1.svc.OrderApproveProcessor.validate', filePath: 'm1/svc/OrderApproveProcessor.java' },
      { id: 't1', symbolId: 't1', kind: 'CLASS', name: 'TestJob', qualifiedName: 'm1.test.TestJob', filePath: 'm1/test/TestJob.java' },
      { id: 's1', symbolId: 's1', kind: 'CLASS', name: 'BaseProcessor', qualifiedName: 'app.m1.svc.BaseProcessor', filePath: 'm1/svc/BaseProcessor.java' },
    ]
      .map((x) => JSON.stringify(x))
      .join('\n') + '\n',
  );
  f(
    'erp-codegraph/calls.ndjson',
    [
      { id: 'call1', callerId: 'm1x', calleeId: 'm2x', callType: 'void', provenance: 'SYMBOL_SOLVER' },
      { id: 'call2', callerId: 'nope', calleeId: 'm2x', callType: 'void', provenance: 'SYMBOL_SOLVER' },
    ]
      .map((x) => JSON.stringify(x))
      .join('\n') + '\n',
  );
  f(
    'erp-codegraph/inheritances.ndjson',
    [{ id: 'inh1', subTypeId: 'c1', superTypeId: 's1', relationType: 'EXTENDS', provenance: 'AST_EXTRACTION' }]
      .map((x) => JSON.stringify(x))
      .join('\n') + '\n',
  );
  // erp-knowledge: one state-transition object
  f('erp-knowledge/knowledge.json', {
    objects: [
      {
        id: 'ANN-1',
        family: 'ANN',
        anchors: { stateId: 'SUSPENDED', sourceFile: 'state-machines/order.fsm.xml' },
      },
    ],
  });
}

function withFixture(fn, opts = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'artifact-graph-test-'));
  try {
    writeFixture(root, opts);
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ---- tests ----------------------------------------------------------------------

test('extraction: node vocabulary + per-face counts (dangling meta prop unresolved)', () =>
  withFixture((root) => {
    const { graph, report } = buildArtifactGraph({ analyzedDir: root, verify: true });
    const types = new Set(graph.nodes.map((n) => n.type));
    for (const expected of [
      'orm-entity',
      'orm-field',
      'dict',
      'config-key',
      'xmeta-prop',
      'view-col',
      'page',
      'i18n-key',
      'bean',
      'xbiz-action',
      'auth-label',
      'feature',
      'test',
      'java-class',
      'java-method',
      'state-transition',
    ])
      assert.ok(types.has(expected), `missing node type ${expected}`);
    assert.equal(graph.nodes.length, report.nodes.total);
    assert.ok(report.nodes.byType['orm-field'] === 2);
    assert.ok(report.nodes.byType['xmeta-prop'] === 2);
    assert.ok(report.edges.byKind['validates-by-dict'] === 1);
    assert.ok(report.edges.byKind['displays'] >= 2); // view-col→field + page→field
    assert.ok(report.edges.byKind['injects'] === 1);
    assert.ok(report.edges.byKind['covers'] === 1);
    assert.ok(report.edges.byKind['calls'] === 1); // the dangling caller is skipped+counted
    assert.ok(report.edges.byKind['overrides'] === 1);
    assert.ok(report.edges.byKind['grants'] === 1);
    assert.ok(report.edges.byKind['tested-by'] === 1); // test-path consumer join
    // dangling xmeta prop and dangling action-action target are explicitly recorded
    const reasons = graph.unresolved.map((u) => u.kind);
    assert.ok(reasons.includes('derives-from'));
    assert.ok(reasons.includes('binds-by-name'));
  }));

test('epistemic decision table: tier map is closed and fail-fast on unmapped tiers', () => {
  assert.deepEqual(stringBindingEpistemic({ type: 'view-action', resolutionTier: 'xbiz-declared' }), {
    provenance: 'structural',
    epistemic: 'measured',
  });
  assert.deepEqual(stringBindingEpistemic({ type: 'view-action', resolutionTier: 'bizmodel-annotation' }), {
    provenance: 'name-match',
    epistemic: 'heuristic',
  });
  assert.deepEqual(stringBindingEpistemic({ type: 'view-action', resolutionTier: 'codegen-crud' }), {
    provenance: 'platform-rule',
    epistemic: 'heuristic',
  });
  assert.deepEqual(stringBindingEpistemic({ type: 'action-bean' }), {
    provenance: 'structural',
    epistemic: 'measured',
  });
  assert.throws(() => stringBindingEpistemic({ type: 'view-action', resolutionTier: 'future-tier' }), /unmapped resolutionTier/);
  assert.throws(() => stringBindingEpistemic({ type: 'mystery-type' }), /unmapped tier-less/);
  // the build refuses an unmapped tier end-to-end
  withFixture(() => {}, { unknownTier: false });
  assert.throws(
    () =>
      withFixture(
        (root) => buildArtifactGraph({ analyzedDir: root, verify: false }),
        { unknownTier: true },
      ),
    /unmapped resolutionTier/,
  );
});

test('name-match edges are always heuristic and query-filterable through the loader', () =>
  withFixture((root) => {
    const dbPath = path.join(root, 'artifact-graph.sqlite');
    buildArtifactGraph({ analyzedDir: root, dbPath, verify: true });
    resetArtifactGraphCache();
    const graph = loadArtifactGraph(dbPath);
    assert.ok(graph, 'loader must read the builder db');
    let nameMatch = 0;
    for (const [, edges] of graph.adj) {
      for (const e of edges) {
        if (e.confidence === 'heuristic') {
          assert.equal(e.evidence, 'name-match');
          assert.equal(e.library, 'name-match', 'heuristic edges carry the filterable name-match library tag');
          nameMatch++;
        } else {
          assert.equal(e.library, undefined, 'measured edges stay untagged (visible to every library)');
        }
      }
    }
    assert.ok(nameMatch > 0, 'fixture contains name-match edges (bean-class join)');
  }));

test('content-addressed ids are idempotent and builds are byte-deterministic', () =>
  withFixture((root) => {
    const a = buildArtifactGraph({ analyzedDir: root, verify: true }).graph;
    const b = buildArtifactGraph({ analyzedDir: root, verify: true }).graph;
    assert.deepEqual(a, b);
    for (const e of a.edges)
      assert.equal(artifactEdgeId(e.fromId, e.edgeKind, e.toId, e.via), e.id);
  }));

test('unresolved joins are explicit per-edge (unresolved=1 rows survive in the db)', () =>
  withFixture((root) => {
    const dbPath = path.join(root, 'artifact-graph.sqlite');
    const { graph } = buildArtifactGraph({ analyzedDir: root, dbPath, verify: true });
    const dangling = graph.edges.filter((e) => e.unresolved);
    assert.ok(dangling.length > 0, 'fixture has dangling action-action target');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const stored = db
      .prepare('SELECT count(*) AS n FROM artifact_edges WHERE unresolved = 1')
      .get();
    assert.ok(stored.n >= dangling.length);
    // and the schema version marker landed through openStore
    const meta = db
      .prepare("SELECT value FROM artifact_graph_meta WHERE key = 'schema_version'")
      .get();
    assert.equal(meta.value, '1');
    db.close();
  }));

test('empty input fails BEFORE replace: a good graph survives a bad rebuild attempt', () =>
  withFixture((root) => {
    const dbPath = path.join(root, 'artifact-graph.sqlite');
    buildArtifactGraph({ analyzedDir: root, dbPath, verify: true });
    const empty = mkdtempSync(path.join(os.tmpdir(), 'artifact-graph-empty-'));
    try {
      assert.throws(
        () => buildArtifactGraph({ analyzedDir: empty, dbPath, verify: false }),
        /no nodes extracted/,
      );
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const n = db.prepare('SELECT count(*) AS n FROM artifact_nodes').get();
      assert.ok(n.n > 0, 'existing graph must NOT be cleared by an empty-input rebuild');
      db.close();
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  }));

test('ruling 6: builder writes artifact_* tables only — nop_* tables stay untouched', () =>
  withFixture((root) => {
    const dbPath = path.join(root, 'artifact-graph.sqlite');
    buildArtifactGraph({ analyzedDir: root, dbPath, verify: true });
    const db = new DatabaseSync(dbPath, { readOnly: true });
    // openStore created (but never filled) the nop tables
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'nop_%'")
      .all()
      .map((r) => r.name);
    assert.ok(tables.includes('nop_resources'));
    assert.ok(tables.includes('nop_resource_edges'));
    assert.equal(db.prepare('SELECT count(*) AS n FROM nop_resources').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM nop_resource_edges').get().n, 0);
    assert.ok(db.prepare('SELECT count(*) AS n FROM artifact_nodes').get().n > 0);
    db.close();
  }));

test('vocabularies are closed sets', () => {
  assert.equal(ARTIFACT_NODE_TYPES.length, 16);
  assert.equal(ARTIFACT_EDGE_KINDS.length, 11);
});
