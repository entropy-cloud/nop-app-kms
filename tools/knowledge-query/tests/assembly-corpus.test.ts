// tests/assembly-corpus.test.ts — assembly package (packageKind 'assembly') chunk projection:
// one chunk per bean / xlib tag / declared biz action, join ids in keywords, epistemic
// labels in text, deterministic output, required-JSON failure semantics, and indexMain
// integration (indexed as class 'assembly' + stale cleanup).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assemblyPackageChunks, allBeans, reverseJoins, ASSEMBLY_PACKAGE_KIND } from '../src/assembly-corpus.ts';
import { main as indexMain } from '../index.ts';
import { openStore } from '../src/store.ts';

const BEANS_FILE = 'module-a/erp-a-service/src/main/resources/_vfs/erp/a/beans/_service.beans.xml';
const XLIB_FILE = 'module-a/erp-a-service/src/main/resources/_vfs/erp/a/xlib/demo.xlib';
const XBIZ_FILE = 'module-a/erp-a-service/src/main/resources/_vfs/erp/a/model/ErpAsset/ErpAsset.xbiz';

type PackageOpts = { omit?: string; corrupt?: string };

function makePackage(dir: string, opts: PackageOpts = {}) {
  mkdirSync(dir, { recursive: true });
  const write = (name: string, value: unknown) => {
    if (opts.omit === name) return;
    const body = opts.corrupt === name ? '{ not json' : JSON.stringify(value, null, 2) + '\n';
    writeFileSync(path.join(dir, name), body);
  };
  write('manifest.json', {
    pipeline: 'model-package-v1',
    packageKind: 'assembly',
    tool: { name: 'ingest-assembly', version: '1.0.0' },
  });
  write('beans.json', {
    files: [
      {
        file: BEANS_FILE,
        sourceScope: 'main',
        imports: [{ resource: '_dao.beans.xml', resolution: 'resolved', targetFiles: ['module-a/erp-a-dao/src/main/resources/_vfs/erp/a/beans/_dao.beans.xml'] }],
        beans: [
          {
            id: 'biz_ErpAsset', anonymous: false, class: 'io.nop.biz.proxy.BizProxyFactoryBean',
            iocType: 'app.erp.a.biz.IErpAssetBiz', iocTypeExpression: false, primary: true, lazyInit: true,
            properties: [{ name: 'bizObjName', value: 'ErpAsset' }], line: 10,
          },
          {
            id: 'app.erp.a.service.entity.ErpAssetBizModel', anonymous: false, class: null,
            iocType: '@bean:id', iocTypeExpression: true, primary: false, lazyInit: false,
            properties: [], line: 12,
          },
          {
            id: 'consumerBean', anonymous: false, class: 'app.erp.a.Consumer',
            iocType: null, iocTypeExpression: false, primary: false, lazyInit: false,
            properties: [{ name: 'assetBiz', ref: 'biz_ErpAsset' }], line: 14,
          },
          {
            id: 'anonymous:fixture:9', anonymous: true, class: 'app.erp.a.Rule',
            iocType: null, iocTypeExpression: false, primary: false, lazyInit: false,
            properties: [{ name: 'code', value: 'X' }], line: 9,
          },
        ],
      },
    ],
  });
  write('xlib.json', {
    libs: [
      {
        file: XLIB_FILE,
        xextends: { resource: 'super', resolution: 'base-layer' },
        tags: [{ name: 'demo-tag', description: 'demo tag', attrs: [{ name: 'precision', mandatory: false }, { name: 'url', mandatory: true }], file: XLIB_FILE, line: 3 }],
      },
    ],
  });
  write('tasks.json', { files: [], entries: [], note: 'task-orchestration-absent' });
  write('actions.json', {
    actions: [
      {
        entity: 'ErpAsset', bizObj: 'ErpAsset', name: 'approve', kind: 'mutation', permissions: ['ErpAsset:approve'],
        argCount: 2, file: XBIZ_FILE, line: 5, sourceScope: 'main', presence: 'declared',
      },
    ],
    byEntity: { ErpAsset: { actions: ['approve'], generation: 'gen-extends-standard' } },
  });
  write('indexes.json', {
    entityGeneration: { ErpAsset: 'gen-extends-standard' },
    entityToBeans: { ErpAsset: [{ bean: 'biz_ErpAsset', matchKind: 'biz-obj-name', epistemic: 'measured' }] },
    actionToBeans: { 'ErpAsset.approve': [{ bean: 'biz_ErpAsset', via: 'direct', matchKind: 'biz-obj-name', epistemic: 'measured' }] },
    beanToDependents: { biz_ErpAsset: [{ from: 'consumerBean', to: 'biz_ErpAsset', matchKind: 'property-ref', epistemic: 'measured' }] },
    interfaceToImpls: {},
    beanIdToDeclarations: { biz_ErpAsset: [`${BEANS_FILE}:10`] },
  });
}

void test('assemblyPackageChunks: one chunk per bean/tag/action, join ids in keywords, epistemic text, deterministic', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-assembly-'));
  const dir = path.join(root, 'erp-assembly');
  try {
    makePackage(dir);
    const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const chunks = await assemblyPackageChunks(dir, manifest);
    assert.equal(ASSEMBLY_PACKAGE_KIND, 'assembly');
    assert.deepEqual(chunks.map((c) => c.kind), ['assembly-bean', 'assembly-bean', 'assembly-bean', 'assembly-bean', 'xlib-tag', 'biz-action']);
    assert.deepEqual(chunks.map((c) => c.ord), [0, 1, 2, 3, 4, 5]);
    // anonymous id order: anon < app < biz < consumer
    const byBean = new Map(chunks.filter((c) => c.kind === 'assembly-bean').map((c) => [c.chapterFile, c]));
    const proxy = byBean.get('biz_ErpAsset');
    assert.ok(proxy.keywords.includes('bean=biz_ErpAsset'));
    assert.ok(proxy.keywords.includes('class=io.nop.biz.proxy.BizProxyFactoryBean'));
    assert.ok(proxy.keywords.includes('interface=app.erp.a.biz.IErpAssetBiz'));
    assert.ok(proxy.keywords.includes(`file=${BEANS_FILE}`));
    assert.ok(proxy.keywords.includes('action=ErpAsset.approve'));
    assert.ok(proxy.text.includes('bizObjName = ErpAsset'));
    // dependency joins are reverse-mapped from beanToDependents
    assert.ok(byBean.get('consumerBean').keywords.includes('depends-on=biz_ErpAsset'));
    // an @bean:id expression is never an interface
    assert.ok(!byBean.get('app.erp.a.service.entity.ErpAssetBizModel').keywords.some((k: string) => k.startsWith('interface=')));
    // anonymous beans are kept with their synthetic id
    assert.ok(byBean.get('anonymous:fixture:9').keywords.includes('bean=anonymous:fixture:9'));
    const tag = chunks.find((c) => c.kind === 'xlib-tag');
    assert.ok(tag.keywords.includes('xlib=demo-tag'));
    assert.ok(tag.keywords.includes(`file=${XLIB_FILE}`));
    assert.ok(tag.keywords.includes('attr=precision') && tag.keywords.includes('attr=url'));
    assert.ok(tag.text.includes('url (mandatory)'));
    const action = chunks.find((c) => c.kind === 'biz-action');
    assert.equal(action.title, 'biz-action: ErpAsset.approve');
    for (const kw of ['entity=ErpAsset', 'action=approve', 'kind=mutation', `file=${XBIZ_FILE}`, 'assembly=biz_ErpAsset']) {
      assert.ok(action.keywords.includes(kw), `missing keyword ${kw}`);
    }
    assert.ok(action.text.includes('confidence=measured'));
    // deterministic: a second projection is deep-equal
    assert.deepEqual(await assemblyPackageChunks(dir, manifest), chunks);
    // helper surfaces
    const beansDoc = JSON.parse(readFileSync(path.join(dir, 'beans.json'), 'utf8'));
    assert.equal(allBeans(beansDoc).length, 4);
    assert.ok(allBeans(beansDoc).every((b: any) => b.file === BEANS_FILE));
    const { dependenciesByBean } = reverseJoins(JSON.parse(readFileSync(path.join(dir, 'indexes.json'), 'utf8')));
    assert.deepEqual(dependenciesByBean.get('consumerBean'), ['biz_ErpAsset']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('assemblyPackageChunks: missing or corrupt required JSON throws (no half package)', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-assembly-'));
  try {
    const missing = path.join(root, 'missing');
    makePackage(missing, { omit: 'indexes.json' });
    await assert.rejects(assemblyPackageChunks(missing, {}), /ENOENT|indexes\.json/);
    const corrupt = path.join(root, 'corrupt');
    makePackage(corrupt, { corrupt: 'beans.json' });
    await assert.rejects(assemblyPackageChunks(corrupt, {}), /JSON|Unexpected|beans/);
    const noActions = path.join(root, 'no-actions');
    makePackage(noActions);
    writeFileSync(path.join(noActions, 'actions.json'), JSON.stringify({ actions: [] }));
    await assert.rejects(assemblyPackageChunks(noActions, {}), /actions\.json has no actions\[\]\/byEntity/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('indexMain: assembly package is indexed as docClass assembly and dropped when it vanishes', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-assembly-index-'));
  try {
    const pkg = path.join(root, 'erp-assembly');
    makePackage(pkg);
    const cfg = path.join(root, 'config.yaml');
    writeFileSync(
      cfg,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${path.join(root, 'index-data')}`,
        'embedding:',
        '  adapter: none',
      ].join('\n'),
    );
    const dbPath = path.join(root, 'index-data', 'kb.sqlite');
    assert.equal(await indexMain(['--root', root, '--config', cfg, '--json']), 0);
    let store = openStore(dbPath);
    const doc = store.getDoc('erp-assembly');
    assert.ok(doc);
    assert.equal(doc.class, 'assembly');
    assert.equal(doc.chunk_count, 6);
    store.close();

    // package vanishes -> stale cleanup must drop class='assembly'
    rmSync(pkg, { recursive: true, force: true });
    assert.equal(await indexMain(['--root', root, '--config', cfg, '--json']), 0);
    store = openStore(dbPath);
    assert.equal(store.getDoc('erp-assembly'), null);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
