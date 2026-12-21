import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseOrmModule, validateCrossRefs, buildPackage, unresolvedDictRefs, scanVfsDicts, PLATFORM_NS_ALLOWLIST, TOOL } from '../ingest-orm.mjs';

test('mk5b manifest face: model-package-v1 + packageKind orm + chunkEstimate, version 1.2.0', () => {
  assert.equal(TOOL.version, '1.2.0');
  const m = parseOrmModule('x', relFile, FIX);
  const { manifest } = buildPackage([m], '/tmp/in', 't');
  assert.equal(manifest.pipeline, 'model-package-v1');
  assert.equal(manifest.packageKind, 'orm');
  assert.equal(manifest.chunkEstimate, manifest.totals.entities);
  // additive fields ride at the tail of the construction order; existing keys unchanged
  assert.deepEqual(
    Object.keys(manifest),
    ['tool', 'input', 'ingestedAt', 'files', 'totals', 'pipeline', 'packageKind', 'chunkEstimate'],
  );
});

const FIX = `<?xml version="1.0" encoding="UTF-8" ?>
<orm ext:appName="t-app" ext:entityPackageName="t.dao.entity" ext:dialect="mysql">
  <dicts>
    <dict name="t-app/kind" label="Kind" valueType="string" i18n-en:label="Kind">
      <option code="A" label="甲" value="A" i18n-en:label="A"/>
    </dict>
  </dicts>
  <entities>
    <entity name="t.dao.entity.TOrder" tableName="t_order" displayName="Order" createTimeProp="createTime" versionProp="version">
      <columns>
        <column name="id" stdSqlType="BIGINT" primary="true" mandatory="true" code="ID" propId="1" tagSet="seq-default"/>
        <column name="kind" stdSqlType="VARCHAR" precision="20" ext:dict="t-app/kind" code="KIND" propId="2"/>
        <column name="postedBy" stdDomain="userId" stdSqlType="VARCHAR" ui:show="R" code="POSTED_BY" propId="3"/>
        <column name="total" stdSqlType="DECIMAL" precision="20" scale="4" defaultValue="0" code="TOTAL" propId="4"/>
      </columns>
      <relations>
        <to-one name="partner" refEntityName="t.dao.entity.TPartner" tagSet="pub"><join><on leftProp="partnerId" rightProp="id"/></join></to-one>
        <to-many name="lines" refEntityName="t.dao.entity.TLine" tagSet="pub"><join><on leftProp="id" rightProp="orderId"/></join></to-many>
      </relations>
    </entity>
    <entity name="t.dao.entity.TPartner" tableName="t_partner" displayName="Partner">
      <columns><column name="id" stdSqlType="BIGINT" primary="true" mandatory="true" code="ID" propId="1"/></columns>
      <relations/>
    </entity>
    <entity name="t.dao.entity.TLine" tableName="t_line" displayName="Line">
      <columns><column name="id" stdSqlType="BIGINT" primary="true" mandatory="true" code="ID" propId="1"/></columns>
      <relations/>
    </entity>
  </entities>
</orm>`;

const relFile = 'module-t/model/app-erp-t.orm.xml';

// ---- mk5d: VFS dict inventory + resolution ----
const writeVfs = (base, rel, body = 'options: []\n') => {
  const abs = path.join(base, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
  return abs;
};
const danglingOf = (xml, vfs, opts = {}) => {
  const m = parseOrmModule('x', relFile, xml);
  return unresolvedDictRefs([m], new Set(vfs), opts);
};

test('mk5d scanVfsDicts: app scope module-* + src/main/resources filter, sorted, target/_dump excluded', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-orm-vfs-'));
  const meta = writeVfs(root, 'module-b/erp-b-meta/src/main/resources/_vfs/dict/erp-b/status.dict.yaml');
  const common = writeVfs(root, 'module-common-service/src/main/resources/_vfs/dict/erp/doc-status.dict.yaml');
  writeVfs(root, 'module-b/erp-b-dao/target/classes/_vfs/dict/erp-b/status.dict.yaml'); // build copy
  writeVfs(root, 'module-b/_dump/src/main/resources/_vfs/dict/erp-b/dump.dict.yaml');
  writeVfs(root, 'docs/src/main/resources/_vfs/dict/docs/nope.dict.yaml'); // non-module top level
  const res = scanVfsDicts(root, { scope: 'app' });
  assert.deepEqual(res.dicts.map((d) => d.name), ['erp-b/status', 'erp/doc-status']); // sorted by abs path
  assert.deepEqual(res.dicts.map((d) => d.file), [meta, common].sort());
  assert.ok(res.dicts.every((d) => d.source === 'app-vfs' && d.sha256.length === 64));
  assert.equal(res.conflicts.length, 0);
  const plat = scanVfsDicts(root, { scope: 'platform' });
  assert.equal(plat.dicts.length, 3); // platform scope has no module-* restriction (target/_dump still excluded)
  assert.ok(plat.dicts.every((d) => d.source === 'platform-vfs'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('mk5d duplicate vfs dict name: non-fatal conflict diagnostic', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-orm-vfs-'));
  writeVfs(root, 'module-a/erp-a-meta/src/main/resources/_vfs/dict/erp-a/kind.dict.yaml');
  writeVfs(root, 'module-a/erp-a-app/src/main/resources/_vfs/dict/erp-a/kind.dict.yaml');
  const res = scanVfsDicts(root, { scope: 'app' });
  assert.equal(res.conflicts.length, 1);
  assert.equal(res.conflicts[0].name, 'erp-a/kind');
  assert.equal(res.conflicts[0].files.length, 2);
  fs.rmSync(root, { recursive: true, force: true });
});

test('mk5d unresolvedDictRefs: defined set = orm dicts + vfs names + fallback allowlist namespaces', () => {
  const xml = `<orm><dicts><dict name="t-app/kind" valueType="string"><option code="A" label="A" value="A"/></dict></dicts><entities><entity name="a.A" tableName="a"><columns><column name="id" stdSqlType="BIGINT" primary="true"/><column name="a" stdSqlType="VARCHAR" ext:dict="t-app/kind"/><column name="b" stdSqlType="VARCHAR" ext:dict="erp-b/status"/><column name="c" stdSqlType="VARCHAR" ext:dict="wf/foo"/><column name="d" stdSqlType="VARCHAR" ext:dict="nope/bar"/></columns></entity></entities></orm>`;
  // defined = orm t-app/kind + app-vfs erp-b/status; scanned platform (no allowlist): wf/foo dangling
  let refs = danglingOf(xml, ['erp-b/status'], { allowNamespaces: [] });
  assert.deepEqual(refs.map((r) => r.dict).sort(), ['nope/bar', 'wf/foo']);
  // fallback mode: allowlist ns wf resolves by platform ns trust, nope stays dangling
  refs = danglingOf(xml, ['erp-b/status'], { allowNamespaces: PLATFORM_NS_ALLOWLIST });
  assert.deepEqual(refs.map((r) => r.dict), ['nope/bar']);
  // no vfs names at all: erp-b/status also dangles
  refs = danglingOf(xml, [], { allowNamespaces: PLATFORM_NS_ALLOWLIST });
  assert.deepEqual(refs.map((r) => r.dict).sort(), ['erp-b/status', 'nope/bar']);
});

test('mk5d platform scope: symlinked checkout root resolves (statSync follows symlinks)', () => {
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-orm-plat-'));
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-orm-link-')), 'nop-entropy');
  fs.symlinkSync(real, link, 'dir');
  writeVfs(real, 'nop-wf/nop-wf-meta/src/main/resources/_vfs/dict/wf/approve-status.dict.yaml');
  const res = scanVfsDicts(link, { scope: 'platform' }); // link is a symlink dir
  assert.equal(res.dicts.length, 1);
  assert.equal(res.dicts[0].name, 'wf/approve-status');
  assert.equal(res.dicts[0].source, 'platform-vfs');
  fs.rmSync(real, { recursive: true, force: true });
  fs.rmSync(path.dirname(link), { recursive: true, force: true });
});

test('normalizes entities, fields, dicts, relations', () => {
  const m = parseOrmModule('x', relFile, FIX);
  assert.equal(m.module, 't');
  assert.equal(m.props.appName, 't-app');
  assert.equal(m.entities.length, 3);
  assert.equal(m.dicts.length, 1);
  assert.equal(m.dicts[0].options[0].code, 'A');
  assert.equal(m.dicts[0].options[0].i18n['en:label'], 'A');

  const order = m.entities[0];
  assert.equal(order.tableName, 't_order');
  assert.equal(order.primaryKey, 'id');
  assert.equal(order.auditProps.createTimeProp, 'createTime');
  const kind = order.fields.find((f) => f.name === 'kind');
  assert.equal(kind.dict, 't-app/kind');
  assert.equal(kind.precision, '20');
  assert.equal(kind.source.field, 'kind');
  assert.equal(kind.source.file, relFile);
  const postedBy = order.fields.find((f) => f.name === 'postedBy');
  assert.equal(postedBy.stdDomain, 'userId');
  assert.equal(postedBy.uiShow, 'R');
  const total = order.fields.find((f) => f.name === 'total');
  assert.equal(total.defaultValue, '0');
  assert.equal(total.scale, '4');

  const partner = order.relations.find((r) => r.name === 'partner');
  assert.equal(partner.kind, 'to-one');
  assert.equal(partner.fk, false); // partnerId is not a declared column → non-FK I*Biz-style ref
  assert.equal(partner.join[0].left, 'partnerId');
  const lines = order.relations.find((r) => r.name === 'lines');
  assert.equal(lines.kind, 'to-many');
  assert.equal(lines.fk, false);
});

test('fault injection: malformed xml, missing dict, duplicate entity, bad pk, mandatory without type', () => {
  const cases = [
    ['<orm><entities><entity', /XML parse error/],
    [`<orm><entities><entity name="T1" tableName="a"><columns><column name="id" stdSqlType="BIGINT" primary="true"/></columns></entity><entity name="T1" tableName="b"><columns><column name="id" stdSqlType="BIGINT" primary="true"/></columns></entity></entities></orm>`, /duplicate entity/],
    [`<orm><entities><entity name="T1" tableName="a"><columns><column name="id" stdSqlType="BIGINT"/></columns></entity></entities></orm>`, /primary="true" columns, expected exactly 1/],
    [`<orm><entities><entity name="T1" tableName="a"><columns><column name="id" stdSqlType="BIGINT" primary="true"/><column name="q" mandatory="true"/></columns></entity></entities></orm>`, /neither stdSqlType nor stdDomain/],
  ];
  for (const [xml, re] of cases) {
    assert.throws(() => parseOrmModule('x', relFile, xml), re, xml.slice(0, 40));
  }
  // missing dict target is a recorded diagnostic, not fatal (live data has genuinely dangling refs)
  const dm = parseOrmModule('x', relFile, `<orm><entities><entity name="t.dao.entity.TA" tableName="a"><columns><column name="id" stdSqlType="BIGINT" primary="true"/><column name="k" stdSqlType="VARCHAR" ext:dict="t-app/absent"/></columns></entity></entities></orm>`);
  assert.equal(dm.danglingDictRefs.length, 1);
  assert.equal(dm.danglingDictRefs[0].dict, 't-app/absent');
});

test('cross-ref validation catches unknown entity', () => {
  const a = parseOrmModule('x', 'module-a/model/a.orm.xml', `<orm><entities><entity name="a.A" tableName="a"><columns><column name="id" stdSqlType="BIGINT" primary="true"/></columns><relations><to-one name="g" refEntityName="b.B"><join><on leftProp="id" rightProp="id"/></join></to-one></relations></entity></entities></orm>`);
  const errs = validateCrossRefs([a]);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /unknown entity <b\.B>/);
});

test('buildPackage: manifest totals, indexes, audit, gaps carry back-links', () => {
  const m = parseOrmModule('x', relFile, FIX);
  m.sha256 = 'deadbeef';
  const { manifest, indexes, audit, gaps } = buildPackage([m], '/fake-input', '2026-12-20T00:00:00.000Z');
  assert.equal(manifest.tool.version, TOOL.version);
  assert.equal(manifest.totals.entities, 3);
  assert.equal(manifest.totals.fields, 6);
  assert.equal(manifest.totals.relations, 2);
  assert.equal(manifest.files[0].sha256 ? false : true, true);
  assert.equal(indexes.entityToModule['t.dao.entity.TOrder'], 't');
  assert.deepEqual(indexes.fieldNames['id'].sort(), ['t:t.dao.entity.TLine', 't:t.dao.entity.TOrder', 't:t.dao.entity.TPartner']);
  assert.equal(indexes.dictToFields['t-app/kind'][0], 't:t.dao.entity.TOrder.kind');
  assert.equal(indexes.relations.length, 2);
  assert.equal(audit.entityInventory.modulesIngested, 1);
  assert.equal(audit.tenantAudit.tenantColumns, 0);
  assert.ok(gaps.some((g) => g.knownAxis && g.id === 'GAP-axis-acctSchemaId'));
  const relBacklink = indexes.relations[0].source;
  assert.equal(relBacklink.file, relFile);
  assert.equal(relBacklink.entity, 't.dao.entity.TOrder');
});

test('buildPackage: entityModules records every redeclaring module (entityToModule stays last-writer)', () => {
  const a = parseOrmModule('t', relFile, FIX); a.sha256 = 'a';
  const b = parseOrmModule('u', 'module-u/model/app-erp-u.orm.xml', FIX); b.sha256 = 'b';
  const { indexes } = buildPackage([a, b], '/fake-input', '2026-12-20T00:00:00.000Z');
  assert.deepEqual(indexes.entityModules['t.dao.entity.TOrder'], ['t', 'u']);
  assert.equal(indexes.entityToModule['t.dao.entity.TOrder'], 'u', 'legacy field keeps last-writer semantics');
});
