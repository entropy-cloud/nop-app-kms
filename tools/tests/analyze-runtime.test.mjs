import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  pageNameOf,
  collectVfsRoots,
  buildRoleExposure,
  flattenLeaves,
  i18nDelta,
  analyzeCapture,
  renderMarkdown,
  parseArgs
} from '../analyze-runtime.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-test-'));
  const capture = path.join(root, 'capture');
  const source = path.join(root, 'source');
  const model = path.join(root, 'model');
  const orm = path.join(root, 'orm');
  fs.mkdirSync(capture, { recursive: true });
  fs.mkdirSync(model, { recursive: true });
  fs.mkdirSync(orm, { recursive: true });

  const vfsA = path.join(source, 'module-a/erp-a-web/src/main/resources/_vfs');
  const vfsB = path.join(source, 'module-b/erp-b-web/src/main/resources/_vfs');
  const vfsMd = path.join(source, 'module-master-data/erp-md-web/src/main/resources/_vfs');
  fs.mkdirSync(path.join(vfsA, 'erp/a/pages/Foo'), { recursive: true });
  fs.mkdirSync(path.join(vfsB, 'erp/b/pages/Bar'), { recursive: true });
  fs.mkdirSync(path.join(vfsMd, 'erp/md/pages/Baz'), { recursive: true });
  fs.writeFileSync(path.join(vfsA, 'erp/a/pages/Foo/main.page.yaml'), 'type: page\n');
  fs.writeFileSync(path.join(vfsA, 'erp/a/pages/Foo/main.flux.yaml'), 'type: page\n');
  fs.writeFileSync(path.join(vfsB, 'erp/b/pages/Bar/main.page.yaml'), 'type: page\n');
  fs.writeFileSync(path.join(vfsMd, 'erp/md/pages/Baz/main.page.yaml'), 'type: page\n');

  fs.writeFileSync(
    path.join(capture, 'sitemap-summary.json'),
    JSON.stringify({
      nodeCount: 5,
      pageResourceCount: 4,
      fluxPageResourceCount: 4,
      resources: [
        { id: 'p1', url: '/erp/a/pages/Foo/main.page.yaml', modulePath: 'erp/a' },
        { id: 'p2', url: '/erp/b/pages/Bar/main.page.yaml', modulePath: 'erp/b' },
        { id: 'p4', url: '/erp/md/pages/Baz/main.page.yaml', modulePath: 'erp/md' },
        { id: 'p3', url: '/nop/auth/pages/NopAuthUser/main.page.yaml', modulePath: 'nop/auth' }
      ]
    })
  );
  fs.mkdirSync(path.join(capture, 'pages/erp/b/pages/Bar'), { recursive: true });
  fs.mkdirSync(path.join(capture, 'pages/erp/md/pages/Baz'), { recursive: true });
  fs.writeFileSync(
    path.join(capture, 'pages/erp/b/pages/Bar/main.page.json'),
    JSON.stringify({ type: 'page', title: 'Hello', body: { label: 'Resolved' } })
  );
  fs.writeFileSync(
    path.join(capture, 'pages/erp/b/pages/Bar/main.page.source.json'),
    JSON.stringify({ type: 'page', title: '@i18n:hello', body: { label: 'Source' }, extra: 'only-source' })
  );
  fs.writeFileSync(
    path.join(capture, 'pages/erp/md/pages/Baz/main.page.json'),
    JSON.stringify({ type: 'page', title: 'Same' })
  );
  fs.writeFileSync(
    path.join(capture, 'pages/erp/md/pages/Baz/main.page.source.json'),
    JSON.stringify({ type: 'page', title: 'Same' })
  );
  fs.writeFileSync(
    path.join(capture, 'sitemap.json'),
    JSON.stringify({
      displayName: 'Test Site',
      children: [
        {
          id: 'group',
          component: 'layout',
          children: [
            { id: 'p1', url: '/erp/a/pages/Foo/main.page.yaml', roles: ['admin', 'user'], permissions: [] },
            { id: 'p2', url: '/erp/b/pages/Bar/main.page.yaml', roles: ['admin'], permissions: [] },
            { id: 'p4', url: '/erp/md/pages/Baz/main.page.yaml', roles: [], permissions: [] },
            { id: 'p3', url: '/nop/auth/pages/NopAuthUser/main.page.yaml', roles: ['admin'], permissions: [] }
          ]
        }
      ]
    })
  );
  fs.writeFileSync(
    path.join(capture, 'manifest.json'),
    JSON.stringify({
      pages: { failed: 0, sourceFailed: 1 },
      files: [
        {
          url: '/erp/a/pages/Foo/main.page.yaml',
          sourceStatus: 'failed',
          sourceError: 'nop.err.core.json.duplicate-key'
        },
        {
          url: '/erp/b/pages/Bar/main.page.yaml',
          file: 'pages/erp/b/pages/Bar/main.page.json',
          sourceFile: 'pages/erp/b/pages/Bar/main.page.source.json',
          sourceStatus: 'ok'
        },
        {
          url: '/erp/md/pages/Baz/main.page.yaml',
          file: 'pages/erp/md/pages/Baz/main.page.json',
          sourceFile: 'pages/erp/md/pages/Baz/main.page.source.json',
          sourceStatus: 'ok'
        },
        { url: '/nop/auth/pages/NopAuthUser/main.page.yaml', sourceStatus: 'ok' }
      ]
    })
  );
  fs.writeFileSync(
    path.join(model, 'indexes.json'),
    JSON.stringify({
      bizObjToEntity: { Foo: 'app.a.dao.entity.Foo', Bar: 'app.a.dao.entity.Bar' },
      entityToModule: { 'app.a.dao.entity.Foo': 'a', 'app.a.dao.entity.Bar': 'a' }
    })
  );
  // Baz lives in module-master-data but its menu is erp/md: the alias md->master-data must absorb it.
  const modelIndex = JSON.parse(fs.readFileSync(path.join(model, 'indexes.json'), 'utf8'));
  modelIndex.bizObjToEntity.Baz = 'app.md.dao.entity.Baz';
  modelIndex.entityToModule['app.md.dao.entity.Baz'] = 'master-data';
  fs.writeFileSync(path.join(model, 'indexes.json'), JSON.stringify(modelIndex));
  fs.writeFileSync(
    path.join(orm, 'a.json'),
    JSON.stringify({
      module: 'a',
      entities: [
        { name: 'app.a.dao.entity.Foo', tableName: 'a_foo' },
        { name: 'app.a.dao.entity.Bar', tableName: 'a_bar' },
        { name: 'app.md.dao.entity.Baz', tableName: 'md_baz' }
      ]
    })
  );
  return { root, capture, source, model, orm };
}

test('pageNameOf reads the segment after /pages/', () => {
  assert.equal(pageNameOf('/erp/md/pages/ErpMdMaterial/main.page.yaml'), 'ErpMdMaterial');
  assert.equal(pageNameOf('/erp/fin/pages/dashboard/main.page.yaml'), 'dashboard');
  assert.equal(pageNameOf('/not-a-page'), null);
});

test('collectVfsRoots finds _vfs roots and skips target trees', () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.source, 'module-a/target/_vfs'), { recursive: true });
  const roots = collectVfsRoots(f.source);
  assert.equal(roots.length, 3);
  assert.ok(roots.every((root) => !root.includes('/target/')));
});

test('analyzeCapture cross-references source, model, ORM and page-source failures', () => {
  const f = fixture();
  const report = analyzeCapture({
    captureDir: f.capture,
    sourceRoot: f.source,
    modelDir: f.model,
    ormDir: f.orm
  });

  assert.equal(report.source.appPages, 3);
  assert.equal(report.source.platformPages, 1);
  assert.equal(report.source.resolved, 3);
  assert.equal(report.source.fluxTwinPages, 1);
  assert.equal(report.model.mapped, 3);
  assert.equal(report.model.unmapped, 1);
  assert.equal(report.orm.mappedPages, 3);
  assert.equal(report.model.moduleAliases.md, 'master-data');
  assert.equal(report.model.moduleMismatches.length, 1);
  assert.equal(report.model.moduleMismatches[0].pageName, 'Bar');
  assert.equal(report.model.moduleMismatches[0].urlModule, 'b');
  assert.equal(report.model.moduleMismatches[0].entityModule, 'a');
  assert.equal(report.pageSourceFailures.length, 1);
  assert.equal(report.pageSourceFailures[0].url, '/erp/a/pages/Foo/main.page.yaml');
  assert.equal(report.pageSourceFailures[0].sourceFiles.length, 1);
  assert.match(report.pageSourceFailures[0].sourceFallback, /_vfs\/erp\/a\/pages\/Foo\/main\.page\.yaml$/);

  assert.equal(report.roleExposure.available, true);
  assert.equal(report.roleExposure.pageResources, 4);
  assert.equal(report.roleExposure.roleCount, 2);
  assert.equal(report.roleExposure.roles.admin, 3);
  assert.equal(report.roleExposure.roles.user, 1);
  assert.equal(report.roleExposure.pagesWithNoRoles, 1);
  assert.equal(report.roleExposure.devProfileMayDisableAuth, true);
  assert.match(report.roleExposure.devProfileWarning, /dev\/test profile artifact/);

  assert.equal(report.i18n.pagesCompared, 2);
  assert.equal(report.i18n.totals.sourceOnly, 1);
  assert.equal(report.i18n.totals.changed, 2);
  assert.equal(report.i18n.totals.resolvedOnly, 0);
  const barDelta = report.i18n.pages.find((p) => p.url.includes('/Bar/'));
  assert.deepEqual(
    { sourceOnly: barDelta.sourceOnly, resolvedOnly: barDelta.resolvedOnly, changed: barDelta.changed },
    { sourceOnly: 1, resolvedOnly: 0, changed: 2 }
  );

  const foo = report.pages.find((p) => p.pageName === 'Foo');
  assert.equal(foo.ormTable, 'a_foo');
  assert.equal(foo.fluxTwin, true);

  const markdown = renderMarkdown(report);
  assert.match(markdown, /## Module mismatches/);
  assert.match(markdown, /## Page-source failures/);
  assert.match(markdown, /nop\.err\.core\.json\.duplicate-key/);
  assert.match(markdown, /## Role exposure/);
  assert.match(markdown, /devProfileMayDisableAuth/);
  assert.match(markdown, /## i18n delta/);
});

test('flattenLeaves and i18nDelta compare literal paths only', () => {
  const leaves = flattenLeaves({ a: [1, { b: 'x' }], c: null });
  assert.deepEqual(
    [...leaves.keys()].sort(),
    ['$.a[0]', '$.a[1].b', '$.c']
  );
  const delta = i18nDelta({ title: 'Hello', body: { x: 1 } }, { title: '@i18n:hello', body: { x: 2 }, gone: true });
  assert.deepEqual(delta, { sourceKeys: 3, resolvedKeys: 2, sourceOnly: 1, resolvedOnly: 0, changed: 2 });
});

test('buildRoleExposure deduplicates the children/resources forest', () => {
  const page = { id: 'p', url: '/a.page.yaml', roles: ['admin'], permissions: [] };
  const sitemap = { children: [{ id: 'g', children: [page] }], resources: [{ id: 'g', children: [page] }] };
  const exposure = buildRoleExposure(sitemap);
  assert.equal(exposure.pageResources, 1);
  assert.equal(exposure.roles.admin, 1);
});

test('parseArgs accepts kebab options and rejects positionals', () => {
  assert.deepEqual(parseArgs(['--capture', 'a', '--source-root=b', '--json-only']), {
    capture: 'a',
    sourceRoot: 'b',
    jsonOnly: true
  });
  assert.throws(() => parseArgs(['positional']), /unexpected argument/);
});
