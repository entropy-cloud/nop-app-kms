#!/usr/bin/env node
/**
 * runtime-truth-rejudge.mjs — ①③ truth re-adjudication ledger for the WI26 real
 * runtime harness output (M8-WI27).
 *
 * Consumes the read-only `_tmp/wi23/traces/` truth (manifest closed-validated by
 * the shared reader in runtime-trace-manifest.mjs), re-runs `loadDiff` and
 * `stepDiff` for every trace, and emits the closed, deterministic
 * `harness13-truth-rejudge-v1` ledger. No timestamps, no writes outside `--out`;
 * refuses `analyzed/`.
 *
 * Usage:
 *   node tools/fsm-lib/runtime-truth-rejudge.mjs --traces <dir> --out <path>
 *   node tools/fsm-lib/runtime-truth-rejudge.mjs --check <path> [--traces <dir>]
 * Exit codes:
 *   0 = ledger written / `--check` recomputation matches byte-for-byte
 *   1 = `--check` recomputation differs from the given ledger
 *   2 = usage / missing or invalid tracest (manifest, truth) / IO error / `--out` under analyzed/
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { canonicalJson, sha256, compareUtf8 } from '../semantic-core/lexer.mjs';
import {
  isProtectedOut, loadDiff, stepDiff, STEP_KINDS,
} from './runtime-differential.mjs';
import { readTraceManifest, TRACE_MANIFEST_FILE } from './runtime-trace-manifest.mjs';

export const TRUTH_REJUDGE_SCHEMA = 'harness13-truth-rejudge-v1';
export const TRUTH_REJUDGE_KEYS = Object.freeze([
  'schema', 'runId', 'manifestSha256', 'traceCount', 'scope', 'loadDiff',
  'stepDiff', 'kinds', 'coverage', 'differences', 'conclusion',
]);
export const TRUTH_REJUDGE_RUN_PREFIX = 'hrj-';
export const TRUTH_REJUDGE_SCOPE_NOTE = 'erp state-machines only; nop-entropy 2 + _tmp pilot 2 not in WI26 truth, not rejudged';
export const NO_SUCH_STATE = '__WI26_NO_SUCH_STATE__';
export const NO_MATCH_EVENT = '__wi26_no_match__';

const USAGE = '用法: node tools/fsm-lib/runtime-truth-rejudge.mjs --traces <dir> --out <path> | --check <path> [--traces <dir>]';
const VERDICT_KEYS = ['proved', 'violated', 'unprovable', 'skipped'];

function parseArgs(argv) {
  const opts = { traces: '_tmp/wi23/traces', out: null, check: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--traces' || a === '--out' || a === '--check') {
      if (i + 1 >= argv.length) return null;
      opts[a.slice(2)] = argv[++i];
      continue;
    }
    return null;
  }
  if (opts.out && opts.check) return null;
  if (!opts.out && !opts.check) return null;
  return opts;
}

function emptyCoverage() {
  return {
    leafEventCells: 0,
    recordedCellSteps: 0,
    probes: 0,
    outOfVocabularyCells: 0,
    missingCells: [],
    guardErrorSteps: 0,
    guardEvalResultInjected: false,
    approxOverReports: 0,
  };
}

/** Report-level attribution for a non-proved step row (no per-cell enumeration). */
export function attributionFor(row) {
  if (row.verdict === 'violated') {
    return `stepDiff report ${row.runId}: violated (reason=${row.reason}); witness is the first mismatch and replays via runtime-differential replayWitness`;
  }
  return `stepDiff report ${row.runId}: ${row.verdict} (reason=${row.reason}); no differential claim, witness null by contract`;
}

function conclusionOfVerdict(verdict) {
  if (verdict === 'proved') return 'differential-green';
  if (verdict === 'violated') return 'differential-divergent';
  return 'harness-pending';
}

function aggregateStepVerdict(rows) {
  if (rows.some((r) => r.verdict === 'violated')) return 'violated';
  if (rows.some((r) => r.verdict === 'unprovable')) return 'unprovable';
  if (rows.some((r) => r.verdict === 'skipped')) return 'skipped';
  if (rows.length > 0 && rows.every((r) => r.verdict === 'proved')) return 'proved';
  return 'skipped';
}

/** Sequential (declared-order) leaf states of a normalized snapshot view. */
function leafStatesOf(view) {
  const states = Array.isArray(view.states) ? view.states : [];
  const fullIds = states.map((s) => String(s.fullStateId));
  return states.filter((s) => !fullIds.some((id) => id.startsWith(`${s.fullStateId}/`)));
}

/** Event column of the harness matrix: declared edge events (UTF-8 sorted) + no-match probe. */
function eventsOf(view) {
  const declared = Array.isArray(view.edges)
    ? view.edges.map((e) => e.event).filter((e) => typeof e === 'string')
    : [];
  return [...new Set(declared)].sort(compareUtf8).concat([NO_MATCH_EVENT]);
}

/**
 * Build the full rejudge ledger from a traces directory. Pure read-only.
 * @param {{tracesDir?: string}} [opts]
 */
export async function buildTruthRejudge({ tracesDir = '_tmp/wi23/traces' } = {}) {
  const dir = path.resolve(tracesDir);
  const manifest = await readTraceManifest(dir);
  const manifestText = await readFile(path.join(dir, TRACE_MANIFEST_FILE), 'utf8');
  const manifestSha256 = sha256(manifestText);

  const snapshotText = await readFile(path.join(dir, manifest.loadSnapshot), 'utf8');
  let snapshot;
  try {
    snapshot = JSON.parse(snapshotText);
  } catch (e) {
    throw new Error(`load snapshot ${manifest.loadSnapshot} is not valid JSON: ${e.message}`);
  }
  const load = await loadDiff({
    corpus: path.resolve(manifest.corpusDir),
    xdef: path.resolve(manifest.xdef),
    snapshot,
    corpusLabel: manifest.corpusDir,
  });

  const rows = [];
  const kinds = Object.fromEntries(STEP_KINDS.map((kind) => [kind, { expected: 0, proved: 0 }]));
  const coverage = emptyCoverage();

  for (const name of manifest.stepTraces) {
    const tracePath = path.resolve(dir, name);
    let trace;
    try {
      trace = JSON.parse(await readFile(tracePath, 'utf8'));
    } catch (e) {
      throw new Error(`trace ${name} unreadable or not valid JSON: ${e.message}`);
    }
    const report = await stepDiff({ trace, tracePath });
    rows.push({
      trace: name,
      runId: report.runId,
      verdict: report.verdict,
      denominator: report.denominator,
      approx: report.approx,
      alias: report.alias,
      reason: report.reason,
      witness: report.witness,
      summary: report.summary,
    });

    for (const st of trace.steps) {
      if (!Object.prototype.hasOwnProperty.call(kinds, st.expectedKind)) {
        throw new Error(`trace ${name} step expectedKind out of closed set: ${String(st.expectedKind)}`);
      }
      kinds[st.expectedKind].expected += 1;
      if (report.verdict === 'proved') kinds[st.expectedKind].proved += 1;
    }

    const probeCount = trace.steps.filter((st) => st.state === NO_SUCH_STATE).length;
    coverage.probes += probeCount;
    coverage.recordedCellSteps += trace.steps.length - probeCount;
    coverage.guardErrorSteps += trace.steps.filter((st) => st.expectedKind === 'guard-error').length;
    if (trace.steps.some((st) => Object.prototype.hasOwnProperty.call(st, 'guardEvalResult'))) {
      coverage.guardEvalResultInjected = true;
    }
    if (report.approx === 'over') coverage.approxOverReports += 1;

    const view = Array.isArray(trace.snapshots) && trace.snapshots.length > 0
      ? trace.snapshots[0].expectedNormalized
      : null;
    if (view) {
      const leaves = leafStatesOf(view);
      const events = eventsOf(view);
      const expectedCells = leaves.length * events.length;
      coverage.leafEventCells += expectedCells;
      if (trace.steps.length - probeCount !== expectedCells) {
        const present = new Set(
          trace.steps
            .filter((st) => st.state !== NO_SUCH_STATE)
            .map((st) => `${st.state}\u0000${st.event}`),
        );
        for (const leaf of leaves) {
          for (const event of events) {
            if (!present.has(`${leaf.stateValue}\u0000${event}`)) {
              coverage.missingCells.push({ trace: name, state: leaf.stateValue, event });
            }
          }
        }
      }
    }
  }

  coverage.outOfVocabularyCells = coverage.leafEventCells - coverage.recordedCellSteps;
  coverage.missingCells.sort((a, b) => (
    compareUtf8(a.trace, b.trace)
    || compareUtf8(String(a.state), String(b.state))
    || compareUtf8(a.event, b.event)
  ));

  const stepVerdict = aggregateStepVerdict(rows);
  const summary = { total: rows.length, proved: 0, violated: 0, unprovable: 0, skipped: 0 };
  for (const row of rows) {
    if (!VERDICT_KEYS.includes(row.verdict)) {
      throw new Error(`stepDiff row ${row.trace} has out-of-contract verdict: ${String(row.verdict)}`);
    }
    summary[row.verdict] += 1;
  }
  const steps = { total: 0, proved: 0, violated: 0, unprovable: 0, skipped: 0 };
  for (const row of rows) {
    for (const key of Object.keys(steps)) steps[key] += row.summary[key];
  }

  const differences = rows
    .filter((row) => row.verdict !== 'proved')
    .map((row) => ({
      trace: row.trace,
      runId: row.runId,
      verdict: row.verdict,
      witness: row.witness,
      attribution: attributionFor(row),
    }));

  const stepDiffSection = {
    total: rows.length,
    verdict: stepVerdict,
    summary,
    steps,
    rows,
  };

  const sumExpected = Object.values(kinds).reduce((acc, k) => acc + k.expected, 0);
  const sumProved = Object.values(kinds).reduce((acc, k) => acc + k.proved, 0);
  const nonProvedSteps = rows.filter((row) => row.verdict !== 'proved')
    .reduce((acc, row) => acc + row.summary.total, 0);
  const countsReconcile = sumExpected === steps.total && sumProved + nonProvedSteps === steps.total;

  const loadConclusion = conclusionOfVerdict(load.verdict);
  let stepConclusion = conclusionOfVerdict(stepVerdict);
  if (stepConclusion === 'differential-green' && !countsReconcile) {
    stepConclusion = 'harness-pending';
  }

  const scope = {
    corpusDir: manifest.corpusDir,
    models: manifest.stepTraces.length,
    note: TRUTH_REJUDGE_SCOPE_NOTE,
  };

  const body = {
    schema: TRUTH_REJUDGE_SCHEMA,
    manifestSha256,
    traceCount: manifest.stepTraces.length,
    scope,
    loadDiff: load,
    stepDiff: stepDiffSection,
    kinds,
    coverage,
    differences,
    conclusion: { load: loadConclusion, step: stepConclusion },
  };
  const runId = `${TRUTH_REJUDGE_RUN_PREFIX}${sha256(canonicalJson(body)).slice(0, 16)}`;
  return {
    schema: TRUTH_REJUDGE_SCHEMA,
    runId,
    ...body,
  };
}

export function renderLedger(ledger) {
  return `${JSON.stringify(ledger, null, 2)}\n`;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    if (opts.out && isProtectedOut(opts.out)) {
      process.stderr.write(`[runtime-truth-rejudge] --out refuses protected analyzed/ path: ${opts.out}\n`);
      return 2;
    }
    if (opts.check) {
      let expectedText;
      try {
        expectedText = await readFile(path.resolve(opts.check), 'utf8');
      } catch (e) {
        process.stderr.write(`[runtime-truth-rejudge] --check cannot read ledger ${opts.check}: ${e.message}\n`);
        return 2;
      }
      const ledger = await buildTruthRejudge({ tracesDir: opts.traces });
      const recomputed = renderLedger(ledger);
      if (recomputed !== expectedText) {
        process.stderr.write(`[runtime-truth-rejudge] --check mismatch: ${opts.check} differs from recomputed ledger\n`);
        return 1;
      }
      process.stdout.write(`[runtime-truth-rejudge] --check OK: ${opts.check} matches recomputed ${ledger.runId}\n`);
      return 0;
    }
    const ledger = await buildTruthRejudge({ tracesDir: opts.traces });
    const outPath = path.resolve(opts.out);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, renderLedger(ledger), 'utf8');
    process.stdout.write(
      `[runtime-truth-rejudge] ${outPath}: runId=${ledger.runId} load=${ledger.loadDiff.verdict} step=${ledger.stepDiff.verdict}`
      + ` conclusion=${ledger.conclusion.load}/${ledger.conclusion.step} steps=${ledger.stepDiff.steps.proved}/${ledger.stepDiff.steps.total}\n`,
    );
    return 0;
  } catch (e) {
    process.stderr.write(`[runtime-truth-rejudge] ${e.message}\n`);
    return 2;
  }
}

const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) {
  process.exitCode = await main(process.argv.slice(2));
}
