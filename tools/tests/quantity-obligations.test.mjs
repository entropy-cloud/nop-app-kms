import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../semantic-core/lexer.mjs';
import {
  APPROX, CERTIFICATE_KEYS, INPUT_SCHEMA, KINDS, POLARITY, REASONS, REPORT_KEYS,
  ROW_KEYS, SUMMARY_KEYS, VERDICTS, WITNESS_KEYS, gateDecision, isProtectedOut,
  judge, main, replayWitness, validateInput,
} from '../quantity-obligations.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOOL = path.join(ROOT, 'tools/quantity-obligations.mjs');
const FIX = path.join(ROOT, 'tools/tests/fixtures/quantity-obligations');
const load = (name) => JSON.parse(fs.readFileSync(path.join(FIX, `${name}.json`), 'utf8'));
const cli = (args) => spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: 'utf8' });

function assertClosedReport(report, input) {
  assert.deepEqual(Object.keys(report).sort(), [...REPORT_KEYS].sort());
  assert.equal(report.schema, 'obligation-verdict-v1');
  assert.equal(report.runId, `qc-${sha256(canonicalJson(input)).slice(0, 16)}`);
  assert.deepEqual(Object.keys(report.summary).sort(), [...SUMMARY_KEYS].sort());
  assert.equal(report.summary.total, report.obligations.length);
  assert.equal(report.obligations.length, input.obligations.length);
  for (const r of report.obligations) {
    assert.ok(Object.keys(r).every((k) => ROW_KEYS.includes(k)));
    for (const k of ['id', 'kind', 'verdict', 'reason', 'approx', 'polarity']) {
      assert.ok(Object.prototype.hasOwnProperty.call(r, k), `missing row key ${k}`);
    }
    assert.ok(KINDS.includes(r.kind));
    assert.ok(VERDICTS.includes(r.verdict));
    assert.ok(r.reason === null || REASONS.includes(r.reason), `reason ${r.reason}`);
    assert.ok(APPROX.includes(r.approx));
    assert.ok(POLARITY.includes(r.polarity));
    if (r.verdict === 'proved') assert.equal(r.reason, null);
    else assert.ok(REASONS.includes(r.reason));
    if (r.verdict !== 'violated') assert.equal(r.witness, undefined);
    if (!(r.verdict === 'proved' && r.kind === 'quantity-conservation')) assert.equal(r.certificate, undefined);
    if (r.certificate) assert.deepEqual(Object.keys(r.certificate).sort(), [...CERTIFICATE_KEYS].sort());
    if (r.witness) {
      assert.deepEqual(Object.keys(r.witness).sort(), [...WITNESS_KEYS].sort());
      const item = input.obligations.find((i) => i.id === r.id);
      assert.equal(replayWitness(item, r.witness), true);
    }
  }
  const tally = { proved: 0, violated: 0, unprovable: 0, skipped: 0, certificateCount: 0, witnessCount: 0 };
  for (const r of report.obligations) {
    tally[r.verdict]++;
    if (r.certificate) tally.certificateCount++;
    if (r.witness) tally.witnessCount++;
  }
  assert.deepEqual(report.summary, { total: input.obligations.length, ...tally });
}

test('input closed-key and schema validation', () => {
  const valid = load('valid');
  assert.equal(validateInput(valid), valid);
  assert.throws(() => validateInput({ ...valid, extra: 1 }), /closed-key violation/);
  assert.throws(() => validateInput({ ...valid, schema: 'wrong' }), /schema must be/);
  assert.throws(() => validateInput({ schema: INPUT_SCHEMA, obligations: [{ ...valid.obligations[0], kind: 'nope' }] }), /out of closed set/);
  assert.throws(() => validateInput({ schema: INPUT_SCHEMA, obligations: [{ ...valid.obligations[0], bogus: true }] }), /closed-key violation/);
  assert.throws(() => validateInput({ schema: INPUT_SCHEMA, obligations: [valid.obligations[0], valid.obligations[0]] }), /duplicate obligation id/);
});

test('five kinds positive: all proved, quantity certificate only', () => {
  const input = load('valid');
  const report = judge(input);
  assertClosedReport(report, input);
  assert.deepEqual(report.summary, {
    total: 5, proved: 5, violated: 0, unprovable: 0, skipped: 0, certificateCount: 1, witnessCount: 0,
  });
  assert.deepEqual(report.obligations.map((r) => r.kind), input.obligations.map((i) => i.kind));
  assert.deepEqual([...new Set(report.obligations.map((r) => r.kind))].sort(), [...KINDS].sort());
  const certRow = report.obligations.find((r) => r.kind === 'quantity-conservation');
  assert.equal(certRow.verdict, 'proved');
  assert.ok(certRow.certificate);
  assert.deepEqual(certRow.certificate.multipliers, { debit: '1', credit: '1' });
  assert.equal(certRow.certificate.balance, '20');
  assert.equal(certRow.certificate.inductiveStep.length, 1);
  assert.equal(certRow.certificate.inductiveStep[0].weightedDelta, '0/1');
  assert.equal(gateDecision(report), 'pass');
});

test('five kinds negative: all five violated with independently replayable witnesses', () => {
  const input = load('invalid');
  const report = judge(input);
  assertClosedReport(report, input);
  const byId = Object.fromEntries(report.obligations.map((r) => [r.id, r]));
  assert.equal(byId['QC-01-quantity-conservation-violated'].verdict, 'violated');
  assert.equal(byId['QC-01-quantity-conservation-violated'].reason, 'counterexample-found');
  assert.equal(byId['QC-02-liveness-fairness-violated'].reason, 'liveness-failed');
  assert.equal(byId['QC-03-multi-entity-atomicity-violated'].reason, 'atomicity-broken');
  assert.equal(byId['QC-04-authorization-segregation-violated'].reason, 'segregation-violated');
  assert.equal(byId['QC-05-wf-net-soundness-violated'].reason, 'wf-net-unsound');
  assert.equal(report.summary.violated, 5);
  assert.equal(report.summary.witnessCount, 5);
  assert.equal(report.summary.certificateCount, 0);
  assert.equal(gateDecision(report), 'blocked');
});

test('BigInt rational inductive certificate verification and zero/non-inductive rejection', () => {
  const base = load('valid').obligations[0];
  const clone = (inv) => judge({ schema: INPUT_SCHEMA, obligations: [{ ...base, invariant: inv }] }).obligations[0];

  // Valid rational multipliers (non-negative, nonzero) with exact induction.
  const rational = clone({ stateKey: 'posted', multipliers: { debit: '1/2', credit: '1/2' }, balance: '10' });
  assert.equal(rational.verdict, 'proved');
  assert.deepEqual(rational.certificate.multipliers, { debit: '1/2', credit: '1/2' });

  // Zero multiplier vector rejected; negative multiplier rejected.
  const zero = clone({ stateKey: 'posted', multipliers: { debit: '0', credit: '0' }, balance: '0' });
  assert.equal(zero.verdict, 'unprovable');
  assert.equal(zero.reason, 'zero-multiplier');
  assert.equal(zero.certificate, undefined);
  const negative = clone({ stateKey: 'posted', multipliers: { debit: '-1', credit: '1' }, balance: '0' });
  assert.equal(negative.verdict, 'unprovable');
  assert.equal(negative.reason, 'zero-multiplier');

  // Non-inductive weighted delta rejected.
  const nonInductive = clone({ stateKey: 'posted', multipliers: { debit: '1', credit: '2' }, balance: '30' });
  assert.equal(nonInductive.verdict, 'unprovable');
  assert.equal(nonInductive.reason, 'non-inductive-invariant');
  assert.equal(nonInductive.certificate, undefined);

  // Initial balance mismatch rejected.
  const badBalance = clone({ stateKey: 'posted', multipliers: { debit: '1', credit: '1' }, balance: '999' });
  assert.equal(badBalance.verdict, 'unprovable');
  assert.equal(badBalance.reason, 'non-inductive-invariant');

  // Zero denominator in multiplier / quantity fails loud.
  assert.throws(() => clone({ stateKey: 'posted', multipliers: { debit: '1/0', credit: '1' }, balance: '20' }), /zero denominator|invalid rational/);
});

test('independent witness replay fails loud on tampered witnesses', () => {
  const input = load('invalid');
  const report = judge(input);
  for (const r of report.obligations.filter((x) => x.verdict === 'violated')) {
    const item = input.obligations.find((i) => i.id === r.id);
    assert.equal(replayWitness(item, r.witness), true);
    const tampered = structuredClone(r.witness);
    if (item.kind === 'quantity-conservation') tampered.details.finalState = { poisoned: '999' };
    else if (item.kind === 'liveness-fairness') tampered.details.terminalState = '__poisoned__';
    else if (item.kind === 'multi-entity-atomicity') tampered.details.interleaving = null;
    else if (item.kind === 'authorization-segregation') tampered.details.violation = null;
    else if (item.kind === 'wf-net-soundness') tampered.details.reason = 'poisoned';
    assert.throws(() => replayWitness(item, tampered), (e) => e.code === 'E_WITNESS_REPLAY');
    const badKeys = { ...r.witness, extra: 1 };
    assert.throws(() => replayWitness(item, badKeys), /closed-key violation/);
  }
});

test('empty denominator / empty domain / missing model always skipped', () => {
  const input = load('empty');
  const report = judge(input);
  assertClosedReport(report, input);
  assert.equal(report.summary.skipped, 6);
  assert.equal(report.summary.proved, 0);
  assert.equal(report.summary.witnessCount, 0);
  assert.equal(report.summary.certificateCount, 0);
  const byId = Object.fromEntries(report.obligations.map((r) => [r.id, r]));
  assert.equal(byId['QC-MISSING-quantity-model'].reason, 'missing-model');
  for (const [id, r] of Object.entries(byId)) if (id !== 'QC-MISSING-quantity-model') assert.equal(r.reason, 'empty-domain');
  assert.equal(gateDecision(report), 'pass');
});

test('determinism: identical report on repeated and reordered input, no timestamps', () => {
  const input = load('valid');
  const a = JSON.stringify(judge(input));
  const b = JSON.stringify(judge(structuredClone(input)));
  assert.equal(a, b);
  const reordered = { schema: INPUT_SCHEMA, obligations: [...input.obligations].reverse() };
  const rReport = judge(reordered);
  assert.equal(rReport.runId, `qc-${sha256(canonicalJson(reordered)).slice(0, 16)}`);
  assert.equal(JSON.stringify(rReport.obligations), JSON.stringify(judge(input).obligations));
  assert.equal(JSON.stringify(rReport.summary), JSON.stringify(judge(input).summary));
  assert.doesNotMatch(a, /generatedAt|timestamp|Date\.now/);
});

test('protected analyzed/ output refused', () => {
  assert.equal(isProtectedOut('analyzed/x.json'), true);
  assert.equal(isProtectedOut('./analyzed/wi11/out.json'), true);
  assert.equal(isProtectedOut(path.join(ROOT, 'analyzed/erp-model/out.json')), true);
  assert.equal(isProtectedOut('_tmp/wi11/out.json'), false);
  const res = cli(['--input', path.join(FIX, 'valid.json'), '--out', 'analyzed/wi11/should-not-write.json']);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /refuses protected analyzed/);
});

test('CLI exit table (2 / 1 / 0)', () => {
  const valid = path.join(FIX, 'valid.json');
  const invalid = path.join(FIX, 'invalid.json');
  const empty = path.join(FIX, 'empty.json');
  const out = path.join(ROOT, '_tmp/wi11/cli-table.json');
  const readOut = () => JSON.parse(fs.readFileSync(out, 'utf8'));

  assert.equal(cli([]).status, 2, 'usage');
  assert.equal(cli(['--input']).status, 2, 'usage missing value');
  assert.equal(cli(['--input', path.join(FIX, 'does-not-exist.json')]).status, 2, 'missing input');
  const badKeyPath = path.join(ROOT, '_tmp/wi11/bad-key.json');
  fs.mkdirSync(path.dirname(badKeyPath), { recursive: true });
  fs.writeFileSync(badKeyPath, JSON.stringify({ schema: INPUT_SCHEMA, obligations: [], extra: 1 }));
  assert.equal(cli(['--input', badKeyPath]).status, 2, 'closed-key error');

  assert.equal(cli(['--input', valid, '--out', out]).status, 0, 'valid no-strict');
  assert.equal(readOut().summary.proved, 5);
  assert.equal(cli(['--input', valid, '--strict', '--out', out]).status, 0, 'valid strict');
  assert.equal(cli(['--input', invalid, '--out', out]).status, 0, 'invalid no-strict');
  assert.equal(readOut().summary.violated, 5);
  assert.equal(cli(['--input', invalid, '--strict', '--out', out]).status, 1, 'invalid strict violated+exact');
  assert.equal(cli(['--input', empty, '--strict', '--out', out]).status, 0, 'empty strict skipped');
  assert.equal(readOut().summary.skipped, 6);

  // Non-exact violated does not block even under --strict.
  assert.equal(gateDecision({ obligations: [{ verdict: 'violated', approx: 'over' }] }), 'pass');
  assert.equal(gateDecision({ obligations: [{ verdict: 'violated', approx: 'exact' }] }), 'blocked');
});

test('in-process main returns CLI exit codes', async () => {
  assert.equal(await main(['--input', path.join(FIX, 'valid.json'), '--strict']), 0);
  assert.equal(await main(['--input', path.join(FIX, 'invalid.json'), '--strict']), 1);
  assert.equal(await main(['--input', path.join(FIX, 'empty.json'), '--strict']), 0);
  assert.equal(await main([]), 2);
});
