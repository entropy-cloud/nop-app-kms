// tests/nop-resources.test.ts — nop-entropy VFS resource index (WI4; design §2.5):
// path classification per DSL kind, delta-layer conventions, schema coexistence with
// WI1 knowledge objects, path-list collector semantics, and the no-XDSL-parse sentinel.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  classifyVfsPath,
  collectPathListResources,
  expandVfsRoots,
  ingestNopResources,
  normalizeVfsRoots,
} from '../src/nop-resources.ts';
import { ensureKnowledgeObjectTables, ensureNopResourceTables } from '../src/tables.ts';
import { openStore } from '../src/store.ts';
import { loadConfig, PACKAGE_ROOT } from '../src/config.ts';
import { graphPath, loadNopResourceGraph, resetNopGraphCache } from '../src/graph.ts';

// sentinel that must NEVER appear in any stored row: DSL fixture files carry it and
// the collector is contractually barred from opening them
const SENTINEL = 'SENTINEL-NO-XDSL-PARSE-MUST-NOT-LEAK';

function makeVfsRoot(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-nopres-'));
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
  writeFileSync(path.join(auth, 'LoginAction.view.xml'), `<!-- ${SENTINEL} -->\n`);
  writeFileSync(path.join(authDelta, 'LoginAction.view.xml'), `<!-- ${SENTINEL} -->\n`);
  writeFileSync(path.join(core, 'User.orm.xml'), `<!-- ${SENTINEL} -->\n`);
  writeFileSync(path.join(core, 'UserBiz.xbiz'), `// ${SENTINEL}\n`);
  writeFileSync(path.join(core, 'UserMeta.xmeta'), `<!-- ${SENTINEL} -->\n`);
  writeFileSync(path.join(core, 'User.flow.flux.json'), `{ "sentinel": "${SENTINEL}" }\n`);
  writeFileSync(path.join(core, 'README.md'), 'plain doc, no DSL kind\n');
  return root;
}

// ---- Phase 1: classifyVfsPath ----

void test('classifyVfsPath maps representative DSL paths to kind/module/delta', () => {
  const view = classifyVfsPath('nop/auth/LoginAction.view.xml')!;
  assert.equal(view.dslKind, 'view');
  // moduleId is the first segment below the root: 'nop' here
  assert.equal(view.moduleId, 'nop/auth');

  const xbiz = classifyVfsPath('auth/UserBiz.xbiz')!;
  assert.equal(xbiz.dslKind, 'xbiz');
  assert.equal(xbiz.moduleId, 'auth');
  assert.equal(xbiz.deltaLayer, null);

  assert.equal(classifyVfsPath('nop/x/UserMeta.xmeta')!.dslKind, 'xmeta');
  assert.equal(classifyVfsPath('nop/x/UserMeta.xmeta')!.moduleId, 'nop/x');
  assert.equal(classifyVfsPath('nop/x/User.orm.xml')!.dslKind, 'orm');
  assert.equal(classifyVfsPath('nop/x/User.flow.flux.json')!.dslKind, 'flux');
});

void test('classifyVfsPath handles _delta conventions (prefix form) and base pairing', () => {
  const delta = classifyVfsPath('nop/auth/_delta/cus/LoginAction.view.xml')!;
  assert.equal(delta.dslKind, 'view');
  assert.equal(delta.deltaLayer, 'cus');
  assert.equal(delta.basePath, 'nop/auth/LoginAction.view.xml');
  assert.equal(delta.moduleId, 'nop/auth');

  // `_delta` as the deepest segment (no layer after it): not a delta layer
  const trailing = classifyVfsPath('auth/LoginAction.view.xml/_delta')!;
  assert.equal(trailing.deltaLayer, null);
});

void test('classifyVfsPath: unknown paths survive as other; malformed paths return null', () => {
  const other = classifyVfsPath('nop/core/README.md')!;
  assert.equal(other.dslKind, 'other');
  assert.equal(other.moduleId, 'nop/core');
  assert.equal(classifyVfsPath(''), null);
  assert.equal(classifyVfsPath('///'), null);
  assert.equal(classifyVfsPath('single-file.view.xml')!.moduleId, null);
});

// ---- Phase 1: schema coexistence ----

void test('NOP_RESOURCE_SCHEMA coexists with KNOWLEDGE_OBJECT_SCHEMA without collisions', () => {
  const db = new DatabaseSync(':memory:');
  ensureKnowledgeObjectTables(db);
  ensureNopResourceTables(db);
  // both insert paths work on the same connection
  db.prepare(
    'INSERT INTO knowledge_objects(id, type, title, status, provenance, body_hash, anchors, links, unresolved_links, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('ko_x', 'decision', 't', 'draft', '{}', 'h', '[]', '[]', '[]', 1);
  db.prepare(
    'INSERT INTO nop_resources(id, vfs_path, dsl_kind, module_id, delta_layer, granularity) VALUES (?,?,?,?,?,?)',
  ).run('nop-resource:a.view.xml', 'a.view.xml', 'view', 'm', null, 'path-list');
  const objCount = (db.prepare('SELECT COUNT(*) AS n FROM knowledge_objects').get() as any).n;
  const resCount = (db.prepare('SELECT COUNT(*) AS n FROM nop_resources').get() as any).n;
  assert.equal(objCount, 1);
  assert.equal(resCount, 1);
  // default granularity is the labeled path-list mode
  const gran = (
    db
      .prepare('SELECT granularity FROM nop_resources WHERE id = ?')
      .get('nop-resource:a.view.xml') as any
  ).granularity;
  assert.equal(gran, 'path-list');
  db.close();
});

// ---- Phase 2: collector ----

void test('collector emits module nodes, module-dep/delta-override edges, and path-list rows', (t) => {
  const root = makeVfsRoot(t);
  const got = collectPathListResources(root);
  const byId = new Map(got.resources.map((r) => [r.id, r]));

  // module nodes exist for both module dirs (dep-less core still gets a node)
  assert.ok(byId.get('nop-module:nop/auth'));
  assert.ok(byId.get('nop-module:nop/core'));

  // resources carry dslKind/moduleId/deltaLayer and the labeled granularity
  const deltaRow = byId.get('nop-resource:nop/auth/_delta/cus/LoginAction.view.xml');
  assert.ok(deltaRow);
  assert.equal(deltaRow.dslKind, 'view');
  assert.equal(deltaRow.moduleId, 'nop/auth');
  assert.equal(deltaRow.deltaLayer, 'cus');
  assert.equal(deltaRow.granularity, 'path-list');
  const ormRow = byId.get('nop-resource:nop/core/User.orm.xml');
  assert.equal(ormRow!.dslKind, 'orm');
  assert.equal(ormRow!.deltaLayer, null);
  const otherRow = byId.get('nop-resource:nop/core/README.md');
  assert.equal(otherRow!.dslKind, 'other'); // kept queryable, never dropped

  const edgeKey = (e: any) => `${e.fromId}->${e.toId}(${e.edgeKind})`;
  const edgeSet = new Set(got.edges.map(edgeKey));
  assert.ok(edgeSet.has('nop-module:nop/auth->nop-module:nop/core(nop-module-dep)'));
  assert.ok(
    edgeSet.has(
      'nop-resource:nop/auth/_delta/cus/LoginAction.view.xml->nop-resource:nop/auth/LoginAction.view.xml(nop-delta-override)',
    ),
  );
  // containment edges make module nodes navigable to their resources
  assert.ok(
    edgeSet.has('nop-module:nop/core->nop-resource:nop/core/User.orm.xml(nop-resource-of)'),
  );
  // every edge is labeled path-list
  const expectedGranularity: string = 'path-list';
  assert.deepEqual(
    got.edges.map((e) => e.granularity).filter((g) => g !== expectedGranularity),
    [],
  );
});

void test('SENTINEL: no DSL file content leaks into any collected row', (t) => {
  const root = makeVfsRoot(t);
  const got = collectPathListResources(root);
  assert.equal(JSON.stringify(got).includes(SENTINEL), false);
});

void test('ingest through the store seam is idempotent and sentinel-clean', (t) => {
  const root = makeVfsRoot(t);
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-nopstore-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  const dbPath = path.join(dir, 'kb.sqlite');
  const store = openStore(dbPath);
  try {
    const first = ingestNopResources({ source: 'path-list', vfsRoot: root, sink: store });
    const second = ingestNopResources({ source: 'path-list', vfsRoot: root, sink: store });
    assert.equal(first.resources, second.resources);
    assert.equal(first.edges, second.edges);

    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('SELECT * FROM nop_resources').all() as any[];
    const edges = db.prepare('SELECT * FROM nop_resource_edges').all() as any[];
    db.close();
    assert.equal(rows.length, first.resources);
    assert.equal(edges.length, first.edges);
    // no duplicates from re-ingestion, no sentinel anywhere in stored rows
    assert.equal(JSON.stringify(rows).includes(SENTINEL), false);
    assert.equal(JSON.stringify(edges).includes(SENTINEL), false);
    const ids = new Set(rows.map((r) => r.id));
    assert.equal(ids.size, rows.length);
  } finally {
    store.close();
  }
});

void test('nop-code-export branch of the collector seam throws not-implemented', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-nopexp-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const store = openStore(path.join(dir, 'kb.sqlite'));
  try {
    assert.throws(
      () => ingestNopResources({ source: 'nop-code-export', sink: store }),
      /not implemented.*nop-entropy roadmap WI1\/WI3/s,
    );
  } finally {
    store.close();
  }
});

// ---- Phase 1 (multi-root): normalization, glob expansion, union semantics ----

void test('normalizeVfsRoots: strings only, trimmed, deduped, stable order', () => {
  assert.deepEqual(normalizeVfsRoots(undefined), []);
  assert.deepEqual(normalizeVfsRoots(null), []);
  assert.deepEqual(normalizeVfsRoots(''), []);
  assert.deepEqual(normalizeVfsRoots([]), []);
  assert.deepEqual(normalizeVfsRoots(['  ', '']), []);
  assert.deepEqual(normalizeVfsRoots(' /a '), ['/a']);
  // non-string entries are ignored, never String()-ed; duplicates keep first occurrence
  assert.deepEqual(normalizeVfsRoots(['/b', 1, null, ' /a ', '/b', ['/c'], true]), ['/b', '/a']);
});

void test('expandVfsRoots: glob expands to directories only, generated trees excluded', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-nopexpand-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const mk = (rel: string) => mkdirSync(path.join(root, rel), { recursive: true });
  mk('module-a/_vfs');
  mk('module-b/_vfs');
  mk('module-b/_vfs/nested/_vfs');
  mk('target/classes/_vfs');
  mk('_dump/nop-app/_vfs');
  mk('node_modules/pkg/_vfs');
  mk('.git/x/_vfs');
  const got = expandVfsRoots([`${root}/**/_vfs`]);
  assert.deepEqual(got, [
    path.join(root, 'module-a/_vfs'),
    path.join(root, 'module-b/_vfs'),
    path.join(root, 'module-b/_vfs/nested/_vfs'),
  ]);
  // literal entries pass through verbatim (existence not required, no glob parsing),
  // duplicates collapse to one root
  assert.deepEqual(expandVfsRoots(['/definitely/not/here', '/definitely/not/here']), [
    '/definitely/not/here',
  ]);
});

void test('multi-root union: delta in root A pairs with its base in root B; repeats are idempotent', (t) => {
  const rootA = mkdtempSync(path.join(tmpdir(), 'kqs-noproot-a-'));
  const rootB = mkdtempSync(path.join(tmpdir(), 'kqs-noproot-b-'));
  t.after(() => {
    rmSync(rootA, { recursive: true, force: true });
    rmSync(rootB, { recursive: true, force: true });
  });
  const deltaDir = path.join(rootA, '_delta', 'test-hr-delta', 'erp', 'hr', 'beans');
  const baseDir = path.join(rootB, 'erp', 'hr', 'beans');
  mkdirSync(deltaDir, { recursive: true });
  mkdirSync(baseDir, { recursive: true });
  writeFileSync(path.join(deltaDir, 'app-service.beans.xml'), '<beans/>\n');
  writeFileSync(path.join(baseDir, 'app-service.beans.xml'), '<beans/>\n');

  const got = collectPathListResources([rootA, rootB]);
  const edgeSet = new Set(got.edges.map((e) => `${e.fromId}->${e.toId}(${e.edgeKind})`));
  assert.ok(
    edgeSet.has(
      'nop-resource:_delta/test-hr-delta/erp/hr/beans/app-service.beans.xml->nop-resource:erp/hr/beans/app-service.beans.xml(nop-delta-override)',
    ),
    'delta in one root must pair with base in another root',
  );
  // a repeated root adds no duplicate rows/edges
  assert.deepEqual(collectPathListResources([rootA, rootA, rootB]), got);
});

void test('single string root is equivalent to a one-entry array', (t) => {
  const root = makeVfsRoot(t);
  assert.deepEqual(collectPathListResources(root), collectPathListResources([root]));
});

void test('empty root sets never reach the sink (no silent table clear)', (t) => {
  const calls: unknown[] = [];
  const sink = {
    replaceNopResources: (resources: unknown[], edges: unknown[]) => calls.push([resources, edges]),
  };
  assert.throws(
    () => ingestNopResources({ source: 'path-list', vfsRoot: [], sink }),
    /requires vfsRoot/,
  );
  assert.throws(
    () => ingestNopResources({ source: 'path-list', vfsRoot: ['  ', ''], sink }),
    /requires vfsRoot/,
  );
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-nopempty-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  assert.throws(
    () => ingestNopResources({ source: 'path-list', vfsRoot: `${root}/**/_vfs`, sink }),
    /no VFS roots matched/,
  );
  // root exists but collects zero resources
  assert.throws(
    () => ingestNopResources({ source: 'path-list', vfsRoot: root, sink }),
    /no VFS resources collected/,
  );
  assert.equal(calls.length, 0, 'sink must never see an empty collection');
});

void test('index wiring inputs: array roots stay an array; [] is gated by length', () => {
  const roots = normalizeVfsRoots(['/a', '/b']);
  assert.ok(Array.isArray(roots));
  assert.notEqual(typeof roots, 'string'); // never String(array) => '/a,/b'
  assert.deepEqual(roots, ['/a', '/b']);
  // [] is truthy in JS: the build gate is `.length`, so an empty list must normalize empty
  assert.equal(normalizeVfsRoots([]).length, 0);
  assert.equal(normalizeVfsRoots(['']).length, 0);
});

// ---- Phase 3: real erp checkout navigation proof (env-gated, hermetic by default) ----

const ERP_ROOT = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
const ERP_PROOF_SKIP =
  process.env.ERP_VFS_PROOF !== '1'
    ? 'ERP_VFS_PROOF=1 not set'
    : !existsSync(ERP_ROOT)
      ? `erp checkout not found: ${ERP_ROOT}`
      : false;

void test(
  'ERP_VFS_PROOF: real erp corpus navigates a delta resource to its base',
  { skip: ERP_PROOF_SKIP },
  async (t) => {
    const cfg = await loadConfig({
      userConfig: path.join(PACKAGE_ROOT, 'config.erp.yaml'),
      env: { ...process.env, ERP_DIR: ERP_ROOT },
    });
    const roots = normalizeVfsRoots(cfg['nop-resources']?.['vfs-root']);
    assert.ok(roots.length, 'config.erp.yaml must configure at least one VFS root');

    const dir = mkdtempSync(path.join(tmpdir(), 'kqs-erpproof-'));
    t.after(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const dbPath = path.join(dir, 'kb.sqlite');
    const store = openStore(dbPath);
    try {
      ingestNopResources({ source: 'path-list', vfsRoot: roots, sink: store });
    } finally {
      store.close();
    }

    resetNopGraphCache();
    const graph = loadNopResourceGraph(dbPath);
    assert.ok(graph, 'nop graph must load from the collected erp corpus');

    // --- diagnostics: measured facts, not pass/fail assertions ---
    let resourceCount = 0;
    let deltaCount = 0;
    let pairable = 0;
    for (const node of graph.nodes.values()) {
      if (!node.id.startsWith('nop-resource:')) continue;
      resourceCount++;
      const cls = classifyVfsPath(node.id.slice('nop-resource:'.length));
      if (cls?.deltaLayer) {
        deltaCount++;
        if (cls.basePath && graph.nodes.has(`nop-resource:${cls.basePath}`)) pairable++;
      }
    }
    const edgeKeys = new Set<string>();
    const byKind: Record<string, number> = {};
    for (const [from, list] of graph.adj) {
      for (const e of list) {
        const key = `${[from, e.to].sort().join('\u0000')}\u0000${e.kind}`;
        if (edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
      }
    }
    t.diagnostic(
      `erp VFS roots: ${expandVfsRoots(roots).length} expanded from ${roots.length} configured entry`,
    );
    t.diagnostic(`non-module resource rows: ${resourceCount} (expected 4626)`);
    t.diagnostic(`total nop rows: ${graph.nodes.size}`);
    t.diagnostic(`edges: ${edgeKeys.size} by kind ${JSON.stringify(byKind)}`);
    t.diagnostic(`delta resource nodes: ${deltaCount} (expected 16 unique delta paths)`);
    t.diagnostic(`pairable delta -> base pairs: ${pairable} (expected 11)`);
    // Recorded corpus fact, NOT an assertion: the value changes with the checkout and
    // is re-evaluated by a human. Reopening owner: WI9 Maven module dependency DAG.
    t.diagnostic(
      `nop-module-dep edges: ${byKind['nop-module-dep'] ?? 0} (erp checkout has no app.module.yaml; data gap owned by WI9)`,
    );

    // floor, not equality: 11 today; degenerate to 1 pair must fail the proof
    assert.ok(pairable >= 10, `expected >= 10 pairable delta paths, got ${pairable}`);

    const from = 'nop-resource:_delta/test-hr-delta/erp/hr/beans/app-service.beans.xml';
    const to = 'nop-resource:erp/hr/beans/app-service.beans.xml';
    assert.ok(graph.nodes.has(from), `missing delta node ${from}`);
    assert.ok(graph.nodes.has(to), `missing base node ${to}`);
    const found = graphPath(graph, from, to, 3, 5);
    assert.equal(found.found, true, 'delta resource must navigate to its base');
    assert.ok(found.paths.length >= 1);
    assert.ok(
      found.paths.some((p) => p.edges.some((e) => e.kind === 'nop-delta-override')),
      `expected a nop-delta-override edge on the path, got ${JSON.stringify(found.paths)}`,
    );
  },
);
