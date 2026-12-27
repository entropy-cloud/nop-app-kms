import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALIASES, APPROX, DifferentialError, LOAD_DIFF_SCHEMA, REASONS, REPORT_KEYS,
  SNAPSHOT_SCHEMA, STEP_DIFF_SCHEMA, STEP_KINDS, SUMMARY_KEYS, TRACE_SCHEMA, VERDICTS,
  isProtectedOut, loadDiff, normalizedHash, normalizedView, replayLoadWitness,
  replayWitness, runIdFromInput, stepDiff, validateTrace,
} from '../fsm-lib/runtime-differential.mjs';
import { canonicalJson, sha256 } from '../semantic-core/lexer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(__dirname, 'fixtures', 'fsm-runtime-differential');
const CLI = path.join(__dirname, '..', 'fsm-lib', 'runtime-differential-cli.mjs');
const ERP_CORPUS = '/Volumes/data2/app/nop-app-erp/state-machines';
const ERP_XDEF = '/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef';
const XDEF_PATH = ERP_XDEF;

const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));
const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

function assertClosedReport(r, schema, inputHashObj) {
  assert.deepEqual(Object.keys(r).sort(), [...REPORT_KEYS].sort());
  assert.equal(r.schema, schema);
  assert.ok(VERDICTS.includes(r.verdict));
  assert.ok(r.reason === null || REASONS.includes(r.reason));
  assert.ok(APPROX.includes(r.approx));
  assert.ok(ALIASES.includes(r.alias));
  assert.deepEqual(Object.keys(r.summary).sort(), [...SUMMARY_KEYS].sort());
  assert.equal(r.summary.total, r.summary.proved + r.summary.violated + r.summary.unprovable + r.summary.skipped);
  assert.equal(r.witness === null, r.verdict !== 'violated');
  assert.equal(r.summary.witnessCount, r.verdict === 'violated' ? 1 : 0);
  assert.match(r.runId, /^rd-[0-9a-f]{16}$/);
  if (inputHashObj) assert.equal(r.runId, `rd-${sha256(canonicalJson(inputHashObj)).slice(0, 16)}`);
  assert.equal(JSON.stringify(r).includes('generatedAt'), false);
  assert.equal(JSON.stringify(r).includes('timestamp'), false);
}

// ---------------- ① load-diff ----------------

test('load-diff: real 107 .fsm.xml corpus reconciles against controlled snapshot', async () => {
  const snapshot = await readJson(path.join(FIX, 'load-snapshot.json'));
  assert.equal(snapshot.schema, SNAPSHOT_SCHEMA);
  assert.equal(Object.keys(snapshot.models).length, 107);
  const r = await loadDiff({ corpus: ERP_CORPUS, xdef: ERP_XDEF, snapshot });
  assertClosedReport(r, LOAD_DIFF_SCHEMA);
  assert.equal(r.verdict, 'proved');
  assert.equal(r.denominator, 107);
  assert.equal(r.summary.proved, 107);
  assert.equal(r.summary.violated, 0);
  assert.equal(r.approx, 'exact');
  assert.equal(r.alias, 'none');
  assert.equal(r.reason, null);
  assert.equal(r.runId, runIdFromInput({ mode: 'load-diff', corpus: ERP_CORPUS, xdef: ERP_XDEF, snapshot }));
});

test('load-diff: missing snapshot / empty snapshots / zero denominator never prove', async () => {
  const missing = await loadDiff({ corpus: ERP_CORPUS, xdef: ERP_XDEF, snapshot: null });
  assertClosedReport(missing, LOAD_DIFF_SCHEMA);
  assert.equal(missing.verdict, 'skipped');
  assert.equal(missing.reason, 'non-projectable');
  assert.equal(missing.denominator, 0);
  assert.equal(missing.witness, null);

  const emptySnap = await loadDiff({ corpus: ERP_CORPUS, xdef: ERP_XDEF, snapshot: { schema: SNAPSHOT_SCHEMA, models: {} } });
  assert.equal(emptySnap.verdict, 'skipped');
  assert.equal(emptySnap.reason, 'no-snapshot');

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'wi9-empty-'));
  try {
    const noCorpus = await loadDiff({
      corpus: tmp, xdef: ERP_XDEF,
      snapshot: { schema: SNAPSHOT_SCHEMA, models: { 'ghost.fsm.xml': { normalizedHash: 'x' } } },
    });
    assert.equal(noCorpus.verdict, 'skipped');
    assert.equal(noCorpus.reason, 'empty-denominator');
    assert.equal(noCorpus.denominator, 0);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('load-diff: tampered snapshot → violated(load-mismatch) with replayable witness; tampered witness fail-loud', async () => {
  const xdefText = await readFile(ERP_XDEF, 'utf8');
  const rel = 'sal-approval.fsm.xml';
  const xmlByRel = { [rel]: await readFile(path.join(ERP_CORPUS, rel), 'utf8') };
  const { loadXdsl } = await import('../xdsl-loader.mjs');
  const { normalizeModel } = await import('../fsm-lib/semantics.mjs');
  const { data } = loadXdsl(xdefText, xmlByRel[rel]);
  const view = normalizedView(normalizeModel({ data }));
  const snapshot = {
    schema: SNAPSHOT_SCHEMA,
    models: { [rel]: { normalizedHash: normalizedHash(view) } },
  };
  const ok = await loadDiff({ corpus: FIX, xdef: ERP_XDEF, snapshot, xdefText, xmlByRel });
  assert.equal(ok.verdict, 'proved');
  assert.equal(ok.denominator, 1);

  const tampered = {
    schema: SNAPSHOT_SCHEMA,
    models: { [rel]: { normalizedHash: '0'.repeat(64) } },
  };
  const bad = await loadDiff({ corpus: FIX, xdef: ERP_XDEF, snapshot: tampered, xdefText, xmlByRel });
  assertClosedReport(bad, LOAD_DIFF_SCHEMA);
  assert.equal(bad.verdict, 'violated');
  assert.equal(bad.reason, 'load-mismatch');
  assert.equal(bad.witness.event, rel);
  assert.equal(await replayLoadWitness(bad.witness, { snapshot: tampered.models, xdefText, xmlByRel, rel }), true);
  await assert.rejects(
    () => replayLoadWitness(bad.witness, { snapshot: snapshot.models, xdefText, xmlByRel, rel }),
    (e) => e instanceof DifferentialError && e.code === 'E_WITNESS_REPLAY',
  );
});

// ---------------- ③ step-diff ----------------

test('step-diff: trace-valid proves five step kinds plus transitionId and guardEvalResult', async () => {
  const trace = await readJson(path.join(FIX, 'trace-valid.json'));
  const r = await stepDiff({ trace, tracePath: path.join(FIX, 'trace-valid.json') });
  assertClosedReport(r, STEP_DIFF_SCHEMA);
  assert.equal(r.verdict, 'proved');
  assert.equal(r.denominator, 8);
  assert.equal(r.summary.proved, 8);
  assert.equal(r.alias, 'none');
  assert.equal(r.approx, 'over'); // guardEvalResult 注入与 guard-error 属保守过近似
  assert.deepEqual(new Set(trace.steps.map((s) => s.expectedKind)), new Set([
    'transition', 'guard-error', 'error:no-transition-for-event',
    'error:undefined-state', 'error:unknown-state-value',
  ]));
});

test('step-diff: trace-swallow proves ignored (sixth step kind) with exact-vs-over discipline', async () => {
  const trace = await readJson(path.join(FIX, 'trace-swallow.json'));
  const r = await stepDiff({ trace, tracePath: path.join(FIX, 'trace-swallow.json') });
  assert.equal(r.verdict, 'proved');
  assert.equal(r.summary.proved, 4);
  assert.ok(trace.steps.some((s) => s.expectedKind === 'ignored'));
  const exactTrace = {
    ...trace,
    steps: [
      { state: 'A', event: 'go', expectedKind: 'transition', transitionId: 't_go' },
      { state: 'A', event: 'nope', expectedKind: 'ignored' },
    ],
  };
  const exact = await stepDiff({ trace: exactTrace });
  assert.equal(exact.verdict, 'proved');
  assert.equal(exact.approx, 'exact');
});

test('step-diff: divergent trace yields four aliases, violated witness and independent replay', async () => {
  const trace = await readJson(path.join(FIX, 'trace-divergent.json'));
  const r = await stepDiff({ trace, tracePath: path.join(FIX, 'trace-divergent.json') });
  assertClosedReport(r, STEP_DIFF_SCHEMA);
  assert.equal(r.verdict, 'violated');
  assert.equal(r.reason, 'transition-id-mismatch');
  assert.equal(r.summary.aliasCount, 4);
  assert.equal(r.summary.violated, 2);
  assert.equal(r.approx, 'over');
  assert.ok(ALIASES.includes(r.alias) && r.alias !== 'none');
  assert.deepEqual(Object.keys(r.witness).sort(), ['actualKind', 'event', 'expectedKind', 'state', 'transitionId']);
  assert.equal(await replayWitness(r.witness, { trace }), true);

  // 四种别名全覆盖
  const { resolveAlias } = await import('../fsm-lib/runtime-differential.mjs');
  const { loadXdsl } = await import('../xdsl-loader.mjs');
  const { normalizeModel } = await import('../fsm-lib/semantics.mjs');
  const xdefText = await readFile(XDEF_PATH, 'utf8');
  const xmlText = await readFile(path.join(FIX, 'model-strict.fsm.xml'), 'utf8');
  const model = normalizeModel({ data: loadXdsl(xdefText, xmlText).data });
  const cases = [
    [{ state: 'A', event: 'nope', expectedKind: 'ignored' }, 'swallow-vs-ignored'],
    [{ state: 'C', event: 'bad', expectedKind: 'error:unknown-state-value' }, 'unknown-state-vs-undefined-state'],
    [{ state: 'B', event: 'approve', expectedKind: 'error:no-transition-for-event' }, 'guard-exception-vs-guard-error'],
    [{ state: 'A', event: 'ping', expectedKind: 'ignored' }, 'kind-alias'],
  ];
  for (const [st, expectedAlias] of cases) {
    const { step } = await import('../fsm-lib/semantics.mjs');
    assert.equal(resolveAlias(st, step(model, st.state, st.event, { guardEval: () => { throw new Error('nondomain'); } }), model), expectedAlias);
    const single = await stepDiff({ trace: { ...trace, steps: [st] }, xdefText, xmlText });
    assert.equal(single.summary.aliasCount, 1);
    assert.equal(single.alias, expectedAlias);
    assert.equal(single.verdict, 'proved');
    assert.equal(single.approx, 'over');
  }
});

test('witness replay: tampering fails loud (actualKind / expectedKind / transitionId / state)', async () => {
  const trace = await readJson(path.join(FIX, 'trace-divergent.json'));
  const xdefText = await readFile(XDEF_PATH, 'utf8');
  const xmlText = await readFile(path.join(FIX, 'model-strict.fsm.xml'), 'utf8');
  const { loadXdsl } = await import('../xdsl-loader.mjs');
  const { normalizeModel } = await import('../fsm-lib/semantics.mjs');
  const model = normalizeModel({ data: loadXdsl(xdefText, xmlText).data });
  const w = { state: 'A', event: 'go', expectedKind: 'transition', actualKind: 'transition', transitionId: 't_wrong' };
  assert.equal(await replayWitness(w, { trace, model }), true);
  const tamperings = [
    { ...w, actualKind: 'ignored' },
    { ...w, expectedKind: 'guard-error' },
    { ...w, transitionId: 't_go' },
    { ...w, state: 'B' },
    { ...w, event: 'nope' },
  ];
  for (const bad of tamperings) {
    await assert.rejects(() => replayWitness(bad, { trace, model }),
      (e) => e instanceof DifferentialError && e.code === 'E_WITNESS_REPLAY');
  }
  await assert.rejects(() => replayWitness({ state: 'A', event: 'go', expectedKind: 'transition', actualKind: 'transition' }, { trace, model }),
    (e) => e instanceof DifferentialError && e.code === 'E_WITNESS_REPLAY');
});

test('step-diff: skipped on empty snapshots/steps and unprovable on bound-exceeded', async () => {
  const trace = await readJson(path.join(FIX, 'trace-valid.json'));
  for (const t of [{ ...trace, steps: [] }, { ...trace, snapshots: [] }]) {
    const r = await stepDiff({ trace: t });
    assert.equal(r.verdict, 'skipped');
    assert.equal(r.reason, 'no-snapshot');
    assert.equal(r.witness, null);
    assert.equal(r.summary.total, 0);
  }
  const huge = { ...trace, steps: Array.from({ length: 10001 }, () => trace.steps[0]) };
  const bound = await stepDiff({ trace: huge });
  assert.equal(bound.verdict, 'unprovable');
  assert.equal(bound.reason, 'bound-exceeded');
  assert.equal(bound.witness, null);
});

test('determinism and closed-key schema discipline', async () => {
  const trace = await readJson(path.join(FIX, 'trace-valid.json'));
  const a = await stepDiff({ trace, tracePath: FIX });
  const b = await stepDiff({ trace, tracePath: FIX });
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(a.runId, `rd-${sha256(canonicalJson({ mode: 'step-diff', tracePath: FIX, trace })).slice(0, 16)}`);
  assert.throws(() => validateTrace({ ...trace, extra: 1 }), (e) => e instanceof DifferentialError && e.code === 'E_SCHEMA');
  assert.throws(() => validateTrace({ ...trace, schema: 'runtime-trace-v0' }), (e) => e instanceof DifferentialError && e.code === 'E_SCHEMA');
  assert.throws(() => validateTrace({ ...trace, steps: [{ ...trace.steps[0], expectedKind: 'bogus' }] }),
    (e) => e instanceof DifferentialError && e.code === 'E_SCHEMA');
  assert.throws(() => validateTrace({ ...trace, steps: [{ ...trace.steps[0], guardEvalResult: 'yes' }] }),
    (e) => e instanceof DifferentialError && e.code === 'E_SCHEMA');
});

// ---------------- CLI ----------------

test('CLI: exit table and analyzed/ protection', async () => {
  assert.equal(isProtectedOut('analyzed/x.json'), true);
  assert.equal(isProtectedOut('./analyzed/wi9/x.json'), true);
  assert.equal(isProtectedOut(path.join(process.cwd(), 'analyzed', 'x.json')), true);
  assert.equal(isProtectedOut('_tmp/wi9/load.json'), false);

  const traceValid = path.join(FIX, 'trace-valid.json');
  const traceDivergent = path.join(FIX, 'trace-divergent.json');
  const loadArgs = ['load-diff', '--corpus', ERP_CORPUS, '--xdef', ERP_XDEF,
    '--snapshot', path.join(FIX, 'load-snapshot.json')];
  assert.equal(runCli([]).status, 2, 'usage');
  assert.equal(runCli(['bogus']).status, 2, 'unknown mode');
  assert.equal(runCli(['step-diff']).status, 2, 'missing --trace');
  assert.equal(runCli(['step-diff', '--trace', path.join(FIX, 'missing.json')]).status, 2, 'missing input');
  assert.equal(runCli(['step-diff', '--trace', traceValid, '--out', 'analyzed/wi9/step.json']).status, 2, 'protected out');
  assert.equal(runCli(['step-diff', '--trace', traceValid, '--out', 'analyzed']).status, 2, 'protected out bare');

  const badSchema = path.join(FIX, 'trace-valid.json');
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'wi9-cli-'));
  try {
    const badFile = path.join(tmp, 'bad.json');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(badFile, JSON.stringify({ ...(await readJson(badSchema)), unexpected: true }), 'utf8');
    assert.equal(runCli(['step-diff', '--trace', badFile]).status, 2, 'closed-key violation');
    const outFile = path.join(tmp, 'out.json');
    const load = runCli([...loadArgs, '--out', outFile, '--strict']);
    assert.equal(load.status, 0);
    const loadReport = JSON.parse(await readFile(outFile, 'utf8'));
    assert.equal(loadReport.denominator, 107);
    assert.equal(loadReport.verdict, 'proved');
    assert.equal(runCli(['step-diff', '--trace', traceValid, '--strict', '--out', path.join(tmp, 'valid.json')]).status, 0);
    assert.equal(runCli(['step-diff', '--trace', traceDivergent]).status, 0, 'violated without strict');
    assert.equal(runCli(['step-diff', '--trace', traceDivergent, '--strict']).status, 1, 'violated with strict');
    const skipped = runCli(['load-diff', '--corpus', ERP_CORPUS, '--xdef', ERP_XDEF,
      '--snapshot', path.join(tmp, 'no-snapshot.json')]);
    assert.equal(skipped.status, 0);
    assert.equal(JSON.parse(skipped.stdout).reason, 'non-projectable');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
