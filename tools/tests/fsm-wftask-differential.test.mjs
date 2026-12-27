import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALIASES, APPROX, CENSUS_DUAL_KEYS, CENSUS_DUAL_SCHEMA, DifferentialError,
  GUARD_TABLE_SCHEMA, INPUT_SCHEMA, ITEM_IDS, POLARITY, REASONS, REPORT_KEYS,
  SUMMARY_KEYS, VERDICTS, WITNESS_KEYS, censusDualScope, diff, gateDecision,
  indexGuardTable, isProtectedOut, replayGuardWitness, replayWitness,
  runIdFromInput, validateInput,
} from '../fsm-lib/wf-task-differential.mjs';
import { canonicalJson, sha256 } from '../semantic-core/lexer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(__dirname, 'fixtures', 'fsm-wftask-differential');
const CLI = path.join(__dirname, '..', 'fsm-lib', 'wf-task-differential-cli.mjs');

const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));
const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const model = async (dir, f) => readJson(path.join(FIX, 'models-' + dir, `${f}.json`));

const FILE_OF = {
  'WFD-04': 'wfd-04', 'WFD-05': 'wfd-05', 'WFD-06': 'wfd-06',
  'WFD-07': 'wfd-07', 'TFD-08': 'tfd-08', 'TFD-09': 'tfd-09',
};
const modelPath = (dir, id) => `tools/tests/fixtures/fsm-wftask-differential/models-${dir}/${FILE_OF[id]}.json`;

function item(id, expected, { approx = 'exact', polarity = 'safety', guardOutcomes } = {}) {
  return {
    id, modelPath: '', expected: guardOutcomes ? { ...expected, guardOutcomes } : expected, approx, polarity,
  };
}
function inputFor(dir, items, guardTable) {
  const out = {
    schema: INPUT_SCHEMA,
    items: items.map((it) => ({ ...it, modelPath: modelPath(dir, it.id) })),
  };
  if (guardTable !== undefined) out.guardTable = guardTable;
  return out;
}

function assertClosedReport(r, input) {
  assert.deepEqual(Object.keys(r).sort(), [...REPORT_KEYS].sort());
  assert.equal(r.schema, 'wf-task-differential-v1');
  assert.ok(VERDICTS.includes(r.verdict));
  assert.ok(r.reason === null || REASONS.includes(r.reason));
  assert.ok(APPROX.includes(r.approx));
  assert.ok(POLARITY.includes(r.polarity));
  assert.ok(ALIASES.includes(r.alias));
  assert.deepEqual(Object.keys(r.summary).sort(), [...SUMMARY_KEYS].sort());
  assert.equal(r.summary.total, r.summary.proved + r.summary.violated + r.summary.unprovable + r.summary.skipped);
  assert.equal(r.summary.total, r.denominator);
  assert.equal(r.witness === null, r.verdict !== 'violated');
  assert.equal(r.summary.witnessCount, r.verdict === 'violated' ? 1 : 0);
  assert.equal(r.runId, `wtd-${sha256(canonicalJson(input)).slice(0, 16)}`);
  assert.equal(JSON.stringify(r).includes('generatedAt'), false);
  assert.equal(JSON.stringify(r).includes('timestamp'), false);
  if (r.witness) {
    assert.deepEqual(Object.keys(r.witness).filter((k) => !WITNESS_KEYS.includes(k)), []);
  }
}

// ---------------- 封闭契约与六项差分 ----------------

test('closed sets match pinned contract exactly', () => {
  assert.deepEqual([...ITEM_IDS], ['WFD-04', 'WFD-05', 'WFD-06', 'WFD-07', 'TFD-08', 'TFD-09']);
  assert.deepEqual([...REASONS], [
    'non-projectable', 'empty-denominator', 'no-signal-emitters', 'guard-table-absent',
    'model-mismatch', 'expected-mismatch', 'guard-mismatch', 'bound-exceeded',
  ]);
  assert.deepEqual([...ALIASES], [
    'none', 'warn-cap-removed', 'assignment-heuristic', 'signal-emitters-empty', 'guard-polarity-inverted',
  ]);
  assert.deepEqual([...VERDICTS], ['proved', 'violated', 'unprovable', 'skipped']);
  assert.deepEqual([...APPROX], ['exact', 'over', 'under']);
  assert.deepEqual([...POLARITY], ['safety', 'reach']);
});

test('diff-valid fixture: all six items + exhaustive guard reconciliation → proved 7/7', async () => {
  const input = validateInput(await readJson(path.join(FIX, 'diff-valid.json')));
  const r = await diff(input);
  assertClosedReport(r, input);
  assert.equal(r.verdict, 'proved');
  assert.equal(r.reason, null);
  assert.equal(r.denominator, 7);
  assert.equal(r.summary.proved, 7);
  assert.equal(r.approx, 'over'); // WFD-05 or-shadowing / WFD-07 heuristic
  assert.equal(r.alias, 'warn-cap-removed');
  assert.equal(r.witness, null);
  assert.equal(gateDecision(r), 'advisory');
  assert.equal(r.runId, runIdFromInput(input));
});

test('diff-divergent fixture: all six items fail + guard table truncated → violated replayable', async () => {
  const input = validateInput(await readJson(path.join(FIX, 'diff-divergent.json')));
  const r = await diff(input);
  assertClosedReport(r, input);
  assert.equal(r.verdict, 'violated');
  assert.equal(r.reason, 'expected-mismatch');
  assert.equal(r.summary.violated, 6); // 6 items violated, guardTable missing pair also violated → see below
  assert.equal(await replayWitness(r.witness, { input }), true);
  await assert.rejects(
    () => replayWitness({ ...r.witness, actual: { forged: true } }, { input }),
    (e) => e instanceof DifferentialError && e.code === 'E_WITNESS_REPLAY',
  );
});

test('WFD-04 join waitStepNames derived graph predecessors (positive & negative)', async () => {
  const pos = inputFor('valid', [item('WFD-04', { joins: [{ name: 'j', waitStepNames: ['a', 'b'] }] })]);
  assert.equal((await diff(pos)).verdict, 'proved');
  const bad = inputFor('valid', [item('WFD-04', { joins: [{ name: 'j', waitStepNames: ['a'] }] })]);
  const r = await diff(bad);
  assert.equal(r.verdict, 'violated');
  assert.equal(r.reason, 'expected-mismatch');
  assert.equal(r.witness.itemId, 'WFD-04');
  assert.equal(await replayWitness(r.witness, { input: bad }), true);
  // 显式 waitStepNames 与图前驱不一致 → model-mismatch
  const m = await model('valid', 'wfd-04');
  const inconsistent = await diff(pos, {
    modelsByPath: { [pos.items[0].modelPath]: { schema: 'wf-task-differential-model-v1', kind: 'wf', facts: { ...m.facts, joins: [{ name: 'j', waitStepNames: ['a'] }] } } },
  });
  assert.equal(inconsistent.verdict, 'violated');
  assert.equal(inconsistent.reason, 'model-mismatch');
});

test('WFD-05 splitType and/or multi-edge first-match shadowing', async () => {
  const pos = inputFor('valid', [item('WFD-05', {
    splits: [
      { name: 's-and', splitType: 'and', effectiveTargets: ['a', 'b'], shadowed: [] },
      { name: 's-or', splitType: 'or', effectiveTargets: ['x'], shadowed: ['y'] },
    ],
  }, { approx: 'over', polarity: 'reach' })]);
  const ok = await diff(pos);
  assert.equal(ok.verdict, 'proved');
  assert.equal(ok.alias, 'warn-cap-removed');
  assert.equal(ok.approx, 'over');
  const bad = inputFor('valid', [item('WFD-05', { splits: [] }, { approx: 'over', polarity: 'reach' })]);
  const r = await diff(bad);
  assert.equal(r.verdict, 'violated');
  assert.equal(r.reason, 'expected-mismatch');
  assert.equal(r.approx, 'over');
  assert.equal(gateDecision(r), 'advisory');
});

test('WFD-06 no-signal-emitters skipped and signal reconciliation positive/negative', async () => {
  const zero = inputFor('valid', [item('WFD-06', {})]);
  const r0 = await diff(zero, {
    modelsByPath: { [zero.items[0].modelPath]: { schema: 'wf-task-differential-model-v1', kind: 'wf', facts: { signalEmitters: [], waitSignals: ['sig-a'] } } },
  });
  assert.equal(r0.verdict, 'skipped');
  assert.equal(r0.reason, 'no-signal-emitters');
  assert.equal(r0.alias, 'signal-emitters-empty');
  assert.equal(r0.witness, null);
  assert.equal(r0.summary.skipped, 2); // WFD-06 + guardTable absent

  const pos = inputFor('valid', [item('WFD-06', { unmatchedEmitters: [], unmatchedWaits: [] })]);
  const ok = await diff(pos);
  assert.equal(ok.summary.proved, 1);
  assert.equal(ok.summary.skipped, 1);
  assert.equal(ok.verdict, 'proved');
  const mismatch = inputFor('divergent', [item('WFD-06', { unmatchedEmitters: [], unmatchedWaits: [] })]);
  const bad = await diff(mismatch);
  assert.equal(bad.verdict, 'violated');
  assert.equal(bad.reason, 'expected-mismatch');
  assert.equal(bad.approx, 'exact');
});

test('WFD-07 assignment/actors heuristic approx=over with dangling refs and missing assignment', async () => {
  const badIn = inputFor('divergent', [item('WFD-07', { danglingActorRefs: [], missingAssignment: [] }, { approx: 'over' })]);
  const bad = await diff(badIn);
  assert.equal(bad.verdict, 'violated');
  assert.equal(bad.alias, 'assignment-heuristic');
  assert.equal(bad.approx, 'over');
  assert.equal(gateDecision(bad), 'advisory');
  assert.equal(bad.witness.actual.missingAssignment[0], 'manual-1');
  const okIn = inputFor('divergent', [item('WFD-07', { danglingActorRefs: [], missingAssignment: ['manual-1'] }, { approx: 'over' })]);
  const ok = await diff(okIn);
  assert.equal(ok.summary.proved, 1);
  assert.equal(ok.alias, 'assignment-heuristic');
});

test('TFD-08 choose otherwise / if else / case match shadowing positive & negative', async () => {
  const want = { missingOtherwise: [], missingElse: [], shadowedMatches: [] };
  const bad = await diff(inputFor('divergent', [item('TFD-08', want)]));
  assert.equal(bad.verdict, 'violated');
  assert.equal(bad.approx, 'exact');
  assert.deepEqual(bad.witness.actual.shadowedMatches, ['c1:x == 1']);
  assert.deepEqual(bad.witness.actual.missingOtherwise, ['c1']);
  assert.deepEqual(bad.witness.actual.missingElse, ['i1']);
  assert.equal(gateDecision(bad), 'blocked');
  const ok = await diff(inputFor('valid', [item('TFD-08', want)]));
  assert.equal(ok.summary.proved, 1);
});

test('TFD-09 maxRetryCount non-negative and persistVars/saveState recovery', async () => {
  const want = { retryValid: true, recoveryConsistent: true, recoveryIssues: [] };
  const bad = await diff(inputFor('divergent', [item('TFD-09', want)]));
  assert.equal(bad.verdict, 'violated');
  assert.equal(bad.reason, 'model-mismatch');
  assert.equal(bad.witness.actual.maxRetryCount, -1);
  const ok = await diff(inputFor('valid', [item('TFD-09', want)]));
  assert.equal(ok.summary.proved, 1);
});

// ---------------- Bean 守卫穷举与 witness 重放 ----------------

test('guard table absent → skipped(guard-table-absent), never proved', async () => {
  const input = validateInput({ schema: INPUT_SCHEMA, items: [] });
  const r = await diff(input);
  assertClosedReport(r, input);
  assert.equal(r.verdict, 'skipped');
  assert.equal(r.reason, 'guard-table-absent');
  assert.equal(r.denominator, 1);
  assert.equal(r.summary.skipped, 1);
  assert.equal(r.witness, null);
});

test('guard table exhaustive assertCan* × (state domain ∪ {null}) reconciliation', async () => {
  const gt = await readJson(path.join(FIX, 'guard-table.json'));
  assert.equal(gt.schema, GUARD_TABLE_SCHEMA);
  const gi = indexGuardTable(gt);
  assert.deepEqual(gi.methods, [
    'ErpPurOrderBean:assertCanApprove', 'ErpPurOrderBean:assertCanSubmit',
    'ErpSalOrderBean:assertCanApprove', 'ErpSalOrderBean:assertCanSubmit',
  ]);
  assert.deepEqual(gi.stateDomain, ['APPROVED', 'DRAFT']);
  assert.equal(gi.totalExpected, 4 * 3); // 4 methods × (2 states + null) = 12
  assert.deepEqual(gi.missing, []);
  assert.deepEqual(gi.duplicates, []);
  assert.deepEqual(gi.invalid, []);

  const input = { schema: INPUT_SCHEMA, items: [], guardTable: gt };
  const ok = await diff(input);
  assert.equal(ok.verdict, 'proved');
  assert.equal(ok.denominator, 1);
  assert.equal(ok.summary.proved, 1);

  const deficient = { ...gt, records: gt.records.slice(0, 11) };
  const badInput = { schema: INPUT_SCHEMA, items: [], guardTable: deficient };
  const bad = await diff(badInput);
  assert.equal(bad.verdict, 'violated');
  assert.equal(bad.reason, 'guard-mismatch');
  assert.equal(bad.witness.itemId, 'guardTable');
  assert.equal(await replayGuardWitness(bad.witness, badInput), true);
  await assert.rejects(
    async () => replayGuardWitness({ ...bad.witness, actual: { forged: true } }, badInput),
    (e) => e instanceof DifferentialError && e.code === 'E_WITNESS_REPLAY',
  );

  const badError = { ...gt, records: gt.records.map((r, i) => i === 0 ? { bean: r.bean, method: r.method, state: r.state, outcome: 'denied' } : r) };
  const err = await diff({ schema: INPUT_SCHEMA, items: [], guardTable: badError });
  assert.equal(err.verdict, 'violated');
  assert.equal(err.reason, 'guard-mismatch');
});

test('guard allowed/denied expected outcomes + guard-polarity-inverted alias', async () => {
  const gt = await readJson(path.join(FIX, 'guard-table.json'));
  const key = 'ErpSalOrderBean:assertCanSubmit@DRAFT';
  const okInput = inputFor('valid', [item('TFD-08', {}, { guardOutcomes: { [key]: 'allowed' } })], gt);
  const ok = await diff(okInput);
  assert.equal(ok.verdict, 'proved');
  assert.equal(ok.summary.proved, 2); // item + exhaustive guardTable reconciliation

  const invertedRecords = gt.records.map((r) => `${r.bean}:${r.method}@${r.state}` === key
    ? { ...r, outcome: 'denied', errorCode: 'ErpSalErrors.DENIED' } : r);
  const badInput = inputFor('valid', [item('TFD-08', {}, { guardOutcomes: { [key]: 'allowed' } })], { ...gt, records: invertedRecords });
  const bad = await diff(badInput);
  assert.equal(bad.verdict, 'violated');
  assert.equal(bad.reason, 'guard-mismatch');
  assert.equal(bad.alias, 'guard-polarity-inverted');
  if (bad.witness.itemId === 'guardTable') {
    assert.equal(await replayGuardWitness(bad.witness, badInput), true);
  } else {
    assert.equal(await replayWitness(bad.witness, { input: badInput }), true);
  }
});

// ---------------- WARN 封顶取消门禁与 skipped 纪律 ----------------

test('WARN-cap removal gate: violated ∧ approx:exact blocks; approx:over only advisory', async () => {
  const it = item('TFD-08', { missingOtherwise: [], missingElse: [], shadowedMatches: [] });
  const blocked = await diff(inputFor('divergent', [it]));
  assert.equal(blocked.verdict, 'violated');
  assert.equal(blocked.approx, 'exact');
  assert.equal(gateDecision(blocked), 'blocked');

  const heuristic = item('WFD-07', { danglingActorRefs: [], missingAssignment: [] }, { approx: 'over' });
  const advisory = await diff(inputFor('divergent', [heuristic]));
  assert.equal(advisory.verdict, 'violated');
  assert.equal(advisory.approx, 'over');
  assert.equal(gateDecision(advisory), 'advisory');
});

test('zero denominator and missing model never report proved', async () => {
  const empty = await diff({ schema: INPUT_SCHEMA, items: [] });
  assert.equal(empty.verdict, 'skipped');
  assert.equal(empty.reason, 'guard-table-absent');
  assert.equal(empty.denominator, 1);
  const missing = inputFor('valid', [item('WFD-04', { joins: [] })]);
  missing.items[0].modelPath = 'tools/tests/fixtures/fsm-wftask-differential/models-valid/does-not-exist.json';
  const r = await diff(missing);
  assert.equal(r.verdict, 'skipped');
  assert.equal(r.reason, 'non-projectable');
  assert.equal(r.witness, null);
});

test('closed-key rejection and protected analyzed/ refusal', async () => {
  await assert.rejects(async () => validateInput({ schema: INPUT_SCHEMA, items: [], extra: 1 }),
    (e) => e instanceof DifferentialError && e.code === 'E_SCHEMA');
  await assert.rejects(async () => validateInput({ schema: 'wrong', items: [] }),
    (e) => e instanceof DifferentialError && e.code === 'E_SCHEMA');
  await assert.rejects(async () => validateInput({ schema: INPUT_SCHEMA, items: [{ ...item('WFD-04', {}), id: 'WFD-99' }] }),
    (e) => e instanceof DifferentialError && e.code === 'E_SCHEMA');
  assert.equal(isProtectedOut('analyzed/erp-codegraph/x.json'), true);
  assert.equal(isProtectedOut('/Volumes/data2/app/nop-app-kms/analyzed/x.json'), true);
  assert.equal(isProtectedOut('_tmp/wi10/diff.json'), false);
});

// ---------------- 双口径普查 ----------------

test('census-dual-scope-v1 explains withExemptions - withoutExemptions delta', async () => {
  const census = await readJson(path.join(FIX, 'census-valid.json'));
  const r = censusDualScope(census);
  assert.deepEqual(Object.keys(r).sort(), [...CENSUS_DUAL_KEYS].sort());
  assert.equal(r.schema, CENSUS_DUAL_SCHEMA);
  assert.equal(r.runId, `cds-${sha256(canonicalJson(census)).slice(0, 16)}`);
  assert.equal(r.withExemptions, 434);
  assert.equal(r.withoutExemptions, 370);
  assert.equal(r.total, 434);
  assert.equal(r.delta.length, 1);
  assert.deepEqual(r.delta[0], {
    kind: 'wf', repo: 'nop-entropy', withExemptions: 148, withoutExemptions: 84,
    delta: 64, reason: '_dump-copy-exemption',
  });
  assert.equal(r.delta.reduce((s, d) => s + d.delta, 0), r.withExemptions - r.withoutExemptions);
  assert.equal(JSON.stringify(r).includes('generatedAt'), false);
});

// ---------------- 确定性与 CLI exit 表 ----------------

test('determinism: repeated diff and census-dual produce byte-identical output', async () => {
  const input = await readJson(path.join(FIX, 'diff-valid.json'));
  assert.equal(canonicalJson(await diff(input)), canonicalJson(await diff(input)));
  const census = await readJson(path.join(FIX, 'census-valid.json'));
  assert.equal(canonicalJson(censusDualScope(census)), canonicalJson(censusDualScope(census)));
});

test('CLI exit table: 0 (valid/census/violated advisory), 1 (violated ∧ exact --strict), 2 (usage/IO/schema/analyzed)', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'wi10-cli-'));
  try {
    const valid = path.join(FIX, 'diff-valid.json');
    const divergent = path.join(FIX, 'diff-divergent.json');
    const census = path.join(FIX, 'census-valid.json');
    const blockedInput = path.join(tmp, 'blocked.json');
    const div = await readJson(divergent);
    await writeFile(blockedInput, JSON.stringify({
      schema: INPUT_SCHEMA,
      items: [div.items.find((i) => i.id === 'TFD-08')],
    }), 'utf8');

    let r = runCli(['diff', '--input', valid, '--strict', '--out', path.join(tmp, 'diff.json')]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(await readFile(path.join(tmp, 'diff.json'), 'utf8')).verdict, 'proved');

    r = runCli(['census-dual', '--input', census, '--out', path.join(tmp, 'census.json')]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(await readFile(path.join(tmp, 'census.json'), 'utf8')).schema, CENSUS_DUAL_SCHEMA);

    // violated ∧ approx:over 且 --strict → 0（如实呈现不阻塞）
    r = runCli(['diff', '--input', divergent, '--strict']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).verdict, 'violated');

    // violated ∧ approx:exact 且 --strict → 1；不带 --strict → 0
    r = runCli(['diff', '--input', blockedInput, '--strict']);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(JSON.parse(r.stdout).approx, 'exact');
    assert.equal(JSON.parse(r.stdout).verdict, 'violated');
    r = runCli(['diff', '--input', blockedInput]);
    assert.equal(r.status, 0, r.stderr);

    // exit 2: usage / 缺输入 / 封闭键错 / analyzed/ 写
    assert.equal(runCli([]).status, 2);
    assert.equal(runCli(['unknown', '--input', valid]).status, 2);
    assert.equal(runCli(['diff', '--input', path.join(tmp, 'missing.json')]).status, 2);
    assert.equal(runCli(['diff', '--input', valid, '--out', 'analyzed/erp-codegraph/x.json']).status, 2);
    const badSchema = path.join(tmp, 'bad.json');
    await writeFile(badSchema, JSON.stringify({ schema: 'bad', items: [] }), 'utf8');
    assert.equal(runCli(['diff', '--input', badSchema]).status, 2);
    assert.equal(runCli(['census-dual', '--input', badSchema]).status, 2);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
