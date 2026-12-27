/**
 * e2-reference-engine.test.mjs — M2-WI5 pipeline tests（plan `ref-tests` 验证键）。
 *
 * 覆盖：
 *  - 判定契约（§6）机器可校验：四值 verdict 封闭集；violated 必带 witness {subjectId,file,line,model}；
 *    unprovable/skipped 带封闭 reason 且禁带 witness/trace/subjectId；epistemic / resolutionTier 封闭集。
 *  - R1 七类绑定夹具（注入式 erp source + 最小事实面/装配面）：
 *      inject id 精确 → literal/measured；类名唯一 → name-match/heuristic；类名多 bean id → 多义 violated
 *      witness；平台层目标 → unprovable（no-hit ≠ absent）。
 *      action-ref 三梯队：xbiz-declared（measured）/ codegen-crud（committed `_E.xbiz` 基座 ∧ 平台闭集，
 *      heuristic，永不升格）/ 未解析 → unprovable(bizmethod-surface-unmeasured)；`__x/y` token 后缀归一化。
 *      selection(dependsOn)：data-source 兄弟名 literal/measured；实体已发布字段 name-match/heuristic；
 *      未命中 → unprovable。
 *      xlib 静态登记：ERP 装配面 tag 命中 resolved；平台 lib → unprovable；XPL 不求值。
 *      i18n：声明组命中 measured；平台层 key → unprovable。
 *      dict：closed P2.dictDomains 面 miss → violated（悬空 witness 正例）；命中正例。
 *  - R2 夹具：inheritance 环 → violated witness（含自环）；未声明 invoke 目标 → unprovable 不伪造 violated。
 *  - R3 夹具：消费面 tier 'heuristic' × epistemic 'measured' 升格检出（violated + issue candidate）；
 *    gapsTotal 对账 diverged → issue-candidate（不静默）。
 *  - CLI：`--out` 入 `analyzed` 拒绝（exit 2，零写入）。
 *  - 真实语料集成（ERP committed c889aab2f）：三规则全出、inject 141/137/4 对齐、viewResolution 325 面
 *    逐边梯队一致、gapsTotal 109 逐项归因、heuristic 零升格、无时钟戳、重跑 runId/字节一致。
 *
 * 零依赖，Node >= 25。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { GitErpSource } from '../e1-declaration-engine.mjs';
import {
  buildBeanIndex,
  buildE2Verdicts,
  EPISTEMIC_CLOSED,
  findCycles,
  PLATFORM_CRUD_ACTIONS,
  RESOLUTION_TIERS,
  resolveActionRef,
  resolveInjectTarget,
  scanGeneratedBizEntities,
  VERDICTS,
} from '../e2-reference-engine.mjs';
import { DEFAULT_ERP_COMMIT, stableStringify } from '../xtend-merge.mjs';

const TOOLS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(TOOLS, 'e2-reference-engine.mjs');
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

function fixtureFactModel({ edges = [], featEdges = [] } = {}) {
  return {
    runId: 'fixture-fact-model',
    workItem: 'M1-WI3',
    p1: {
      actionDeclarations: [{ subject: 'entity:app.t.dao.entity.Todo.action:submit' }],
      fieldDeclarations: [
        { subject: 'entity:app.t.dao.entity.Todo.field:subject' },
        { subject: 'entity:app.t.dao.entity.Todo.field:title' },
      ],
      i18nKeyDeclarations: [{ subject: 'i18n:Todo' }],
    },
    p2: { dictDomains: [{ subject: 'dict:t/approve-status' }], fieldDomains: [] },
    p3: { edges, featEdges, resolutionTierPolicy: 'fixture' },
    p4: { revisionRef: 'c889aab2f' },
  };
}

function fixtureAssemblies({ extraBeans = [] } = {}) {
  return {
    actions: {
      actions: [
        { entity: 'Todo', name: 'submit', kind: 'mutation', file: 'm/module-t/.../Todo.xbiz', line: 5 },
        { entity: 'Todo', name: 'customApprove', kind: 'mutation', file: 'm/module-t/.../Todo.xbiz', line: 9 },
      ],
      byEntity: {},
    },
    beans: { files: [
      { file: 'm/module-t/beans/app.beans.xml', sourceScope: 'main', beans: [
        { id: 'app.t.dao.entity.Todo', class: 'app.t.dao.entity.Todo', line: 6 },
        ...extraBeans,
      ] },
    ] },
    xlib: { libs: [
      { file: 'app-erp-all/src/main/resources/_vfs/erp/xlib/control.xlib', tags: [{ name: 'view-amount', line: 30 }] },
    ] },
  };
}

const SB_REPORT_ALIGNED = {
  schemaVersion: 'string-bindings/v1',
  gapsTotal: 109,
  edgeCounts: { 'action-action': 90, 'action-bean': 141, 'feature-action': 80, 'view-action': 325 },
  viewResolution: { edges: 325, danglingEdges: 0, danglingTargets: [], mutationLines: 281, queryLines: 44, resolvedXbizDeclared: 144, resolvedBizModelAnnotation: 126, resolvedCodegenCrud: 55 },
  injectResolution: { lines: 141, targets: 122, resolvedTargets: 121, unresolvedEdgeCount: 4, unresolvedTargets: ['nopWorkflowManager'] },
  featureJoin: { bindings: 54, directActionBindings: 35, directEdges: 55, entityLevelBindings: 19, expandedEdges: 25, joinGaps: 15 },
};

function fixtureSb({ edges = [], report = SB_REPORT_ALIGNED } = {}) {
  return {
    sbEdges: edges,
    sbReport: report,
    sbResolution: { beans: [], note: 'fixture' },
    gapRegistry: { gaps: [
      ...Array.from({ length: 4 }, () => ({ kind: 'unresolved-inject', id: 'nopWorkflowManager', detail: 'x' })),
      ...Array.from({ length: 90 }, (_, i) => ({ kind: 'invoke-target-missing', id: `t#${i}`, detail: 'x' })),
      ...Array.from({ length: 15 }, (_, i) => ({ kind: 'feature-join-unmatched', id: `f#${i}`, detail: 'x' })),
    ] },
  };
}

const GEN_XBIZ = `<?xml version="1.0" ?>
<biz x:schema="/nop/schema/xbiz.xdef">
  <bizGen x:extends="super"><view-gen:DefaultBizGenExtends forEntity="true"/></bizGen>
</biz>`;

function fixtureErp({ extraFiles = {} } = {}) {
  return new FixtureErpSource({
    'module-t/erp-t-meta/src/main/resources/_vfs/erp/t/model/Todo/_Todo.xbiz': GEN_XBIZ,
    'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/Todo/_gen/_Todo.view.xml': `<view bizObjName="Todo">
  <x:gen-extends><view-gen:DefaultViewGenExtends xpl:lib="/nop/web/xlib/view-gen.xlib"/></x:gen-extends>
</view>`,
    'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/Todo/extra.view.xml': `<view>
  <x:post-extends><c:view-amount xpl:lib="/erp/xlib/control.xlib"/></x:post-extends>
  <gen>
    {
      type: 'data-source', name: 'dsMain',
      dependsOn: ['ghostField'],
    }
  </gen>
</view>`,
    'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/Todo/pick.flux.yaml': `body:
- type: data-source
  name: srcA
  dependsOn:
  - subject
  - srcA
`,
    ...extraFiles,
  });
}

function buildFixture({ edges, featEdges, sb, extraBeans, extraFiles, head } = {}) {
  const assemblies = fixtureAssemblies({ extraBeans });
  const sbf = sb ?? fixtureSb();
  return buildE2Verdicts({
    erp: fixtureErp({ extraFiles }),
    erpCommit: DEFAULT_ERP_COMMIT,
    erpHeadObserved: head ?? 'feedface9',
    factModel: fixtureFactModel({ edges, featEdges }),
    actionsAssembly: assemblies.actions,
    beansAssembly: assemblies.beans,
    xlibAssembly: assemblies.xlib,
    sbEdges: sbf.sbEdges,
    sbReport: sbf.sbReport,
    sbResolution: sbf.sbResolution,
    gapRegistry: sbf.gapRegistry,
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

// -------- 单元：解析器与图算法 --------

test('resolveInjectTarget: id exact → literal/measured; class unique → name-match/heuristic; class multi → ambiguous', () => {
  const idx = buildBeanIndex({ files: [
    { file: 'a.beans.xml', beans: [{ id: 'beanOne', class: 'com.X', line: 1 }, { id: 'com.X', class: 'com.X', line: 2 }, { id: 'beanTwo', class: 'com.X', line: 3 }] },
  ] });
  const byId = resolveInjectTarget('com.X', idx);
  assert.equal(byId.subjectId, 'bean:com.X');
  assert.equal(byId.resolutionTier, 'literal');
  assert.equal(byId.epistemic, 'measured');
  const uniq = resolveInjectTarget('com.Y', buildBeanIndex({ files: [{ file: 'a.beans.xml', beans: [{ id: 'onlyOne', class: 'com.Y', line: 4 }] }] }));
  assert.equal(uniq.resolutionTier, 'name-match');
  assert.equal(uniq.epistemic, 'heuristic');
  const amb = resolveInjectTarget('com.Z', buildBeanIndex({ files: [{ file: 'a.beans.xml', beans: [{ id: 'z1', class: 'com.Z', line: 1 }, { id: 'z2', class: 'com.Z', line: 2 }] }] }));
  assert.deepEqual(amb.ambiguous, ['z1', 'z2']);
  assert.equal(resolveInjectTarget('nope', idx), null);
});

test('resolveActionRef: three-tier ladder labels tiers explicitly; token suffix normalized; never xbiz-declared for codegen tier', () => {
  const generated = scanGeneratedBizEntities(fixtureErp());
  assert.ok(generated.has('Todo'));
  const ctx = {
    p1: { shortToFq: new Map([['Todo', new Set(['app.t.dao.entity.Todo'])]]) },
    actionIndex: { byEntity: new Map([['Todo', new Set(['submit', 'customApprove'])]]) },
    measuredFace: { actionTier: new Map([['Todo__findThing', 'bizmodel-annotation']]) },
    generatedBizEntities: generated,
  };
  const t1 = resolveActionRef('Todo__submit', ctx);
  assert.equal(t1.resolutionTier, 'xbiz-declared');
  assert.equal(t1.epistemic, 'measured');
  assert.equal(t1.subjectId, 'entity:app.t.dao.entity.Todo.action:submit');
  const t2 = resolveActionRef('Todo__findThing', ctx);
  assert.equal(t2.resolutionTier, 'bizmodel-annotation');
  assert.equal(t2.tierSource, 'consumed-string-bindings-codegraph-face');
  const t3 = resolveActionRef('Todo__batchDelete', ctx);
  assert.equal(t3.resolutionTier, 'codegen-crud');
  assert.equal(t3.epistemic, 'heuristic');
  assert.ok(PLATFORM_CRUD_ACTIONS.includes('batchDelete'));
  const suffixed = resolveActionRef('Todo__batchDelete/id', ctx);
  assert.equal(suffixed.action, 'batchDelete');
  assert.equal(suffixed.tokenSuffix, '/id');
  const unres = resolveActionRef('Todo__nopeMethod', ctx);
  assert.equal(unres.unresolved, true);
  assert.equal(unres.reason, 'bizmethod-surface-unmeasured');
});

test('findCycles: two-node cycle and self-loop detected with canonical rotation dedup', () => {
  const cycles = findCycles(['a', 'b', 'c'], [
    { from: 'a', to: 'b' }, { from: 'b', to: 'a' }, { from: 'c', to: 'c' },
  ]);
  assert.deepEqual(cycles, [['a', 'b', 'a'], ['c', 'c']]);
});

// -------- 夹具：R1 七类 --------

const E = (via, to, targetKind, extra = {}) => ({ via, to, targetKind, epistemic: 'heuristic', resolutionTier: 'heuristic', ...extra });

test('fixture R1: inject id hit + platform-layer unprovable (no fake violated) + ambiguity violated witness', () => {
  const report = buildFixture({
    edges: [E('candidate-inject', 'app.t.dao.entity.Todo', 'bean'), E('candidate-inject', 'nopWorkflowManager', 'bean')],
    extraBeans: [{ id: 'dupA', class: 'com.Dup', line: 20 }, { id: 'dupB', class: 'com.Dup', line: 21 }],
  });
  assertDiscipline(report);
  const r1 = report.rules.find((r) => r.ruleId === 'R1');
  assert.equal(r1.denominator.bindingKinds.inject.edges, 2);
  assert.equal(r1.denominator.bindingKinds.inject.resolved, 1);
  const un = r1.unprovable.find((u) => u.reason === 'unprovable(platform-bean-layer-external)');
  assert.ok(un && un.count === 1 && un.targets.includes('nopWorkflowManager'), 'platform target registered unprovable, never violated');
  assert.equal(r1.violated.length, 0);
  // 多义：类名 com.Dup 注册两个 bean id → violated witness（注入一条候选边触发）
  const amb = buildFixture({ edges: [E('candidate-inject', 'com.Dup', 'bean')], extraBeans: [{ id: 'dupA', class: 'com.Dup', line: 20 }, { id: 'dupB', class: 'com.Dup', line: 21 }] });
  const r1a = amb.rules.find((r) => r.ruleId === 'R1');
  assert.equal(r1a.verdict, 'violated');
  const w = r1a.violated[0];
  assert.match(w.model, /ambiguous inject target/);
  assert.deepEqual(w.trace.candidates, ['dupA', 'dupB']);
});

test('fixture R1: action-ref three tiers + dangling unprovable + token suffix normalization', () => {
  const sb = fixtureSb({ edges: [
    { type: 'view-action', from: 'm/a.view.xml:5', to: 'Todo__findThing', file: 'm/a.view.xml', line: 5, resolutionTier: 'bizmodel-annotation', epistemic: 'measured' },
  ] });
  const report = buildFixture({
    sb,
    edges: [
      E('mutation', 'Todo__submit', 'name'),
      E('query', 'Todo__findThing', 'name'),
      E('mutation', 'Todo__batchDelete', 'name'),
      E('mutation', 'Todo__batchDelete/id', 'name'),
      E('mutation', 'Todo__nopeMethod', 'name'),
    ],
  });
  assertDiscipline(report);
  const r1 = report.rules.find((r) => r.ruleId === 'R1');
  const tiers = r1.resolvedEdges.filter((e) => e.bindingKind === 'action-ref').map((e) => e.resolutionTier);
  assert.ok(tiers.includes('xbiz-declared') && tiers.includes('bizmodel-annotation') && tiers.includes('codegen-crud'));
  // 升格纪律：codegen-crud 边必须 heuristic
  for (const e of r1.resolvedEdges) {
    if (e.resolutionTier === 'codegen-crud') assert.equal(e.epistemic, 'heuristic');
  }
  const un = r1.unprovable.find((u) => u.reason === 'unprovable(bizmethod-surface-unmeasured)');
  assert.ok(un && un.count === 1 && un.uniqueTargets.includes('Todo__nopeMethod'));
  assert.equal(r1.denominator.tokenShapeNormalized, 1, 'token suffix normalized and recorded');
});

test('fixture R1: selection dependsOn — data-source literal + entity field name-match + unresolved unprovable', () => {
  const report = buildFixture({ edges: [] });
  assertDiscipline(report);
  const r1 = report.rules.find((r) => r.ruleId === 'R1');
  const sel = r1.resolvedEdges.filter((e) => e.bindingKind === 'selection');
  const literal = sel.find((e) => e.resolutionTier === 'literal');
  assert.ok(literal && literal.epistemic === 'measured', 'same-file data-source name hit is measured literal');
  const nameMatch = sel.find((e) => e.resolutionTier === 'name-match');
  assert.ok(nameMatch && nameMatch.subjectId === 'entity:app.t.dao.entity.Todo.field:subject', 'xmeta-published field resolved via path entity short');
  const un = r1.unprovable.find((u) => u.reason === 'unprovable(selector-declared-surface-miss)');
  assert.ok(un && un.count >= 1, 'unmatched selector values registered unprovable (no-hit ≠ absent)');
  assert.ok(sel.some((e) => e.to === 'srcA' && e.subjectId === 'name:srcA'), 'yaml-list dependsOn sibling data-source name resolves literal');
});

test('fixture R1: xlib static registration — erp face tag resolved, platform lib unprovable, XPL not evaluated', () => {
  const report = buildFixture({ edges: [] });
  const r1 = report.rules.find((r) => r.ruleId === 'R1');
  const xl = r1.resolvedEdges.find((e) => e.bindingKind === 'xlib');
  assert.ok(xl && xl.subjectId === 'xlib:view-amount' && xl.resolutionTier === 'literal');
  const un = r1.unprovable.find((u) => u.reason === 'unprovable(platform-xlib-layer-external)');
  assert.ok(un && un.count === 1, 'platform xlib tag registered unprovable (static literal registration only)');
  assert.ok(stableStringify(report).includes('UNMODELED(xpl-generation)'), 'XPL generation stays UNMODELED carry-over');
});

test('fixture R1: i18n — declared group hit measured; platform key unprovable', () => {
  const report = buildFixture({ edges: [E('i18n', 'Todo.add', 'i18n'), E('i18n', 'common.add', 'i18n')] });
  const r1 = report.rules.find((r) => r.ruleId === 'R1');
  const hit = r1.resolvedEdges.find((e) => e.bindingKind === 'i18n');
  assert.ok(hit && hit.subjectId === 'i18n:Todo.add' && hit.epistemic === 'measured');
  const un = r1.unprovable.find((u) => u.reason === 'unprovable(platform-i18n-key-layer-external)');
  assert.ok(un && un.uniqueKeys.includes('common.add'));
});

test('fixture R1: dict closed-face miss → violated dangling witness; dict hit → resolved', () => {
  const report = buildFixture({ edges: [E('dict', 't/approve-status', 'dict'), E('dict', 't/ghost-dict', 'dict')] });
  const r1 = report.rules.find((r) => r.ruleId === 'R1');
  assert.equal(r1.verdict, 'violated');
  const w = r1.violated.find((x) => x.subjectId === 'dict:t/ghost-dict');
  assert.ok(w, 'closed dict declaration face miss is measured absence → violated witness');
  assert.match(w.model, /dangling dict reference/);
  assert.ok(r1.resolvedEdges.some((e) => e.subjectId === 'dict:t/approve-status'));
  // config 无声明面 → skipped
  const cfg = buildFixture({ edges: [E('config', 'some.key', 'config')] });
  const c = cfg.rules.find((r) => r.ruleId === 'R1');
  assert.ok(c.skipped.some((s) => s.reason === 'skipped(no-declared-config-key-face)'));
});

// -------- 夹具：R2 图与 R3 纪律 --------

test('fixture R2: inheritance cycle → violated witness; undeclared invoke target → unprovable watch-only', () => {
  const sb = fixtureSb({ edges: [
    { type: 'action-action', from: 'Todo#submit', to: 'Todo#dynamicHelper', file: 'm/T.xbiz', line: 3 },
  ] });
  sb.sbResolution = { beans: [
    { beanId: 'app.t.dao.entity.Todo', class: 'com.Todo', classSymbol: { file: 'm/Todo.java', line: 10 },
      ancestors: [{ qualifiedName: 'com.Base' }], methods: [] },
    { beanId: 'x', class: 'com.Base', classSymbol: { file: 'm/Base.java', line: 5 },
      ancestors: [{ qualifiedName: 'com.Todo' }], methods: [] },
  ] };
  const report = buildFixture({ edges: [], sb });
  const r2 = report.rules.find((r) => r.ruleId === 'R2');
  assert.equal(r2.verdict, 'violated');
  const w = r2.violated[0];
  assert.match(w.subjectId, /inheritance-cycle:com\.Base->com\.Todo->com\.Base|inheritance-cycle:com\.Todo->com\.Base->com\.Todo/);
  // eslint-disable
  assert.ok(w.trace.path.length === 3, 'cycle path replayable');
  const un = r2.unprovable.find((u) => u.reason === 'unprovable(invoke-target-missing)');
  assert.ok(un && un.count === 1, 'undeclared invoke target registered watch-only, never fabricated violated');
});

test('fixture R3: consumed-face heuristic→measured upgrade detected; gapsTotal divergence becomes issue candidate', () => {
  const sb = fixtureSb({ edges: [
    { type: 'view-action', from: 'm/a.view.xml:5', to: 'Todo__submit', file: 'm/a.view.xml', line: 5, resolutionTier: 'heuristic', epistemic: 'measured' },
  ] });
  sb.sbReport = { ...SB_REPORT_ALIGNED, gapsTotal: 108 };
  const report = buildFixture({ edges: [], sb });
  const r3 = report.rules.find((r) => r.ruleId === 'R3');
  assert.equal(r3.verdict, 'violated');
  assert.ok(r3.violated.some((w) => w.model.includes('heuristic resolutionTier labeled measured')), 'upgrade is itself a violated finding (R3)');
  assert.ok(r3.issueCandidates.some((c) => c.id.includes('ledger-divergence')), 'diverged ledger registered as issue candidate, not silently overridden');
  // aligned 基线：真实对账数字下零 issue candidate
  const ok = buildFixture({ edges: [] });
  const r3ok = ok.rules.find((r) => r.ruleId === 'R3');
  assert.equal(r3ok.verdict, 'proved');
  assert.equal(r3ok.issueCandidates.length, 0);
  assert.ok(r3ok.ledgers.every((l) => l.disposition === 'aligned' || l.disposition === 'aligned-orthogonal'));
});

// -------- CLI 门禁与真实语料集成 --------

test('--out into analyzed/ is refused with exit 2 and zero writes', () => {
  const target = path.join(TOOLS, '..', 'analyzed', 'e2-verdicts-should-not-exist.json');
  const r = spawnSync('node', [CLI,
    '--erp-root', ERP_ROOT, '--schema-root', SCHEMA_ROOT, '--out', target], { encoding: 'utf8' });
  assert.equal(r.status, 2, `expected exit 2, got ${r.status}: ${r.stderr}`);
  assert.equal(fs.existsSync(target), false, 'zero-write violated');
});

test('real corpus: three rules, reconciliation 141/137/4 + 325 face tiers + gapsTotal 109, deterministic runId', () => {
  if (!fs.existsSync(ERP_ROOT) || !fs.existsSync(SCHEMA_ROOT)) {
    test.skip('ERP/schema inputs unavailable');
    return;
  }
  const load = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
  const run = () => {
    const erp = new GitErpSource({ erpRoot: ERP_ROOT, commit: DEFAULT_ERP_COMMIT });
    return buildE2Verdicts({
      erp, erpCommit: DEFAULT_ERP_COMMIT, erpHeadObserved: erp.headShort(),
      factModel: load(path.join(TOOLS, 'data/dsl-semantic-view/dsl-fact-model.json')),
      actionsAssembly: load(path.join(TOOLS, '..', 'analyzed/erp-assembly/actions.json')),
      beansAssembly: load(path.join(TOOLS, '..', 'analyzed/erp-assembly/beans.json')),
      xlibAssembly: load(path.join(TOOLS, '..', 'analyzed/erp-assembly/xlib.json')),
      sbEdges: load(path.join(TOOLS, '..', 'analyzed/erp-string-bindings/edges.json')).edges,
      sbReport: load(path.join(TOOLS, '..', 'analyzed/erp-string-bindings/report.json')),
      sbResolution: load(path.join(TOOLS, '..', 'analyzed/erp-string-bindings/resolution.json')),
      gapRegistry: load(path.join(TOOLS, '..', 'analyzed/erp-string-bindings/gap-registry.json')),
      schemaRootLabel: SCHEMA_ROOT,
    });
  };
  const report = run();
  assertDiscipline(report);
  assert.deepEqual(report.rules.map((r) => r.ruleId), ['R1', 'R2', 'R3']);
  const r1 = report.rules.find((r) => r.ruleId === 'R1');
  const kinds = r1.denominator.bindingKinds;
  assert.equal(kinds.inject.edges, 141);
  assert.equal(kinds.inject.resolved, 137);
  assert.equal(r1.unprovable.find((u) => u.reason === 'unprovable(platform-bean-layer-external)').count, 4);
  assert.equal(kinds.i18n.edges, 2984);
  assert.equal(kinds.xlib.tagRefs, 1472);
  assert.equal(kinds.selection.selectorValues, 50);
  const r3 = report.rules.find((r) => r.ruleId === 'R3');
  assert.equal(r3.denominator.gapsSumRecomputed, 109);
  assert.equal(r3.denominator.gapsTotalFace, 109);
  assert.equal(r3.denominator.faceTierUpgrades, 0, 'no heuristic→measured upgrade in consumed face');
  assert.equal(r3.issueCandidates.length, 0);
  assert.ok(r3.ledgers.every((l) => l.disposition === 'aligned'), 'three ledgers aligned (viewResolution/inject/gaps)');
  assert.equal(report.headDivergence.disposition, 'unprovable(head-divergence)');
  assert.equal(report.headDivergence.erpHeadObserved, '0a922ee97');
  assert.equal(report.headDivergence.revisionRef, 'c889aab2f');
  const again = run();
  assert.equal(again.runId, report.runId, 'runId = input-content hash, clock-free');
  assert.equal(stableStringify(again), stableStringify(report), 'byte-identical rebuild');
});
