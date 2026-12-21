#!/usr/bin/env node
// report-schema.test.mjs — check-report-v1 封闭键/schema 单测（node --test）。
//
// 覆盖（WI4 计划 Phase 1 Proof）：
//   1. 封闭键越界拒绝：非法 verdict/approx/polarity、非法 witness 组合、exact 无假设、NA/VACUOUS 缺 reason
//   2. summary 恒等式：applicable = pass + fail（逐层）
//   3. 零模型退出码：exitCode(0 models) 非 0
//   4. 文本渲染兼容：PASS/FAIL 行、NOT-APPLICABLE/VACUOUS 行、warns=N
//
// 用法: node --test tools/tests/report-schema.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeCheck, normalizeCheck, buildReport, exitCode, renderReport,
} from '../fsm-lib/report.mjs';
import { exhaustiveGraphChecks } from '../graph-proofs.mjs';

const ASM = ['test closed-world assumption'];

test('makeCheck: 合法 PASS（exact 带假设）', () => {
  const c = makeCheck('X', 'PASS', { assumptions: ASM });
  assert.equal(c.verdict, 'PASS');
  assert.equal(c.approx, 'exact');
  assert.ok(c.message.includes('test closed-world assumption'));
});

test('makeCheck: 封闭四态越界拒绝', () => {
  assert.throws(() => makeCheck('X', 'MAYBE', { assumptions: ASM }), /越界/);
});

test('makeCheck: approx 越界与 exact 无假设拒绝', () => {
  assert.throws(() => makeCheck('X', 'PASS', { approx: 'precise', assumptions: ASM }), /越界/);
  assert.throws(() => makeCheck('X', 'PASS'), /assumptions/);
});

test('makeCheck: polarity 越界拒绝', () => {
  assert.throws(() => makeCheck('X', 'PASS', { polarity: 'both', assumptions: ASM }), /越界/);
});

test('makeCheck: witness 仅 FAIL 且 polarity=reach', () => {
  assert.throws(() => makeCheck('X', 'PASS', { witness: 'w', assumptions: ASM }), /witness/);
  assert.throws(() => makeCheck('X', 'FAIL', { witness: 'w', polarity: 'safety', assumptions: ASM }), /witness/);
  const ok = makeCheck('X', 'FAIL', { witness: 'w', polarity: 'reach', assumptions: ASM });
  assert.equal(ok.witness, 'w');
});

test('makeCheck: NOT-APPLICABLE / VACUOUS 缺 reason 拒绝，且不设 approx', () => {
  assert.throws(() => makeCheck('X', 'NOT-APPLICABLE'), /reason/);
  assert.throws(() => makeCheck('X', 'VACUOUS-BY-CONSTRUCTION'), /reason/);
  const c = makeCheck('X', 'VACUOUS-BY-CONSTRUCTION', { reason: 'no-final-state', approx: 'under' });
  assert.equal(c.reason, 'no-final-state');
  assert.equal(c.approx, 'under');
});

test('buildReport: summary 恒等式 applicable = pass + fail 逐层成立', () => {
  const checks = [
    makeCheck('a', 'PASS', { assumptions: ASM }),
    makeCheck('b', 'FAIL', { witness: 'w', polarity: 'reach', assumptions: ASM }),
    makeCheck('c', 'NOT-APPLICABLE', { reason: 'r' }),
    makeCheck('d', 'VACUOUS-BY-CONSTRUCTION', { reason: 'r', approx: 'under' }),
  ];
  const r = buildReport({ domain: 'test', models: [{ model: 'm1', checks }] });
  assert.equal(r.summary.applicable, r.summary.pass + r.summary.fail);
  assert.deepEqual(r.models[0].summary, {
    pass: 1, fail: 1, notApplicable: 1, vacuous: 1, applicable: 2, total: 4,
  });
  assert.equal(r.schema, 'check-report-v1');
  assert.deepEqual(Object.keys(r).sort(), ['domain', 'models', 'schema', 'summary']);
  assert.deepEqual(Object.keys(r.models[0]).sort(), ['checks', 'model', 'summary']);
  assert.deepEqual(
    Object.keys(r.models[0].checks[0]).sort(),
    ['approx', 'id', 'message', 'polarity', 'verdict'],
  );
});

test('normalizeCheck: 收纳 graph-proofs 显式判定对象', () => {
  const js = exhaustiveGraphChecks({
    states: new Set(['A', 'B']), initial: 'A', finals: new Set(['B']),
    edges: [{ from: 'A', id: 't', event: 'go', target: 'B' }],
  });
  for (const j of js) assert.doesNotThrow(() => normalizeCheck(j));
});

test('graph-proofs P5: only guard shadowing fails; all-unguarded multi-target is not-applicable', () => {
  const base = { states: new Set(['A', 'B']), initial: 'A', finals: new Set(['B']) };
  const hasGuard = (e) => e.when !== undefined;
  const p5 = (edges) => exhaustiveGraphChecks({ ...base, edges, hasGuard }).find((c) => c.id.startsWith('P5'));
  const unguarded = [
    { from: 'A', id: 't1', event: 'go', target: 'B' },
    { from: 'A', id: 't2', event: 'go', target: 'B' },
  ];
  assert.equal(p5(unguarded).verdict, 'NOT-APPLICABLE');
  assert.equal(p5(unguarded).reason, 'multi-target-no-guards');
  assert.equal(p5([
    { from: 'A', id: 't1', event: 'go', target: 'B', when: 'x>0' },
    { from: 'A', id: 't2', event: 'go', target: 'B' },
  ]).verdict, 'FAIL', 'unguarded edge shadows a guarded one');
  assert.equal(p5([
    { from: 'A', id: 't1', event: 'go', target: 'B', when: 'x>0' },
    { from: 'A', id: 't2', event: 'go', target: 'B', when: 'x<1' },
  ]).verdict, 'FAIL', 'two guarded edges may overlap');
});

test('graph-proofs P1: declared-only unreachable states are not-applicable, real ones still fail', () => {
  const base = {
    states: new Set(['A', 'B', 'C']), initial: 'A', finals: new Set(['B']),
    edges: [{ from: 'A', id: 't', event: 'go', target: 'B' }],
  };
  const p1 = (declaredOnly, extra = {}) =>
    exhaustiveGraphChecks({ ...base, ...extra, declaredOnly }).find((c) => c.id.startsWith('P1'));
  assert.equal(p1(new Set()).verdict, 'FAIL');
  assert.equal(p1(new Set(['C'])).verdict, 'NOT-APPLICABLE');
  assert.equal(p1(new Set(['C'])).reason, 'declared-only');
  const mixed = exhaustiveGraphChecks({
    states: new Set(['A', 'B', 'C', 'D']), initial: 'A', finals: new Set(['B']),
    edges: [{ from: 'A', id: 't', event: 'go', target: 'B' }], declaredOnly: new Set(['C']),
  }).find((c) => c.id.startsWith('P1'));
  assert.equal(mixed.verdict, 'FAIL');
  assert.ok(mixed.witness.includes('D') && !mixed.witness.includes('C'), mixed.witness);
});

test('exitCode: 零模型非 0；有 FAIL 非 0；全过 0', () => {
  const ok = makeCheck('a', 'PASS', { assumptions: ASM });
  const bad = makeCheck('a', 'FAIL', { witness: 'w', polarity: 'reach', assumptions: ASM });
  assert.equal(exitCode(buildReport({ domain: 'd', models: [] })), 1);
  assert.equal(exitCode(buildReport({ domain: 'd', models: [{ model: 'm', checks: [ok] }] })), 0);
  assert.equal(exitCode(buildReport({ domain: 'd', models: [{ model: 'm', checks: [bad] }] })), 1);
});

test('renderReport: 四态文本行 + warns 注入', () => {
  const checks = [
    makeCheck('p', 'PASS', { assumptions: ASM }),
    makeCheck('f', 'FAIL', { witness: 'trapped: [X]', polarity: 'reach', assumptions: ASM }),
    makeCheck('n', 'NOT-APPLICABLE', { reason: 'no-expressions' }),
    makeCheck('v', 'VACUOUS-BY-CONSTRUCTION', { reason: 'no-final-state', approx: 'under' }),
  ];
  const r = buildReport({ domain: 'd', models: [{ model: 'm.fsm.xml', checks }] });
  const out = renderReport(r, { extraLines: () => ['WARN  demo', 'warns=1'] });
  assert.ok(out.includes('== m.fsm.xml'));
  assert.ok(out.includes('PASS  p'));
  assert.ok(out.includes('FAIL  f  [trapped: [X]]'));
  assert.ok(out.includes('NOT-APPLICABLE(no-expressions)  n'));
  assert.ok(out.includes('VACUOUS-BY-CONSTRUCTION(no-final-state)  v'));
  assert.ok(out.includes('warns=1'));
  assert.ok(out.includes('总计失败项: 1'));
});
