#!/usr/bin/env node
/**
 * check-roadmap-consistency.mjs — mechanical roadmap checkbox vs live checker run.
 *
 * Verifies that checked convergence claims (notably WI10 "零未解释问题") match a
 * fresh live run of coverage-check-v1 + check-model-consistency + convergence.mjs
 * with the attribution registry, and that real erp defects attributed as
 * erp-defect-awaiting-fix cannot coexist with a checked "zero unexplained problems"
 * tick. Reports deterministic JSON (no clock timestamps) and exits 1 on a stale tick.
 *
 * Usage:
 *   node tools/check-roadmap-consistency.mjs --roadmap <roadmap.md> [--coverage <coverage-check-v1.json>]
 *                                            [--attribution <file>] [--json]
 * Exit codes: 0 consistent, 1 stale checkbox / inconsistent live state, 2 usage/IO/schema.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SCHEMA as COVERAGE_SCHEMA,
  REPORT_TOP_KEYS as COVERAGE_TOP_KEYS,
  readJson,
  verifyConvergence,
  runNode,
} from './check-coverage.mjs';
import { assertClosedKeys } from './analysis-denominator.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const COVERAGE_CLI = path.join(HERE, 'check-coverage.mjs');
const DEFAULT_ATTRIBUTION = path.join(HERE, 'data', 'convergence-attribution.json');
const DEFAULT_ROADMAP = path.join(REPO_ROOT, 'docs', 'roadmaps', 'erp-analysis-convergence-roadmap.md');

export class RoadmapConsistencyError extends Error {
  constructor(message, exit = 2) {
    super(message);
    this.name = 'RoadmapConsistencyError';
    this.exit = exit;
  }
}

export function failLoud(message, exit = 2) {
  throw new RoadmapConsistencyError(message, exit);
}

/** Parse column-0 roadmap checkbox lines, skipping code fences. */
export function parseRoadmapCheckboxes(text) {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s{0,3}(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^- \[([ x])\]\s*(.*)$/.exec(line);
    if (m) rows.push({ line: i + 1, checked: m[1] === 'x', text: m[2].trim() });
  }
  return rows;
}

/** Identify convergence-claim checkboxes (WI10 or explicit zero-unexplained-problems claims). */
export function convergenceClaims(rows) {
  return rows.filter((r) => /^WI10\b/.test(r.text) || /零未解释问题|zero unexplained/i.test(r.text));
}

export function validateCoverageReport(report) {
  assertClosedKeys(report, [...COVERAGE_TOP_KEYS, 'convergence', 'attribution'], 'coverage-check-v1');
  if (report.schema !== COVERAGE_SCHEMA) failLoud(`expected schema ${COVERAGE_SCHEMA}, got ${report.schema}`);
  if (typeof report.runId !== 'string' || !report.runId) failLoud('coverage report missing runId');
  if (!Array.isArray(report.violations)) failLoud('coverage report missing violations[]');
  if (!['pass', 'fail'].includes(report.strictGate)) failLoud('illegal strictGate');
  if (!['clean', 'violations-recorded'].includes(report.gateStatus)) failLoud('illegal gateStatus');
  return report;
}

/**
 * Mechanical consistency judgment. A checked convergence claim is stale whenever
 * live convergence has unexplained>0 OR any attributed finding is a real ERP defect
 * awaiting fix (declared problem definition: zero unexplained != zero problems).
 * An unchecked WI10 is stale only if live evidence is genuinely clean (strict gate
 * pass, zero problems, zero erp-defects awaiting fix).
 */
export function judge({ claims, coverage, converge }) {
  const defects = converge.attribution.erpDefectsAwaitingFix;
  const unexplained = converge.convergence.unexplained;
  const problems = converge.convergence.problems;
  const strictClean = coverage.strictGate === 'pass' && coverage.violations.length === 0;
  const liveClean = strictClean && unexplained === 0 && problems === 0 && defects === 0;
  const problemsFound = [];
  for (const claim of claims) {
    if (claim.checked && !liveClean) {
      problemsFound.push({
        line: claim.line,
        kind: 'stale-ticked-convergence-claim',
        reason: `checked claim "${claim.text.slice(0, 80)}" contradicts live run: strictGate=${coverage.strictGate} problems=${problems} unexplained=${unexplained} erpDefectsAwaitingFix=${defects}`,
      });
    }
    if (!claim.checked && liveClean) {
      problemsFound.push({
        line: claim.line,
        kind: 'stale-unticked-convergence-claim',
        reason: `unchecked claim has clean live evidence (strictGate=pass problems=0 unexplained=0 erpDefectsAwaitingFix=0)`,
      });
    }
  }
  if (claims.length === 0) {
    problemsFound.push({ line: 0, kind: 'missing-convergence-claim', reason: 'roadmap has no WI10 / zero-unexplained-problems checkbox' });
  }
  return {
    consistent: problemsFound.length === 0,
    liveClean,
    problemsFound,
  };
}

export function parseArgs(argv) {
  const opts = { roadmap: DEFAULT_ROADMAP, coverage: null, attribution: DEFAULT_ATTRIBUTION, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--roadmap') opts.roadmap = argv[++i];
    else if (a === '--coverage') opts.coverage = argv[++i];
    else if (a === '--attribution') opts.attribution = argv[++i];
    else if (a === '--json') opts.json = true;
    else failLoud(`unknown argument: ${a}`);
  }
  if (!opts.roadmap) failLoud('missing value for --roadmap');
  return opts;
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roadmap-consistency-'));
  try {
    const roadmapText = fs.readFileSync(opts.roadmap, 'utf8');
    const claims = convergenceClaims(parseRoadmapCheckboxes(roadmapText));
    const coverage = opts.coverage
      ? validateCoverageReport(readJson(opts.coverage, 'coverage report'))
      : (() => {
        const out = path.join(tmpDir, 'coverage.json');
        const r = runNode(COVERAGE_CLI, ['--gate-status', '--out', out], 'check-coverage');
        if (r.status !== 0) failLoud(`check-coverage failed (exit=${r.status}): ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
        return validateCoverageReport(readJson(out, 'live coverage report'));
      })();
    const freshMc = path.join(tmpDir, 'consistency.json');
    const erp = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
    const mc = runNode(path.join(HERE, 'check-model-consistency.mjs'), [
      '--model', path.join(REPO_ROOT, 'analyzed', 'erp-model'),
      '--orm', path.join(REPO_ROOT, 'analyzed', 'erp-orm'),
      '--config', path.join(REPO_ROOT, 'analyzed', 'erp-config'),
      '--fsm', path.join(erp, 'state-machines'),
      '--erp', erp,
      '--no-default-report', '--report', freshMc,
    ], 'check-model-consistency');
    if (!fs.existsSync(freshMc)) failLoud(`check-model-consistency produced no report (exit=${mc.status})`);
    const converge = verifyConvergence({
      consistency: readJson(freshMc, 'fresh consistency report'),
      attributionFile: opts.attribution,
    });
    const verdict = judge({ claims, coverage, converge });
    const report = {
      schema: 'roadmap-consistency-v1',
      roadmap: path.relative(REPO_ROOT, opts.roadmap),
      coverageRunId: coverage.runId,
      strictGate: coverage.strictGate,
      gateStatus: coverage.gateStatus,
      coverageViolations: coverage.violations.map((v) => ({ class: v.class, count: v.count })),
      convergence: converge.convergence,
      attributionHash: converge.attribution.attributionHash,
      erpDefectsAwaitingFix: converge.attribution.erpDefectsAwaitingFix,
      claims: claims.map((c) => ({ line: c.line, checked: c.checked, text: c.text })),
      verdict,
    };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return verdict.consistent ? 0 : 1;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (e) {
    if (e instanceof RoadmapConsistencyError) {
      process.stderr.write(`check-roadmap-consistency: ${e.message}\n`);
      process.exitCode = e.exit;
    } else {
      process.stderr.write(`check-roadmap-consistency: ${e.stack ?? e.message}\n`);
      process.exitCode = 2;
    }
  }
}
