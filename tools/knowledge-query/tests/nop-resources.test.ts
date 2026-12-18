// tests/nop-resources.test.ts — nop-entropy VFS resource index (WI4; design §2.5):
// path classification per DSL kind, delta-layer conventions, schema coexistence with
// WI1 knowledge objects, path-list collector semantics, and the no-XDSL-parse sentinel.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  classifyVfsPath,
  collectPathListResources,
  ingestNopResources,
} from '../src/nop-resources.ts';
import { ensureKnowledgeObjectTables, ensureNopResourceTables } from '../src/tables.ts';
import { openStore } from '../src/store.ts';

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
  assert.ok(got.edges.every((e) => e.granularity === 'path-list'));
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
