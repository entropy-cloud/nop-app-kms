/**
 * harness13-truth-rejudge.test.mjs — M8-WI27 ①③ 真值重判台账契约测试。
 *
 * 1. 临时夹具（永远运行）：共享 manifest reader 的单一实现/只读性；台账封闭键、runId
 *    重算、load/step proved、kinds/coverage 逐条对 trace.steps、双跑逐字节一致。
 * 2. CLI 反例（临时夹具，永远运行）：--check 篡改 → exit 1；缺 ledger / 缺 manifest /
 *    缺 trace → fail-loud；--out analyzed/ → exit 2 且零写入；usage → exit 2。
 * 3. 真实 `_tmp/wi23/traces`（缺 manifest：WI23_TRACE_REQUIRED=1 时 fail-loud，否则明确
 *    skip 并打印重采集命令）：提交内台账与真实 trace.steps 全量对账、--check exit 0、
 *    107/107 load、2364/2364 step、六类分布、唯一 OOV 格、3 个 approx-over report。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp, rm, cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256, compareUtf8 } from '../semantic-core/lexer.mjs';
import {
  STEP_KINDS, normalizedView,
} from '../fsm-lib/runtime-differential.mjs';
import { loadXdsl } from '../xdsl-loader.mjs';
import { normalizeModel, step } from '../fsm-lib/semantics.mjs';
import {
  readTraceManifest, TRACE_MANIFEST_SCHEMA, TRACE_MANIFEST_KEYS, ENTROPY_BASE_PIN,
} from '../fsm-lib/runtime-trace-manifest.mjs';
import { TRUTH_REJUDGE_SCHEMA, TRUTH_REJUDGE_KEYS } from '../fsm-lib/runtime-truth-rejudge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..', '..');
const CLI = path.join(REPO, 'tools', 'fsm-lib', 'runtime-truth-rejudge.mjs');
const REJUDGE_SRC = path.join(REPO, 'tools', 'fsm-lib', 'runtime-truth-rejudge.mjs');
const GATE_SRC = path.join(REPO, 'tools', 'fsm-lib', 'runtime-real-gate.mjs');
const READER_SRC = path.join(REPO, 'tools', 'fsm-lib', 'runtime-trace-manifest.mjs');
const ERP_XDEF = '/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef';
const REAL_TRACES = '_tmp/wi23/traces';
const LEDGER = 'tools/data/fsm-runtime/harness13-truth-rejudge-v1.json';
const TRACE_REQUIRED = process.env.WI23_TRACE_REQUIRED === '1';
const NO_SUCH_STATE = '__WI26_NO_SUCH_STATE__';
const NO_MATCH_EVENT = '__wi26_no_match__';
const REBUILD = [
  'cd /Users/abc/app/nop-entropy-wt/nop-entropy-wi23-fsm-harness',
  'mvn -q -pl nop-utils/nop-fsm test -Dtest=FsmRuntimeTraceCollector \\',
  '  -Derp.fsm.corpus=/Volumes/data2/app/nop-app-erp/state-machines \\',
  '  -Derp.fsm.xdef=/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef \\',
  '  -Dwi23.trace.out=/Volumes/data2/app/nop-app-kms/_tmp/wi23/traces',
].join('\n');

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
}

const SYNTH_MODEL = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<state-machine initial="A" stateProp="status" stateValueType="string" ignoreUnknownTransition="false"',
  '               x:schema="/nop/schema/biz/state-machine.xdef">',
  '  <state id="A"><transition id="t_go" event="go" target="B"/></state>',
  '  <state id="B"/>',
  '</state-machine>',
  '',
].join('\n');

/**
 * Build a tiny but fully provenance-valid WI26-shaped truth fixture in a temp dir:
 * 1 model (A -go-> B), leaf/event matrix + 1 unknown-state probe, snapshot from the
 * real erp state-machine xdef via loadXdsl/normalizeModel.
 */
async function makeTruthFixture(root) {
  const corpus = path.join(root, 'corpus');
  const traces = path.join(root, 'traces');
  await mkdir(corpus, { recursive: true });
  await mkdir(traces, { recursive: true });
  const xdefPath = path.join(root, 'state-machine.xdef');
  await cp(ERP_XDEF, xdefPath);
  const modelPath = path.join(corpus, 'mini.fsm.xml');
  await writeFile(modelPath, SYNTH_MODEL, 'utf8');

  const xdefText = await readFile(xdefPath, 'utf8');
  const modelText = await readFile(modelPath, 'utf8');
  const { data, report } = loadXdsl(xdefText, modelText);
  assert.deepEqual(report.errors, [], 'synthetic model loads with the pinned erp xdef');
  const model = normalizeModel({ data });
  const view0 = normalizedView(model);
  const leafStates = view0.states.filter((s) => !view0.states.some((other) => String(other.fullStateId).startsWith(`${s.fullStateId}/`)));
  const events = [...new Set(view0.edges.map((e) => e.event).filter((e) => typeof e === 'string'))]
    .sort(compareUtf8).concat([NO_MATCH_EVENT]);
  const snapshots = leafStates.map((s) => ({ stateValue: s.stateValue, expectedNormalized: normalizedView(model, s.stateValue) }));
  const steps = [];
  for (const leaf of leafStates) {
    for (const event of events) {
      const result = step(model, leaf.stateValue, event, {});
      const entry = { state: leaf.stateValue, event, expectedKind: result.kind };
      if (result.transitionId !== undefined) entry.transitionId = result.transitionId;
      steps.push(entry);
    }
  }
  steps.push({ state: NO_SUCH_STATE, event: events[0], expectedKind: 'error:unknown-state-value' });

  const trace = { schema: 'runtime-trace-v1', xdefPath, modelPath, snapshots, steps };
  const traceName = 'mini.fsm.xml.trace.json';
  const traceText = `${JSON.stringify(trace, null, 2)}\n`;
  await writeFile(path.join(traces, traceName), traceText);

  const snapshot = {
    schema: 'runtime-load-snapshot-v1',
    corpus,
    xdefPath,
    models: { 'mini.fsm.xml': { expectedNormalized: view0 } },
  };
  const snapshotText = `${JSON.stringify(snapshot, null, 2)}\n`;
  await writeFile(path.join(traces, 'load-snapshot.json'), snapshotText);

  const manifest = {
    schema: TRACE_MANIFEST_SCHEMA,
    xdef: xdefPath,
    corpusDir: corpus,
    loadSnapshot: 'load-snapshot.json',
    stepTraces: [traceName],
    entropyHead: 'a'.repeat(40),
    entropyBase: ENTROPY_BASE_PIN,
    erpCommit: 'b'.repeat(40),
    mvnCommand: `mvn -q -pl nop-utils/nop-fsm test -Dtest=FsmRuntimeTraceCollector -Derp.fsm.corpus=${corpus} -Derp.fsm.xdef=${xdefPath}`,
    sha256: {
      loadSnapshot: sha256(snapshotText),
      [traceName]: sha256(traceText),
    },
    inputs: {
      xdefSha256: sha256(xdefText),
      models: { 'mini.fsm.xml': sha256(modelText) },
    },
    loadFailures: [],
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  await writeFile(path.join(traces, 'manifest.json'), manifestText);
  return { root, corpus, traces, xdefPath, manifest, manifestText, trace, traceText, traceName };
}

test('临时夹具：共享 reader 单一实现 + 台账封闭键/runId/逐 trace 对账/双跑确定性', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'wi27-rejudge-fixture-'));
  try {
    const fixture = await makeTruthFixture(tmp);
    const parsed = await readTraceManifest(fixture.traces);
    assert.equal(parsed.schema, TRACE_MANIFEST_SCHEMA);
    assert.deepEqual(Object.keys(parsed).sort(compareUtf8), [...TRACE_MANIFEST_KEYS].sort(compareUtf8));
    assert.deepEqual(parsed.sha256, fixture.manifest.sha256);
    assert.deepEqual(parsed.inputs, fixture.manifest.inputs);

    // 单一解析实现：rejudge 与 gate 均 import 共享 reader；两处都没有本地 manifest key/schema 常量。
    const rejudgeSrc = await readFile(REJUDGE_SRC, 'utf8');
    const gateSrc = await readFile(GATE_SRC, 'utf8');
    const readerSrc = await readFile(READER_SRC, 'utf8');
    assert.match(rejudgeSrc, /import\s*\{[^}]*readTraceManifest[^}]*\}\s*from\s*'\.\/runtime-trace-manifest\.mjs'/s);
    assert.match(gateSrc, /import\s*\{[^}]*readTraceManifest[^}]*\}\s*from\s*'\.\/runtime-trace-manifest\.mjs'/s);
    assert.equal(rejudgeSrc.includes('wi23-trace-manifest-v1'), false, 'rejudge must not duplicate manifest schema literal');
    assert.equal(rejudgeSrc.includes('TRACE_MANIFEST_KEYS'), false, 'rejudge must not duplicate manifest key list');
    assert.equal(gateSrc.includes('MANIFEST_KEYS'), false, 'gate must not keep a local manifest key list');
    assert.equal(gateSrc.includes('wi23-trace-manifest-v1'), false, 'gate must not duplicate manifest schema literal');
    assert.equal(/\b(writeFile|appendFile|mkdir|rm|rename)\s*\(/.test(readerSrc), false, 'shared reader must be read-only');

    const out1 = path.join(tmp, 'ledger-1.json');
    const out2 = path.join(tmp, 'ledger-2.json');
    const r1 = runCli(['--traces', fixture.traces, '--out', out1]);
    assert.equal(r1.status, 0, r1.stderr);
    const r2 = runCli(['--traces', fixture.traces, '--out', out2]);
    assert.equal(r2.status, 0, r2.stderr);
    const text1 = await readFile(out1, 'utf8');
    const text2 = await readFile(out2, 'utf8');
    assert.equal(text1, text2, 'double run must be byte-identical');
    assert.equal(sha256(text1), sha256(text2));

    const ledger = JSON.parse(text1);
    assert.equal(ledger.schema, TRUTH_REJUDGE_SCHEMA);
    assert.deepEqual(Object.keys(ledger).sort(compareUtf8), [...TRUTH_REJUDGE_KEYS].sort(compareUtf8));
    assert.match(ledger.runId, /^hrj-[0-9a-f]{16}$/);
    const body = { ...ledger };
    delete body.runId;
    assert.equal(ledger.runId, `hrj-${sha256(canonicalJson(body)).slice(0, 16)}`, 'runId = hrj- + sha256(canonicalJson(body))[0:16]');
    assert.equal(JSON.stringify(ledger).includes('generatedAt'), false);
    assert.equal(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(JSON.stringify(ledger)), false);

    assert.equal(ledger.manifestSha256, sha256(fixture.manifestText));
    assert.equal(ledger.traceCount, 1);
    assert.deepEqual(ledger.scope, {
      corpusDir: fixture.corpus,
      models: 1,
      note: 'erp state-machines only; nop-entropy 2 + _tmp pilot 2 not in WI26 truth, not rejudged',
    });
    assert.equal(ledger.loadDiff.schema, 'runtime-load-diff-v1');
    assert.equal(ledger.loadDiff.verdict, 'proved');
    assert.equal(ledger.loadDiff.denominator, 1);
    assert.equal(ledger.loadDiff.summary.proved, 1);
    assert.equal(ledger.loadDiff.witness, null);
    assert.equal(ledger.loadDiff.reason, null);

    const trace = JSON.parse(await readFile(path.join(fixture.traces, fixture.traceName), 'utf8'));
    assert.deepEqual(ledger.kinds, {
      transition: { expected: 1, proved: 1 },
      ignored: { expected: 0, proved: 0 },
      'guard-error': { expected: 0, proved: 0 },
      'error:no-transition-for-event': { expected: 3, proved: 3 },
      'error:undefined-state': { expected: 0, proved: 0 },
      'error:unknown-state-value': { expected: 1, proved: 1 },
    });
    assert.equal(trace.steps.length, 5);
    for (const kind of STEP_KINDS) {
      const fromTrace = trace.steps.filter((st) => st.expectedKind === kind).length;
      assert.equal(ledger.kinds[kind].expected, fromTrace, `kinds.${kind}.expected matches trace.steps`);
      assert.equal(ledger.kinds[kind].proved, fromTrace, `kinds.${kind}.proved matches proved trace.steps`);
    }
    assert.deepEqual(ledger.coverage, {
      leafEventCells: 4,
      recordedCellSteps: 4,
      probes: 1,
      outOfVocabularyCells: 0,
      missingCells: [],
      guardErrorSteps: 0,
      guardEvalResultInjected: false,
      approxOverReports: 0,
    });
    assert.equal(ledger.stepDiff.total, 1);
    assert.equal(ledger.stepDiff.verdict, 'proved');
    assert.deepEqual(ledger.stepDiff.summary, { total: 1, proved: 1, violated: 0, unprovable: 0, skipped: 0 });
    assert.deepEqual(ledger.stepDiff.steps, { total: trace.steps.length, proved: trace.steps.length, violated: 0, unprovable: 0, skipped: 0 });
    assert.equal(ledger.stepDiff.rows.length, 1);
    assert.equal(ledger.stepDiff.rows[0].trace, fixture.traceName);
    assert.equal(ledger.stepDiff.rows[0].verdict, 'proved');
    assert.equal(ledger.stepDiff.rows[0].denominator, trace.steps.length);
    assert.deepEqual(ledger.stepDiff.rows[0].summary, {
      total: trace.steps.length, proved: trace.steps.length, violated: 0, unprovable: 0, skipped: 0,
      aliasCount: 0, witnessCount: 0,
    });
    assert.match(ledger.stepDiff.rows[0].runId, /^rd-[0-9a-f]{16}$/);
    assert.deepEqual(ledger.differences, []);
    assert.deepEqual(ledger.conclusion, { load: 'differential-green', step: 'differential-green' });

    // CLI 不修改输入：trace/manifest 字节不变。
    assert.equal(sha256(await readFile(path.join(fixture.traces, fixture.traceName), 'utf8')), fixture.manifest.sha256[fixture.traceName]);
    assert.equal(sha256(await readFile(path.join(fixture.traces, 'manifest.json'), 'utf8')), sha256(fixture.manifestText));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('CLI 反例（临时夹具）：--check 篡改/缺文件、缺 manifest、缺 trace、--out analyzed/ 全部 fail-loud', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'wi27-rejudge-negative-'));
  try {
    const fixture = await makeTruthFixture(tmp);
    const ledgerPath = path.join(tmp, 'ledger.json');
    const gen = runCli(['--traces', fixture.traces, '--out', ledgerPath]);
    assert.equal(gen.status, 0, gen.stderr);

    // --check 对同一台账 exit 0。
    const ok = runCli(['--traces', fixture.traces, '--check', ledgerPath]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /--check OK/);

    // 篡改任一字段（此处改 runId 之外的 aggregation）→ 复算逐字节不一致 exit 1。
    const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
    const tampered = structuredClone(ledger);
    tampered.kinds.transition.proved = 0;
    const tamperedPath = path.join(tmp, 'ledger-tampered.json');
    await writeFile(tamperedPath, `${JSON.stringify(tampered, null, 2)}\n`);
    const bad = runCli(['--traces', fixture.traces, '--check', tamperedPath]);
    assert.equal(bad.status, 1, `tampered ledger must exit 1: ${bad.stderr}`);
    assert.match(bad.stderr, /mismatch/);

    // 只改 runId 也必须被抓出。
    const tamperedRunId = structuredClone(ledger);
    tamperedRunId.runId = `hrj-${'0'.repeat(16)}`;
    const tamperedRunIdPath = path.join(tmp, 'ledger-tampered-runid.json');
    await writeFile(tamperedRunIdPath, `${JSON.stringify(tamperedRunId, null, 2)}\n`);
    const badRunId = runCli(['--traces', fixture.traces, '--check', tamperedRunIdPath]);
    assert.equal(badRunId.status, 1, badRunId.stderr);
    assert.match(badRunId.stderr, /mismatch/);

    // 缺 ledger → 非零 fail-loud，零创建。
    const missingLedger = path.join(tmp, 'no-such-ledger.json');
    const miss = runCli(['--traces', fixture.traces, '--check', missingLedger]);
    assert.equal(miss.status, 2, miss.stderr);
    assert.match(miss.stderr, /cannot read ledger/);
    assert.equal(existsSync(missingLedger), false);

    // 缺 manifest → 非零 fail-loud，无 --out 产物。
    const emptyDir = path.join(tmp, 'empty-traces');
    await mkdir(emptyDir);
    const outMissingManifest = path.join(tmp, 'out-missing-manifest.json');
    const noManifest = runCli(['--traces', emptyDir, '--out', outMissingManifest]);
    assert.equal(noManifest.status, 2, noManifest.stderr);
    assert.match(noManifest.stderr, /manifest not found/);
    assert.equal(existsSync(outMissingManifest), false);

    // 缺 trace（manifest.stepTraces 与目录集合不一致）→ 非零 fail-loud。
    const broken = path.join(tmp, 'broken-traces');
    await cp(fixture.traces, broken, { recursive: true });
    await rm(path.join(broken, fixture.traceName));
    const outMissingTrace = path.join(tmp, 'out-missing-trace.json');
    const noTrace = runCli(['--traces', broken, '--out', outMissingTrace]);
    assert.equal(noTrace.status, 2, noTrace.stderr);
    assert.match(noTrace.stderr, /stepTraces/);
    assert.equal(existsSync(outMissingTrace), false);

    // --out analyzed/ → exit 2，且绝不写文件。
    const protectedOut = 'analyzed/wi27-truth-rejudge-must-not-write.json';
    assert.equal(existsSync(path.join(REPO, protectedOut)), false, 'test must not find a pre-existing protected output');
    const refused = runCli(['--traces', fixture.traces, '--out', protectedOut]);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /analyzed/);
    assert.equal(existsSync(path.join(REPO, protectedOut)), false);

    // usage / 互斥参数 → exit 2。
    const usage = runCli([]);
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /用法/);
    const both = runCli(['--traces', fixture.traces, '--out', path.join(tmp, 'x.json'), '--check', ledgerPath]);
    assert.equal(both.status, 2);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

const REAL_TRUTH_AVAILABLE = existsSync(path.join(REAL_TRACES, 'manifest.json'));

if (!REAL_TRUTH_AVAILABLE) {
  if (TRACE_REQUIRED) {
    test('harness13 real ledger: WI23 traces manifest present (WI23_TRACE_REQUIRED=1)', () => {
      assert.fail(`missing ${REAL_TRACES}/manifest.json while WI23_TRACE_REQUIRED=1\nrebuild:\n${REBUILD}`);
    });
  } else {
    test('harness13 real ledger (skipped: WI23 traces missing)', {
      skip: `missing ${REAL_TRACES}/manifest.json; rebuild:\n${REBUILD}`,
    }, () => {});
  }
} else {
  test('真实 WI26 真值台账：封闭键/runId、107/107 load、2364/2364 六类 step、唯一 OOV 格、--check 一致', async () => {
    assert.equal(existsSync(LEDGER), true, `missing ${LEDGER}; run verify key runtime-rejudge first`);
    const ledgerText = await readFile(LEDGER, 'utf8');
    const ledger = JSON.parse(ledgerText);
    const manifestPath = path.join(REAL_TRACES, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const manifestText = await readFile(manifestPath, 'utf8');
    const snapshotText = await readFile(path.join(REAL_TRACES, manifest.loadSnapshot), 'utf8');

    assert.equal(ledger.schema, TRUTH_REJUDGE_SCHEMA);
    assert.deepEqual(Object.keys(ledger).sort(compareUtf8), [...TRUTH_REJUDGE_KEYS].sort(compareUtf8));
    assert.match(ledger.runId, /^hrj-[0-9a-f]{16}$/);
    const body = { ...ledger };
    delete body.runId;
    assert.equal(ledger.runId, `hrj-${sha256(canonicalJson(body)).slice(0, 16)}`);
    assert.equal(ledger.manifestSha256, sha256(manifestText));
    assert.equal(ledger.manifestSha256, '9761c57c457d85d9149c3109c8e2c30c6267edd8ccc187e9d4ee9dfcc9fcc5e2');
    assert.equal(sha256(snapshotText), '70793723bb044d91623003c701842dca6d9d9e4626ad995c2426683e087eaef4');
    assert.equal(ledger.traceCount, 107);
    assert.deepEqual(ledger.scope, {
      corpusDir: manifest.corpusDir,
      models: 107,
      note: 'erp state-machines only; nop-entropy 2 + _tmp pilot 2 not in WI26 truth, not rejudged',
    });
    assert.equal(JSON.stringify(ledger).includes('generatedAt'), false);

    assert.equal(ledger.loadDiff.verdict, 'proved');
    assert.equal(ledger.loadDiff.denominator, 107);
    assert.equal(ledger.loadDiff.summary.proved, 107);
    assert.equal(ledger.loadDiff.summary.violated, 0);
    assert.equal(ledger.loadDiff.witness, null);

    assert.equal(ledger.stepDiff.total, 107);
    assert.equal(ledger.stepDiff.verdict, 'proved');
    assert.deepEqual(ledger.stepDiff.summary, { total: 107, proved: 107, violated: 0, unprovable: 0, skipped: 0 });
    assert.deepEqual(ledger.stepDiff.steps, { total: 2364, proved: 2364, violated: 0, unprovable: 0, skipped: 0 });
    assert.equal(ledger.stepDiff.rows.length, 107);
    assert.deepEqual(ledger.stepDiff.rows.map((row) => row.trace), manifest.stepTraces);
    assert.ok(ledger.stepDiff.rows.every((row) => row.verdict === 'proved'));
    assert.ok(ledger.stepDiff.rows.every((row) => row.witness === null && row.reason === null));
    assert.ok(ledger.stepDiff.rows.every((row) => /^rd-[0-9a-f]{16}$/.test(row.runId)));

    const expectedKinds = {
      transition: 519,
      ignored: 0,
      'guard-error': 3,
      'error:no-transition-for-event': 1735,
      'error:undefined-state': 0,
      'error:unknown-state-value': 107,
    };
    assert.deepEqual(ledger.kinds, Object.fromEntries(
      Object.entries(expectedKinds).map(([kind, count]) => [kind, { expected: count, proved: count }]),
    ));
    assert.deepEqual(ledger.coverage, {
      leafEventCells: 2258,
      recordedCellSteps: 2257,
      probes: 107,
      outOfVocabularyCells: 1,
      missingCells: [{ trace: 'sal-approval.fsm.xml.trace.json', state: 'UNSUBMITTED', event: 'submit' }],
      guardErrorSteps: 3,
      guardEvalResultInjected: false,
      approxOverReports: 3,
    });
    assert.deepEqual(ledger.differences, []);
    assert.deepEqual(ledger.conclusion, { load: 'differential-green', step: 'differential-green' });

    // 逐条对 trace.steps：六类 expected/proved 计数、行分母之和与 steps 总数。
    const kindCounts = Object.fromEntries(STEP_KINDS.map((kind) => [kind, 0]));
    let stepTotal = 0;
    let probeTotal = 0;
    let guardEvalInjected = false;
    for (const [i, name] of manifest.stepTraces.entries()) {
      const trace = JSON.parse(await readFile(path.join(REAL_TRACES, name), 'utf8'));
      const row = ledger.stepDiff.rows[i];
      assert.equal(row.trace, name);
      assert.equal(row.denominator, trace.steps.length);
      assert.equal(row.summary.total, trace.steps.length);
      assert.equal(row.summary.proved, trace.steps.length);
      stepTotal += trace.steps.length;
      probeTotal += trace.steps.filter((st) => st.state === NO_SUCH_STATE).length;
      for (const st of trace.steps) {
        kindCounts[st.expectedKind] += 1;
        if (Object.prototype.hasOwnProperty.call(st, 'guardEvalResult')) guardEvalInjected = true;
      }
    }
    assert.equal(stepTotal, 2364);
    assert.equal(probeTotal, 107);
    assert.equal(guardEvalInjected, false);
    assert.deepEqual(Object.fromEntries(STEP_KINDS.map((kind) => [kind, kindCounts[kind]])), expectedKinds);
    for (const kind of STEP_KINDS) {
      assert.equal(ledger.kinds[kind].expected, kindCounts[kind]);
      assert.equal(ledger.kinds[kind].proved, kindCounts[kind]);
    }
    assert.equal(ledger.stepDiff.rows.reduce((acc, row) => acc + row.summary.total, 0), ledger.stepDiff.steps.total);

    // --check 全量复算（load 107 模型 + 107 trace stepDiff）exit 0。
    const check = runCli(['--check', LEDGER]);
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /--check OK/);
    assert.ok(check.stdout.includes(ledger.runId));
  });
}
