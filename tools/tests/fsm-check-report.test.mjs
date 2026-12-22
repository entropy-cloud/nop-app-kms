#!/usr/bin/env node
// fsm-check-report.test.mjs — fsm-check → knowledge-report-v1 投影单测（node --test）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §4/§6；docs/design/fsm-proof-toolchain.md §8。
// 覆盖（WI3 计划 Phase 2 Proof）：
//   (a) 正常模型 → proved checks + stats fact
//   (b) 无迁移模型 → P 组 NA/VACUOUS 进 facts（state:unprovable）而不是 checks
//   (c) 无表达式模型 → S fact state:absent（不伪装成测量）
//   (d) 两次构建 fact id 相同（内容身份确定性）
//   (e) 文本渲染（legacy renderReport）输出不变
//   另：装载失败 → proved load-failure check（审计 F1.10）
//   另（WI5）：真实多模型报告通过自由度账本覆盖检查；注入未声明键抛错；
//              --report 的账本失败路径 exit 2 且文本保留、不写文件；无 --report 不读账本。
//
// 用法: node --test tools/tests/fsm-check-report.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyModel, toKnowledgeReport } from '../fsm-check.mjs';
import { buildReport, renderReport } from '../fsm-lib/report.mjs';
import {
  gateDecision, mergeDerivedFacts, serializeReport, validateKnowledgeReport,
} from '../knowledge-report.mjs';
import { assertCovered, defineLedger } from '../freedom-ledger.mjs';

const MODEL = 'm.fsm.xml';
const scopeRequired = (entry, channel) => channel === 'checks' || entry.kind === 'unprovable-check';
const TOOLS_DIR = fileURLToPath(new URL('..', import.meta.url));
const FSM_LEDGER_PATH = path.join(TOOLS_DIR, 'freedom-ledgers', 'fsm-check.json');
const FSM_CHECK_CLI = path.join(TOOLS_DIR, 'fsm-check.mjs');
const fsmLedger = () => defineLedger(JSON.parse(readFileSync(FSM_LEDGER_PATH, 'utf8')));

function normalData() {
  return {
    stateValueType: 'string',
    initial: 'A',
    var: { x: { name: 'x', type: 'int' } },
    state: {
      A: { transition: { t1: { id: 't1', event: 'go', target: 'B', when: 'x > 0' } } },
      B: { final: true },
    },
  };
}

function noTransitionData() {
  return {
    stateValueType: 'string',
    initial: 'A',
    state: { A: { final: true } },
  };
}

function project(data) {
  const v = verifyModel(data, MODEL);
  return {
    v,
    report: toKnowledgeReport({
      domain: 'fsm-check',
      models: [{ model: MODEL, checks: v.checks, warns: v.warns, stats: v.stats, findings: v.findings, invariantStats: v.invariantStats }],
    }),
  };
}

test('(a) 正常模型：proved checks + stats fact，NA 分型进 facts', () => {
  const { v, report } = project(normalData());
  assert.doesNotThrow(() => validateKnowledgeReport(report, { scopeRequired }));
  assert.ok(report.checks.length > 0);
  assert.ok(report.checks.every((c) => c.epistemic === 'proved'));
  assert.ok(report.checks.every((c) => c.scope !== undefined));
  assert.ok(!report.checks.some((c) => c.verdict === 'NOT-APPLICABLE' || c.verdict === 'VACUOUS-BY-CONSTRUCTION'));
  // stats：states/transitions 来自 verifyModel
  const stats = report.facts.find((f) => f.kind === 'model-stats');
  assert.deepEqual(stats.value, { states: 2, transitions: 1 });
  assert.equal(stats.epistemic, 'measured');
  assert.equal(stats.scope, 'control');
  // S 有表达式 → present
  const s = report.facts.find((f) => f.kind === 'semantics-findings');
  assert.equal(s.state, 'present');
  assert.equal(s.value.verdict, 'PASS');
  assert.equal(s.value.count, 0);
  assert.deepEqual(s.value.findings, []);
  assert.equal(s.provenance, 'fsm-check:S');
  // P5 no-shadow-candidates：measured(state:unprovable) 而不是 proved check
  const p5 = report.facts.find((f) => f.kind === 'unprovable-check' && f.value.checkId.startsWith('P5'));
  assert.ok(p5);
  assert.equal(p5.state, 'unprovable');
  assert.equal(p5.reason, 'no-shadow-candidates');
  assert.equal(p5.value.verdict, 'NOT-APPLICABLE');
  assert.ok(!report.checks.some((c) => c.id.startsWith('P5')));
  // warnings 事实 0 也输出
  const warnings = report.facts.find((f) => f.kind === 'warnings');
  assert.deepEqual(warnings.value, { count: v.warns.length, messages: v.warns });
  assert.equal(warnings.scope, 'control');
});

test('(b) 无迁移模型：P 组 NA/VACUOUS 进 facts(state:unprovable) 而不是 checks', () => {
  const { v, report } = project(noTransitionData());
  assert.doesNotThrow(() => validateKnowledgeReport(report, { scopeRequired }));
  const vacuousLike = v.checks.filter((c) => c.verdict === 'NOT-APPLICABLE' || c.verdict === 'VACUOUS-BY-CONSTRUCTION');
  assert.ok(vacuousLike.length >= 3, 'P0/P1/P5 应有 NA/VACUOUS 条目');
  assert.equal(
    report.checks.filter((c) => c.verdict === 'NOT-APPLICABLE' || c.verdict === 'VACUOUS-BY-CONSTRUCTION').length,
    0,
    'NA/VACUOUS 不得留在 proved checks',
  );
  for (const c of vacuousLike) {
    if (c.id === 'S 表达式解析+语义（AST 级）') {
      // S 聚合单独投影为 semantics-findings fact（见 (c)）
      const s = report.facts.find((x) => x.kind === 'semantics-findings');
      assert.equal(s.state, 'absent');
      continue;
    }
    const f = report.facts.find((x) => x.kind === 'unprovable-check' && x.value.checkId === c.id);
    assert.ok(f, `${c.id} 应投影为 fact`);
    assert.equal(f.epistemic, 'measured');
    assert.equal(f.state, 'unprovable');
    assert.equal(f.reason, c.reason);
    assert.equal(f.value.verdict, c.verdict);
    assert.equal(f.scope, 'control');
  }
});

test('(c) 无表达式模型：S fact state:absent + reason=no-expressions', () => {
  const { report } = project(noTransitionData());
  const s = report.facts.find((f) => f.kind === 'semantics-findings');
  assert.equal(s.state, 'absent');
  assert.equal(s.value, null);
  assert.equal(s.reason, 'no-expressions');
  assert.equal(s.scope, 'AST subset + method whitelist');
  assert.deepEqual(s.derivedFrom, []);
});

test('(d) 两次构建 fact id 相同（内容身份确定性）', () => {
  const one = project(normalData()).report;
  const two = project(normalData()).report;
  assert.deepEqual(one.facts.map((f) => f.id), two.facts.map((f) => f.id));
  assert.deepEqual(one.checks, two.checks);
  assert.equal(serializeReport(one), serializeReport(two));
});

test('(e) legacy 文本渲染输出不变（v1 投影是只读增量）', () => {
  const v = verifyModel(normalData(), MODEL);
  const legacy = buildReport({ domain: 'fsm-check', models: [{ model: MODEL, checks: v.checks }] });
  const before = renderReport(legacy, { totalLine: false });
  toKnowledgeReport({
    domain: 'fsm-check',
    models: [{ model: MODEL, checks: v.checks, warns: v.warns, stats: v.stats, findings: v.findings }],
  });
  const after = renderReport(legacy, { totalLine: false });
  assert.equal(before, after);
  assert.equal(before, [
    '',
    '== m.fsm.xml',
    'PASS  C0s stateValueType 已声明',
    'PASS  S 表达式解析+语义（AST 级）',
    'PASS  C0 initial 指向已声明状态',
    'PASS  C0b 迁移目标指向已声明状态',
    'PASS  P0 迁移 id 全局唯一',
    'PASS  P1 可达性',
    'PASS  P2 无死锁',
    'PASS  P3 终态封闭',
    'PASS  P4 无困局（可终结）',
    'NOT-APPLICABLE(no-shadow-candidates)  P5 确定性（守卫遮蔽）',
  ].join('\n'));
});

test('装载失败投影为 proved load-failure check（审计 F1.10），不产 stats', () => {
  const report = toKnowledgeReport({
    domain: 'fsm-check',
    models: [{ model: 'bad.fsm.xml', loadFailure: '解析失败: unexpected token' }],
  });
  assert.doesNotThrow(() => validateKnowledgeReport(report, { scopeRequired }));
  assert.equal(report.checks.length, 1);
  const c = report.checks[0];
  assert.equal(c.id, 'load-failure');
  assert.equal(c.subject, 'bad.fsm.xml');
  assert.equal(c.verdict, 'FAIL');
  assert.equal(c.epistemic, 'proved');
  assert.equal(c.approx, 'exact');
  assert.equal(c.polarity, 'safety');
  assert.equal(c.scope, 'load');
  assert.deepEqual(c.assumptions, ['文件内容即证据；xdef 与解析器版本固定']);
  assert.equal(c.message, '解析失败: unexpected token');
  assert.equal(report.facts.length, 0);
});

// ---------------- meta.invariants（I1–I3） ----------------

function projectInvariants(meta) {
  const v = verifyModel({ ...normalData(), meta }, MODEL);
  const report = toKnowledgeReport({
    domain: 'fsm-check',
    models: [{ model: MODEL, checks: v.checks, warns: v.warns, stats: v.stats, findings: v.findings, invariantStats: v.invariantStats }],
  });
  return { v, report };
}

test('invariants I1：每 model 每 code 恰好一条 aggregate exact check，投影为 proved control 并阻塞门禁', () => {
  const { v, report } = projectInvariants({ invariants: [{ id: 'a' }, { id: 'b', assert: '' }] });
  const legacy = v.checks.filter((c) => c.id === 'I1');
  assert.equal(legacy.length, 1, 'one aggregate check per code, not one per instance');
  assert.equal(legacy[0].verdict, 'FAIL');
  assert.equal(legacy[0].approx, 'exact');
  assert.equal(legacy[0].polarity, 'safety');
  assert.deepEqual(legacy[0].assumptions, [
    'invariant declaration follows the xdef xjson-map convention',
    'assert is the pinned assertion field',
  ]);
  const knowledge = report.checks.filter((c) => c.id === 'I1');
  assert.equal(knowledge.length, 1);
  assert.equal(knowledge[0].subject, MODEL);
  assert.equal(knowledge[0].scope, 'control');
  assert.equal(knowledge[0].epistemic, 'proved');
  assert.equal(knowledge[0].approx, 'exact');
  const decision = gateDecision(report);
  assert.equal(decision.accepted, false);
  assert.ok(decision.blocking.some((c) => c.id === 'I1'));
});

test('invariants I2：parse FAIL 为 exact；零 instance 的 code 完全省略（不记 PASS/NA）', () => {
  const { v } = projectInvariants({ invariants: [{ id: 'p', assert: 'x >' }] });
  const i2 = v.checks.find((c) => c.id === 'I2');
  assert.equal(i2.verdict, 'FAIL');
  assert.equal(i2.approx, 'exact');
  assert.ok(!v.checks.some((c) => c.id === 'I1' || c.id === 'I3'), 'only codes with instances produce a check');
  const clean = verifyModel(normalData(), MODEL);
  assert.ok(!clean.checks.some((c) => /^I\d/.test(c.id)), 'no declarations -> no I check');
});

test('invariants I3：under 近似永不阻塞；invariant-declarations fact 记录 declared/perScope', () => {
  const { v, report } = projectInvariants({ invariants: [{ id: 'u', assert: 'ghost > 0' }] });
  const i3 = v.checks.find((c) => c.id === 'I3');
  assert.equal(i3.verdict, 'FAIL');
  assert.equal(i3.approx, 'under');
  const fact = report.facts.find((f) => f.kind === 'invariant-declarations');
  assert.deepEqual(fact.value, { declared: 1, perScope: { root: 1 } });
  assert.equal(fact.provenance, 'fsm-check:invariants');
  assert.equal(fact.epistemic, 'measured');
  const decision = gateDecision(report);
  assert.equal(decision.accepted, true);
  assert.ok(!decision.blocking.some((c) => c.id === 'I3'));
});

test('invariants：零声明仍记录 declared=0；状态级 scope 用 fullStateId 计数', () => {
  const empty = projectInvariants(undefined);
  const emptyFact = empty.report.facts.find((f) => f.kind === 'invariant-declarations');
  assert.deepEqual(emptyFact.value, { declared: 0, perScope: { root: 0 } });

  const data = {
    ...normalData(),
    meta: { invariants: [{ id: 'r', assert: 'x > 0' }] },
    state: {
      A: { meta: { invariants: [{ id: 's', assert: 'x > 0' }] }, transition: { t1: { id: 't1', event: 'go', target: 'B', when: 'x > 0' } } },
      B: { final: true },
    },
  };
  const v = verifyModel(data, MODEL);
  const report = toKnowledgeReport({
    domain: 'fsm-check',
    models: [{ model: MODEL, checks: v.checks, warns: v.warns, stats: v.stats, findings: v.findings, invariantStats: v.invariantStats }],
  });
  const fact = report.facts.find((f) => f.kind === 'invariant-declarations');
  assert.deepEqual(fact.value, { declared: 2, perScope: { root: 1, 'state:A': 1 } });
  assert.deepEqual(v.checks.filter((c) => /^I\d/.test(c.id)), [], 'legal declarations produce no I check');
});

// ---------------- WI5：自由度账本接入 ----------------

test('WI5 覆盖：真实多模型最终报告（含 missing-approx 派生事实）通过 assertCovered', () => {
  const v1 = verifyModel(normalData(), 'a.fsm.xml');
  const v2 = verifyModel(noTransitionData(), 'b.fsm.xml');
  // 去掉一个 PASS check 的 approx：gateDecision 会派生 missing-approx fact，覆盖检查必须看最终对象。
  const checks = v1.checks.map((c) => (c.id === 'C0 initial 指向已声明状态' ? { ...c, approx: undefined } : c));
  const knowledge = toKnowledgeReport({
    domain: 'fsm-check',
    models: [
      { model: 'a.fsm.xml', checks, warns: v1.warns, stats: v1.stats, findings: v1.findings },
      { model: 'b.fsm.xml', checks: v2.checks, warns: v2.warns, stats: v2.stats, findings: v2.findings },
    ],
  });
  const decision = gateDecision(knowledge);
  assert.ok(decision.missingApprox.length > 0, '应派生 missing-approx 事实');
  const finalReport = mergeDerivedFacts(knowledge, decision.missingApprox);
  assert.doesNotThrow(() => assertCovered(fsmLedger(), finalReport));
});

test('WI5 覆盖：注入未声明键（顶层/check/fact）→ assertCovered 抛错', () => {
  const { report } = project(normalData());
  const ledger = fsmLedger();
  const badTop = structuredClone(report);
  badTop.unknown = 1;
  assert.throws(() => assertCovered(ledger, badTop), /uncovered pointer: \/unknown/);
  const badCheck = structuredClone(report);
  badCheck.checks[0].unknownField = 'x';
  assert.throws(() => assertCovered(ledger, badCheck), /uncovered pointer: \/checks\/0\/unknownField/);
  const badFact = structuredClone(report);
  badFact.facts[0].unknownField = 'x';
  assert.throws(() => assertCovered(ledger, badFact), /uncovered pointer: \/facts\/0\/unknownField/);
});

const XDEF_TEXT = `<state-machine>
  <stateValueType>string</stateValueType>
  <initial>string</initial>
  <state xdef:unique-attr="id">
    <id>string</id>
    <final>boolean</final>
    <transition xdef:unique-attr="id">
      <id>string</id>
      <event>string</event>
      <target>string</target>
      <when>xpl-predicate</when>
    </transition>
  </state>
</state-machine>
`;

const MODEL_TEXT = `<state-machine>
  <stateValueType>string</stateValueType>
  <initial>A</initial>
  <state id="A">
    <final>false</final>
    <transition id="t1">
      <event>go</event>
      <target>B</target>
      <when>ctx.flag</when>
    </transition>
  </state>
  <state id="B">
    <final>true</final>
  </state>
</state-machine>
`;

// 隔离副本：账本路径是模块相对解析，测试只能在副本上篡改，不能碰真实声明。
function makeCliRepo(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fsm-check-report-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tools = path.join(dir, 'tools');
  mkdirSync(path.join(tools, 'fsm-lib'), { recursive: true });
  mkdirSync(path.join(tools, 'freedom-ledgers'), { recursive: true });
  for (const file of ['fsm-check.mjs', 'knowledge-report.mjs', 'freedom-ledger.mjs', 'graph-proofs.mjs',
    'xlang-expr-parser.mjs', 'xml-loose.mjs', 'xdsl-loader.mjs']) {
    copyFileSync(path.join(TOOLS_DIR, file), path.join(tools, file));
  }
  for (const file of readdirSync(path.join(TOOLS_DIR, 'fsm-lib'))) {
    copyFileSync(path.join(TOOLS_DIR, 'fsm-lib', file), path.join(tools, 'fsm-lib', file));
  }
  const ledgerPath = path.join(tools, 'freedom-ledgers', 'fsm-check.json');
  copyFileSync(FSM_LEDGER_PATH, ledgerPath);
  const xdef = path.join(dir, 'state-machine.xdef');
  const model = path.join(dir, 'm.fsm.xml');
  writeFileSync(xdef, XDEF_TEXT, 'utf8');
  writeFileSync(model, MODEL_TEXT, 'utf8');
  return { dir, ledgerPath, xdef, model };
}

function runFsm(repo, args) {
  return spawnSync(
    process.execPath,
    [path.join(repo.dir, 'tools', 'fsm-check.mjs'), ...args, repo.xdef, repo.model],
    { encoding: 'utf8', cwd: repo.dir },
  );
}

test('WI5 CLI：--report 写出最终报告并通过账本覆盖检查', (t) => {
  const repo = makeCliRepo(t);
  const out = path.join(repo.dir, 'report.json');
  const r = runFsm(repo, ['--report', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /门禁阻塞项: 0/);
  assert.ok(existsSync(out));
  assert.doesNotThrow(() => assertCovered(fsmLedger(), JSON.parse(readFileSync(out, 'utf8'))));
});

test('WI5 CLI：账本漏声明 → exit 2、文本保留、不写文件', (t) => {
  const repo = makeCliRepo(t);
  const raw = JSON.parse(readFileSync(repo.ledgerPath, 'utf8'));
  raw.dimensions = raw.dimensions.filter((d) => d.match !== '/checks/*/message');
  writeFileSync(repo.ledgerPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
  const out = path.join(repo.dir, 'report.json');
  const r = runFsm(repo, ['--report', out]);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /PASS/);
  assert.match(r.stderr, /\[fsm-check\] 自由度覆盖检查失败: uncovered pointer: \/checks\/\d+\/message/);
  assert.equal(existsSync(out), false);
});

test('WI5 CLI：账本 JSON 非法 → exit 2、文本保留、不写文件', (t) => {
  const repo = makeCliRepo(t);
  writeFileSync(repo.ledgerPath, '{', 'utf8');
  const out = path.join(repo.dir, 'report.json');
  const r = runFsm(repo, ['--report', out]);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /PASS/);
  assert.match(r.stderr, /\[fsm-check\] 自由度账本解析失败:/);
  assert.equal(existsSync(out), false);
});

test('WI5 CLI：账本缺失 → --report 时 exit 2；无 --report 不读账本、行为不变', (t) => {
  const repo = makeCliRepo(t);
  rmSync(repo.ledgerPath);
  const out = path.join(repo.dir, 'report.json');
  const withReport = runFsm(repo, ['--report', out]);
  assert.equal(withReport.status, 2);
  assert.match(withReport.stdout, /PASS/);
  assert.match(withReport.stderr, /\[fsm-check\] 自由度账本缺失: .*fsm-check\.json/);
  assert.equal(existsSync(out), false);
  const withoutReport = runFsm(repo, []);
  assert.equal(withoutReport.status, 0, withoutReport.stderr);
  assert.match(withoutReport.stdout, /门禁阻塞项: 0/);
});
