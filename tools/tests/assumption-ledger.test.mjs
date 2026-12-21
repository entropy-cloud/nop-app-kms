#!/usr/bin/env node
// assumption-ledger.test.mjs — 假定账本与降级演练单测（node --test）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.1/§3/§4.2。
// 覆盖（WI11 计划 Phase 1–3 Proof）：
//   1. assumptionId：原文即身份（sha256 前 16 hex）、稳定、不同措辞不同 id
//   2. collectAssumptions：共享/独立假定、显式 [] 空假定、无 assumptions 字段不入账、
//      去重、排序确定、两次同输入同结果
//   3. validateLedger：接受真实结构；拒绝缺条目/多余条目/错位 entries/键越界/
//      total 不符/count 不符/id 不符/未排序/emptyAssumptions 不符
//   4. validateRefutation：封闭键全必填、owner-doc 文件与小节可解析（2.1/§2.1/3）、
//      observedAt ISO、assumptionId 属于账本 ∪ 既有 downgraded facts
//   5. drillReport：降级保留证据（fact + judgment）、条件键、守恒、未受影响条目不变、
//      幂等（第二次字节不变）、多假定命中合并、judgment 去重、pending-review、非规范声明
//   6. CLI：--help/用法退出码、--ledger envelope 与 --out 完整账本、--refute 写出与非法输入
//
// 用法: node --test tools/tests/assumption-ledger.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import {
  REFUTATION_KEYS,
  assumptionId,
  collectAssumptions,
  validateLedger,
  knownAssumptionIds,
  validateRefutation,
  drillReport,
} from '../assumption-ledger.mjs';
import {
  buildKnowledgeReport,
  makeCheck,
  makeFact,
  makeJudgment,
  serializeReport,
  validateKnowledgeReport,
} from '../knowledge-report.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OWNER_DOC = join(ROOT, 'docs/design/knowledge-surface-epistemics.md');
const CLI = join(ROOT, 'tools/assumption-drill.mjs');

const ASM_GRAPH = '图经 fsm-proof-toolchain §6 归一化（全部声明迁移进入图，嵌套迁移不遗漏）';
const ASM_DOMAIN = 'domain-resolver 契约（§6）：枚举域 = xdef var 显式 boolean 声明或 WI16 显式值集声明（valueSet），守卫字面量反推禁用';
const ASM_FIRST = '首匹配 = 声明序第一条事件匹配且守卫为真（§4 事实 1）';
const ID_GRAPH = assumptionId(ASM_GRAPH);
const ID_DOMAIN = assumptionId(ASM_DOMAIN);

// ---------------- 夹具 ----------------

function check(over = {}) {
  return makeCheck({
    id: 'P1', subject: 'a.fsm.xml', verdict: 'PASS', message: 'P1 message',
    approx: 'exact', assumptions: [ASM_GRAPH], ...over,
  });
}

function statsFact(subject = 'a.fsm.xml') {
  return makeFact({ kind: 'model-stats', subject, value: { states: 1 }, provenance: 'fsm-check', derivedFrom: [] });
}

function fixtureReport() {
  return buildKnowledgeReport({
    domain: 'test-domain',
    checks: [
      check({ id: 'P1', subject: 'a.fsm.xml', assumptions: [ASM_GRAPH] }),
      check({ id: 'P2', subject: 'a.fsm.xml', assumptions: [ASM_GRAPH, ASM_DOMAIN] }),
      check({ id: 'E1', subject: 'b.fsm.xml', assumptions: [ASM_DOMAIN] }),
      check({ id: 'NA', subject: 'b.fsm.xml', verdict: 'NOT-APPLICABLE', reason: 'no-final-state', approx: undefined, assumptions: [] }),
      check({ id: 'NA2', subject: 'b.fsm.xml', verdict: 'NOT-APPLICABLE', reason: 'no-final-state', approx: undefined, assumptions: undefined }),
    ],
    facts: [statsFact()],
  });
}

function refutation(over = {}) {
  return {
    assumptionId: ID_GRAPH,
    evidence: 'sal-approval --extended 实测 E1–E5 NOT-APPLICABLE(nondomain:ctx)（命令：node tools/fsm-check.mjs --extended --report _tmp/wi11/fsm.json <xdef> <sal-approval.fsm.xml>）',
    ownerDocRevision: { path: OWNER_DOC, section: '2.1' },
    actor: 'ai:wi11-executor',
    rationale: '真实守卫变量 ctx: ApprovalContext 不在 domain-resolver 的枚举域内',
    observedAt: '2026-12-21T12:00:00Z',
    ...over,
  };
}

function drillFixture() {
  return buildKnowledgeReport({
    domain: 'drill-domain',
    checks: [
      check({
        id: 'P1', subject: 'a.fsm.xml', verdict: 'FAIL', approx: 'exact', polarity: 'reach',
        witness: 'unreachable: [X]', message: 'fail message', assumptions: [ASM_GRAPH, ASM_DOMAIN],
      }),
      check({ id: 'P2', subject: 'b.fsm.xml', assumptions: [ASM_FIRST] }),
    ],
  });
}

// ---------------- 1. assumptionId ----------------

test('assumptionId：原文即身份（sha256 前 16 hex），稳定且不同措辞不同 id', () => {
  assert.equal(ID_GRAPH, 'assumption-7e30a8470ec09a71');
  assert.equal(ID_DOMAIN, 'assumption-6ee79128cf3a4971');
  assert.match(ID_GRAPH, /^assumption-[0-9a-f]{16}$/);
  assert.equal(assumptionId(ASM_GRAPH), ID_GRAPH);
  assert.notEqual(assumptionId(` ${ASM_GRAPH}`), ID_GRAPH, '不做空白归一');
  assert.notEqual(assumptionId(`${ASM_GRAPH}。`), ID_GRAPH);
  assert.throws(() => assumptionId(''), /非空字符串/);
  assert.throws(() => assumptionId(42), /非空字符串/);
});

// ---------------- 2. collectAssumptions ----------------

test('collectAssumptions：共享假定合并、独立假定分开、显式 [] 记入 emptyAssumptions', () => {
  const ledger = collectAssumptions(fixtureReport());
  assert.deepEqual(ledger.assumptions.map((a) => a.id), [ID_DOMAIN, ID_GRAPH]);
  const graph = ledger.assumptions.find((a) => a.id === ID_GRAPH);
  const domain = ledger.assumptions.find((a) => a.id === ID_DOMAIN);
  assert.equal(graph.text, ASM_GRAPH);
  assert.equal(graph.count, 2);
  assert.deepEqual(graph.entries, [
    { subject: 'a.fsm.xml', checkId: 'P1', verdict: 'PASS', approx: 'exact' },
    { subject: 'a.fsm.xml', checkId: 'P2', verdict: 'PASS', approx: 'exact' },
  ]);
  assert.equal(domain.count, 2);
  assert.deepEqual(domain.entries, [
    { subject: 'a.fsm.xml', checkId: 'P2', verdict: 'PASS', approx: 'exact' },
    { subject: 'b.fsm.xml', checkId: 'E1', verdict: 'PASS', approx: 'exact' },
  ]);
  assert.deepEqual(ledger.emptyAssumptions, [{ subject: 'b.fsm.xml', checkId: 'NA' }]);
  assert.equal(ledger.total, 4);
  assert.equal(ledger.entries, 4);
});

test('collectAssumptions：无 assumptions 字段的 check 与 facts 不入账本', () => {
  const ledger = collectAssumptions(fixtureReport());
  assert.ok(!ledger.assumptions.some((a) => a.entries.some((e) => e.checkId === 'NA2')));
  assert.ok(!ledger.emptyAssumptions.some((e) => e.checkId === 'NA2'));
  assert.ok(!ledger.assumptions.some((a) => a.entries.some((e) => e.subject === 'a.fsm.xml' && e.checkId === 'model-stats')));
});

test('collectAssumptions：同 check 内重复文本只计一次；两次同输入结果相同', () => {
  const report = buildKnowledgeReport({
    domain: 'd',
    checks: [check({ assumptions: [ASM_GRAPH, ASM_GRAPH] })],
  });
  const a = collectAssumptions(report);
  const b = collectAssumptions(report);
  assert.equal(a.assumptions.length, 1);
  assert.equal(a.assumptions[0].count, 1);
  assert.deepEqual(a, b);
});

test('collectAssumptions：approx 缺省时条件展开，不写 undefined 键', () => {
  const report = buildKnowledgeReport({
    domain: 'd',
    checks: [check({ id: 'NA', verdict: 'NOT-APPLICABLE', reason: 'no-final-state', approx: undefined })],
  });
  const entry = collectAssumptions(report).assumptions[0].entries[0];
  assert.deepEqual(entry, { subject: 'a.fsm.xml', checkId: 'NA', verdict: 'NOT-APPLICABLE' });
  assert.ok(!('approx' in entry));
});

test('collectAssumptions：非法 assumptions 类型/verdict 抛错', () => {
  const badAssumptions = structuredClone(fixtureReport());
  badAssumptions.checks[0].assumptions = 'not-an-array';
  assert.throws(() => collectAssumptions(badAssumptions), /字符串数组/);
  const badVerdict = structuredClone(fixtureReport());
  badVerdict.checks[0].verdict = 'MAYBE';
  assert.throws(() => collectAssumptions(badVerdict), /verdict .* 越界/);
});

// ---------------- 3. validateLedger ----------------

test('validateLedger：真实账本通过', () => {
  const report = fixtureReport();
  assert.equal(validateLedger(collectAssumptions(report), report), true);
});

test('validateLedger：封闭键/类型/total/entries 不变式', () => {
  const report = fixtureReport();
  const base = () => collectAssumptions(report);
  assert.throws(() => validateLedger({ ...base(), extra: 1 }, report), /封闭键越界/);
  assert.throws(() => validateLedger({ ...base(), total: 99 }, report), /total/);
  assert.throws(() => validateLedger({ ...base(), entries: 99 }, report), /entries/);
  const countOff = base();
  countOff.assumptions[0].count += 1;
  assert.throws(() => validateLedger(countOff, report), /count/);
  const idOff = base();
  idOff.assumptions[0].id = 'assumption-0000000000000000';
  assert.throws(() => validateLedger(idOff, report), /assumptionId\(text\)/);
  const unsorted = base();
  unsorted.assumptions.reverse();
  assert.throws(() => validateLedger(unsorted, report), /升序/);
});

test('validateLedger：缺条目（可枚举性）被拒绝', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  const graph = ledger.assumptions.find((a) => a.id === ID_GRAPH);
  graph.entries = graph.entries.filter((e) => e.checkId !== 'P1');
  graph.count = graph.entries.length;
  ledger.total = ledger.assumptions.reduce((n, a) => n + a.count, 0);
  ledger.entries = ledger.total;
  assert.throws(() => validateLedger(ledger, report), /未出现在假定|假定未入账本/);
});

test('validateLedger：多余条目被拒绝', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  const graph = ledger.assumptions.find((a) => a.id === ID_GRAPH);
  graph.entries.push({ subject: 'z.fsm.xml', checkId: 'P9', verdict: 'PASS', approx: 'exact' });
  graph.count = graph.entries.length;
  ledger.total = ledger.assumptions.reduce((n, a) => n + a.count, 0);
  ledger.entries = ledger.total;
  assert.throws(() => validateLedger(ledger, report), /不存在的 check/);
});

test('validateLedger：entries 错位（假定文本不属于该 check）被拒绝', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  const graph = ledger.assumptions.find((a) => a.id === ID_GRAPH);
  const domain = ledger.assumptions.find((a) => a.id === ID_DOMAIN);
  domain.entries.push(graph.entries.shift());
  graph.count = graph.entries.length;
  domain.count = domain.entries.length;
  domain.entries.sort((x, y) => (`${x.subject}\u0000${x.checkId}` < `${y.subject}\u0000${y.checkId}` ? -1 : 1));
  ledger.total = ledger.assumptions.reduce((n, a) => n + a.count, 0);
  ledger.entries = ledger.total;
  assert.throws(() => validateLedger(ledger, report), /假定文本不在 check|未出现在假定/);
});

test('validateLedger：emptyAssumptions 必须恰为 assumptions: [] 的 check 集', () => {
  const report = fixtureReport();
  const missing = collectAssumptions(report);
  missing.emptyAssumptions = [];
  assert.throws(() => validateLedger(missing, report), /emptyAssumptions/);
  const extra = collectAssumptions(report);
  extra.emptyAssumptions.push({ subject: 'a.fsm.xml', checkId: 'P1' });
  assert.throws(() => validateLedger(extra, report), /emptyAssumptions/);
});

test('validateLedger：显式空假定的 check 不得出现在条目 entries 中', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  const graph = ledger.assumptions.find((a) => a.id === ID_GRAPH);
  graph.entries.push({ subject: 'b.fsm.xml', checkId: 'NA', verdict: 'NOT-APPLICABLE' });
  graph.count = graph.entries.length;
  ledger.total = ledger.assumptions.reduce((n, a) => n + a.count, 0);
  ledger.entries = ledger.total;
  assert.throws(() => validateLedger(ledger, report), /assumptions: \[\] 的 check 不得出现/);
});

// ---------------- 4. validateRefutation ----------------

test('validateRefutation：合法指针（2.1 / §2.1 / 3）通过', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  assert.equal(validateRefutation(refutation(), report, ledger), true);
  assert.equal(validateRefutation(refutation({ ownerDocRevision: { path: OWNER_DOC, section: '§2.1' } }), report, ledger), true);
  assert.equal(validateRefutation(refutation({ ownerDocRevision: { path: OWNER_DOC, section: '3' } }), report, ledger), true);
  assert.deepEqual(REFUTATION_KEYS, ['assumptionId', 'evidence', 'ownerDocRevision', 'actor', 'rationale', 'observedAt']);
});

test('validateRefutation：缺键/多余键/空值被拒绝', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  for (const key of REFUTATION_KEYS) {
    const bad = refutation();
    delete bad[key];
    assert.throws(() => validateRefutation(bad, report, ledger), /非空字符串|必须是对象/, `缺 ${key}`);
  }
  assert.throws(() => validateRefutation({ ...refutation(), extra: 1 }, report, ledger), /封闭键越界/);
  assert.throws(() => validateRefutation(refutation({ evidence: '' }), report, ledger), /evidence/);
  assert.throws(() => validateRefutation(refutation({ actor: '' }), report, ledger), /actor/);
});

test('validateRefutation：ownerDocRevision 形状与可解析性', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  assert.throws(() => validateRefutation(refutation({ ownerDocRevision: 'docs/x.md' }), report, ledger), /ownerDocRevision/);
  assert.throws(() => validateRefutation(refutation({ ownerDocRevision: { path: OWNER_DOC, section: '2.1', revision: 'r1' } }), report, ledger), /封闭键越界/);
  assert.throws(() => validateRefutation(refutation({ ownerDocRevision: { path: join(ROOT, 'docs/design/nope.md'), section: '2.1' } }), report, ledger), /文件不存在/);
  assert.throws(() => validateRefutation(refutation({ ownerDocRevision: { path: OWNER_DOC, section: '9.9' } }), report, ledger), /找不到节号/);
});

test('validateRefutation：observedAt 必须是 ISO 8601', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  assert.throws(() => validateRefutation(refutation({ observedAt: 'yesterday' }), report, ledger), /ISO 8601/);
  assert.throws(() => validateRefutation(refutation({ observedAt: '' }), report, ledger), /非空字符串/);
});

test('validateRefutation：assumptionId 必须属于账本 ∪ 既有 downgraded-check facts', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  assert.throws(() => validateRefutation(refutation({ assumptionId: 'assumption-0000000000000000' }), report, ledger), /不在已知假定集合/);
});

test('knownAssumptionIds：账本 id 与既有 downgraded-check fact 的 value.assumptions 合并', () => {
  const report = fixtureReport();
  const ledger = collectAssumptions(report);
  assert.deepEqual(knownAssumptionIds(report, ledger), [ID_DOMAIN, ID_GRAPH].sort());
  const fact = makeFact({
    kind: 'downgraded-check',
    subject: 'a.fsm.xml',
    value: { checkId: 'P1', assumptions: ['assumption-aaaaaaaaaaaaaaaa'] },
    provenance: 'assumption-drill',
    derivedFrom: ['assumption-aaaaaaaaaaaaaaaa'],
    state: 'unprovable',
    reason: 'assumption-refuted:assumption-aaaaaaaaaaaaaaaa',
  });
  const withFact = buildKnowledgeReport({ domain: 'd', facts: [fact] });
  assert.deepEqual(knownAssumptionIds(withFact, { assumptions: [] }), ['assumption-aaaaaaaaaaaaaaaa']);
});

// ---------------- 5. drillReport ----------------

test('drillReport：降级为一条 measured fact（保留原 check 证据）并追加 pending-review judgment', () => {
  const before = drillFixture();
  const beforeBytes = serializeReport(before);
  const result = drillReport(before, [refutation()], { artifactPath: '_tmp/wi11/drilled.json' });

  assert.equal(result.downgraded.length, 1);
  assert.equal(result.retainedChecks, 1);
  assert.equal(result.judgmentsAdded, 1);
  assert.equal(result.idempotent, false);
  assert.equal(serializeReport(before), beforeBytes, '入参不被修改');
  assert.deepEqual(result.report.checks.map((c) => c.id), ['P2']);
  assert.equal(before.checks.length, result.report.checks.length + result.downgraded.length, '守恒');

  const fact = result.report.facts.find((f) => f.kind === 'downgraded-check');
  assert.equal(fact.id, result.downgraded[0]);
  assert.equal(fact.epistemic, 'measured');
  assert.equal(fact.subject, 'a.fsm.xml');
  assert.equal(fact.state, 'unprovable');
  assert.equal(fact.provenance, 'assumption-drill');
  assert.equal(fact.reason, `assumption-refuted:${ID_GRAPH}`);
  assert.deepEqual(fact.derivedFrom, [ID_GRAPH]);
  assert.deepEqual(fact.value, {
    checkId: 'P1',
    verdict: 'FAIL',
    assumptions: [ID_GRAPH],
    evidence: [{ assumptionId: ID_GRAPH, evidence: refutation().evidence }],
    priorEpistemic: 'proved',
    approx: 'exact',
    polarity: 'reach',
    witness: 'unreachable: [X]',
    message: 'fail message',
  });
  assert.doesNotThrow(() => validateKnowledgeReport(result.report));

  assert.equal(result.report.judgments.length, 1);
  const judgment = result.report.judgments[0];
  assert.equal(judgment.question, `Should assumption "${ASM_GRAPH}" be refuted?`);
  assert.equal(judgment.verdict, 'pending-review');
  assert.equal(judgment.actor, 'ai:wi11-executor');
  assert.equal(judgment.observedAt, '2026-12-21T12:00:00Z');
  assert.deepEqual(judgment.inputs, [fact.id]);
  assert.ok(judgment.rationale.startsWith('drill (non-normative):'));
  assert.ok(judgment.rationale.includes(refutation().evidence));
  assert.ok(judgment.rationale.includes(`${OWNER_DOC}#2.1`));
  assert.ok(judgment.rationale.includes('_tmp/wi11/drilled.json'));
  assert.ok(judgment.rationale.includes('§2.1 assumption review'));
});

test('drillReport：条件展开——原 check 没有的键不出现在 fact value 中', () => {
  const report = buildKnowledgeReport({
    domain: 'd',
    checks: [check({ id: 'NA', verdict: 'NOT-APPLICABLE', reason: 'no-final-state', approx: undefined })],
  });
  const result = drillReport(report, [refutation()]);
  const value = result.report.facts.find((f) => f.kind === 'downgraded-check').value;
  for (const key of ['approx', 'polarity', 'witness', 'scope']) {
    assert.ok(!(key in value), `${key} 不应存在`);
  }
  assert.equal(value.reason, 'no-final-state');
});

test('drillReport：同一 check 被两条假定命中 → 一条 fact、assumptions/evidence 升序、两条 judgment', () => {
  const report = buildKnowledgeReport({ domain: 'd', checks: [check({ assumptions: [ASM_GRAPH, ASM_DOMAIN] })] });
  const result = drillReport(report, [
    refutation(),
    refutation({ assumptionId: ID_DOMAIN, evidence: 'E1–E5 的域枚举不覆盖 ctx' }),
  ]);
  assert.equal(result.downgraded.length, 1);
  assert.equal(result.judgmentsAdded, 2);
  const fact = result.report.facts.find((f) => f.kind === 'downgraded-check');
  assert.deepEqual(fact.value.assumptions, [ID_DOMAIN, ID_GRAPH]);
  assert.deepEqual(fact.value.evidence.map((e) => e.assumptionId), [ID_DOMAIN, ID_GRAPH]);
  assert.equal(fact.reason, `assumption-refuted:${ID_DOMAIN},${ID_GRAPH}`);
  assert.deepEqual(fact.derivedFrom, [ID_DOMAIN, ID_GRAPH]);
  assert.deepEqual(result.report.judgments.map((j) => j.inputs), [[fact.id], [fact.id]]);
  assert.equal(new Set(result.report.judgments.map((j) => j.id)).size, 2);
});

test('drillReport：幂等——对已演练报告重跑同一 refutation → 字节不变且 idempotent: true', () => {
  const first = drillReport(drillFixture(), [refutation()], { artifactPath: '_tmp/wi11/drilled.json' });
  const firstBytes = serializeReport(first.report);
  const second = drillReport(first.report, [refutation()], { artifactPath: '_tmp/wi11/drilled.json' });
  assert.deepEqual(second.downgraded, []);
  assert.equal(second.judgmentsAdded, 0);
  assert.equal(second.idempotent, true);
  assert.equal(second.retainedChecks, first.report.checks.length);
  assert.equal(serializeReport(second.report), firstBytes);
  assert.equal(second.report.judgments.length, 1, '既有 judgment 保留，不重复追加');
});

test('drillReport：已存在同 question+verdict 的 judgment 时不追加，但 fact 仍产生', () => {
  const base = drillFixture();
  const existing = makeJudgment({
    question: `Should assumption "${ASM_GRAPH}" be refuted?`,
    verdict: 'pending-review',
    actor: 'human:maintainer',
    rationale: 'already queued for human review',
    inputs: [],
    observedAt: '2026-12-20T00:00:00Z',
  });
  const report = buildKnowledgeReport({
    domain: base.domain,
    checks: base.checks,
    facts: base.facts,
    judgments: [existing],
  });
  const result = drillReport(report, [refutation()]);
  assert.equal(result.downgraded.length, 1);
  assert.equal(result.judgmentsAdded, 0);
  assert.equal(result.report.judgments.length, 1);
});

test('drillReport：非法 refutation 抛错且不修改输入', () => {
  const before = drillFixture();
  const bytes = serializeReport(before);
  assert.throws(() => drillReport(before, [refutation({ assumptionId: 'assumption-0000000000000000' })]), /不在已知假定集合/);
  assert.throws(() => drillReport(before, [refutation({ ownerDocRevision: { path: OWNER_DOC, section: '9.9' } })]), /找不到节号/);
  assert.throws(() => drillReport(before, [refutation({ observedAt: 'now' })]), /ISO 8601/);
  assert.equal(serializeReport(before), bytes);
});

test('drillReport：空 refutations → 无变化且 idempotent: true', () => {
  const before = drillFixture();
  const result = drillReport(before, []);
  assert.deepEqual(result.downgraded, []);
  assert.equal(result.judgmentsAdded, 0);
  assert.equal(result.idempotent, true);
  assert.equal(serializeReport(result.report), serializeReport(before));
});

// ---------------- 6. CLI ----------------

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8' });
}

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'wi11-cli-'));
}

function writeJson(dir, name, value) {
  const path = join(dir, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return path;
}

test('CLI：--help exit 0；无动作/双动作/缺参数 exit 2', () => {
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /用法/);
  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(['--report', 'x.json']).status, 2);
  assert.equal(runCli(['--report', 'x.json', '--ledger', '--refute', 'r.json', '--out', 'o.json']).status, 2);
  assert.equal(runCli(['--report']).status, 2);
  assert.equal(runCli(['--ledger']).status, 2);
  assert.equal(runCli(['--report', 'x.json', '--bogus']).status, 2);
});

test('CLI：报告不可读 exit 2；非法报告 exit 1', () => {
  const dir = tmpDir();
  assert.equal(runCli(['--report', join(dir, 'missing.json'), '--ledger']).status, 2);
  const badJson = join(dir, 'bad.json');
  writeFileSync(badJson, '{ not json');
  assert.equal(runCli(['--report', badJson, '--ledger']).status, 1);
  const invalid = writeJson(dir, 'invalid.json', { schema: 'knowledge-report-v1', domain: 'd', checks: [] });
  assert.equal(runCli(['--report', invalid, '--ledger']).status, 1);
});

test('CLI --ledger：stdout envelope 只含 {id,count}/empty/total，--out 写完整账本', () => {
  const dir = tmpDir();
  const reportPath = writeJson(dir, 'report.json', fixtureReport());
  const out = join(dir, 'ledger.json');
  const run = runCli(['--report', reportPath, '--ledger', '--out', out]);
  assert.equal(run.status, 0, run.stderr);
  const envelope = JSON.parse(run.stdout);
  assert.deepEqual(Object.keys(envelope), ['schema', 'action', 'ledger']);
  assert.equal(envelope.schema, 'assumption-drill-v1');
  assert.equal(envelope.action, 'ledger');
  assert.deepEqual(Object.keys(envelope.ledger), ['assumptions', 'empty', 'total']);
  assert.deepEqual(envelope.ledger.assumptions.map((a) => a.id), [ID_DOMAIN, ID_GRAPH]);
  assert.equal(envelope.ledger.empty, 1);
  assert.equal(envelope.ledger.total, 4);
  const full = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(Object.keys(full), ['assumptions', 'emptyAssumptions', 'total', 'entries']);
  assert.equal(full.assumptions[0].text, ASM_DOMAIN);
  assert.ok(Array.isArray(full.assumptions[0].entries));
  assert.deepEqual(validateLedger(full, fixtureReport()), true);
});

test('CLI --refute：必须 --out；成功写出合法报告与 envelope；非法 refutation exit 1', () => {
  const dir = tmpDir();
  const reportPath = writeJson(dir, 'report.json', drillFixture());
  const refPath = writeJson(dir, 'ref.json', refutation());
  assert.equal(runCli(['--report', reportPath, '--refute', refPath]).status, 2);

  const out = join(dir, 'drilled.json');
  const run = runCli(['--report', reportPath, '--refute', refPath, '--out', out]);
  assert.equal(run.status, 0, run.stderr);
  const envelope = JSON.parse(run.stdout);
  assert.deepEqual(Object.keys(envelope), ['schema', 'action', 'drill']);
  assert.equal(envelope.action, 'refute');
  assert.deepEqual(Object.keys(envelope.drill), ['downgraded', 'retainedChecks', 'judgmentsAdded', 'idempotent', 'out']);
  assert.equal(envelope.drill.downgraded.length, 1);
  assert.equal(envelope.drill.retainedChecks, 1);
  assert.equal(envelope.drill.judgmentsAdded, 1);
  assert.equal(envelope.drill.idempotent, false);
  assert.equal(envelope.drill.out, out);
  const written = JSON.parse(readFileSync(out, 'utf8'));
  assert.doesNotThrow(() => validateKnowledgeReport(written));

  // 第二次演练：幂等
  const out2 = join(dir, 'drilled2.json');
  const again = runCli(['--report', out, '--refute', refPath, '--out', out2]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).drill.idempotent, true);
  assert.equal(readFileSync(out, 'utf8'), readFileSync(out2, 'utf8'));

  const badRef = writeJson(dir, 'bad-ref.json', refutation({ assumptionId: 'assumption-0000000000000000' }));
  const bad = runCli(['--report', reportPath, '--refute', badRef, '--out', join(dir, 'x.json')]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^\[assumption-drill\] /);
});

test('CLI --refute：接受 refutation 数组', () => {
  const dir = tmpDir();
  const reportPath = writeJson(dir, 'report.json', drillFixture());
  const refPath = writeJson(dir, 'refs.json', [
    refutation(),
    refutation({ assumptionId: ID_DOMAIN, evidence: 'domain evidence' }),
  ]);
  const out = join(dir, 'drilled.json');
  const run = runCli(['--report', reportPath, '--refute', refPath, '--out', out]);
  assert.equal(run.status, 0, run.stderr);
  const envelope = JSON.parse(run.stdout);
  assert.equal(envelope.drill.judgmentsAdded, 2);
});
