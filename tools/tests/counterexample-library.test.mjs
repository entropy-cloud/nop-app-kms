#!/usr/bin/env node
// counterexample-library.test.mjs — 反例库与 exact 声称审计单测（node --test）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.1/§2.2/§3/§4；docs/design/fsm-proof-toolchain.md §6–§8。
// 覆盖（WI13 计划 Phase 1–3 Proof）：
//   1. 内核：propertyKey / defineCounterexample 封闭校验 / verifyCounterexample 的 exact 要求 /
//      verifyLibrary 的汇总与重复 property 拒绝
//   2. 控制层 9 个性质各一条反例：目标 FAIL 且 otherFailures 为空
//   3. 审计：真实控制报告 covered、未知 exact 性质 → missing fact + pending-review judgment、
//      over 的 P1 → ignored(non-exact)、load-failure → ignored(non-property)、
//      注入 unprovable 注册表 → adjudicated + state:unprovable
//
// 用法: node --test tools/tests/counterexample-library.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyModel } from '../fsm-check.mjs';
import {
  LIBRARY,
  NON_PROPERTY_KEYS,
  UNPROVABLE_PROPERTIES,
  auditReport,
  defineCounterexample,
  propertyKey,
  verifyCounterexample,
  verifyLibrary,
} from '../counterexample-library.mjs';
import {
  buildKnowledgeReport,
  makeCheck,
  makeFact,
  makeJudgment,
  serializeReport,
  validateKnowledgeReport,
} from '../knowledge-report.mjs';

// ---------------- 夹具 ----------------

const base = (state, extra = {}) => ({ stateValueType: 'string', initial: 'A', state, ...extra });

/** 一个 P2（死锁）反例：B 非终态且无出边。 */
function deadlockModel() {
  return base({
    A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } },
    B: {},
  });
}

const deadlockEntry = () => defineCounterexample({
  property: 'P2',
  model: deadlockModel(),
  expect: { checkId: 'P2 无死锁', verdict: 'FAIL' },
});

/** 带守卫边的不可达状态：P1 FAIL 但 approx=over（candidate-counterexample）。 */
function guardedUnreachableModel() {
  return base({
    A: { transition: { t1: { id: 't1', event: 'loop', target: 'A', when: 'x > 0' } } },
    B: { final: true },
  }, { var: { x: { name: 'x', type: 'int' } } });
}

const SUBJECT = 'm.fsm.xml';
const ASM = ['test assumption'];

function check(over = {}) {
  return makeCheck({
    id: 'P1 可达性', subject: SUBJECT, verdict: 'PASS', message: 'P1 message', ...over,
  });
}

/** 真实控制报告形态：verifyModel 的 8 条 exact check（P5 的 NA 落 facts，S 的 NA 落 facts）。 */
function controlReport() {
  const v = verifyModel(base({
    A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } },
    B: { final: true },
  }), SUBJECT);
  const exact = v.checks.filter((c) => c.approx === 'exact' && c.verdict !== 'NOT-APPLICABLE');
  const checks = exact.map((c) => makeCheck({
    id: c.id,
    subject: SUBJECT,
    verdict: c.verdict,
    message: c.message ?? `${c.id}: ${c.verdict}`,
    approx: c.approx,
    polarity: c.polarity,
    ...(c.witness !== undefined ? { witness: c.witness } : {}),
    assumptions: c.assumptions,
  }));
  return buildKnowledgeReport({ domain: 'fsm-check', checks });
}

// ---------------- 1. 内核 ----------------

test('propertyKey：首个空白前的 token，含无空白与混合前缀', () => {
  assert.equal(propertyKey('P1 可达性'), 'P1');
  assert.equal(propertyKey('C0b 迁移目标指向已声明状态'), 'C0b');
  assert.equal(propertyKey('C0s stateValueType 已声明'), 'C0s');
  assert.equal(propertyKey('E1 守卫完全（extended，析取恒真或显式吞没）'), 'E1');
  assert.equal(propertyKey('load-failure'), 'load-failure');
  assert.equal(propertyKey('  P2 无死锁  '), 'P2');
  assert.throws(() => propertyKey(''), /为空/);
  assert.throws(() => propertyKey('   '), /为空/);
  assert.throws(() => propertyKey(42), /必须是字符串/);
});

test('defineCounterexample：property 与 checkId 性质键必须一致', () => {
  assert.throws(
    () => defineCounterexample({ property: 'P1', model: deadlockModel(), expect: { checkId: 'P2 无死锁', verdict: 'FAIL' } }),
    /不符/,
  );
  const entry = deadlockEntry();
  assert.deepEqual(entry.expect, { checkId: 'P2 无死锁', verdict: 'FAIL' });
});

test('defineCounterexample：缺 model、expect 非 FAIL、封闭键越界都拒绝', () => {
  assert.throws(() => defineCounterexample({ property: 'P2', expect: { checkId: 'P2 无死锁', verdict: 'FAIL' } }), /model/);
  assert.throws(
    () => defineCounterexample({ property: 'P2', model: deadlockModel(), expect: { checkId: 'P2 无死锁', verdict: 'PASS' } }),
    /只允许 "FAIL"/,
  );
  assert.throws(
    () => defineCounterexample({ property: 'P2', model: deadlockModel(), expect: { checkId: 'P2 无死锁', verdict: 'FAIL' }, extra: 1 }),
    /封闭键越界/,
  );
  assert.throws(
    () => defineCounterexample({ property: 'P2', model: deadlockModel(), expect: { checkId: 'P2 无死锁', verdict: 'FAIL', approx: 'exact' } }),
    /封闭键越界/,
  );
  assert.throws(() => defineCounterexample({ property: '', model: deadlockModel(), expect: { checkId: 'P2 无死锁', verdict: 'FAIL' } }), /property/);
});

test('verifyCounterexample：好条目目标 FAIL、approx exact，otherFailures 为空', () => {
  const result = verifyCounterexample(deadlockEntry());
  assert.equal(result.target, 'P2 无死锁');
  assert.equal(result.targetVerdict, 'FAIL');
  assert.equal(result.targetApprox, 'exact');
  assert.deepEqual(result.otherFailures, []);
});

test('verifyCounterexample：伪造条目（模型不违反目标）抛错', () => {
  const entry = defineCounterexample({
    property: 'P2',
    model: base({ A: { final: true } }),
    expect: { checkId: 'P2 无死锁', verdict: 'FAIL' },
  });
  assert.throws(() => verifyCounterexample(entry), /verdict 是 PASS，不是 FAIL/);
});

test('verifyCounterexample：目标 check 不存在抛错', () => {
  const entry = defineCounterexample({
    property: 'P2',
    model: deadlockModel(),
    expect: { checkId: 'P2 不存在的检查', verdict: 'FAIL' },
  });
  assert.throws(() => verifyCounterexample(entry), /不存在/);
});

test('verifyCounterexample：over 的 FAIL 不构成反例（P1 带守卫边）', () => {
  const entry = defineCounterexample({
    property: 'P1',
    model: guardedUnreachableModel(),
    expect: { checkId: 'P1 可达性', verdict: 'FAIL' },
  });
  assert.throws(() => verifyCounterexample(entry), /approx 是 over/);
});

test('verifyLibrary：汇总条目数与性质键；重复 property 拒绝', () => {
  assert.deepEqual(verifyLibrary([]), { entries: 0, properties: [] });
  assert.deepEqual(verifyLibrary([deadlockEntry()]), { entries: 1, properties: ['P2'] });
  assert.throws(() => verifyLibrary([deadlockEntry(), deadlockEntry()]), /重复 property "P2"/);
});

test('verifyLibrary：不是恰好违反的条目拒绝（目标 FAIL + 其它 FAIL）', () => {
  // C 不可达（P1 FAIL）且终态 B 仍有出边（P3 FAIL）：一个模型同时违反两条。
  const entry = defineCounterexample({
    property: 'P1',
    model: base({
      A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } },
      B: { final: true, transition: { t2: { id: 't2', event: 'back', target: 'B' } } },
      C: { final: true },
    }),
    expect: { checkId: 'P1 可达性', verdict: 'FAIL' },
  });
  const result = verifyCounterexample(entry);
  assert.deepEqual(result.otherFailures, ['P3 终态封闭']);
  assert.throws(() => verifyLibrary([entry]), /不是恰好违反/);
});

// ---------------- 2. 控制层 9 个性质的反例 ----------------

const CONTROL_PROPERTIES = [
  ['C0', 'C0 initial 指向已声明状态'],
  ['C0b', 'C0b 迁移目标指向已声明状态'],
  ['C0s', 'C0s stateValueType 已声明'],
  ['P0', 'P0 迁移 id 全局唯一'],
  ['P1', 'P1 可达性'],
  ['P2', 'P2 无死锁'],
  ['P3', 'P3 终态封闭'],
  ['P4', 'P4 无困局（可终结）'],
  ['P5', 'P5 确定性（守卫遮蔽）'],
];

test('LIBRARY：control 层 9 个性质各恰好一条反例，且每条只违反目标', () => {
  assert.equal(LIBRARY.length, CONTROL_PROPERTIES.length);
  for (const [property, checkId] of CONTROL_PROPERTIES) {
    const entries = LIBRARY.filter((e) => e.property === property);
    assert.equal(entries.length, 1, `${property} 应恰好一条`);
    const entry = entries[0];
    assert.equal(entry.expect.checkId, checkId);
    const result = verifyCounterexample(entry);
    assert.equal(result.target, checkId);
    assert.equal(result.targetVerdict, 'FAIL');
    assert.equal(result.targetApprox, 'exact', `${property} 必须是 proved exact FAIL`);
    assert.deepEqual(result.otherFailures, [], `${property} 不得同时违反其它性质`);
  }
});

test('verifyLibrary(LIBRARY)：全库自检通过，properties 含全部 9 个键', () => {
  const result = verifyLibrary(LIBRARY);
  assert.equal(result.entries, 9);
  assert.deepEqual(result.properties, ['C0', 'C0b', 'C0s', 'P0', 'P1', 'P2', 'P3', 'P4', 'P5']);
});

// ---------------- 3. 审计 auditReport ----------------

const OBSERVED_AT = '2026-12-21T13:30:00Z';

function withChecks(report, checks) {
  return buildKnowledgeReport({ domain: report.domain, checks: [...report.checks, ...checks] });
}

const unknownExact = () => makeCheck({
  id: 'E9 未知性质（injected）',
  subject: SUBJECT,
  verdict: 'PASS',
  message: 'injected exact claim',
  approx: 'exact',
  assumptions: ['injected assumption'],
});

test('auditReport：真实控制报告（8 条 exact）→ covered=8、missing=0、ignored=0', () => {
  const report = controlReport();
  assert.equal(report.checks.length, 8);
  assert.ok(report.checks.every((c) => c.approx === 'exact'));
  const result = auditReport(report, { observedAt: OBSERVED_AT });
  assert.deepEqual(result.counts, { covered: 8, missing: 0, ignored: 0, adjudicated: 0 });
  assert.deepEqual(result.properties, ['C0', 'C0b', 'C0s', 'P0', 'P1', 'P2', 'P3', 'P4']);
  assert.equal(result.covered.length, 8);
  assert.ok(result.covered.every((e) => e.subject === SUBJECT && typeof e.checkId === 'string'));
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.ignored, []);
  assert.deepEqual(result.adjudicated, []);
  assert.doesNotThrow(() => validateKnowledgeReport(result.report));
  // 审计非规范：不改 checks、不新增 facts/judgments
  assert.deepEqual(result.report.checks, report.checks);
  assert.deepEqual(result.report.facts, report.facts);
  assert.deepEqual(result.report.judgments, report.judgments);
  assert.equal(serializeReport(result.report), serializeReport(report));
});

test('auditReport：未知 exact 性质 → missing fact(state:present) + pending-review judgment，报告合法', () => {
  const report = withChecks(controlReport(), [unknownExact()]);
  const result = auditReport(report, { observedAt: OBSERVED_AT });
  assert.deepEqual(result.counts, { covered: 8, missing: 1, ignored: 0, adjudicated: 0 });
  assert.deepEqual(result.missing, [{ subject: SUBJECT, checkId: 'E9 未知性质（injected）', property: 'E9' }]);
  assert.ok(result.properties.includes('E9'));

  const fact = result.report.facts.find((f) => f.kind === 'counterexample-missing');
  assert.ok(fact, '应追加 counterexample-missing fact');
  assert.equal(fact.epistemic, 'measured');
  assert.equal(fact.subject, SUBJECT);
  assert.equal(fact.state, 'present');
  assert.equal(fact.provenance, 'counterexample-audit');
  assert.deepEqual(fact.derivedFrom, [`check:${SUBJECT}#E9 未知性质（injected）`]);
  assert.deepEqual(fact.value, {
    checkId: 'E9 未知性质（injected）',
    property: 'E9',
    adjudication: 'pending-review',
  });

  const judgment = result.report.judgments.find((j) => j.inputs.includes(fact.id));
  assert.ok(judgment, '应追加消费该 fact 的 judgment');
  assert.equal(judgment.epistemic, 'judged');
  assert.equal(judgment.question, 'Should property "E9" get a counterexample or be downgraded?');
  assert.equal(judgment.verdict, 'pending-review');
  assert.equal(judgment.actor, 'ai:counterexample-auditor');
  assert.match(judgment.rationale, /^audit \(non-normative\):/);
  assert.match(judgment.rationale, /docs\/design\/knowledge-surface-epistemics\.md §2\.1\/§3/);
  assert.equal(judgment.observedAt, OBSERVED_AT);

  // 被审 check 保留在 checks 通道（审计不移动条目）
  assert.ok(result.report.checks.some((c) => c.id === 'E9 未知性质（injected）'));
  assert.doesNotThrow(() => validateKnowledgeReport(result.report));
  // 既有 facts/judgments 保留
  for (const f of report.facts) assert.ok(result.report.facts.some((x) => x.id === f.id));
});

test('auditReport：missing judgment 必须带 observedAt（不来自时钟）', () => {
  const report = withChecks(controlReport(), [unknownExact()]);
  assert.throws(() => auditReport(report), /observedAt/);
});

test('auditReport：over 的 P1 → ignored(non-exact)，不改动', () => {
  const over = makeCheck({
    id: 'P1 可达性',
    subject: SUBJECT,
    verdict: 'FAIL',
    message: 'candidate-counterexample',
    approx: 'over',
    polarity: 'reach',
    witness: 'unreachable: [C]',
  });
  const report = buildKnowledgeReport({ domain: 'fsm-check', checks: [over] });
  const result = auditReport(report, { observedAt: OBSERVED_AT });
  assert.deepEqual(result.counts, { covered: 0, missing: 0, ignored: 1, adjudicated: 0 });
  assert.deepEqual(result.ignored, [{ subject: SUBJECT, checkId: 'P1 可达性', reason: 'non-exact' }]);
  assert.deepEqual(result.properties, []);
  assert.deepEqual(result.report.checks, report.checks);
  assert.deepEqual(result.report.facts, report.facts);
});

test('auditReport：load-failure → ignored(non-property)，不产生 missing 或降级', () => {
  const loadFailure = makeCheck({
    id: 'load-failure',
    subject: 'bad.fsm.xml',
    verdict: 'FAIL',
    message: '解析失败',
    approx: 'exact',
    assumptions: ['文件内容即证据'],
    polarity: 'safety',
  });
  const report = buildKnowledgeReport({ domain: 'fsm-check', checks: [loadFailure] });
  const result = auditReport(report, { observedAt: OBSERVED_AT });
  assert.deepEqual(result.counts, { covered: 0, missing: 0, ignored: 1, adjudicated: 0 });
  assert.deepEqual(result.ignored, [{ subject: 'bad.fsm.xml', checkId: 'load-failure', reason: 'non-property' }]);
  assert.equal(result.report.facts.length, 0);
  assert.equal(result.report.judgments.length, 0);
});

test('auditReport：注入 unprovable 注册表 → adjudicated + 完整 fact(state:unprovable)', () => {
  const report = withChecks(controlReport(), [unknownExact()]);
  const result = auditReport(report, {
    observedAt: OBSERVED_AT,
    unprovableProperties: { E9: 'no finite counterexample exists' },
  });
  // 登记不撤销待审事实：adjudicated 是 missing 的子集。
  assert.deepEqual(result.counts, { covered: 8, missing: 1, ignored: 0, adjudicated: 1 });
  assert.equal(result.adjudicated.length, 1);
  const adj = result.adjudicated[0];
  assert.equal(adj.subject, SUBJECT);
  assert.equal(adj.checkId, 'E9 未知性质（injected）');
  assert.equal(adj.property, 'E9');
  assert.equal(adj.reason, 'no finite counterexample exists');

  const fact = result.report.facts.find((f) => f.id === adj.factId);
  assert.ok(fact, 'factId 必须指向报告中的 fact');
  assert.equal(fact.kind, 'counterexample-unprovable');
  assert.equal(fact.state, 'unprovable');
  assert.equal(fact.reason, 'no finite counterexample exists');
  assert.equal(fact.provenance, 'counterexample-audit');
  assert.deepEqual(fact.value, {
    checkId: 'E9 未知性质（injected）',
    property: 'E9',
    reason: 'no finite counterexample exists',
  });
  assert.deepEqual(fact.derivedFrom, [`check:${SUBJECT}#E9 未知性质（injected）`]);
  assert.doesNotThrow(() => validateKnowledgeReport(result.report));
});

test('auditReport：默认注册表为空（UNPROVABLE_PROPERTIES 不登记任何性质）', () => {
  assert.deepEqual(UNPROVABLE_PROPERTIES, {});
  assert.deepEqual([...NON_PROPERTY_KEYS], ['load-failure']);
  const report = withChecks(controlReport(), [unknownExact()]);
  const result = auditReport(report, { observedAt: OBSERVED_AT });
  assert.equal(result.counts.adjudicated, 0);
  assert.ok(!result.report.facts.some((f) => f.kind === 'counterexample-unprovable'));
});

// ---------------- 4. CLI tools/counterexample-audit.mjs ----------------

const TOOLS_DIR = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(TOOLS_DIR, 'counterexample-audit.mjs');
const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('CLI --verify-library：exit 0，envelope 稳定且含 entries/properties', () => {
  const r = runCli(['--verify-library']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['schema', 'action', 'counts', 'properties']);
  assert.equal(out.schema, 'counterexample-audit-v1');
  assert.equal(out.action, 'verify-library');
  assert.deepEqual(out.counts, { entries: 9 });
  assert.equal(out.properties.length, 9);
});

test('CLI --help：exit 0 并打印用法', () => {
  const r = runCli(['--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /--verify-library/);
  assert.match(r.stdout, /--observed-at/);
});

test('CLI 用法错误：无动作 / 两个动作 / 缺 --observed-at 都 exit 2', () => {
  const none = runCli([]);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /^\[counterexample-audit\] /);
  const both = runCli(['--verify-library', '--report', 'x.json']);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /恰好|只能指定一个动作/);
  const noObserved = runCli(['--report', 'x.json', '--out', 'y.json']);
  assert.equal(noObserved.status, 2);
  assert.match(noObserved.stderr, /--observed-at/);
});

test('CLI --report：真实控制报告两次运行 exit 0 且输出字节一致', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wi13-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reportPath = path.join(dir, 'report.json');
  writeFileSync(reportPath, serializeReport(controlReport()), 'utf8');
  const out1 = path.join(dir, 'audited-1.json');
  const out2 = path.join(dir, 'audited-2.json');
  const args = (out) => ['--report', reportPath, '--out', out, '--observed-at', OBSERVED_AT];
  const r1 = runCli(args(out1));
  assert.equal(r1.status, 0, r1.stderr);
  const r2 = runCli(args(out2));
  assert.equal(r2.status, 0, r2.stderr);
  const envelope = JSON.parse(r1.stdout);
  assert.deepEqual(Object.keys(envelope), ['schema', 'action', 'counts', 'properties', 'out']);
  assert.equal(envelope.action, 'audit');
  assert.deepEqual(envelope.counts, { covered: 8, missing: 0, ignored: 0, adjudicated: 0 });
  assert.equal(envelope.out, out1);
  assert.equal(readFileSync(out1, 'utf8'), readFileSync(out2, 'utf8'));
  assert.doesNotThrow(() => validateKnowledgeReport(JSON.parse(readFileSync(out1, 'utf8'))));
});

test('CLI --report：非法报告 exit 1，stderr 带前缀，不写输出文件', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wi13-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bad = path.join(dir, 'bad.json');
  writeFileSync(bad, '{"schema":"check-report-v1"}\n', 'utf8');
  const out = path.join(dir, 'audited.json');
  const r = runCli(['--report', bad, '--out', out, '--observed-at', OBSERVED_AT]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^\[counterexample-audit\] /);
  assert.match(r.stderr, /报告非法/);
  assert.equal(existsSync(out), false);
  const notJson = path.join(dir, 'not-json.json');
  writeFileSync(notJson, '{', 'utf8');
  const r2 = runCli(['--report', notJson, '--out', out, '--observed-at', OBSERVED_AT]);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /不是合法 JSON/);
});
