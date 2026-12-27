/**
 * e1-declaration-engine.test.mjs — M2-WI4 pipeline tests（plan `decl-tests` 验证键）。
 *
 * 覆盖：
 *  - 判定契约（§6）机器可校验：四值 verdict 封闭集；violated 必带 witness {subjectId,file,line,model}；
 *    unprovable/skipped 带封闭 reason 且禁带 witness/trace/subjectId；epistemic 封闭四类。
 *  - 夹具（注入式 erp source + 最小事实面）：
 *      R1 丢列正/反例（authority 字段在 gen view 缺席 → violated；allowlist version 不误报）；
 *      R2 标量不一致 violated 正例 + 类型词表差异 unprovable(type-mapping) 正例（不入 violated）；
 *      R3 影子差集重放一致 + overwritePolicy 静默丢弃计数 + 派生件缺席 unprovable（不伪造 violated）；
 *      R4 RANGE 三方言一致 → proved(range-consistent) 双 commit 留痕；Oracle 引号保留字
 *      unprovable(quoted-keyword) 不误报漂移；一个真实漂移 fixture（DDL 缺列）验证 violated witness 纪律；
 *      MC 对账分歧留痕（MC-06 双口径）。
 *  - CLI：`--out` 入 `analyzed` 拒绝（exit 2，零写入）；确定性输出信封无时钟戳。
 *  - 真实语料集成（ERP committed c889aab2f）：四规则全出、R1=15 个真实 gen-view 漂移 witness、
 *    R4 RANGE proved(range-consistent)、重跑 runId 一致。
 *
 * 零依赖，Node >= 25。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  buildE1Verdicts,
  EPISTEMIC_CLOSED,
  genViewFieldSurface,
  GitErpSource,
  parseAuthorityOrm,
  parseDialectDdl,
  VERDICTS,
} from '../e1-declaration-engine.mjs';
import { DEFAULT_ERP_COMMIT, stableStringify } from '../xtend-merge.mjs';

const TOOLS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(TOOLS, 'e1-declaration-engine.mjs');
const ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const SCHEMA_ROOT = '/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema';
const DATA = path.join(TOOLS, 'data');

// -------- 夹具基础设施（注入式 committed-only source） --------

/** 最小事实模型（只含被测规则消费的面）。 */
function fixtureFactModel({ p2Scalars, overrides = [], shadows = [] } = {}) {
  return {
    runId: 'fixture-fact-model',
    workItem: 'M1-WI3',
    p1: { fieldDeclarations: [] },
    p2: { fieldDomains: p2Scalars ?? [] },
    p4: { revisionRef: 'c889aab2f', derives: [{ source: null, sourceResolved: false }], overrides, shadows, propagates: [] },
  };
}

/** 合成 ERP source：以路径→内容 map 代替 git show。 */
class FixtureErpSource {
  constructor(files, head) { this.files = Object.keys(files).sort(); this.map = files; this.head = head ?? 'feedface9'; }
  listFiles() { return this.files; }
  has(p) { return p in this.map; }
  read(p) {
    if (!(p in this.map)) throw new Error(`fixture: missing ${p}`);
    return this.map[p];
  }
  readAtHead(p) { return this.map[`${p}@head`] ?? this.map[p] ?? null; }
  headShort() { return this.head; }
}

const AUTHORITY_ORM = `<?xml version="1.0" ?>
<orm>
  <domains>
    <domain name="remark" precision="1000" stdSqlType="VARCHAR"/>
    <domain name="amount" precision="18" scale="2" stdSqlType="DECIMAL"/>
  </domains>
  <entities>
    <entity className="app.t.dao.entity.Todo" tableName="t_todo">
      <columns>
        <column name="id" code="ID" stdSqlType="BIGINT" primary="true" mandatory="true" stdDataType="string" />
        <column name="title" code="TITLE" stdSqlType="VARCHAR" precision="200" mandatory="true" stdDataType="string" />
        <column name="amount" code="AMOUNT" stdSqlType="DECIMAL" domain="amount" stdDataType="decimal" />
        <column name="remark" code="REMARK" stdSqlType="VARCHAR" domain="remark" stdDataType="string" />
        <column name="flag" code="FLAG" stdSqlType="BOOLEAN" defaultValue="false" stdDataType="boolean" ui:show="F" />
        <column name="version" code="VERSION" stdSqlType="INTEGER" stdDataType="int" />
        <column name="ghost" code="GHOST" stdSqlType="VARCHAR" stdDataType="string" />
      </columns>
    </entity>
    <entity className="app.t.dao.entity.ErpQaSpcSample" tableName="erp_qa_spc_sample">
      <columns>
        <column name="id" code="ID" stdSqlType="BIGINT" primary="true" stdDataType="string" />
        <column name="range" code="RANGE" stdSqlType="DECIMAL" precision="20" scale="6" stdDataType="decimal" />
      </columns>
    </entity>
  </entities>
</orm>`;

/** 生效 gen 视图：缺 ghost（真实丢列），version 缺席为模板规则（不误报），flag（ui:show=F）也不在 grid。 */
const GEN_VIEW = `<view>
  <grids><grid id="list"><cols>
    <col id="id"/><col id="title"/><col id="amount"/><col id="remark"/>
  </cols></grid></grids>
  <forms><form id="edit"><layout>
 title[标题] amount[金额] remark[备注] flag[标记]
  </layout></form></forms>
</view>`;

const DDL_MYSQL = `CREATE TABLE t_todo(
  ID BIGINT NOT NULL ,
  TITLE VARCHAR(200) NOT NULL ,
  AMOUNT DECIMAL(18,2)  ,
  REMARK VARCHAR(1000)  ,
  FLAG CHAR(1) default 0  ,
  VERSION INTEGER default 0  NOT NULL
)`;
const DDL_MYSQL_RANGE = DDL_MYSQL + `;
CREATE TABLE erp_qa_spc_sample(
  ID BIGINT NOT NULL ,
  \`RANGE\` DECIMAL(20,6)
)`;
const DDL_ORACLE = `CREATE TABLE t_todo(
  ID NUMBER(20) NOT NULL ,
  "COMMENT" VARCHAR2(1000)  ,
  TITLE VARCHAR2(200) NOT NULL ,
  AMOUNT NUMBER(18,2)  ,
  REMARK VARCHAR2(1000)  ,
  FLAG CHAR(1) default 0  ,
  VERSION INTEGER default 0  NOT NULL
)`;
const DDL_ORACLE_RANGE = DDL_ORACLE + `;
CREATE TABLE erp_qa_spc_sample(
  ID NUMBER(20) NOT NULL ,
  RANGE NUMBER(20,6)
)`;
const DDL_PG = `CREATE TABLE t_todo(
  ID BIGINT NOT NULL ,
  TITLE VARCHAR(200) NOT NULL ,
  AMOUNT NUMERIC(18,2)  ,
  REMARK VARCHAR(1000)  ,
  FLAG CHAR(1) default 0  ,
  VERSION INTEGER default 0  NOT NULL
)`;
const DDL_PG_RANGE = DDL_PG + `;
CREATE TABLE erp_qa_spc_sample(
  ID BIGINT NOT NULL ,
  range NUMERIC(20,6)
)`;

function fixtureErp({ ddlMysql = DDL_MYSQL_RANGE, extraFiles = {} } = {}) {
  return new FixtureErpSource({
    'module-t/model/app-t.orm.xml': AUTHORITY_ORM,
    'module-t/web/src/main/resources/_vfs/erp/t/pages/Todo/_gen/_Todo.view.xml': GEN_VIEW,
    'module-t/deploy/sql/mysql/_create_t.sql': ddlMysql,
    'module-t/deploy/sql/oracle/_create_t.sql': DDL_ORACLE_RANGE,
    'module-t/deploy/sql/postgresql/_create_t.sql': DDL_PG_RANGE,
    ...extraFiles,
  });
}

function fixtureReports() {
  return {
    familyReport: {
      codegenArtifactCount: 2,
      summary: { entities: 1, complete: 0, incomplete: 1, checkedArtifacts: 2, missingArtifacts: 2, presentArtifacts: 0 },
      missing: [
        { entity: 'app.t.dao.entity.Todo', artifact: 'input-bean', ruleId: 'derived-input-bean', expected: 'module-t/api/TodoInputBean.java' },
        { entity: 'app.t.dao.entity.Todo', artifact: 'output-bean', ruleId: 'derived-output-bean', expected: 'module-t/api/TodoOutputBean.java' },
      ],
    },
    shadowReport: {
      summary: { shadowEdges: 1, targets: 1, notGenCodeDeclarations: 1 },
      edges: [{
        edge: 'shadow-of',
        shadow: { entity: 'app.t.dao.entity.Todo', file: 'module-t/model/app-t.orm.xml', line: 5, tableName: 't_todo_sh', fields: ['id', 'title'], fieldCount: 2 },
        target: { entity: 'app.t.dao.entity.Todo', file: 'module-t/model/app-t.orm.xml', tableName: 't_todo', fieldCount: 7 },
        missingFromShadow: ['amount', 'flag', 'ghost', 'remark', 'version'],
        missingCount: 5,
      }],
    },
    layoutReport: {
      summary: { layoutReplaceFiles: 241, anyReplaceFiles: 242, delta241Vs242: 1, deltaAttribution: [{ file: 'x', replaceLines: [71, 87], elements: ['table'] }] },
      findings: [],
    },
    mcReport: {
      checkCounts: {
        'MC-01': { info: 2499, coverage: { viewFieldsChecked: 24576 } },
        'MC-02': { total: 0, coverage: { propsChecked: 9000 } },
        'MC-05': { info: 1421, codes: {} },
        'MC-06': { total: 0, coverage: { stateValuesChecked: 424, stateValuesOutOfDict: 0 } },
      },
    },
  };
}

function buildFixture({ p2Scalars, overrides, ddlMysql, extraFiles, mcReport } = {}) {
  const reports = fixtureReports();
  return buildE1Verdicts({
    erp: fixtureErp({ ddlMysql, extraFiles }),
    erpCommit: DEFAULT_ERP_COMMIT,
    erpHeadObserved: 'feedface9',
    factModel: fixtureFactModel({ p2Scalars, overrides }),
    familyReport: reports.familyReport,
    shadowReport: reports.shadowReport,
    layoutReport: reports.layoutReport,
    mcReport: mcReport ?? reports.mcReport,
    schemaRootLabel: 'fixture',
  });
}

// -------- 判定契约（§6）机器可校验 --------

function assertDiscipline(report) {
  for (const r of report.rules) {
    assert.ok(VERDICTS.includes(r.verdict), `${r.ruleId} verdict ${r.verdict} not in closed set`);
    assert.ok(EPISTEMIC_CLOSED.includes(r.epistemic), `${r.ruleId} epistemic not closed`);
    for (const w of r.violated) {
      for (const k of ['subjectId', 'file', 'line', 'model']) assert.ok(w[k] != null, `${r.ruleId} witness missing ${k}`);
      assert.ok(Number.isInteger(w.line) && w.line >= 1, `${r.ruleId} witness line must be positive int`);
    }
    for (const bucket of ['unprovable', 'skipped']) {
      for (const u of r[bucket]) {
        assert.ok(typeof u.reason === 'string' && u.reason.length > 0, `${r.ruleId} ${bucket} missing closed reason`);
        for (const banned of ['witness', 'subjectId', 'trace']) {
          assert.equal(banned in u, false, `${r.ruleId} ${bucket} must not carry ${banned} (§6)`);
        }
      }
    }
  }
  assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(stableStringify(report)), 'no clock timestamps');
  assert.match(report.runId, /^[0-9a-f]{64}$/);
}

test('fixture: R1 lost generated field → violated witness; version template exclusion never violated', () => {
  const report = buildFixture();
  assertDiscipline(report);
  const r1 = report.rules.find((r) => r.ruleId === 'R1');
  assert.equal(r1.verdict, 'violated');
  const subjects = r1.violated.map((w) => w.subjectId);
  assert.ok(subjects.includes('entity:app.t.dao.entity.Todo.field:ghost'), 'ghost field must be reported');
  assert.ok(!subjects.some((s) => s.endsWith('.field:version')), 'template-excluded version must not be violated');
  assert.ok(!subjects.some((s) => s.endsWith('.field:flag') || s.endsWith('.field:title')), 'present fields must not be violated');
  const w = r1.violated.find((x) => x.subjectId.endsWith('.field:ghost'));
  assert.equal(w.file, 'module-t/model/app-t.orm.xml');
  assert.equal(w.trace.genView, 'module-t/web/src/main/resources/_vfs/erp/t/pages/Todo/_gen/_Todo.view.xml');
  // 241/242 layout 对账留痕
  assert.equal(r1.crossCheck[0].delta241Vs242, 1);
  assert.equal(r1.crossCheck[1].allSourceNull, true);
});

test('fixture: R2 scalar mismatch → violated with same-vocabulary witness; type token mismatch → unprovable(type-mapping)', () => {
  const fq = 'entity:app.t.dao.entity.Todo.field:amount';
  const report = buildFixture({
    p2Scalars: [
      // 与 authority 一致的变体（precision 18/scale 2 来自 domain 解析）
      { subject: fq, type: 'decimal', precision: 18, scale: 2, mandatory: null, defaultLit: null },
      // 同词表标量漂移变体 → violated
      { subject: fq, type: 'decimal', precision: 20, scale: 2, mandatory: null, defaultLit: null },
      // 类型词表差异（different token）→ 永不 violated，只 unprovable(type-mapping)
      { subject: 'entity:app.t.dao.entity.Todo.field:remark', type: 'VARCHAR', precision: 1000, scale: null, mandatory: null, defaultLit: null },
    ],
  });
  const r2 = report.rules.find((r) => r.ruleId === 'R2');
  assert.equal(r2.verdict, 'violated');
  const w = r2.violated.find((x) => x.subjectId === fq && x.trace.attribute === 'precision');
  assert.ok(w, 'precision drift must be witnessed');
  assert.deepEqual(w.trace.observedVariants, ['20']);
  assert.equal(w.trace.authorityValue, '18');
  assert.ok(!r2.violated.some((x) => x.trace.attribute === undefined || x.model.includes('type')), 'type token mismatch must never be violated');
  const tm = r2.unprovable.filter((u) => u.reason === 'unprovable(type-mapping)');
  assert.ok(tm.length >= 1 && tm.reduce((a, u) => a + u.count, 0) >= 1, 'type-mapping unprovable denominator registered');
});

test('fixture: R3 shadow gap replay + overwritePolicy silent-drop count; family absence stays unprovable (no fake violated)', () => {
  const report = buildFixture({
    overrides: [
      { overwritePolicy: 'replace' },
      { overwritePolicy: 3 }, // 非封闭枚举编码（WI3 出现次数编码）
      { overwritePolicy: null },
    ],
  });
  const r3 = report.rules.find((r) => r.ruleId === 'R3');
  // 影子差集与 authority ORM 锚定重放一致：7 authority fields − 2 shadow fields = 5
  assert.equal(r3.denominator.shadowsReplayed, 1);
  assert.equal(r3.denominator.shadowDiffFields, 5);
  assert.equal(r3.violated.length, 0);
  const silent = r3.unprovable.find((u) => u.reason === 'unprovable(overwrite-policy-encoding-unmapped)');
  assert.ok(silent && silent.detail.closedEnumMapped === 1 && silent.count === 2, 'policy unmapped count = 2 (numeric + null)');
  const famAbsence = r3.unprovable.find((u) => u.reason === 'unprovable(derived-artifact-absence-unadjudicated)');
  assert.ok(famAbsence && famAbsence.count === 2, 'missing derived artifacts registered as unprovable, not violated');
});

test('fixture: R4 RANGE triple-dialect consistent → proved(range-consistent) dual-commit evidence; quoted keyword never drift', () => {
  const report = buildFixture();
  const r4 = report.rules.find((r) => r.ruleId === 'R4');
  assert.equal(r4.rangeCheck.verdict, 'proved(range-consistent)');
  assert.equal(r4.rangeCheck.ormColumnPresent, undefined || true);
  assert.equal(r4.rangeCheck.dualCommit.erpHeadObserved, 'feedface9');
  const qk = r4.unprovable.find((u) => u.reason === 'unprovable(quoted-keyword)');
  assert.ok(qk && qk.count >= 1 && qk.columns.includes('t_todo.COMMENT'), 'oracle quoted keyword registered as denominator');
  // 引号保留字不得进入列集漂移判定（oracle 独有 "COMMENT" 列不算 extra/missing witness）
  assert.ok(!r4.violated.some((w) => w.subjectId.includes('COMMENT')), 'quoted keyword must not produce drift witness');
});

test('fixture: real-drift positive — authority column missing from DDL produces replayable violated witness', () => {
  const report = buildFixture({ ddlMysql: DDL_MYSQL.replace(/^\s*REMARK VARCHAR\(1000\)  ,\n/m, '') });
  const r4 = report.rules.find((r) => r.ruleId === 'R4');
  assert.equal(r4.verdict, 'violated');
  const w = r4.violated.find((x) => x.subjectId === 'entity:app.t.dao.entity.Todo.field:remark'
    && x.model.includes('authority ORM column absent from dialect create-DDL'));
  assert.ok(w, 'drift witness required');
  assert.equal(w.trace.dialect, 'mysql');
  assert.equal(w.trace.table, 't_todo');
  assert.equal(w.trace.column, 'remark');
});

test('fixture: MC ledger keeps divergence dual-record (MC-06 current vs roadmap historical)', () => {
  const report = buildFixture();
  const mc06 = report.mcLedger.find((l) => l.mc === 'MC-06');
  assert.equal(mc06.current.stateValuesChecked, 424);
  assert.equal(mc06.current.outOfDict, 0);
  assert.deepEqual(mc06.roadmapHistorical, { stateValues: 237, outOfDict: 101 });
  assert.equal(mc06.disposition, 'diverged-dual-record');
});

test('fixture: head divergence registered when live HEAD ≠ revisionRef', () => {
  const report = buildFixture();
  assert.equal(report.headDivergence.disposition, 'unprovable(head-divergence)');
  assert.equal(report.headDivergence.erpHeadObserved, 'feedface9');
  assert.equal(report.headDivergence.revisionRef, 'c889aab2f');
});

// -------- 单元：解析器 --------

test('genViewFieldSurface unions list-grid cols and form layout field tokens', () => {
  const s = genViewFieldSurface(GEN_VIEW);
  assert.deepEqual(s.gridCols.sort(), ['amount', 'id', 'remark', 'title']);
  assert.ok(s.union.includes('title') && s.union.includes('amount'));
});

test('parseDialectDdl handles quoted keywords and ignores constraints', () => {
  const t = parseDialectDdl(DDL_ORACLE);
  const b = t.get('t_todo');
  assert.equal(b.columns.get('comment').quoted, true);
  assert.equal(b.columns.get('comment').raw, 'COMMENT');
  assert.equal(b.columns.has('constraint'), false);
  assert.equal(b.line, 1);
});

test('parseAuthorityOrm resolves precision/scale from domain and skips index column refs', () => {
  const orm = parseAuthorityOrm(fixtureErp());
  const e = orm.byFqcn.get('app.t.dao.entity.Todo');
  const amount = e.columns.find((c) => c.name === 'amount');
  assert.equal(amount.precision, 18);
  assert.equal(amount.scale, 2);
  assert.equal(e.columns.filter((c) => c.name === 'id').length, 1);
});

// -------- CLI 门禁与真实语料集成 --------

test('--out into analyzed/ is refused with exit 2 and zero writes', () => {
  const target = path.join(TOOLS, '..', 'analyzed', 'e1-verdicts-should-not-exist.json');
  const r = spawnSync('node', [CLI,
    '--erp-root', ERP_ROOT, '--schema-root', SCHEMA_ROOT, '--out', target], { encoding: 'utf8' });
  assert.equal(r.status, 2, `expected exit 2, got ${r.status}: ${r.stderr}`);
  assert.equal(fs.existsSync(target), false, 'zero-write violated');
});

test('real corpus: four rules emitted, R1 real drift witnesses, RANGE proved(range-consistent), deterministic runId', () => {
  if (!fs.existsSync(ERP_ROOT) || !fs.existsSync(SCHEMA_ROOT)) {
    test.skip('ERP/schema inputs unavailable');
    return;
  }
  const run = () => {
    const erp = new GitErpSource({ erpRoot: ERP_ROOT, commit: DEFAULT_ERP_COMMIT });
    return buildE1Verdicts({
      erp, erpCommit: DEFAULT_ERP_COMMIT, erpHeadObserved: erp.headShort(),
      factModel: JSON.parse(fs.readFileSync(path.join(DATA, 'dsl-semantic-view/dsl-fact-model.json'), 'utf8')),
      familyReport: JSON.parse(fs.readFileSync(path.join(DATA, 'derived-family-report.json'), 'utf8')),
      shadowReport: JSON.parse(fs.readFileSync(path.join(DATA, 'shadow-entities-report.json'), 'utf8')),
      layoutReport: JSON.parse(fs.readFileSync(path.join(DATA, 'layout-override-report.json'), 'utf8')),
      mcReport: JSON.parse(fs.readFileSync(path.join(TOOLS, '..', 'analyzed/erp-model/consistency-report.json'), 'utf8')),
      schemaRootLabel: SCHEMA_ROOT,
    });
  };
  const report = run();
  assertDiscipline(report);
  assert.deepEqual(report.rules.map((r) => r.ruleId), ['R1', 'R2', 'R3', 'R4']);
  const r1 = report.rules.find((r) => r.ruleId === 'R1');
  assert.equal(r1.denominator.entitiesWithGenView, 368);
  assert.equal(r1.violated.length, 15, 'measured real gen-view drift = 15 fields across 3 entities');
  assert.ok(r1.violated.some((w) => w.subjectId.endsWith('.field:apiKey')), 'apiKey drift included');
  const r4 = report.rules.find((r) => r.ruleId === 'R4');
  assert.equal(r4.rangeCheck.verdict, 'proved(range-consistent)');
  assert.equal(r4.rangeCheck.dualCommit.revisionRef, 'c889aab2f');
  assert.equal(r4.rangeCheck.dualCommit.erpHeadObserved, '0a922ee97');
  const qk = r4.unprovable.find((u) => u.reason === 'unprovable(quoted-keyword)');
  assert.equal(qk.count, 4);
  const again = run();
  assert.equal(again.runId, report.runId, 'runId = input-content hash, clock-free');
  assert.equal(stableStringify(again), stableStringify(report), 'byte-identical rebuild');
});
