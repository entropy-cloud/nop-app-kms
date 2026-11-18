// tests/quality-gate.test.ts — WI-D2 gate script: rates, thresholds, capacity exclusion,
// and the vacuous-green guard, over inline fixture snapshots (child process, real CLI).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(HERE, 'scenarios', 'quality-gate.mjs');

function dsRun(
  id: string,
  {
    status = 200,
    pass = true,
    unsupported = 0,
    claims = 3,
    mention = null as boolean | null,
    check = null as string | null,
  } = {},
) {
  return {
    id,
    mode: 'deepsearch',
    pass,
    http_status: status,
    ms: 1000,
    quality: status === 200 ? { unsupported, claims, must_mention_ok: mention } : null,
    failures: check ? [{ check, detail: 'x' }] : [],
  };
}

async function runGate(t: any, report: any) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-gate-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'snapshot.json');
  writeFileSync(file, JSON.stringify(report));
  try {
    const { stdout } = await execFileAsync(process.execPath, [GATE, '--snapshot', file, '--json'], {
      encoding: 'utf8',
    });
    return JSON.parse(stdout);
  } catch (e: any) {
    // a red gate exits 1 — the JSON summary still comes back on stdout
    if (e.code === 1 && e.stdout) return JSON.parse(e.stdout);
    throw e;
  }
}

void test('gate: clean deepsearch snapshot is green (citation 0/claims, mention+honest >= 0.9)', async (t) => {
  const report = {
    honest_ids: ['honest-1'],
    scenarios: [
      dsRun('a-ds', { unsupported: 0, claims: 4, mention: true }),
      dsRun('b-ds', { unsupported: 0, claims: 2, mention: true }),
      dsRun('honest-1', { pass: true, unsupported: 0, claims: 0, mention: null }),
      {
        id: 'search-1',
        mode: 'search',
        pass: true,
        status: 200,
        ms: 5,
        quality: null,
        failures: [],
      },
    ],
  };
  const summary = await runGate(t, report);
  assert.equal(summary.gate, true);
  assert.equal(summary.citation_gate.unsupported, 0);
  assert.equal(summary.must_mention.rate, 1);
  assert.equal(summary.honest.rate, 1);
});

void test('gate: unsupported claims trip citation_gate regardless of rates', async (t) => {
  const report = {
    honest_ids: [],
    scenarios: [dsRun('a-ds', { unsupported: 2, claims: 4, mention: true })],
  };
  const summary = await runGate(t, report);
  assert.equal(summary.gate, false);
  assert.equal(summary.citation_gate.pass, false);
});

void test('gate: must_mention rate below 0.9 is red; capacity-blocked runs are excluded', async (t) => {
  const report = {
    honest_ids: [],
    scenarios: [
      dsRun('a-ds', { mention: true }),
      dsRun('b-ds', { mention: false }),
      dsRun('c-ds', { mention: false }),
      dsRun('d-ds', { mention: true }),
      // capacity-blocked: transport failure, excluded from the denominator
      dsRun('e-ds', { status: 0, pass: false, check: 'transport' }),
      dsRun('f-ds', { status: 503, pass: false, check: 'http' }),
    ],
  };
  const summary = await runGate(t, report);
  assert.equal(summary.must_mention.total, 4);
  assert.equal(summary.must_mention.passed, 2);
  assert.ok(Math.abs(summary.must_mention.rate - 0.5) < 1e-9);
  assert.equal(summary.gate, false);
  assert.deepEqual(summary.capacity_blocked.sort(), ['e-ds', 'f-ds']);
});

void test('gate: honest rate below 0.9 is red', async (t) => {
  const report = {
    honest_ids: ['h1', 'h2', 'h3'],
    scenarios: [
      dsRun('h1', { pass: true, mention: null }),
      dsRun('h2', { pass: false, mention: null, check: 'honest_empty' }),
      dsRun('h3', { pass: false, mention: null, check: 'honest_empty' }),
    ],
  };
  const summary = await runGate(t, report);
  assert.ok(Math.abs(summary.honest.rate - 1 / 3) < 1e-9);
  assert.equal(summary.gate, false);
});

void test('gate: a snapshot without runnable deepsearch scenarios exits 2 (no vacuous green)', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-gate2-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'snapshot.json');
  writeFileSync(
    file,
    JSON.stringify({
      honest_ids: [],
      scenarios: [
        {
          id: 'old-ds',
          mode: 'deepsearch',
          pass: true,
          status: 200,
          ms: 1,
          quality: null,
          failures: [],
        },
      ],
    }),
  );
  await assert.rejects(
    execFileAsync(process.execPath, [GATE, '--snapshot', file], { encoding: 'utf8' }),
    (e: any) => e.code === 2,
  );
});
