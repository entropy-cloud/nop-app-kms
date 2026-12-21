#!/usr/bin/env node
// derived-facts.test.mjs — 派生事实提取器单测（node --test）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.2（measured 输出契约）与 §4（信封）。
// 覆盖（M2-WI6 计划 Phase 1/2/3 Proof）：
//   1. 报告派生：两 subject 各三条 fact、计数逐项正确；coverage 与 summary 同口径
//   2. unprovable 原因直方图：多原因合并、分源计数、无原因零形态、仅 NA/VACUOUS check 来源
//   3. witness 按 checkId 汇总；只有 facts 的 subject 也输出 coverage 零计数
//   4. 空报告 → facts: [] 且 factsReport 仍合法；确定性（两次调用同 id 同序）
//   5. extractFacts 合并去重、未知 source 键抛错、同 id 不同内容抛身份碰撞
//   6. census 派生：artifact/hypothesis/business 三类、缺失 businessCensus → absent、
//      缺字段不补造、空 artifacts 仍输出 business-census
//   7. references 派生：closure 计数 + failure 原文/subject 解析（无 ':' → unknown）
//   8. CLI：合法 v1 成功；legacy 非 v1、非法 census、无输入均 exit 2
//
// 用法: node --test tools/tests/derived-facts.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUSINESS_CENSUS } from '../fsm-lib/census.mjs';
import {
  buildKnowledgeReport, compareUtf8, makeCheck, makeFact,
  serializeReport, validateKnowledgeReport,
} from '../knowledge-report.mjs';
import {
  FACT_KINDS,
  extractFacts, extractFromCensus, extractFromKnowledgeReport, extractFromReferences,
  factsReport, mergeFacts,
} from '../derived-facts.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

// ---------------- 夹具 ----------------

function check(over = {}) {
  return makeCheck({ id: 'P1', subject: 'a.fsm.xml', verdict: 'PASS', message: 'm', ...over });
}
function fact(over = {}) {
  return makeFact({
    kind: 'unprovable-check', subject: 'a.fsm.xml', value: { checkId: 'P5' },
    provenance: 'fsm-check', derivedFrom: [], ...over,
  });
}
function reportOf(checks = [], facts = []) {
  return buildKnowledgeReport({ domain: 'fsm-check', checks, facts });
}
function ofKind(facts, kind, subject) {
  return facts.find((f) => f.kind === kind && (subject === undefined || f.subject === subject));
}
function assertSorted(facts) {
  const keys = facts.map((f) => [f.subject, f.kind, f.id]);
  const sorted = [...keys].sort((a, b) => compareUtf8(a[0], b[0])
    || compareUtf8(a[1], b[1]) || compareUtf8(a[2], b[2]));
  assert.deepEqual(keys, sorted, 'facts 按 (subject, kind, id) 排序');
}

// ---------------- 1. 报告派生：每 subject 三条 ----------------

test('报告派生：两 subject 各三条 fact，计数逐项正确且与 summary 同口径', () => {
  const report = reportOf([
    check({
      id: 'P1', subject: 'a.fsm.xml', verdict: 'FAIL', approx: 'exact',
      polarity: 'reach', witness: 'initial -> dead', assumptions: [],
    }),
    check({ id: 'P2', subject: 'a.fsm.xml', verdict: 'PASS' }),
    check({ id: 'P1', subject: 'b.fsm.xml', verdict: 'PASS' }),
  ]);
  const facts = extractFromKnowledgeReport(report);
  assert.equal(facts.length, 6, '2 subject × 3 kind');
  for (const subject of ['a.fsm.xml', 'b.fsm.xml']) {
    assert.deepEqual(
      facts.filter((f) => f.subject === subject).map((f) => f.kind).sort(),
      ['coverage', 'unprovable-reasons', 'witness-summary'],
    );
  }
  const aCoverage = ofKind(facts, 'coverage', 'a.fsm.xml');
  assert.deepEqual(aCoverage.value, {
    checks: 2, applicable: 2, pass: 1, fail: 1, notApplicable: 0, vacuous: 0,
  });
  assert.deepEqual(aCoverage.derivedFrom, ['check:a.fsm.xml#P1', 'check:a.fsm.xml#P2']);
  assert.deepEqual(ofKind(facts, 'coverage', 'b.fsm.xml').value, {
    checks: 1, applicable: 1, pass: 1, fail: 0, notApplicable: 0, vacuous: 0,
  });
  const applicableSum = facts.filter((f) => f.kind === 'coverage')
    .reduce((sum, f) => sum + f.value.applicable, 0);
  assert.equal(applicableSum, report.summary.checks.applicable);
  for (const f of facts) {
    assert.equal(f.epistemic, 'measured');
    assert.equal(f.provenance, 'derived-facts:fsm-check');
    assert.equal(f.state, 'present');
    assert.equal(f.unit, undefined);
    assert.ok(FACT_KINDS.includes(f.kind));
  }
  assertSorted(facts);
});

// ---------------- 2. unprovable 原因直方图 ----------------

test('unprovable-reasons：两种 §2 形态按 reason 合并、分源计数', () => {
  const report = reportOf(
    [
      check({ id: 'P5', subject: 'm', verdict: 'NOT-APPLICABLE', reason: 'no-shadow-candidates' }),
      check({
        id: 'P3', subject: 'm', verdict: 'VACUOUS-BY-CONSTRUCTION',
        reason: 'inferred-final', approx: 'under',
      }),
    ],
    [
      fact({ subject: 'm', value: { checkId: 'P5' }, state: 'unprovable', reason: 'no-transitions' }),
      fact({ subject: 'm', value: { checkId: 'P6' }, state: 'unprovable', reason: 'no-transitions' }),
      fact({ subject: 'm', value: { checkId: 'P7' }, state: 'unprovable', reason: 'domain-too-large' }),
    ],
  );
  const histogram = ofKind(extractFromKnowledgeReport(report), 'unprovable-reasons', 'm');
  assert.deepEqual(histogram.value, {
    total: 5,
    bySource: { facts: 3, checks: 2 },
    byReason: {
      'domain-too-large': 1, 'inferred-final': 1, 'no-shadow-candidates': 1, 'no-transitions': 2,
    },
  });
  assert.equal(histogram.derivedFrom.length, 5);
  const factIds = report.facts.map((f) => f.id).sort();
  const checkKeys = ['check:m#P3', 'check:m#P5'];
  assert.deepEqual(histogram.derivedFrom, [...factIds, ...checkKeys].sort());
});

test('unprovable-reasons：无 unprovable 时输出零形态（不省略）', () => {
  const facts = extractFromKnowledgeReport(reportOf([check({ subject: 'm' })]));
  assert.deepEqual(ofKind(facts, 'unprovable-reasons', 'm').value, {
    total: 0, bySource: { facts: 0, checks: 0 }, byReason: {},
  });
});

test('unprovable-reasons：仅有 NA/VACUOUS check reason 时 bySource.checks 计数', () => {
  const report = reportOf([
    check({ id: 'P5', subject: 'm', verdict: 'NOT-APPLICABLE', reason: 'no-final-state' }),
  ]);
  const histogram = ofKind(extractFromKnowledgeReport(report), 'unprovable-reasons', 'm');
  assert.deepEqual(histogram.value, {
    total: 1, bySource: { facts: 0, checks: 1 }, byReason: { 'no-final-state': 1 },
  });
  assert.deepEqual(histogram.derivedFrom, ['check:m#P5']);
});

// ---------------- 3. witness 汇总与只有 facts 的 subject ----------------

test('witness-summary：按 checkId 计数，无 witness 为零形态', () => {
  const report = reportOf([
    check({
      id: 'P1', subject: 'a', verdict: 'FAIL', approx: 'exact',
      polarity: 'reach', witness: 'w1', assumptions: [],
    }),
    check({
      id: 'P4', subject: 'a', verdict: 'FAIL', approx: 'over',
      polarity: 'reach', witness: 'w2',
    }),
    check({ id: 'P2', subject: 'a', verdict: 'PASS' }),
  ]);
  const facts = extractFromKnowledgeReport(report);
  const witness = ofKind(facts, 'witness-summary', 'a');
  assert.deepEqual(witness.value, { total: 2, byCheck: { P1: 1, P4: 1 } });
  assert.deepEqual(witness.derivedFrom, ['check:a#P1', 'check:a#P4']);
  const noWitness = extractFromKnowledgeReport(reportOf([check({ id: 'P2', subject: 'b' })]));
  assert.deepEqual(ofKind(noWitness, 'witness-summary', 'b').value, { total: 0, byCheck: {} });
});

test('只有 facts 的 subject 也输出 coverage（零计数）', () => {
  const facts = extractFromKnowledgeReport(reportOf([], [fact({ subject: 'facts-only' })]));
  assert.equal(facts.length, 3);
  assert.deepEqual(ofKind(facts, 'coverage', 'facts-only').value, {
    checks: 0, applicable: 0, pass: 0, fail: 0, notApplicable: 0, vacuous: 0,
  });
});

// ---------------- 4. 空报告与确定性 ----------------

test('空报告 → facts: []，factsReport 仍产出合法 v1 报告', () => {
  const report = reportOf();
  assert.deepEqual(extractFromKnowledgeReport(report), []);
  const facts = extractFromKnowledgeReport(reportOf([
    check({ id: 'P1', subject: 'a', verdict: 'FAIL', approx: 'exact', polarity: 'reach', witness: 'w', assumptions: [] }),
    check({ id: 'P5', subject: 'a', verdict: 'NOT-APPLICABLE', reason: 'no-transitions' }),
  ], [fact({ subject: 'a', state: 'unprovable', reason: 'no-transitions' })]));
  const out = factsReport(facts);
  assert.equal(out.domain, 'derived-facts');
  assert.deepEqual(out.checks, []);
  assert.deepEqual(out.signals, []);
  assert.deepEqual(out.judgments, []);
  assert.equal(out.summary.facts, facts.length);
  assert.doesNotThrow(() => validateKnowledgeReport(out));
  assert.equal(factsReport([], { domain: 'custom' }).domain, 'custom');
  assert.throws(() => factsReport('nope'), /facts 必须是数组/);
});

test('确定性：同输入两次调用得到同 id、同顺序、同字节', () => {
  const report = reportOf(
    [check({ id: 'P1', subject: 'b', verdict: 'FAIL', approx: 'exact', polarity: 'reach', witness: 'w', assumptions: [] }),
      check({ id: 'P1', subject: 'a', verdict: 'PASS' })],
    [fact({ subject: 'a', state: 'unprovable', reason: 'x' })],
  );
  const first = extractFromKnowledgeReport(report);
  const second = extractFromKnowledgeReport(report);
  assert.deepEqual(first.map((f) => f.id), second.map((f) => f.id));
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

// ---------------- 5. mergeFacts / extractFacts ----------------

test('extractFacts：同 id 不同内容抛身份碰撞，不静默去重', () => {
  const one = makeFact({
    kind: 'k', subject: 's', value: 1, provenance: 'p',
    derivedFrom: [], state: 'unprovable', reason: 'one',
  });
  const two = makeFact({
    kind: 'k', subject: 's', value: 1, provenance: 'p',
    derivedFrom: [], state: 'unprovable', reason: 'two',
  });
  assert.equal(one.id, two.id, 'reason 不在身份字段集内 → 同 id');
  assert.throws(() => mergeFacts([one], [two]), /身份碰撞/);
  assert.equal(mergeFacts([one], [one]).length, 1, '同内容幂等去重');
});

test('extractFacts：合并去重、排序、未知 source 键抛错、空来源为空', () => {
  const report = reportOf([check({ id: 'P1', subject: 'a' })]);
  const references = { files: 2, failures: ['x.md:1 [link] y'], classified: { local: 1 } };
  const merged = extractFacts({ report, references });
  assert.equal(new Set(merged.map((f) => f.id)).size, merged.length);
  assert.deepEqual(merged, mergeFacts(extractFromKnowledgeReport(report), extractFromReferences(references)));
  assertSorted(merged);
  assert.deepEqual(extractFacts({}), []);
  assert.throws(() => extractFacts({ report, mystery: {} }), /未知 source 键/);
});

// ---------------- 6. census 派生 ----------------

const censusFixture = {
  schema: 'nop-census-v1',
  generatedAt: '2026-12-21T00:00:00.000Z',
  scopes: ['xdef-native-files'],
  artifacts: [
    {
      kind: 'state-machine', repo: 'nop-app-erp', count: 107, deltaLayers: ['base'],
      dualCount: { withExclusions: 110, withoutExclusions: 107 }, provenance: 'p1',
    },
    {
      kind: 'task', repo: 'nop-entropy', count: 163, deltaLayers: ['base'],
      dualCount: { withExclusions: 163, withoutExclusions: 163 }, provenance: 'p2',
    },
  ],
  hypotheses: [
    { id: 'H1', statement: 's1', verified: true, evidence: 'e1' },
    { id: 'H6', statement: 's6', verified: false, evidence: 'e6' },
  ],
  notes: [],
};

test('census 派生：artifact/hypothesis/business 逐条 fact 与计数', () => {
  const facts = extractFromCensus(censusFixture);
  assert.equal(facts.length, 5, '2 artifacts + 2 hypotheses + 1 business');
  const counts = facts.filter((f) => f.kind === 'census-count');
  assert.deepEqual(counts.map((f) => f.subject).sort(), ['nop-app-erp:state-machine', 'nop-entropy:task']);
  const erp = counts.find((f) => f.subject === 'nop-app-erp:state-machine');
  assert.deepEqual(erp.value, {
    kind: 'state-machine', repo: 'nop-app-erp', count: 107,
    deltaLayers: ['base'], dualCount: { withExclusions: 110, withoutExclusions: 107 },
  });
  for (const f of counts) {
    assert.equal(f.provenance, 'derived-facts:census');
    assert.deepEqual(f.derivedFrom, []);
    assert.equal(f.state, 'present');
  }
  const h1 = facts.find((f) => f.subject === 'H1');
  assert.equal(h1.kind, 'census-hypothesis');
  assert.equal(h1.state, 'present');
  assert.equal(h1.reason, undefined);
  assert.deepEqual(h1.value, { verified: true, statement: 's1', evidence: 'e1' });
  const h6 = facts.find((f) => f.subject === 'H6');
  assert.equal(h6.state, 'unprovable');
  assert.equal(h6.reason, 'hypothesis-unverified');
  assert.deepEqual(h6.value, { verified: false, statement: 's6', evidence: 'e6' });
  const business = facts.find((f) => f.kind === 'census-business');
  assert.equal(business.subject, 'business-census');
  assert.equal(business.value, null);
  assert.equal(business.state, 'absent');
  assert.equal(business.provenance, 'derived-facts:census');
  assert.deepEqual(business.derivedFrom, []);
});

test('census 派生：空 artifacts 仍输出 business-census；缺字段不补造', () => {
  const onlyBusiness = extractFromCensus({ artifacts: [], hypotheses: [], businessCensus: BUSINESS_CENSUS });
  assert.equal(onlyBusiness.length, 1);
  assert.equal(onlyBusiness[0].kind, 'census-business');
  assert.equal(onlyBusiness[0].state, 'present');
  assert.deepEqual(onlyBusiness[0].value, BUSINESS_CENSUS);
  const partial = extractFromCensus({
    artifacts: [{ kind: 'wf', repo: 'nop-entropy', count: 3 }],
    hypotheses: [],
    businessCensus: {},
  }).find((f) => f.kind === 'census-count');
  assert.deepEqual(partial.value, { kind: 'wf', repo: 'nop-entropy', count: 3 });
  assert.deepEqual(Object.keys(partial.value).sort(), ['count', 'kind', 'repo']);
});

// ---------------- 7. references 派生 ----------------

const referencesFixture = {
  files: 3,
  failures: ['a.md:1 [link] x'],
  classified: {
    local: 5, external: 2, example: 1, source: 0, engine: 0,
    'optional-engine': 0, 'optional-source': 0,
  },
};

test('references 派生：closure 计数 + failure 原文与 subject 解析', () => {
  const facts = extractFromReferences(referencesFixture);
  assert.equal(facts.length, 2);
  const closure = ofKind(facts, 'reference-closure');
  assert.equal(closure.subject, 'docs');
  assert.deepEqual(closure.value, {
    activeDocs: 3, classified: referencesFixture.classified, unresolved: 1,
  });
  assert.equal(closure.state, 'present');
  assert.equal(closure.provenance, 'derived-facts:references');
  assert.deepEqual(closure.derivedFrom, []);
  const failure = ofKind(facts, 'reference-failure');
  assert.equal(failure.subject, 'a.md');
  assert.equal(failure.value, 'a.md:1 [link] x');
  assert.equal(failure.provenance, 'derived-facts:references');
  assert.deepEqual(failure.derivedFrom, []);
  const noColon = extractFromReferences({ files: 0, failures: ['no colon here'], classified: {} });
  assert.equal(ofKind(noColon, 'reference-failure').subject, 'unknown');
});

test('extractFacts：census 与 references 合并', () => {
  const merged = extractFacts({ census: censusFixture, references: referencesFixture });
  const expected = mergeFacts(extractFromCensus(censusFixture), extractFromReferences(referencesFixture));
  assert.deepEqual(merged, expected);
  assert.equal(new Set(merged.map((f) => f.id)).size, merged.length);
  assertSorted(merged);
});

// ---------------- 8. CLI ----------------

test('CLI：合法 v1 成功；legacy 非 v1、非法 census、无输入均 exit 2', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fact-extract-'));
  try {
    const validPath = path.join(dir, 'valid.json');
    writeFileSync(validPath, serializeReport(reportOf([check({ id: 'P1', subject: 'a' })])));
    const ok = spawnSync(process.execPath, ['tools/fact-extract.mjs', '--report', validPath], {
      cwd: ROOT, encoding: 'utf8',
    });
    assert.equal(ok.status, 0, ok.stderr);
    const parsed = JSON.parse(ok.stdout);
    assert.doesNotThrow(() => validateKnowledgeReport(parsed));
    assert.ok(parsed.facts.length > 0);

    const legacy = spawnSync(
      process.execPath,
      ['tools/fact-extract.mjs', '--report', 'analyzed/erp-orm/check-reports/state-machine-proofs.json'],
      { cwd: ROOT, encoding: 'utf8' },
    );
    assert.equal(legacy.status, 2);
    assert.match(legacy.stderr, /^\[fact-extract\] 输入不是 knowledge-report-v1: /m);

    const invalidCensusPath = path.join(dir, 'census.json');
    writeFileSync(invalidCensusPath, JSON.stringify({ schema: 'nop-census-v1' }));
    const badCensus = spawnSync(
      process.execPath,
      ['tools/fact-extract.mjs', '--census', invalidCensusPath],
      { cwd: ROOT, encoding: 'utf8' },
    );
    assert.equal(badCensus.status, 2);
    assert.match(badCensus.stderr, /^\[fact-extract\] census 非法: /m);

    const none = spawnSync(process.execPath, ['tools/fact-extract.mjs'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(none.status, 2);
    assert.match(none.stderr, /用法: node tools\/fact-extract\.mjs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
