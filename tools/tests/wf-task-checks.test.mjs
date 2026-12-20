// wf-task-checks.test.mjs — WI14 wf/task 检查器语义级升级单元测试（node --test）。
//
// 覆盖（计划钉死的验证键 wf-task-test）：
//   join 建模（多入边汇聚点 + ref-action 间接边）/ 新不变式 WARN 封顶（绝不进 FAIL 通道）
//   T2 graph 元素（enterSteps/exitSteps/firstStep 引用 + 显式边 DAG 无环 FAIL）
//   choose 遮蔽（WARN）/ load-failure（0 字节 → FAIL + exit 1）/ 四态 summary（WARN 不计 fail）

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseXmlLoose } from '../xml-loose.mjs';
import { checkWorkflow, buildGraph, loadWorkflow } from '../wf-check.mjs';
import { checkTask, findCycle } from '../task-check.mjs';
import { buildReport, renderReport, exitCode } from '../fsm-lib/report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const fails = (r) => r.checks.filter((c) => c.verdict === 'FAIL');
const verdictOf = (r, id) => r.checks.find((c) => c.id === id)?.verdict;

// ---------- wf: join 建模 ----------

const JOIN_FLOW = `<workflow>
  <start startStepName="wf-start"/>
  <end/>
  <actions>
    <action name="go"><transition><to-step stepName="l"/><to-step stepName="r"/></transition></action>
    <action name="lDone"><transition><to-step stepName="m"/></transition></action>
    <action name="rDone"><transition><to-step stepName="m"/></transition></action>
    <action name="mDone"><transition><to-end/></transition></action>
  </actions>
  <steps>
    <step name="wf-start"><ref-actions><ref-action name="go"/></ref-actions></step>
    <step name="l"><ref-actions><ref-action name="lDone"/></ref-actions></step>
    <step name="r"><ref-actions><ref-action name="rDone"/></ref-actions></step>
    <join name="m" joinType="and"><ref-actions><ref-action name="mDone"/></ref-actions></join>
  </steps>
</workflow>`;

test('wf join 建模：join 多入边汇聚点 + ref-action 间接边，图性质 PASS', () => {
  const r = checkWorkflow(JOIN_FLOW, 'join-flow');
  assert.equal(verdictOf(r, 'W3 transition 引用'), 'PASS');
  assert.equal(verdictOf(r, 'P1 可达性'), 'PASS');
  assert.equal(verdictOf(r, 'P2 无死锁'), 'PASS');
  assert.equal(verdictOf(r, 'P4 end 可达（可终结）'), 'PASS');
  assert.ok(r.warns.some((w) => w.startsWith('[N1')), 'join 缺省等待集应产生 N1 WARN');
});

test('wf join 建模：join 未注册时同图在旧口径下孤立（回归防倒退）', () => {
  const { steps } = buildGraph(parseXmlLoose(JOIN_FLOW));
  assert.ok(steps.has('m'), 'join 必须注册为图节点');
  assert.equal(steps.get('m').tag, 'join');
  assert.deepEqual([...steps.get('m').toSteps].sort(), []);
  // wf-start 的出边来自根级 actions（ref-action 间接边）
  assert.equal(steps.get('wf-start').toSteps.size, 2);
});

test('wf join waitStepNames 显式 vs 图前驱推导不一致 → WARN 不 FAIL', () => {
  const xml = JOIN_FLOW.replace('<join name="m" joinType="and">', '<join name="m" joinType="and" waitStepNames="l">');
  const r = checkWorkflow(xml, 'join-wait-mismatch');
  assert.ok(r.warns.some((w) => w.startsWith('[N1') && w.includes('≠')), '显式≠推导应 WARN');
  assert.equal(fails(r).filter((c) => c.id.startsWith('N')).length, 0, '新不变式绝不进 FAIL 通道');
});

test('wf splitType=or 多目标 → WARN（N2）；守卫图 P1 approx=over', () => {
  const xml = JOIN_FLOW.replace('<transition><to-step stepName="l"/><to-step stepName="r"/></transition>',
    '<transition splitType="or"><to-step stepName="l"/><to-step stepName="r"/></transition>');
  const r = checkWorkflow(xml, 'split-or');
  assert.ok(r.warns.some((w) => w.startsWith('[N2')), 'or 多目标应 WARN');
  const p1 = r.checks.find((c) => c.id === 'P1 可达性');
  assert.equal(p1.verdict, 'PASS');
  assert.equal(p1.approx, 'over', '有守卫面存在时 P1 PASS 为 may-reachable 过近似（or split 视同守卫面）');
});

test('wf 真缺陷保持 FAIL：悬空引用/孤立步骤/不可终结', () => {
  const xml = `<workflow>
    <start startStepName="a"/>
    <end/>
    <steps>
      <step name="a"><transition><to-step stepName="ghost"/></transition></step>
      <step name="orphan"><transition><to-step stepName="orphan"/></transition></step>
    </steps>
  </workflow>`;
  const r = checkWorkflow(xml, 'broken-wf');
  assert.equal(verdictOf(r, 'W3 transition 引用'), 'FAIL');
  assert.equal(verdictOf(r, 'P1 可达性'), 'FAIL');
  assert.equal(verdictOf(r, 'P4 end 可达（可终结）'), 'FAIL');
});

test('wf 四态接线：domain=wf-check，WARN 不计 summary.fail 与退出码', () => {
  const r = checkWorkflow(JOIN_FLOW, 'four-state');
  const report = buildReport({ domain: 'wf-check', models: [{ model: 'm', checks: r.checks }] });
  assert.equal(report.domain, 'wf-check');
  assert.equal(report.summary.fail, 0);
  assert.equal(exitCode(report), 0);
  const rendered = renderReport(report, { extraLines: () => r.warns.map((w) => `WARN  ${w}`) });
  assert.ok(rendered.includes('WARN'), 'WARN 属渲染面');
  const n3 = r.checks.find((c) => c.id === 'N3 on-signal↔waitSignals 对账');
  assert.equal(n3.verdict, 'NOT-APPLICABLE', 'N3 对账显式 N-A');
  assert.ok(['no-signal-emitters', 'no-wait-signals'].includes(n3.reason));
});

test('wf load-failure：0 字节文件 → load-failure FAIL 且 exit 1（CLI 契约）', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wi14-wf-'));
  try {
    const f = path.join(dir, 'empty.xwf');
    writeFileSync(f, '');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'wf-check.mjs'), f], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL {2}load-failure/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wf x:extends 模型经 mergeDelta 合并后判定（合并有效模型口径）', () => {
  const base = `<workflow><start startStepName="start"/><end/><steps><step name="start"><transition><to-end/></transition></step></steps></workflow>`;
  const child = `<workflow x:extends="/nop/wf/base/oa.xwf"></workflow>`;
  const { root } = loadWorkflow(child, { resolveBase: () => base });
  const { steps, startStep } = buildGraph(root);
  assert.equal(startStep, 'start');
  assert.ok(steps.has('start'));
});

// ---------- task: T2 graph 元素 ----------

test('task T2：graph enterSteps/exitSteps 悬空引用 FAIL', () => {
  const xml = `<task><steps><graph name="g" enterSteps="ghost" exitSteps="exit">
    <steps><xpl name="exit"><source>return 1</source></xpl></steps>
  </graph></steps></task>`;
  const r = checkTask(xml, 't2-dangling');
  assert.equal(verdictOf(r, 'T2 graphMode 引用'), 'FAIL');
  assert.ok(JSON.stringify(r.checks).includes('ghost'));
});

test('task T2：显式边 next/waitSteps 引用 FAIL + DAG 环 FAIL', () => {
  const xml = `<task><steps><graph name="g" enterSteps="a" exitSteps="b">
    <steps>
      <xpl name="a" next="b" nextOnError="nope"><source>return 1</source></xpl>
      <xpl name="b" next="a"><source>return 2</source></xpl>
    </steps>
  </graph></steps></task>`;
  const r = checkTask(xml, 't2-cycle');
  assert.equal(verdictOf(r, 'T2 graphMode 引用'), 'FAIL');
  const dag = r.checks.find((c) => c.id === 'T2 graphMode DAG 无环');
  assert.equal(dag.verdict, 'FAIL');
  assert.ok(dag.message.includes('a -> b -> a'));
});

test('task T2：无显式边 graph → DAG 判定 NOT-APPLICABLE(no-explicit-edges)', () => {
  const xml = `<task><steps><graph name="g" enterSteps="a" exitSteps="a">
    <steps><xpl name="a"><source>return 1</source></xpl></steps>
  </graph></steps></task>`;
  const r = checkTask(xml, 't2-no-edges');
  assert.equal(verdictOf(r, 'T2 graphMode DAG 无环'), 'NOT-APPLICABLE');
});

test('task findCycle：纯函数环检测（变异背书）', () => {
  assert.equal(findCycle([{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }]), null);
  assert.deepEqual(findCycle([{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }]), ['a', 'b', 'a']);
});

// ---------- task: 新不变式 WARN 封顶 ----------

test('task choose/if 完全性：缺 otherwise/else 与 case 遮蔽 → WARN，绝不 FAIL', () => {
  const xml = `<task><input name="x" type="Integer"/>
  <steps>
    <choose name="c">
      <case match="x == 1"><steps><xpl name="r1"><source>return 1</source></xpl></steps></case>
      <case match="x == 1"><steps><xpl name="r2"><source>return 2</source></xpl></steps></case>
    </choose>
    <if name="i"><steps><xpl name="t"><source>return 1</source></xpl></steps></if>
  </steps></task>`;
  const r = checkTask(xml, 'choose-if');
  assert.ok(r.warns.filter((w) => w.startsWith('[N1')).length >= 3, `应含遮蔽+缺 otherwise+缺 else WARN: ${JSON.stringify(r.warns)}`);
  assert.equal(fails(r).filter((c) => c.id.startsWith('N')).length, 0, '新不变式绝不进 FAIL 通道');
});

test('task STEP_RESULTS 跨步骤作用域 → WARN（T5 不 FAIL）；普通未声明标识符保持 FAIL', () => {
  const xml = `<task><input name="x" type="Integer"/>
  <steps>
    <xpl name="s"><source>return STEP_RESULTS.other.outputs.RESULT + zzz</source></xpl>
  </steps></task>`;
  const r = checkTask(xml, 'scope');
  assert.equal(verdictOf(r, 'T5 标识符解析'), 'FAIL', '普通未声明标识符 zz z 仍 FAIL');
  assert.ok(!JSON.stringify(r.checks.find((c) => c.id === 'T5 标识符解析').message).includes('STEP_RESULTS'), 'STEP_RESULTS 不进 FAIL message');
  assert.ok(r.warns.some((w) => w.startsWith('[T5') && w.includes('STEP_RESULTS')));
});

test('task T6 maxRetryCount 负数 → WARN；allowFailure/compensation/persistVars N-A(not-in-corpus)', () => {
  const xml = `<task><steps><xpl name="s" maxRetryCount="-1"><source>return 1</source></xpl></steps></task>`;
  const r = checkTask(xml, 'retry-na');
  assert.ok(r.warns.some((w) => w.startsWith('[T6') && w.includes('-1')));
  assert.equal(verdictOf(r, 'N2 allowFailure/compensation 对账'), 'NOT-APPLICABLE');
  assert.equal(r.checks.find((c) => c.id === 'N2 allowFailure/compensation 对账').reason, 'not-in-corpus');
  assert.equal(verdictOf(r, 'N3 persistVars/saveState 恢复一致性'), 'NOT-APPLICABLE');
});

test('task 四态接线：domain=task-check，T 组 FAIL 进 summary，WARN 不计', () => {
  const xml = `<task><input name="x" type="Integer"/>
  <steps><xpl name="s"><source>return STEP_RESULTS.a.outputs.RESULT</source></xpl></steps></task>`;
  const r = checkTask(xml, 'four-state-task');
  const report = buildReport({ domain: 'task-check', models: [{ model: 'm', checks: r.checks }] });
  assert.equal(report.domain, 'task-check');
  assert.equal(report.summary.fail, 0, '仅 STEP_RESULTS WARN → summary.fail=0');
  assert.equal(exitCode(report), 0);
});

test('task load-failure：0 字节文件 → load-failure FAIL 且 exit 1（CLI 契约，WI14 修复裸崩）', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wi14-task-'));
  try {
    const f = path.join(dir, 'empty.task.xml');
    writeFileSync(f, '');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'task-check.mjs'), f], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL {2}load-failure/);
    assert.match(r.stdout, /loadFailures=1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
