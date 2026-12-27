/**
 * e5-auth-conservation-engine.test.mjs — M4-WI9 pipeline tests（plan `authc-tests` 验证键）。
 *
 * 覆盖：
 *  - 判定契约（§6）机器可校验：四值 verdict 封闭集；violated 必带 witness {subjectId,file,line,model,trace}；
 *    unprovable/skipped 带封闭 reason 且禁带 witness/trace/subjectId；epistemic 封闭四类。
 *  - R1 夹具（注入式）：unregistered-permission violated witness（xbiz grant 无 FNPT/sitemap 面）；
 *    orphan-resource violated（sitemap 资源实体无 grant）；exposure-without-grant violated
 *    （FNPT exposure 无 xbiz 同名 grant）；执行面终态 unprovable(auth-enforcement) 不被声明齐备覆盖；
 *    restricts=0 留痕；xmeta <auth> 声明面如实测量。
 *  - R2 夹具：借贷 multiset 不配对 unproven；停用模板 exempt-legacy skipped（不判 violated）；
 *    行孤儿 violated；BOM 环 violated + MC-08 aligned；seed 列头悬空 violated；seed 字面量出域 violated；
 *    MC-09 对账双记录留痕（权威不重写）。
 *  - 确定性：同输入两次构建逐字节一致、runId 稳定、无时钟戳键。
 *  - CLI：`--out` 入 `analyzed` 拒绝（exit 2，零写入）。
 *  - 真实语料集成（ERP committed c889aab2f）：grants 1230 / exposures 1010 / restricts 0、
 *    sitemap 合并权威 515/345、action-auth 58 / data-auth 39、erpHeadObserved=0a922ee97、
 *    MC-08/MC-09 对账在场、config zero-consumer 56、WI4 R4 face 消费。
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
  buildE5AuthConservation,
  collectViewMutations,
  columnToField,
  EPISTEMIC_CLOSED,
  multisetPairState,
  parseActionAuthResources,
  parseCsvRows,
  parseSeedCsv,
  runCli,
  tableNameToEntityShort,
  VERDICTS,
} from '../e5-auth-conservation-engine.mjs';
import { GitErpSource } from '../e1-declaration-engine.mjs';
import { stableStringify } from '../xtend-merge.mjs';

const TOOLS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const DEFAULT_ERP_COMMIT = 'c889aab2f';

// -------- 夹具基础设施 --------

class FixtureErpSource {
  constructor(files, head) { this.files = Object.keys(files).sort(); this.map = files; this.head = head ?? 'feedface9'; }
  listFiles() { return this.files; }
  has(p) { return this.files.includes(p); }
  read(p) { if (!(p in this.map)) throw new Error(`fixture: missing ${p}`); return this.map[p]; }
  headShort() { return this.head; }
}

const TODO = 'app.t.dao.entity.Todo';
const TASK = 'app.t.dao.entity.Task';
const E = (fqcn, kind, name) => `entity:${fqcn}.${kind}:${name}`;

const appActionAuth = `<?xml version="1.0" encoding="UTF-8" ?>
<auth x:schema="/nop/schema/action-auth.xdef" xmlns:x="/nop/schema/xdsl.xdef">
    <site id="main">
        <resource id="t-main" displayName="T" resourceType="TOPM" component="layouts/default/index">
            <children>
                <resource id="Todo-main" displayName="todo" component="FLUX" resourceType="SUBM"
                          url="/erp/t/pages/Todo/main.page.yaml" roles="采购员,admin"/>
            </children>
        </resource>
    </site>
</auth>
`;

const todoView = `<?xml version="1.0" encoding="UTF-8" ?>
<view>
  <action id="a-submit" label="submit">
    <api url="@mutation:Todo__submitForApproval?id=\$id"/>
  </action>
</view>
`;

const taskView = `<?xml version="1.0" encoding="UTF-8" ?>
<view>
  <action id="a-go" label="go">
    <api url="@mutation:Task__doIt?id=\$id"/>
  </action>
</view>
`;

const todoXmeta = `<?xml version="1.0" encoding="UTF-8" ?>
<meta xmlns:x="/nop/schema/xdsl.xdef" feat:featId="T-TODO-001" xmlns:feat="feat">
  <props>
    <prop name="status" dict="t/todo-status"/>
  </props>
</meta>
`;

const todoXbiz = `<?xml version="1.0" encoding="UTF-8" ?>
<biz x:schema="/nop/schema/biz/xbiz.xdef" feat:featId="T-TODO-001" xmlns:feat="feat">
    <actions>
        <mutation name="submitForApproval">
            <auth permissions="Todo:mutation"/>
        </mutation>
        <mutation name="ghostAction">
            <auth permissions="Ghost:mutation"/>
        </mutation>
    </actions>
</biz>
`;

const dcDictYaml = `label: dc direction
valueType: string
options:
  - label: 借
    value: DEBIT
  - label: 贷
    value: CREDIT
`;

const voucherTemplateCsv = 'ID,CODE,NAME,IS_ACTIVE\n1,VT-A,模板A,true\n2,VT-B,模板B停用,false\n3,VT-C,模板C,true\n';
const voucherLineCsv = [
  'ID,TEMPLATE_ID,LINE_NO,SUBJECT_CODE,DC_DIRECTION,ACCOUNT_KEY,AMOUNT_KEY',
  // 模板 1：DEBIT/AMOUNT vs CREDIT/TOTAL（one-sided，但含非法方向行 → invalid 前序）
  '1,1,10,6601,DEBIT,ADMIN_EXPENSE,AMOUNT',
  '2,1,20,2241,CREDIT,EMPLOYEE_PAYABLE,TOTAL',
  // 模板 1：非法方向（dict 无此 option）→ invalid
  '3,1,30,9999,SIDEWAYS,X,Y',
  // 模板 3：DEBIT/AMOUNT vs CREDIT/TOTAL 无无效行 → multiset 不配对 unproven
  '7,3,10,6601,DEBIT,A,AMOUNT',
  '8,3,20,2241,CREDIT,B,TOTAL',
  // 模板 9：TEMPLATE_ID 无头 → 行孤儿
  '4,9,10,1234,DEBIT,A,B',
].join('\n');
const voucherTemplate2Csv = 'ID,CODE,IS_ACTIVE\n2,VT-B,false\n';
// 停用模板独立面：模板 2 零行 + IS_ACTIVE=false → exempt-legacy skipped

const bomCsv = 'ID,CODE,PRODUCT_ID,IS_ACTIVE\n1,BOM-1,1,true\n2,BOM-2,2,true\n';
// 无环 BOM：product1 → material3；product2 → material3（构造环见 bomCycleCsv）
const bomLineCsv = 'ID,BOM_ID,LINE_NO,MATERIAL_ID\n1,1,10,3\n2,2,20,3\n';
const bomCycleCsv = 'ID,CODE,PRODUCT_ID\n1,BOM-1,1\n';
const bomCycleLineCsv = 'ID,BOM_ID,LINE_NO,MATERIAL_ID\n1,1,10,1\n';

// seed CSV：erp_t_todo 列 status ∈ P1；dangling_col ∉ P1；dict 列行字面量 BANNED 出域
const seedTodoCsv = 'ID,STATUS,DANGLING_COL\n1,OK,X\n2,BANNED,Y\n';

function fixtureErp() {
  return new FixtureErpSource({
    'app-erp-all/src/main/resources/_vfs/nop/main/auth/app.action-auth.xml': appActionAuth,
    'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/Todo/Todo.view.xml': todoView,
    'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/Task/Task.view.xml': taskView,
    'module-t/erp-t-meta/src/main/resources/_vfs/erp/t/model/Todo/Todo.xmeta': todoXmeta,
    'module-t/erp-t-meta/src/main/resources/_vfs/erp/t/model/Todo/Todo.xbiz': todoXbiz,
    'module-t/erp-t-meta/src/main/resources/_vfs/dict/t/todo-status.dict.yaml': dcDictYaml,
    'module-t/erp-t-meta/src/main/resources/_vfs/dict/erp-fin/dc-direction.dict.yaml': dcDictYaml,
    'app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template.csv': voucherTemplateCsv,
    'app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template_line.csv': voucherLineCsv,
    'app-erp-all/src/main/resources/_vfs/_init-data/todo.csv': seedTodoCsv,
    'app-erp-all/src/main/resources/_vfs/_init-data/erp_mfg_bom.csv': bomCsv,
    'app-erp-all/src/main/resources/_vfs/_init-data/erp_mfg_bom_line.csv': bomLineCsv,
    'app-erp-all/src/main/resources/_vfs/_init-data/zz-sequence.sql': 'SELECT 1;\n',
  });
}

function fixtureErpWithBomCycle() {
  const files = fixtureErp().map ?? {};
  return new FixtureErpSource({
    ...files,
    'app-erp-all/src/main/resources/_vfs/_init-data/erp_mfg_bom.csv': bomCycleCsv,
    'app-erp-all/src/main/resources/_vfs/_init-data/erp_mfg_bom_line.csv': bomCycleLineCsv,
  });
}

function fixtureFactModel() {
  return {
    runId: 'fixture-fact-model',
    workItem: 'M1-WI3',
    p1: {
      fieldDeclarations: [
        { subject: E(TODO, 'field', 'id'), file: 'erp/t/model/Todo/Todo.xmeta', line: 4 },
        { subject: E(TODO, 'field', 'status'), file: 'erp/t/model/Todo/Todo.xmeta', line: 5 },
      ],
    },
    p2: {
      fieldDomains: [
        { subject: E(TODO, 'field', 'status'), dict: 't/todo-status', kind: 'field-domain' },
      ],
      dictDomains: [
        { subject: 'dict:dict/t/todo-status.dict.yaml', declaredIn: 'vfs:dict/t/todo-status.dict.yaml' },
      ],
    },
    p7: {
      // 字符串形态 = xbiz <auth permissions>；Ghost:mutation 无 FNPT 也无 sitemap → unregistered-permission
      grants: [
        {
          kind: 'grant', principalOrPermission: 'Todo:mutation',
          declaredIn: 'vfs:erp/t/model/Todo/Todo.xbiz', subject: `${E(TODO, 'action', 'submitForApproval')}`,
          surface: E(TODO, 'action', 'submitForApproval'), enforcementEvidence: 'unprovable(auth-enforcement)',
        },
        {
          kind: 'grant', principalOrPermission: 'Ghost:mutation',
          declaredIn: 'vfs:erp/t/model/Todo/Todo.xbiz', subject: 'vfs:erp/t/model/Todo/Todo.xbiz',
          surface: 'vfs:erp/t/model/Todo/Todo.xbiz', enforcementEvidence: 'unprovable(auth-enforcement)',
        },
        // 数组形态 = action-auth FNPT 节点
        {
          kind: 'grant', principalOrPermission: ['Todo:query'],
          declaredIn: 'vfs:nop/main/auth/app.action-auth.xml', subject: 'vfs:nop/main/auth/app.action-auth.xml',
          surface: 'vfs:nop/main/auth/app.action-auth.xml', resourcePath: ['t-main', 'Todo-main', 'FNPT:Todo:query'],
          enforcementEvidence: 'unprovable(auth-enforcement)',
        },
        {
          kind: 'grant', principalOrPermission: ['Task:query'],
          declaredIn: 'vfs:nop/main/auth/app.action-auth.xml', subject: 'vfs:nop/main/auth/app.action-auth.xml',
          surface: 'vfs:nop/main/auth/app.action-auth.xml', resourcePath: ['t-main', 'FNPT:Task:query'],
          enforcementEvidence: 'unprovable(auth-enforcement)',
        },
      ],
      exposures: [
        // Todo:query 有 xbiz? 无 → exposure-without-grant violated；
        // Orphan:query 实体无任何 grant 且非 sitemap 实体 → 不触发 orphan（无资源面）；本身无 xbiz grant → violated
        { kind: 'exposure', resourceType: 'FNPT', surface: 'FNPT:Todo:query', subject: 'vfs:nop/main/auth/app.action-auth.xml', url: null, enforcementEvidence: 'unprovable(auth-enforcement)' },
        { kind: 'exposure', resourceType: 'FNPT', surface: 'FNPT:Orphan:query', subject: 'vfs:nop/main/auth/app.action-auth.xml', url: null, enforcementEvidence: 'unprovable(auth-enforcement)' },
      ],
      restricts: [],
      enforcementEvidence: 'unprovable(auth-enforcement)',
    },
  };
}

const fixtureRuntime = {
  roleExposure: {
    pageResources: 1, roleCount: 2, pagesWithNoPermissions: 1, devProfileMayDisableAuth: true,
    devProfileWarning: 'dev/test profile artifact',
  },
};

const fixtureSitemap = {
  nodeCount: 2, pageResourceCount: 1, duplicateCount: 0,
  byComponent: { FLUX: 1, 'layouts/default/index': 1 }, byResourceType: { SUBM: 1, TOPM: 1 },
  resources: [
    { id: 'Todo-main', url: '/erp/t/pages/Todo/main.page.yaml', component: 'FLUX', resourceType: 'SUBM' },
    // orphan：实体 Lonely 无任何形态 grant
    { id: 'Lonely-main', url: '/erp/t/pages/Lonely/main.page.yaml', component: 'FLUX', resourceType: 'SUBM' },
  ],
};

const fixtureConfigKeys = {
  keys: [
    { key: 't.used.key', consumers: [{ file: 'A.java', line: 1 }] },
    { key: 't.zero.consumer', consumers: [] },
    { key: 't.zero.consumer2', consumers: [] },
  ],
  errorCodes: { count: 2 },
};

const fixtureE1Verdicts = {
  runId: 'fixture-e1',
  rules: [
    {
      ruleId: 'R4-ddl-consistency', verdict: 'violated', epistemic: 'measured',
      denominator: { crossDialectColumnSetEqual: 1, ddlTablesComparedAllDialects: 1, typeTokensDivergent: 0, ddlFiles: 2 },
    },
  ],
};

const fixtureConsistencyReport = {
  checkCounts: {
    'MC-08': { coverage: { boms: 2, lines: 2, nodes: 3, edges: 2, cycles: 0 } },
    'MC-09': {
      coverage: {
        seedPresent: true, templates: 2, lines: 4, balanced: 0, unproven: 0, vacuous: 0, invalid: 0,
        perTemplate: [{ id: '1', code: 'VT-A', isActive: true, state: 'balanced' }, { id: '2', code: 'VT-B', isActive: false, state: 'vacuous' }],
      },
    },
    findings: undefined,
    find: undefined,
  },
  findings: {
    'MC-09': [{ check: 'MC-09', code: 'voucher-template-vacuous', message: 'template 2 (VT-B): no lines', severity: 'info' }],
  },
};

function buildFixture({ erp } = {}) {
  return buildE5AuthConservation({
    erp: erp ?? fixtureErp(),
    erpCommit: DEFAULT_ERP_COMMIT,
    erpHeadObserved: 'cafefood0',
    factModel: fixtureFactModel(),
    consistencyReport: fixtureConsistencyReport,
    runtimeAnalysis: fixtureRuntime,
    sitemapSummary: fixtureSitemap,
    configKeys: fixtureConfigKeys,
    e1Verdicts: fixtureE1Verdicts,
  });
}

const reasonSet = (entry, bucket) => new Set(entry[bucket].map((x) => x.reason));

// -------- 判定契约 --------

test('contract: verdict/epistemic closed sets and witness discipline across rules', () => {
  const rep = buildFixture();
  assert.equal(rep.catalogKind, 'e5-auth-conservation-v1');
  assert.equal(rep.workItem, 'M4-WI9');
  assert.equal(rep.rules.length, 2);
  for (const r of rep.rules) {
    assert.ok(VERDICTS.includes(r.verdict), `${r.ruleId} verdict ${r.verdict}`);
    assert.ok(EPISTEMIC_CLOSED.includes(r.epistemic));
    for (const w of r.violated) {
      for (const k of ['subjectId', 'file', 'line', 'model', 'trace']) {
        assert.ok(w[k] !== undefined && w[k] !== null && w[k] !== '', `${r.ruleId} witness ${k}`);
      }
      assert.ok(Number.isInteger(w.line) && w.line >= 1);
    }
    for (const bucket of ['unprovable', 'skipped']) {
      for (const u of r[bucket]) {
        assert.ok(u.reason && typeof u.reason === 'string');
        for (const k of ['subjectId', 'file', 'line', 'trace']) assert.ok(!(k in u));
      }
    }
  }
});

// -------- R1 --------

test('R1: unregistered-permission — xbiz grant without FNPT/sitemap face → violated witness on xbiz file:line', () => {
  const rep = buildFixture();
  const w = rep.rules[0].violated.find((x) => /unregistered-permission/.test(x.trace) && x.trace.includes('Ghost:mutation'));
  assert.ok(w, 'Ghost:mutation witness present');
  assert.match(w.file, /Todo\.xbiz$/);
  assert.ok(w.line >= 8, `line=${w.line} (auth permissions 行)`);
  // Todo:mutation 有 sitemap Todo-main 资源面 → 不判
  assert.ok(!rep.rules[0].violated.some((x) => x.trace.includes('"Todo:mutation"') && /unregistered-permission/.test(x.trace)));
});

test('R1: orphan-resource — sitemap FLUX resource entity without any grant → violated witness', () => {
  const rep = buildFixture();
  const w = rep.rules[0].violated.find((x) => /orphan-resource/.test(x.trace) && x.trace.includes('"Lonely-main"'));
  assert.ok(w, 'Lonely-main witness');
  assert.match(w.trace, /实体 Lonely 无任何形态 grant/);
  // Todo-main 有 xbiz grant 实体面 → 不判
  assert.ok(!rep.rules[0].violated.some((x) => /orphan-resource/.test(x.trace) && x.trace.includes('"Todo-main"')));
});

test('R1: exposure-without-grant — FNPT exposure without xbiz grant → violated (strict literal pair)', () => {
  const rep = buildFixture();
  const w = rep.rules[0].violated.find((x) => /exposure-without-grant/.test(x.trace) && x.trace.includes('"Todo:query"'));
  assert.ok(w, 'Todo:query FNPT witness');
  assert.ok(rep.rules[0].violated.some((x) => /exposure-without-grant/.test(x.trace) && x.trace.includes('"Orphan:query"')));
});

test('R1: enforcement face is terminal unprovable(auth-enforcement) even when declaration faces resolve', () => {
  const rep = buildFixture();
  const u = rep.rules[0].unprovable.find((x) => x.reason === 'auth-enforcement');
  assert.ok(u, 'auth-enforcement terminal entry');
  assert.match(u.notes[0], /unprovable\(auth-enforcement\)/);
  assert.match(u.notes[0], /dev-profile/);
  // 执行面登记绝不冒充已授权：不存在任何 "proved-enforcement" 类通过
  const raw = stableStringify(rep);
  assert.ok(!/proved-enforcement|authorized=true/.test(raw));
});

test('R1: restricts=0 registered; xmeta auth face measured honestly; feat/STRICT registration faces', () => {
  const rep = buildFixture();
  const note = rep.rules[0].notes.find((n) => n.checkId === 'restricts-empty-registration');
  assert.ok(note && note.count === 0);
  const decl = rep.rules[0].notes.find((n) => n.checkId === 'declaration-face-registration');
  assert.ok(decl && /xmeta <auth> 声明面实测 files=0/.test(decl.note));
  assert.equal(rep.registrationFaces.featBindings.count, 1);
  assert.deepEqual(rep.registrationFaces.featBindings.ids, ['T-TODO-001']);
  assert.equal(rep.registrationFaces.configStrictErrorCodes.count, 2);
  assert.deepEqual(rep.registrationFaces.configZeroConsumerKeys, ['t.zero.consumer', 't.zero.consumer2']);
});

// -------- R2 --------

test('R2: voucher multiset pairing — invalid direction violated; one-sided pairing unproven; line orphan violated', () => {
  const rep = buildFixture();
  const r2 = rep.rules[1];
  const inv = r2.violated.find((x) => /voucher-template-invalid/.test(x.trace));
  assert.ok(inv, 'invalid direction witness');
  assert.match(inv.trace, /SIDEWAYS/);
  const orphan = r2.violated.find((x) => /voucher-template-line-orphan/.test(x.trace));
  assert.ok(orphan && orphan.line === 7, `orphan line=${orphan?.line}`);
  const unproven = r2.unprovable.find((x) => x.reason === 'voucher-balance-unproven');
  assert.ok(unproven, 'one-sided multiset → unproven');
  assert.match(unproven.notes[0], /debit=\[AMOUNT\] credit=\[TOTAL\]/);
  const t1 = r2.measured.voucherPerTemplate.find((t) => t.id === '1');
  assert.equal(t1.state, 'invalid');
  assert.equal(t1.pairState, 'one-sided');
  const t3 = r2.measured.voucherPerTemplate.find((t) => t.id === '3');
  assert.equal(t3.state, 'unproven');
});

test('R2: inactive template IS_ACTIVE=false → exempt-legacy skipped, never violated; MC-09 authority dual-recorded', () => {
  const rep = buildFixture();
  const r2 = rep.rules[1];
  const skipped = r2.skipped.find((s) => s.reason === 'exempt-legacy-inactive-template');
  assert.ok(skipped, 'exempt-legacy candidate registered');
  assert.match(skipped.notes[0], /VT-B/);
  assert.match(skipped.notes[0], /IS_ACTIVE=false/);
  for (const w of r2.violated) assert.ok(!/VT-B/.test(w.trace), `停用模板不得 violated: ${w.trace}`);
  const mc09 = rep.crossCheck.mc09;
  assert.ok(mc09, 'MC-09 crossCheck present');
  assert.ok(mc09.mc09Authority.perTemplate.length === 2);
  assert.ok(Array.isArray(mc09.mc09FindingsConsumed) && mc09.mc09FindingsConsumed.length === 1);
  assert.match(mc09.authorityNote, /权威/);
});

test('R2: BOM cycle → violated witness; aligned face vs MC-08', () => {
  const clean = buildFixture();
  assert.equal(clean.crossCheck.mc08.alignment, 'aligned');
  assert.equal(clean.rules[1].measured.bomFace.cycles, 0);
  const rep = buildFixture({ erp: fixtureErpWithBomCycle() });
  const w = rep.rules[1].violated.find((x) => /bom-cycle/.test(x.trace));
  assert.ok(w, 'cycle witness');
  assert.match(w.trace, /1 -> 1/);
  assert.equal(rep.crossCheck.mc08.alignment, 'divergent');
});

test('R2: seed column head dangling → violated witness; dict literal out-of-domain → violated; unresolved entity → unprovable', () => {
  const rep = buildFixture();
  const r2 = rep.rules[1];
  const dang = r2.violated.find((x) => /seed-column-dangling/.test(x.trace) && x.trace.includes('danglingCol'));
  assert.ok(dang, 'dangling column witness');
  assert.match(dang.subjectId, /entity:app\.t\.dao\.entity\.Todo\.field:danglingCol/);
  const lit = r2.violated.find((x) => /seed-literal-out-of-domain/.test(x.trace));
  assert.ok(lit, 'out-of-domain literal witness');
  assert.match(lit.trace, /2 个行字面量出域/);
  assert.match(lit.trace, /"OK"/);
  assert.match(lit.trace, /dict "t\/todo-status" 值域 \[CREDIT, DEBIT\]/);
  // 未解析实体（Task 无 seed CSV → 无事；zz-sequence.sql 非 CSV 跳过）
  assert.equal(r2.denominator.initDataCsvFiles, 5);
  assert.equal(r2.denominator.seedEntityResolved, 1);
});

test('R2: WI4 R4 DDL face consumed not rescanned; config zero-consumer note registered', () => {
  const rep = buildFixture();
  const note = rep.rules[1].notes.find((n) => n.checkId === 'wi4-r4-ddl-consumed');
  assert.ok(note, 'R4 consumption note');
  assert.match(note.note, /crossDialectColumnSetEqual=1/);
  assert.match(note.note, /不重扫/);
  const cfg = rep.rules[1].notes.find((n) => n.checkId === 'config-zero-consumer-registration');
  assert.ok(cfg && cfg.count === 2);
});

// -------- 单元面 --------

test('unit: parseCsvRows / parseSeedCsv / column & table naming / multisetPairState / parseActionAuthResources / collectViewMutations', () => {
  assert.deepEqual(parseCsvRows('a,b\n"x,y",z\n'), [['a', 'b'], ['x,y', 'z']]);
  const csv = parseSeedCsv('ID,IS_ACTIVE\n1,true\n');
  assert.deepEqual(csv.header, ['ID', 'IS_ACTIVE']);
  assert.deepEqual(csv.dataRows.map((r) => [r.line, r.cells]), [[2, ['1', 'true']]]);
  assert.equal(columnToField('ACCT_SCHEMA_ID'), 'acctSchemaId');
  assert.equal(columnToField('ID'), 'id');
  assert.equal(tableNameToEntityShort('erp_fin_voucher_template'), 'ErpFinVoucherTemplate');
  assert.equal(tableNameToEntityShort('nop_auth_user'), 'NopAuthUser');
  assert.equal(multisetPairState(['AMOUNT'], ['TOTAL']), 'one-sided');
  assert.equal(multisetPairState(['amount '], ['AMOUNT']), 'balanced');
  assert.equal(multisetPairState([], []), 'both-empty');
  const auth = parseActionAuthResources(appActionAuth);
  assert.equal(auth.resources.length, 2);
  assert.equal(auth.resources[1].id, 'Todo-main');
  assert.equal(auth.resources[0].component, 'layouts/default/index');
  const muts = collectViewMutations(todoView);
  assert.deepEqual(muts.map((m) => [m.entity, m.action, m.line]), [['Todo', 'submitForApproval', 4]]);
});

// -------- 确定性 --------

test('determinism: two builds byte-identical, stable runId, no clock keys', () => {
  const a = stableStringify(buildFixture());
  const b = stableStringify(buildFixture());
  assert.equal(a, b);
  const rep = JSON.parse(a);
  assert.match(rep.runId, /^[0-9a-f]{64}$/);
  for (const k of ['generatedAt', 'timestamp', 'now', 'date']) {
    assert.ok(!(k in rep), `clock key ${k} present`);
  }
});

// -------- CLI --------

test('CLI: --out into analyzed refused exit 2 with zero write', () => {
  const CLI = path.join(TOOLS, 'e5-auth-conservation-engine.mjs');
  const out = path.join(TOOLS, '..', 'analyzed', 'e5-auth-must-not-exist.json');
  const r = spawnSync('node', [CLI, '--erp-root', ERP_ROOT, '--schema-root', TOOLS, '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 2, `exit=${r.status} stderr=${r.stderr}`);
  assert.match(r.stderr, /output path refused/);
  assert.equal(fs.existsSync(out), false, 'zero write into analyzed/');
});

test('CLI: runCli is exported and refuses unknown args exit 2', () => {
  const origExit = process.exit;
  let code = null;
  process.exit = (c) => { code = c; throw new Error('__exit__'); };
  const origErr = process.stderr.write.bind(process.stderr);
  process.stderr.write = () => true;
  try {
    runCli(['node', 'e5-auth', '--bogus']);
  } catch (e) {
    assert.equal(e.message, '__exit__');
  } finally {
    process.exit = origExit;
    process.stderr.write = origErr;
  }
  assert.equal(code, 2);
});

// -------- 真实语料集成（ERP committed c889aab2f） --------

test('real corpus: 1230 grants / 1010 exposures / sitemap 515+345 / auth faces 58+39 / MC authority / config / R4 / head divergence', () => {
  const erp = new GitErpSource({ erpRoot: ERP_ROOT, commit: DEFAULT_ERP_COMMIT });
  const T = (p) => path.join(TOOLS, p);
  const rep = buildE5AuthConservation({
    erp, erpCommit: DEFAULT_ERP_COMMIT, erpHeadObserved: erp.headShort(),
    factModel: JSON.parse(fs.readFileSync(T('data/dsl-semantic-view/dsl-fact-model.json'), 'utf8')),
    consistencyReport: JSON.parse(fs.readFileSync(path.join(TOOLS, '..', 'analyzed/erp-model/consistency-report.json'), 'utf8')),
    runtimeAnalysis: JSON.parse(fs.readFileSync(path.join(TOOLS, '..', 'analyzed/erp-runtime/runtime-analysis.json'), 'utf8')),
    sitemapSummary: JSON.parse(fs.readFileSync(path.join(TOOLS, '..', 'analyzed/erp-runtime/sitemap-summary.json'), 'utf8')),
    configKeys: JSON.parse(fs.readFileSync(path.join(TOOLS, '..', 'analyzed/erp-config/config-keys.json'), 'utf8')),
    e1Verdicts: JSON.parse(fs.readFileSync(T('data/dsl-semantic-view/e1-verdicts.json'), 'utf8')),
  });
  const r1 = rep.rules[0];
  assert.equal(r1.denominator.grantsTotal, 1230);
  assert.equal(r1.denominator.exposuresTotal, 1010);
  assert.equal(r1.denominator.restricts, 0);
  assert.equal(r1.denominator.sitemapNodesMerged, 515);
  assert.equal(r1.denominator.sitemapPageResourcesMerged, 345);
  assert.equal(r1.denominator.actionAuthFiles, 58);
  assert.equal(r1.denominator.dataAuthFiles, 39);
  assert.equal(rep.crossCheck.sitemapAuthorityDualFace.mergedNodeCount, 515);
  assert.equal(rep.crossCheck.configKeysAuthority.zeroConsumer, 56);
  assert.equal(rep.crossCheck.configKeysAuthority.strictErrorCodes, 861);
  assert.equal(rep.crossCheck.mc08.mc08Authority.cycles, 0);
  assert.equal(rep.crossCheck.mc08.alignment, 'aligned');
  assert.ok(rep.crossCheck.mc09.mc09Authority.perTemplate.length === 2);
  assert.equal(rep.crossCheck.mc09.mc09Authority.perTemplate[0].code, 'VT-EXPENSE-CLAIM');
  assert.equal(rep.crossCheck.mc09.mc09Authority.perTemplate[1].code, 'VT-NOTE-RECEIVED');
  assert.ok(rep.rules[1].denominator.e1R4Consumed);
  assert.equal(rep.erpHeadObserved, '0a922ee97');
  assert.equal(rep.headDivergence.disposition, 'unprovable(head-divergence)');
  assert.ok(reasonSet(r1, 'unprovable').has('auth-enforcement'));
  assert.ok(r1.denominator.viewFilesScanned > 700);
  assert.ok(r1.denominator.viewMutationSites > 0);
  // BOM 真实种子：MC-08 nodes=4 edges=3 cycles=0 → aligned
  assert.equal(rep.rules[1].measured.bomFace.nodes, 4);
  assert.equal(rep.rules[1].measured.bomFace.edges, 3);
  // 凭证真实种子 pinned 面：模板 2 停用 → exempt-legacy
  const skipped = rep.rules[1].skipped.find((s) => s.reason === 'exempt-legacy-inactive-template');
  assert.ok(skipped, 'VT-NOTE-RECEIVED exempt-legacy');
  assert.ok(rep.rules[1].denominator.initDataCsvFiles === 372, `initDataCsvFiles=${rep.rules[1].denominator.initDataCsvFiles}`);
});
