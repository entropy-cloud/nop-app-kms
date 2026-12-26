// code-impact.test.mjs — code-impact.mjs 的判定面测试（合成小型 codegraph 子集）。
// 覆盖：反向（直接调用方）、多跳（反向闭包）、环（防环终止）、接口抽象声明不作为
// 可达动作、声明类型口径 approx=upper、inputs-absent、--scope all 不合并计数。
// 真实语料验收数字由 CLI 手工运行（不入单测）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadGraph, resolveTarget, computeImpact, buildImpactReport } from '../code-impact.mjs';

const MAIN = '/src/main/java/';
const TEST = '/src/test/java/';

function sym(id, kind, name, qn, filePath, extra = {}) {
  return { id, kind, name, qualifiedName: qn, filePath, language: 'JAVA', ...extra };
}

async function fixture({ symbols, calls, inheritances, annotations }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'code-impact-'));
  const nd = (name, rows) => writeFileSync(path.join(dir, name), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  nd('symbols.ndjson', symbols);
  nd('calls.ndjson', calls);
  nd('inheritances.ndjson', inheritances);
  nd('annotationUsages.ndjson', annotations);
  try {
    return await loadGraph(dir, 'all');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function stdFixture() {
  return fixture({
    symbols: [
      // main: 基类 AbstractApprove（声明类型）+ 具体方法 doApprove + 覆写子类 + 链路
      sym('c-base', 'CLASS', 'AbstractApprove', 'app.erp.common.AbstractApprove', `module-sal/x-service${MAIN}AbstractApprove.java`),
      sym('m-base-do', 'METHOD', 'doApprove', 'app.erp.common.AbstractApprove.doApprove', `module-sal/x-service${MAIN}AbstractApprove.java`, { declaringSymbolId: 'c-base' }),
      sym('c-impl', 'CLASS', 'ErpSalApproveBizModel', 'app.erp.sal.ErpSalApproveBizModel', `module-sal/x-service${MAIN}ErpSalApproveBizModel.java`),
      sym('m-mut', 'METHOD', 'approve', 'app.erp.sal.ErpSalApproveBizModel.approve', `module-sal/x-service${MAIN}ErpSalApproveBizModel.java`, { declaringSymbolId: 'c-impl' }),
      sym('c-mid', 'CLASS', 'ErpSalApproveProcessor', 'app.erp.sal.ErpSalApproveProcessor', `module-sal/x-service${MAIN}P.java`),
      sym('m-mid', 'METHOD', 'validate', 'app.erp.sal.ErpSalApproveProcessor.validate', `module-sal/x-service${MAIN}P.java`, { declaringSymbolId: 'c-mid' }),
      sym('c-ifc', 'INTERFACE', 'IErpSalBiz', 'app.erp.sal.IErpSalBiz', `module-sal/x-service${MAIN}IErpSalBiz.java`),
      sym('m-ifc', 'METHOD', 'approve', 'app.erp.sal.IErpSalBiz.approve', `module-sal/x-service${MAIN}IErpSalBiz.java`, { declaringSymbolId: 'c-ifc' }),
      sym('c-entry', 'CLASS', 'ErpEntry', 'app.erp.sal.ErpEntry', `module-sal/x-service${MAIN}E.java`),
      sym('m-entry', 'METHOD', 'run', 'app.erp.sal.ErpEntry.run', `module-sal/x-service${MAIN}E.java`, { declaringSymbolId: 'c-entry' }),
      // test: 同名 validate（与 main 分开计数）
      sym('t-c', 'CLASS', 'ErpSalApproveProcessorTest', 'test.ErpSalApproveProcessorTest', `module-sal/x-service${TEST}T.java`),
      sym('t-m', 'METHOD', 'validate', 'test.ErpSalApproveProcessorTest.validate', `module-sal/x-service${TEST}T.java`, { declaringSymbolId: 't-c' }),
    ],
    calls: [
      { id: 'k1', callerId: 'm-mid', calleeId: 'm-base-do' }, // 一跳：Processor → 基类方法（声明类型 → upper）
      { id: 'k2', callerId: 'm-mut', calleeId: 'm-mid' }, // 两跳：mutation → Processor
      { id: 'k3', callerId: 'm-entry', calleeId: 'm-ifc' }, // 调接口抽象声明
      { id: 'k4', callerId: 't-m', calleeId: 'm-mid' }, // test 侧调用 main 方法（不同 scope，不入 main 图）
      // 环：m-entry → m-entry2 → m-entry 由 fixture2 覆盖
    ],
    inheritances: [
      { id: 'i1', subTypeId: 'c-impl', superTypeId: 'c-base', superTypeQualifiedName: 'app.erp.common.AbstractApprove', relationType: 'EXTENDS', provenance: 'AST_EXTRACTION' },
      // 裸类名上界：未解析到符号
      { id: 'i2', subTypeId: 'c-mid', superTypeId: 'AbstractHandler', superTypeQualifiedName: null, relationType: 'EXTENDS', provenance: 'AST_EXTRACTION' },
    ],
    annotations: [
      { id: 'a1', annotationTypeId: 'BizMutation', annotatedSymbolId: 'm-mut' },
      { id: 'a2', annotationTypeId: 'BizMutation', annotatedSymbolId: 'm-ifc' }, // 接口抽象声明
    ],
  });
}

test('反向：直接调用方与 approx 口径（声明类型 = upper）', async () => {
  const { g, scopes } = await stdFixture();
  const target = resolveTarget(g, scopes, { hook: 'AbstractApprove.doApprove' });
  const imp = computeImpact(g.main, target);
  assert.equal(imp.directCallers.length, 1);
  assert.equal(imp.directCallers[0].qualifiedName, 'app.erp.sal.ErpSalApproveProcessor.validate');
  assert.equal(imp.directCallers[0].approx, 'upper', '声明在 Abstract* 类上的方法 → 调用方清单为上界');
  assert.equal(imp.edgeApprox, 'upper');
});

test('多跳：反向闭包按类/模块聚合，mutation 计为可达动作', async () => {
  const { g, scopes } = await stdFixture();
  const target = resolveTarget(g, scopes, { hook: 'AbstractApprove.doApprove' });
  const imp = computeImpact(g.main, target);
  assert.equal(imp.reverseClosure.reached, 2, 'Processor.validate 与 BizModel.approve');
  assert.ok(imp.reverseClosure.byClass['app.erp.sal.ErpSalApproveBizModel'] === 1);
  assert.ok(imp.reverseClosure.byModule['sal'] === 2);
  assert.deepEqual(imp.reachableActions.actions, ['app.erp.sal.ErpSalApproveBizModel.approve']);
  assert.equal(imp.reachableActions.count, 1);
  assert.equal(imp.reachableActions.entryNotInJavaGraph, false);
  assert.equal(imp.reachableActions.mutationsOnInterfaceDeclExcluded, 1, '接口抽象声明不入动作集合');
});

test('环：反向闭包防环终止，环成员各计一次', async () => {
  const { g, scopes } = await fixture({
    symbols: [
      sym('a-c', 'CLASS', 'A', 'a.A', `module-sal/x-service${MAIN}A.java`),
      sym('a-m', 'METHOD', 'go', 'a.A.go', `module-sal/x-service${MAIN}A.java`, { declaringSymbolId: 'a-c' }),
      sym('b-c', 'CLASS', 'B', 'a.B', `module-sal/x-service${MAIN}B.java`),
      sym('b-m', 'METHOD', 'go', 'a.B.go', `module-sal/x-service${MAIN}B.java`, { declaringSymbolId: 'b-c' }),
    ],
    calls: [
      { id: 'x1', callerId: 'a-m', calleeId: 'b-m' },
      { id: 'x2', callerId: 'b-m', calleeId: 'a-m' },
    ],
    inheritances: [],
    annotations: [],
  });
  const target = resolveTarget(g, scopes, { hook: 'A.go' });
  const imp = computeImpact(g.main, target);
  assert.equal(imp.reverseClosure.reached, 1, '环上对端只计一次且不悬挂');
  assert.deepEqual(imp.directCallers.map((c) => c.qualifiedName), ['a.B.go']);
  assert.equal(imp.directCallers[0].approx, 'exact', '具体类型声明 → exact');
});

test('entry-not-in-java-graph：无可达动作且闭包穷尽时显式标注', async () => {
  const { g, scopes } = await stdFixture();
  const target = resolveTarget(g, scopes, { hook: 'IErpSalBiz.approve' });
  const imp = computeImpact(g.main, target);
  // m-entry 调接口声明但没有 mutation 入口可达（ErpEntry.run 不是 mutation 且无调用方）
  assert.equal(imp.reachableActions.count, 0);
  assert.equal(imp.reachableActions.entryNotInJavaGraph, true);
});

test('虚分派扇出与覆写普查：直接/传递子类、覆写与未覆写', async () => {
  const { g, scopes } = await stdFixture();
  const target = resolveTarget(g, scopes, { hook: 'AbstractApprove.doApprove' });
  const imp = computeImpact(g.main, target);
  const f = imp.virtualDispatchFanout;
  assert.equal(f.declaredType.qualifiedName, 'app.erp.common.AbstractApprove');
  assert.equal(f.directSubclasses, 1, 'c-impl EXTENDS c-base');
  assert.equal(f.transitiveSubclasses, 1);
  assert.equal(f.overridingCount, 0, 'doApprove 无同名覆写');
  assert.equal(f.notOverridingCount, 1);
  // 覆写普查走 doApprove 之外的 hook：approve 方法在子类有同名（m-mut / m-ifc）
  const t2 = resolveTarget(g, scopes, { hook: 'IErpSalBiz.approve' });
  const f2 = computeImpact(g.main, t2).virtualDispatchFanout;
  assert.equal(f2.declaredType.kind, 'INTERFACE');
  assert.equal(f2.transitiveSubclasses, 0, '夹具无 implements 关系 → 诚实 0，不虚报');
});

test('inputs-absent 与歧义：不静默省略', async () => {
  const { g, scopes } = await stdFixture();
  assert.throws(() => resolveTarget(g, scopes, { hook: 'NoSuch.method' }), (e) => e.inputsAbsent === true && /inputs-absent/.test(e.message));
  // 同一 hook 名在 main 与 test 各有一个候选（不同类名）→ 不歧义；同类名同 scope 多候选 → 歧义
  const { g: g2, scopes: s2 } = await fixture({
    symbols: [
      sym('p1', 'CLASS', 'Dup', 'x1.Dup', `module-a/x-service${MAIN}A.java`),
      sym('p1m', 'METHOD', 'go', 'x1.Dup.go', `module-a/x-service${MAIN}A.java`, { declaringSymbolId: 'p1' }),
      sym('p2', 'CLASS', 'Dup', 'x2.Dup', `module-b/x-service${MAIN}B.java`),
      sym('p2m', 'METHOD', 'go', 'x2.Dup.go', `module-b/x-service${MAIN}B.java`, { declaringSymbolId: 'p2' }),
    ],
    calls: [], inheritances: [], annotations: [],
  });
  assert.throws(() => resolveTarget(g2, s2, { hook: 'Dup.go' }), (e) => e.ambiguous === true);
  const picked = resolveTarget(g2, s2, { symbol: 'x2.Dup#go' });
  assert.equal(picked.meta.qualifiedName, 'x2.Dup.go');
});

test('--scope all：main 与 test 分开输出，不合并计数', async () => {
  const { g, scopes } = await stdFixture();
  const target = resolveTarget(g, scopes, { hook: 'AbstractApprove.doApprove' });
  assert.equal(target.scope, 'main');
  const mainImp = computeImpact(g.main, target);
  const testImp = computeImpact(g.test, target);
  assert.equal(mainImp.directCallers.length, 1);
  assert.equal(testImp.directCallers.length, 0, 'test 图内无 doApprove 调用方');
  assert.equal(testImp.reverseClosure.reached, 0);
  // test 侧同名 validate 调的是 main 图的 m-mid，跨 scope 边不合并
  const t2 = resolveTarget(g, scopes, { symbol: 'test.ErpSalApproveProcessorTest#validate' });
  assert.equal(t2.scope, 'test');
});

test('报告封套：knowledge-report-v1 / domain code-impact / facts 通道', async () => {
  const { g, scopes } = await stdFixture();
  const target = resolveTarget(g, scopes, { hook: 'AbstractApprove.doApprove' });
  const report = buildImpactReport([computeImpact(g.main, target)], 'analyzed/erp-codegraph');
  assert.equal(report.schema, 'knowledge-report-v1');
  assert.equal(report.domain, 'code-impact');
  assert.ok(report.facts.length >= 4);
  for (const f of report.facts) assert.equal(f.epistemic, 'measured');
  const fan = report.facts.find((f) => f.kind === 'virtual-dispatch-fanout');
  assert.equal(fan.value.approx, 'upper');
});
