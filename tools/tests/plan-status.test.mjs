// tools/tests/plan-status.test.mjs — WI11 Phase 1 proof harness for
// tools/plan-status.mjs (run: `node --test tools/tests/plan-status.test.mjs`).
//
// Golden-output backward-compat proof: every pre-existing text mode's stdout is
// compared byte-for-byte against committed fixtures (tools/tests/fixtures/plan-status/)
// that were captured from the tool BEFORE the `--json` mode landed. Any change to
// legacy text output — even one space or trailing newline — fails this test.
//
// `--json` proof: each mode's JSON output parses and matches the same facts the
// text mode reports for the same fixtures (roadmap counts/remaining lines, check
// receipt facts, list rows).
//
// Exit codes are asserted too: text and JSON variants must exit identically
// (check mode exits 1 for the non-delivery-ready fixture plan, by design).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const TOOL = join(repoRoot, 'tools', 'plan-status.mjs');
const FIX = join(repoRoot, 'tools', 'tests', 'fixtures', 'plan-status');

/** Run the tool, capturing stdout and the exit code. */
function run(args) {
  try {
    const stdout = execFileSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });
    return { stdout, code: 0 };
  } catch (err) {
    return { stdout: String(err.stdout ?? ''), code: err.status ?? 1 };
  }
}

function golden(name) {
  return readFileSync(join(FIX, name), 'utf8');
}

const ROADMAP = [join(FIX, 'sample-roadmap.md')];
const PLAN = [join(FIX, 'sample-plan.md')];
const PLANS_DIR = [join(FIX, 'plans')];

test('text modes are byte-identical to pre-change golden outputs', () => {
  assert.equal(run(['--roadmap', ...ROADMAP]).stdout, golden('golden-roadmap.txt'));
  const check = run(['--check', ...PLAN]);
  assert.equal(check.stdout, golden('golden-check.txt'));
  assert.equal(check.code, 1); // fixture plan is not delivery-ready — legacy behavior kept
  assert.equal(run(['--list', ...PLANS_DIR]).stdout, golden('golden-list.txt'));
  assert.equal(run(['--unfinished', ...PLANS_DIR]).stdout, golden('golden-unfinished.txt'));
});

test('--json roadmap mode parses and matches the text-mode facts', () => {
  const r = run(['--roadmap', ...ROADMAP, '--json']);
  assert.equal(r.code, 0);
  const data = JSON.parse(r.stdout);
  assert.equal(data.mode, 'roadmap');
  assert.equal(data.done, 1);
  assert.equal(data.total, 3);
  assert.equal(data.percent, 33);
  assert.equal(data.allComplete, false);
  assert.deepEqual(data.remaining, [
    'WI2 Second work item (deps: WI1)',
    'WI3 Third work item (deps: WI2)',
  ]);
});

test('--json check mode parses and matches the text-mode receipt facts', () => {
  const r = run(['--check', ...PLAN, '--json']);
  assert.equal(r.code, 1); // exit codes unchanged by --json
  const data = JSON.parse(r.stdout);
  assert.equal(data.mode, 'check');
  assert.equal(data.rawStatus, 'active');
  assert.equal(data.receiptIntegrity, true);
  assert.equal(data.deliveryReady, false);
  assert.ok(Array.isArray(data.receiptReasons));
  assert.ok(Array.isArray(data.reasons) && data.reasons.length > 0);
});

test('--json list / unfinished modes parse and match the text-mode rows', () => {
  for (const [mode, flag] of [['list', '--list'], ['unfinished', '--unfinished']]) {
    const r = run([flag, ...PLANS_DIR, '--json']);
    assert.equal(r.code, 0);
    const data = JSON.parse(r.stdout);
    assert.equal(data.mode, mode);
    assert.equal(data.count, 1);
    assert.equal(data.byStatus.active, 1);
    assert.equal(data.plans[0].status, 'active');
    assert.equal(data.plans[0].deliveryReady, false);
    assert.equal(data.plans[0].mission, 'sample');
    assert.equal(data.plans[0].workItem, 'M1-WI2');
  }
});

test('real repo roadmap and plan checks run clean in both output modes', () => {
  const roadmap = join(repoRoot, 'docs', 'roadmaps', 'nop-platform-knowledge-governance-roadmap.md');
  assert.equal(run(['--roadmap', roadmap]).code, 0);
  assert.equal(JSON.parse(run(['--roadmap', roadmap, '--json']).stdout).mode, 'roadmap');
  const plan = join(
    repoRoot,
    'docs',
    'plans',
    'nop-platform-knowledge-governance',
    '2026-12-18-wi11-governance-automation-plan.md',
  );
  assert.equal(run(['--check', plan]).code, 0);
  assert.equal(JSON.parse(run(['--check', plan, '--json']).stdout).mode, 'check');
});
