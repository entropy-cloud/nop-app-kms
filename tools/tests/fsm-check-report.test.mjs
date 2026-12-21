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
//
// 用法: node --test tools/tests/fsm-check-report.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyModel, toKnowledgeReport } from '../fsm-check.mjs';
import { buildReport, renderReport } from '../fsm-lib/report.mjs';
import { validateKnowledgeReport, serializeReport } from '../knowledge-report.mjs';

const MODEL = 'm.fsm.xml';
const scopeRequired = (entry, channel) => channel === 'checks' || entry.kind === 'unprovable-check';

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
      models: [{ model: MODEL, checks: v.checks, warns: v.warns, stats: v.stats, findings: v.findings }],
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
