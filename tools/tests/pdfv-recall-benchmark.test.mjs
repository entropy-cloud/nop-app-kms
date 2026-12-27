import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  REPO, SCHEMA, TOP_KEYS, CASE_KEYS, METRIC_KEYS, SUMMARY_KEYS, UNVERIFIED_KEYS,
  assertClosedKeys, assertDetailsPresent, buildReport, canonicalJson, extractPredictedPaths,
  main, parseArgs, ratio, scoreCase, sha256, truthSetsFromCommit,
} from '../pdfv-recall-benchmark.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'pdfv-recall');
const TOOL = path.join(REPO, 'tools', 'pdfv-recall-benchmark.mjs');
const MATRIX = 'tools/data/change-recall-calibration.json';
const PREDICTOR = 'tools/unified-change-plan.mjs';
const ERP = process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp';

const readFixture = (name) => JSON.parse(readFileSync(path.join(FIXTURE, name), 'utf8'));

function buildSyntheticReport() {
  const truthDoc = readFixture('synthetic-truth.json');
  const predDoc = readFixture('synthetic-prediction.json');
  const predictorRunIds = [];
  const caseInputs = truthDoc.cases.map((tc) => {
    const pred = predDoc.cases.find((p) => p.commit === tc.commit);
    assert.ok(pred, `missing synthetic prediction for ${tc.commit}`);
    predictorRunIds.push(pred.runId);
    const truth = truthSetsFromCommit(tc.files, tc.matrix);
    const predicted = Object.fromEntries(['P', 'D', 'F', 'V'].map((k) => [k, extractPredictedPaths(pred.sets[k])]));
    return { commit: tc.commit, pattern: tc.pattern, entity: tc.entity, truth, predicted, unverified: pred.unverified };
  });
  const report = buildReport({
    predictor: { path: PREDICTOR, schema: 'unified-change-plan-v1', runIds: predictorRunIds.sort() },
    truthSource: { method: 'git show --name-status --format=<commit> on committed HEAD objects', excluded: ['_dump/', 'target/'], erp: '/synthetic/erp', commits: truthDoc.cases.map((c) => c.commit) },
    caseInputs,
  });
  assertDetailsPresent(report);
  return { report, caseInputs };
}

function runCli(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

test('synthetic fixtures cover four-set recall/precision with exact path math', () => {
  const { report } = buildSyntheticReport();
  const [c1, c2] = report.cases;
  assert.equal(report.schema, SCHEMA);
  assert.match(report.runId, /^pvr-[0-9a-f]{16}$/);
  assert.equal(report.runId, 'pvr-' + sha256(canonicalJson({
    predictor: report.predictor, truthSource: report.truthSource, cases: report.cases, summary: report.summary,
  })).slice(0, 16));
  for (const k of TOP_KEYS) assert.ok(Object.hasOwn(report, k));
  assertClosedKeys(report, TOP_KEYS, 'report');

  // Case 1: P truth = matrix.P(1) + handEdit(4) = 5; predicted = orm + BizModel + analyzed FP
  assert.deepEqual(metrics(c1.P), { truthCount: 5, predictedCount: 2, hitCount: 2, recall: 2 / 5, precision: 2 / 2 });
  // D truth = 2; predicted = _gen + _app.orm.xml + hand-synced SQL FP
  assert.deepEqual(metrics(c1.D), { truthCount: 2, predictedCount: 3, hitCount: 2, recall: 1, precision: 2 / 3 });
  // F truth = Processor + BizModel + _cases + InputBean (beans/) = 4; predicted = Processor + graph FP
  assert.deepEqual(metrics(c1.F), { truthCount: 4, predictedCount: 1, hitCount: 1, recall: 1 / 4, precision: 1 });
  // V truth = _cases = 1; predicted = _cases + pattern JSON FP
  assert.deepEqual(metrics(c1.V), { truthCount: 1, predictedCount: 1, hitCount: 1, recall: 1, precision: 1 });

  // Case 2 has zero D denominator and zero P prediction: null, never 100%
  assert.equal(c2.P.truthCount, 2);
  assert.equal(c2.P.recall, 0);
  assert.equal(c2.P.precision, null);
  assert.equal(c2.D.truthCount, 0);
  assert.equal(c2.D.recall, null);
  assert.equal(c2.D.precision, null);
  assert.equal(c2.V.truthCount, 1);
  assert.equal(c2.V.recall, 0);
  assert.equal(c2.V.precision, null);
  assert.equal(c2.F.recall, 0.5);
  assert.equal(c2.F.precision, 1);
  assert.equal(report.summary.honestLowScore, true);
});

const metrics = (s) => ({ truthCount: s.truthCount, predictedCount: s.predictedCount, hitCount: s.hitCount, recall: s.recall, precision: s.precision });

test('zero denominators return null in scoreCase and ratio', () => {
  assert.equal(ratio(0, 0), null);
  assert.equal(ratio(1, 0), null);
  const c = scoreCase({
    commit: 'zero', pattern: 'add-config-key-switch', entity: 'erp-x.flag',
    truth: { P: [], D: [], F: [], V: [] },
    predicted: { P: [], D: [], F: [], V: [] },
    unverified: [],
  });
  assertClosedKeys(c, CASE_KEYS, 'case');
  for (const k of ['P', 'D', 'F', 'V']) {
    assertClosedKeys(c[k], METRIC_KEYS, k);
    assert.equal(c[k].recall, null);
    assert.equal(c[k].precision, null);
    assert.deepEqual(c[k].hits, []);
    assert.deepEqual(c[k].missed, []);
    assert.deepEqual(c[k].falsePositives, []);
  }
  assert.deepEqual(c.unverified, { count: 0, reasons: [] });
  assertClosedKeys(c.unverified, UNVERIFIED_KEYS, 'unverified');
});

test('per-path hit/missed/falsePositive details are verbatim and reproducible', () => {
  const { report, caseInputs } = buildSyntheticReport();
  for (const c of report.cases) {
    const input = caseInputs.find((x) => x.commit === c.commit);
    assertClosedKeys(c, CASE_KEYS, 'case');
    assertClosedKeys(c.unverified, UNVERIFIED_KEYS, 'unverified');
    assertClosedKeys(c.summary || report.summary, SUMMARY_KEYS, 'summary');
    for (const k of ['P', 'D', 'F', 'V']) {
      const s = c[k];
      const truth = new Set(input.truth[k]);
      const predicted = new Set(input.predicted[k]);
      const hits = [...truth].filter((f) => predicted.has(f)).sort();
      const missed = [...truth].filter((f) => !predicted.has(f)).sort();
      const fps = [...predicted].filter((f) => !truth.has(f)).sort();
      assert.deepEqual(s.hits, hits, `${c.commit} ${k} hits`);
      assert.deepEqual(s.missed, missed, `${c.commit} ${k} missed`);
      assert.deepEqual(s.falsePositives, fps, `${c.commit} ${k} falsePositives`);
      assert.equal(s.hitCount + s.missed.length, s.truthCount);
      assert.equal(s.hitCount + s.falsePositives.length, s.predictedCount);
      assert.equal(s.recall, ratio(s.hitCount, s.truthCount));
      assert.equal(s.precision, ratio(s.hitCount, s.predictedCount));
    }
  }
  // handEditResidual lists every unhit hand-edited file with an attribution.
  const residual = report.summary.handEditResidual.map((r) => r.file);
  const c1 = report.cases[0];
  const pPred = new Set(c1.P.hits);
  const handEdit1 = readFixture('synthetic-truth.json').cases[0].matrix.handEdit;
  for (const f of Object.keys(handEdit1)) {
    assert.equal(residual.includes(f), !pPred.has(f), `residual attribution for ${f}`);
  }
  for (const r of report.summary.handEditResidual) assert.ok(r.attribution && r.reason);
});

test('strict fails loud on empty truth with missing per-path details (exit 1)', () => {
  const empty = scoreCase({
    commit: 'empty', pattern: 'add-config-key-switch', entity: 'erp-x.flag',
    truth: { P: [], D: [], F: [], V: [] },
    predicted: { P: [], D: [], F: [], V: [] },
    unverified: [],
  });
  const report = buildReport({
    predictor: { path: PREDICTOR, schema: 'unified-change-plan-v1', runIds: ['ucp-empty'] },
    truthSource: { method: 'git show --name-status --format=<commit>', excluded: [], erp: '/synthetic/erp', commits: ['empty'] },
    caseInputs: [{ commit: 'empty', pattern: 'add-config-key-switch', entity: 'erp-x.flag',
      truth: { P: [], D: [], F: [], V: [], handEdit: [] }, predicted: { P: [], D: [], F: [], V: [] }, unverified: [] }],
  });
  assert.equal(report.cases[0].P.truthCount, 0);
  const stripped = structuredClone(report);
  delete stripped.cases[0].D.falsePositives;
  assert.throws(() => assertDetailsPresent(stripped), /missing per-path details/);
  const bogus = structuredClone(report);
  bogus.cases[0].D.hitCount = 99;
  assert.throws(() => assertDetailsPresent(bogus), /truthCount mismatch/);

  const r = runCli([`--matrix=${MATRIX}`, `--predictor=${PREDICTOR}`, `--erp=${ERP}`, '--strict', '--only=deadbeefdeadbeef']);
  assert.equal(r.status, 2, 'unknown commit is a usage/git error (exit 2)');
  // Exercise the strict empty-truth check directly with a synthetic empty matrix.
  const dir = mkdtempSync(path.join(tmpdir(), 'pdfv-strict-'));
  try {
    const emptyMatrix = { schema: 'change-recall-calibration-v1', triples: [{
      commit: 'empty', pattern: 'add-config-key-switch', primary: 'erp-x.flag',
      P: {}, D: {}, handEdit: {}, counts: { P: 0, D: 0, handEdit: 0 }, totalFiles: 0, id: 'Q5',
    }] };
    const mf = path.join(dir, 'empty-matrix.json');
    writeFileSync(mf, JSON.stringify(emptyMatrix));
    const erp = path.join(dir, 'erp');
    mkdirSync(erp);
    const g = spawnSync('git', ['init', '-q', erp]);
    assert.equal(g.status, 0);
    const c = spawnSync('git', ['-C', erp, 'commit', '-q', '--allow-empty', '-m', 'empty', '--author', 't <t@t>']);
    assert.equal(c.status, 0);
    const sha = spawnSync('git', ['-C', erp, 'rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    emptyMatrix.triples[0].commit = sha;
    writeFileSync(mf, JSON.stringify(emptyMatrix));
    const sr = runCli([`--matrix=${mf}`, `--predictor=${PREDICTOR}`, `--erp=${erp}`, '--strict']);
    assert.equal(sr.status, 1, `strict empty truth must exit 1 (stderr: ${sr.stderr})`);
    assert.match(sr.stderr, /strict: empty truth/);
    const nonStrict = runCli([`--matrix=${mf}`, `--predictor=${PREDICTOR}`, `--erp=${erp}`]);
    assert.equal(nonStrict.status, 0);
    assert.equal(JSON.parse(nonStrict.stdout).summary.honestLowScore, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real matrix >=3 commits runs with honestLowScore and reproducible runId', () => {
  if (!existsSync(path.join(ERP, '.git'))) return;
  const runs = [0, 1].map(() => runCli([`--matrix=${MATRIX}`, `--predictor=${PREDICTOR}`, `--erp=${ERP}`]));
  for (const r of runs) assert.equal(r.status, 0, `real matrix run failed: ${r.stderr}`);
  assert.equal(runs[0].stdout, runs[1].stdout, 'deterministic no-timestamp report');
  const report = JSON.parse(runs[0].stdout);
  assert.ok(report.cases.length >= 3);
  assert.equal(report.cases.length, 15);
  assert.equal(report.summary.honestLowScore, true);
  assert.ok(report.summary.handEditResidual.length > 0);
  assert.equal(report.runId, 'pvr-' + sha256(canonicalJson({
    predictor: report.predictor, truthSource: report.truthSource, cases: report.cases, summary: report.summary,
  })).slice(0, 16));
  assert.ok(!/\b20\d{2}-\d{2}-\d{2}T\d{2}/.test(runs[0].stdout), 'no timestamps in report');
  // Real D recall is 100% on derived truth but precision < 1 and hand-edit residual > 0.
  const d = report.summary.dRecallByPattern['add-persisted-field'];
  assert.equal(d.recall, 1);
  assert.ok(d.precision < 1);
  for (const r of report.summary.handEditResidual) assert.ok(r.attribution && r.reason);
});

test('closed keys, analyzed/ refusal, and CLI exit table', () => {
  assert.deepEqual(TOP_KEYS, ['schema', 'runId', 'predictor', 'truthSource', 'cases', 'summary']);
  assert.throws(() => assertClosedKeys({ ...{}, schema: SCHEMA, extra: 1 }, TOP_KEYS, 'x'), /unknown key extra/);
  assert.throws(() => assertClosedKeys({ schema: SCHEMA }, TOP_KEYS, 'x'), /missing key/);
  assert.throws(() => parseArgs(['--unknown']), /unknown argument/);
  assert.throws(() => parseArgs(['--out', 'analyzed/erp-model/x.json']), /refuse to write protected analyzed/);
  assert.throws(() => parseArgs(['--out', 'analyzed']), /refuse to write protected analyzed/);
  const protectedRun = runCli([`--matrix=${MATRIX}`, `--predictor=${PREDICTOR}`, `--erp=${ERP}`, '--out=analyzed/erp-model/pvr.json']);
  assert.equal(protectedRun.status, 2);
  assert.match(protectedRun.stderr, /refuse to write protected analyzed/);
  const missingMatrix = runCli(['--matrix=_tmp/nonexistent-matrix.json', `--predictor=${PREDICTOR}`, `--erp=${ERP}`]);
  assert.equal(missingMatrix.status, 2);
  const missingPredictor = runCli([`--matrix=${MATRIX}`, '--predictor=tools/nonexistent-predictor.mjs', `--erp=${ERP}`]);
  assert.equal(missingPredictor.status, 2);
  const badGit = runCli([`--matrix=${MATRIX}`, `--predictor=${PREDICTOR}`, '--erp=/tmp/no-such-erp-git-checkout']);
  assert.equal(badGit.status, 2);
  if (existsSync(path.join(ERP, '.git'))) {
    const ok = runCli([`--matrix=${MATRIX}`, `--predictor=${PREDICTOR}`, `--erp=${ERP}`, '--only=7b064d98b']);
    assert.equal(ok.status, 0);
    const j = JSON.parse(ok.stdout);
    assert.equal(j.cases.length, 1);
    assert.equal(j.cases[0].commit, '7b064d98b');
    assertDetailsPresent(j);
    // --strict on a non-empty truth case still exits 0.
    const strict = runCli([`--matrix=${MATRIX}`, `--predictor=${PREDICTOR}`, `--erp=${ERP}`, '--only=7b064d98b', '--strict']);
    assert.equal(strict.status, 0);
  }
  // Direct main() exit-code contract for usage errors.
  const prev = process.argv;
  try {
    process.argv = [process.execPath, TOOL, '--out', 'analyzed/leak.json'];
    assert.equal(main(), 2);
  } finally {
    process.argv = prev;
  }
});
