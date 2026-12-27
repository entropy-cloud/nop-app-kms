// tools/tests/analysis-benchmark-drift.test.mjs — honest re-pin duty for
// analysis-benchmark-pin-v1 (analysis-capability-supremacy M7-WI25 Phase 1).
//
// Authority: docs/architecture/analysis-benchmark.md ("Pin Snapshot Binding And
// Honest Re-Pin Duty"). Drift ≠ benchmark red, unregistered drift ≠ silent green.
//
// Truth table (fail-loud on the missing adjudication only):
//   1. no live drift                        -> pass
//   2. live drift + registered adjudication -> pass (driftRegister[] entry with
//      adjudication in {repin-required, repinned, declared-stable})
//   3. live drift + unregistered            -> exit 1
//   4. pinned face hash mismatch (corrupted snapshot face, not live drift) -> exit 1
//
// Cost (default-on, measured 2026-12-28 @ pin-0d3792d): one full live recompute of
// the three consumed faces — analysis-denominator (~30 s, 35 MB output), coverage
// gate-status (<1 s), change-recall replay Q1 over the pinned erp checkout (~5 s) —
// plus 20 sha256 input verifications (<1 s); ~38 s wall per full `node --test` run
// (denominator recompute dominates). This is the documented cost of keeping the
// drift class detectable instead of blind.
//
// Scenario mode (used by the truth-table drills): with WI25_SCENARIO=drift-run in
// the environment the file runs one end-to-end drift evaluation against
// WI25_DRIFT_ROOT (default: this repository) and exits 0/1 accordingly. Live faces
// are always recomputed in the real repository; WI25_DRIFT_ROOT only relocates the
// pin manifest + snapshot faces (the _tmp copy that carries the injected probe).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const THIS_FILE = fileURLToPath(import.meta.url);
const REPO = resolve(dirname(THIS_FILE), '..', '..');
const ROOT = process.env.WI25_DRIFT_ROOT ?? REPO;
export const PIN_ID = 'pin-0d3792d';
export const ADJUDICATIONS = ['repin-required', 'repinned', 'declared-stable'];
export const DRIFT_SURFACES = ['analysis-denominator-v1', 'coverage-gate-v1', 'recall-q1'];

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const rel = (p) => resolve(ROOT, p);
const run = (cmd) => spawnSync('bash', ['-c', cmd], { cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

export function loadPin(root = ROOT) {
  const manifest = JSON.parse(readFileSync(join(root, 'tools/data/analysis-benchmark-pins.json'), 'utf8'));
  if (manifest.schema !== 'analysis-benchmark-pin-v1') throw new Error(`illegal pin schema ${manifest.schema}`);
  const pin = manifest.pins.find((p) => p.id === PIN_ID);
  if (!pin) throw new Error(`pin ${PIN_ID} missing from manifest`);
  return { manifest, pin };
}

/** Verify every pin input hash. Hash mismatch = corrupted pinned face, always fatal. */
export function verifyPinHashes(pin, root = ROOT) {
  const bad = [];
  for (const [file, hash] of Object.entries(pin.inputs)) {
    const p = join(root, file);
    if (!existsSync(p)) { bad.push(`missing:${file}`); continue; }
    if (sha256(readFileSync(p)) !== hash) bad.push(`hash-mismatch:${file}`);
  }
  return bad;
}

/** Live consumed-face tokens, recomputed in the real repository (never ROOT). */
export function computeLiveTokens(repoRoot = REPO) {
  const runLive = (cmd) => spawnSync('bash', ['-c', cmd], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const d = runLive('node tools/analysis-denominator.mjs --json');
  if (d.status !== 0) throw new Error(`live denominator recompute failed: ${d.stderr.slice(0, 200)}`);
  const dr = JSON.parse(d.stdout);
  const g = runLive('node tools/check-coverage.mjs --gate-status');
  if (g.status !== 0) throw new Error(`live gate-status recompute failed: ${g.stderr.slice(0, 200)}`);
  const gr = JSON.parse(g.stdout);
  const r = runLive('node tools/change-recall-benchmark.mjs --matrix tools/data/change-recall-calibration.json --patterns tools/data/change-patterns --predictor tools/change-plan.mjs --erp /Volumes/data2/app/nop-app-erp --replay Q1 --format text | grep -E "^(change-recall-benchmark:|Q1 |  7b064d98b)"');
  if (r.status !== 0) throw new Error(`live recall replay failed: ${r.stderr.slice(0, 200)}`);
  return {
    'analysis-denominator-v1': `modeled=${dr.summary.modeled} unknown=${dr.summary.unknown} dispositions=${dr.summary.dispositions} denominatorRows=${dr.summary.denominatorRows}`,
    'coverage-gate-v1': `strictGate=${gr.strictGate} gateStatus=${gr.gateStatus} exitCode=${gr.exitCode}`,
    'recall-q1': r.stdout.replace(/\s+$/, ''),
  };
}

/** Snapshot consumed-face tokens read from ROOT (the pin face, possibly a drill copy). */
export function computeSnapshotTokens(root = ROOT) {
  const dr = JSON.parse(readFileSync(join(root, 'tools/data/analysis-denominator-v1.json'), 'utf8'));
  const gr = JSON.parse(readFileSync(join(root, 'tools/data/benchmark-snapshots/pin-0d3792d/coverage-gate-v1.json'), 'utf8'));
  const rr = readFileSync(join(root, 'tools/data/benchmark-snapshots/pin-0d3792d/recall-q1.txt'), 'utf8').replace(/\s+$/, '');
  return {
    'analysis-denominator-v1': `modeled=${dr.summary.modeled} unknown=${dr.summary.unknown} dispositions=${dr.summary.dispositions} denominatorRows=${dr.summary.denominatorRows}`,
    'coverage-gate-v1': `strictGate=${gr.strictGate} gateStatus=${gr.gateStatus} exitCode=${gr.exitCode}`,
    'recall-q1': rr,
  };
}

/**
 * Pure truth-table classifier: one row per consumed surface.
 * Rows with drift=false pass; rows with drift=true pass only when the pin's
 * driftRegister carries an entry for that surface with a legal adjudication.
 */
export function classifyDrift(pin, live, snapshot) {
  const register = Array.isArray(pin.driftRegister) ? pin.driftRegister : [];
  const problems = [];
  const rows = [];
  for (const surface of DRIFT_SURFACES) {
    const liveValue = live[surface];
    const snapshotValue = snapshot[surface];
    const drift = liveValue !== snapshotValue;
    let adjudication = null;
    if (drift) {
      const entry = register.find((e) => e?.surface === surface && ADJUDICATIONS.includes(e.adjudication));
      adjudication = entry ? entry.adjudication : null;
      if (!entry) {
        problems.push(`unregistered-drift:${surface} live=[${liveValue}] snapshot=[${snapshotValue}] — register a driftRegister[] entry (adjudication: repin-required | repinned | declared-stable) or re-pin`);
      }
    }
    rows.push({ surface, drift, liveValue, snapshotValue, ...(drift ? { adjudication } : {}) });
  }
  return { rows, ok: problems.length === 0, problems };
}

/** One full drift evaluation: integrity first, then truth table. */
export function runDriftEvaluation(root = ROOT) {
  const { pin } = loadPin(root);
  const hashErrors = verifyPinHashes(pin, root);
  if (hashErrors.length) return { ok: false, problems: hashErrors.map((e) => `pinned-face-corruption:${e}`), rows: [] };
  const live = computeLiveTokens(REPO);
  const snapshot = computeSnapshotTokens(root);
  return classifyDrift(pin, live, snapshot);
}

if (process.env.WI25_SCENARIO === 'drift-run') {
  const result = runDriftEvaluation(ROOT);
  for (const p of result.problems) console.error(`[drift] ${p}`);
  for (const row of result.rows) console.error(`[drift] ${row.surface} drift=${row.drift}${row.drift ? ` adjudication=${row.adjudication}` : ''}`);
  process.exit(result.ok ? 0 : 1);
}

void test('truth table: no-drift passes, registered drift passes, unregistered drift fails loud', () => {
  const pin = { driftRegister: [] };
  const live = { 'analysis-denominator-v1': 'modeled=1', 'coverage-gate-v1': 'strictGate=pass', 'recall-q1': 'same' };
  const snapshot = { 'analysis-denominator-v1': 'modeled=1', 'coverage-gate-v1': 'strictGate=pass', 'recall-q1': 'same' };
  assert.equal(classifyDrift(pin, live, snapshot).ok, true, 'no drift -> pass');

  const driftedSnapshot = { ...snapshot, 'recall-q1': 'TAMPERED' };
  const registered = {
    driftRegister: [{ surface: 'recall-q1', liveValue: 'same', snapshotValue: 'TAMPERED', adjudication: 'repin-required' }],
  };
  const r2 = classifyDrift(registered, live, driftedSnapshot);
  assert.equal(r2.ok, true, 'drift + registered adjudication -> pass');
  assert.equal(r2.rows.find((x) => x.surface === 'recall-q1').adjudication, 'repin-required');

  const r3 = classifyDrift(pin, live, driftedSnapshot);
  assert.equal(r3.ok, false, 'drift + unregistered -> exit 1');
  assert.ok(r3.problems[0].startsWith('unregistered-drift:recall-q1'));

  for (const bad of ['manual-override', null, undefined]) {
    const r = classifyDrift({ driftRegister: [{ surface: 'recall-q1', adjudication: bad }] }, live, driftedSnapshot);
    assert.equal(r.ok, false, `illegal adjudication ${bad} never passes`);
  }
});

void test('live consumed faces match pin-0d3792d snapshot faces (or drift is registered)', () => {
  const t0 = Date.now();
  const result = runDriftEvaluation(ROOT);
  const seconds = ((Date.now() - t0) / 1000).toFixed(1);
  assert.deepEqual(result.problems, [], `honest re-pin duty: ${result.problems.join('; ')} (evaluation cost ${seconds}s, default-on)`);
});
