#!/usr/bin/env node
// change-recall-benchmark.mjs — E-8 变更集召回基准（plan
// docs/plans/erp-change-impact/2026-12-27-1145-wi8-recall-benchmark-plan.md）。
//
// 只读：ERP 仅用 git show --name-status --format= / git cat-file -e 读取 committed HEAD 对象；
// 预测阶段只调用 change-plan.mjs（不带 --calibration、不传任何 commit 文件名），
// 并将 change-plan.mjs 在 D 召回 < 1 时的 exit 1 在基准工具内部消化。
//
// 用法：
//   node tools/change-recall-benchmark.mjs \
//     --matrix tools/data/change-recall-calibration.json \
//     --patterns tools/data/change-patterns \
//     --predictor tools/change-plan.mjs \
//     --erp /Volumes/data2/app/nop-app-erp \
//     [--replay Q1] [--format json|text]
// 退出码：0 完成（含 D 召回 < 100% 的诚实报告）；2 用法/IO 错误。

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROGRAM = 'change-recall-benchmark.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const KMS_DEFAULT = path.resolve(HERE, '..');
const ERP_DEFAULT = process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp';
const MATRIX_DEFAULT = 'tools/data/change-recall-calibration.json';
const PATTERNS_DEFAULT = 'tools/data/change-patterns';
const PREDICTOR_DEFAULT = 'tools/change-plan.mjs';
const BENCHMARK_DEFAULT = 'docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json';
const EXCLUDED_SEGMENTS = ['_dump/', 'target/', '_tmp/', 'node_modules/', '.git/'];

function fail(msg, code = 2) {
  process.stderr.write(`${PROGRAM}: ${msg}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {
    matrix: MATRIX_DEFAULT,
    patterns: PATTERNS_DEFAULT,
    predictor: PREDICTOR_DEFAULT,
    erp: ERP_DEFAULT,
    benchmark: BENCHMARK_DEFAULT,
    format: 'json',
    replay: null,
    kms: KMS_DEFAULT,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--matrix', '--patterns', '--predictor', '--erp', '--benchmark', '--format', '--replay', '--kms'].includes(a)) {
      opts[a.slice(2)] = argv[++i];
    } else {
      fail(`未知参数 ${a}`);
    }
  }
  if (!opts.matrix || !opts.patterns || !opts.predictor || !opts.erp) fail('缺少必填参数');
  if (!['json', 'text'].includes(opts.format)) fail('--format 只接受 json|text');
  return opts;
}

const utf8 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniqSorted = (xs) => [...new Set(xs)].sort(utf8);
const ratio = (num, den) => (den > 0 ? num / den : null);

function git(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function commitExists(erpDir, commit) {
  return git(['cat-file', '-e', `${commit}^{commit}`], erpDir).status === 0;
}

function commitStatus(erpDir, commit) {
  const r = git(['show', '--name-status', '--format=', commit], erpDir);
  if (r.status !== 0) return { error: `git show --name-status --format= ${commit} 失败: ${r.stderr.trim()}` };
  const files = {};
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const status = line.slice(0, tab);
    const file = line.slice(tab + 1);
    if (!file || EXCLUDED_SEGMENTS.some((s) => file.includes(s))) continue;
    files[file] = status;
  }
  return { files };
}

// 预测阶段：仅 pattern + primary，不向 change-plan.mjs 传任何 commit 文件名或 --calibration。
function predict(opts, pattern, primary) {
  const extra = primary.startsWith('erp-') ? ['--key', primary] : ['--entity', primary];
  const r = spawnSync(process.execPath,
    [path.resolve(opts.kms, opts.predictor),
      '--pattern', pattern, ...extra, '--format', 'json'],
    { cwd: opts.kms, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && r.status !== 1) {
    return { unresolved: `predictor-exit:${r.status} ${r.stderr.trim()}`, predictedP: [], predictedD: [], predictedHandSyncedSql: [] };
  }
  let plan;
  try {
    plan = JSON.parse(r.stdout);
  } catch (e) {
    return { unresolved: `predictor-json:${e.message}`, predictedP: [], predictedD: [], predictedHandSyncedSql: [] };
  }
  const fileOf = (x) => (typeof x?.evidence === 'string' && x.evidence.includes('/') ? x.evidence : null);
  const predictedP = uniqSorted(plan.P.map(fileOf).filter(Boolean));
  const derived = (plan.D?.derived || []).filter((x) => x.status === 'present' && fileOf(x));
  const predictedD = uniqSorted(derived.filter((x) => x.regenerate === 'always').map(fileOf));
  const predictedHandSyncedSql = uniqSorted(derived.filter((x) => x.regenerate !== 'always').map(fileOf));
  return { predictedP, predictedD, predictedHandSyncedSql, predictorExit: r.status, unresolved: null };
}

function attributeFalsePositive(file, pat) {
  for (const r of pat?.attribution || []) {
    if (file.includes(r.match)) return { attribution: r.kind, reason: r.reason };
  }
  return {
    attribution: 'independent-hand-edit',
    reason: 'not covered by P or D; independent hand edit bundled in the same commit',
  };
}

function scoreTriple(opts, matrix, pat, triple) {
  const { commit, pattern, primary, id } = triple;
  const base = { id, pattern, primary, commit };
  if (!commitExists(opts.erp, commit)) {
    return { ...base, unresolved: `commit-absent:${commit}` };
  }
  const truth = commitStatus(opts.erp, commit);
  if (truth.error) return { ...base, unresolved: truth.error };
  const truthAll = uniqSorted(Object.keys(truth.files));
  const truthP = uniqSorted(Object.keys(triple.P || {}));
  const truthD = uniqSorted(Object.keys(triple.D || {}));
  const truthHandEdit = uniqSorted(Object.keys(triple.handEdit || {}));
  const union = uniqSorted([...truthP, ...truthD, ...truthHandEdit]);
  if (union.length !== truthAll.length || union.some((f) => !(f in truth.files))) {
    return { ...base, unresolved: 'matrix-truth-partition-mismatch' };
  }

  const pred = predict(opts, pattern, primary);
  if (pred.unresolved) return { ...base, unresolved: pred.unresolved };
  const predictedP = pred.predictedP;
  const predictedD = pred.predictedD;
  const predictedHandSyncedSql = pred.predictedHandSyncedSql;
  const predicted = new Set([...truthP.filter((f) => predictedP.includes(f)), ...predictedP, ...predictedD, ...predictedHandSyncedSql]);
  const truthDSet = new Set(truthD);
  const truthHandEditSet = new Set(truthHandEdit);
  const truthPDSet = new Set([...truthP, ...truthD]);

  const recalledD = predictedD.filter((f) => truthDSet.has(f));
  const missedD = truthD.filter((f) => !predictedD.includes(f));
  const handEditHit = uniqSorted([...predicted].filter((f) => truthHandEditSet.has(f)));
  const handEditResidual = truthHandEdit.filter((f) => !predicted.has(f));
  const predictedPHits = predictedP.filter((f) => truthP.includes(f));
  const falsePositives = uniqSorted([...new Set([...predictedP, ...predictedD, ...predictedHandSyncedSql])]
    .filter((f) => !truthPDSet.has(f))).map((file) => ({
    file, ...attributeFalsePositive(file, pat),
  }));
  const handSyncedSqlHit = predictedHandSyncedSql.filter((f) => truthDSet.has(f));
  const dRecall = { recalled: recalledD.length, expected: truthD.length, ratio: ratio(recalledD.length, truthD.length) };
  const handEditRecall = { recalled: handEditHit.length, expected: truthHandEdit.length, ratio: ratio(handEditHit.length, truthHandEdit.length) };
  const handSyncedSqlRecall = { recalled: handSyncedSqlHit.length, expected: predictedHandSyncedSql.length, ratio: ratio(handSyncedSqlHit.length, predictedHandSyncedSql.length) };

  return {
    ...base,
    totalFiles: truthAll.length,
    truth: { P: truthP.length, D: truthD.length, handEdit: truthHandEdit.length },
    predictedP, predictedD, predictedHandSyncedSql,
    recalledD, missedD, recalledP: predictedPHits,
    dRecall,
    handEditRecall,
    handSyncedSqlRecall,
    handEditHit,
    handEditResidual,
    falsePositives,
    unresolved: null,
  };
}

function fmtRatio(x) {
  if (x === null || x === undefined) return 'n/a';
  return `${x.recalled}/${x.expected} (${Math.round(x.ratio * 100)}%)`;
}

function formatText(scores, matrix) {
  const byPattern = new Map();
  for (const s of scores) {
    if (!byPattern.has(s.pattern)) byPattern.set(s.pattern, []);
    byPattern.get(s.pattern).push(s);
  }
  const lines = [`change-recall-benchmark: ${matrix.project} @ ${matrix.erpHead}`];
  let totalDR = 0, totalDE = 0, totalHR = 0, totalHE = 0, totalResidual = 0;
  for (const [pattern, rows] of byPattern) {
    const id = rows[0].id;
    let dr = 0, de = 0, hr = 0, he = 0, residual = 0;
    for (const s of rows) {
      if (s.unresolved) { lines.push(`  ${s.commit} ${s.primary} unresolved=${s.unresolved}`); continue; }
      dr += s.dRecall.recalled; de += s.dRecall.expected;
      hr += s.handEditRecall.recalled; he += s.handEditRecall.expected;
      residual += s.handEditResidual.length;
      lines.push(`  ${s.commit} ${s.primary} files=${s.totalFiles} dRecall=${s.dRecall.recalled}/${s.dRecall.expected}=${s.dRecall.ratio === null ? 'n/a' : Math.round(s.dRecall.ratio * 100) + '%'} handEditRecall=${s.handEditRecall.recalled}/${s.handEditRecall.expected}=${s.handEditRecall.ratio === null ? 'n/a' : Math.round(s.handEditRecall.ratio * 100) + '%'} residual=${s.handEditResidual.length} falsePositives=${s.falsePositives.length} missedD=${s.missedD.length}`);
      if (s.missedD.length) for (const f of s.missedD) lines.push(`    missedD: ${f}`);
      if (s.handEditResidual.length) for (const f of s.handEditResidual) lines.push(`    residual: ${f}`);
    }
    const dRatio = de ? dr / de : null;
    const hRatio = he ? hr / he : null;
    totalDR += dr; totalDE += de; totalHR += hr; totalHE += he; totalResidual += residual;
    lines.push(`${id} ${pattern}: dRecall=${dr}/${de}=${dRatio === null ? 'n/a' : Math.round(dRatio * 100) + '%'} handEditRecall=${hr}/${he}=${hRatio === null ? 'n/a' : Math.round(hRatio * 100) + '%'} residual=${residual}`);
  }
  const allDRatio = totalDE ? totalDR / totalDE : null;
  const allHRatio = totalHE ? totalHR / totalHE : null;
  lines.push(`TOTAL: dRecall=${totalDR}/${totalDE}=${allDRatio === null ? 'n/a' : Math.round(allDRatio * 100) + '%'} handEditRecall=${totalHR}/${totalHE}=${allHRatio === null ? 'n/a' : Math.round(allHRatio * 100) + '%'} residual=${totalResidual}`);
  lines.push('scoring: dRecall and handEditRecall use separate denominators and are never merged into one pass rate');
  return lines.join('\n') + '\n';
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const matrixPath = path.resolve(opts.kms, opts.matrix);
  let matrix;
  try {
    matrix = JSON.parse(readFileSync(matrixPath, 'utf8'));
  } catch (e) {
    fail(`无法读取校准矩阵 ${matrixPath}: ${e.message}`);
  }
  let benchmark = null;
  let selectedIds = null;
  if (opts.replay) {
    const bp = path.resolve(opts.kms, opts.benchmark);
    try {
      benchmark = JSON.parse(readFileSync(bp, 'utf8'));
    } catch (e) {
      fail(`无法读取基准文件 ${bp}: ${e.message}`);
    }
    const q = (benchmark.questions || []).find((x) => x.id === opts.replay);
    if (!q) fail(`--replay ${opts.replay} 不在基准中`);
    const m = /--replay\s+(Q\d+[a-z]?)/.exec(q.replay || '');
    selectedIds = m ? [m[1]] : [q.id];
  }
  const triples = (matrix.triples || []).filter((t) => !selectedIds || selectedIds.includes(t.id));
  if (!triples.length) fail('没有匹配的校准三元组');
  const scores = triples.map((t) => scoreTriple(opts, matrix, readPattern(opts, t.pattern), t));
  const aggregate = {};
  for (const id of uniqSorted(scores.map((s) => s.id))) {
    const rows = scores.filter((s) => s.id === id && !s.unresolved);
    const dr = rows.reduce((a, s) => a + s.dRecall.recalled, 0);
    const de = rows.reduce((a, s) => a + s.dRecall.expected, 0);
    const hr = rows.reduce((a, s) => a + s.handEditRecall.recalled, 0);
    const he = rows.reduce((a, s) => a + s.handEditRecall.expected, 0);
    aggregate[id] = {
      dRecall: { recalled: dr, expected: de, ratio: ratio(dr, de) },
      handEditRecall: { recalled: hr, expected: he, ratio: ratio(hr, he) },
      residual: rows.reduce((a, s) => a + s.handEditResidual.length, 0),
      falsePositives: rows.reduce((a, s) => a + s.falsePositives.length, 0),
      missedD: rows.reduce((a, s) => a + s.missedD.length, 0),
    };
  }
  const output = {
    schema: 'change-recall-benchmark-v1',
    matrix: opts.matrix,
    patterns: opts.patterns,
    predictor: opts.predictor,
    erp: opts.erp,
    replay: opts.replay,
    scoringNote: 'dRecall denominator = truth D; handEditRecall denominator = truth handEdit; the two are reported separately and never merged into one pass rate',
    aggregate,
    scores,
  };
  process.stdout.write(opts.format === 'text' ? formatText(scores, matrix) : JSON.stringify(output, null, 2) + '\n');
}

function readPattern(opts, pattern) {
  const p = path.resolve(opts.kms, opts.patterns, `${pattern}.json`);
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

main();
