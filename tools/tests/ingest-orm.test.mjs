import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOrmModule, validateCrossRefs, buildPackage, TOOL } from '../ingest-orm.mjs';

test('mk5b manifest face: model-package-v1 + packageKind orm + chunkEstimate, version 1.1.0', () => {
  assert.equal(TOOL.version, '1.1.0');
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
