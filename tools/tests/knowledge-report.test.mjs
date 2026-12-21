#!/usr/bin/env node
// knowledge-report.test.mjs — knowledge-report-v1 信封内核单测（node --test）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §4.1–§4.4。
// 覆盖（WI3 计划 Phase 1 Proof）：
//   1. owner doc worked examples 的三个身份向量逐字节复算（不是自证）
//   2. canonicalJson：UTF-8 字节序（非 BMP 键）、数组保序、NaN/Infinity 抛错
//   3. contentId：集合型字段去重升序、非集合数组保序、state 缺省 = 显式 present
//   4. 构造器封闭键/枚举/跨字段规则
//   5. §4.4 的 15 条非法条件逐条失败用例 + scope 谓词
//   6. 序列化确定性：同输入两次字节一致、声明键序、空通道合法
//   7. legacy check-report-v1 不被当作 v1 接受（不归一化）
//
// 用法: node --test tools/tests/knowledge-report.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA, CLASSES, CHANNELS, VERDICTS, APPROX_VALUES, POLARITY_VALUES, STATES,
  canonicalJson, compareUtf8, contentId, identityFieldsFor,
  makeCheck, makeFact, makeSignal, makeJudgment,
  buildKnowledgeReport, validateKnowledgeReport, serializeReport,
  gateDecision, mergeDerivedFacts,
  ENTRY_KEYS,
} from '../knowledge-report.mjs';

const ASM = ['test closed-world assumption'];

// ---------------- 夹具 ----------------

function check(over = {}) {
  return makeCheck({ id: 'P1', subject: 'm.fsm.xml', verdict: 'PASS', message: 'P1 message', ...over });
}
function fact(over = {}) {
  return makeFact({ kind: 'coverage', subject: 'm.fsm.xml', value: 6, provenance: 'fsm-check', derivedFrom: ['P1'], ...over });
}
function signal(over = {}) {
  return makeSignal({
    kind: 'risk-rank', subject: 'm.fsm.xml', score: 0.5, confidence: 0.5,
    reason: 'ranks above average risk', provenance: 'fsm-check', suggests: ['review:P1'], ...over,
  });
}
function judgment(over = {}) {
  return makeJudgment({
    question: 'Is it a real defect?', verdict: 'accept', actor: 'human:maintainer',
    rationale: 'witness replays to a terminal state', inputs: ['fact-x'],
    observedAt: '2026-12-21T04:02:00Z', ...over,
  });
}
function fresh() {
  return buildKnowledgeReport({
    domain: 'test-domain',
    checks: [check()],
    facts: [fact()],
    signals: [signal()],
    judgments: [judgment()],
  });
}
function broken(mutate) {
  const r = structuredClone(fresh());
  mutate(r);
  return () => validateKnowledgeReport(r);
}

// ---------------- 1. owner doc 身份向量 ----------------

test('身份向量：owner doc §4.4 worked examples 逐字节复算', () => {
  const factId = contentId('fact', {
    kind: 'coverage',
    subject: 'state-machines/ErpAstAsset.fsm.xml',
    value: 6,
    unit: 'states',
    state: 'present',
    derivedFrom: ['P1'],
  });
  const signalId = contentId('signal', {
    kind: 'risk-rank',
    subject: 'state-machines/ErpAstAsset.fsm.xml',
    score: 0.8,
    confidence: 0.6,
    suggests: ['review:P1'],
  });
  const judgmentId = contentId('judgment', {
    question: 'Is the P1 reachability failure a real defect?',
    verdict: 'accept',
    actor: 'human:maintainer',
    inputs: ['fact-d680fc192b912da8'],
  });
  assert.equal(factId, 'fact-d680fc192b912da8');
  assert.equal(signalId, 'signal-ee37cdb0b2ae07fa');
  assert.equal(judgmentId, 'judgment-0efeecb76cc82f65');
});

test('身份向量：构造器自动派生同一 id', () => {
  assert.equal(fact().id, contentId('fact', fact()));
  assert.equal(signal().id, contentId('signal', signal()));
  assert.equal(judgment().id, contentId('judgment', judgment()));
});

// ---------------- 2. canonicalJson ----------------

test('canonicalJson：非 BMP 键按 UTF-8 字节序（与 JS UTF-16 默认序相反）', () => {
  const obj = { '\u{10000}': 1, '\uFFFD': 2 };
  assert.equal(canonicalJson(obj), '{"\uFFFD":2,"\u{10000}":1}');
  // 断言不是巧合：JS 默认 sort 是 UTF-16 码元序，给出相反顺序
  assert.deepEqual(Object.keys(obj).sort(), ['\u{10000}', '\uFFFD']);
  assert.ok(compareUtf8('\uFFFD', '\u{10000}') < 0);
});

test('canonicalJson：无空白、嵌套键有序、数组保持声明顺序', () => {
  assert.equal(canonicalJson({ b: { d: 1, c: 2 }, a: [2, 1] }), '{"a":[2,1],"b":{"c":2,"d":1}}');
  assert.equal(canonicalJson('a"b'), '"a\\"b"');
});

test('canonicalJson：NaN / Infinity / -Infinity 抛错', () => {
  assert.throws(() => canonicalJson({ n: NaN }), /非有限数字/);
  assert.throws(() => canonicalJson({ n: Infinity }), /非有限数字/);
  assert.throws(() => canonicalJson({ n: -Infinity }), /非有限数字/);
});

test('canonicalJson：非 JSON 值与循环引用抛错', () => {
  assert.throws(() => canonicalJson({ u: undefined }), /不是 JSON 值/);
  const cyc = {};
  cyc.self = cyc;
  assert.throws(() => canonicalJson(cyc), /循环引用/);
});

// ---------------- 3. contentId ----------------

test('contentId：集合型字段去重升序，其余数组保持顺序', () => {
  const base = { kind: 'k', subject: 's', value: 1 };
  assert.equal(
    contentId('fact', { ...base, derivedFrom: ['b', 'a'] }),
    contentId('fact', { ...base, derivedFrom: ['a', 'b'] }),
  );
  assert.equal(
    contentId('fact', { ...base, derivedFrom: ['a', 'a'] }),
    contentId('fact', { ...base, derivedFrom: ['a'] }),
  );
  assert.notEqual(
    contentId('fact', { ...base, value: [2, 1] }),
    contentId('fact', { ...base, value: [1, 2] }),
  );
});

test('contentId：state 缺省与显式 present 同 id，absent 不同', () => {
  const base = { kind: 'k', subject: 's', value: 1, derivedFrom: [] };
  assert.equal(contentId('fact', base), contentId('fact', { ...base, state: 'present' }));
  assert.notEqual(contentId('fact', base), contentId('fact', { ...base, state: 'absent' }));
});

test('contentId：身份对象只含实际出现的字段（unit/scope 不补 null）', () => {
  assert.deepEqual(
    identityFieldsFor('fact', { kind: 'k', subject: 's', value: 1, derivedFrom: [] }),
    { kind: 'k', subject: 's', value: 1, state: 'present', derivedFrom: [] },
  );
});

// ---------------- 4. 构造器 ----------------

test('构造器：封闭键越界拒绝', () => {
  assert.throws(() => makeCheck({ id: 'X', subject: 'm', verdict: 'PASS', message: 'm', extra: 1 }), /封闭键越界/);
  assert.throws(() => makeFact({ ...fact(), extra: 1 }), /封闭键越界/);
  assert.throws(() => makeSignal({ ...signal(), extra: 1 }), /封闭键越界/);
  assert.throws(() => makeJudgment({ ...judgment(), extra: 1 }), /封闭键越界/);
});

test('构造器：check 枚举/跨字段规则', () => {
  assert.throws(() => check({ verdict: 'MAYBE' }), /verdict .* 越界/);
  assert.throws(() => check({ approx: 'precise' }), /approx .* 越界/);
  assert.throws(() => check({ polarity: 'both' }), /polarity .* 越界/);
  assert.throws(() => check({ witness: 'w' }), /witness 仅允许 FAIL/);
  assert.throws(() => check({ verdict: 'NOT-APPLICABLE' }), /必须携带 reason/);
  assert.throws(() => check({ approx: 'exact' }), /assumptions/);
  // owner doc §4.2：显式 [] 表示已枚举且为空，构造器必须与校验器同口径接受
  assert.deepEqual(check({ approx: 'exact', assumptions: [] }).assumptions, []);
  assert.throws(() => check({ epistemic: 'measured' }), /epistemic/);
  const ok = check({ verdict: 'FAIL', polarity: 'reach', witness: 'w', approx: 'exact', assumptions: ASM });
  assert.equal(ok.witness, 'w');
  assert.equal(ok.epistemic, 'proved');
});

test('构造器：fact 跨字段规则与集合规范化', () => {
  assert.throws(() => fact({ value: null }), /value:null 仅允许 state:absent/);
  assert.throws(() => fact({ state: 'absent' }), /state:absent 时 value 必须为 null/);
  assert.throws(() => fact({ state: 'unprovable' }), /state:unprovable 必须携带 reason/);
  assert.throws(() => fact({ state: 'maybe' }), /state .* 越界/);
  assert.throws(() => fact({ epistemic: 'proved' }), /epistemic/);
  assert.deepEqual(fact({ derivedFrom: ['b', 'a', 'b'] }).derivedFrom, ['a', 'b']);
  const absent = fact({ value: null, state: 'absent' });
  assert.equal(absent.value, null);
  assert.equal(absent.state, 'absent');
});

test('构造器：显式 id 必须等于内容身份', () => {
  const f = fact();
  assert.equal(fact({ id: f.id }).id, f.id);
  assert.throws(() => fact({ id: 'fact-0000000000000000' }), /与内容身份/);
});

test('构造器：signal 范围与判定词；judgment 时间格式', () => {
  assert.throws(() => signal({ confidence: 1.5 }), /confidence/);
  assert.throws(() => signal({ score: NaN }), /score/);
  assert.throws(() => signal({ reason: 'PASS looks good' }), /判定词/);
  assert.throws(() => signal({ reason: 'it will FAIL' }), /判定词/);
  assert.deepEqual(signal({ suggests: ['b', 'a', 'b'] }).suggests, ['a', 'b']);
  assert.throws(() => judgment({ observedAt: 'yesterday' }), /ISO 8601/);
  assert.equal(judgment({ observedAt: '2026-12-21' }).observedAt, '2026-12-21');
});

test('构造器：条目键按声明键序输出', () => {
  assert.deepEqual(Object.keys(fact()), ['id', 'kind', 'subject', 'epistemic', 'value', 'provenance', 'derivedFrom']);
  assert.deepEqual(Object.keys(check({ verdict: 'PASS' })), ['id', 'subject', 'verdict', 'message', 'epistemic']);
  for (const [channel, keys] of Object.entries(ENTRY_KEYS)) {
    const entry = channel === 'checks' ? check()
      : channel === 'facts' ? fact()
      : channel === 'signals' ? signal()
      : judgment();
    const declared = keys.filter((k) => entry[k] !== undefined);
    assert.deepEqual(Object.keys(entry), declared, `${channel} 键序`);
  }
});

// ---------------- 5. §4.4 十五条非法条件 ----------------

test('§4.4 #1：未知键（顶层与条目）', () => {
  assert.throws(broken((r) => { r.extra = 1; }), /封闭键越界/);
  assert.throws(broken((r) => { r.checks[0].extra = 1; }), /封闭键越界/);
});

test('§4.4 #2：schema 错误或 domain 为空', () => {
  assert.throws(broken((r) => { r.schema = 'check-report-v1'; }), /schema/);
  assert.throws(broken((r) => { r.domain = ''; }), /domain/);
});

test('§4.4 #3：四通道缺任一', () => {
  for (const ch of ['checks', 'facts', 'signals', 'judgments']) {
    assert.throws(broken((r) => { delete r[ch]; }), /四通道/);
  }
});

test('§4.4 #4：重复 id / 重复 (subject, id)', () => {
  assert.throws(broken((r) => { r.checks.push({ ...r.checks[0] }); }), /重复的 \(subject, id\)/);
  assert.throws(broken((r) => { r.facts.push({ ...r.facts[0] }); }), /重复 id/);
  assert.throws(broken((r) => { r.signals.push({ ...r.signals[0] }); }), /重复 id/);
  assert.throws(broken((r) => { r.judgments.push({ ...r.judgments[0] }); }), /重复 id/);
});

test('§4.4 #5：fact/signal/judgment 的 id 与身份字段重算不符', () => {
  assert.throws(broken((r) => { r.facts[0].id = 'fact-0000000000000000'; }), /身份字段重算不符/);
  assert.throws(broken((r) => { r.signals[0].id = 'signal-0000000000000000'; }), /身份字段重算不符/);
  assert.throws(broken((r) => { r.judgments[0].id = 'judgment-0000000000000000'; }), /身份字段重算不符/);
});

test('§4.4 #6：枚举越界（verdict/approx/polarity/state/epistemic）', () => {
  assert.throws(broken((r) => { r.checks[0].verdict = 'MAYBE'; }), /verdict/);
  assert.throws(broken((r) => { r.checks[0].approx = 'precise'; }), /approx/);
  assert.throws(broken((r) => { r.checks[0].polarity = 'both'; }), /polarity/);
  assert.throws(broken((r) => { r.facts[0].state = 'maybe'; }), /state/);
  assert.throws(broken((r) => { r.checks[0].epistemic = 'measured'; }), /epistemic/);
});

test('§4.4 #7：summary 与重算不一致', () => {
  assert.throws(broken((r) => { r.summary.facts += 1; }), /summary\.facts/);
  assert.throws(broken((r) => { r.summary.checks.pass += 1; }), /summary\.checks/);
});

test('§4.4 #8：value:null 与 state:absent 互斥条件', () => {
  assert.throws(broken((r) => { r.facts[0].value = null; }), /value:null 但 state 不是 absent/);
  assert.throws(broken((r) => { r.facts[0].state = 'absent'; }), /state:absent 但 value 非 null/);
});

test('§4.4 #9：unprovable 缺 reason；NA/VACUOUS check 缺 reason', () => {
  assert.throws(broken((r) => { r.facts[0].state = 'unprovable'; }), /unprovable 缺 reason/);
  assert.throws(broken((r) => { r.checks[0].verdict = 'NOT-APPLICABLE'; }), /NOT-APPLICABLE 缺 reason/);
  assert.throws(broken((r) => { r.checks[0].verdict = 'VACUOUS-BY-CONSTRUCTION'; }), /VACUOUS-BY-CONSTRUCTION 缺 reason/);
});

test('§4.4 #10：approx exact 缺 assumptions', () => {
  assert.throws(broken((r) => { r.checks[0].approx = 'exact'; }), /approx=exact 缺 assumptions/);
});

test('§4.4 #11：signal.reason 使用判定词 PASS/FAIL', () => {
  assert.throws(broken((r) => { r.signals[0].reason = 'PASS: looks fine'; }), /判定词/);
  assert.throws(broken((r) => { r.signals[0].reason = 'would FAIL the gate'; }), /判定词/);
});

test('§4.4 #12：epistemic 与所在通道类别不符', () => {
  assert.throws(broken((r) => { r.facts[0].epistemic = 'proved'; }), /epistemic/);
  assert.throws(broken((r) => { r.signals[0].epistemic = 'judged'; }), /epistemic/);
});

test('§4.4 #13：scope 谓词登记时缺 scope 被拒，默认谓词下通过', () => {
  assert.doesNotThrow(() => validateKnowledgeReport(fresh()));
  const scopeRequired = (e, ch) => ch === 'checks' || e.kind === 'unprovable-check';
  assert.throws(
    () => validateKnowledgeReport(fresh(), { scopeRequired }),
    /缺 scope/,
  );
  // 登记谓词要求 unprovable-check fact 带 scope
  const withUnprovableFact = buildKnowledgeReport({
    domain: 'd',
    facts: [fact({ kind: 'unprovable-check', value: { checkId: 'P1' } })],
  });
  assert.doesNotThrow(() => validateKnowledgeReport(withUnprovableFact));
  assert.throws(() => validateKnowledgeReport(withUnprovableFact, { scopeRequired }), /缺 scope/);
  // 补 scope 后通过（scope 参与身份，必须重新构造而不是事后改字段）
  const scoped = buildKnowledgeReport({
    domain: 'd',
    facts: [fact({ kind: 'unprovable-check', value: { checkId: 'P1' }, scope: 'control' })],
  });
  assert.doesNotThrow(() => validateKnowledgeReport(scoped, { scopeRequired }));
});

test('§4.4 #14：witness 出现在非 FAIL ∧ reach 的 check', () => {
  assert.throws(broken((r) => { r.checks[0].witness = 'w'; }), /witness/);
  assert.throws(broken((r) => {
    r.checks[0].verdict = 'FAIL';
    r.checks[0].polarity = 'safety';
    r.checks[0].witness = 'w';
  }), /witness/);
});

test('§4.4 #15：observedAt 不是 ISO 8601', () => {
  assert.throws(broken((r) => { r.judgments[0].observedAt = 'yesterday'; }), /ISO 8601/);
});

// ---------------- 6. 装配与序列化 ----------------

test('buildKnowledgeReport：派生 summary（checks 封闭键集 + 通道长度）', () => {
  const r = buildKnowledgeReport({
    domain: 'd',
    checks: [
      check({ id: 'a', verdict: 'PASS' }),
      check({ id: 'b', verdict: 'FAIL' }),
      check({ id: 'c', verdict: 'NOT-APPLICABLE', reason: 'no-transitions' }),
      check({ id: 'd', verdict: 'VACUOUS-BY-CONSTRUCTION', reason: 'no-final-state' }),
    ],
    facts: [fact()],
    signals: [signal()],
    judgments: [judgment()],
  });
  assert.deepEqual(r.summary, {
    checks: { applicable: 2, pass: 1, fail: 1, notApplicable: 1, vacuous: 1 },
    facts: 1,
    signals: 1,
    judgments: 1,
  });
  assert.equal(r.summary.checks.applicable, r.summary.checks.pass + r.summary.checks.fail);
});

test('buildKnowledgeReport：稳定排序（checks 按 subject,id；facts/signals 按 subject,kind,id；judgments 按 question,verdict,id）', () => {
  const r = buildKnowledgeReport({
    domain: 'd',
    checks: [check({ id: 'P2', subject: 'b' }), check({ id: 'P1', subject: 'a' }), check({ id: 'P1', subject: 'b' })],
    facts: [fact({ subject: 'b' }), fact({ subject: 'a' })],
    signals: [signal({ subject: 'b' }), signal({ subject: 'a' })],
    judgments: [judgment({ question: 'z?' }), judgment({ question: 'a?' })],
  });
  assert.deepEqual(r.checks.map((c) => [c.subject, c.id]), [['a', 'P1'], ['b', 'P1'], ['b', 'P2']]);
  assert.deepEqual(r.facts.map((f) => f.subject), ['a', 'b']);
  assert.deepEqual(r.signals.map((s) => s.subject), ['a', 'b']);
  assert.deepEqual(r.judgments.map((j) => j.question), ['a?', 'z?']);
});

test('空通道合法，零输出不是信封错误', () => {
  const r = buildKnowledgeReport({ domain: 'd' });
  assert.deepEqual(r.checks, []);
  assert.deepEqual(r.facts, []);
  assert.deepEqual(r.signals, []);
  assert.deepEqual(r.judgments, []);
  assert.deepEqual(r.summary.checks, { applicable: 0, pass: 0, fail: 0, notApplicable: 0, vacuous: 0 });
  assert.ok(serializeReport(r).includes('"checks": []'));
});

test('serializeReport：同输入两次字节一致；LF 结尾、2 空格缩进、声明键序', () => {
  const r = fresh();
  const a = serializeReport(r);
  const b = serializeReport(r);
  assert.equal(a, b);
  assert.ok(a.endsWith('\n'));
  assert.ok(!a.endsWith('\n\n'));
  assert.ok(a.includes('\n  "domain": "test-domain"'));
  assert.deepEqual(
    [...a.matchAll(/^ {2}"(schema|domain|checks|facts|signals|judgments|summary)":/gm)].map((m) => m[1]),
    ['schema', 'domain', 'checks', 'facts', 'signals', 'judgments', 'summary'],
  );
  // 条目键按声明键序
  const checkKeys = [...a.matchAll(/^ {6}"([a-zA-Z]+)":/gm)].map((m) => m[1]);
  const declared = ENTRY_KEYS.checks.filter((k) => r.checks[0][k] !== undefined);
  assert.deepEqual(checkKeys.slice(0, declared.length), declared);
});

test('序列化后重新解析仍是合法 v1 报告', () => {
  const out = serializeReport(fresh());
  assert.doesNotThrow(() => validateKnowledgeReport(JSON.parse(out)));
});

// ---------------- 7. legacy 不归一化 ----------------

test('legacy check-report-v1 不被当作 v1 接受', () => {
  const legacy = {
    schema: 'check-report-v1',
    domain: 'fsm-check',
    models: [{ model: 'm.fsm.xml', checks: [{ id: 'P1', verdict: 'PASS', message: 'ok', polarity: 'safety' }], summary: { pass: 1, fail: 0, applicable: 1 } }],
    summary: { models: 1, pass: 1, fail: 0, applicable: 1, total: 1 },
  };
  assert.throws(() => validateKnowledgeReport(legacy), /封闭键越界/);
});

test('常量面：封闭集与通道绑定', () => {
  assert.equal(SCHEMA, 'knowledge-report-v1');
  assert.deepEqual(CLASSES, ['proved', 'measured', 'heuristic', 'judged']);
  assert.deepEqual(CHANNELS, { checks: 'proved', facts: 'measured', signals: 'heuristic', judgments: 'judged' });
  assert.deepEqual(VERDICTS, ['PASS', 'FAIL', 'NOT-APPLICABLE', 'VACUOUS-BY-CONSTRUCTION']);
  assert.deepEqual(APPROX_VALUES, ['exact', 'over', 'under']);
  assert.deepEqual(POLARITY_VALUES, ['safety', 'reach']);
  assert.deepEqual(STATES, ['present', 'absent', 'unprovable']);
});

// ---------------- 8. 精确门 gateDecision / mergeDerivedFacts（§5） ----------------

function gateReport(checks, extra = {}) {
  return buildKnowledgeReport({ domain: 'gate-domain', checks, ...extra });
}

test('gateDecision：空 checks 不算通过（zero-checks）', () => {
  const decision = gateDecision(gateReport([]));
  assert.equal(decision.accepted, false);
  assert.deepEqual(decision.blocking, []);
  assert.deepEqual(decision.advisory, []);
  assert.deepEqual(decision.reasons, ['zero-checks']);
});

test('gateDecision：exact FAIL 阻塞并生成 blocking-fail reason', () => {
  const fail = check({ id: 'P2', verdict: 'FAIL', approx: 'exact', assumptions: ASM });
  const pass = check({ id: 'P1', verdict: 'PASS' });
  const decision = gateDecision(gateReport([pass, fail]));
  assert.equal(decision.accepted, false);
  assert.deepEqual(decision.blocking.map((c) => c.id), ['P2']);
  assert.deepEqual(decision.advisory, []);
  assert.deepEqual(decision.reasons, ['blocking-fail:m.fsm.xml#P2']);
});

test('gateDecision：over/under FAIL 只进 advisory，不阻塞', () => {
  const over = check({
    id: 'P1', verdict: 'FAIL', approx: 'over', polarity: 'reach', witness: 'unreachable: [C]',
  });
  const under = check({ id: 'P4', verdict: 'FAIL', approx: 'under' });
  const decision = gateDecision(gateReport([over, under]));
  assert.equal(decision.accepted, true);
  assert.deepEqual(decision.blocking, []);
  assert.deepEqual(decision.advisory.map((c) => c.id), ['P1', 'P4']);
  assert.deepEqual(decision.reasons, []);
});

test('gateDecision：NA/VACUOUS 进 advisory，不算 PASS 也不阻塞', () => {
  const na = check({ id: 'P5', verdict: 'NOT-APPLICABLE', reason: 'no-shadow-candidates' });
  const vac = check({ id: 'P4', verdict: 'VACUOUS-BY-CONSTRUCTION', reason: 'no-final-state', approx: 'under' });
  const decision = gateDecision(gateReport([na, vac]));
  assert.equal(decision.accepted, true);
  assert.deepEqual(decision.blocking, []);
  assert.deepEqual(decision.advisory.map((c) => c.id), ['P4', 'P5']);
});

test('gateDecision：approx 缺省的 PASS/FAIL 产出一条稳定的 missing-approx fact', () => {
  const pass = check({ id: 'P2', verdict: 'PASS' });
  const fail = check({ id: 'P1', verdict: 'FAIL' });
  const report = gateReport([pass, fail]);
  const first = gateDecision(report);
  const second = gateDecision(report);
  assert.deepEqual(first.missingApprox.map((f) => f.id), second.missingApprox.map((f) => f.id));
  assert.equal(first.missingApprox.length, 2);
  for (const fact of first.missingApprox) {
    assert.equal(fact.kind, 'missing-approx');
    assert.equal(fact.epistemic, 'measured');
    assert.equal(fact.provenance, 'gate:gateDecision');
    assert.deepEqual(fact.derivedFrom, []);
    assert.equal(fact.state, 'present');
    assert.ok(validateKnowledgeReport(buildKnowledgeReport({ domain: 'd', facts: [fact] })));
  }
  const failFact = first.missingApprox.find((f) => f.value.checkId === 'P1');
  assert.deepEqual(failFact.value, { checkId: 'P1', verdict: 'FAIL' });
  // FAIL 缺 approx 同时进 advisory（不阻塞），PASS 不进 advisory
  assert.deepEqual(first.advisory.map((c) => c.id), ['P1']);
  assert.equal(first.accepted, true);
});

test('gateDecision：NA/VACUOUS 缺 approx 不产出 missing-approx', () => {
  const decision = gateDecision(gateReport([
    check({ id: 'P3', verdict: 'NOT-APPLICABLE', reason: 'no-final-state' }),
    check({ id: 'P4', verdict: 'VACUOUS-BY-CONSTRUCTION', reason: 'no-final-state' }),
  ]));
  assert.deepEqual(decision.missingApprox, []);
});

test('gateDecision：只有 facts 的报告不通过（checks 为空）', () => {
  const decision = gateDecision(buildKnowledgeReport({ domain: 'd', facts: [fact()] }));
  assert.equal(decision.accepted, false);
  assert.deepEqual(decision.reasons, ['zero-checks']);
});

test('gateDecision：blocking 与 advisory 不重复；两次调用同结果', () => {
  const report = gateReport([
    check({ id: 'P1', verdict: 'FAIL', approx: 'exact', assumptions: ASM }),
    check({ id: 'P2', verdict: 'FAIL', approx: 'over' }),
    check({ id: 'P3', verdict: 'PASS' }),
  ]);
  const decision = gateDecision(report);
  const ids = new Set(decision.blocking.map((c) => `${c.subject}#${c.id}`));
  assert.ok(decision.advisory.every((c) => !ids.has(`${c.subject}#${c.id}`)));
  assert.deepEqual(gateDecision(report), decision);
});

test('gateDecision：非法报告抛错', () => {
  assert.throws(() => gateDecision({}), /report/);
  const dup = structuredClone(fresh());
  dup.checks.push({ ...dup.checks[0] });
  assert.throws(() => gateDecision(dup), /重复的 \(subject, id\)/);
});

test('mergeDerivedFacts：幂等、排序、summary 重算，且不修改入参', () => {
  const report = gateReport([
    check({ id: 'P2', verdict: 'PASS' }),
    check({ id: 'P1', verdict: 'FAIL' }),
  ]);
  const { missingApprox } = gateDecision(report);
  const before = JSON.stringify(report);
  const merged = mergeDerivedFacts(report, missingApprox);
  const twice = mergeDerivedFacts(merged, missingApprox);
  assert.equal(JSON.stringify(report), before, '入参未被修改');
  assert.equal(merged.facts.length, 2);
  assert.deepEqual(twice.facts.map((f) => f.id), merged.facts.map((f) => f.id));
  assert.deepEqual(twice, merged);
  assert.equal(merged.summary.facts, merged.facts.length);
  assert.deepEqual(merged.summary.checks, report.summary.checks);
  const subjects = merged.facts.map((f) => `${f.subject}|${f.kind}|${f.id}`);
  assert.deepEqual(subjects, [...subjects].sort());
  assert.doesNotThrow(() => serializeReport(merged));
});
