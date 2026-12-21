#!/usr/bin/env node
// signal-calibration.test.mjs — 信号校准单测（node --test）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.3/§5；
// 计划：docs/plans/knowledge-surface/2026-12-21-2050-wi12-signal-calibration-plan.md。
//
// 覆盖：
//   1. 抽取：signals 必须是 heuristic，judgment 标签的 targets 三来源
//   2. 目标归一化与标识符 token：两侧对称，普通英文词不参与
//   3. 配对：正/负/未裁决/无交集/正负冲突/judgment id 直指
//   4. 校准数学：distinct id 计数、per-kind precision、整体 recall 与 minLabels 门控
//   5. 无标签拒绝自评：改 score/confidence 不改变任何数值
//   6. 建议：策略常量驱动，写为合法 v1 judgment 报告；回灌不改变数值（无自评）

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildKnowledgeReport,
  makeJudgment,
  makeSignal,
  validateKnowledgeReport,
} from '../knowledge-report.mjs';
import {
  ID_TOKEN,
  POLICY,
  calibrate,
  extractLabels,
  extractSignals,
  idTokens,
  labelPolarity,
  matchSignals,
  normalizeTarget,
  recommendationReport,
  recommend,
} from '../signal-calibration.mjs';

const OBSERVED_AT = '2026-12-21T04:02:00Z';
const FIXTURE = new URL('../knowledge-query/tests/fixtures/derived-knowledge-report.json', import.meta.url);

// ---------------- 夹具 ----------------

function signal(over = {}) {
  return makeSignal({
    kind: 'risk-rank',
    subject: 'svc/order',
    score: 0.8,
    confidence: 0.6,
    reason: 'C1 ranks above average risk',
    provenance: 'fsm-check P1',
    suggests: ['review:C1'],
    ...over,
  });
}

function judgment(over = {}) {
  return makeJudgment({
    question: 'Is the C1 failure a real defect?',
    verdict: 'accept',
    actor: 'human:maintainer',
    rationale: 'the witness replays against the declared model',
    inputs: ['fact-32d96c3a3a4f758f'],
    observedAt: OBSERVED_AT,
    ...over,
  });
}

function report({ signals = [], judgments = [] } = {}) {
  return buildKnowledgeReport({ domain: 'test-domain', signals, judgments });
}

function matchOne(signalOver = {}, judgmentOver = {}) {
  const r = report({ signals: [signal(signalOver)], judgments: [judgment(judgmentOver)] });
  return matchSignals(extractSignals(r), extractLabels(r))[0];
}

function fixtureReport() {
  return JSON.parse(readFileSync(FIXTURE, 'utf8'));
}

function calibrationReport({ signalOver = [], labelOver = [] } = {}) {
  return report({
    signals: signalOver.map((s) => signal(s)),
    judgments: labelOver.map((l) => judgment({ question: 'Is the target a real defect?', ...l })),
  });
}

/** 只投影校准数值（不含随 score/confidence 变化的 signal id），用于“数值不变”断言。 */
function metrics(cal) {
  return {
    kinds: cal.kinds.map((k) => ({
      kind: k.kind,
      signals: k.signals,
      signalsLabeled: k.signalsLabeled,
      positiveLabels: k.positiveLabels,
      negativeLabels: k.negativeLabels,
      labeledLabels: k.labeledLabels,
      precision: k.precision,
      state: k.state,
      reason: k.reason,
    })),
    recall: cal.recall,
    recallState: cal.recallState,
    recallReason: cal.recallReason,
    positiveLabelsTotal: cal.positiveLabelsTotal,
    matchedPositiveLabels: cal.matchedPositiveLabels,
    // signal id 随 score/confidence 变化（内容身份），但冲突的 label 结构不应变化。
    conflicts: cal.conflicts.map((c) => ({
      kind: c.kind,
      positiveLabels: c.positiveLabels,
      negativeLabels: c.negativeLabels,
    })),
  };
}

// ---------------- 1. 抽取 ----------------

test('extractSignals：committed fixture 的 signal 被抽出且字段完整', () => {
  const signals = extractSignals(fixtureReport());
  assert.equal(signals.length, 1);
  assert.deepEqual(Object.keys(signals[0]).sort(), [
    'confidence', 'id', 'kind', 'provenance', 'score', 'subject', 'suggests',
  ]);
  assert.equal(signals[0].kind, 'risk-rank');
  assert.deepEqual(signals[0].suggests, ['review:C1']);
});

test('extractSignals：非 heuristic signal 抛错，不猜类别', () => {
  assert.throws(
    () => extractSignals({ signals: [{ id: 's1', kind: 'k', epistemic: 'measured', suggests: [] }] }),
    /不是 heuristic/,
  );
  assert.throws(() => extractSignals({ signals: [{ id: 's2', kind: 'k', suggests: [] }] }), /不是 heuristic/);
});

test('extractLabels：targets = inputs ∪ judgment.id ∪ question 标识符（全部归一化）', () => {
  const f = fixtureReport();
  const [label] = extractLabels(f);
  assert.equal(label.polarity, 'positive');
  assert.ok(label.targets.includes('C1'), 'question 的 C1 进 targets');
  assert.ok(label.targets.includes(f.judgments[0].id), 'judgment 自身 id 进 targets');
  assert.ok(label.targets.includes('fact-32d96c3a3a4f758f'), 'inputs 进 targets');
  assert.deepEqual(label.targets, [...new Set(label.targets)].sort(), 'targets 去重且排序');
});

test('extractLabels：inputs 中的 review: 前缀同样被归一化（两侧对称）', () => {
  const r = report({ judgments: [judgment({ question: 'Anything?', inputs: ['review:C1'] })] });
  const [label] = extractLabels(r);
  assert.ok(label.targets.includes('C1'));
  assert.ok(!label.targets.includes('review:C1'));
});

test('labelPolarity：accept/confirm 正、reject/retract 负、pending-review 为 none', () => {
  for (const v of ['accept', 'accepted', 'confirm']) assert.equal(labelPolarity(v), 'positive');
  for (const v of ['reject', 'rejected', 'dismiss', 'retract']) assert.equal(labelPolarity(v), 'negative');
  for (const v of ['pending-review', 'needs-info', '']) assert.equal(labelPolarity(v), 'none');
});

// ---------------- 2. 标识符 token 与归一化 ----------------

test('idTokens：只收标识符样 token，普通英文词不匹配', () => {
  assert.deepEqual(
    idTokens('review:C1 fact-d680abc123 MC01 P1 the failure is real'),
    ['review:C1', 'fact-d680abc123', 'MC01', 'P1'],
  );
  assert.deepEqual(idTokens('the failure is real'), []);
  assert.deepEqual(idTokens(''), []);
});

test('ID_TOKEN：非全局形态可用且不携带 lastIndex 状态', () => {
  assert.equal(ID_TOKEN.test('C1'), true);
  assert.equal(ID_TOKEN.test('the'), false);
  assert.equal(ID_TOKEN.test('MC01'), true);
});

test('normalizeTarget：只剥已登记的 review: 前缀，其余原样', () => {
  assert.equal(normalizeTarget('review:C1'), 'C1');
  assert.equal(normalizeTarget('C1'), 'C1');
  assert.equal(normalizeTarget('fact-d680abc123'), 'fact-d680abc123');
  assert.equal(normalizeTarget('decision:abc'), 'decision:abc');
  assert.equal(normalizeTarget('review:'), 'review:');
  assert.equal(normalizeTarget('  review:C1  '), 'C1');
  assert.throws(() => normalizeTarget(1), /必须是字符串/);
});

test('extractLabels：普通词（the/failure/real）不产生 target', () => {
  const r = report({
    judgments: [judgment({ question: 'Is the failure real or fake?', inputs: ['fact-x'] })],
  });
  const [label] = extractLabels(r);
  for (const word of ['the', 'failure', 'real', 'fake']) {
    assert.ok(!label.targets.includes(word), `普通词 "${word}" 不应成为 target`);
  }
  assert.deepEqual(label.targets, [r.judgments[0].id, 'fact-x'].sort());
});

// ---------------- 3. 配对 ----------------

test('配对：fixture 的 review:C1 ↔ question C1 为 positive', () => {
  const f = fixtureReport();
  const [matched] = matchSignals(extractSignals(f), extractLabels(f));
  assert.equal(matched.polarity, 'positive');
  assert.deepEqual(matched.matchedLabels, [f.judgments[0].id]);
});

test('配对：reject → negative', () => {
  assert.equal(matchOne({}, { verdict: 'reject' }).polarity, 'negative');
});

test('配对：pending-review → unlabeled（未裁决不是负标签）', () => {
  const m = matchOne({}, { verdict: 'pending-review' });
  assert.equal(m.polarity, 'unlabeled');
  assert.equal(m.matchedLabels.length, 1, '仍记录配对，只是不计正负');
  assert.deepEqual(m.matchedNegativeLabels, []);
});

test('配对：无交集 → unlabeled', () => {
  const m = matchOne({ suggests: ['review:X9'] }, { question: 'Is the Z8 thing real?', inputs: ['fact-y'] });
  assert.equal(m.polarity, 'unlabeled');
  assert.deepEqual(m.matchedLabels, []);
});

test('配对：同一 signal 命中正负 → conflicts 可汇总且 polarity=positive', () => {
  const r = report({
    signals: [signal()],
    judgments: [judgment(), judgment({ verdict: 'reject' })],
  });
  const matched = matchSignals(extractSignals(r), extractLabels(r));
  assert.equal(matched.length, 1);
  assert.equal(matched[0].polarity, 'positive');
  assert.equal(matched[0].matchedPositiveLabels.length, 1);
  assert.equal(matched[0].matchedNegativeLabels.length, 1);
  assert.equal(matched[0].matchedLabels.length, 2);
  const cal = calibrate([r]);
  assert.equal(cal.conflicts.length, 1);
  assert.equal(cal.conflicts[0].kind, 'risk-rank');
  assert.equal(cal.conflicts[0].positiveLabels.length, 1);
  assert.equal(cal.conflicts[0].negativeLabels.length, 1);
});

test('配对：suggests 直接指向 judgment id → 命中（最强链接）', () => {
  const j = judgment({ question: 'Any concern here?', inputs: ['fact-x'] });
  const r = report({ signals: [signal({ suggests: [j.id] })], judgments: [j] });
  const [matched] = matchSignals(extractSignals(r), extractLabels(r));
  assert.equal(matched.polarity, 'positive');
  assert.deepEqual(matched.matchedLabels, [j.id]);
});

test('配对：一个 signal 可命中多个 label', () => {
  const j1 = judgment();
  const j2 = judgment({ question: 'Second look at C1?', inputs: ['fact-other'] });
  const r = report({ signals: [signal()], judgments: [j1, j2] });
  const [matched] = matchSignals(extractSignals(r), extractLabels(r));
  assert.equal(matched.matchedLabels.length, 2);
});

// ---------------- 4. 校准数学 ----------------

test('calibrate：kind A 5 个 distinct labels（3 正/2 负）→ precision 0.6、downgrade；kind B 2 个 → unprovable', () => {
  const r = calibrationReport({
    signalOver: [
      { kind: 'alpha', suggests: ['review:A1', 'review:A2', 'review:A3', 'review:B1', 'review:B2'], score: 0.9 },
      { kind: 'beta', suggests: ['review:C1', 'review:C2'], score: 0.4 },
    ],
    labelOver: [
      { inputs: ['review:A1'], verdict: 'accept' },
      { inputs: ['review:A2'], verdict: 'accept' },
      { inputs: ['review:A3'], verdict: 'accept' },
      { inputs: ['review:B1'], verdict: 'reject' },
      { inputs: ['review:B2'], verdict: 'reject' },
      { inputs: ['review:C1'], verdict: 'accept' },
      { inputs: ['review:C2'], verdict: 'reject' },
    ],
  });
  const cal = calibrate([r]);
  const alpha = cal.kinds.find((k) => k.kind === 'alpha');
  assert.equal(alpha.signals, 1);
  assert.equal(alpha.signalsLabeled, 1);
  assert.equal(alpha.positiveLabels, 3);
  assert.equal(alpha.negativeLabels, 2);
  assert.equal(alpha.labeledLabels, 5);
  assert.equal(alpha.precision, 0.6);
  assert.equal(alpha.state, 'present');
  assert.equal(alpha.reason, null);

  const beta = cal.kinds.find((k) => k.kind === 'beta');
  assert.equal(beta.labeledLabels, 2);
  assert.equal(beta.precision, null);
  assert.equal(beta.state, 'unprovable');
  assert.equal(beta.reason, 'insufficient-labels:2/5');

  const recs = recommend(cal);
  assert.equal(recs.find((x) => x.kind === 'alpha').action, 'downgrade');
  assert.equal(recs.find((x) => x.kind === 'beta').action, 'insufficient-evidence');
  const alphaSignalId = r.signals.find((s) => s.kind === 'alpha').id;
  assert.deepEqual(recs.find((x) => x.kind === 'alpha').signalIds, [alphaSignalId]);
  assert.match(recs.find((x) => x.kind === 'alpha').rationale, /precision=0\.6/);
  assert.match(recs.find((x) => x.kind === 'alpha').rationale, /thresholds:/);

  // positive labels = A1,A2,A3,C1 = 4 < minLabels → recall 被门控为 null 并给 reason
  assert.equal(cal.positiveLabelsTotal, 4);
  assert.equal(cal.matchedPositiveLabels, 4);
  assert.equal(cal.recall, null);
  assert.equal(cal.recallState, 'unprovable');
  assert.equal(cal.recallReason, 'insufficient-labels:4/5');
});

test('calibrate：两个 signal 命中同一 positive label → positiveLabels 计 1（不是 2）', () => {
  const r = calibrationReport({
    signalOver: [
      { kind: 'alpha', suggests: ['review:A1'], score: 0.1 },
      { kind: 'alpha', suggests: ['review:A1'], score: 0.2 },
    ],
    labelOver: [{ inputs: ['review:A1'], verdict: 'accept' }],
  });
  const cal = calibrate([r]);
  const a = cal.kinds[0];
  assert.equal(cal.signals, 2);
  assert.equal(a.signals, 2);
  assert.equal(a.signalsLabeled, 2);
  assert.equal(a.positiveLabels, 1);
  assert.equal(a.labeledLabels, 1);
  assert.equal(a.precision, null, '标签不足时拒绝给分');
  assert.equal(calibrate([r], { minLabels: 1 }).kinds[0].precision, 1);
});

test('calibrate：一个 signal 命中两个 labels → 计 2', () => {
  const r = calibrationReport({
    signalOver: [{ kind: 'alpha', suggests: ['review:A1', 'review:A2'] }],
    labelOver: [
      { inputs: ['review:A1'], verdict: 'accept' },
      { inputs: ['review:A2'], verdict: 'reject' },
    ],
  });
  const cal = calibrate([r]);
  const a = cal.kinds[0];
  assert.equal(a.positiveLabels, 1);
  assert.equal(a.negativeLabels, 1);
  assert.equal(a.labeledLabels, 2);
  assert.equal(a.precision, null, '标签不足时拒绝给分');
  assert.equal(calibrate([r], { minLabels: 2 }).kinds[0].precision, 0.5);
});

test('calibrate：有 positive label 未被任何 signal 命中 → recall < 1 且 ∈ [0,1]', () => {
  const r = calibrationReport({
    signalOver: [{ kind: 'alpha', suggests: ['review:A1', 'review:A2', 'review:A3', 'review:A4'] }],
    labelOver: ['A1', 'A2', 'A3', 'A4', 'A5'].map((t) => ({ inputs: [`review:${t}`], verdict: 'accept' })),
  });
  const cal = calibrate([r]);
  assert.equal(cal.positiveLabelsTotal, 5);
  assert.equal(cal.matchedPositiveLabels, 4);
  assert.equal(cal.recall, 0.8);
  assert.ok(cal.recall >= 0 && cal.recall <= 1);
  assert.equal(cal.recallState, 'present');
  assert.equal(cal.recallReason, null);
});

test('calibrate：整体 recall 同样受 minLabels 门控（分母不足 → null + state/reason）', () => {
  const r = calibrationReport({
    signalOver: [{ kind: 'alpha', suggests: ['review:A1'] }],
    labelOver: ['A1', 'A2', 'A3', 'A4'].map((t) => ({ inputs: [`review:${t}`], verdict: 'accept' })),
  });
  const cal = calibrate([r]);
  assert.equal(cal.positiveLabelsTotal, 4);
  assert.equal(cal.matchedPositiveLabels, 1);
  assert.equal(cal.recall, null);
  assert.equal(cal.recallState, 'unprovable');
  assert.equal(cal.recallReason, 'insufficient-labels:4/5');
  const lowered = calibrate([r], { minLabels: 4 });
  assert.equal(lowered.recall, 0.25);
});

test('calibrate：完全无标签 → 全 unprovable、全 insufficient-evidence、recall null', () => {
  const r = report({ signals: [signal({ suggests: ['review:Z9'] })] });
  const cal = calibrate([r]);
  assert.equal(cal.kinds.length, 1);
  assert.equal(cal.kinds[0].state, 'unprovable');
  assert.equal(cal.kinds[0].precision, null);
  assert.equal(cal.kinds[0].reason, 'insufficient-labels:0/5');
  assert.equal(cal.recall, null);
  assert.equal(cal.positiveLabelsTotal, 0);
  assert.equal(cal.matchedPositiveLabels, 0);
  assert.deepEqual(recommend(cal).map((x) => x.action), ['insufficient-evidence']);
});

test('calibrate：不同报告中的同一 id 只计一次（distinct id 计数域）', () => {
  const r = calibrationReport({
    signalOver: [{ kind: 'alpha', suggests: ['review:A1'] }],
    labelOver: [{ inputs: ['review:A1'], verdict: 'accept' }],
  });
  const cal = calibrate([r, r]);
  assert.equal(cal.reports, 2);
  assert.equal(cal.signals, 1);
  assert.equal(cal.labels, 1);
  assert.equal(cal.kinds[0].positiveLabels, 1);
});

test('策略常量：阈值是显式策略，不是校准得出的真值', () => {
  assert.deepEqual(POLICY, { minLabels: 5, removeBelow: 0.5, downgradeBelow: 0.8 });
  assert.throws(() => calibrate([], { minLabels: 0 }), /正整数/);
  assert.throws(() => calibrate([], { minLabels: 1.5 }), /正整数/);
  assert.throws(() => calibrate('nope'), /必须是数组/);
});

// ---------------- 5. 无标签拒绝自评 ----------------

test('无标签自评：改 score/confidence 不改变任何校准数值或建议', () => {
  const spec = {
    signalOver: [{ kind: 'alpha', suggests: ['review:A1', 'review:A2', 'review:A3'], score: 0.9, confidence: 0.9 }],
    labelOver: [
      { inputs: ['review:A1'], verdict: 'accept' },
      { inputs: ['review:A2'], verdict: 'reject' },
      { inputs: ['review:A3'], verdict: 'accept' },
    ],
  };
  const low = calibrationReport({
    ...spec,
    signalOver: spec.signalOver.map((s) => ({ ...s, score: 0.01, confidence: 0.01 })),
  });
  const high = calibrationReport(spec);
  const lowCal = calibrate([low]);
  const highCal = calibrate([high]);
  assert.deepEqual(metrics(lowCal), metrics(highCal));
  assert.deepEqual(
    recommend(lowCal).map((x) => ({ kind: x.kind, action: x.action })),
    recommend(highCal).map((x) => ({ kind: x.kind, action: x.action })),
  );
});

// ---------------- 6. 建议与闭环 ----------------

test('recommendationReport：合法 v1，每 kind 一条带 actor/rationale/inputs 的 judgment', () => {
  const cal = calibrate([calibrationReport({
    signalOver: [{ kind: 'alpha', suggests: ['review:A1'] }],
    labelOver: [{ inputs: ['review:A1'], verdict: 'accept' }],
  })]);
  const rec = recommendationReport(cal, { observedAt: OBSERVED_AT });
  assert.doesNotThrow(() => validateKnowledgeReport(rec));
  assert.equal(rec.judgments.length, cal.kinds.length);
  assert.equal(rec.checks.length, 0);
  assert.equal(rec.facts.length, 0);
  assert.equal(rec.signals.length, 0);
  for (const j of rec.judgments) {
    assert.equal(j.epistemic, 'judged');
    assert.equal(j.actor, 'ai:signal-calibrator');
    assert.ok(j.rationale.length > 0);
    assert.ok(Array.isArray(j.inputs));
    assert.equal(j.observedAt, OBSERVED_AT);
    assert.match(j.question, /^Should signal kind ".*" be kept\?$/);
  }
  assert.throws(() => recommendationReport(cal), /observedAt 必填/);
});

test('无标签自评（闭环）：回灌生成的 recommendation 报告不改变任何校准数值', () => {
  const r = calibrationReport({
    signalOver: [{ kind: 'alpha', suggests: ['review:A1', 'review:A2', 'review:A3'] }],
    labelOver: [
      { inputs: ['review:A1'], verdict: 'accept' },
      { inputs: ['review:A2'], verdict: 'reject' },
      { inputs: ['review:A3'], verdict: 'accept' },
    ],
  });
  const base = [r];
  const before = calibrate(base);
  const rec = recommendationReport(before, { observedAt: OBSERVED_AT });
  const recLabels = extractLabels(rec);
  assert.ok(recLabels.length > 0);
  assert.ok(recLabels.every((l) => l.polarity === 'none'), '建议的 judgment 不得成为正/负标签');
  const after = calibrate([...base, rec]);
  assert.deepEqual(metrics(after), metrics(before));
  assert.ok(after.labels > before.labels, '回灌确实新增了 judgment 标签（只是不计分）');
});
