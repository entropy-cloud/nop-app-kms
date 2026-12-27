#!/usr/bin/env node
// pdfv-recall-benchmark.mjs — M5-WI14 P/D/F/V Recall Benchmark (pdfv-recall-v1).
//
// Read-only scorer over committed ERP HEAD truth (`git show --name-status --format=`)
// and tools/unified-change-plan.mjs predictions. No self-reported score is accepted
// as proof: every case carries commit id, truth file list, predicted path list, and
// per-set hit / missed[] / falsePositives[] path details.
//
// Usage:
//   node tools/pdfv-recall-benchmark.mjs \
//     --matrix tools/data/change-recall-calibration.json \
//     --predictor tools/unified-change-plan.mjs \
//     --erp /Volumes/data2/app/nop-app-erp \
//     [--only <commit>] [--strict] [--out <path>]
//
// Exit codes: 0 normal (including honest low scores); 1 --strict with empty truth
// or missing per-path details; 2 usage / missing matrix / missing predictor /
// closed-key violation / git read failure / --out under analyzed/.
//
// Exported pure helpers allow deterministic scoring of synthetic truth/prediction
// fixtures (tools/tests/fixtures/pdfv-recall/) without touching the ERP checkout.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalJson, sha256 } from './derived-family.mjs';

export { canonicalJson, sha256 };

const PROGRAM = 'pdfv-recall-benchmark.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..');
export const SCHEMA = 'pdfv-recall-v1';
export const TOP_KEYS = ['schema', 'runId', 'predictor', 'truthSource', 'cases', 'summary'];
export const CASE_KEYS = ['commit', 'pattern', 'entity', 'P', 'D', 'F', 'V', 'unverified'];
export const SET_KEYS = ['P', 'D', 'F', 'V'];
export const METRIC_KEYS = ['truthCount', 'predictedCount', 'hitCount', 'hits', 'missed', 'falsePositives', 'recall', 'precision'];
export const SUMMARY_KEYS = ['commits', 'macroRecall', 'microRecall', 'macroPrecision', 'microPrecision', 'dRecallByPattern', 'handEditResidual', 'honestLowScore'];
export const UNVERIFIED_KEYS = ['count', 'reasons'];
const EXCLUDED_SEGMENTS = ['_dump/', 'target/', '_tmp/', 'node_modules/', '.git/'];
const NON_ERP_ROOTS = ['tools/', 'docs/', 'packages/', 'analyzed/', 'state-machines/', '_tmp/'];
const MATRIX_DEFAULT = 'tools/data/change-recall-calibration.json';
const PREDICTOR_DEFAULT = 'tools/unified-change-plan.mjs';
const ERP_DEFAULT = process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp';

export class BenchmarkError extends Error {
  constructor(message, code = 'E_USAGE', exit = 2) {
    super(message);
    this.name = 'BenchmarkError';
    this.code = code;
    this.exit = exit;
  }
}

const utf8 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const uniqSorted = (xs) => [...new Set(xs)].sort(utf8);
export const ratio = (num, den) => (den > 0 ? num / den : null);

export function assertClosedKeys(obj, expected, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new BenchmarkError(`${label}: expected object`, 'E_CLOSED_KEYS');
  }
  const want = [...expected].sort(utf8);
  for (const k of Object.keys(obj).sort(utf8)) {
    if (!want.includes(k)) throw new BenchmarkError(`${label}: unknown key ${k}`, 'E_CLOSED_KEYS');
  }
  for (const k of want) {
    if (!Object.hasOwn(obj, k)) throw new BenchmarkError(`${label}: missing key ${k}`, 'E_CLOSED_KEYS');
  }
}

export function assertOutPath(out) {
  if (!out) return;
  const rel = path.relative(REPO, path.resolve(out)).split(path.sep).join('/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new BenchmarkError(`--out must stay inside repo: ${out}`, 'E_USAGE');
  }
  if (rel.split('/').includes('analyzed')) {
    throw new BenchmarkError(`refuse to write protected analyzed/: ${out}`, 'E_USAGE');
  }
}

export function parseArgs(argv) {
  const opts = {
    matrix: MATRIX_DEFAULT,
    predictor: PREDICTOR_DEFAULT,
    erp: ERP_DEFAULT,
    only: null,
    strict: false,
    out: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const flag = eq > 0 ? a.slice(0, eq) : a;
    if (['--matrix', '--predictor', '--erp', '--only', '--out'].includes(flag)) {
      const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (!value || value.startsWith('--')) throw new BenchmarkError(`missing value for ${flag}`);
      opts[flag.slice(2)] = value;
    } else if (a === '--strict') opts.strict = true;
    else throw new BenchmarkError(`usage: unknown argument ${a}`);
  }
  if (!opts.matrix || !opts.predictor || !opts.erp) throw new BenchmarkError('usage: --matrix / --predictor / --erp are required');
  assertOutPath(opts.out);
  return opts;
}

function git(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

export function commitExists(erpDir, commit) {
  return git(['cat-file', '-e', `${commit}^{commit}`], erpDir).status === 0;
}

// Truth is strictly read from committed HEAD objects; working-tree changes are never read.
export function commitStatus(erpDir, commit) {
  const r = git(['show', '--name-status', '--format=', commit], erpDir);
  if (r.status !== 0) {
    throw new BenchmarkError(`git show --name-status --format= ${commit} failed: ${r.stderr.trim()}`, 'E_GIT');
  }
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
  return files;
}

// Uniform path rules over the committed change set (no per-commit special cases).
// P: authoritative primary ORM declarations (matrix.P) plus hand-edited files in the
//    committed change set (matrix.handEdit); D: derived codegen files (matrix.D);
// F: dependency-impact hand edits (behavioral code, _cases, tests, beans/config);
// V: verification-observable test/case files in the committed change set.
const F_PATTERNS = [
  /\/_cases\//,
  /\/src\/test\//,
  /(?:Processor|BizModel|StateMachine|Constants|Errors|Configs)\.java$/,
  /\/biz\/IErp[A-Za-z]+Biz\.java$/,
  /\/beans\/|app-service\.beans\.xml$/,
  /\.dict\.yaml$|\.job\.yaml$/,
  /\.sql$/,
];
const V_PATTERNS = [/\/src\/test\//, /\/_cases\//];

export function truthSetsFromCommit(files, triple) {
  const all = uniqSorted(Object.keys(files));
  const truthPMatrix = uniqSorted(Object.keys(triple.P || {}));
  const truthD = uniqSorted(Object.keys(triple.D || {}));
  const truthHandEdit = uniqSorted(Object.keys(triple.handEdit || {}));
  const union = uniqSorted([...truthPMatrix, ...truthD, ...truthHandEdit]);
  if (union.length !== all.length || union.some((f) => !Object.hasOwn(files, f))) {
    throw new BenchmarkError(`matrix-truth-partition-mismatch for ${triple.commit}`, 'E_TRUTH', 1);
  }
  return {
    P: uniqSorted([...truthPMatrix, ...truthHandEdit]),
    D: truthD,
    F: truthHandEdit.filter((f) => F_PATTERNS.some((rx) => rx.test(f))),
    V: truthHandEdit.filter((f) => V_PATTERNS.some((rx) => rx.test(f))),
    handEdit: truthHandEdit,
    all,
  };
}

// Extract repository-relative ERP file paths from unified-change-plan set item
// evidenceRef strings (exact path strings; anchors/line numbers/ranges stripped).
export function extractPredictedPaths(items) {
  const out = [];
  for (const it of items || []) {
    const ref = typeof it === 'string' ? it : it?.evidenceRef;
    if (typeof ref !== 'string') continue;
    for (const piece of ref.split(/[;<>]|\s+<->\s+|\s+(?:missing|epistemic|sample|sha256)=/)) {
      const clean = piece.split('#')[0].split(' via ')[0].trim();
      const noLine = clean.replace(/:\d+$/, '');
      if (!noLine || noLine.includes('{') || noLine.includes(' ')) continue;
      if (noLine.includes(':') || noLine.includes('(')) continue;
      if (NON_ERP_ROOTS.some((root) => noLine.startsWith(root))) continue;
      if (!noLine.includes('/')) continue;
      if (!/\.[A-Za-z0-9_-]+$/.test(noLine)) continue;
      out.push(noLine);
    }
  }
  return uniqSorted(out);
}

export function attributeResidual(file) {
  if (file.includes('/_cases/')) return { attribution: '_cases', reason: 'case-fixture rows require semantic test authoring' };
  if (/Processor\.java$/.test(file)) return { attribution: 'Processor', reason: 'action processor behavior requires code reading' };
  if (/BizModel\.java$/.test(file)) return { attribution: 'BizModel', reason: 'business model behavior requires code reading' };
  if (/StateMachine\.java$/.test(file)) return { attribution: 'StateMachine', reason: 'state transition policy requires code reading' };
  if (/(?:Constants|Errors)\.java$/.test(file)) return { attribution: 'Constants/Errors', reason: 'hand-maintained constants/error declarations' };
  if (/\/model\/app-erp-[a-z-]+\.orm\.xml$/.test(file)) return { attribution: 'authoritative-orm', reason: 'primary ORM model declaration' };
  if (/\.sql$/.test(file)) return { attribution: 'hand-synced-sql', reason: 'hand-synced DDL excluded from codegen' };
  return { attribution: 'independent-hand-edit', reason: 'semantic hand edit bundled in the same commit' };
}

export function scoreSet(truth, predicted) {
  const truthPaths = uniqSorted(truth || []);
  const predictedPaths = uniqSorted(predicted || []);
  const t = new Set(truthPaths);
  const p = new Set(predictedPaths);
  const hits = truthPaths.filter((f) => p.has(f));
  const hitSet = new Set(hits);
  return {
    truthCount: truthPaths.length,
    predictedCount: predictedPaths.length,
    hitCount: hits.length,
    hits,
    missed: truthPaths.filter((f) => !hitSet.has(f)),
    falsePositives: predictedPaths.filter((f) => !t.has(f)),
    recall: ratio(hits.length, truthPaths.length),
    precision: ratio(hits.length, predictedPaths.length),
  };
}

export function scoreCase({ commit, pattern, entity, truth, predicted, unverified = [] }) {
  const sets = {};
  for (const k of SET_KEYS) {
    const metrics = scoreSet(truth[k], predicted[k]);
    assertClosedKeys(metrics, METRIC_KEYS, `case ${commit} ${k}`);
    sets[k] = metrics;
  }
  const reasons = uniqSorted((unverified || []).map((x) => (typeof x === 'string' ? x : x?.reason || x?.id || '')).filter(Boolean));
  return {
    commit,
    pattern,
    entity,
    ...sets,
    unverified: { count: reasons.length, reasons },
  };
}

export function summarize(cases, truthByCase) {
  const commits = uniqSorted(cases.map((c) => c.commit));
  const recalls = [];
  const precisions = [];
  let microHit = 0, microTruth = 0, microPred = 0;
  for (const c of cases) {
    for (const k of SET_KEYS) {
      const s = c[k];
      if (s.recall !== null) recalls.push(s.recall);
      if (s.precision !== null) precisions.push(s.precision);
      microHit += s.hitCount;
      microTruth += s.truthCount;
      microPred += s.predictedCount;
    }
  }
  const byPattern = {};
  for (const c of cases) {
    const row = byPattern[c.pattern] || { hitCount: 0, truthCount: 0, predictedCount: 0, recall: null, precision: null };
    row.hitCount += c.D.hitCount;
    row.truthCount += c.D.truthCount;
    row.predictedCount += c.D.predictedCount;
    byPattern[c.pattern] = row;
  }
  for (const row of Object.values(byPattern)) {
    row.recall = ratio(row.hitCount, row.truthCount);
    row.precision = ratio(row.hitCount, row.predictedCount);
  }
  const handEditResidual = [];
  for (const c of cases) {
    const predP = new Set(c.P.hits);
    for (const f of truthByCase.get(c.commit)?.handEdit || []) {
      if (predP.has(f)) continue;
      handEditResidual.push({ commit: c.commit, pattern: c.pattern, file: f, ...attributeResidual(f) });
    }
  }
  const anyLowRecall = cases.some((c) => SET_KEYS.some((k) => c[k].recall !== null && c[k].recall < 1));
  return {
    commits,
    macroRecall: recalls.length ? recalls.reduce((a, b) => a + b, 0) / recalls.length : null,
    microRecall: ratio(microHit, microTruth),
    macroPrecision: precisions.length ? precisions.reduce((a, b) => a + b, 0) / precisions.length : null,
    microPrecision: ratio(microHit, microPred),
    dRecallByPattern: Object.fromEntries(Object.keys(byPattern).sort(utf8).map((k) => [k, byPattern[k]])),
    handEditResidual,
    honestLowScore: anyLowRecall || handEditResidual.length > 0,
  };
}

export function assertDetailsPresent(report) {
  for (const c of report.cases) {
    for (const k of SET_KEYS) {
      const s = c[k];
      if (!s || !Array.isArray(s.hits) || !Array.isArray(s.missed) || !Array.isArray(s.falsePositives)) {
        throw new BenchmarkError(`missing per-path details: ${c.commit} ${k}`, 'E_DETAILS', 1);
      }
    }
    if (!c.unverified || !Array.isArray(c.unverified.reasons)) {
      throw new BenchmarkError(`missing unverified details: ${c.commit}`, 'E_DETAILS', 1);
    }
  }
  if (!report.summary || !Array.isArray(report.summary.handEditResidual)) {
    throw new BenchmarkError('missing handEditResidual details', 'E_DETAILS', 1);
  }
  // Every score must be independently recomputable from the attached path details.
  for (const c of report.cases) {
    for (const k of SET_KEYS) {
      const s = c[k];
      if (s.hitCount !== s.hits.length || s.hitCount + s.missed.length !== s.truthCount) {
        throw new BenchmarkError(`truthCount mismatch: ${c.commit} ${k}`, 'E_DETAILS', 1);
      }
      const hitPlusFp = s.hitCount + s.falsePositives.length;
      if (hitPlusFp !== s.predictedCount) {
        throw new BenchmarkError(`predictedCount mismatch: ${c.commit} ${k}`, 'E_DETAILS', 1);
      }
      if (s.recall !== ratio(s.hitCount, s.truthCount) || s.precision !== ratio(s.hitCount, s.predictedCount)) {
        throw new BenchmarkError(`ratio mismatch: ${c.commit} ${k}`, 'E_DETAILS', 1);
      }
      if (new Set([...s.hits, ...s.missed, ...s.falsePositives]).size !== s.hits.length + s.missed.length + s.falsePositives.length) {
        throw new BenchmarkError(`overlapping path details: ${c.commit} ${k}`, 'E_DETAILS', 1);
      }
    }
  }
}

export function buildReport({ predictor, truthSource, caseInputs }) {
  const cases = caseInputs.map((x) => {
    const c = scoreCase(x);
    assertClosedKeys(c, CASE_KEYS, 'case');
    return c;
  });
  const truthByCase = new Map(caseInputs.map((x) => [x.commit, x.truth]));
  const summary = summarize(cases, truthByCase);
  assertClosedKeys(summary, SUMMARY_KEYS, 'summary');
  const body = { predictor, truthSource, cases, summary };
  const runId = 'pvr-' + sha256(canonicalJson(body)).slice(0, 16);
  const report = { schema: SCHEMA, runId, ...body };
  assertClosedKeys(report, TOP_KEYS, 'pdfv-recall-v1');
  return report;
}

function predict(opts, triple) {
  // Only the matrix's declared pattern and primary are passed — never a commit
  // id, filename, calibration matrix, or any truth-derived path.
  const extra = ['--entity', triple.primary];
  if (triple.primary.startsWith('erp-')) extra.push('--key', triple.primary);
  const r = spawnSync(process.execPath,
    [path.resolve(REPO, opts.predictor), '--pattern', triple.pattern, ...extra],
    { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && r.status !== 1) {
    throw new BenchmarkError(`predictor exit ${r.status}: ${r.stderr.trim()}`, 'E_PREDICTOR');
  }
  let plan;
  try {
    plan = JSON.parse(r.stdout);
  } catch (e) {
    throw new BenchmarkError(`predictor output not JSON: ${e.message}`, 'E_PREDICTOR');
  }
  if (plan.schema !== 'unified-change-plan-v1') {
    throw new BenchmarkError('predictor schema mismatch', 'E_PREDICTOR');
  }
  return plan;
}

export function main(argv = process.argv.slice(2)) {
  try {
    const opts = parseArgs(argv);
    const matrixPath = path.resolve(REPO, opts.matrix);
    let matrix;
    try {
      matrix = JSON.parse(readFileSync(matrixPath, 'utf8'));
    } catch (e) {
      throw new BenchmarkError(`无法读取校准矩阵 ${matrixPath}: ${e.message}`, 'E_IO');
    }
    if (!existsSync(path.resolve(REPO, opts.predictor))) {
      throw new BenchmarkError(`missing predictor: ${opts.predictor}`, 'E_IO');
    }
    if (!existsSync(path.resolve(opts.erp, '.git'))) {
      throw new BenchmarkError(`missing ERP git checkout: ${opts.erp}`, 'E_GIT');
    }
    const triples = (matrix.triples || []).filter((t) => !opts.only || t.commit === opts.only || t.commit.startsWith(opts.only));
    if (!triples.length) throw new BenchmarkError(`no matrix triple matches ${opts.only || '(all)'}`, 'E_USAGE');

    const predictorPath = path.relative(REPO, path.resolve(REPO, opts.predictor)).split(path.sep).join('/');
    const predictorRunIds = [];
    const caseInputs = [];
    const truthCommits = [];
    for (const triple of triples) {
      if (!commitExists(opts.erp, triple.commit)) {
        throw new BenchmarkError(`commit-absent:${triple.commit}`, 'E_GIT');
      }
      const files = commitStatus(opts.erp, triple.commit);
      const truth = truthSetsFromCommit(files, triple);
      truthCommits.push(triple.commit);
      const plan = predict(opts, triple);
      predictorRunIds.push(plan.runId);
      const predicted = Object.fromEntries(SET_KEYS.map((k) => [k, extractPredictedPaths(plan.sets?.[k])]));
      caseInputs.push({
        commit: triple.commit,
        pattern: triple.pattern,
        entity: triple.primary,
        truth,
        predicted,
        unverified: plan.unverified || [],
      });
    }
    const report = buildReport({
      predictor: { path: predictorPath, schema: 'unified-change-plan-v1', runIds: uniqSorted(predictorRunIds) },
      truthSource: {
        method: 'git show --name-status --format=<commit> on committed HEAD objects',
        excluded: EXCLUDED_SEGMENTS,
        erp: opts.erp,
        commits: uniqSorted(truthCommits),
      },
      caseInputs,
    });
    assertDetailsPresent(report);
    const truthEmpty = report.cases.every((c) => SET_KEYS.every((k) => c[k].truthCount === 0));
    if (opts.strict && truthEmpty) {
      process.stderr.write(`${PROGRAM}: strict: empty truth across all cases\n`);
      return 1;
    }
    const text = JSON.stringify(report, null, 2) + '\n';
    if (opts.out) {
      const abs = path.resolve(opts.out);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, text, 'utf8');
    } else {
      process.stdout.write(text);
    }
    return 0;
  } catch (e) {
    if (e instanceof BenchmarkError) {
      process.stderr.write(`${PROGRAM}: ${e.message}\n`);
      return e.exit;
    }
    process.stderr.write(`${PROGRAM}: ${e?.message || e}\n`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
