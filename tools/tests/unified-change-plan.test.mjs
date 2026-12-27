// tests/unified-change-plan.test.mjs — M5-WI13 unified-change-plan-v1 contract tests.
// Five pattern fixtures, P/D/F/V per-item source/epistemic/evidenceRef, real V
// command mapping, unverified honesty, determinism, analyzed/ refusal, CLI exit
// table and byte-invariance of every frozen input.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA, TOP_KEYS, SETS_KEYS, SET_ITEM_KEYS, CHANGE_KEYS, EVIDENCE_KEYS,
  UNVERIFIED_KEYS, SOURCES, EPISTEMICS, PATTERN_TO_CHANGE_KIND,
  canonicalJson, sha256, computeRunId, strictViolations, hasVerificationCommand,
  verificationCommandFor, assertOutPath, assertClosedKeys, loadPattern,
  UnifiedPlanError,
} from '../unified-change-plan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(HERE, '..');
const REPO = path.resolve(TOOLS, '..');
const CLI = path.join(TOOLS, 'unified-change-plan.mjs');
const FIX = path.join(HERE, 'fixtures', 'unified-change-plan');
const FROZEN = [
  'tools/data/change-patterns/add-persisted-field.json',
  'tools/data/change-patterns/add-state-transition-policy.json',
  'tools/data/change-patterns/add-action-processor.json',
  'tools/data/change-patterns/override-delta-bean.json',
  'tools/data/change-patterns/add-config-key-switch.json',
  'tools/data/derived-family-report.json',
  'tools/data/shadow-entities-report.json',
  'tools/data/layout-override-report.json',
  'tools/change-plan.mjs',
  'tools/change-recall-benchmark.mjs',
  'tools/data/change-recall-calibration.json',
];
const PATTERNS = Object.keys(PATTERN_TO_CHANGE_KIND);
const fixture = (name) => JSON.parse(readFileSync(path.join(FIX, `${name}.json`), 'utf8'));
const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], {
  encoding: 'utf8', cwd: REPO, maxBuffer: 64 * 1024 * 1024,
});
const runFixture = (name) => {
  const r = runCli(fixture(name).args);
  assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  return { f: fixture(name), plan: JSON.parse(r.stdout), raw: r.stdout };
};
const tmp = () => mkdtempSync(path.join(REPO, '_tmp', 'wi13-ucp-test-'));
const assertPlanShape = (plan, label) => {
  assertClosedKeys(plan, TOP_KEYS, `${label} top-level`);
  assert.equal(plan.schema, SCHEMA);
  assert.match(plan.runId, /^ucp-[0-9a-f]{16}$/);
  assertClosedKeys(plan.change, CHANGE_KEYS, `${label} change`, ['action', 'key', 'field']);
  assert.ok(plan.change.entity);
  assertClosedKeys(plan.sets, SETS_KEYS, `${label} sets`);
  assert.equal(plan.epistemic, 'heuristic', `${label} top-level epistemic is never proved`);
  const body = {
    pattern: plan.pattern, change: plan.change, sets: plan.sets,
    evidence: plan.evidence, epistemic: plan.epistemic, unverified: plan.unverified,
  };
  assert.equal(plan.runId, computeRunId(body), `${label} runId = ucp- + sha256(canonicalJson(input))[0:16]`);
  assert.equal(plan.runId, 'ucp-' + sha256(canonicalJson(body)).slice(0, 16));
  for (const k of SETS_KEYS) {
    assert.ok(Array.isArray(plan.sets[k]) && plan.sets[k].length > 0, `${label}.${k} non-empty`);
    const ids = plan.sets[k].map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length, `${label}.${k} unique ids`);
    for (const it of plan.sets[k]) {
      assertClosedKeys(it, SET_ITEM_KEYS, `${label}.${k}[]`);
      assert.ok(it.id && it.kind && it.evidenceRef && it.reason, `${label}.${k} item fields`);
      assert.ok(SOURCES.includes(it.source), `${label}.${k} source=${it.source}`);
      assert.ok(EPISTEMICS.includes(it.epistemic), `${label}.${k} epistemic=${it.epistemic}`);
      assert.notEqual(it.epistemic, 'proved', `${label}.${k} never proved`);
    }
  }
  for (const e of plan.evidence) {
    assertClosedKeys(e, EVIDENCE_KEYS, `${label}.evidence[]`, ['lines']);
    assert.ok(e.surface && e.path);
    if (e.lines !== undefined) assert.equal(typeof e.lines, 'number');
  }
  for (const u of plan.unverified) {
    assertClosedKeys(u, UNVERIFIED_KEYS, `${label}.unverified[]`);
    assert.ok(u.id && u.reason && u.evidenceRef);
  }
};

void test('five change-pattern-v1 modes: closed keys, pinned runId/counts, P/D/F/V completeness', () => {
  const seenSources = new Set();
  for (const name of PATTERNS) {
    assert.ok(Object.hasOwn(PATTERN_TO_CHANGE_KIND, name));
    assert.equal(loadPattern(name).id, name);
    const { f, plan } = runFixture(name);
    assertPlanShape(plan, name);
    assert.equal(plan.pattern, name);
    assert.equal(plan.runId, f.expected.runId, `${name} pinned runId`);
    assert.deepEqual(
      Object.fromEntries(SETS_KEYS.map((k) => [k, plan.sets[k].length])),
      f.expected.counts, `${name} pinned P/D/F/V counts`,
    );
    assert.equal(plan.unverified.length, f.expected.unverified, `${name} pinned unverified count`);
    for (const k of SETS_KEYS) {
      for (const it of plan.sets[k]) {
        assert.ok(it.evidenceRef.trim(), `${name}.${k} evidenceRef present`);
        seenSources.add(it.source);
        if (k === 'D') {
          assert.ok(
            ['regenerate-every-regen', 'regenerate-once'].includes(it.kind),
            `${name}.D distinguishes every-regen/once`,
          );
        }
        if (k === 'P') assert.equal(it.kind, 'must-hand-edit');
        if (k === 'F') assert.equal(it.kind, 'dependency-impact');
        if (k === 'V') assert.equal(it.kind, 'verification-obligation');
      }
    }
  }
  assert.deepEqual([...seenSources].sort(), [...SOURCES].sort(),
    'all six source vocabularies exercised across five patterns');
});

void test('V real verification command mapping (MC-*, _cases, fsm-check, check:proofs, config, feature)', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  const allV = [];
  for (const name of PATTERNS) allV.push(...runFixture(name).plan.sets.V);
  for (const it of allV) {
    assert.ok(hasVerificationCommand(it), `V item has a real command: ${it.id}`);
    assert.equal(it.source, 'converter');
    assert.equal(it.epistemic, 'heuristic', 'V obligation stays heuristic (execution belongs to runner)');
    const m = it.reason.match(/(node\s+\S+\.mjs|npm run\s+[a-z:0-9-]+)/);
    assert.ok(m, `real command token in ${it.id}`);
    if (m[1].startsWith('node ')) {
      assert.ok(existsSync(path.join(REPO, m[1].slice(5))), `command tool exists: ${m[1]}`);
    } else {
      assert.ok(Object.hasOwn(pkg.scripts, m[1].slice('npm run '.length)), `npm script exists: ${m[1]}`);
    }
  }
  const cmd = (id) => verificationCommandFor(id, 'ErpSalOrder');
  assert.match(cmd('MC-01'), /^node tools\/check-model-consistency\.mjs .*--checks MC-01$/);
  assert.equal(cmd('matrix-test'), 'npm run check:proofs');
  assert.equal(cmd('entity-_cases'), 'npm run check:proofs');
  assert.match(cmd('fsm-check'), /^node tools\/fsm-check\.mjs .*ErpSalOrderStateMachine\.fsm\.xml$/);
  assert.match(cmd('config-key-no-consumer'), /^node tools\/check-config-keys\.mjs /);
  assert.match(cmd('feat-attr'), /^node tools\/ingest-feature-registry\.mjs /);
  assert.equal(cmd('not-a-real-obligation'), null);
});

void test('unverified honesty: heuristic never promoted to measured, residual 553 and inputs-absent registered', () => {
  for (const name of PATTERNS) {
    const { plan } = runFixture(name);
    assert.ok(plan.unverified.some((u) => u.id === `unverified:pattern-heuristic:${name}`),
      `${name}: pattern heuristic not upgraded`);
    assert.ok(plan.unverified.some((u) => u.id === 'unverified:recall-residual-553'
      && /residual=553/.test(u.reason)), `${name}: residual 553 registered`);
    for (const k of SETS_KEYS) {
      for (const it of plan.sets[k]) {
        if (it.source === 'pattern' || it.source === 'converter') {
          assert.equal(it.epistemic, 'heuristic', `${name}.${k}: pattern/converter never measured`);
        }
        if (it.epistemic === 'measured') {
          assert.ok(['derived-family', 'artifact-graph', 'string-bindings', 'code-impact'].includes(it.source),
            `${name}.${k}: measured only on real data surfaces`);
        }
      }
    }
  }
});

void test('determinism: identical inputs produce byte-identical stdout and --out bytes, no timestamps', () => {
  const { f, raw } = runFixture('add-persisted-field');
  const again = runCli(f.args);
  assert.equal(again.status, 0);
  assert.equal(again.stdout, raw);
  assert.equal(runCli([...f.args, '--strict']).stdout, raw);
  assert.ok(!raw.match(/\b\d{10,}\b/), 'no epoch timestamps in output');
  assert.ok(!Object.keys(JSON.parse(raw)).some((k) => /timestamp|createdAt|generatedAt|date$/i.test(k)));
  const d = tmp();
  try {
    const out = path.join(d, 'plan.json');
    const r = runCli([...f.args, '--out', out]);
    assert.equal(r.status, 0);
    assert.equal(readFileSync(out, 'utf8'), raw);
    assert.match(r.stdout, /^unified-change-plan: ucp-[0-9a-f]{16} pattern=add-persisted-field /);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

void test('analyzed/ refusal, --out-protected-check and closed-key validation', () => {
  assert.throws(() => assertOutPath('analyzed/erp-orm/x.json'), UnifiedPlanError);
  assert.throws(() => assertOutPath(path.join(REPO, 'analyzed', 'x.json'), true),
    (e) => e instanceof UnifiedPlanError && e.code === 'E_OUT' && /protected-output-check/.test(e.message));
  assert.throws(() => assertOutPath(path.join(REPO, '..', 'outside.json')), UnifiedPlanError);
  assert.doesNotThrow(() => assertOutPath('_tmp/wi13/plan.json', true));

  const d = tmp();
  try {
    const bad = path.join(d, 'bad-derived.json');
    writeFileSync(bad, JSON.stringify({
      schema: 'derived-family-model-v1', runId: 'df-0000000000000000',
      extraKey: true, sourceHeads: {}, nodes: [], edges: [],
      sets: { P: [], D: [], F: [], V: [] },
    }));
    const r = runCli([
      '--pattern', 'add-persisted-field', '--entity', 'ErpSalOrder',
      '--derived', bad, '--out', path.join(d, 'out.json'),
    ]);
    assert.equal(r.status, 2, 'closed-key violation exits 2');
    assert.match(r.stderr, /unknown key extraKey/);
    assert.equal(existsSync(path.join(d, 'out.json')), false, 'no output on closed-key error');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

void test('CLI exit table: 0 normal/strict, 1 strict empty set or V without command, 2 usage/IO/closed-key/analyzed', () => {
  const d = tmp();
  try {
    const f = fixture('add-persisted-field');
    assert.equal(runCli([...f.args]).status, 0);
    assert.equal(runCli([...f.args, '--strict', '--out-protected-check']).status, 0);
    assert.equal(runCli([]).status, 2, 'usage exit 2');
    assert.equal(runCli(['--pattern', 'unknown-pattern', '--entity', 'ErpSalOrder']).status, 2, 'unknown pattern exit 2');
    assert.equal(runCli(['--pattern', 'add-persisted-field']).status, 2, 'missing entity exit 2');
    assert.equal(runCli([...f.args, '--unknown-flag']).status, 2, 'unknown flag exit 2');
    assert.equal(runCli([...f.args, '--derived', path.join(d, 'absent.json')]).status, 2, 'missing derived input exit 2');
    assert.equal(runCli([...f.args, '--out', path.join(REPO, 'analyzed', 'x.json')]).status, 2, '--out analyzed/ exit 2');
    assert.equal(runCli([...f.args, '--out-protected-check', '--out', 'analyzed/erp-orm/x.json']).status, 2,
      'protected-output-check exit 2');
    assert.equal(runCli([...f.args, '--out', path.join(REPO, '..', 'outside.json')]).status, 2,
      '--out outside repo exit 2');

    const empty = path.join(FIX, 'derived-empty-sets.json');
    const unmapped = path.join(FIX, 'derived-unmapped-v.json');
    const emptyArgs = [...f.args, '--derived', empty];
    const unmappedArgs = [...f.args, '--derived', unmapped];
    assert.equal(runCli(emptyArgs).status, 0, 'non-strict empty sets exit 0');
    assert.equal(runCli(unmappedArgs).status, 0, 'non-strict unmapped V exit 0');
    const strictEmpty = runCli([...emptyArgs, '--strict']);
    assert.equal(strictEmpty.status, 1, 'strict empty set exits 1');
    assert.match(strictEmpty.stderr, /empty set P/);
    const strictUnmapped = runCli([...unmappedArgs, '--strict']);
    assert.equal(strictUnmapped.status, 1, 'strict V without verification command exits 1');
    assert.match(strictUnmapped.stderr, /V lacking verification command/);
    assert.equal(strictViolations(JSON.parse(runCli(emptyArgs).stdout)).length, 4);
    assert.equal(strictViolations(JSON.parse(runCli(f.args).stdout)).length, 0);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

void test('frozen inputs (five patterns, three WI10 reports, change-plan, benchmark, calibration) byte-identical to HEAD', () => {
  const r = spawnSync('git', ['-C', REPO, 'diff', '--exit-code', 'HEAD', '--', ...FROZEN], { encoding: 'utf8' });
  assert.equal(r.status, 0, `frozen inputs byte-identical to HEAD: ${r.stderr}`);
});
