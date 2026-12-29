// trace-reconcile.test.mjs — WI10 真实 trace 差分对账（D1/D2/D5）。
// verify 键：trace-reconcile（真实 manifest 读取 + projectTraceFacts + judge，exit 语义如实）。
// 数据源：_tmp/wi23/traces manifest（wi23-trace-manifest-v1），只读 reader
// tools/fsm-lib/runtime-trace-manifest.mjs，零解析实现新增（reader 失败即测试红，fail-loud）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTraceManifest, TRACE_MANIFEST_SCHEMA } from '../fsm-lib/runtime-trace-manifest.mjs';
import { validateSpecInput, judgeSpec, projectTraceFacts } from '../spec-obligations.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRACES_DIR = path.join(REPO, '_tmp', 'wi23', 'traces');
const PILOT_PATH = path.join(REPO, 'tools', 'data', 'spec', 'finance-pilot.json');

const FIN_VOUCHER_TRACE = 'fin-voucher.fsm.xml.trace.json';
const PERIOD_TRACE = 'generated__ErpFinAccountingPeriodStateMachine.fsm.xml.trace.json';

const loadPilot = async () => JSON.parse(await readFile(PILOT_PATH, 'utf8'));

// 合成凭证事实（聚合守恒面按 D1 降级口径走合成输入；docStatus/periodLocked 是
// 规约 gate 的声明事实，与 trace 投影面无关）。
const BALANCED_VOUCHER_FACTS = {
  voucherId: 'RECON-V1', debit: ['100.00', '32.50'], credit: ['125.00', '7.50'],
  docStatus: 'POSTED', periodLocked: false,
};
const CLOSED_PERIOD_FACTS = {
  voucherId: 'RECON-P1', debit: ['10.00'], credit: ['10.00'],
  docStatus: 'CLOSED', periodLocked: true,
};

test('trace-reconcile: real manifest loads via read-only reader; fin surfaces present', async () => {
  const manifest = await readTraceManifest(TRACES_DIR);
  assert.equal(manifest.schema, TRACE_MANIFEST_SCHEMA);
  for (const name of [FIN_VOUCHER_TRACE, 'generated__ErpFinVoucherDocumentStateMachine.fsm.xml.trace.json', PERIOD_TRACE]) {
    assert.ok(manifest.stepTraces.includes(name), name);
  }
  // 缺 manifest 目录 fail-loud。
  await assert.rejects(() => readTraceManifest(path.join(REPO, '_tmp', 'wi23', 'no-such-dir')), (e) => e.code === 'E_MANIFEST_MISSING');
});

test('trace-reconcile: fin-post-idempotent/fin-post-guard/fin-post-step judged on real fin-voucher trace steps', async () => {
  const manifest = await readTraceManifest(TRACES_DIR);
  const trace = JSON.parse(await readFile(path.join(TRACES_DIR, FIN_VOUCHER_TRACE), 'utf8'));
  const proj = projectTraceFacts(trace.steps);
  // 实测投影：DRAFT+post → guard-error（balance 守卫在迁移边被评估）、POSTED+post →
  // error:no-transition-for-event（不可重过）。
  assert.equal(proj.guardErrorCount, 1);
  assert.equal(proj.hasGuardFailure, false);
  assert.ok(proj.stepErrorCount >= 1);

  const raw = await loadPilot();
  raw.traceFacts = { source: 'wi23-manifest', steps: trace.steps };
  const report = judgeSpec(validateSpecInput(raw), BALANCED_VOUCHER_FACTS);
  assert.equal(report.schema, 'spec-verdict-v1');
  for (const id of ['fin-post-idempotent', 'fin-post-guard', 'fin-post-step']) {
    assert.equal(report.specs.find((s) => s.id === id).verdict, 'SATISFIED', id);
  }
});

test('trace-reconcile: fin-close-sequence judged on real ErpFinAccountingPeriod trace steps', async () => {
  const trace = JSON.parse(await readFile(path.join(TRACES_DIR, PERIOD_TRACE), 'utf8'));
  const proj = projectTraceFacts(trace.steps);
  // 实测拓扑：openPeriod(NEVER_OPENED→OPEN)、close(OPEN→CLOSED)、
  // finalize(CLOSED→CLOSED_FINAL)、reverseClose(CLOSED_FINAL→OPEN) 均为真实迁移；
  // CLOSED+close / CLOSED_FINAL+finalize 等非法迁移被拒（error:no-transition-for-event）。
  assert.equal(proj.transitionCount, 5);
  assert.ok(proj.stepErrorCount >= 1);

  const raw = await loadPilot();
  raw.traceFacts = { source: 'wi23-manifest', steps: trace.steps };
  const report = judgeSpec(validateSpecInput(raw), CLOSED_PERIOD_FACTS);
  assert.equal(report.specs.find((s) => s.id === 'fin-close-sequence').verdict, 'SATISFIED');
});

test('trace-reconcile: voucher surface is not the period surface (cross-surface facts judged honestly)', async () => {
  // fin-close-sequence 对 voucher 面 trace facts 如实判定：voucher trace 无期间迁移 →
  // ensures 'transitionCount >= 4' 失败 → VIOLATED（跨面事实不可混用，登记为口径约束，
  // 非实现缺陷）。以真实投影为准，不改 trace。
  const trace = JSON.parse(await readFile(path.join(TRACES_DIR, FIN_VOUCHER_TRACE), 'utf8'));
  const raw = await loadPilot();
  raw.traceFacts = { source: 'wi23-manifest', steps: trace.steps };
  const report = judgeSpec(validateSpecInput(raw), BALANCED_VOUCHER_FACTS);
  assert.equal(report.specs.find((s) => s.id === 'fin-close-sequence').verdict, 'VIOLATED');
});
