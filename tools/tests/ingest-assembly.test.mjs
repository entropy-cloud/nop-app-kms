// tools/tests/ingest-assembly.test.mjs — ingest-assembly 工具测试：
// fixture-only（真实 checkout 断言留给计划的 ingest-erp 键）：CLI 退出码、--self-test、
// 确定性字节、beans/xlib/task/action 计数、联接锚定与 epistemic 标注、--verify 的包内引用完整性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ingestAssembly, renderPackage, writePackage, verifyPackage, makeFixtureRoot,
  classifyReference, makeReferenceIndex, anchoredSuffix, xbizEntityOf, bizObjOfXbiz,
  EPISTEMIC_MEASURED, EPISTEMIC_HEURISTIC, PACKAGE_FILES,
} from '../ingest-assembly.mjs';

const CLI = fileURLToPath(new URL('../ingest-assembly.mjs', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-assembly-test-'));
const runCli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

function fixture() {
  const root = tmp();
  makeFixtureRoot(root);
  return root;
}

void test('CLI --self-test exits 0 and reports embedded fault-injection assertions', () => {
  const r = runCli('--self-test');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /assertions pass, exit 0/);
  assert.match(r.stdout, /epistemic|heuristic|anonymous/);
});

void test('CLI writes the fixed six-file package on the fixture and exits 0', () => {
  const root = fixture();
  const out = path.join(root, '_out');
  try {
    const r = runCli('--input', root, '--output', out);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      fs.readdirSync(out).sort(),
      ['actions.json', 'beans.json', 'indexes.json', 'manifest.json', 'tasks.json', 'xlib.json'],
    );
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
    assert.equal(manifest.pipeline, 'model-package-v1');
    assert.equal(manifest.packageKind, 'assembly');
    assert.equal(manifest.tool.name, 'ingest-assembly');
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.files.length, 5);
    assert.deepEqual(manifest.files.map((f) => f.path).sort(), [...PACKAGE_FILES]);
    assert.ok(manifest.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.bytes > 0));
    assert.ok(manifest.diagnostics.every((d) => ['error', 'diagnostic', 'info'].includes(d.severity)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('beans surface: recursive walk, anonymous ids, VFS reference classes, duplicates', () => {
  const root = fixture();
  try {
    const r = ingestAssembly({ inputRoot: root, generatedAt: 'T' });
    const t = r.totals;
    assert.equal(t.beansFiles, 3);
    assert.equal(t.beansMain, 2);
    assert.equal(t.beansTest, 1);
    assert.equal(t.beanDeclarations, 12);
    assert.equal(t.anonymousBeans, 1);
    assert.equal(t.uniqueBeanIds, 11);
    assert.equal(t.beanProperties, 5);
    assert.equal(t.imports, 3);
    assert.equal(t.importResolved, 1);
    assert.equal(t.importMissing, 1);
    assert.equal(t.xextends, 1);
    assert.equal(t.xextendsBaseLayer, 1);
    assert.equal(t.iocTypes, 4);
    assert.equal(t.iocTypeExpressions, 2);
    // the nested anonymous bean survives the recursive walk and owns its property
    const anonFile = r.beansFiles.find((f) => f.beans.some((b) => b.anonymous));
    const anon = anonFile.beans.find((b) => b.anonymous);
    assert.equal(anon.id, `anonymous:${anonFile.file}:${anon.line}`);
    assert.deepEqual(anon.properties.map((p) => p.name), ['code']);
    const proxy = r.beansFiles.flatMap((f) => f.beans).find((b) => b.id === 'biz_ErpAstAsset');
    assert.equal(proxy.primary, true);
    assert.equal(proxy.lazyInit, true);
    assert.equal(proxy.iocTypeExpression, false);
    const codes = new Set(r.diagnostics.map((d) => d.code));
    for (const code of ['anonymous-bean', 'duplicate-bean-id', 'reference-base-layer', 'reference-platform', 'reference-external', 'reference-missing']) {
      assert.ok(codes.has(code), `missing diagnostic ${code}: ${[...codes]}`);
    }
    // cross-file duplicate keeps every declaration
    const dupDecls = r.beansFiles.flatMap((f) => f.beans).filter((b) => b.id === 'dupId');
    assert.equal(dupDecls.length, 2);
    assert.equal(r.indexes.beanIdToDeclarations.dupId.length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('xlib and task inventory: tags/attrs/descriptions, no source leakage, task branches', () => {
  const root = fixture();
  try {
    const r = ingestAssembly({ inputRoot: root, generatedAt: 'T' });
    assert.equal(r.totals.xlibFiles, 1);
    assert.equal(r.totals.xlibTags, 1);
    assert.equal(r.totals.xlibDescriptions, 1);
    const tag = r.xlibLibs[0].tags[0];
    assert.equal(tag.name, 'demo-tag');
    assert.equal(tag.description, 'demo tag');
    assert.deepEqual(tag.attrs, [
      { name: 'precision', mandatory: false },
      { name: 'downloadUrl', mandatory: true },
    ]);
    assert.equal(r.xlibLibs[0].xextends.resolution, 'platform');
    // <source> script content is never read into the package
    assert.ok(!JSON.stringify(renderPackage(r)).includes('XLIB_SOURCE_SENTINEL_DO_NOT_LEAK'));
    assert.equal(r.totals.taskFiles, 1);
    assert.equal(r.totals.taskEntries, 3);
    assert.deepEqual(r.tasks.files, ['module-t/erp-t-service/src/main/resources/task.xml']);
    assert.deepEqual(r.tasks.entries.map((e) => `${e.tag}:${e.name}`), ['input:a', 'xpl:s', 'output:sum']);
    assert.equal(r.tasks.note, 'task-orchestration-present');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('actions and joins: canonical entities, generation markers, anchored matches, epistemic labels', () => {
  const root = fixture();
  try {
    const r = ingestAssembly({ inputRoot: root, generatedAt: 'T' });
    assert.equal(r.totals.xbizFiles, 5);
    assert.equal(r.totals.entities, 3);
    assert.equal(r.totals.declaredActions, 1);
    assert.equal(r.totals.entitiesWithActions, 1);
    assert.deepEqual(Object.keys(r.actions.byEntity).sort(), ['ErpAstAsset', 'ErpAstAssetCategory', 'ErpAstAssetExtra']);
    assert.deepEqual(r.actions.byEntity.ErpAstAsset, { actions: ['approve'], generation: 'gen-extends-standard' });
    assert.equal(r.actions.byEntity.ErpAstAssetExtra.generation, null);
    const action = r.actions.actions[0];
    assert.deepEqual(
      { entity: action.entity, bizObj: action.bizObj, name: action.name, kind: action.kind, permissions: action.permissions, argCount: action.argCount, presence: action.presence },
      { entity: 'ErpAstAsset', bizObj: 'ErpAstAsset', name: 'approve', kind: 'mutation', permissions: ['ErpAstAsset:approve'], argCount: 2, presence: 'declared' },
    );
    const codes = new Set(r.diagnostics.map((d) => d.code));
    for (const code of ['external-xbiz-extends', 'entity-identity-conflict', 'heuristic-join-miss']) assert.ok(codes.has(code), `missing ${code}`);

    // entityToBeans: anchored, never a prefix join
    const assetBeans = r.indexes.entityToBeans.ErpAstAsset;
    assert.ok(assetBeans.some((e) => e.bean === 'biz_ErpAstAsset' && e.matchKind === 'biz-obj-name' && e.epistemic === EPISTEMIC_MEASURED));
    assert.ok(!assetBeans.some((e) => e.bean.includes('ErpAstAssetCategory')));
    assert.ok(assetBeans.filter((e) => e.matchKind !== 'biz-obj-name').every((e) => e.epistemic === EPISTEMIC_HEURISTIC));

    // actionToBeans: direct assembly points + one-hop interface impl, all labelled
    const points = r.indexes.actionToBeans['ErpAstAsset.approve'];
    assert.ok(points.some((e) => e.bean === 'biz_ErpAstAsset' && e.via === 'direct' && e.epistemic === EPISTEMIC_MEASURED));
    assert.ok(points.some((e) => e.bean === 'app.erp.t.service.entity.ErpAstAssetBizModel' && e.via === 'direct' && e.epistemic === EPISTEMIC_HEURISTIC));
    assert.ok(points.some((e) => e.bean === 'app.erp.t.biz.ErpAstAssetBizImpl' && e.via === 'one-hop' && e.epistemic === EPISTEMIC_HEURISTIC));
    assert.ok(!points.some((e) => e.bean.includes('ErpAstAssetCategory')));

    // dependency edge from an exact property ref is measured
    assert.ok(r.indexes.beanToDependents['app.erp.t.biz.ErpAstAssetBizImpl'].some((e) => e.from === 'consumer' && e.epistemic === EPISTEMIC_MEASURED));
    // interfaceToImpls matches Impl by name and stays heuristic
    assert.deepEqual(r.indexes.interfaceToImpls['app.erp.t.biz.IErpAstAssetBiz'], [
      { impl: 'app.erp.t.biz.ErpAstAssetBizImpl', matchKind: 'impl-class-name', epistemic: EPISTEMIC_HEURISTIC },
    ]);
    // entityGeneration is keyed by every byEntity entity (verify rule cannot dangle)
    assert.deepEqual(Object.keys(r.indexes.entityGeneration).sort(), Object.keys(r.actions.byEntity).sort());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('deterministic bytes: two runs differ only in manifest.generatedAt', () => {
  const root = fixture();
  try {
    const a = renderPackage(ingestAssembly({ inputRoot: root, generatedAt: 'T1' }));
    const b = renderPackage(ingestAssembly({ inputRoot: root, generatedAt: 'T2' }));
    const strip = (text) => text.replace(/"generatedAt": "[^"]*"/, '"generatedAt": "X"');
    for (const name of Object.keys(a)) {
      if (name === 'manifest.json') assert.equal(strip(a[name]), strip(b[name]));
      else assert.equal(a[name], b[name], name);
    }
    assert.equal((a['manifest.json'].match(/"generatedAt"/g) ?? []).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('--verify: a complete package exits 0, an injected in-package broken link exits 1', () => {
  const root = fixture();
  const out = path.join(root, '_out');
  try {
    assert.equal(runCli('--input', root, '--output', out).status, 0);
    const ok = runCli('--output', out, '--verify');
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /\[verify\] ok/);
    const idxPath = path.join(out, 'indexes.json');
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    idx.actionToBeans['Ghost.action'] = [{ bean: 'ghost.Bean', via: 'direct', matchKind: 'biz-obj-name', epistemic: 'measured' }];
    fs.writeFileSync(idxPath, JSON.stringify(idx, null, 2) + '\n');
    const manPath = path.join(out, 'manifest.json');
    const man = JSON.parse(fs.readFileSync(manPath, 'utf8'));
    const raw = fs.readFileSync(idxPath);
    const entry = man.files.find((f) => f.path === 'indexes.json');
    entry.sha256 = createHash('sha256').update(raw).digest('hex');
    entry.bytes = raw.length;
    fs.writeFileSync(manPath, JSON.stringify(man, null, 2) + '\n');
    const bad = runCli('--output', out, '--verify');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /index-dangling-reference/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('verifyPackage: a corrupt package JSON is an error, a missing package is a usage error', () => {
  const root = fixture();
  const out = path.join(root, '_out');
  try {
    writePackage(out, renderPackage(ingestAssembly({ inputRoot: root, generatedAt: 'T' })));
    assert.equal(verifyPackage(out).ok, true);
    fs.writeFileSync(path.join(out, 'beans.json'), '{ not json');
    const v = verifyPackage(out);
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.code === 'file-hash-mismatch'));
    assert.throws(() => verifyPackage(path.join(root, 'absent')), /package not found/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('pinned primitives: VFS reference resolution, dot-boundary anchoring, entity identity', () => {
  const refs = makeReferenceIndex([
    'module-a/erp-a-dao/src/main/resources/_vfs/erp/a/beans/_dao.beans.xml',
    'module-b/erp-b-dao/src/main/resources/_vfs/erp/a/beans/_dao.beans.xml',
    'module-a/erp-a-service/src/main/resources/_vfs/erp/a/beans/app-service.beans.xml',
    'module-a/erp-a-service/src/test/resources/_vfs/_delta/test-a/erp/a/beans/_dao.beans.xml',
  ]);
  const decl = 'module-a/erp-a-service/src/main/resources/_vfs/erp/a/beans/app-service.beans.xml';
  assert.deepEqual(classifyReference('_dao.beans.xml', decl, refs), {
    resource: '_dao.beans.xml',
    resolution: 'resolved',
    targetFiles: [
      'module-a/erp-a-dao/src/main/resources/_vfs/erp/a/beans/_dao.beans.xml',
      'module-b/erp-b-dao/src/main/resources/_vfs/erp/a/beans/_dao.beans.xml',
    ],
  });
  assert.equal(classifyReference('super', decl, refs).resolution, 'base-layer');
  assert.equal(classifyReference('/nop/schema/beans.xdef', decl, refs).resolution, 'platform');
  assert.equal(classifyReference('/other/beans.xml', decl, refs).resolution, 'external');
  assert.equal(classifyReference('_absent.beans.xml', decl, refs).resolution, 'missing');
  assert.equal(anchoredSuffix('app.erp.ast.biz.IErpAstAssetBiz', 'IErpAstAssetBiz'), true);
  assert.equal(anchoredSuffix('app.erp.ast.biz.IErpAstAssetCategoryBiz', 'IErpAstAssetBiz'), false);
  assert.equal(xbizEntityOf('m/erp-x-service/src/main/resources/_vfs/erp/x/model/ErpX/E.xbiz'), 'ErpX');
  assert.equal(xbizEntityOf('m/erp-x-service/src/main/resources/_vfs/erp/x/model/ErpX/_E.xbiz'), 'ErpX');
  assert.equal(bizObjOfXbiz('m/erp-x-service/src/main/resources/_vfs/erp/x/model/ErpX/_E.xbiz'), 'E');
});
