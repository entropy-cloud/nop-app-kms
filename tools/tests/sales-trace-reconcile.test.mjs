// sales-trace-reconcile.test.mjs — WI12 sales 真实 trace 承载面对账（D1 降级形态）。
// verify 键：sales-reconcile。判据（D1 降级口径，如实声明）：reader 真实加载 wi23 manifest
// + sales 承载档一致性断言通过 + 对账范围有限声明落本文件头注释（命令 exit 语义如实，
// 测试红即 fail-loud）。
//
// ── 对账范围有限声明（C2/D1 实测结论，2026-12-29）──
// wi23 sales 13 面 trace（runtime-trace-v1）steps 封闭五键 {state,event,expectedKind,
// transitionId?,guardEvalResult?}，实测（抽验 4 面 + 全 13 面 grep）无任何业务金额字段
// （creditLimit/outstanding/available/allocationAmount/receivedAmount 零命中）与 config 键
// 投影。sales-pilot.json 全部 5 条主规约为聚合金额面（信用占用/核销守恒），真实承载不存在
// → 全部 synthetic 降级，不设 'wi23-manifest' 承载条目；本测试不承载聚合面真实验证，
// 仅断言「规约承载档声明与真实 trace 投影面一致」（防止未来伪锚 trace 冒充真实验证）。
// 拓扑面（单据/审批状态机）finance 试点已验证同构形态（trace-reconcile.test.mjs），无增量
// 不重复立项（D1 ④）。缺口归 M5 前置件 (a) erp-runtime-capture（分析档 §缺口清单）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTraceManifest, TRACE_MANIFEST_SCHEMA } from '../fsm-lib/runtime-trace-manifest.mjs';
import { validateSpecInput, projectTraceFacts } from '../spec-obligations.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRACES_DIR = path.join(REPO, '_tmp', 'wi23', 'traces');
const SALES_PILOT_PATH = path.join(REPO, 'tools', 'data', 'spec', 'sales-pilot.json');

const SALES_TRACES = [
  'generated__ErpSalQuotationApprovalStateMachine.fsm.xml.trace.json',
  'generated__ErpSalQuotationDocumentStateMachine.fsm.xml.trace.json',
  'generated__ErpSalOrderApprovalStateMachine.fsm.xml.trace.json',
  'generated__ErpSalOrderDocumentStateMachine.fsm.xml.trace.json',
  'generated__ErpSalDeliveryApprovalStateMachine.fsm.xml.trace.json',
  'generated__ErpSalDeliveryDocumentStateMachine.fsm.xml.trace.json',
  'generated__ErpSalInvoiceApprovalStateMachine.fsm.xml.trace.json',
  'generated__ErpSalInvoiceDocumentStateMachine.fsm.xml.trace.json',
  'generated__ErpSalReceiptApprovalStateMachine.fsm.xml.trace.json',
  'generated__ErpSalReceiptDocumentStateMachine.fsm.xml.trace.json',
  'generated__ErpSalReturnApprovalStateMachine.fsm.xml.trace.json',
  'generated__ErpSalReturnDocumentStateMachine.fsm.xml.trace.json',
  'sal-approval.fsm.xml.trace.json',
];

// projectTraceFacts 投影面的全部合法键（trace 数值/状态投影封闭集）。
const PROJECTION_KEYS = new Set([
  'stepCount', 'transitionCount', 'ignoredCount', 'guardErrorCount', 'stepErrorCount',
  'guardPassCount', 'guardFailCount', 'lastState', 'lastEvent', 'hasGuardFailure',
]);

test('sales-reconcile: real manifest loads via read-only reader; 13 sales faces present', async () => {
  const manifest = await readTraceManifest(TRACES_DIR);
  assert.equal(manifest.schema, TRACE_MANIFEST_SCHEMA);
  for (const name of SALES_TRACES) {
    assert.ok(manifest.stepTraces.includes(name), name);
  }
  await assert.rejects(() => readTraceManifest(path.join(REPO, '_tmp', 'wi23', 'no-such-dir')), (e) => e.code === 'E_MANIFEST_MISSING');
});

test('sales-reconcile: sales trace steps project only closed topology/count keys (no business amounts)', async () => {
  for (const name of SALES_TRACES) {
    const trace = JSON.parse(await readFile(path.join(TRACES_DIR, name), 'utf8'));
    const proj = projectTraceFacts(trace.steps);
    for (const key of Object.keys(proj)) {
      assert.ok(PROJECTION_KEYS.has(key), `${name}: unexpected projection key "${key}"`);
    }
    for (const step of trace.steps) {
      const extra = Object.keys(step).filter((k) => !['state', 'event', 'expectedKind', 'transitionId', 'guardEvalResult'].includes(k));
      assert.deepEqual(extra, [], `${name}: step closed-key violation ${JSON.stringify(extra)}`);
    }
  }
});

test('sales-reconcile: sales-pilot carrying-tier declaration consistent with real trace projection (no pseudo wi23-manifest anchoring)', async () => {
  const raw = JSON.parse(await readFile(SALES_PILOT_PATH, 'utf8'));
  const v = validateSpecInput(raw);
  // D1 一致性断言①：fixture 未声明 traceFacts 侧信道（全部聚合条目 synthetic 降级）。
  assert.equal(v.traceFacts, null);
  // 一致性断言②：聚合字段全部来自 factsShape bigint 数组字段，无一命中 trace 投影封闭键
  // （聚合面真实承载不存在，禁止伪锚）。
  for (const entry of v.entries) {
    for (const [name, field] of Object.entries(entry.aggregates ?? {})) {
      assert.ok(!PROJECTION_KEYS.has(name) && !PROJECTION_KEYS.has(field),
        `${entry.id}: aggregate "${name}" must not shadow a trace projection key`);
      assert.ok(field in raw.factsShape, `${entry.id}: aggregate field "${field}" not in factsShape`);
    }
  }
  // 一致性断言③：实测抽验 Receipt Document 面投影与承载档表一致（拓扑面步计数存在，
  // 金额键不存在）。
  const trace = JSON.parse(await readFile(path.join(TRACES_DIR, 'generated__ErpSalReceiptDocumentStateMachine.fsm.xml.trace.json'), 'utf8'));
  const proj = projectTraceFacts(trace.steps);
  assert.equal(proj.stepCount, 7);
  assert.ok(proj.transitionCount >= 1);
  assert.ok(!('creditLimit' in proj) && !('receiptRemaining' in proj) && !('available' in proj));
});
