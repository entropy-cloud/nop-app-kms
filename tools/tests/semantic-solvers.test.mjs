import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { canonicalJson, sha256 } from '../semantic-core/lexer.mjs';
import { validateInput } from '../semantic-core/validate.mjs';
import {
  VERDICTS, REASONS, ENGINES, VERDICT_REPORT_SCHEMA, VERDICT_REPORT_KEYS,
  VERDICT_ROW_KEYS, VERDICT_SUMMARY_KEYS, WITNESS_KEYS, VerdictError,
  rat, ratAdd, ratSub, ratMul, ratDiv, ratMod, ratKey,
  makeVerdict, makeWitness, replayWitness, solve, serializeVerdictReport,
} from '../semantic-core/verdict.mjs';
import { projectToDatalog, stratifiedClosure } from '../semantic-core/engines/datalog.mjs';
import { dpll } from '../semantic-core/engines/sat.mjs';
import { projectLifecycleToXdsl } from '../semantic-core/engines/fsm.mjs';
import { normalizeModel, step } from '../fsm-lib/semantics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const FIXTURE = path.join(REPO, 'tools/tests/fixtures/semantic-core/solvers.json');
const CLI = path.join(REPO, 'tools/semantic-core/cli.mjs');
const TMP = path.join(REPO, '_tmp/wi4-tests');

const input = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const validation = validateInput(input);
const constraints = validation.constraints;
const byId = new Map(constraints.map((c) => [c.id, c]));
const row = (id) => byId.get(id);

function subset(ids) {
  return constraints.filter((c) => ids.includes(c.id));
}
function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: REPO });
}
function assertVerdictReport(report, engine, expectedTotal = constraints.length) {
  for (const k of Object.keys(report)) assert.ok(VERDICT_REPORT_KEYS.includes(k), `closed-key violation: ${k}`);
  const keyOrder = VERDICT_REPORT_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(report, k));
  assert.deepEqual(Object.keys(report), keyOrder);
  void VERDICT_REPORT_KEYS;
  assert.equal(report.schema, VERDICT_REPORT_SCHEMA);
  assert.equal(report.engine, engine);
  assert.equal(report.runId, `svr-${sha256(canonicalJson(input)).slice(0, 16)}`);
  assert.ok(VERDICTS.includes(report.verdict));
  assert.doesNotMatch(serializeVerdictReport(report), /\d{4}-\d{2}-\d{2}T|timestamp|createdAt|generatedAt/);
  assert.deepEqual(Object.keys(report.summary), VERDICT_SUMMARY_KEYS);
  assert.equal(report.summary.total, report.constraints.length);
  assert.equal(report.constraints.length, expectedTotal);
  assert.equal(report.summary.proved + report.summary.violated + report.summary.unprovable + report.summary.skipped, expectedTotal);
  assert.equal(report.summary.witnessCount, report.constraints.filter((c) => c.verdict === 'violated').length);
  const ids = report.constraints.map((c) => c.id);
  assert.deepEqual(ids, [...ids].sort());
  for (const c of report.constraints) {
    for (const k of Object.keys(c)) assert.ok(VERDICT_ROW_KEYS.includes(k), `closed-key violation: ${k}`);
    assert.ok(VERDICTS.includes(c.verdict));
    if (c.verdict === 'violated') {
      assert.ok(c.witness, `${c.id} violated without witness`);
      assert.deepEqual(Object.keys(c.witness), WITNESS_KEYS.filter((k) => k !== 'trace' || c.witness.trace !== undefined));
      assert.equal(replayWitness(c.witness, { input, constraints }), true);
    } else {
      assert.equal(c.witness, undefined, `${c.id} ${c.verdict} carries forbidden witness`);
    }
    if (c.verdict === 'unprovable' || c.verdict === 'skipped') {
      assert.ok(REASONS.includes(c.reason), `${c.id} missing closed reason`);
    }
  }
  if (report.verdict === 'violated') {
    assert.equal(replayWitness(report.witness, { input, constraints }), true);
  }
  return report;
}

test('closed four-value verdict and closed reason constructors', () => {
  assert.deepEqual([...VERDICTS], ['proved', 'violated', 'unprovable', 'skipped']);
  assert.deepEqual([...ENGINES], ['enum', 'sat', 'datalog', 'arith', 'interval', 'fsm']);
  const w = makeWitness({ engine: 'enum', constraintId: 'DOM-NEG', exprHash: row('DOM-NEG').exprHash, model: { region: '"Region.west"' } });
  const proved = makeVerdict('enum', 'proved', { approx: 'exact', assumptions: ['closed finite domain'] });
  assert.equal(proved.approx, 'exact');
  assert.equal(proved.witness, undefined);
  assert.throws(() => makeVerdict('enum', 'proved', { approx: 'exact', assumptions: ['a'], witness: w }), /must not carry/);
  assert.throws(() => makeVerdict('enum', 'proved', { approx: 'exact' }), /assumptions/);
  assert.throws(() => makeVerdict('enum', 'violated', { witness: w, approx: 'exact' }), /approx=exact requires non-empty assumptions/);
  const violated = makeVerdict('enum', 'violated', { witness: w, approx: 'exact', assumptions: ['a'], replayContext: { input, constraints } });
  assert.equal(violated.witness, w);
  assert.throws(() => makeVerdict('enum', 'violated', { reason: 'bound-exceeded', witness: w }), /forbids reason/);
  assert.throws(() => makeVerdict('enum', 'violated', {}), /requires a witness/);
  assert.equal(makeVerdict('enum', 'unprovable', { reason: 'bound-exceeded' }).reason, 'bound-exceeded');
  assert.equal(makeVerdict('enum', 'skipped', { reason: 'non-projectable' }).reason, 'non-projectable');
  assert.throws(() => makeVerdict('enum', 'unprovable', { reason: 'made-up' }), VerdictError);
  assert.throws(() => makeVerdict('enum', 'unprovable', { reason: 'bound-exceeded', witness: w }), /must not carry witness/);
  assert.throws(() => makeVerdict('enum', 'skipped', { reason: 'non-projectable', approx: 'exact' }), /must not carry witness/);
  for (const r of REASONS) assert.equal(makeVerdict('enum', 'unprovable', { reason: r }).reason, r);
});

test('independent witness replay self-check fails loud on tampered witnesses', () => {
  const report = solve('enum', { input, constraints });
  const witness = report.witness;
  assert.ok(witness);
  assert.equal(replayWitness(witness, { input, constraints }), true);

  const tamperedModel = {}; // 去掉全部字段赋值后无法复核任何违例
  assert.throws(() => replayWitness({ ...witness, model: tamperedModel }, { input, constraints }), /without any violated constraint/);
  assert.throws(() => makeVerdict('enum', 'violated', {
    witness: { ...witness, model: tamperedModel }, approx: 'exact', assumptions: ['closed'],
    replayContext: { input, constraints },
  }), VerdictError);

  assert.throws(() => replayWitness({ ...witness, exprHash: '0'.repeat(64) }, { input, constraints }), /unknown constraint/);
  assert.throws(() => replayWitness({ ...witness, constraintId: 'DOM-POS' }, { input, constraints }), /unknown constraint/);
  assert.throws(() => replayWitness({ ...witness, engine: 'fsm' }, { input, constraints }), /lacks xdslData/);
  assert.throws(() => replayWitness({ ...witness, model: { unknownField: '"1"' } }, { input, constraints }), /undeclared field/);
});

test('exact BigInt rational arithmetic handles int/decimal without floating point', () => {
  assert.equal(ratKey(ratAdd(rat(1n, 3n), rat(1n, 6n))), '1/2');
  assert.equal(ratKey(ratSub(rat(1n, 10n), rat(3n, 10n))), '-1/5');
  assert.equal(ratKey(ratMul(rat(2n, 5n), rat(3n, 4n))), '3/10');
  assert.equal(ratKey(ratDiv(rat(3n, 4n), rat(9n, 8n))), '2/3');
  assert.equal(ratKey(ratMod(rat(7n, 2n), rat(2n))), '3/2');
  assert.throws(() => ratDiv(rat(1n), rat(0n)), /division by zero/);
});

test('enum engine: finite enumeration, positive, negative with replayable witness, explicit bound', () => {
  const ok = solve('enum', { input, constraints: subset(['DOM-POS', 'INV-TAUT']) });
  assert.equal(ok.verdict, 'proved');
  assert.equal(ok.summary.proved, 2);
  assertVerdictReport(ok, 'enum', 2);

  const neg = solve('enum', { input, constraints: subset(['INV-FALSE']) });
  assert.equal(neg.verdict, 'violated');
  assert.equal(neg.summary.violated, 1);
  assert.ok(neg.witness.model.amount !== undefined);
  assertVerdictReport(neg, 'enum', 1);

  const bound = solve('enum', { input, constraints: subset(['DOM-POS']), options: { maxModels: 1 } });
  assert.equal(bound.verdict, 'unprovable');
  assert.equal(bound.reason, 'bound-exceeded');
  assert.equal(bound.summary.boundExceeded, 1);
  assertVerdictReport(bound, 'enum', 1);
});

test('sat engine: pure JS DPLL, positive, negative, clause/decision bounds', () => {
  // 单元传播 + 冲突子句
  assert.equal(dpll([[1], [-1, 2], [-2]], 2), null);
  assert.ok(dpll([[1, 2], [-1, 2]], 2).has(2));

  const ok = solve('sat', { input, constraints: subset(['DOM-POS', 'INV-TAUT']) });
  assert.equal(ok.verdict, 'proved');
  assertVerdictReport(ok, 'sat', 2);

  const neg = solve('sat', { input, constraints: subset(['DOM-NEG']) });
  assert.equal(neg.verdict, 'violated');
  assertVerdictReport(neg, 'sat', 1);

  const clauseBound = solve('sat', { input, constraints: subset(['DOM-POS']), options: { maxClauses: 1 } });
  assert.equal(clauseBound.verdict, 'unprovable');
  assert.equal(clauseBound.reason, 'clause-bound-exceeded');
  assertVerdictReport(clauseBound, 'sat', 1);

  // maxDecisions=0 强制任何分支决策即 fail-loud 转成有界不可判定。
  const decisionBound = solve('sat', { input, constraints: subset(['DOM-NEG']), options: { maxDecisions: 0 } });
  assert.equal(decisionBound.verdict, 'unprovable');
  assert.equal(decisionBound.reason, 'bound-exceeded');
  assertVerdictReport(decisionBound, 'sat', 1);
});

test('datalog engine: deterministic projection, stratified closure, positive/negative/bound/skipped', () => {
  const p1 = projectToDatalog(input, constraints);
  const p2 = projectToDatalog(input, constraints);
  assert.equal(canonicalJson(p1), canonicalJson(p2));
  assert.ok(p1.facts.some((f) => f === 'required(target)' || f.includes('mapping(')));
  assert.ok(p1.strata.length === 2);
  assert.ok(p1.rules.includes('allowed_target(X,Y) :- mapping(X,Y)'));
  assert.ok(p1.skipped.some(([id]) => id === 'INV-TAUT'));
  const closure = stratifiedClosure(p1, { status: '"OrderStatus.draft"', region: '"Region.east"' }, input, subset(['DOM-POS', 'INCL-POS']));
  assert.equal(closure.converged, true);
  assert.ok(closure.facts.has('allowed_target("OrderStatus.draft","Region.east")'));

  const ok = solve('datalog', { input, constraints: subset(['DOM-POS']) });
  assert.equal(ok.verdict, 'proved');
  assertVerdictReport(ok, 'datalog', 1);

  const neg = solve('datalog', { input, constraints: subset(['DOM-NEG']) });
  assert.equal(neg.verdict, 'violated');
  assertVerdictReport(neg, 'datalog', 1);

  const bound = solve('datalog', { input, constraints: subset(['DOM-POS']), options: { maxModels: 1 } });
  assert.equal(bound.verdict, 'unprovable');
  assert.equal(bound.reason, 'bound-exceeded');
  assertVerdictReport(bound, 'datalog', 1);

  const iterBound = solve('datalog', { input, constraints: subset(['DOM-POS']), options: { maxIterations: 1 } });
  assert.equal(iterBound.verdict, 'unprovable');
  assert.equal(iterBound.reason, 'iteration-bound-exceeded');

  const skipped = solve('datalog', { input, constraints: subset(['INV-TAUT']) });
  assert.equal(skipped.verdict, 'skipped');
  assert.equal(skipped.reason, 'non-projectable');
  assertVerdictReport(skipped, 'datalog', 1);
});

test('arith engine: BigInt rationals + bounded search, NEVER proved', () => {
  for (const options of [{}, { maxModels: 64 }, { maxModels: 1 }, { maxValuesPerField: 4 }]) {
    const report = solve('arith', { input, constraints, options });
    assert.equal(report.summary.proved, 0, 'arith must never output proved');
    assert.notEqual(report.verdict, 'proved');
    assertVerdictReport(report, 'arith');
  }
  const neg = solve('arith', { input, constraints: subset(['INV-FALSE']) });
  assert.equal(neg.verdict, 'violated');
  assert.equal(neg.summary.violated, 1);
  const bound = solve('arith', { input, constraints: subset(['INV-FALSE']), options: { maxModels: 1 } });
  assert.equal(bound.verdict, 'unprovable');
  assert.equal(bound.reason, 'bound-exceeded');
});

test('interval engine: conservative outer approximation, NEVER proved', () => {
  for (const options of [{}, { maxIntervalWidth: 1n }]) {
    const report = solve('interval', { input, constraints, options });
    assert.equal(report.summary.proved, 0, 'interval must never output proved');
    assert.notEqual(report.verdict, 'proved');
    assertVerdictReport(report, 'interval');
  }
  const neg = solve('interval', { input, constraints: subset(['INV-FALSE']) });
  assert.equal(neg.verdict, 'violated');
  assert.equal(neg.summary.violated, 1);
  const approxOnly = solve('interval', { input, constraints: subset(['DOM-POS']) });
  assert.equal(approxOnly.verdict, 'unprovable');
  assert.equal(approxOnly.reason, 'approx-only');
  const bound = solve('interval', { input, constraints: subset(['DOM-POS']), options: { maxIntervalWidth: 1n } });
  assert.equal(bound.verdict, 'unprovable');
  assert.equal(bound.reason, 'bound-exceeded');
});

test('fsm engine: delegates to fsm-lib/semantics step(), skipped on non-projectable, replayable negative witness', () => {
  const ok = solve('fsm', { input, constraints });
  assert.equal(ok.summary.proved, 1);
  assert.equal(row('LIFE-POS').id, ok.constraints.find((c) => c.verdict === 'proved').id);
  assert.ok(ok.constraints.filter((c) => c.verdict === 'skipped').every((c) => c.reason === 'non-projectable'));
  assertVerdictReport(ok, 'fsm');

  const none = solve('fsm', { input, constraints: [] });
  assert.equal(none.verdict, 'skipped');
  assert.equal(none.reason, 'no-projectable-input');
  assert.equal(none.summary.total, 0);
  const nonProjectable = solve('fsm', { input, constraints: subset(['DOM-POS']) });
  assert.equal(nonProjectable.verdict, 'skipped');
  assert.equal(nonProjectable.reason, 'non-projectable');

  // 受控投影与 step() 直接对账
  const life = row('LIFE-POS');
  const xdslData = projectLifecycleToXdsl(JSON.parse(life.canonicalIR));
  const stepResult = step(normalizeModel(xdslData), 'OrderStatus.draft', 'submit', {});
  assert.equal(stepResult.kind, 'transition');
  assert.equal(stepResult.to, 'OrderStatus.approved');

  // 独立重放器对伪 witness 必须 fail-loud
  // 受控伪反例：删除迁移使 claim 无法兑现 → step() 返回 error:no-transition-for-event，
  // 独立重放器接受该可复核反例；篡改 trace 则 fail-loud。
  const badXdsl = JSON.parse(JSON.stringify(xdslData));
  badXdsl.state['OrderStatus.draft'].transition[0].event = 'other-event';
  const badResult = step(normalizeModel(badXdsl), 'OrderStatus.draft', 'submit', {});
  const witness = makeWitness({
    engine: 'fsm', constraintId: life.id, exprHash: life.exprHash,
    model: { stateValue: 'OrderStatus.draft', event: 'submit', expectedTo: 'OrderStatus.approved', xdslData: badXdsl },
    trace: [badResult],
  });
  assert.equal(replayWitness(witness, { input, constraints }), true);
  assert.throws(() => replayWitness({ ...witness, trace: [{ kind: 'ignored', from: 'OrderStatus.draft' }] }, { input, constraints }), /does not replay/);
  assert.throws(() => replayWitness({ ...witness, model: { ...witness.model, event: 'other' } }, { input, constraints }), /does not match lifecycle-claim/);
});

test('semantic-verdict-v1 report is closed, timestamp-free, deterministic and sorted', () => {
  const a = solve('enum', { input, constraints });
  const b = solve('enum', { input, constraints });
  assert.equal(serializeVerdictReport(a), serializeVerdictReport(b));
  for (const engine of ENGINES) assertVerdictReport(solve(engine, { input, constraints }), engine);
  const shuffled = JSON.parse(JSON.stringify(input));
  shuffled.constraints = [...shuffled.constraints].reverse();
  const shuffledValidation = validateInput(shuffled);
  assert.equal(solve('enum', { input: shuffled, constraints: shuffledValidation.constraints }).runId,
    `svr-${sha256(canonicalJson(shuffled)).slice(0, 16)}`);
});

test('CLI prove exit semantics, --strict, analyzed/ write protection, assembly-input refusal', () => {
  fs.mkdirSync(TMP, { recursive: true });
  const out = path.join(TMP, 'prove.json');
  const ok = runCli(['prove', '--engine', 'enum', '--input', FIXTURE, '--out', out]);
  assert.equal(ok.status, 0, ok.stderr);
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(serializeVerdictReport(report), fs.readFileSync(out, 'utf8'));
  assert.match(ok.stdout, /semantic-verdict-v1 svr-[0-9a-f]{16} engine=enum verdict=/);

  const strictViolated = runCli(['prove', '--engine', 'enum', '--input', FIXTURE, '--strict', '--out', out]);
  assert.equal(strictViolated.status, 1);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).verdict, 'violated');

  const strictProved = runCli(['prove', '--engine', 'fsm', '--input', FIXTURE, '--strict', '--out', out]);
  assert.equal(strictProved.status, 1); // fsm aggregate is skipped(non-projectable) on non-lifecycle rows
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).verdict, 'skipped');

  const stdoutMode = runCli(['prove', '--engine', 'interval', '--input', FIXTURE]);
  assert.equal(stdoutMode.status, 0, stdoutMode.stderr);
  assert.equal(JSON.parse(stdoutMode.stdout).schema, 'semantic-verdict-v1');

  assert.equal(runCli(['prove', '--input', FIXTURE]).status, 2);
  assert.equal(runCli(['prove', '--engine', 'unknown', '--input', FIXTURE]).status, 2);
  assert.equal(runCli(['prove', '--engine', 'enum', '--input', path.join(TMP, 'missing.json')]).status, 2);
  assert.equal(runCli(['prove', '--engine', 'enum', '--input', FIXTURE, '--unknown']).status, 2);
  const protectedOut = runCli(['prove', '--engine', 'enum', '--input', FIXTURE, '--out', 'analyzed/wi4-probe.json']);
  assert.equal(protectedOut.status, 2);
  assert.match(protectedOut.stderr, /E_OUT_PROTECTED/);
  assert.equal(fs.existsSync(path.join(REPO, 'analyzed/wi4-probe.json')), false);

  // semantic-input-v1 不是 semantic-assembly-input-v1：WI5 三子命令须 fail-loud 拒绝，不写报告。
  for (const cmd of ['assemble', 'coverage', 'analyze-change']) {
    const res = runCli([cmd, '--input', FIXTURE]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /E_SCHEMA|schema/);
  }
});
