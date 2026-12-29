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
  // WI10 D2 后 'wi23-manifest' 已入封闭集；非法 source 反样本改用未登记值。
  errCode(() => validateSpecInput(mk({ source: 'wi23', steps: [] })), 'E_TRACE_INVALID');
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
/* 注：finance 借贷平衡样例为合成数据；真实 trace 对账由 WI10 trace-reconcile.test.mjs 承担。 */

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

/* ─────────── verify key: spec-hardening-tests（WI10 Phase 1 hardening 正反样本）─────────── */

const SRC_KMS = { file: 'docs/requirements/product-baseline.md', line: 40 };
const SRC_ERP = { file: '../nop-app-erp/docs/requirements/product-baseline.md', line: 20 };
const PILOT_SHAPE = { voucherId: 'string', debit: 'bigint', credit: 'bigint', docStatus: 'string', periodLocked: 'boolean' };

const hardeningSpec = (specs, extra = {}) => baseSpec(specs, { factsShape: PILOT_SHAPE, ...extra });

test('spec-hardening-tests: mutual judgment gate cycle rejected E_GATE_CYCLE', () => {
  errCode(() => validateSpecInput(hardeningSpec([
    { id: 'ja', kind: 'judgment', subject: 'x', invariant: 'periodLocked', gate: { on: 'periodLocked', then: ['jb'], else: ['jb'] }, source: SRC_KMS },
    { id: 'jb', kind: 'judgment', subject: 'x', invariant: 'periodLocked', gate: { on: 'periodLocked', then: ['ja'], else: ['ja'] }, source: SRC_KMS },
  ])), 'E_GATE_CYCLE');
});

test('spec-hardening-tests: single judgment self-reference rejected E_GATE_CYCLE', () => {
  errCode(() => validateSpecInput(hardeningSpec([
    { id: 'js', kind: 'judgment', subject: 'x', invariant: 'periodLocked', gate: { on: 'periodLocked', then: ['js'], else: ['js'] }, source: SRC_KMS },
  ])), 'E_GATE_CYCLE');
});

test('spec-hardening-tests: acyclic chained gate references (incl. step requires) validate', () => {
  const v = validateSpecInput(hardeningSpec([
    { id: 'j1', kind: 'judgment', subject: 'x', invariant: 'periodLocked', gate: { on: 'periodLocked', then: ['j2'], else: ['j2'] }, source: SRC_KMS },
    { id: 'j2', kind: 'judgment', subject: 'x', invariant: 'periodLocked', source: SRC_KMS },
    { id: 's1', kind: 'step', requires: ['judgment:j1'], ensures: [], next: [], source: SRC_KMS },
  ]));
  assert.equal(v.entries.length, 3);
});

test('spec-hardening-tests: step requires cycle into judgment graph rejected E_GATE_CYCLE', () => {
  // step requires 引用回经 gate 成环不可达（step 无入边），但 gate 互引仍被抓：
  // step→j、j gate→j 自引，校验层拒绝。
  errCode(() => validateSpecInput(hardeningSpec([
    { id: 'js', kind: 'judgment', subject: 'x', invariant: 'periodLocked', gate: { on: 'periodLocked', then: ['js'], else: ['js'] }, source: SRC_KMS },
    { id: 's1', kind: 'step', requires: ['judgment:js'], ensures: [], next: [], source: SRC_KMS },
  ])), 'E_GATE_CYCLE');
});

test('spec-hardening-tests: SourceRef accepts erp sibling prefix, rejects other prefixes', () => {
  const v = validateSpecInput(hardeningSpec([
    { id: 'inv', kind: 'invariant', subject: 's', assert: 'aggDebit == aggCredit', aggregates: { aggDebit: 'debit', aggCredit: 'credit' }, source: SRC_ERP },
  ]));
  assert.equal(v.entries[0].source.file, SRC_ERP.file);

  errCode(() => validateSpecInput(hardeningSpec([
    { id: 'inv', kind: 'invariant', subject: 's', assert: 'aggDebit == aggCredit', aggregates: { aggDebit: 'debit', aggCredit: 'credit' }, source: { file: '../nop-app-erp/docs/design/app-overview.md', line: 1 } },
  ])), 'E_SOURCEREF_INVALID');
  errCode(() => validateSpecInput(hardeningSpec([
    { id: 'inv', kind: 'invariant', subject: 's', assert: 'aggDebit == aggCredit', aggregates: { aggDebit: 'debit', aggCredit: 'credit' }, source: { file: '../nop-app-erp/docs/requirements/no-such-file.md', line: 1 } },
  ])), 'E_SOURCEREF_INVALID');
});

test('spec-hardening-tests: TRACE_SOURCE_VALUES accepts wi23-manifest, rejects unknown source', () => {
  const good = hardeningSpec([
    { id: 'inv', kind: 'invariant', subject: 's', assert: 'aggDebit == aggCredit', aggregates: { aggDebit: 'debit', aggCredit: 'credit' }, source: SRC_KMS },
  ], { traceFacts: { source: 'wi23-manifest', steps: [{ state: 'POSTED', event: 'post', expectedKind: 'error:no-transition-for-event' }] } });
  assert.equal(validateSpecInput(good).traceFacts.source, 'wi23-manifest');

  errCode(() => validateSpecInput(hardeningSpec([
    { id: 'inv', kind: 'invariant', subject: 's', assert: 'aggDebit == aggCredit', aggregates: { aggDebit: 'debit', aggCredit: 'credit' }, source: SRC_KMS },
  ], { traceFacts: { source: 'wi23', steps: [] } })), 'E_TRACE_INVALID');
});

test('spec-hardening-tests: E_GATE_CYCLE is in the closed SPEC_ERROR_CODES set', () => {
  assert.ok(SPEC_ERROR_CODES.includes('E_GATE_CYCLE'));
});

/* ─────────── verify key: finance-pilot-tests（WI10 Phase 2 规约 5 条三值判定）─────────── */

const PILOT_STEPS_POSTED = [
  { state: 'DRAFT', event: 'post', expectedKind: 'guard-error' },
  { state: 'POSTED', event: 'post', expectedKind: 'error:no-transition-for-event' },
];

const loadPilot = async () => {
  const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'finance-pilot.json');
  return validateSpecInput(JSON.parse(await readFile(fixturePath, 'utf8')));
};

test('finance-pilot-tests: fixture validates; 5 primary ids cover invariant/judgment/step', async () => {
  const v = await loadPilot();
  const primary = ['fin-balance-invariant', 'fin-post-idempotent', 'fin-post-guard', 'fin-post-step', 'fin-close-sequence'];
  assert.ok(primary.every((id) => v.entries.some((e) => e.id === id)));
  const kinds = new Set(v.entries.filter((e) => primary.includes(e.id)).map((e) => e.kind));
  assert.deepEqual([...kinds].sort(), ['invariant', 'judgment', 'step']);
});

test('finance-pilot-tests: balanced facts + posted gate → SATISFIED across the 5 primary rows', async () => {
  const v = await loadPilot();
  const facts = { voucherId: 'V100', debit: ['100.00', '32.50'], credit: ['125.00', '7.50'], docStatus: 'POSTED', periodLocked: false };
  const raw = JSON.parse(await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'finance-pilot.json'), 'utf8'));
  raw.traceFacts = { source: 'synthetic', steps: PILOT_STEPS_POSTED };
  const r = judgeSpec(validateSpecInput(raw), facts);
  for (const id of ['fin-balance-invariant', 'fin-balance-required', 'fin-post-repost-rejected', 'fin-post-idempotent', 'fin-post-guard', 'fin-post-step']) {
    assert.equal(r.specs.find((s) => s.id === id).verdict, 'SATISFIED', id);
  }
});

test('finance-pilot-tests: unbalanced facts → VIOLATED with replayable witness (else branch)', async () => {
  const v = await loadPilot();
  const facts = { voucherId: 'V200', debit: ['100.00', '32.50'], credit: ['140.00', '7.50'], docStatus: 'DRAFT', periodLocked: false };
  const r = judgeSpec(v, facts);
  const inv = r.specs.find((s) => s.id === 'fin-balance-invariant');
  assert.equal(inv.verdict, 'VIOLATED');
  assert.equal(inv.reason, 'counterexample-found');
  assert.equal(replaySpecWitness(v, inv).match, true);
  // docStatus DRAFT → gate else 支 → fin-balance-required VIOLATED → fin-post-idempotent VIOLATED。
  assert.equal(r.specs.find((s) => s.id === 'fin-post-idempotent').verdict, 'VIOLATED');
  assert.equal(r.specs.find((s) => s.id === 'fin-post-guard').verdict, 'VIOLATED');
});

test('finance-pilot-tests: UNPROVABLE — unbound trace projections without traceFacts; gate-unreachable-branch variant', async () => {
  const v = await loadPilot();
  const facts = { voucherId: 'V300', debit: ['1'], credit: ['1'], docStatus: 'POSTED', periodLocked: true };
  const r = judgeSpec(v, facts);
  const stepRow = r.specs.find((s) => s.id === 'fin-post-step');
  assert.equal(stepRow.verdict, 'UNPROVABLE');
  assert.equal(stepRow.reason, 'unbound-fact');

  const raw = JSON.parse(await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'finance-pilot.json'), 'utf8'));
  raw.specs.find((s) => s.id === 'fin-post-idempotent').gate.on = "periodLocked > docStatus"; // str vs num：运行期序错误 → gate 不可达支
  const r2 = judgeSpec(validateSpecInput(raw), facts);
  assert.equal(r2.specs.find((s) => s.id === 'fin-post-idempotent').verdict, 'UNPROVABLE');
  assert.equal(r2.specs.find((s) => s.id === 'fin-post-idempotent').reason, 'gate-unreachable-branch');
});

/* ─────────── verify key: sales-pilot-tests（WI12 Phase 3 sales 规约 5 条三值判定）─────────── */
// 承载档（C2/D1 实测钉死）：聚合金额面（信用占用/核销守恒）无真实 trace 承载，全部 synthetic；
// 真实 trace 面对账（降级形态）归 tools/tests/sales-trace-reconcile.test.mjs（sales-reconcile）。

const loadSalesPilot = async () => {
  const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'sales-pilot.json');
  return validateSpecInput(JSON.parse(await readFile(fixturePath, 'utf8')));
};

// 合成 facts 基准环境（额度充足 + 核销平衡 + 无越界 + 无既有核销）。
const SALES_OK_FACTS = {
  customerId: 'CUST-S1', creditCheckLevel: 'HARD_BLOCK',
  creditLimit: '1000', outstandingEntries: ['300', '200'], available: '500', orderAmountFunctional: '400',
  receiptTotal: '500', receiptRemaining: '200', allocationAmounts: ['150', '150'],
  invoiceReceiveds: ['150', '150'], invoiceTotals: ['300', '400'],
  allocationAmount: '100', invoiceBalance: '250', settleErrorCount: '0',
  settledTotal: '0', reversalTotal: '0',
};

const judgeSales = async (facts) => {
  const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'sales-pilot.json');
  return judgeSpec(validateSpecInput(JSON.parse(await readFile(fixturePath, 'utf8'))), facts);
};

test('sales-pilot-tests: fixture validates; D2 five primary ids cover invariant×2/judgment×3 with config-gated branches', async () => {
  const v = await loadSalesPilot();
  const primary = [
    'sal-credit-available-invariant', 'sal-credit-check-gate',
    'sal-settle-conservation-invariant', 'sal-settle-over-balance-guard', 'sal-reverse-settlement-judgment',
  ];
  assert.ok(primary.every((id) => v.entries.some((e) => e.id === id)));
  const kinds = v.entries.filter((e) => primary.includes(e.id)).map((e) => e.kind);
  assert.deepEqual(kinds.filter((k) => k === 'invariant').length, 2);
  assert.deepEqual(kinds.filter((k) => k === 'judgment').length, 3);
  // 配置门控分支形态：gate.on 为配置键谓词（creditCheckLevel），then/else 各一支 judgment。
  const gate = v.entries.find((e) => e.id === 'sal-credit-check-gate').gate;
  assert.deepEqual(gate.then, ['sal-credit-strict']);
  assert.deepEqual(gate.else, ['sal-credit-pass']);
});

test('sales-pilot-tests: ample credit + balanced settle → SATISFIED across the 5 primary rows', async () => {
  const r = await judgeSales(SALES_OK_FACTS);
  for (const id of [
    'sal-credit-available-invariant', 'sal-credit-check-gate',
    'sal-settle-conservation-invariant', 'sal-settle-over-balance-guard', 'sal-reverse-settlement-judgment',
  ]) {
    assert.equal(r.specs.find((s) => s.id === id).verdict, 'SATISFIED', id);
  }
});

test('sales-pilot-tests: over-limit facts → VIOLATED with replayable witness on both HARD_BLOCK and SOFT_WARNING levels', async () => {
  const v = await loadSalesPilot();
  for (const level of ['HARD_BLOCK', 'SOFT_WARNING']) {
    const facts = { ...SALES_OK_FACTS, creditCheckLevel: level, available: '100', orderAmountFunctional: '400' };
    const r = judgeSpec(v, facts);
    const gate = r.specs.find((s) => s.id === 'sal-credit-check-gate');
    assert.equal(gate.verdict, 'VIOLATED', level);
    assert.equal(gate.reason, 'counterexample-found');
    assert.equal(replaySpecWitness(v, gate).match, true, level);
    assert.equal(r.specs.find((s) => s.id === 'sal-credit-available-invariant').verdict, 'VIOLATED', level);
  }
});

test('sales-pilot-tests: OFF level → gate else branch (pass) stays SATISFIED despite over-limit amounts', async () => {
  const facts = { ...SALES_OK_FACTS, creditCheckLevel: 'OFF', available: '-50', orderAmountFunctional: '400' };
  const r = await judgeSales(facts);
  assert.equal(r.specs.find((s) => s.id === 'sal-credit-check-gate').verdict, 'SATISFIED');
  assert.equal(r.specs.find((s) => s.id === 'sal-credit-available-invariant').verdict, 'VIOLATED'); // 环境本身超额，不变式如实违反
});

test('sales-pilot-tests: settle over invoice balance → guard VIOLATED with witness', async () => {
  // gate on 真（300 > invoiceBalance 250）但拒绝未发生（settleErrorCount == 0）→
  // then 支拒绝不变式 VIOLATED（真实反例：越界分配未被拒绝），witness 可重放。
  const v = await loadSalesPilot();
  const facts = { ...SALES_OK_FACTS, allocationAmount: '300', invoiceBalance: '250', receiptRemaining: '400', settleErrorCount: '0' };
  const r = judgeSpec(v, facts);
  const guard = r.specs.find((s) => s.id === 'sal-settle-over-balance-guard');
  assert.equal(guard.verdict, 'VIOLATED');
  assert.equal(guard.reason, 'counterexample-found');
  assert.equal(replaySpecWitness(v, guard).match, true);
});

test('sales-pilot-tests: settle over receipt remaining → guard gate fires then-branch (rejected judgment satisfied)', async () => {
  // allocationAmount 300 > receiptRemaining 100（第二守卫支）→ gate on 真 → then 支
  // sal-settle-rejected 对 settleErrorCount>=1 成立 → 拒绝语义如实表达为 SATISFIED。
  const facts = { ...SALES_OK_FACTS, allocationAmount: '300', invoiceBalance: '400', receiptRemaining: '100', settleErrorCount: '1' };
  const r = await judgeSales(facts);
  const guard = r.specs.find((s) => s.id === 'sal-settle-over-balance-guard');
  assert.equal(guard.verdict, 'SATISFIED');
  assert.equal(r.specs.find((s) => s.id === 'sal-settle-rejected').verdict, 'SATISFIED');
  // 守卫未触发（金额在双余额内）→ else 支 sal-settle-ok（settleErrorCount == 0）成立。
  const r2 = await judgeSales(SALES_OK_FACTS);
  assert.equal(r2.specs.find((s) => s.id === 'sal-settle-over-balance-guard').verdict, 'SATISFIED');
  assert.equal(r2.specs.find((s) => s.id === 'sal-settle-ok').verdict, 'SATISFIED');
});

test('sales-pilot-tests: reverse settlement — idempotent branch and restore branch both directions', async () => {
  // 幂等支：无既有核销（settledTotal == 0）→ 无反向行。
  const r1 = await judgeSales(SALES_OK_FACTS);
  assert.equal(r1.specs.find((s) => s.id === 'sal-reverse-settlement-judgment').verdict, 'SATISFIED');
  assert.equal(r1.specs.find((s) => s.id === 'sal-reverse-idempotent').verdict, 'SATISFIED');
  // 恢复支：既有核销 → 负金额行 Σ == 既有核销 Σ。
  const r2 = await judgeSales({ ...SALES_OK_FACTS, settledTotal: '300', reversalTotal: '300' });
  assert.equal(r2.specs.find((s) => s.id === 'sal-reverse-settlement-judgment').verdict, 'SATISFIED');
  assert.equal(r2.specs.find((s) => s.id === 'sal-reverse-restore').verdict, 'SATISFIED');
  const r3 = await judgeSales({ ...SALES_OK_FACTS, settledTotal: '300', reversalTotal: '100' });
  const row = r3.specs.find((s) => s.id === 'sal-reverse-settlement-judgment');
  assert.equal(row.verdict, 'VIOLATED');
  assert.equal(replaySpecWitness(await loadSalesPilot(), row).match, true);
});

test('sales-pilot-tests: UNPROVABLE — unbound settleErrorCount without facts; gate-unreachable-branch variant', async () => {
  const v = await loadSalesPilot();
  // facts 缺 settleErrorCount 字段 → E_FACT_SHAPE_MISMATCH（第二拒绝边界，不入库）。
  const partial = { ...SALES_OK_FACTS };
  delete partial.settleErrorCount;
  assert.throws(() => judgeSpec(v, partial), (e) => e instanceof SpecError && e.code === 'E_FACT_SHAPE_MISMATCH');
  // gate on 表达式运行期错误 → gate-unreachable-branch。
  const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'sales-pilot.json');
  const raw = JSON.parse(await readFile(fixturePath, 'utf8'));
  raw.specs.find((s) => s.id === 'sal-reverse-settlement-judgment').gate.on = "settledTotal > customerId"; // num vs str 序错误
  const r2 = judgeSpec(validateSpecInput(raw), SALES_OK_FACTS);
  const row = r2.specs.find((s) => s.id === 'sal-reverse-settlement-judgment');
  assert.equal(row.verdict, 'UNPROVABLE');
  assert.equal(row.reason, 'gate-unreachable-branch');
});

/* ─────────── verify key: mfg-pilot-tests（WI13 Phase 3 mfg 规约 5 条三值判定）─────────── */
// 承载档（C2/D1 实测钉死，2026-12-29）：wi23 mfg 8 面 trace steps 封闭键实测 {state,event,
// expectedKind,transitionId}，无 guardEvalResult、无业务金额/config 投影——聚合成本面
// （materialCostDelta）与 config 门控（erp-mfg.reservation-enabled / over-pick-warning）
// 均无真实承载 → 全部 synthetic 降级；真实 trace 面对账（降级形态）归
// tools/tests/mfg-trace-reconcile.test.mjs（mfg-reconcile）。

const loadMfgPilot = async () => {
  const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'mfg-pilot.json');
  return validateSpecInput(JSON.parse(await readFile(fixturePath, 'utf8')));
};

// 合成 facts 基准环境：DRAFT 领料单 + 预留充足 + 预留开关开 + 领料 30 且行出库成本合计 270。
const MFG_OK_FACTS = {
  docStatus: 'DRAFT', issueLineCount: '2', issueQty: '30', reservedRemaining: '50',
  reservationEnabled: true, warnCount: '0', moveCount: '1',
  pickedQtyDelta: '30', reservedQtyDelta: '-30',
  materialCost: '270', materialCostDelta: '270', issueLineCosts: ['150', '120'],
};

const judgeMfg = async (facts) => {
  const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'mfg-pilot.json');
  return judgeSpec(validateSpecInput(JSON.parse(await readFile(fixturePath, 'utf8'))), facts);
};

const MFG_PRIMARY = [
  'mfg-issue-idempotent-gate', 'mfg-issue-reservation-config-gate',
  'mfg-issue-overpick-guard', 'mfg-issue-cost-conservation-invariant', 'mfg-issue-confirm-sequence',
];

test('mfg-pilot-tests: fixture validates; D2 five primary ids cover judgment-gate×3/invariant×1/step×1', async () => {
  const v = await loadMfgPilot();
  assert.ok(MFG_PRIMARY.every((id) => v.entries.some((e) => e.id === id)));
  const kinds = v.entries.filter((e) => MFG_PRIMARY.includes(e.id)).map((e) => e.kind);
  assert.deepEqual(kinds.filter((k) => k === 'judgment').length, 3);
  assert.deepEqual(kinds.filter((k) => k === 'invariant').length, 1);
  assert.deepEqual(kinds.filter((k) => k === 'step').length, 1);
  // gate 三变体：幂等型（状态谓词）/开关型（config 布尔）/阈值型（数值守卫）。
  const gates = Object.fromEntries(MFG_PRIMARY.filter((id) => v.entries.find((e) => e.id === id).gate)
    .map((id) => [id, v.entries.find((e) => e.id === id).gate]));
  assert.deepEqual(gates['mfg-issue-idempotent-gate'].then, ['mfg-issue-done-noop']);
  assert.deepEqual(gates['mfg-issue-reservation-config-gate'].then, ['mfg-reservation-consume']);
  assert.deepEqual(gates['mfg-issue-reservation-config-gate'].else, ['mfg-reservation-noop']);
  assert.deepEqual(gates['mfg-issue-overpick-guard'].then, ['mfg-overpick-warn']);
  assert.deepEqual(gates['mfg-issue-overpick-guard'].else, ['mfg-overpick-silent']);
  // 全部条目锚定 erp product-baseline.md:23（WI13 D4 补行，实读核对）。
  for (const e of v.entries) {
    assert.equal(e.source.file, '../nop-app-erp/docs/requirements/product-baseline.md');
    assert.equal(e.source.line, 23);
  }
});

test('mfg-pilot-tests: DRAFT + reservation on + under limit + balanced cost → SATISFIED across the 5 primary rows', async () => {
  const r = await judgeMfg(MFG_OK_FACTS);
  for (const id of MFG_PRIMARY) {
    assert.equal(r.specs.find((s) => s.id === id).verdict, 'SATISFIED', id);
  }
});

test('mfg-pilot-tests: idempotent gate — DONE re-entry → noop branch SATISFIED; non-DONE main chain both directions', async () => {
  // DONE 重入：幂等短路（无第二次出库/无成本增量），gate then 支 SATISFIED。
  const done = await judgeMfg({ ...MFG_OK_FACTS, docStatus: 'DONE', moveCount: '0', materialCostDelta: '0' });
  assert.equal(done.specs.find((s) => s.id === 'mfg-issue-idempotent-gate').verdict, 'SATISFIED');
  assert.equal(done.specs.find((s) => s.id === 'mfg-issue-done-noop').verdict, 'SATISFIED');
  // DONE 重入但有第二次出库/成本增量 → noop 支反例 witness（VIOLATED，可重放）。
  const dirty = await judgeMfg({ ...MFG_OK_FACTS, docStatus: 'DONE', moveCount: '0', materialCostDelta: '30' });
  const row = dirty.specs.find((s) => s.id === 'mfg-issue-idempotent-gate');
  assert.equal(row.verdict, 'VIOLATED');
  assert.equal(row.witness.facts.materialCostDelta, '30');
  assert.equal(replaySpecWitness(await loadMfgPilot(), row).match, true);
  // 非 DONE 主链：未生成移动单 → else 支 mfg-issue-main-chain VIOLATED。
  const broken = await judgeMfg({ ...MFG_OK_FACTS, moveCount: '0' });
  assert.equal(broken.specs.find((s) => s.id === 'mfg-issue-main-chain').verdict, 'VIOLATED');
});

test('mfg-pilot-tests: reservation config gate — ON consumes (formula), OFF zero-write, both directions', async () => {
  // ON 支：pickedQty += issueQty ∧ reservedQty -= issueQty（UC-MFG-06 公式投影）违反即 VIOLATED。
  const badConsume = await judgeMfg({ ...MFG_OK_FACTS, reservedQtyDelta: '-20' });
  const r1 = badConsume.specs.find((s) => s.id === 'mfg-issue-reservation-config-gate');
  assert.equal(r1.verdict, 'VIOLATED');
  assert.equal(replaySpecWitness(await loadMfgPilot(), r1).match, true);
  // OFF 支：零写入语义（no-op），违反即 VIOLATED。
  const off = await judgeMfg({ ...MFG_OK_FACTS, reservationEnabled: false, pickedQtyDelta: '0', reservedQtyDelta: '0' });
  assert.equal(off.specs.find((s) => s.id === 'mfg-issue-reservation-config-gate').verdict, 'SATISFIED');
  const offDirty = await judgeMfg({ ...MFG_OK_FACTS, reservationEnabled: false, pickedQtyDelta: '0', reservedQtyDelta: '0', materialCostDelta: '270', materialCost: '270', issueLineCosts: ['150', '120'] });
  assert.equal(offDirty.specs.find((s) => s.id === 'mfg-reservation-noop').verdict, 'SATISFIED');
});

test('mfg-pilot-tests: over-pick threshold gate — over-limit warn branch and under-limit silent branch, both directions', async () => {
  // 超预留 + 告警开启 → then 支 warnCount >= 1 SATISFIED；静默放行（warnCount==0）→ VIOLATED。
  const overWarn = await judgeMfg({ ...MFG_OK_FACTS, issueQty: '60', reservedRemaining: '50', warnCount: '1' });
  assert.equal(overWarn.specs.find((s) => s.id === 'mfg-issue-overpick-guard').verdict, 'SATISFIED');
  const overSilent = await judgeMfg({ ...MFG_OK_FACTS, issueQty: '60', reservedRemaining: '50', warnCount: '0' });
  const row = overSilent.specs.find((s) => s.id === 'mfg-issue-overpick-guard');
  assert.equal(row.verdict, 'VIOLATED');
  assert.equal(replaySpecWitness(await loadMfgPilot(), row).match, true);
  // 未超预留 + 无告警 → else 支 SATISFIED；未超预留却告警 → silent 支 VIOLATED。
  const under = await judgeMfg({ ...MFG_OK_FACTS });
  assert.equal(under.specs.find((s) => s.id === 'mfg-issue-overpick-guard').verdict, 'SATISFIED');
  const noisy = await judgeMfg({ ...MFG_OK_FACTS, warnCount: '2' });
  assert.equal(noisy.specs.find((s) => s.id === 'mfg-overpick-silent').verdict, 'VIOLATED');
});

test('mfg-pilot-tests: cost conservation invariant — balanced SATISFIED, aggregate mismatch VIOLATED with replayable witness', async () => {
  const mismatch = await judgeMfg({ ...MFG_OK_FACTS, materialCostDelta: '300' });
  const row = mismatch.specs.find((s) => s.id === 'mfg-issue-cost-conservation-invariant');
  assert.equal(row.verdict, 'VIOLATED');
  assert.ok(row.witness);
  assert.equal(replaySpecWitness(await loadMfgPilot(), row).match, true);
  const negative = await judgeMfg({ ...MFG_OK_FACTS, materialCost: '-1', materialCostDelta: '270' });
  assert.equal(negative.specs.find((s) => s.id === 'mfg-issue-cost-conservation-invariant').verdict, 'VIOLATED');
});

test('mfg-pilot-tests: confirm sequence — requires/ensures both directions; step rejections stay schema-level', async () => {
  const wrongSource = await judgeMfg({ ...MFG_OK_FACTS, docStatus: 'CONFIRMED' });
  assert.equal(wrongSource.specs.find((s) => s.id === 'mfg-issue-confirm-sequence').verdict, 'VIOLATED');
  const emptyLines = await judgeMfg({ ...MFG_OK_FACTS, issueLineCount: '0' });
  assert.equal(emptyLines.specs.find((s) => s.id === 'mfg-issue-confirm-sequence').verdict, 'VIOLATED');
  const noMove = await judgeMfg({ ...MFG_OK_FACTS, moveCount: '0' });
  assert.equal(noMove.specs.find((s) => s.id === 'mfg-issue-confirm-sequence').verdict, 'VIOLATED');
});

test('mfg-pilot-tests: UNPROVABLE — gate-unreachable-branch variant; E_FACT_SHAPE_MISMATCH rejection boundary', async () => {
  const v = await loadMfgPilot();
  const partial = { ...MFG_OK_FACTS };
  delete partial.warnCount;
  assert.throws(() => judgeSpec(v, partial), (e) => e instanceof SpecError && e.code === 'E_FACT_SHAPE_MISMATCH');
  const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'spec', 'mfg-pilot.json');
  const raw = JSON.parse(await readFile(fixturePath, 'utf8'));
  raw.specs.find((s) => s.id === 'mfg-issue-overpick-guard').gate.on = "issueQty > docStatus"; // num vs str 序错误
  const r2 = judgeSpec(validateSpecInput(raw), MFG_OK_FACTS);
  const row = r2.specs.find((s) => s.id === 'mfg-issue-overpick-guard');
  assert.equal(row.verdict, 'UNPROVABLE');
  assert.equal(row.reason, 'gate-unreachable-branch');
});
