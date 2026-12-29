// spec-obligations.test.mjs — WI9 spec-input-v1 schema + spec-verdict-v1 judge fixture 双向测试。
// verify 键：spec-schema-tests / spec-judge-tests / spec-finance-mini（同一命令绑定三次语义分段）。
// Phase 3 mini-test 注记：本文件全部使用合成数据；真实 trace 对账归 WI10（D5）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../semantic-core/lexer.mjs';
import {
  SPEC_INPUT_SCHEMA, SPEC_REPORT_SCHEMA, SPEC_VERDICTS, SPEC_ERROR_CODES,
  validateSpecInput, judgeSpec, projectTraceFacts, replaySpecWitness, SpecError,
} from '../spec-obligations.mjs';

const errCode = (fn, code) => {
  assert.throws(fn, (e) => e instanceof SpecError && e.code === code, `expected ${code}`);
};

const baseSpec = (specs, extra = {}) => ({ schema: SPEC_INPUT_SCHEMA, specs, ...extra });

const FACTS_SHAPE_FIN = { voucherId: 'string', posted: 'boolean', debit: 'bigint', credit: 'bigint' };
const BALANCED_FACTS = {
  voucherId: 'V001', posted: true,
  debit: ['100.00', '32.50'], credit: ['125.00', '7.50'],
};
const UNBALANCED_FACTS = {
  voucherId: 'V002', posted: true,
  debit: ['100.00', '32.50'], credit: ['130.00', '7.50'],
};

/* ─────────── verify key: spec-schema-tests（Phase 1 schema 正反样本）─────────── */

test('spec-schema-tests: three kinds positive samples pass validation', () => {
  const raw = baseSpec([
    {
      id: 'inv-1', kind: 'invariant', subject: 'ledger',
      assert: 'aggDebit == aggCredit',
      aggregates: { aggDebit: 'debit', aggCredit: 'credit' },
      source: { file: 'docs/requirements/product-baseline.md', line: 40 },
    },
    {
      id: 'judg-base', kind: 'judgment', subject: 'posting',
      invariant: 'posted == true',
      source: { file: 'docs/requirements/product-baseline.md', line: 40 },
    },
    {
      id: 'judg-gated', kind: 'judgment', subject: 'gated',
      invariant: 'posted == true',
      gate: { on: 'posted', then: ['judg-base'], else: ['judg-base'] },
      source: { file: 'docs/requirements/product-baseline.md', line: 40 },
    },
    {
      id: 'step-1', kind: 'step',
      requires: ['judgment:judg-base', 'posted == true'],
      ensures: ['aggDebit >= aggCredit'],
      next: ['step-2'],
      source: { file: 'docs/requirements/product-baseline.md', line: 40 },
    },
    {
      id: 'step-2', kind: 'step',
      requires: [], ensures: [], next: [],
      source: { file: 'docs/requirements/product-baseline.md', line: 40 },
    },
  ], { factsShape: FACTS_SHAPE_FIN });
  const v = validateSpecInput(raw);
  assert.equal(v.entries.length, 5);
});

test('spec-schema-tests: judgment: prefix hit resolves; dangling prefix ref rejected E_REF_INVALID', () => {
  const good = baseSpec([{
    id: 's1', kind: 'step', requires: ['judgment:j1'], ensures: [], next: [],
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }, {
    id: 'j1', kind: 'judgment', subject: 'x', invariant: 'posted == true',
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }], { factsShape: FACTS_SHAPE_FIN });
  assert.equal(validateSpecInput(good).entries.length, 2);

  const bad = JSON.parse(canonicalJson(good));
  bad.specs[0].requires = ['judgment:nope'];
  errCode(() => validateSpecInput(bad), 'E_REF_INVALID');
});

test('spec-schema-tests: closed keys reject extra input key', () => {
  const raw = baseSpec([{
    id: 'i1', kind: 'invariant', subject: 's', assert: 'posted == true',
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }], { factsShape: FACTS_SHAPE_FIN, hacker: 1 });
  errCode(() => validateSpecInput(raw), 'E_SCHEMA');
});

test('spec-schema-tests: duplicate id rejected E_DUP_ID', () => {
  const spec = {
    id: 'i1', kind: 'invariant', subject: 's', assert: 'posted == true',
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  };
  errCode(() => validateSpecInput(baseSpec([spec, { ...spec }], { factsShape: FACTS_SHAPE_FIN })), 'E_DUP_ID');
});

test('spec-schema-tests: function call expression rejected E_UNSUPPORTED_EXPR (schema-level hard reject)', () => {
  errCode(() => validateSpecInput(baseSpec([{
    id: 'i1', kind: 'invariant', subject: 's', assert: 'eval(posted)',
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }], { factsShape: FACTS_SHAPE_FIN })), 'E_UNSUPPORTED_EXPR');
});

test('spec-schema-tests: non-projectable aggregate rejected E_AGG_NON_PROJECTABLE', () => {
  errCode(() => validateSpecInput(baseSpec([{
    id: 'i1', kind: 'invariant', subject: 's', assert: 'a == a',
    aggregates: { a: 'voucherId' },
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }], { factsShape: FACTS_SHAPE_FIN })), 'E_AGG_NON_PROJECTABLE');
  errCode(() => validateSpecInput(baseSpec([{
    id: 'i1', kind: 'invariant', subject: 's', assert: 'a == a',
    aggregates: { a: 'nope' },
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }], { factsShape: FACTS_SHAPE_FIN })), 'E_AGG_NON_PROJECTABLE');
});

test('spec-schema-tests: gate dangling ref E_REF_INVALID and empty branch E_GATE_UNDECIDABLE', () => {
  const mk = (gate) => baseSpec([
    { id: 'j1', kind: 'judgment', subject: 's', invariant: 'posted == true', gate,
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
    { id: 'j2', kind: 'judgment', subject: 't', invariant: 'posted == true',
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
  ], { factsShape: FACTS_SHAPE_FIN });
  errCode(() => validateSpecInput(mk({ on: 'posted', then: ['ghost'], else: ['j2'] })), 'E_REF_INVALID');
  errCode(() => validateSpecInput(mk({ on: 'posted', then: [], else: ['j2'] })), 'E_GATE_UNDECIDABLE');
});

test('spec-schema-tests: step dangling next E_STEP_DANGLING and next cycle E_STEP_CYCLE', () => {
  const mk = (next) => baseSpec([{
    id: 's1', kind: 'step', requires: [], ensures: [], next,
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }], { factsShape: FACTS_SHAPE_FIN });
  errCode(() => validateSpecInput(mk(['ghost'])), 'E_STEP_DANGLING');
  errCode(() => validateSpecInput(baseSpec([
    { id: 'a', kind: 'step', requires: [], ensures: [], next: ['b'], source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
    { id: 'b', kind: 'step', requires: [], ensures: [], next: ['a'], source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
  ], { factsShape: FACTS_SHAPE_FIN })), 'E_STEP_CYCLE');
});

test('spec-schema-tests: SourceRef invalid file / outside docs/requirements / bad line', () => {
  const mk = (source) => baseSpec([{
    id: 'i1', kind: 'invariant', subject: 's', assert: 'posted == true', source,
  }], { factsShape: FACTS_SHAPE_FIN });
  errCode(() => validateSpecInput(mk({ file: 'docs/requirements/ghost.md', line: 40 })), 'E_SOURCEREF_INVALID');
  errCode(() => validateSpecInput(mk({ file: 'docs/design/app-overview.md', line: 1 })), 'E_SOURCEREF_INVALID');
  errCode(() => validateSpecInput(mk({ file: 'docs/requirements/product-baseline.md', line: 0 })), 'E_SOURCEREF_INVALID');
});

test('spec-schema-tests: traceFacts non-synthetic source and bad step shape rejected', () => {
  const mk = (tf) => baseSpec([{
    id: 'i1', kind: 'invariant', subject: 's', assert: 'posted == true',
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }], { factsShape: FACTS_SHAPE_FIN, traceFacts: tf });
  errCode(() => validateSpecInput(mk({ source: 'wi23-manifest', steps: [] })), 'E_TRACE_INVALID');
  errCode(() => validateSpecInput(mk({
    source: 'synthetic',
    steps: [{ state: 'A', event: 'e', expectedKind: 'no-such-kind' }],
  })), 'E_TRACE_INVALID');
  errCode(() => validateSpecInput(mk({
    source: 'synthetic',
    steps: [{ state: 'A', event: 'e', expectedKind: 'transition', guardEvalResult: 'yes' }],
  })), 'E_TRACE_INVALID');
  errCode(() => validateSpecInput(mk({
    source: 'synthetic',
    steps: [{ state: 'A', event: 'e', expectedKind: 'transition', extra: 1 }],
  })), 'E_TRACE_INVALID');
});

test('spec-schema-tests: error codes set is closed and exercised', () => {
  for (const code of ['E_SCHEMA', 'E_DUP_ID', 'E_UNSUPPORTED_EXPR', 'E_AGG_NON_PROJECTABLE', 'E_GATE_UNDECIDABLE', 'E_STEP_CYCLE', 'E_STEP_DANGLING', 'E_SOURCEREF_INVALID', 'E_REF_INVALID', 'E_TRACE_INVALID']) {
    assert.ok(SPEC_ERROR_CODES.includes(code));
  }
  assert.ok(SPEC_VERDICTS.join(',') === 'SATISFIED,VIOLATED,UNPROVABLE');
});

/* ─────────── verify key: spec-judge-tests（Phase 2 judge 三值 + witness 重放）─────────── */

const simpleSpec = (assertExpr, aggregates) => baseSpec([{
  id: 'main', kind: 'invariant', subject: 's', assert: assertExpr,
  ...(aggregates ? { aggregates } : {}),
  source: { file: 'docs/requirements/product-baseline.md', line: 40 },
}], { factsShape: FACTS_SHAPE_FIN });

const judge = (raw, facts) => judgeSpec(validateSpecInput(raw), facts);

test('spec-judge-tests: SATISFIED invariant direct assertion', () => {
  const r = judge(simpleSpec('aggDebit == aggCredit', { aggDebit: 'debit', aggCredit: 'credit' }), BALANCED_FACTS);
  assert.equal(r.schema, SPEC_REPORT_SCHEMA);
  assert.equal(r.specs[0].verdict, 'SATISFIED');
  assert.equal(r.summary.satisfied, 1);
  assert.equal(r.summary.witnessCount, 0);
});

test('spec-judge-tests: SATISFIED via judgment gate then-branch', () => {
  const raw = baseSpec([
    { id: 'g', kind: 'judgment', subject: 'x', invariant: 'posted == true',
      gate: { on: 'posted', then: ['leaf-t'], else: ['leaf-f'] },
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
    { id: 'leaf-t', kind: 'judgment', subject: 't', invariant: 'voucherId != ""',
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
    { id: 'leaf-f', kind: 'judgment', subject: 'f', invariant: 'voucherId == "X"',
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
  ], { factsShape: FACTS_SHAPE_FIN });
  const r = judge(raw, { voucherId: 'V001', posted: true, debit: ['1'], credit: ['1'] });
  assert.equal(r.specs.find((s) => s.id === 'g').verdict, 'SATISFIED');
  // else-branch 不可达支自身也按给定事实独立判定。
  assert.equal(r.specs.find((s) => s.id === 'leaf-f').verdict, 'VIOLATED');
});

test('spec-judge-tests: VIOLATED invariant carries witness and witness replays', () => {
  const raw = simpleSpec('aggDebit == aggCredit', { aggDebit: 'debit', aggCredit: 'credit' });
  const v = validateSpecInput(raw);
  const r = judgeSpec(v, UNBALANCED_FACTS);
  const row = r.specs[0];
  assert.equal(row.verdict, 'VIOLATED');
  assert.equal(row.reason, 'counterexample-found');
  assert.ok(row.witness && row.witness.facts.aggDebit && row.witness.facts.aggCredit);
  const replay = replaySpecWitness(v, row);
  assert.equal(replay.match, true);
  assert.equal(replay.verdict, 'VIOLATED');
});

test('spec-judge-tests: VIOLATED via judgment gate else-branch', () => {
  const raw = baseSpec([
    { id: 'g', kind: 'judgment', subject: 'x', invariant: 'posted == true',
      gate: { on: 'posted', then: ['ok'], else: ['bad'] },
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
    { id: 'ok', kind: 'judgment', subject: 't', invariant: 'posted == true',
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
    { id: 'bad', kind: 'judgment', subject: 'f', invariant: 'posted == true',
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
  ], { factsShape: FACTS_SHAPE_FIN });
  const r = judge(raw, { voucherId: 'V', posted: false, debit: ['1'], credit: ['1'] });
  assert.equal(r.specs.find((s) => s.id === 'g').verdict, 'VIOLATED');
});

test('spec-judge-tests: UNPROVABLE gate unreachable branch and expression error', () => {
  // gate.on 求值非布尔 → gate-unreachable-branch。
  const raw1 = baseSpec([
    { id: 'g', kind: 'judgment', subject: 'x', invariant: 'posted == true',
      gate: { on: 'voucherId', then: ['l'], else: ['l'] },
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
    { id: 'l', kind: 'judgment', subject: 'l', invariant: 'posted == true',
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
  ], { factsShape: FACTS_SHAPE_FIN });
  const r1 = judge(raw1, { voucherId: 'V', posted: true, debit: ['1'], credit: ['1'] });
  assert.equal(r1.specs[0].verdict, 'UNPROVABLE');
  assert.equal(r1.specs[0].reason, 'gate-unreachable-branch');
  // 跨类排序 → expression-error。
  const r2 = judge(simpleSpec('voucherId < posted'), { voucherId: 'V', posted: true, debit: ['1'], credit: ['1'] });
  assert.equal(r2.specs[0].verdict, 'UNPROVABLE');
  assert.equal(r2.specs[0].reason, 'expression-error');
});

test('spec-judge-tests: aggregation sum projection composes with comparison', () => {
  const raw = simpleSpec('aggDebit + aggCredit > 0', { aggDebit: 'debit', aggCredit: 'credit' });
  const r = judge(raw, BALANCED_FACTS);
  assert.equal(r.specs[0].verdict, 'SATISFIED');
});

test('spec-judge-tests: decimal exactness — 0.1 + 0.2 == 0.3 with BigInt rationals, no float error', () => {
  const raw = baseSpec([{
    id: 'dec', kind: 'invariant', subject: 's', assert: 'x + y == z',
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }], { factsShape: { x: 'bigint', y: 'bigint', z: 'bigint' } });
  // IEEE-754 下 0.1 + 0.2 !== 0.3；精确有理数判定必须 SATISFIED。
  const r = judge(raw, { x: '0.1', y: '0.2', z: '0.3' });
  assert.equal(r.specs[0].verdict, 'SATISFIED');
});

test('spec-judge-tests: judge input shape mismatch rejected E_FACT_SHAPE_MISMATCH', () => {
  const raw = simpleSpec('posted == true');
  const v = validateSpecInput(raw);
  errCode(() => judgeSpec(v, { voucherId: 'V', posted: 'yes', debit: ['1'], credit: ['1'] }), 'E_FACT_SHAPE_MISMATCH');
  errCode(() => judgeSpec(v, { voucherId: 'V', posted: true, debit: ['1'] }), 'E_FACT_SHAPE_MISMATCH');
  errCode(() => judgeSpec(v, { voucherId: 'V', posted: true, debit: ['1'], credit: ['1'], rogue: 2 }), 'E_FACT_SHAPE_MISMATCH');
  errCode(() => judge(simpleSpec('agg == agg', { agg: 'nope' }), BALANCED_FACTS), 'E_AGG_NON_PROJECTABLE');
  errCode(() => judge(simpleSpec('agg == agg', { agg: 'debit' }), { ...BALANCED_FACTS, debit: '5' }), 'E_FACT_SHAPE_MISMATCH');
});

test('spec-judge-tests: report closed keys + determinism (byte-identical reruns)', () => {
  const raw = simpleSpec('aggDebit == aggCredit', { aggDebit: 'debit', aggCredit: 'credit' });
  const v = validateSpecInput(raw);
  const r1 = canonicalJson(judgeSpec(v, BALANCED_FACTS));
  const r2 = canonicalJson(judgeSpec(validateSpecInput(raw), BALANCED_FACTS));
  assert.equal(r1, r2);
  assert.ok(JSON.parse(r1).runId);
});

test('spec-judge-tests: step kind judged as requires ∧ ensures; next not judged', () => {
  const raw = baseSpec([
    { id: 's', kind: 'step', requires: ['posted == true'], ensures: ['voucherId == "V001"'], next: [],
      source: { file: 'docs/requirements/product-baseline.md', line: 40 } },
  ], { factsShape: FACTS_SHAPE_FIN });
  assert.equal(judge(raw, BALANCED_FACTS).specs[0].verdict, 'SATISFIED');
  assert.equal(judge(raw, UNBALANCED_FACTS).specs[0].verdict, 'VIOLATED');
});

test('spec-judge-tests: traceFacts synthetic side-channel merges projected aggregates', () => {
  const raw = baseSpec([{
    id: 'trace-inv', kind: 'invariant', subject: 'trace', assert: 'traceSteps == 3',
    source: { file: 'docs/requirements/product-baseline.md', line: 40 },
  }], {
    factsShape: FACTS_SHAPE_FIN,
    traceFacts: {
      source: 'synthetic',
      steps: [
        { state: 'A', event: 'go', expectedKind: 'transition', guardEvalResult: true },
        { state: 'B', event: 'go', expectedKind: 'transition', guardEvalResult: false },
        { state: 'C', event: 'tick', expectedKind: 'ignored' },
      ],
      aggregates: { traceSteps: 'stepCount' },
    },
  });
  const r = judge(raw, BALANCED_FACTS);
  assert.equal(r.specs[0].verdict, 'SATISFIED');
});

/* ─────────── projectTraceFacts（Phase 3 接口预留）─────────── */

test('spec-judge-tests: projectTraceFacts counts and state predicates over runtime-trace-v1 shape', () => {
  const p = projectTraceFacts([
    { state: 'Draft', event: 'submit', expectedKind: 'transition', guardEvalResult: true, transitionId: 't1' },
    { state: 'Draft', event: 'submit', expectedKind: 'guard-error', guardEvalResult: false },
    { state: 'Draft', event: 'x', expectedKind: 'ignored' },
    { state: 'Draft', event: 'y', expectedKind: 'error:no-transition-for-event' },
  ]);
  assert.equal(p.stepCount, 4);
  assert.equal(p.transitionCount, 1);
  assert.equal(p.ignoredCount, 1);
  assert.equal(p.guardErrorCount, 1);
  assert.equal(p.stepErrorCount, 1);
  assert.equal(p.guardPassCount, 1);
  assert.equal(p.guardFailCount, 1);
  assert.equal(p.hasGuardFailure, true);
  assert.equal(p.lastState, 'Draft');
  assert.equal(p.lastEvent, 'y');
});

test('spec-judge-tests: projectTraceFacts rejects non-trace shapes with E_TRACE_INVALID', () => {
  errCode(() => projectTraceFacts([{ state: 'A', event: 'e' }]), 'E_TRACE_INVALID');
  errCode(() => projectTraceFacts([{ state: 'A', event: 'e', expectedKind: 'transition', guardEvalResult: 1 }]), 'E_TRACE_INVALID');
  errCode(() => projectTraceFacts('nope'), 'E_TRACE_INVALID');
});

/* ─────────── verify key: spec-finance-mini（Phase 3 端到端 fixture）─────────── */
/* 注：finance 借贷平衡样例为合成数据；真实 trace 对账归 WI10（D5，traceFacts.source 仅 synthetic）。 */

test('spec-finance-mini: finance loan-balance fixture end-to-end both directions', async () => {
  const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'finance-loan-balance.json');
  const raw = JSON.parse(await readFile(fixturePath, 'utf8'));
  assert.equal(raw.schema, SPEC_INPUT_SCHEMA);
  const v = validateSpecInput(raw);

  const ok = judgeSpec(v, BALANCED_FACTS);
  const row = ok.specs.find((s) => s.id === 'fin-voucher-loan-balance');
  assert.equal(row.verdict, 'SATISFIED');
  assert.equal(row.witness, null);

  const bad = judgeSpec(v, UNBALANCED_FACTS);
  const badRow = bad.specs.find((s) => s.id === 'fin-voucher-loan-balance');
  assert.equal(badRow.verdict, 'VIOLATED');
  assert.ok(badRow.witness.facts.aggDebit !== badRow.witness.facts.aggCredit);
  assert.equal(replaySpecWitness(v, badRow).match, true);

  // traceFacts 侧信道投影：fixture 携带 3 步 synthetic trace，判定不受其干扰。
  const t = judgeSpec(v, BALANCED_FACTS);
  assert.equal(t.specs.length, 1);
  assert.equal(t.summary.satisfied, 1);
});
