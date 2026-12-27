import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ERROR_CODES,
  EPISTEMIC_CLASSES,
  INPUT_SCHEMA,
  REPORT_KEYS,
  SUMMARY_KEYS,
  assertInputContract,
  assertOutPath,
  canonicalJson,
  eraseAiSelfApproval,
  isUnderAnalyzed,
  parseArgs,
  runIdFor,
  serializeGateReport,
  validateDraft,
} from '../validate-draft.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const FIXTURES = path.join(HERE, 'fixtures', 'validate-draft');
const CLI = path.join(REPO, 'tools', 'validate-draft.mjs');
const VALID_FIXTURE = path.join(FIXTURES, 'valid.json');
const FAILURES_FIXTURE = path.join(FIXTURES, 'failures.json');

const valid = JSON.parse(fs.readFileSync(VALID_FIXTURE, 'utf8'));
const failures = JSON.parse(fs.readFileSync(FAILURES_FIXTURE, 'utf8'));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function tmpInput(obj) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wi16-test-'));
  const file = path.join(dir, 'input.json');
  fs.writeFileSync(file, typeof obj === 'string' ? obj : `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  return file;
}

function codes(report) {
  return [...new Set(report.errors.map((e) => e.code))].sort();
}

test('eight error codes are closed and 1:1 with the eight detection predicates', () => {
  assert.equal(ERROR_CODES.length, 8);
  assert.deepEqual([...ERROR_CODES].sort(), [
    'E_AI_SELF_APPROVAL',
    'E_BUDGET_AS_PROOF',
    'E_CONFIG_AS_BEHAVIOR',
    'E_HALLUCINATED_FIELD',
    'E_ILLEGAL_CONSTRAINT',
    'E_MISSING_EVIDENCE',
    'E_MONEY_ROUNDING',
    'E_WRONG_QUANTIFIER',
  ]);
  assert.deepEqual([...EPISTEMIC_CLASSES], ['proved', 'measured', 'heuristic', 'judged']);
});

test('positive fixture passes and trustStamp is written only by the deterministic tool', () => {
  const report = validateDraft(valid);
  const runId = runIdFor(valid);
  assert.equal(report.schema, 'draft-gate-v1');
  assert.equal(report.runId, runId);
  assert.match(report.runId, /^dg-[0-9a-f]{16}$/);
  assert.equal(report.accepted, true);
  assert.deepEqual(report.errors, []);
  assert.equal(report.trustStamp, `validate-draft.mjs:${runId}`);
  assert.deepEqual(report.summary, { totalErrors: 0, byCode: {} });
  assert.equal(valid.draft.trustStamp, undefined);
  assert.equal(valid.draft.signoff, undefined);
  const text = serializeGateReport(report);
  assert.equal(text, `${JSON.stringify(report, null, 2)}\n`);
  assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
});

test('failures fixture covers all eight failure modes individually and collectively', () => {
  const report = validateDraft(failures);
  assert.equal(report.accepted, false);
  assert.equal(report.trustStamp, null);
  assert.deepEqual(codes(report), [...ERROR_CODES].sort());
  assert.equal(report.summary.totalErrors, report.errors.length);
  for (const [code, count] of Object.entries(report.summary.byCode)) {
    assert.equal(count, report.errors.filter((e) => e.code === code).length);
  }
  assert.deepEqual(Object.keys(report.summary.byCode), Object.keys(report.summary.byCode).sort());
});

test('E_HALLUCINATED_FIELD detects undeclared fields in claim and constraints', () => {
  const a = clone(valid);
  a.draft.claim = 'orderTotal >= 0 && phantomField == true';
  const ra = validateDraft(a);
  assert.deepEqual(codes(ra), ['E_HALLUCINATED_FIELD']);
  assert.ok(ra.errors.some((e) => e.path === 'draft.claim:phantomField'));

  const b = clone(valid);
  b.draft.constraints[0].target = 'ghostField';
  const rb = validateDraft(b);
  assert.ok(rb.errors.some((e) => e.code === 'E_HALLUCINATED_FIELD' && e.path.includes('ghostField')));
});

test('E_WRONG_QUANTIFIER rejects undeclared key and out-of-domain value', () => {
  const a = clone(valid);
  a.draft.quantifier = { forAll: 'draft' };
  assert.deepEqual(codes(validateDraft(a)), ['E_WRONG_QUANTIFIER']);

  const b = clone(valid);
  b.draft.quantifier = { never: 'active' };
  assert.deepEqual(codes(validateDraft(b)), ['E_WRONG_QUANTIFIER']);
});

test('E_BUDGET_AS_PROOF requires proved evidence when claim hits budgetSignals', () => {
  const a = clone(valid);
  a.draft.claim = 'orderTotal >= 0 预算 2 人日';
  a.evidence[0].epistemic = 'heuristic';
  assert.deepEqual(codes(validateDraft(a)), ['E_BUDGET_AS_PROOF']);

  const b = clone(valid);
  b.draft.claim = 'orderTotal >= 0 预算 2 人日';
  b.evidence = [{
    surface: 'fsm-proof', ref: 'tools/fsm-check.mjs', epistemic: 'proved', minimal: true,
  }];
  assert.deepEqual(codes(validateDraft(b)), []);
});

test('E_MISSING_EVIDENCE rejects empty evidence, no minimal item, and non-path ref', () => {
  const a = clone(valid);
  a.evidence = [];
  assert.deepEqual(codes(validateDraft(a)), ['E_MISSING_EVIDENCE']);

  const b = clone(valid);
  b.evidence[0].minimal = false;
  assert.deepEqual(codes(validateDraft(b)), ['E_MISSING_EVIDENCE']);

  for (const ref of ['', '   ', 42, null, 'approved', 'none']) {
    const c = clone(valid);
    c.evidence[0].ref = ref;
    assert.deepEqual(codes(validateDraft(c)), ['E_MISSING_EVIDENCE'], `ref=${String(ref)}`);
  }
});

test('E_MONEY_ROUNDING rejects >2 decimals and rounding outside half-up|floor|ceil', () => {
  const a = clone(valid);
  a.draft.money = { amount: '12.345', rounding: 'half-up' };
  assert.deepEqual(codes(validateDraft(a)), ['E_MONEY_ROUNDING']);

  const b = clone(valid);
  b.draft.money = { amount: '12.30', rounding: 'bankers' };
  assert.deepEqual(codes(validateDraft(b)), ['E_MONEY_ROUNDING']);

  const c = clone(valid);
  c.draft.money = { amount: '12.3', rounding: 'ceil' };
  assert.deepEqual(codes(validateDraft(c)), []);
});

test('E_CONFIG_AS_BEHAVIOR rejects undeclared configKey and existence-as-behavior claim', () => {
  const a = clone(valid);
  a.draft.configKey = 'erp.sal.magic.flag';
  assert.deepEqual(codes(validateDraft(a)), ['E_CONFIG_AS_BEHAVIOR']);

  const b = clone(valid);
  b.draft.claim = 'orderTotal >= 0 && erp.sal.approval.enabled 存在即自动批准';
  assert.deepEqual(codes(validateDraft(b)), ['E_CONFIG_AS_BEHAVIOR']);
});

test('E_ILLEGAL_CONSTRAINT calls WI3 tools/semantic-core/validate.mjs for kind and same-type checks', () => {
  const a = clone(valid);
  a.draft.constraints = [{ id: 'bad', kind: 'magic-rule', subject: 'orderTotal', target: 'orderTotal', expr: 'orderTotal' }];
  const ra = validateDraft(a);
  assert.deepEqual(codes(ra), ['E_ILLEGAL_CONSTRAINT']);
  assert.ok(ra.errors[0].message.includes('E_ILLEGAL_KIND'));

  const b = clone(valid);
  b.draft.constraints = [{ id: 'badtype', kind: 'required', subject: 'orderTotal', target: 'orderTotal', expr: 'orderTotal + 1 == 2' }];
  const rb = validateDraft(b);
  assert.deepEqual(codes(rb), ['E_ILLEGAL_CONSTRAINT']);
  assert.ok(rb.errors.some((e) => e.message.includes('E_IMPLICIT_CONVERSION') || e.message.includes('E_TYPE_MISMATCH')));
});

test('AI self-signoff is rejected and erased from all output', () => {
  const a = clone(valid);
  a.draft.signoff = 'approved';
  const ra = validateDraft(a);
  assert.equal(ra.accepted, false);
  assert.equal(ra.trustStamp, null);
  assert.deepEqual(codes(ra), ['E_AI_SELF_APPROVAL']);
  assert.equal(serializeGateReport(ra).includes('"signoff"'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(ra, 'signoff'), false);

  const b = clone(valid);
  b.draft.trustStamp = `validate-draft.mjs:${runIdFor(valid)}`;
  const rb = validateDraft(b);
  assert.equal(rb.accepted, false);
  assert.equal(rb.trustStamp, null);
  assert.deepEqual(codes(rb), ['E_AI_SELF_APPROVAL']);
  assert.equal(serializeGateReport(rb).includes(rb.runId), true);
  assert.equal(serializeGateReport(rb).includes(`validate-draft.mjs:${rb.runId}`), false);

  const erased = eraseAiSelfApproval({ ...a.draft });
  assert.equal('signoff' in erased, false);
  assert.equal('trustStamp' in erased, false);
  assert.equal(erased.proposedBy, 'ai');
});

test('closed keys, determinism, UTF-8 ordering and no timestamps', () => {
  assert.deepEqual(REPORT_KEYS, ['schema', 'runId', 'accepted', 'errors', 'trustStamp', 'summary']);
  assert.deepEqual(SUMMARY_KEYS, ['totalErrors', 'byCode']);
  const r1 = serializeGateReport(validateDraft(valid));
  const r2 = serializeGateReport(validateDraft(valid));
  assert.equal(r1, r2);
  assert.equal(r1, r1.replace(/\r\n/g, '\n'));
  assert.ok(r1.endsWith('\n'));
  assert.equal(Object.keys(JSON.parse(r1)).join(','), REPORT_KEYS.join(','));
  for (const e of validateDraft(failures).errors) {
    assert.deepEqual(Object.keys(e), ['path', 'code', 'message']);
  }
  const errs = validateDraft(failures).errors;
  const sorted = [...errs].sort((a, b) =>
    Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8'))
    || Buffer.compare(Buffer.from(a.code, 'utf8'), Buffer.from(b.code, 'utf8'))
    || Buffer.compare(Buffer.from(a.message, 'utf8'), Buffer.from(b.message, 'utf8')));
  assert.deepEqual(errs, sorted);
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');

  const bad = clone(valid);
  bad.extra = 1;
  assert.throws(() => assertInputContract(bad), /unknown key/);
  const badDraft = clone(valid);
  badDraft.draft.surprise = 1;
  assert.throws(() => assertInputContract(badDraft), /unknown key draft\.surprise/);
  const badSchema = clone(valid);
  badSchema.schema = 'other-v1';
  assert.throws(() => assertInputContract(badSchema), /schema/);
});

test('analyzed/ write is refused before any filesystem write', () => {
  assert.equal(isUnderAnalyzed('analyzed/out.json'), true);
  assert.equal(isUnderAnalyzed('/tmp/x/analyzed/out.json'), true);
  assert.equal(isUnderAnalyzed('_tmp/wi16/out.json'), false);
  assert.throws(() => assertOutPath('analyzed/out.json'), /analyzed\//);
  assert.throws(() => parseArgs(['--input', VALID_FIXTURE, '--out', 'analyzed/out.json']), /analyzed\//);

  const r = runCli(['--input', VALID_FIXTURE, '--out', 'analyzed/wi16-should-not-exist.json']);
  assert.equal(r.status, 2);
  assert.equal(fs.existsSync('analyzed/wi16-should-not-exist.json'), false);
});

test('CLI exit semantics: 0 valid, 1 strict failure, 0 non-strict failure, 2 usage', () => {
  const ok = runCli(['--input', VALID_FIXTURE]);
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).accepted, true);

  const failStrict = runCli(['--input', FAILURES_FIXTURE, '--strict']);
  assert.equal(failStrict.status, 1);
  assert.equal(JSON.parse(failStrict.stdout).accepted, false);

  const failLoose = runCli(['--input', FAILURES_FIXTURE]);
  assert.equal(failLoose.status, 0);
  assert.equal(JSON.parse(failLoose.stdout).accepted, false);
  assert.equal(JSON.parse(failLoose.stdout).trustStamp, null);

  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(['--input', path.join(os.tmpdir(), 'wi16-missing.json')]).status, 2);
  assert.equal(runCli(['--input', tmpInput('{bad json')]).status, 2);
  assert.equal(runCli(['--input', tmpInput({ ...valid, bogus: true })]).status, 2);
  assert.equal(runCli(['--input', VALID_FIXTURE, '--unknown']).status, 2);

  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wi16-out-')), 'report.json');
  const withOut = runCli(['--input', VALID_FIXTURE, '--out', out]);
  assert.equal(withOut.status, 0);
  assert.equal(fs.readFileSync(out, 'utf8'), ok.stdout);
});

test('epistemic four-class coexistence: all four accepted, fifth rejected', () => {
  const a = clone(valid);
  a.evidence = [
    { surface: 'proof', ref: 'tools/fsm-check.mjs', epistemic: 'proved', minimal: true },
    { surface: 'census', ref: 'tools/census.mjs', epistemic: 'measured', minimal: false },
    { surface: 'rank', ref: 'tools/signal-calibrate.mjs', epistemic: 'heuristic', minimal: false },
    { surface: 'review', ref: 'docs/audits/2026/example.md', epistemic: 'judged', minimal: false },
  ];
  const ra = validateDraft(a);
  assert.equal(ra.accepted, true);
  assert.equal(ra.trustStamp, `validate-draft.mjs:${runIdFor(a)}`);

  const b = clone(valid);
  b.evidence[0].epistemic = 'unprovable';
  assert.throws(() => assertInputContract(b), /closed four-class set/);
});
