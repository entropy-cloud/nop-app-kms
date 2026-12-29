// orm-model-rules.test.mjs — check-orm-model-rules 的判定面测试。
// fixture 为合成 orm.xml（tmp 直扫，与真实数据面同构：module-*/model/*.orm.xml + deploy/sql），
// 每簇违规 ≥1 + 合规样本 + 单据头四字段样本；真实 erp 语料验收由 CLI 对 --repo 只读首跑。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadOrmDataPlane, runModelRules, isMoneyColumn, parseOrmModuleFile } from '../check-orm-model-rules.mjs';
import { exitCode } from '../fsm-lib/report.mjs';

// 合规单据头：orgId/businessDate/posted/currencyId + DECIMAL 金额 + 带约束 unique-key + 方案 A
const GOOD_DOC = `
  <entity className="app.erp.fix.dao.entity.ErpFixOrder" name="app.erp.fix.dao.entity.ErpFixOrder"
          tableName="erp_fix_order" tagSet="gid,erp.fix" registerShortName="true"
          useLogicalDelete="true" deleteFlagProp="delVersion" deleteVersionProp="delVersion">
    <columns>
      <column name="id" stdSqlType="BIGINT" primary="true" stdDataType="string"/>
      <column name="orgId" stdSqlType="BIGINT" stdDataType="string"/>
      <column name="businessDate" stdSqlType="DATE" mandatory="true"/>
      <column name="posted" stdSqlType="BOOLEAN" stdDataType="boolean" defaultValue="false"/>
      <column name="currencyId" stdSqlType="BIGINT" stdDataType="string"/>
      <column name="amount" domain="amount" stdSqlType="DECIMAL" precision="18" scale="2"/>
      <column name="quantity" stdSqlType="DECIMAL" domain="quantity" precision="20" scale="4"/>
      <column name="delVersion" stdSqlType="BIGINT" stdDataType="long" mandatory="true" defaultValue="0"/>
    </columns>
    <unique-keys>
      <unique-key name="UK_FIX_ORDER_CODE_ORG" constraint="UK_FIX_ORDER_CODE_ORG" columns="code,orgId"/>
    </unique-keys>
    <indexes>
      <index name="IDX_FIX_ORDER_ORG_DATE" unique="false"><column name="orgId"/></index>
    </indexes>
  </entity>`;

// 违规桩实体（簇 4/5）：notGenCode 但缺 biz:moduleId
const BAD_STUB = `
  <entity className="app.erp.fix.dao.entity.ErpFixRef" name="app.erp.fix.dao.entity.ErpFixRef"
          tableName="erp_fix_missing_source" notGenCode="true">
    <columns>
      <column name="id" stdSqlType="BIGINT" primary="true" stdDataType="string"/>
    </columns>
  </entity>`;

// 违规聚合实体（簇 1/2/3/7/8）：FLOAT 金额、unique-key 无 constraint、方案 A 缺列、
// 有 businessDate 缺 posted/currency、index 名不符 IDX_
const BAD_MISC = `
  <entity className="app.erp.fix.dao.entity.ErpFixLedger" name="app.erp.fix.dao.entity.ErpFixLedger"
          tableName="erp_fix_ledger" useLogicalDelete="true" deleteFlagProp="delFlag" deleteVersionProp="delFlag">
    <columns>
      <column name="id" stdSqlType="BIGINT" primary="true" stdDataType="string"/>
      <column name="businessDate" stdSqlType="DATE"/>
      <column name="totalAmount" stdSqlType="FLOAT" stdDataType="double"/>
      <column name="taxRate" stdSqlType="VARCHAR" domain="taxRate"/>
      <column name="totalQty" stdSqlType="BIGINT" stdDataType="long"/>
      <column name="onTimeRate" stdSqlType="VARCHAR"/>
      <column name="vatRate" stdSqlType="VARCHAR"/>
      <column name="exchangeRate" stdSqlType="DECIMAL" precision="20" scale="8"/>
      <column name="fxRate" domain="fxrate"/>
    </columns>
    <unique-keys>
      <unique-key name="UK_FIX_LEDGER_CODE" columns="code"/>
      <unique-key name="lowercase_name" columns="code"/>
    </unique-keys>
    <indexes>
      <index name="idx_bad" unique="false"><column name="id"/></index>
    </indexes>
    <relations>
      <to-one name="badRef" refEntityName="app.erp.other.dao.entity.X" notGenCode="true"><join><on leftProp="xId" rightProp="id"/></join></to-one>
    </relations>
  </entity>`;

// 合规桩：notGenCode + biz:moduleId + tableName 指向本仓库另一模块（唯一归属）——放进 FIX_ORM 的 entities 里。
const GOOD_STUB = `
  <entity className="app.erp.fix.dao.entity.ErpFixStubOfOther" name="app.erp.fix.dao.entity.ErpFixStubOfOther"
          tableName="erp_other_thing" notGenCode="true" biz:moduleId="erp/oth">
    <columns><column name="id" stdSqlType="BIGINT" primary="true" stdDataType="string"/></columns>
  </entity>`;

// module-other 语料：合规桩指向的源表实体（tableName 归属 other，非桩所在模块）
const GOOD_STUB_ORM = `<?xml version="1.0" encoding="utf-8"?>
<orm>
  <entities>
    <entity className="app.erp.other.dao.entity.ErpOtherSource" name="app.erp.other.dao.entity.ErpOtherSource"
            tableName="erp_other_thing">
      <columns><column name="id" stdSqlType="BIGINT" primary="true" stdDataType="string"/></columns>
    </entity>
  </entities>
</orm>`;

const FIX_ORM = `<?xml version="1.0" encoding="utf-8"?>
<orm xmlns:x="x_def/orm">
  <domains>
    <domain name="amount" stdSqlType="DECIMAL" precision="18" scale="2"/>
    <domain name="quantity" stdSqlType="DECIMAL" precision="20" scale="4"/>
    <domain name="fxrate" stdSqlType="DECIMAL" precision="20" scale="8"/>
  </domains>
  <dicts>
    <dict name="erp-fix/status" valueType="string" label="状态">
      <option code="DRAFT" label="草稿" value="DRAFT"/>
      <option code="lower-case" label="违规" value="lower-case"/>
      <option code="HAS-DASH" label="违规" value="HAS-DASH"/>
    </dict>
    <dict name="erp-fix/legacy" valueType="int" label="旧字典">
      <option code="ONE" label="一" value="1"/>
    </dict>
  </dicts>
  <entities>
    ${GOOD_DOC}
    ${BAD_STUB}
    ${GOOD_STUB}
    ${BAD_MISC}
  </entities>
</orm>`;

function makeRepo(tmp) {
  const fixModel = path.join(tmp, 'module-fix', 'model');
  const otherModel = path.join(tmp, 'module-other', 'model');
  const sqlDir = path.join(tmp, 'module-fix', 'deploy', 'sql', 'postgresql');
  mkdirSync(fixModel, { recursive: true });
  mkdirSync(otherModel, { recursive: true });
  mkdirSync(sqlDir, { recursive: true });
  writeFileSync(path.join(fixModel, 'app-erp-fix.orm.xml'), FIX_ORM);
  writeFileSync(path.join(otherModel, 'app-erp-other.orm.xml'), GOOD_STUB_ORM);
  writeFileSync(path.join(sqlDir, '_create_erp-fix.sql'), 'CREATE TABLE erp_fix_order (id BIGINT);\n');
  writeFileSync(path.join(sqlDir, '_bad_trigger.sql'), 'CREATE TRIGGER trg_bad BEFORE INSERT ON erp_fix_order FOR EACH ROW EXECUTE FUNCTION f();\n');
  return tmp;
}

async function loadFixture() {
  const tmp = mkdtempSync(tmpdir() + '/ormr-');
  return { data: loadOrmDataPlane(makeRepo(tmp)), tmp };
}

function checksOf(report, prefix) {
  const m = report.models.find((x) => x.model.startsWith(prefix));
  return Object.fromEntries(m.checks.map((c) => [c.id, c.verdict]));
}

test('isMoneyColumn 识别口径（domain 词干 / 名称词干 / Id 结尾排除）', () => {
  assert.equal(isMoneyColumn({ name: 'amount', domain: 'amount' }), true);
  assert.equal(isMoneyColumn({ name: 'totalAmount', domain: undefined }), true);
  assert.equal(isMoneyColumn({ name: 'taxRateId', domain: undefined }), false); // Id 结尾排除
  assert.equal(isMoneyColumn({ name: 'code', domain: undefined }), false);
  assert.equal(isMoneyColumn({ name: 'minStock', domain: 'quantity' }), true);
  // WI2 词干细化（登记 §10）：财务 rate 判罚 / KPI 率词干移出
  assert.equal(isMoneyColumn({ name: 'exchangeRate', domain: undefined }), true);
  assert.equal(isMoneyColumn({ name: 'vatRate', domain: undefined }), true);
  assert.equal(isMoneyColumn({ name: 'discountRate', domain: undefined }), true);
  assert.equal(isMoneyColumn({ name: 'onTimeRate', domain: undefined }), false);
  assert.equal(isMoneyColumn({ name: 'qualityPassRate', domain: undefined }), false);
  assert.equal(isMoneyColumn({ name: 'companyRate', domain: undefined }), false);
});

test('解析面：根 domain 表 + 实体列/关系/索引装配', async () => {
  const { data } = await loadFixture();
  assert.equal(data.modules.length, 2);
  assert.equal(data.sqlFiles.length, 2);
  const fix = data.modules.find((m) => m.module === 'fix');
  assert.deepEqual(Object.keys(fix.domains), ['amount', 'quantity', 'fxrate']);
  const order = fix.entities.find((e) => e.name.endsWith('ErpFixOrder'));
  assert.equal(Object.keys(order.fields).length, 8);
  assert.equal(order.toOnes.length, 0);
});

test('9 簇判定：违规命中 + 合规通过 + exitCode=1', async () => {
  const { data } = await loadFixture();
  const { report, hits } = runModelRules(data);

  assert.equal(report.schema, 'check-report-v1');
  assert.equal(report.models.length, 9);

  const c1 = checksOf(report, 'ORM-01');
  assert.equal(c1['ORM-01 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <column totalAmount>'], 'FAIL'); // FLOAT + double
  assert.equal(c1['ORM-01 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <column taxRate>'], 'FAIL'); // domain taxRate → 无声明类型
  assert.equal(c1['ORM-01 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <column totalQty>'], 'FAIL'); // 名称词干缺 domain
  assert.equal(c1['ORM-01 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <column vatRate>'], 'FAIL'); // 财务 rate 缺 domain（登记 §10）
  assert.equal(c1['ORM-01 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <column exchangeRate>'], 'FAIL'); // DECIMAL 但缺 domain 标注（一致性口径仍 FAIL，归 WI6）
  assert.equal(c1['ORM-01 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <column fxRate>'], 'PASS'); // 带 domain → PASS
  assert.ok(!('ORM-01 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <column onTimeRate>' in c1)); // KPI 率词干不进判定面
  assert.equal(hits['ORM-01'], 5);

  const c2 = checksOf(report, 'ORM-02');
  assert.equal(c2['ORM-02 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixOrder> <unique-key UK_FIX_ORDER_CODE_ORG>'], 'PASS');
  assert.equal(c2['ORM-02 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <unique-key UK_FIX_LEDGER_CODE>'], 'FAIL');
  assert.equal(c2['ORM-02 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <unique-key lowercase_name>'], 'FAIL');
  assert.equal(hits['ORM-02'], 2);

  const c3 = checksOf(report, 'ORM-03');
  assert.equal(c3['ORM-03 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixOrder>'], 'PASS'); // 方案 A → delVersion BIGINT
  assert.equal(c3['ORM-03 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger>'], 'FAIL'); // delFlag 列未声明
  assert.equal(hits['ORM-03'], 1);

  const c4 = checksOf(report, 'ORM-04');
  assert.equal(c4['ORM-04 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <to-one badRef>'], 'FAIL'); // to-one 禁 notGenCode
  assert.equal(hits['ORM-04'], 1);

  const c5 = checksOf(report, 'ORM-05');
  assert.equal(c5['ORM-05 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixRef>'], 'FAIL'); // 桩缺 biz:moduleId
  assert.equal(c5['ORM-05 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixStubOfOther>'], 'PASS'); // 桩表名归属 other（非自身模块）
  assert.equal(hits['ORM-05'], 1);

  const c6 = checksOf(report, 'ORM-06');
  assert.equal(c6['ORM-06 module-fix/model/app-erp-fix.orm.xml <dict erp-fix/status> option DRAFT'], 'PASS');
  assert.equal(c6['ORM-06 module-fix/model/app-erp-fix.orm.xml <dict erp-fix/status> option lower-case'], 'FAIL');
  assert.equal(c6['ORM-06 module-fix/model/app-erp-fix.orm.xml <dict erp-fix/status> option HAS-DASH'], 'FAIL');
  assert.equal(c6['ORM-06 module-fix/model/app-erp-fix.orm.xml <dict erp-fix/legacy> valueType'], 'NOT-APPLICABLE'); // warn 面
  assert.equal(hits['ORM-06'], 2);

  const c7 = checksOf(report, 'ORM-07');
  assert.equal(c7['ORM-07 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixOrder>'], 'PASS'); // 四公共字段齐备
  assert.equal(c7['ORM-07 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger>'], 'FAIL'); // 缺 posted/多币种
  assert.equal(hits['ORM-07'], 1);

  const c8 = checksOf(report, 'ORM-08');
  assert.equal(c8['ORM-08 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <unique-key lowercase_name>'], 'FAIL');
  assert.equal(c8['ORM-08 module-fix/model/app-erp-fix.orm.xml:<app.erp.fix.dao.entity.ErpFixLedger> <index idx_bad>'], 'FAIL');
  assert.equal(hits['ORM-08'], 2);

  const c9 = checksOf(report, 'ORM-09');
  assert.equal(c9['ORM-09 module-fix/deploy/sql/postgresql/_create_erp-fix.sql'], 'PASS');
  assert.equal(c9['ORM-09 module-fix/deploy/sql/postgresql/_bad_trigger.sql'], 'FAIL');
  assert.equal(hits['ORM-09'], 1);

  assert.equal(report.summary.fail, Object.values(hits).reduce((a, b) => a + b, 0));
  assert.equal(report.summary.fail > 0, true);
  assert.equal(exitCode(report), 1);
});

test('全合规语料 → fail=0 / exitCode=0', async () => {
  const tmp = mkdtempSync(tmpdir() + '/ormr-ok-');
  const model = path.join(tmp, 'module-ok', 'model');
  mkdirSync(model, { recursive: true });
  writeFileSync(path.join(model, 'app-erp-ok.orm.xml'), GOOD_DOC.replace('<entity', '<entity notGenCode="false"'));
  // GOOD_DOC 含 entity/unique-key/index —— 直接作为独立 orm 根的实体集
  const orm = `<?xml version="1.0" encoding="utf-8"?>\n<orm>\n<domains><domain name="amount" stdSqlType="DECIMAL"/><domain name="quantity" stdSqlType="DECIMAL"/></domains>\n<entities>${GOOD_DOC}</entities>\n</orm>`;
  writeFileSync(path.join(model, 'app-erp-ok.orm.xml'), orm);
  const data = loadOrmDataPlane(tmp);
  assert.equal(data.sqlFiles.length, 0); // ORM-09 零 SQL → checks 空，模型仍存在
  const { report, hits } = runModelRules(data);
  assert.equal(report.summary.fail, 0);
  assert.deepEqual(hits, { 'ORM-01': 0, 'ORM-02': 0, 'ORM-03': 0, 'ORM-04': 0, 'ORM-05': 0, 'ORM-06': 0, 'ORM-07': 0, 'ORM-08': 0, 'ORM-09': 0 });
  assert.equal(exitCode(report), 0);
});

test('零 orm.xml 即失败口径（loadOrmDataPlane 空 → 判定对象为空）', async () => {
  const tmp = mkdtempSync(tmpdir() + '/ormr-empty-');
  mkdirSync(tmp, { recursive: true });
  const data = loadOrmDataPlane(tmp);
  assert.equal(data.modules.length, 0);
  // CLI 层在 modules.length===0 时直接 exit 1（零输出即失败），测试只锁定数据面为空
});

test('坏 XML → parseOrmModuleFile 抛错（CLI 转 exit 2）', () => {
  assert.throws(() => parseOrmModuleFile('fix', '/x.orm.xml', 'module-fix/model/x.orm.xml', '<not-orm/>'), /expected <orm>/);
});
