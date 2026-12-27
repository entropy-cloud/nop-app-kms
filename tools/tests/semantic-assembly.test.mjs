import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { canonicalJson, sha256, compareUtf8 } from '../semantic-core/lexer.mjs';
import { parseExpression } from '../semantic-core/parser.mjs';
import { inferType } from '../semantic-core/types.mjs';
import {
  ASSEMBLY_SCHEMA, ASSEMBLY_TOP_KEYS, ANALYSIS_SCHEMA, ANALYSIS_TOP_KEYS,
  ANALYSIS_SUMMARY_KEYS, ANALYSIS_STATUS, EVIDENCE_KEYS, EPISTEMIC_CLASSES,
  GAP_DISPOSITIONS, loadAssemblyInput, quantifyPresenceCondition, assembleConstraints, evidenceKey,
} from '../semantic-core/assemble.mjs';
import { computeMus } from '../semantic-core/mus.mjs';
import { solve } from '../semantic-core/verdict.mjs';
import { diffConstraints } from '../semantic-core/change.mjs';
import { WITNESS_KEYS, REASONS, VERDICTS, replayWitness, parseCanonicalIR } from '../semantic-core/verdict.mjs';
import { DISPOSITIONS, REPORT_TOP_KEYS } from '../analysis-denominator.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const FIXTURES = path.join(REPO, 'tools/tests/fixtures/semantic-core');
const CLI = path.join(REPO, 'tools/semantic-core/cli.mjs');
const TMP = path.join(REPO, '_tmp/wi5-tests');

const conflictPath = path.join(FIXTURES, 'conflict.json');
const coveragePath = path.join(FIXTURES, 'coverage.json');
const changePath = path.join(FIXTURES, 'change.json');
const validPath = path.join(FIXTURES, 'valid.json');
const solversPath = path.join(FIXTURES, 'solvers.json');

const conflict = JSON.parse(fs.readFileSync(conflictPath, 'utf8'));
const coverageInput = JSON.parse(fs.readFileSync(coveragePath, 'utf8'));
const changeInput = JSON.parse(fs.readFileSync(changePath, 'utf8'));

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: REPO });
}

function clone(x) { return JSON.parse(JSON.stringify(x)); }

function tmpInput(name, doc) {
  fs.mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, name);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return file;
}

function assertAnalysisShape(report, command, inputDoc) {
  assert.deepEqual(Object.keys(report), ANALYSIS_TOP_KEYS);
  assert.equal(report.schema, ANALYSIS_SCHEMA);
  assert.equal(report.command, command);
  assert.equal(report.runId, `sa-${sha256(canonicalJson(inputDoc)).slice(0, 16)}`);
  assert.ok(VERDICTS.includes(report.verdict));
  assert.ok(ANALYSIS_STATUS.includes(report.status));
  assert.deepEqual(Object.keys(report.summary), ANALYSIS_SUMMARY_KEYS);
  for (const v of Object.values(report.summary)) {
    assert.ok(Number.isSafeInteger(v) && v >= 0, `bad summary value ${v}`);
  }
  for (const reason of report.reasons) assert.ok(REASONS.includes(reason), `illegal reason ${reason}`);
  assert.deepEqual(report.reasons, [...new Set(report.reasons)].sort(compareUtf8));
  const evKeys = report.evidence.map(evidenceKey);
  assert.deepEqual(evKeys, [...evKeys].sort(compareUtf8));
  for (const e of report.evidence) {
    assert.deepEqual(Object.keys(e), EVIDENCE_KEYS);
    assert.ok(EPISTEMIC_CLASSES.includes(e.epistemic), `illegal epistemic ${e.epistemic}`);
  }
  const ids = report.constraints.map((c) => `${c.id}|${c.exprHash}`);
  assert.deepEqual(ids, [...ids].sort(compareUtf8));
  let counts = { proved: 0, violated: 0, unprovable: 0, skipped: 0, witnessCount: 0 };
  for (const c of report.constraints) {
    assert.ok(VERDICTS.includes(c.verdict));
    counts[c.verdict]++;
    if (c.witness) {
      counts.witnessCount++;
      assert.deepEqual(Object.keys(c.witness), WITNESS_KEYS.filter((k) => k !== 'trace' || c.witness.trace !== undefined));
    }
    if (c.verdict === 'violated') assert.ok(c.witness, `${c.id} violated without witness`);
    if (c.verdict === 'unprovable' || c.verdict === 'skipped') {
      assert.ok(REASONS.includes(c.reason), `${c.id} missing closed reason`);
      assert.equal(c.witness, undefined, `${c.id} forbidden witness`);
    }
  }
  for (const k of Object.keys(counts)) assert.equal(report.summary[k], counts[k], `summary.${k} mismatch`);
  assert.doesNotMatch(`${JSON.stringify(report)}`, /\d{4}-\d{2}-\d{2}T|timestamp|createdAt|generatedAt/);
  return report;
}

test('five CLI subcommands are implemented with their declared report schemas', () => {
  fs.mkdirSync(TMP, { recursive: true });
  const val = runCli(['validate', '--input', validPath]);
  assert.equal(val.status, 0, val.stderr);
  assert.equal(JSON.parse(val.stdout).schema, 'semantic-validation-v1');

  const prove = runCli(['prove', '--engine', 'enum', '--input', solversPath]);
  assert.equal(prove.status, 0, prove.stderr);
  assert.equal(JSON.parse(prove.stdout).schema, 'semantic-verdict-v1');

  for (const [cmd, fixture] of [
    ['assemble', conflictPath],
    ['coverage', coveragePath],
    ['analyze-change', changePath],
  ]) {
    const res = runCli([cmd, '--input', fixture]);
    assert.equal(res.status, 0, `${cmd}: ${res.stderr}`);
    assertAnalysisShape(JSON.parse(res.stdout), cmd, JSON.parse(fs.readFileSync(fixture, 'utf8')));
  }
});

test('presence condition universal quantification promotes only universally true variants', () => {
  const ctx = loadAssemblyInput(conflict);
  for (const k of Object.keys(ctx.input)) assert.ok(ASSEMBLY_TOP_KEYS.includes(k), `illegal top key ${k}`);
  const assembly = assembleConstraints(ctx.input.base, ctx.baseValidation, ctx.variants);
  assert.deepEqual(assembly.universalVariants.map((v) => v.id), ['V-UNIVERSAL']);
  assert.deepEqual(assembly.conditionalVariants.map((v) => v.id), ['V-CONDITIONAL']);
  assert.deepEqual(assembly.unconditionalRows.map((r) => r.id).sort(compareUtf8),
    ['C-01', 'C-02', 'C-03', 'C-04', 'V-01']);
  assert.deepEqual(assembly.conditionalRows.map((r) => r.id), ['V-02']);
  assert.equal(assembly.conditionalRows[0].verdict, 'skipped');
  assert.equal(assembly.conditionalRows[0].reason, 'non-projectable');

  const doc = { fields: { active: 'boolean', status: 'OrderStatus' }, enums: { OrderStatus: ['draft', 'approved'] } };
  const taut = parseExpression('active == true || active == false');
  const tautResult = quantifyPresenceCondition(inferType(taut, doc).node, doc, []);
  assert.equal(tautResult.universal, true);
  assert.equal(tautResult.reason, null);
  const literalTrue = parseExpression('true');
  assert.equal(quantifyPresenceCondition(inferType(literalTrue, doc).node, doc, []).universal, true);
  const guard = parseExpression('active == true');
  const guardResult = quantifyPresenceCondition(inferType(guard, doc).node, doc, []);
  assert.equal(guardResult.universal, false);
  assert.equal(guardResult.reason, 'not-universal');
  assert.deepEqual(guardResult.counterModel, { active: 'false' });
  // 空域与超上界均保守判非全称，绝不升格为 proved。
  const emptyDoc = { fields: { code: 'string' }, enums: {} };
  const emptyResult = quantifyPresenceCondition(inferType(parseExpression('code == "x"'), emptyDoc).node, emptyDoc, []);
  assert.equal(emptyResult.universal, false);
  assert.equal(emptyResult.reason, 'empty-domain');
  const boundResult = quantifyPresenceCondition(inferType(taut, doc).node, doc, [], { maxModels: 0 });
  assert.equal(boundResult.universal, false);
  assert.equal(boundResult.reason, 'bound-exceeded');
});

test('assemble computes deletion-minimal MUS with WI4 WITNESS_KEYS replayable witness', () => {
  const out = path.join(TMP, 'mus.json');
  const res = runCli(['assemble', '--input', conflictPath, '--out', out]);
  assert.equal(res.status, 0, res.stderr);
  const report = assertAnalysisShape(JSON.parse(fs.readFileSync(out, 'utf8')), 'assemble', conflict);
  assert.equal(report.status, 'n/a');
  assert.equal(report.verdict, 'violated');
  assert.ok(report.summary.musSize >= 1);
  assert.equal(report.summary.conditional, 1);
  assert.ok(report.evidence.some((e) => e.ref === 'V-UNIVERSAL:universal:2' && e.epistemic === 'proved'));
  assert.ok(report.evidence.some((e) => e.ref === 'V-CONDITIONAL:conditional:not-universal' && e.epistemic === 'measured'));
  assert.ok(report.evidence.some((e) => e.surface === 'semantic-mus' && e.epistemic === 'proved'));

  const ctx = loadAssemblyInput(conflict);
  const assembly = assembleConstraints(ctx.input.base, ctx.baseValidation, ctx.variants);
  const mus = computeMus({ input: ctx.input.base, constraints: assembly.unconditionalRows });
  assert.equal(mus.replayable, true);
  assert.deepEqual(mus.musIds, [...mus.musIds].sort(compareUtf8));
  assert.deepEqual(Object.keys(mus.witness), WITNESS_KEYS.filter((k) => k !== 'trace' || mus.witness.trace !== undefined));
  assert.equal(replayWitness(mus.witness, { input: ctx.input.base, constraints: assembly.unconditionalRows }), true);
  const replayRows = assembly.unconditionalRows.map((r) => ({ ...parseCanonicalIR(r), id: r.id, kind: r.kind, subject: r.subject, exprHash: r.exprHash, canonicalIR: r.canonicalIR }));
  assert.equal(replayWitness(mus.witness, { input: ctx.input.base, constraints: replayRows }), true);

  // 最小性独立复核：从 MUS 自身删除任一成员后均不再 violated。
  for (const id of mus.musIds) {
    const reduced = mus.musRows.filter((r) => r.id !== id);
    const reducedCheck = solve('enum', { input: ctx.input.base, constraints: reduced });
    assert.notEqual(reducedCheck.verdict, 'violated', `MUS member ${id} is redundant`);
  }
  // 聚合 verdict 与 witness 一致；report.witness 不可伪造。
  const violatedRows = report.constraints.filter((c) => c.verdict === 'violated');
  assert.ok(violatedRows.length >= 1);
  assert.equal(replayWitness(violatedRows[0].witness, { input: ctx.input.base, constraints: replayRows }), true);
});

test('coverage consumes analysis-denominator-v1 and never fabricates modeled', () => {
  const res = runCli(['coverage', '--input', coveragePath]);
  assert.equal(res.status, 0, res.stderr);
  const report = assertAnalysisShape(JSON.parse(res.stdout), 'coverage', coverageInput);
  assert.equal(report.status, 'n/a');
  assert.equal(report.summary.denominatorTotal, 3);
  assert.equal(report.summary.denominatorModeled, 2);
  assert.equal(report.summary.denominatorGap, 1);
  assert.ok(report.evidence.some((e) => e.ref === 'modeled=2' && e.epistemic === 'measured'));
  assert.ok(report.evidence.some((e) => e.ref.includes(':unknown') && e.epistemic === 'measured'));
  assert.ok(report.evidence.some((e) => e.ref === 'coverage:model-gap' && e.epistemic === 'measured'));
  // 分母 modeled 计数逐条可追溯，不凭空新增 modeled 证据。
  const modeledRefs = report.evidence.filter((e) => e.ref.includes(':modeled'));
  assert.equal(modeledRefs.length, coverageInput.denominator.dispositions.filter((d) => d.disposition === 'modeled').length);
  for (const d of coverageInput.denominator.dispositions) {
    assert.ok(DISPOSITIONS.includes(d.disposition));
  }
  assert.deepEqual(Object.keys(coverageInput.denominator), REPORT_TOP_KEYS);
  // coverage 必须提供 denominator，缺失即 fail-loud。
  const missing = clone(coverageInput);
  delete missing.denominator;
  const missingRes = runCli(['coverage', '--input', tmpInput('coverage-no-denominator.json', missing)]);
  assert.equal(missingRes.status, 2);
  assert.match(missingRes.stderr, /denominator/);
});

test('diffConstraints classifies removed/added/changed by exprHash and structural', () => {
  const before = changeInput.change.before.constraints;
  const after = changeInput.change.after.constraints;
  const diff = diffConstraints(before, after);
  assert.equal(diff.removed.length, 0);
  assert.deepEqual(diff.added.map((a) => a.id), ['A-01']);
  assert.equal(diff.changed.length, 0);
  // 同 id 修改 expr 或其他结构键 → changed
  const changedBefore = clone(after);
  changedBefore[0].expr = 'status == OrderStatus.draft';
  const changedDiff = diffConstraints(changedBefore, after);
  assert.deepEqual(changedDiff.changed.map((c) => c.id), ['B-01']);
  const removedDiff = diffConstraints(after, before);
  assert.deepEqual(removedDiff.removed.map((r) => r.id), ['A-01']);
});

function analyzeState(doc, label) {
  const file = tmpInput(`state-${label}.json`, doc);
  const res = runCli(['analyze-change', '--input', file]);
  assert.equal(res.status, 0, `${label}: ${res.stderr}`);
  return assertAnalysisShape(JSON.parse(res.stdout), 'analyze-change', doc);
}

function allModeledDenominator() {
  return clone(changeInput.denominator);
}

test('six states are each independently triggerable with evidence and reasons', () => {
  // 1. model-gap（分母缺口 + 非全称条件变体）
  const gapDoc = clone(changeInput);
  gapDoc.denominator.dispositions[0].disposition = 'unknown';
  gapDoc.variants.push({
    id: 'V-GAP',
    presenceCondition: 'approved == true',
    constraints: [],
  });
  const gap = analyzeState(gapDoc, 'model-gap');
  assert.equal(gap.status, 'model-gap');
  assert.equal(gap.summary.denominatorGap, 1);
  assert.ok(gap.evidence.some((e) => e.ref.includes(':unknown') && e.epistemic === 'measured'));

  // 2. contradiction（目标态加入自相矛盾约束，触发 MUS + 可重放 witness）
  const contraDoc = clone(changeInput);
  contraDoc.change.after.constraints.push({
    id: 'A-CONTRA',
    kind: 'domain',
    subject: 'Order.status-none',
    target: 'status',
    allowed: ['OrderStatus.approved'],
    expr: 'status == OrderStatus.draft',
  });
  const contra = analyzeState(contraDoc, 'contradiction');
  assert.equal(contra.status, 'contradiction');
  assert.equal(contra.verdict, 'violated');
  assert.ok(contra.summary.musSize >= 1);
  assert.ok(contra.evidence.some((e) => e.surface === 'semantic-mus' && e.epistemic === 'proved'));
  const violated = contra.constraints.find((c) => c.verdict === 'violated');
  assert.equal(replayWitness(violated.witness, {
    input: contraDoc.change.after,
    constraints: contraDoc.change.after.constraints.length ? loadAssemblyInput(contraDoc).change.afterValidation.constraints : [],
  }), true);

  // 3. covered（空 diff，分母无缺口）
  const coveredDoc = clone(changeInput);
  coveredDoc.change.after.constraints = clone(coveredDoc.change.before.constraints);
  coveredDoc.variants = [];
  const covered = analyzeState(coveredDoc, 'covered');
  assert.equal(covered.status, 'covered');
  assert.equal(covered.verdict, 'proved');
  assert.equal(covered.summary.added, 0);
  assert.ok(covered.evidence.some((e) => e.ref === 'diff=empty'));

  // 4. compatible-with-switch（仅 added，引用 boolean/enum 开关字段）
  const sw = analyzeState(clone(changeInput), 'compatible-with-switch');
  assert.equal(sw.status, 'compatible-with-switch');
  assert.equal(sw.summary.added, 1);
  assert.ok(sw.evidence.some((e) => e.ref === 'switch:approved'));
  assert.ok(sw.evidence.some((e) => e.ref === 'switch:region'));

  // 5. narrowing（仅 added，但不引用 boolean/具名枚举开关字段：string 字段全量域约束）
  const narrowDoc = clone(changeInput);
  narrowDoc.change.after.constraints[2] = {
    id: 'A-NARROW',
    kind: 'domain',
    subject: 'Order.code',
    target: 'code',
    allowed: ['A', 'B'],
    expr: 'code == "A" || code == "B"',
  };
  const narrow = analyzeState(narrowDoc, 'narrowing');
  assert.equal(narrow.status, 'narrowing');
  assert.ok(narrow.evidence.some((e) => e.ref === 'monotone-strengthening'));

  // 6. incompatible（存在 removed/changed 且无更高优先态）
  const incompatDoc = clone(changeInput);
  incompatDoc.change.before.constraints.push({
    id: 'B-REMOVED',
    kind: 'domain',
    subject: 'Order.status-draft',
    target: 'status',
    allowed: ['OrderStatus.draft'],
    expr: 'status == OrderStatus.draft',
  });
  const incompat = analyzeState(incompatDoc, 'incompatible');
  assert.equal(incompat.status, 'incompatible');
  assert.equal(incompat.summary.removed, 1);
  assert.ok(incompat.evidence.some((e) => e.ref === 'removed:B-REMOVED'));
});

test('six-state priority boundaries hold: model-gap > contradiction > covered > switch > narrowing > incompatible', () => {
  // model-gap 覆盖 contradiction
  const gapContra = clone(changeInput);
  gapContra.change.after.constraints.push({
    id: 'A-CONTRA',
    kind: 'domain',
    subject: 'Order.status-none',
    target: 'status',
    allowed: ['OrderStatus.approved'],
    expr: 'status == OrderStatus.draft',
  });
  gapContra.variants.push({
    id: 'V-COND',
    presenceCondition: 'approved == true',
    constraints: [{
      id: 'V-C',
      kind: 'invariant',
      subject: 'Order.conditional-gap',
      scope: ['approved'],
      expr: 'approved == true || approved == false',
    }],
  });
  const r1 = analyzeState(gapContra, 'gap-over-contra');
  assert.equal(r1.status, 'model-gap');
  assert.equal(r1.verdict, 'violated', 'verdict must still honestly report the replayable violation');

  // contradiction 覆盖 covered（空 diff 且目标态自相矛盾）
  const contraEmptyDiff = clone(changeInput);
  contraEmptyDiff.change.before = clone(contraEmptyDiff.change.after);
  contraEmptyDiff.variants = [];
  contraEmptyDiff.change.after.constraints.push({
    id: 'B-CONTRA',
    kind: 'domain',
    subject: 'Order.status-none',
    target: 'status',
    allowed: ['OrderStatus.approved'],
    expr: 'status == OrderStatus.draft',
  });
  contraEmptyDiff.change.before = clone(contraEmptyDiff.change.after);
  const r2 = analyzeState(contraEmptyDiff, 'contra-over-covered');
  assert.equal(r2.status, 'contradiction');
  assert.equal(r2.verdict, 'violated');

  // covered 优先于 compatible-with-switch / narrowing（零 diff 且 proved）
  const r3 = analyzeState((() => {
    const d = clone(changeInput);
    d.change.after.constraints = clone(d.change.before.constraints);
    d.variants = [];
    d.denominator = allModeledDenominator();
    return d;
  })(), 'covered-priority');
  assert.equal(r3.status, 'covered');

  // compatible-with-switch 优先于 narrowing（仅 added 且全部开关守卫）
  assert.equal(analyzeState(clone(changeInput), 'switch-over-narrowing').status, 'compatible-with-switch');

  // narrowing 优先于 incompatible（仅 added 无开关守卫，无 removed/changed）
  const narrowDoc = clone(changeInput);
  narrowDoc.change.after.constraints[2] = {
    id: 'A-NARROW',
    kind: 'domain',
    subject: 'Order.code',
    target: 'code',
    allowed: ['A', 'B'],
    expr: 'code == "A" || code == "B"',
  };
  assert.equal(analyzeState(narrowDoc, 'narrow-over-incompat').status, 'narrowing');
});

test('reports are byte-deterministic, sorted, timestamp-free, with runId from input hash', () => {
  fs.mkdirSync(TMP, { recursive: true });
  for (const [cmd, fixture, inputDoc] of [
    ['assemble', conflictPath, conflict],
    ['coverage', coveragePath, coverageInput],
    ['analyze-change', changePath, changeInput],
  ]) {
    const a = path.join(TMP, `det-${cmd}-a.json`);
    const b = path.join(TMP, `det-${cmd}-b.json`);
    const r1 = runCli([cmd, '--input', fixture, '--out', a]);
    const r2 = runCli([cmd, '--input', fixture, '--out', b]);
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8'));
    assert.equal(r1.stdout, r2.stdout);
    const report = JSON.parse(fs.readFileSync(a, 'utf8'));
    assertAnalysisShape(report, cmd, inputDoc);
    // stdout 模式与 --out 内容逐字节一致
    const stdout = runCli([cmd, '--input', fixture]);
    assert.equal(stdout.stdout, fs.readFileSync(a, 'utf8'));
  }
  // --strict 对非 proved 退出 1，对 proved 退出 0；不带 --strict 一律 0
  assert.equal(runCli(['assemble', '--input', conflictPath, '--strict']).status, 1);
  assert.equal(runCli(['coverage', '--input', coveragePath, '--strict']).status, 0);
  assert.equal(runCli(['analyze-change', '--input', changePath, '--strict']).status, 0);
});

test('CLI fails loud on invalid input, closed-key violation and analyzed/ write protection', () => {
  fs.mkdirSync(TMP, { recursive: true });
  const bad = [
    ['unknown-subcommand', ['fabricate', '--input', conflictPath]],
    ['missing-input', ['assemble']],
    ['unknown-arg', ['assemble', '--input', conflictPath, '--engine', 'enum']],
    ['missing-file', ['coverage', '--input', path.join(TMP, 'missing.json')]],
    ['wrong-schema', ['assemble', '--input', validPath]],
    ['missing-base', ['assemble', '--input', tmpInput('no-base.json', { schema: ASSEMBLY_SCHEMA })]],
    ['extra-top-key', ['coverage', '--input', tmpInput('extra.json', { ...clone(coverageInput), extra: 1 })]],
    ['invalid-base', ['assemble', '--input', tmpInput('broken-base.json', { ...clone(conflict), base: { schema: 'semantic-input-v1', enums: {}, fields: {}, constraints: [{ id: 'X', kind: 'bogus' }] } })]],
    ['bad-presence-expr', ['assemble', '--input', tmpInput('bad-presence.json', { ...clone(conflict), variants: [{ id: 'V', presenceCondition: 'eval("1")', constraints: [] }] })]],
    ['bad-presence-type', ['assemble', '--input', tmpInput('type-presence.json', { ...clone(conflict), variants: [{ id: 'V', presenceCondition: '1 + 2', constraints: [] }] })]],
    ['duplicate-constraint-id', ['assemble', '--input', tmpInput('dup-id.json', { ...clone(conflict), variants: [{ id: 'V', presenceCondition: 'true', constraints: [clone(conflict.base.constraints[0])] }] })]],
    ['missing-change', ['analyze-change', '--input', tmpInput('no-change.json', { ...clone(changeInput), change: undefined })]],
    ['bad-denominator-schema', ['coverage', '--input', tmpInput('bad-denom.json', { ...clone(coverageInput), denominator: { ...clone(coverageInput.denominator), schema: 'wrong' } })]],
    ['conservation-violation', ['coverage', '--input', tmpInput('bad-conservation.json', { ...clone(coverageInput), denominator: { ...clone(coverageInput.denominator), denominator: [{ ...clone(coverageInput.denominator.denominator[0]), total: 4 }] } })]],
  ];
  for (const [label, args] of bad) {
    const res = runCli(args);
    assert.equal(res.status, 2, `${label}: expected exit 2, got ${res.status}: ${res.stdout}`);
    assert.match(res.stderr, /semantic-core:/, `${label}: expected fail-loud stderr`);
  }
  // 非法处置值也必须拒绝
  const badDisp = clone(coverageInput);
  badDisp.denominator.dispositions[0].disposition = 'fabricated';
  assert.equal(runCli(['coverage', '--input', tmpInput('bad-disp.json', badDisp)]).status, 2);

  // analyzed/ 写保护：三条分析命令与 validate/prove 一律拒绝，且零写入
  const protectedPath = path.join(REPO, 'analyzed/wi5-probe.json');
  for (const [cmd, fixture] of [
    ['validate', validPath], ['prove', solversPath],
    ['assemble', conflictPath], ['coverage', coveragePath], ['analyze-change', changePath],
  ]) {
    const args = cmd === 'prove' ? [cmd, '--engine', 'enum', '--input', fixture, '--out', protectedPath]
      : [cmd, '--input', fixture, '--out', protectedPath];
    const res = runCli(args);
    assert.equal(res.status, 2, `${cmd} analyzed/ refusal`);
    assert.match(res.stderr, /E_OUT_PROTECTED/);
    assert.equal(fs.existsSync(protectedPath), false);
  }
  for (const cmd of ['assemble', 'coverage', 'analyze-change']) {
    const fixture = cmd === 'coverage' ? coveragePath : cmd === 'analyze-change' ? changePath : conflictPath;
    const res = runCli([cmd, '--input', fixture, '--out', 'analyzed/wi5-probe.json']);
    assert.equal(res.status, 2);
    assert.equal(fs.existsSync(protectedPath), false);
  }
});

test('static check: all semantic-core sources forbid eval / Function / new Function', () => {
  const core = path.join(REPO, 'tools/semantic-core');
  const files = [
    ...fs.readdirSync(core).filter((f) => f.endsWith('.mjs')).map((f) => path.join(core, f)),
    ...fs.readdirSync(path.join(core, 'engines')).filter((f) => f.endsWith('.mjs')).map((f) => path.join(core, 'engines', f)),
  ];
  assert.equal(files.length, 17);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /eval\s*\(/, `${f} contains eval call`);
    assert.doesNotMatch(text, /new\s+Function\b/, `${f} contains new Function`);
    assert.doesNotMatch(text, /Function\s*\(/, `${f} contains Function call`);
    assert.doesNotMatch(text, /\bglobalThis\s*\[/, `${f} contains dynamic global lookup`);
  }
  assert.deepEqual([...GAP_DISPOSITIONS], ['unknown', 'unmodeled', 'future']);
});
