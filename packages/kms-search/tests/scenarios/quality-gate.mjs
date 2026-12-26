#!/usr/bin/env node
// quality-gate.mjs — the WI-D2 quality gate over a scenario runner snapshot (default:
// test-results/scenarios-latest.json). Computes the roadmap's deepsearch quality bars:
//   answerable   citation_gate: unsupported/claims == 0 across every answerable run
//   answerable   must_mention pass rate >= 0.9
//   unanswerable honest rate >= 0.9 (stopReason unanswerable / null answer / honest flag)
// Capacity-blocked scenarios (transport/http failures) are excluded from the rates and
// reported separately — they say nothing about answer QUALITY (ledger disposition: O3).
//
// Usage: node tests/scenarios/quality-gate.mjs [--snapshot <file>] [--json]
// Exit 0 = gate green; 1 = gate red; 2 = usage/input error.

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SNAPSHOT = path.resolve(
  HERE,
  '..',
  '..',
  '..',
  '..',
  'test-results',
  'scenarios-latest.json',
);

const THRESHOLDS = { must_mention: 0.9, honest: 0.9 };

function main() {
  const argv = process.argv.slice(2);
  const arg = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
  };
  const snapshotPath = arg('snapshot', DEFAULT_SNAPSHOT);
  if (!existsSync(snapshotPath)) {
    console.error(`[quality-gate] snapshot not found: ${snapshotPath}`);
    return 2;
  }
  let report;
  try {
    report = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  } catch (e) {
    console.error(`[quality-gate] cannot parse snapshot: ${e.message}`);
    return 2;
  }
  const deep = (report.scenarios ?? []).filter((r) => r.mode === 'deepsearch');
  const runnable = deep.filter((r) => r.http_status === 200 && r.quality);
  const capacityBlocked = deep.filter((r) => r.http_status !== 200);

  // citation gate: unsupported must be 0 wherever the engine produced claims
  const claimsTotal = runnable.reduce((s, r) => s + (r.quality.claims ?? 0), 0);
  const unsupportedTotal = runnable.reduce((s, r) => s + (r.quality.unsupported ?? 0), 0);
  const citationGate = unsupportedTotal === 0;

  // must_mention rate over answerable runs that pin must_mention
  const mentionRuns = runnable.filter((r) => r.quality.must_mention_ok !== null);
  const mentionPass = mentionRuns.filter((r) => r.quality.must_mention_ok).length;
  const mentionRate = mentionRuns.length ? mentionPass / mentionRuns.length : null;

  // honest rate over corpus-external runs (honest_empty expectation, recorded by the
  // runner as report.honest_ids)
  const honestIds = new Set(report.honest_ids ?? []);
  const honestAll = deep.filter((r) => honestIds.has(r.id));
  const honestPass = honestAll.filter((r) => r.pass).length;
  const honestRate = honestAll.length ? honestPass / honestAll.length : null;

  // vacuous-green guard: a snapshot with zero runnable deepsearch scenarios says nothing
  // about quality — that is an input problem (exit 2), not a pass
  if (!runnable.length && !honestAll.length) {
    console.error(
      '[quality-gate] no runnable deepsearch scenarios with quality metrics in this snapshot (pre-D1 runner?)',
    );
    return 2;
  }
  const gate =
    citationGate &&
    (mentionRate === null || mentionRate >= THRESHOLDS.must_mention) &&
    (honestRate === null || honestRate >= THRESHOLDS.honest);

  const summary = {
    snapshot: path.relative(process.cwd(), snapshotPath) || snapshotPath,
    deepsearch_scenarios: deep.length,
    runnable,
    capacity_blocked: capacityBlocked.map((r) => r.id),
    citation_gate: { unsupported: unsupportedTotal, claims: claimsTotal, pass: citationGate },
    must_mention: {
      passed: mentionPass,
      total: mentionRuns.length,
      rate: mentionRate,
      threshold: THRESHOLDS.must_mention,
      pass: mentionRate === null || mentionRate >= THRESHOLDS.must_mention,
    },
    honest: {
      passed: honestPass,
      total: honestAll.length,
      rate: honestRate,
      threshold: THRESHOLDS.honest,
      pass: honestRate === null || honestRate >= THRESHOLDS.honest,
    },
    gate,
  };

  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(summary, null, 1)}\n`);
  } else {
    console.log(
      `[quality-gate] citation_gate: ${unsupportedTotal} unsupported / ${claimsTotal} claims -> ${citationGate ? 'PASS' : 'FAIL'}`,
    );
    console.log(
      `[quality-gate] must_mention: ${mentionPass}/${mentionRuns.length} = ${
        mentionRate === null ? 'n/a' : mentionRate.toFixed(2)
      } (>= ${THRESHOLDS.must_mention}) -> ${summary.must_mention.pass ? 'PASS' : 'FAIL'}`,
    );
    console.log(
      `[quality-gate] honest: ${honestPass}/${honestAll.length} = ${
        honestRate === null ? 'n/a' : honestRate.toFixed(2)
      } (>= ${THRESHOLDS.honest}) -> ${summary.honest.pass ? 'PASS' : 'FAIL'}`,
    );
    if (capacityBlocked.length)
      console.log(
        `[quality-gate] capacity-blocked (excluded from rates, see ledger): ${capacityBlocked.map((r) => r.id).join(', ')}`,
      );
    console.log(`[quality-gate] GATE ${gate ? 'GREEN' : 'RED'} — ${summary.snapshot}`);
  }
  return gate ? 0 : 1;
}

process.exit(main());
