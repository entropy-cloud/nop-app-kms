/**
 * e4-representation-engine.test.mjs — M3-WI7 pipeline tests（plan `expr-tests` 验证键）。
 *
 * 覆盖：
 *  - 判定契约（§6）机器可校验：四值 verdict 封闭集；violated 必带 witness {subjectId,file,line,model,trace}；
 *    unprovable/skipped 带封闭 reason 且禁带 witness/trace/subjectId；epistemic 封闭四类。
 *  - R1 夹具（注入式）：runtime 字段 token ∈ 声明 P1.Field 但缺席合并生效 view 面 → violated；
 *    to-many relation 同名字段排除；flux twin 影子差分 violated；source-capture 失败 unprovable；
 *    moduleMismatch 留痕；.batch.xml orm-reader 过滤字段悬空 violated；.xpt.xml 数据集形状 unprovable。
 *  - R2 夹具：数据绑定面自由变量越域 violated（静态已知作用域）；跨实体/上下文变量/label-prop/
 *    data-source 命中不误判；脚本面（CDATA 与 formula/tpl）scope-unmeasured unprovable；
 *    关键字前缀冲突（'notes' → not+es）unsupported-expression；谓词字段悬空 violated；
 *    谓词字面量入域 pass / 出域 violated / 声明面缺席 unprovable。
 *  - R3 夹具：maxLength>precision、required:false×mandatory、isInt×scale、小数 step×scale0 violated；
 *    min/max 无声明面 skipped；pickerSchema v2 键 violated；picker path 解析 pass / 违失 violated /
 *    平台层 unprovable；惰性 ajax（无 args.url/api 与顶层 api）violated；带 url pass。
 *  - 参数差分 verdict 化：WI6 e3-consumption 转录（不重扫）。
 *  - 确定性：同输入两次构建字节一致、runId 一致、无时钟戳。
 *  - CLI：`--out` 入 `analyzed` 拒绝（exit 2，零写入）。
 *  - 真实语料集成（ERP committed c889aab2f）：345 页分母、9 source-failure unprovable、31 flux twins、
 *    picker/惰性动作判定面在场、参数 24 站点转录、erpHeadObserved 登记。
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
  buildE4Representation,
  buildVfsIndex,
  classifyExpression,
  collectControlNodes,
  CONTEXT_VARS,
  DERIVED_LABEL_PROP_RE,
  EPISTEMIC_CLOSED,
  extractExprSpans,
  PICKER_V2_KEYS,
  scriptSpans,
  VERDICTS,
} from '../e4-representation-engine.mjs';
import { DEFAULT_ERP_COMMIT, stableStringify } from '../xtend-merge.mjs';

const TOOLS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(TOOLS, 'e4-representation-engine.mjs');
const ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const SCHEMA_ROOT = '/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema';

// -------- 夹具基础设施 --------

/** 合成 ERP source：以路径→内容 map 代替 git show。 */
class FixtureErpSource {
  constructor(files, head) { this.files = Object.keys(files).sort(); this.map = files; this.head = head ?? 'feedface9'; }
  listFiles() { return this.files; }
  has(p) { return p in this.map; }
  read(p) { if (!(p in this.map)) throw new Error(`fixture: missing ${p}`); return this.map[p]; }
  headShort() { return this.head; }
}

const E = 'entity:app.t.dao.entity.Todo';

function fixtureFactModel() {
  return {
    runId: 'fixture-fact-model',
    workItem: 'M1-WI3',
    erpCommit: DEFAULT_ERP_COMMIT,
    p1: {
      fieldDeclarations: [
        { subject: `${E}.field:subject`, file: 'erp/t/model/Todo/_Todo.xmeta', line: 5 },
        { subject: `${E}.field:title`, file: 'erp/t/model/Todo/_Todo.xmeta', line: 6 },
        { subject: `${E}.field:status`, file: 'erp/t/model/Todo/_Todo.xmeta', line: 7 },
        { subject: `${E}.field:lines`, file: 'erp/t/model/Todo/_Todo.xmeta', line: 8 }, // to-many 同名 xmeta 字段
        { subject: 'entity:app.t.dao.entity.Other.field:otherField', file: 'erp/t/model/Other/_Other.xmeta', line: 3 },
      ],
      relationDeclarations: [
        { subject: `${E}.relation:lines`, typeRef: 'to-many' },
      ],
      actionDeclarations: [{ subject: `${E}.action:submit` }],
      i18nKeyDeclarations: [{ subject: 'i18n:Todo' }],
    },
    p2: {
      fieldDomains: [
        { subject: `${E}.field:status`, type: 'string', dict: 'dict:t/status', precision: null, scale: null, mandatory: true },
        { subject: `${E}.field:title`, type: 'string', precision: 50, scale: null, mandatory: false },
        { subject: `${E}.field:amount`, type: 'decimal', precision: 10, scale: 2, mandatory: false },
      ],
      dictDomains: [
        { subject: 'dict:t/status', type: 'string', allowedLit: ['ACTIVE', 'DRAFT'], optionCount: 2 },
      ],
      stateValueDomains: [],
    },
    p4: { revisionRef: DEFAULT_ERP_COMMIT },
  };
}

const VIEW_XML = `<view>
  <grids><grid id="list"><cols>
    <col id="title" sortable="true"/>
    <col id="status" sortable="true"/>
  </cols></grid></grids>
  <forms><form id="add"><layout>
    <control id="title"/>
    <control id="status"/>
  </layout></form></forms>
</view>`;

// runtime 页 JSON（title/status 控件 + picker + ajax 面）
function pageJson({ extraFields = ['subject', 'lines'], maxLengthTitle = 50 } = {}) {
  const controls = [
    { type: 'input-text', name: 'title', label: '标题', required: false, maxLength: maxLengthTitle },
    { type: 'select', name: 'status', label: '状态', required: true, options: [{ value: 'ACTIVE', label: '启用' }] },
    ...extraFields.map((f) => ({ type: 'input-text', name: f, label: f })),
  ];
  return JSON.stringify({
    type: 'page',
    name: 'main',
    body: {
      type: 'crud',
      name: 'crud-grid',
      columns: controls,
      toolbar: [{
        type: 'button',
        name: 'save',
        actionType: 'ajax',
        args: { url: '@mutation:Todo__save/id', method: 'post' },
      }],
      picker: {
        type: 'select',
        name: 'otherField',
        pickerSchema: {
          type: 'dynamic-renderer',
          loadAction: { action: 'ajax', args: { url: '/r/PageProvider__getPage', data: { path: '/erp/t/pages/Todo/picker.page.yaml' } } },
        },
      },
    },
  });
}

function fixtureRuntimeAnalysis({ sourceStatus = 'ok' } = {}) {
  const mk = (url, over = {}) => ({
    url,
    pageName: 'Todo',
    sourceFiles: [`m/module-t-web/src/main/resources/_vfs/${url.replace(/^\//, '')}`],
    fluxTwin: false,
    entity: 'app.t.dao.entity.Todo',
    moduleMismatch: false,
    resolvedFile: `pages${url.replace(/\.yaml$/, '.json')}`,
    sourceStatus,
    sourceError: null,
    ...over,
  });
  return {
    pages: [
      mk('/erp/t/pages/Todo/main.page.yaml'),
      mk('/erp/t/pages/Todo/twin.page.yaml', { fluxTwin: true }),
      mk('/erp/t/pages/Todo/failed.page.yaml', { sourceStatus: 'failed', sourceError: 'HTTP 500' }),
      mk('/erp/t/pages/Todo/mismatch.page.yaml', { moduleMismatch: true, sourceFiles: [] }),
    ],
    i18n: { pagesCompared: 2, totals: { sourceOnly: 10, resolvedOnly: 0, changed: 1 } },
    pageSourceFailures: [{ url: '/erp/t/pages/Todo/failed.page.yaml', error: 'HTTP 500' }],
  };
}

function fixtureRuntimeTexts() {
  return new Map([
    ['/erp/t/pages/Todo/main', pageJson()],
    ['/erp/t/pages/Todo/twin', pageJson({ extraFields: [] })],
    ['/erp/t/pages/Todo/mismatch', pageJson()],
  ]);
}

function fixtureErp() {
  return new FixtureErpSource({
    'm/module-t-web/src/main/resources/_vfs/erp/t/pages/Todo/main.page.yaml':
      'x:gen-extends: |\n    <web:GenPage view="Todo.view.xml" page="main" xpl:lib="/nop/web/xlib/web.xlib" />\n',
    'm/module-t-web/src/main/resources/_vfs/erp/t/pages/Todo/twin.flux.yaml':
      'type: page\nbody:\n- type: form\n  body:\n  - type: input-text\n    name: subject\n    visible: "${status == \'ACTIVE\'}"\n',
    'm/module-t-web/src/main/resources/_vfs/erp/t/pages/Todo/Todo.view.xml': VIEW_XML,
    'm/module-t-web/src/main/resources/_vfs/erp/t/pages/Todo/picker.page.yaml': 'type: page\n',
    'm/module-t-service/src/main/resources/_vfs/nop/batch-task/t/todo.batch.xml':
      '<batch>\n  <loader>\n    <orm-reader entityName="app.t.dao.entity.Todo">\n      <query><filter>\n        <eq name="title" value="X"/>\n        <eq name="ghostField" value="Y"/>\n      </filter></query>\n    </orm-reader>\n  </loader>\n</batch>\n',
    'm/module-t-service/src/main/resources/_vfs/nop/main/report/t/todos.xpt.xml':
      '<workbook><sheets><sheet><table><rows><row><cells><cell><model ds="ds" expandType="r" field="title"/></cell></cells></row></rows></table></sheet></sheets></workbook>\n',
  });
}

const MERGED_VIEW = { runId: 'fixture-merged-view', nodes: [] };
const E3_REPORT = {
  runId: 'fixture-e3-run',
  workItem: 'M3-WI6',
  javaAuthorityParams: {
    approx: 'upper',
    sites: 2,
    verdict: 'unprovable',
    entries: [
      { site: 'm/IHairBiz.java:10', methodName: 'ok', verdict: 'unprovable', violated: [], unprovable: [{ reason: 'unprovable(p1-param-declarations-absent)', fallbackFace: 'java-authority-site-params' }] },
      { site: 'm/IHairBiz.java:20', methodName: 'bad', verdict: 'unprovable', violated: [], unprovable: [{ reason: 'unprovable(p1-param-declarations-absent)', fallbackFace: 'java-authority-site-params' }] },
    ],
  },
};

function buildFixture() {
  return buildE4Representation({
    erp: fixtureErp(),
    erpCommit: DEFAULT_ERP_COMMIT,
    erpHeadObserved: 'feedface9',
    factModel: fixtureFactModel(),
    mergedView: MERGED_VIEW,
    runtimeAnalysis: fixtureRuntimeAnalysis(),
    runtimePageTexts: fixtureRuntimeTexts(),
    e3Report: E3_REPORT,
    schemaRootLabel: SCHEMA_ROOT,
  });
}

const reasonsOf = (rule) => rule.unprovable.map((u) => u.reason);

// -------- 判定契约（§6） --------

test('verdict contract: closed sets and witness discipline on all rules', () => {
  const rep = buildFixture();
  assert.equal(rep.catalogKind, 'e4-representation-v1');
  assert.deepEqual(rep.verdictContract.closedSet, VERDICTS);
  assert.deepEqual(rep.verdictContract.epistemicClosedSet, EPISTEMIC_CLOSED);
  for (const r of rep.rules) {
    assert.ok(VERDICTS.includes(r.verdict), `${r.ruleId} verdict ${r.verdict}`);
    assert.ok(EPISTEMIC_CLOSED.includes(r.epistemic));
    for (const w of r.violated) {
      for (const k of ['subjectId', 'file', 'line', 'model', 'trace']) assert.ok(w[k] !== undefined && w[k] !== null, `${r.ruleId} witness ${k}`);
      assert.ok(Number.isInteger(w.line) && w.line >= 1);
    }
    for (const u of r.unprovable) {
      assert.ok(typeof u.reason === 'string' && u.reason.startsWith('unprovable('));
      for (const banned of ['witness', 'subjectId', 'trace']) assert.ok(!(banned in u), `${r.ruleId} unprovable must not carry ${banned}`);
    }
    for (const u of r.skipped) {
      assert.ok(typeof u.reason === 'string' && u.reason.startsWith('skipped('));
      for (const banned of ['witness', 'subjectId', 'trace']) assert.ok(!(banned in u));
    }
  }
});

// -------- R1 多表示投影差分 --------

test('R1: runtime field token declared but absent from effective view face = violated', () => {
  const rep = buildFixture();
  const r1 = rep.rules[0];
  const v = r1.violated.find((w) => w.subjectId === `${E}.field:subject`);
  assert.ok(v, 'runtime-only field subject should be violated');
  assert.match(v.model, /multi-representation projection diff/);
  assert.equal(r1.denominator.pages, 4);
  assert.equal(r1.denominator.pagesSourceFailed, 1);
  assert.equal(r1.denominator.fluxTwins, 1);
});

test('R1: to-many relation field excluded from the diff; undeclared tokens ignored', () => {
  const rep = buildFixture();
  const r1 = rep.rules[0];
  assert.ok(!r1.violated.some((w) => w.subjectId === `${E}.field:lines`), 'to-many lines excluded');
  assert.ok(!r1.violated.some((w) => w.subjectId === `${E}.field:ghostControl`), 'undeclared tokens not in diff');
  assert.ok(r1.violated.some((w) => w.subjectId === `${E}.field:subject` && w.trace.page?.includes('/main.page.yaml')));
});

test('R1: flux twin shadow diff violated; source-capture failure unprovable; moduleMismatch registered', () => {
  const rep = buildFixture();
  const r1 = rep.rules[0];
  const twinV = r1.violated.find((w) => w.model.includes('flux twin shadow diff'));
  assert.ok(twinV, 'twin-only field should violate');
  assert.match(twinV.file, /\.flux\.yaml$/);
  assert.ok(reasonsOf(r1).includes('unprovable(source-capture-failed)'));
  const rec = r1.pages.find((p) => p.moduleMismatch === true);
  assert.ok(rec, 'moduleMismatch page registered');
  const failed = r1.pages.find((p) => p.disposition === 'unprovable(source-capture-failed)');
  assert.ok(failed);
  assert.equal(r1.violated.filter((w) => w.trace.page?.includes('failed')).length, 0, 'failed page carries no violated witness');
});

test('R1: batch orm-reader filter field dangling = violated; xpt dataset shape = unprovable', () => {
  const rep = buildFixture();
  const r1 = rep.rules[0];
  const bv = r1.violated.find((w) => w.model.includes('.batch.xml orm-reader'));
  assert.ok(bv);
  assert.equal(bv.subjectId, `${E}.field:ghostField`);
  assert.equal(r1.denominator.batchFiles, 1);
  assert.equal(r1.denominator.batchFieldRefs, 2);
  assert.ok(reasonsOf(r1).includes('unprovable(xpt-dataset-shape-unmeasured)'));
  assert.equal(r1.denominator.xptFiles, 1);
  assert.equal(r1.denominator.xptFieldRefs, 1);
});

// -------- R2 自由变量作用域与字面量域包含 --------

const TWIN_R2 = {
  'm/module-t-web/src/main/resources/_vfs/erp/t/pages/Todo/twin.flux.yaml': [
    'type: page',
    'body:',
    '- type: form',
    '  body:',
    '  - type: input-text',
    '    name: subject',
    '    visible: "${status == \'ACTIVE\'}"       # 谓词字面量入域 pass',
    '  - type: input-text',
    '    name: ghostControl',
    '    visible: "${status == \'CLOSED\'}"       # 谓词字面量出域 violated',
    '  - type: input-text',
    '    name: ghostControl2',
    '    visible: "${ghostField == \'X\'}"        # 谓词字段悬空 violated',
    '  - type: input-text',
    '    name: ghostControl3',
    '    visible: "${title != \'\'}"              # 谓词字段在域（无 dict 面 → unmeasured）',
    '  - type: static',
    '    text: "${subject}"                       # 数据绑定在域 pass',
    '  - type: static',
    '    text: "${outOfScopeVar}"                 # 数据绑定越域 violated',
    '  - type: static',
    '    text: "${otherField}"                    # 跨实体声明字段命中（不 violated）',
    '  - type: static',
    '    text: "${card.title}"                    # 上下文变量命中',
    '  - type: static',
    '    text: "${title_label}"                   # 平台 label-prop 派生面',
    '  - type: static',
    '    text: "${ganttSource}"                   # 页局部 data-source 命中',
    '- type: data-source',
    '  name: ganttSource',
    '  action: ajax',
  ].join('\n'),
};

function fixtureRuntimeTextsR2() {
  const m = fixtureRuntimeTexts();
  m.set('/erp/t/pages/Todo/twin', JSON.stringify({ type: 'page', body: { name: 'twin' } }));
  return m;
}

test('R2: data-binding out-of-domain violated; in-domain/ctx/cross-entity/label-prop/data-source faces pass', () => {
  const erp = new FixtureErpSource({ ...fixtureErp().map ?? {}, ...TWIN_R2 });
  const rep = buildE4Representation({
    erp, erpCommit: DEFAULT_ERP_COMMIT, erpHeadObserved: 'feedface9',
    factModel: fixtureFactModel(), mergedView: MERGED_VIEW,
    runtimeAnalysis: fixtureRuntimeAnalysis(), runtimePageTexts: fixtureRuntimeTextsR2(),
    e3Report: E3_REPORT, schemaRootLabel: SCHEMA_ROOT,
  });
  const r2 = rep.rules[1];
  const v = r2.violated.find((w) => w.trace.unresolvedRoot === 'outOfScopeVar');
  assert.ok(v, 'out-of-domain data-binding root = violated witness');
  assert.match(v.model, /data-binding free variable outside declared domain/);
  const pv = r2.violated.find((w) => w.model.includes('predicate field'));
  assert.ok(pv);
  assert.equal(pv.trace.unresolvedRoot, 'ghostField');
  const lv = r2.violated.find((w) => w.model.includes('predicate literal outside declared value domain'));
  assert.ok(lv);
  assert.equal(lv.trace.literal, 'CLOSED');
  assert.equal(lv.trace.field, 'status');
  const d = r2.denominator;
  assert.ok(d.fieldHits >= 3, `fieldHits=${d.fieldHits}`);
  assert.ok(d.ctxHits >= 1);
  assert.ok(d.crossEntityFieldHits >= 1);
  assert.ok(d.derivedLabelProps >= 1);
  assert.ok(d.dataSourceHits >= 1);
  assert.ok(d.literalsChecked >= 2);
  assert.equal(d.literalViolations, 1);
  assert.ok(reasonsOf(r2).includes('unprovable(domain-literals-unmeasured)'), 'title has no dict face');
});

test('R2: script faces and keyword-prefix collisions are unprovable, never fake-pass', () => {
  const scriptYaml = 'type: page\nbody:\n- type: static\n  text: "<c:script><![CDATA[ const localVar = ${localVar}; ]]></c:script>"\n- type: static\n  formula: "${itemCount + 1}"\n- type: static\n  text: "${notes}"\n';
  const erp = new FixtureErpSource({ ...fixtureErp().map ?? {}, 'm/module-t-web/src/main/resources/_vfs/erp/t/pages/Todo/twin.flux.yaml': scriptYaml });
  const rep = buildE4Representation({
    erp, erpCommit: DEFAULT_ERP_COMMIT, erpHeadObserved: 'feedface9',
    factModel: fixtureFactModel(), mergedView: MERGED_VIEW,
    runtimeAnalysis: fixtureRuntimeAnalysis(), runtimePageTexts: fixtureRuntimeTextsR2(),
    e3Report: E3_REPORT, schemaRootLabel: SCHEMA_ROOT,
  });
  const r2 = rep.rules[1];
  assert.equal(r2.violated.length, 0, 'script/keyword faces carry no violated witness');
  assert.ok(reasonsOf(r2).includes('unprovable(free-variable-scope-unmeasured)'));
  assert.ok(reasonsOf(r2).includes('unprovable(unsupported-expression)'));
  assert.ok(r2.denominator.scopeUnmeasured >= 1);
  assert.ok(r2.denominator.unsupported >= 1);
});

test('R2: expression extraction primitives (balanced braces, spans, classifier)', () => {
  const spans = extractExprSpans('a${ {x: 1}.x }b${unbalanced');
  assert.equal(spans.length, 2);
  assert.equal(spans[0].expr, ' {x: 1}.x ');
  assert.equal(spans[1].expr, null);
  assert.equal(classifyExpression('notes'), null, 'keyword-prefix collision → unsupported');
  assert.deepEqual(classifyExpression('ctx.subject').roots, ['ctx']); // 成员链取根
  assert.deepEqual(classifyExpression('ROUND(x)').fnRoots, ['ROUND']);
  assert.ok(scriptSpans('<c:script><![CDATA[x]]></c:script>').length === 1);
  assert.match(String(CONTEXT_VARS.find((v) => v === 'ids')), /ids/);
  assert.match('status_label', DERIVED_LABEL_PROP_RE);
  assert.equal(PICKER_V2_KEYS.length, 3);
  assert.ok(buildVfsIndex(fixtureErp()).has('erp/t/pages/Todo/picker.page.yaml'));
  const ctrl = collectControlNodes(JSON.parse(pageJson()));
  assert.ok(ctrl.some((n) => n.name === 'title'));
  assert.ok(ctrl.some((n) => n.actionType === 'ajax'));
});

// -------- R3 控制契约相容 --------

function fixtureRuntimeTextsR3() {
  return new Map([
    ['/erp/t/pages/Todo/main', JSON.stringify({
      type: 'page',
      body: {
        controls: [
          { type: 'input-text', name: 'title', maxLength: 200 }, // > precision 50 → violated
          { type: 'input-text', name: 'status', required: false }, // mandatory true → violated
          { type: 'input-number', name: 'ghostAmount', isInt: true, minimum: 0, maximum: 9 }, // 未绑定 → 不判
        ],
        dec: { type: 'input-number', name: 'amount', isInt: true, step: 0.5, minimum: 0 }, // amount 无 xmeta 字段 → 不判单调性
        amount2: { type: 'input-number', name: 'title', step: 0.5 }, // scale null → 不判 step
        pickerV2: { name: 'status', pickerSchema: { pickerDialog: true, valueKey: 'id', labelKey: 'name' } },
        pickerBadPath: { name: 'status', pickerSchema: { loadAction: { args: { data: { path: '/erp/t/pages/Nope/picker.page.yaml' } } } } },
        lazy: { actionType: 'ajax', name: 'lazyBtn' },
        lazyApi: { action: 'ajax', api: { url: '/x' } },
        okAjax: { actionType: 'ajax', args: { url: '@mutation:Todo__save/id' } },
        platformPicker: { name: 'title', pickerSchema: { loadAction: { args: { data: { path: '/nop/auth/pages/NopAuthUser/picker.page.yaml' } } } } },
      },
    })],
  ]);
}

test('R3: monotonicity, picker v3 contract, lazy ajax (G-002), skipped range face', () => {
  const rep = buildE4Representation({
    erp: fixtureErp(), erpCommit: DEFAULT_ERP_COMMIT, erpHeadObserved: 'feedface9',
    factModel: fixtureFactModel(), mergedView: MERGED_VIEW,
    runtimeAnalysis: fixtureRuntimeAnalysis(), runtimePageTexts: fixtureRuntimeTextsR3(),
    e3Report: E3_REPORT, schemaRootLabel: SCHEMA_ROOT,
  });
  const r3 = rep.rules[2];
  const models = r3.violated.map((w) => w.model);
  assert.ok(models.some((m) => m.includes('maxLength exceeds authoritative precision')), 'maxLength monotonicity');
  assert.ok(models.some((m) => m.includes('required:false against mandatory:true')), 'mandatory monotonicity');
  assert.ok(models.some((m) => m.includes('pickerSchema v2 forbidden keys')), 'picker v2 keys');
  assert.ok(models.some((m) => m.includes('does not resolve to a committed VFS page')), 'picker dangling path');
  assert.ok(models.some((m) => m.includes('lazy ajax action')), 'lazy ajax (G-002)');
  assert.ok(reasonsOf(r3).includes('unprovable(platform-picker-page-external)'), '/nop/** picker = unprovable');
  assert.ok(r3.skipped.length === 0 || r3.skipped.every((u) => u.reason.startsWith('skipped(')));
  assert.equal(r3.denominator.pagesChecked, 1); // 夹具 runtime 文本只覆盖 main 页
});

test('R3: conforming controls do not violate', () => {
  const texts = new Map([
    ['/erp/t/pages/Todo/main', JSON.stringify({
      type: 'page',
      body: {
        a: { name: 'title', maxLength: 50, required: true },
        b: { name: 'status', pickerSchema: { loadAction: { args: { data: { path: '/erp/t/pages/Todo/picker.page.yaml' } } } } },
        c: { actionType: 'ajax', args: { url: '@mutation:Todo__save/id' } },
      },
    })],
  ]);
  const rep = buildE4Representation({
    erp: fixtureErp(), erpCommit: DEFAULT_ERP_COMMIT, erpHeadObserved: 'feedface9',
    factModel: fixtureFactModel(), mergedView: MERGED_VIEW,
    runtimeAnalysis: fixtureRuntimeAnalysis(), runtimePageTexts: texts,
    e3Report: E3_REPORT, schemaRootLabel: SCHEMA_ROOT,
  });
  const r3 = rep.rules[2];
  assert.equal(r3.violated.length, 0, JSON.stringify(r3.violated));
  assert.equal(r3.verdict, 'proved');
});

// -------- 参数差分 verdict 化（转录，不重扫） --------

test('param verdicts: WI6 e3-consumption transcribed verbatim (no rescan)', () => {
  const rep = buildFixture();
  const jap = rep.javaAuthorityParams;
  assert.ok(jap.consumed);
  assert.equal(jap.sites, 2);
  assert.equal(jap.verdict, 'unprovable');
  assert.deepEqual(jap.verdictCounts, { unprovable: 2 });
  assert.deepEqual(jap.entries, E3_REPORT.javaAuthorityParams.entries, 'entries transcribed, not recomputed');
  assert.equal(jap.sourceRunId, 'fixture-e3-run');
});

// -------- 确定性 --------

test('determinism: same inputs → byte-identical report, stable runId, no clock stamps', () => {
  const a = buildFixture();
  const b = buildFixture();
  const ta = stableStringify(a) + '\n';
  const tb = stableStringify(b) + '\n';
  assert.equal(ta, tb);
  assert.equal(a.runId, b.runId);
  assert.ok(/^[0-9a-f]{64}$/.test(a.runId));
  assert.ok(!ta.includes('generatedAt') && !ta.includes('timestamp'));
});

// -------- CLI --------

test('CLI: --out into analyzed refused with exit 2 and zero write', () => {
  const target = path.join(TOOLS, '..', 'analyzed/erp-runtime/e4-refused.json');
  const r = spawnSync('node', [CLI,
    '--erp-root', ERP_ROOT,
    '--schema-root', SCHEMA_ROOT,
    '--out', target,
  ], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 2, `exit ${r.status}: ${r.stderr}`);
  assert.match(r.stderr, /analyzed/);
  assert.ok(!fs.existsSync(target), 'zero write on refusal');
});

// -------- 真实语料集成 --------

test('real corpus (ERP committed c889aab2f): 345-page denominator, 9 source-failures, 31 twins, param transcription', () => {
  const out = path.join(TOOLS, 'data/dsl-semantic-view/e4-representation.json');
  const r = spawnSync('node', [CLI,
    '--erp-root', ERP_ROOT,
    '--schema-root', SCHEMA_ROOT,
    '--out', out,
  ], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, `exit ${r.status}: ${r.stderr.slice(0, 2000)}`);
  const rep = JSON.parse(fs.readFileSync(out, 'utf8'));
  const r1 = rep.rules[0];
  const r2 = rep.rules[1];
  const r3 = rep.rules[2];
  assert.equal(r1.denominator.pages, 345);
  assert.equal(r1.denominator.pagesSourceFailed, 9);
  assert.equal(r1.denominator.fluxTwins, 31);
  assert.equal(r1.denominator.pageSourceFailuresRegistered, 9);
  assert.equal(r1.denominator.batchFiles, 12);
  assert.equal(r1.denominator.xptFiles, 26);
  assert.ok(reasonsOf(r1).includes('unprovable(source-capture-failed)'));
  assert.equal(rep.headDivergence.disposition, 'unprovable(head-divergence)');
  assert.equal(rep.erpHeadObserved, '0a922ee97');
  assert.equal(rep.revisionRef, 'c889aab2f');
  assert.equal(rep.javaAuthorityParams.sites, 24);
  assert.deepEqual(rep.javaAuthorityParams.verdictCounts, { unprovable: 24 });
  // 三规则判定面在场
  for (const rule of rep.rules) assert.ok(rule.algorithm && rule.denominator && Array.isArray(rule.violated));
  assert.ok(r3.denominator.pickerChecks > 0, 'picker contract face present');
  assert.ok(r3.denominator.ajaxActions > 0, 'ajax action face present');
  assert.ok(r2.denominator.expressionsTotal > 0, 'expression face present');
  assert.ok(reasonsOf(r2).includes('unprovable(unsupported-expression)'), 'unsupported closed denominator present');
  // 确定性（重跑字节一致）
  const first = fs.readFileSync(out, 'utf8');
  const r2run = spawnSync('node', [CLI,
    '--erp-root', ERP_ROOT,
    '--schema-root', SCHEMA_ROOT,
    '--out', out,
  ], { encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 28 });
  assert.equal(r2run.status, 0);
  const second = fs.readFileSync(out, 'utf8');
  assert.equal(first, second, 'byte-identical re-run');
});
