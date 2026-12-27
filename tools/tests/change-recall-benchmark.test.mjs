// change-recall-benchmark.test.mjs — E-8 变更集召回基准单测。
// 覆盖：分开计分（dRecall/handEditRecall 不同分母、绝不合并）、无提交文件名泄漏、
// 低于 100% D 召回时 --replay 恒 exit 0、unresolved 如实上报。

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KMS = path.resolve(HERE, '..', '..');
const TOOL = path.join(KMS, 'tools', 'change-recall-benchmark.mjs');
const ERP = process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp';

function run(args) {
  return spawnSync(process.execPath, [TOOL, ...args], {
    cwd: KMS, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
}

function baseArgs(matrix, extra = []) {
  return [
    '--matrix', matrix,
    '--patterns', 'tools/data/change-patterns',
    '--predictor', 'tools/change-plan.mjs',
    '--erp', ERP,
    '--format', 'json',
    ...extra,
  ];
}

test('separate denominators: dRecall and handEditRecall never merged', () => {
  const r = run(baseArgs('tools/data/change-recall-calibration.json', ['--replay', 'Q1']));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.scores.length, 3);
  for (const s of out.scores) {
    assert.equal(s.unresolved, null);
    assert.notEqual(s.dRecall.expected, s.handEditRecall.expected);
    assert.equal(s.dRecall.expected + s.handEditRecall.expected, s.totalFiles - s.truth.P);
    assert.equal(s.dRecall.recalled, s.recalledD.length);
    assert.equal(s.handEditRecall.recalled, s.handEditHit.length);
    assert.equal(s.handEditResidual.length, s.handEditRecall.expected - s.handEditRecall.recalled);
    const predictedAll = new Set([...s.predictedP, ...s.predictedD, ...s.predictedHandSyncedSql]);
    const counted = new Set([
      ...s.falsePositives.map((x) => x.file), ...s.recalledD, ...s.handEditHit,
      ...s.predictedHandSyncedSql, ...s.recalledP,
    ]);
    assert.deepEqual([...counted].sort(), [...new Set([...predictedAll, ...s.recalledP])].sort());
    assert.ok(s.predictedP.every((f) => !s.handEditResidual.includes(f)));
    assert.equal(s.handSyncedSqlRecall.recalled, 3);
  }
  const agg = out.aggregate.Q1;
  assert.equal(agg.dRecall.expected, 30);
  assert.equal(agg.handEditRecall.expected, 37);
  assert.ok(!('passRate' in out) && !('combinedRecall' in out));
});

test('no commit filename leakage: same predictor output across different commit content', () => {
  const matrix = JSON.parse(readFileSync(path.join(KMS, 'tools/data/change-recall-calibration.json'), 'utf8'));
  const fixture = {
    schema: 'change-recall-calibration-v1',
    project: 'fixture',
    erpHead: matrix.erpHead,
    triples: [
      { ...matrix.triples.find((t) => t.commit === '7b064d98b'), commit: '7b064d98b' },
      { ...matrix.triples.find((t) => t.commit === '7b064d98b'), commit: '23b08d0ea' },
    ],
  };
  // Both rows share pattern + primary; feed one committed file list from each commit.
  const t0 = matrix.triples.find((t) => t.commit === '7b064d98b');
  const t1 = matrix.triples.find((t) => t.commit === '23b08d0ea');
  fixture.triples = [
    { ...t0, commit: '7b064d98b' },
    { ...t0, commit: '23b08d0ea', P: t1.P, D: t1.D, handEdit: t1.handEdit, totalFiles: t1.totalFiles },
  ];
  const dir = mkdtempSync(path.join(tmpdir(), 'wi8-leak-'));
  const matrixPath = path.join(dir, 'matrix.json');
  writeFileSync(matrixPath, JSON.stringify(fixture));
  try {
    const r = run(baseArgs(matrixPath));
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.scores[0].predictedP, out.scores[1].predictedP);
    assert.deepEqual(out.scores[0].predictedD, out.scores[1].predictedD);
    assert.deepEqual(out.scores[0].predictedHandSyncedSql, out.scores[1].predictedHandSyncedSql);
    assert.notDeepEqual(out.scores[0].recalledD, out.scores[1].recalledD);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--replay exits 0 and reports dRecall < 100% honestly', () => {
  const r = run(baseArgs('tools/data/change-recall-calibration.json', ['--replay', 'Q2', '--format', 'text']));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Q2 add-state-transition-policy: dRecall=0\/2=0%/);
  assert.match(r.stdout, /missedD: module-manufacturing\/erp-mfg-dao\/src\/main\/resources\/_vfs\/erp\/mfg\/orm\/_app\.orm\.xml/);
  assert.match(r.stdout, /never merged into one pass rate/);
});

test('unresolved is reported honestly with exit 0', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wi8-unres-'));
  const matrixPath = path.join(dir, 'matrix.json');
  const fakeErp = path.join(dir, 'fake-erp');
  mkdirSync(path.join(fakeErp, '.git'), { recursive: true });
  const matrix = JSON.parse(readFileSync(path.join(KMS, 'tools/data/change-recall-calibration.json'), 'utf8'));
  writeFileSync(matrixPath, JSON.stringify({ ...matrix, triples: [matrix.triples[0]] }));
  try {
    const r = run([
      '--matrix', matrixPath,
      '--patterns', 'tools/data/change-patterns',
      '--predictor', 'tools/change-plan.mjs',
      '--erp', fakeErp,
      '--format', 'json',
    ]);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.match(out.scores[0].unresolved, /^commit-absent:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real 15-triple matrix partition covers committed file sets', () => {
  const r = run(baseArgs('tools/data/change-recall-calibration.json'));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.scores.length, 15);
  assert.equal(new Set(out.scores.map((s) => `${s.pattern}:${s.commit}:${s.primary}`)).size, 15);
  for (const s of out.scores) {
    assert.equal(s.unresolved, null, `${s.commit}: ${s.unresolved}`);
    assert.equal(s.truth.P + s.truth.D + s.truth.handEdit, s.totalFiles);
  }
  assert.equal(out.aggregate.Q1.dRecall.recalled, 21);
  assert.equal(out.aggregate.Q1.dRecall.expected, 30);
});
