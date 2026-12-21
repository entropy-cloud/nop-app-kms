import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseLayoutTokens, resolveExtends, mergeTrees, collectFiles, buildPackage, bizObjOf, IngestError } from '../ingest-model.mjs';
import { parseXmlLoose } from '../xml-loose.mjs';

test('mk5b manifest face: model-package-v1 + packageKind model + chunkEstimate, version 1.2.0', () => {
  const rootDir = tmp();
  const d = path.join(rootDir, 'module-t/erp-t-meta/src/main/resources/_vfs/erp/t/model/T');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, '_T.xmeta'), META_BASE);
  const pkg = buildPackage(collectFiles(rootDir), rootDir, 't');
  const { manifest, indexes } = pkg;
  assert.equal(manifest.tool.version, '1.2.0');
  assert.equal(manifest.pipeline, 'model-package-v1');
  assert.equal(manifest.packageKind, 'model');
  assert.equal(manifest.chunkEstimate, Object.keys(indexes.entityArtifacts).length);
  assert.deepEqual(
    Object.keys(manifest),
    ['tool', 'inputRoot', 'ingestedAt', 'totals', 'diagnostics', 'files', 'layerByFile', 'pipeline', 'packageKind', 'chunkEstimate'],
  );
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'im-test-'));

test('layout token parsing: fields, labels with spaces, group markers, readonly markers, spans', () => {
  const text = `
==========>baseInfo[基本信息]======
 code[单号] orgId[业务组织] sourceEdiDocId[来源 EDI 文档]
==========^audit[审计]======
 @docStatus[单据状态] remark[备注](2)
`;
  const { fields, groups } = parseLayoutTokens(text, 'f.xml', 'TOrder');
  const names = fields.map((f) => f.name);
  assert.deepEqual(names, ['code', 'orgId', 'sourceEdiDocId', 'docStatus', 'remark']);
  // label containing a space is parsed atomically — no 'EDI'/'文档]' junk tokens
  assert.equal(fields[2].label, '来源 EDI 文档');
  assert.deepEqual(groups.map((g) => [g.id, g.kind]), [['baseInfo', 'open'], ['audit', 'close']]);
  assert.equal(fields[0].group, 'baseInfo');
  assert.equal(fields[3].group, 'audit');
  assert.equal(fields[3].readonlyMarker, true);
  assert.equal(fields[4].span, 2);
  // group markers never appear as fields
  assert.ok(!names.some((n) => n.includes('==') || n === 'EDI'));
});

const META_BASE = `<?xml version="1.0" encoding="UTF-8" ?>
<meta xmlns:x="/nop/schema/xdsl.xdef" displayName="T">
  <entityName>t.dao.entity.T</entityName>
  <props>
    <prop name="id" displayName="ID" propId="1" mandatory="true" updatable="false"><schema type="java.lang.String"/></prop>
    <prop name="code" displayName="旧编码" propId="2"><schema type="java.lang.String"/></prop>
    <prop name="dropMe" displayName="待删" propId="3"><schema type="java.lang.String"/></prop>
  </props>
</meta>`;
const META_OVR = `<?xml version="1.0" encoding="UTF-8" ?>
<meta xmlns:x="/nop/schema/xdsl.xdef" x:extends="_T.xmeta">
  <props>
    <prop name="code" displayName="新编码" x:override="replace"><schema type="java.lang.String"/></prop>
    <prop name="dropMe" x:override="remove"/>
    <prop name="added" displayName="新增" propId="4"><schema type="java.lang.Integer"/></prop>
    <prop name="id" displayName="ID2"/>
  </props>
</meta>`;

test('x:extends layer merge: override-wins, replace, remove, attr-merge, layers provenance', () => {
  const cache = new Map([['t/_T.xmeta', { root: parseXmlLoose(META_BASE) }]]);
  const { root } = resolveExtends('t/T.xmeta', META_OVR, cache, [], 'override');
  // normalize through buildPackage instead
  const rootDir = tmp();
  const d = path.join(rootDir, 'module-t/erp-t-meta/src/main/resources/_vfs/erp/t/model/T');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, '_T.xmeta'), META_BASE);
  fs.writeFileSync(path.join(d, 'T.xmeta'), META_OVR);
  const pkg = buildPackage(collectFiles(rootDir), rootDir, 't');
  const meta = pkg.modules.t.meta.T;
  const byName = Object.fromEntries(meta.fields.map((f) => [f.name, f]));
  assert.deepEqual(Object.keys(byName).sort(), ['added', 'code', 'id']);
  assert.equal(byName.dropMe, undefined, 'x:override=remove drops the prop');
  assert.equal(byName.code.displayName, '新编码', 'replace swaps the node wholesale');
  assert.equal(byName.code.type, 'java.lang.String');
  assert.equal(byName.id.displayName, 'ID2', 'default merge: override attr wins');
  assert.equal(byName.id.updatable, false, 'default merge: base attrs retained');
  assert.equal(byName.added.displayName, '新增', 'override-only prop added');
  assert.equal(meta.entityName, 't.dao.entity.T');
  assert.ok(byName.code.source.layer.includes('override'));
});

test('bizObjOf collapses base and override file names to one entity key', () => {
  assert.equal(bizObjOf('a/_ErpX.xmeta', '.xmeta'), 'ErpX');
  assert.equal(bizObjOf('a/ErpX.xmeta', '.xmeta'), 'ErpX');
  assert.equal(bizObjOf('p/_gen/_ErpX.view.xml', '.view.xml'), 'ErpX');
});

test('unresolvable x:extends and malformed XML throw IngestError with file location', () => {
  const cache = new Map();
  assert.throws(() => resolveExtends('t/T.xmeta', META_OVR, cache, [], 'override'), IngestError);
  assert.throws(() => resolveExtends('t/B.xmeta', '<meta><props></meta', cache, [], 'base'), IngestError);
});

test('unsupported x:override value is a diagnostic, merge still applied as default', () => {
  const base = `<?xml version="1.0" encoding="UTF-8" ?><view bizObjName="T"><grids><grid id="list"><cols><col id="a"/></cols></grid></grids></view>`;
  const ovr = `<?xml version="1.0" encoding="UTF-8" ?><view xmlns:x="/nop/schema/xdsl.xdef" x:extends="_gen/_T.view.xml"><grids><grid id="list"><cols x:override="frobnicate"><col id="b"/></cols></grid></grids></view>`;
  const rootDir = tmp();
  const d = path.join(rootDir, 'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/T/_gen');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, '_T.view.xml'), base);
  fs.writeFileSync(path.join(rootDir, 'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/T/T.view.xml'), ovr);
  const diagnostics = [];
  const cache = new Map([
    ['module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/T/_gen/_T.view.xml', { root: parseXmlLoose(base) }],
  ]);
  resolveExtends('module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/T/T.view.xml', ovr, cache, diagnostics, 'override');
  assert.ok(diagnostics.some((x) => x.code === 'unsupported-x-override' && x.value === 'frobnicate'));
});

// ---- mk5c: grid col `custom` capture + x:prototype resolution (additive, 1.2.0) ----

const VIEW_BASE_PROTO = `<?xml version="1.0" encoding="UTF-8" ?>
<view xmlns:x="/nop/schema/xdsl.xdef" bizObjName="T">
  <grids>
    <grid id="list"><cols><col id="a" custom="true"/><col id="b"/></cols></grid>
  </grids>
  <forms>
    <form id="edit"><layout>code[单号] total[合计]</layout><cells><cell id="code" custom="true"/></cells></form>
    <form id="add" x:prototype="edit"/>
    <form id="addOwn"><layout>code[单号]</layout></form>
    <form id="addDangling" x:prototype="missing"/>
    <form id="protoAbstract" x:abstract="true"><layout>x[别动我]</layout></form>
    <form id="addAbstract" x:prototype="protoAbstract"/>
  </forms>
</view>`;

function ingestViewFixture(rootDir, viewText) {
  const d = path.join(rootDir, 'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/T/_gen');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, '_T.view.xml'), viewText);
  return buildPackage(collectFiles(rootDir), rootDir, 't');
}

test('mk5c: col custom attribute passes through; x:prototype projects sibling fields; own layout wins', () => {
  const rootDir = tmp();
  const pkg = ingestViewFixture(rootDir, VIEW_BASE_PROTO);
  const view = pkg.modules.t.view.T;
  const cols = view.grids[0].cols;
  assert.equal(cols[0].custom, 'true');
  assert.equal(cols[1].custom, undefined);
  assert.equal(view.forms.find((f) => f.id === 'edit').fields.find((f) => f.name === 'code').custom, 'true', 'form <cells><cell custom="true"> marks the layout field');
  assert.equal(view.forms.find((f) => f.id === 'edit').fields.find((f) => f.name === 'total').custom, undefined);
  const add = view.forms.find((f) => f.id === 'add');
  assert.equal(add.declaredPrototype, 'edit');
  assert.equal(add.prototype, 'edit', 'empty-own-layout add form projects the sibling edit form');
  assert.deepEqual(add.fields.map((f) => f.name), ['code', 'total']);
  assert.ok(add.fields.every((f) => f.source.layer === 'prototype:edit'), 'projected fields carry prototype:<id> layer');
  const addOwn = view.forms.find((f) => f.id === 'addOwn');
  assert.equal(addOwn.prototype, undefined, 'non-empty own layout is never projected');
  assert.equal(addOwn.fields.length, 1);
  assert.ok(pkg.manifest.diagnostics.some((x) => x.code === 'unresolvable-form-prototype' && x.form === 'addDangling' && x.prototype === 'missing'), 'dangling prototype is a diagnostic, not an error');
  const addAbstract = view.forms.find((f) => f.id === 'addAbstract');
  assert.equal(addAbstract.prototype, undefined, 'abstract prototypes are declaration-only (no projection)');
});
