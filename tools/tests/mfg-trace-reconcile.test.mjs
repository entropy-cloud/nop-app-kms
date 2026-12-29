// mfg-trace-reconcile.test.mjs — WI13 mfg 真实 trace 承载面对账（D1 降级形态，沿 sales-reconcile 先例）。
// verify 键：mfg-reconcile。判据（D1 降级口径，如实声明）：reader 真实加载 wi23 manifest
// + mfg 承载档一致性断言通过 + 对账范围有限声明落本文件头注释（命令 exit 语义如实，
// 测试红即 fail-loud）。
//
// ── 对账范围有限声明（C2/D1 实测结论，2026-12-29）──
// wi23 mfg 8 面 trace（runtime-trace-v1）steps 封闭键实测 {state,event,expectedKind,
// transitionId}（全 8 面枚举，无 `guardEvalResult` 键——弱于 sales 13 面的封闭五键可选面），
// 无任何业务金额字段（materialCost/materialCostDelta/issueQty/reservedRemaining 零命中）与
// config 键（erp-mfg.reservation-enabled / erp-mfg.over-pick-warning）投影。mfg-pilot.json
// 全部 5 条主规约为聚合成本面（cost conservation）+ config 门控面（预留开关/超量放行）+
// Java 编排 step 面，真实承载不存在 → 全部 synthetic 降级，不设 'wi23-manifest' 承载条目；
// 本测试不承载聚合/门控面真实验证，仅断言「规约承载档声明与真实 trace 投影面一致」
// （防止未来伪锚 trace 冒充真实验证）。拓扑面（领料单状态机 DRAFT→DONE）finance 试点已
// 验证同构形态（trace-reconcile.test.mjs），此处仅对 MaterialIssue 面作投影一致性抽验。
// 缺口归 M5 前置件 (a) erp-runtime-capture（分析档 §缺口清单 + §4.4 追加表）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTraceManifest, TRACE_MANIFEST_SCHEMA } from '../fsm-lib/runtime-trace-manifest.mjs';
import { validateSpecInput, projectTraceFacts } from '../spec-obligations.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRACES_DIR = path.join(REPO, '_tmp', 'wi23', 'traces');
const MFG_PILOT_PATH = path.join(REPO, 'tools', 'data', 'spec', 'mfg-pilot.json');

// C2 实测（2026-12-29）：mfg 8 面（经 reader stepTraces 集合过滤，全量在位）。
const MFG_TRACES = [
  'generated__ErpMfgForecastStateMachine.fsm.xml.trace.json',
  'generated__ErpMfgJobCardStateMachine.fsm.xml.trace.json',
  'generated__ErpMfgMaterialIssueStateMachine.fsm.xml.trace.json',
  'generated__ErpMfgMrpPlanStateMachine.fsm.xml.trace.json',
  'generated__ErpMfgSubcontractOrderApprovalStateMachine.fsm.xml.trace.json',
  'generated__ErpMfgSubcontractOrderDocumentStateMachine.fsm.xml.trace.json',
  'generated__ErpMfgWorkOrderApprovalStateMachine.fsm.xml.trace.json',
  'generated__ErpMfgWorkOrderDocumentStateMachine.fsm.xml.trace.json',
];

// projectTraceFacts 投影面的全部合法键（trace 数值/状态投影封闭集）。
const PROJECTION_KEYS = new Set([
  'stepCount', 'transitionCount', 'ignoredCount', 'guardErrorCount', 'stepErrorCount',
  'guardPassCount', 'guardFailCount', 'lastState', 'lastEvent', 'hasGuardFailure',
]);

test('mfg-reconcile: real manifest loads via read-only reader; 8 mfg faces present', async () => {
  const manifest = await readTraceManifest(TRACES_DIR);
  assert.equal(manifest.schema, TRACE_MANIFEST_SCHEMA);
  for (const name of MFG_TRACES) {
    assert.ok(manifest.stepTraces.includes(name), name);
  }
  await assert.rejects(() => readTraceManifest(path.join(REPO, '_tmp', 'wi23', 'no-such-dir')), (e) => e.code === 'E_MANIFEST_MISSING');
});

test('mfg-reconcile: mfg trace steps project only closed topology/count keys (no amounts, no config, no guardEvalResult)', async () => {
  for (const name of MFG_TRACES) {
    const trace = JSON.parse(await readFile(path.join(TRACES_DIR, name), 'utf8'));
    const proj = projectTraceFacts(trace.steps);
    for (const key of Object.keys(proj)) {
      assert.ok(PROJECTION_KEYS.has(key), `${name}: unexpected projection key "${key}"`);
    }
    for (const step of trace.steps) {
      const extra = Object.keys(step).filter((k) => !['state', 'event', 'expectedKind', 'transitionId', 'guardEvalResult'].includes(k));
      assert.deepEqual(extra, [], `${name}: step closed-key violation ${JSON.stringify(extra)}`);
      // C2 实测加验：无 guardEvalResult 键（与 sales 封闭五键可选面相比的实测差异）。
      assert.equal(step.guardEvalResult, undefined, `${name}: unexpected guardEvalResult`);
    }
  }
});

test('mfg-reconcile: mfg-pilot carrying-tier declaration consistent with real trace projection (no pseudo wi23-manifest anchoring)', async () => {
  const raw = JSON.parse(await readFile(MFG_PILOT_PATH, 'utf8'));
  const v = validateSpecInput(raw);
  // D1 一致性断言①：fixture 未声明 traceFacts 侧信道（全部条目 synthetic 降级）。
  assert.equal(v.traceFacts, null);
  // 一致性断言②：聚合字段全部来自 factsShape bigint 数组字段，无一命中 trace 投影封闭键
  // （聚合成本面真实承载不存在，禁止伪锚）。
  for (const entry of v.entries) {
    for (const [name, field] of Object.entries(entry.aggregates ?? {})) {
      assert.ok(!PROJECTION_KEYS.has(name) && !PROJECTION_KEYS.has(field),
        `${entry.id}: aggregate "${name}" must not shadow a trace projection key`);
      assert.ok(field in raw.factsShape, `${entry.id}: aggregate field "${field}" not in factsShape`);
    }
  }
  // 一致性断言③：实测抽验 MaterialIssue 面投影与承载档表一致（拓扑面步计数存在，
  // 金额/config 键不存在）。
  const trace = JSON.parse(await readFile(path.join(TRACES_DIR, 'generated__ErpMfgMaterialIssueStateMachine.fsm.xml.trace.json'), 'utf8'));
  const proj = projectTraceFacts(trace.steps);
  assert.equal(proj.stepCount, 10);
  assert.equal(proj.transitionCount, 2);
  assert.ok(!('materialCost' in proj) && !('issueQty' in proj) && !('reservationEnabled' in proj) && !('warnCount' in proj));
});
