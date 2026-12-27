import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { canonicalJson, sha256 } from '../semantic-core/lexer.mjs';
import { tokenize } from '../semantic-core/lexer.mjs';
import { parseExpression } from '../semantic-core/parser.mjs';
import { validateInput, CONSTRAINT_KINDS, REPORT_KEYS, CONSTRAINT_KEYS, ERROR_KEYS, SUMMARY_KEYS } from '../semantic-core/validate.mjs';
import { serializeReport } from '../semantic-core/ir.mjs';
import { isUnderAnalyzed } from '../semantic-core/cli.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const CORE = path.join(REPO, 'tools/semantic-core');
const FIXTURES = path.join(REPO, 'tools/tests/fixtures/semantic-core');
const VALID_FIXTURE = path.join(FIXTURES, 'valid.json');
const INVALID_FIXTURE = path.join(FIXTURES, 'invalid.json');
const CLI = path.join(CORE, 'cli.mjs');
const TMP = path.join(REPO, '_tmp/wi3-tests');

const validInput = JSON.parse(fs.readFileSync(VALID_FIXTURE, 'utf8'));
const invalidInput = JSON.parse(fs.readFileSync(INVALID_FIXTURE, 'utf8'));

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: REPO });
}

test('static check: no eval / Function / new Function in semantic-core sources', () => {
  const files = fs.readdirSync(CORE).filter((f) => f.endsWith('.mjs')).sort();
  assert.deepEqual(files, [
    'assemble.mjs', 'change.mjs', 'cli.mjs', 'coverage.mjs', 'ir.mjs',
    'lexer.mjs', 'mus.mjs', 'parser.mjs', 'types.mjs', 'validate.mjs', 'verdict.mjs',
  ]);
  const engineFiles = fs.readdirSync(path.join(CORE, 'engines')).filter((f) => f.endsWith('.mjs')).sort();
  assert.deepEqual(engineFiles, ['arith.mjs', 'datalog.mjs', 'enum.mjs', 'fsm.mjs', 'interval.mjs', 'sat.mjs']);
  for (const f of [...files.map((n) => path.join(CORE, n)), ...engineFiles.map((n) => path.join(CORE, 'engines', n))]) {
    const text = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /eval\s*\(/, `${f} contains eval call`);
    assert.doesNotMatch(text, /new\s+Function\b/, `${f} contains new Function`);
    assert.doesNotMatch(text, /Function\s*\(/, `${f} contains Function call`);
    assert.doesNotMatch(text, /\bglobalThis\s*\[/, `${f} contains dynamic global lookup`);
  }
});

test('lexer and parser reject forbidden injection constructs and function-call syntax', () => {
  for (const expr of [
    'eval("1") == 1',
    'Function("return 1")() == 1',
    'new Function("return 1")() == 1',
    'quantity[0] == 1',
    'quantity = 1',
    '`quantity` == 1',
    'true ? quantity : 0',
  ]) {
    assert.throws(() => parseExpression(expr), /forbidden|parse error|unexpected|invalid operator/i, `should reject ${expr}`);
  }
  const memberInput = JSON.parse(JSON.stringify(validInput));
  memberInput.constraints = [{
    id: 'MEM-01', kind: 'invariant', subject: 'Order.member', scope: ['quantity'],
    expr: 'quantity.constructor == 1',
  }];
  assert.equal(validateInput(memberInput).errors[0].code, 'E_UNKNOWN_ENUM');
  const ast = parseExpression('(quantity + 1) * 2 == 4');
  assert.equal(ast.kind, 'bin');
  assert.equal(ast.op, '==');
  assert.equal(tokenize('@2026-12-27').length, 2);
});

test('canonical IR and exprHash are byte-deterministic across runs and declaration-order shuffles', () => {
  const r1 = validateInput(validInput);
  const r2 = validateInput(JSON.parse(JSON.stringify(validInput)));
  assert.equal(serializeReport(r1), serializeReport(r2));
  assert.equal(r1.runId, `sv-${sha256(canonicalJson(validInput)).slice(0, 16)}`);

  const shuffled = JSON.parse(JSON.stringify(validInput));
  shuffled.fields = Object.fromEntries(Object.entries(shuffled.fields).reverse());
  shuffled.enums = Object.fromEntries(Object.entries(shuffled.enums).reverse());
  shuffled.constraints = [...shuffled.constraints].reverse();
  const r3 = validateInput(shuffled);
  assert.equal(r3.runId, `sv-${sha256(canonicalJson(shuffled)).slice(0, 16)}`);
  assert.deepEqual(r3.constraints, r1.constraints);
  assert.deepEqual(r3.errors, r1.errors);
  assert.deepEqual(r3.summary, r1.summary);
  for (const row of r1.constraints) {
    assert.equal(row.exprHash, sha256(row.canonicalIR));
    assert.match(row.exprHash, /^[0-9a-f]{64}$/);
    assert.equal(row.canonicalIR, canonicalJson(JSON.parse(row.canonicalIR)));
  }
});

test('report is closed-schema, timestamp-free, deterministically sorted, and conserves counts', () => {
  const report = validateInput(validInput);
  assert.deepEqual(Object.keys(report), REPORT_KEYS);
  assert.equal(report.schema, 'semantic-validation-v1');
  assert.equal(report.valid, true);
  assert.doesNotMatch(serializeReport(report), /\d{4}-\d{2}-\d{2}T|timestamp|createdAt|generatedAt/);
  for (const row of report.constraints) assert.deepEqual(Object.keys(row), CONSTRAINT_KEYS);
  for (const e of report.errors) assert.deepEqual(Object.keys(e), ERROR_KEYS);
  assert.deepEqual(Object.keys(report.summary), SUMMARY_KEYS);
  assert.deepEqual(Object.keys(report.summary.byKind).sort(), [...CONSTRAINT_KINDS].sort());
  assert.equal(report.summary.total, validInput.constraints.length);
  assert.equal(report.summary.accepted, report.constraints.length);
  assert.equal(report.summary.rejected, 0);
  assert.equal(report.summary.errorCount, 0);
  assert.equal(Object.values(report.summary.byKind).reduce((a, b) => a + b, 0), report.summary.accepted);
  const sortedIds = [...report.constraints].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map((c) => c.id);
  assert.deepEqual(report.constraints.map((c) => c.id), sortedIds);
  const invalid = validateInput(invalidInput);
  assert.equal(invalid.valid, false);
  assert.equal(invalid.summary.accepted + invalid.summary.rejected, invalid.summary.total);
  assert.equal(invalid.summary.errorCount, invalid.errors.length);
  const paths = invalid.errors.map((e) => e.path);
  assert.deepEqual(paths, [...paths].sort());
});

test('all 10 constraint kinds have positive and negative vectors', () => {
  const valid = validateInput(validInput);
  const invalid = validateInput(invalidInput);
  for (const kind of CONSTRAINT_KINDS) {
    assert.ok(valid.constraints.some((c) => c.kind === kind), `missing positive vector for ${kind}`);
    assert.ok(valid.summary.byKind[kind] >= 1, `byKind missing ${kind}`);
  }
  const negativeByKind = {
    domain: ['allowed[0]', 'allowed'],
    required: ['target', 'expr'],
    'conditional-requirement': ['antecedent'],
    uniqueness: ['scope[1]'],
    'inclusion-dependency': ['mapping[0].to[0]'],
    invariant: ['scope', 'expr'],
    'arithmetic-identity': ['target', 'expr'],
    'merge-policy': ['strategy'],
    'lifecycle-claim': ['to', 'stateField'],
    'coverage-disposition': ['disposition', 'denominator'],
  };
  const invalidById = new Map(invalidInput.constraints.map((c, i) => [c.id, i]));
  for (const [kind, suffixes] of Object.entries(negativeByKind)) {
    const hits = invalid.errors.filter((e) => {
      const m = /^constraints\[(\d+)\]/.exec(e.path);
      if (!m) return false;
      const c = invalidInput.constraints[Number(m[1])];
      return c.kind === kind && suffixes.some((s) => e.path.endsWith(s));
    });
    assert.ok(hits.length > 0, `missing negative vector for ${kind}`);
  }
  assert.equal(invalid.summary.rejected, 30);
  assert.ok(invalidById.has('DOM-01'));
});

test('rejection vectors cover injection, implicit conversion, unknown symbol, illegal kind, type mismatch, duplicate definition', () => {
  const r = validateInput(invalidInput);
  const codes = new Set(r.errors.map((e) => e.code));
  for (const code of [
    'E_FORBIDDEN_TOKEN',
    'E_IMPLICIT_CONVERSION',
    'E_UNKNOWN_SYMBOL',
    'E_ILLEGAL_KIND',
    'E_TYPE_MISMATCH',
    'E_DUPLICATE_DEFINITION',
    'E_STRUCTURE',
    'E_LEX',
  ]) assert.ok(codes.has(code), `missing rejection code ${code}`);
  const byPath = (suffix) => r.errors.find((e) => e.path.endsWith(suffix));
  assert.equal(byPath('constraints[9].expr').code, 'E_FORBIDDEN_TOKEN');
  assert.equal(byPath('constraints[10].expr').code, 'E_FORBIDDEN_TOKEN');
  assert.equal(byPath('constraints[11].expr').code, 'E_FORBIDDEN_TOKEN');
  assert.equal(byPath('constraints[14].expr').code, 'E_IMPLICIT_CONVERSION');
  assert.equal(byPath('constraints[15].expr').code, 'E_IMPLICIT_CONVERSION');
  assert.equal(byPath('constraints[16].expr.left').code, 'E_UNKNOWN_SYMBOL');
  assert.equal(byPath('constraints[29].kind').code, 'E_ILLEGAL_KIND');
  assert.equal(byPath('constraints[1].id').code, 'E_DUPLICATE_DEFINITION');
});

test('CLI exit semantics: valid 0, invalid --strict 1, invalid without --strict 0, missing input 2', () => {
  fs.mkdirSync(TMP, { recursive: true });
  const outValid = path.join(TMP, 'valid-report.json');
  const ok = runCli(['validate', '--input', VALID_FIXTURE, '--out', outValid]);
  assert.equal(ok.status, 0, ok.stderr);
  const reportValid = JSON.parse(fs.readFileSync(outValid, 'utf8'));
  assert.equal(reportValid.valid, true);
  assert.equal(serializeReport(reportValid), fs.readFileSync(outValid, 'utf8'));

  const outInvalid = path.join(TMP, 'invalid-report.json');
  const strict = runCli(['validate', '--input', INVALID_FIXTURE, '--strict', '--out', outInvalid]);
  assert.equal(strict.status, 1, strict.stderr);
  assert.equal(JSON.parse(fs.readFileSync(outInvalid, 'utf8')).valid, false);

  const nonStrict = runCli(['validate', '--input', INVALID_FIXTURE, '--out', outInvalid]);
  assert.equal(nonStrict.status, 0, nonStrict.stderr);

  const stdoutMode = runCli(['validate', '--input', VALID_FIXTURE]);
  assert.equal(stdoutMode.status, 0, stdoutMode.stderr);
  assert.equal(JSON.parse(stdoutMode.stdout).schema, 'semantic-validation-v1');

  const missing = runCli(['validate', '--input', path.join(TMP, 'does-not-exist.json'), '--strict']);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /missing required input file/);
  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(['validate']).status, 2);
  for (const [cmd, fixture] of [
    ['assemble', 'conflict.json'],
    ['coverage', 'coverage.json'],
    ['analyze-change', 'change.json'],
  ]) {
    const res = runCli([cmd, '--input', path.join(FIXTURES, fixture)]);
    assert.equal(res.status, 0, `${cmd} must be implemented: ${res.stderr}`);
    assert.equal(JSON.parse(res.stdout).schema, 'semantic-analysis-v1');
  }
  const prove = runCli(['prove', '--engine', 'enum', '--input', VALID_FIXTURE]);
  assert.equal(prove.status, 0, prove.stderr);
  assert.equal(JSON.parse(prove.stdout).schema, 'semantic-verdict-v1');
});

test('CLI refuses --out under analyzed/ and never writes protected data plane', () => {
  const analyzedPath = path.join(REPO, 'analyzed/semantic-core-probe.json');
  assert.equal(isUnderAnalyzed(analyzedPath), true);
  assert.equal(isUnderAnalyzed(path.join(REPO, '_tmp/wi3-tests/report.json')), false);
  for (const target of ['analyzed/semantic-core-probe.json', path.join(REPO, 'analyzed/semantic-core-probe.json')]) {
    const res = runCli(['validate', '--input', VALID_FIXTURE, '--out', target]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /E_OUT_PROTECTED|analyzed/);
    assert.equal(fs.existsSync(analyzedPath), false);
  }
  const out = runCli(['validate', '--input', INVALID_FIXTURE, '--strict', '--out', path.join(REPO, 'analyzed/semantic-core-probe.json')]);
  assert.equal(out.status, 2);
  assert.equal(fs.existsSync(analyzedPath), false);
});
