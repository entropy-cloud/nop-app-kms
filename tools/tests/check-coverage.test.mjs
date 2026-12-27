// tools/tests/check-coverage.test.mjs — coverage-check-v1 gate, attribution registry,
// and roadmap checkbox consistency contract (analysis-capability-supremacy M1-WI2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA, REPORT_TOP_KEYS, ATTRIBUTION_CATEGORIES, EPISTEMIC_CATEGORIES,
  evaluateGate, buildReport, validateDenominator, validateAttribution,
  attributionKeys, computeAttributionHash, fingerprint, parseArgs,
} from '../check-coverage.mjs';
import {
  DISPOSITIONS, DENOMINATOR_KEYS, REPORT_TOP_KEYS as D_TOP, canonicalJson, sha256,
} from '../analysis-denominator.mjs';
import {
  parseRoadmapCheckboxes, convergenceClaims, judge, validateCoverageReport,
} from '../check-roadmap-consistency.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const CLI = fileURLToPath(new URL('../check-coverage.mjs', import.meta.url));
const ROADMAP_CLI = fileURLToPath(new URL('../check-roadmap-consistency.mjs', import.meta.url));
const ATTRIBUTION = path.join(REPO, 'tools', 'data', 'convergence-attribution.json');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'check-coverage-test-'));
const run = (script, args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });

/** Build a full valid analysis-denominator-v1 report from row overrides. */
function denomFixture(rows = [{ surface: 's', checkId: 'c' }], extra = {}) {
  const denominator = rows.map((r) => {
    const counts = Object.fromEntries(DISPOSITIONS.map((d) => [d, r[d] ?? 0]));
    const total = r.total ?? DISPOSITIONS.reduce((n, d) => n + counts[d], 0);
    const row = {
      surface: r.surface ?? 's',
      checkId: r.checkId ?? 'c',
      denominatorSource: 'fixture',
      recompute: 'fixture',
      ...(r.scopeDisposition === undefined ? {} : { scopeDisposition: r.scopeDisposition }),
      total,
      ...counts,
    };
    assert.deepEqual(Object.keys(row).filter((k) => !DENOMINATOR_KEYS.includes(k)), []);
    return row;
  });
  const dispositions = [];
  for (const row of denominator) {
    for (const d of DISPOSITIONS) {
      for (let i = 0; i < row[d]; i++) {
        dispositions.push({ surface: row.surface, checkId: row.checkId, id: `${row.surface}/${row.checkId}/${d}/${i}`, disposition: d, reason: 'fixture', evidenceSurface: 'fixture' });
      }
    }
  }
  dispositions.sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
  const summary = Object.fromEntries([
    ...DISPOSITIONS.map((d) => [d, dispositions.filter((x) => x.disposition === d).length]),
    ['denominatorRows', denominator.length],
    ['dispositions', dispositions.length],
  ]);
  const sourceHead = { 'erp-model': 'a'.repeat(16) };
  const report = {
    schema: 'analysis-denominator-v1',
    runId: `ad-${sha256(canonicalJson({ sourceHead, denominator, dispositions, summary })).slice(0, 16)}`,
    sourceHead, denominator, dispositions, summary, ...extra,
  };
  assert.deepEqual(Object.keys(report), [...D_TOP]);
  return report;
}

function writeDenom(dir, report = denomFixture()) {
  const f = path.join(dir, 'denominator.json');
  fs.writeFileSync(f, JSON.stringify(report, null, 2));
  return f;
}

void test('coverage-check-v1 closed schema and deterministic runId on fixtures', () => {
  assert.equal(SCHEMA, 'coverage-check-v1');
  assert.deepEqual([...ATTRIBUTION_CATEGORIES], ['tool-false-positive', 'strategy', 'declared-policy', 'erp-defect-awaiting-fix']);
  assert.deepEqual([...EPISTEMIC_CATEGORIES], ['proved', 'measured', 'heuristic', 'judged']);
  const d = denomFixture([{ surface: 's', checkId: 'c', modeled: 3 }]);
  assert.deepEqual(validateDenominator(d), d);
  assert.deepEqual(evaluateGate(d), []);
  const r1 = buildReport({ denominator: d, mode: 'strict' });
  const r2 = buildReport({ denominator: d, mode: 'strict' });
  assert.deepEqual(Object.keys(r1), [...REPORT_TOP_KEYS]);
  assert.equal(r1.runId, r2.runId);
  assert.match(r1.runId, /^cc-[a-f0-9]{16}$/);
  assert.equal(r1.runId, `cc-${sha256(canonicalJson({ ...r1, runId: undefined })).slice(0, 16)}`);
  assert.equal(JSON.stringify(r1).includes('generatedAt'), false);
  assert.equal(r1.strictGate, 'pass');
  assert.equal(r1.gateStatus, 'clean');
  assert.equal(r1.exitCode, 0);
  const closed = { ...r1, extra: 1 };
  assert.throws(() => buildReport({ denominator: closed, mode: 'strict' }), /closed-key violation/);
});

void test('four strict exit-1 conditions: unknown, unmodeled, violated, empty denominator without scopeDisposition', () => {
  const cases = [
    ['unknown', denomFixture([{ surface: 's', checkId: 'c', unknown: 2 }])],
    ['unmodeled', denomFixture([{ surface: 's', checkId: 'c', unmodeled: 1 }])],
    ['violated', denomFixture([{ surface: 's', checkId: 'c', modeled: 1 }])],
    ['empty-denominator-without-scopeDisposition', denomFixture([{ surface: 's', checkId: 'c', scopeDisposition: undefined }])],
  ];
  for (const [klass, denominator] of cases) {
    const violated = klass === 'violated' ? [{ check: 'c', reason: 'row-level violation' }] : [];
    const violations = evaluateGate(denominator, violated);
    assert.ok(violations.some((v) => v.class === klass), `expected violation class ${klass}`);
    const conv = { violated, convergence: { unexplained: 0, exitCode: 0 } };
    const strict = buildReport({ denominator, mode: 'strict', converge: conv });
    assert.equal(strict.exitCode, 1, `strict must exit 1 for ${klass}`);
    assert.equal(strict.strictGate, 'fail');
    assert.equal(strict.gateStatus, 'violations-recorded');
    const status = buildReport({ denominator, mode: 'gate-status', converge: conv });
    assert.equal(status.exitCode, 0);
    assert.equal(status.strictGate, 'fail', 'status mode never fakes a green coverage state');
    assert.equal(status.gateStatus, 'violations-recorded');
    assert.deepEqual(status.violations, strict.violations);
  }
});

void test('CLI: deterministic rerun on --denominator fixture, strict exit 1, --gate-status exit 0, analyzed/ write refusal', () => {
  const d = tmp();
  const f = writeDenom(d, denomFixture([{ surface: 's', checkId: 'c', unknown: 1 }]));
  const a = path.join(d, 'a.json'), b = path.join(d, 'b.json');
  const r1 = run(CLI, ['--denominator', f, '--out', a]);
  const r2 = run(CLI, ['--denominator', f, '--out', b]);
  assert.equal(r1.status, 1, r1.stderr);
  assert.equal(r2.status, 1, r2.stderr);
  assert.equal(fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8'));
  assert.equal(JSON.parse(fs.readFileSync(a, 'utf8')).runId, JSON.parse(fs.readFileSync(b, 'utf8')).runId);
  const s = run(CLI, ['--denominator', f, '--gate-status', '--out', path.join(d, 'status.json')]);
  assert.equal(s.status, 0, s.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'status.json'), 'utf8')).strictGate, 'fail');
  for (const p of [path.join(REPO, 'analyzed', 'x.json'), 'analyzed/out.json']) {
    const res = run(CLI, ['--denominator', f, '--out', p]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /analyzed/);
  }
  assert.throws(() => parseArgs(['--out', 'analyzed/x.json']), /analyzed/);
  const missing = run(CLI, ['--denominator', path.join(d, 'absent.json')]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /missing required input/);
});

void test('live data: WI11 closure zeroed unknown — strict gate exits 0; gate-status stays truthful', () => {
  const strict = run(CLI, ['--out', path.join(tmp(), 'strict.json')]);
  assert.equal(strict.status, 0, strict.stderr);
  const strictReport = JSON.parse(strict.stdout);
  assert.equal(strictReport.schema, SCHEMA);
  assert.equal(strictReport.strictGate, 'pass');
  assert.equal(strictReport.denominatorSummary.unknown, 0);
  assert.equal(strictReport.denominatorSummary.modeled, 73705);
  assert.deepEqual(strictReport.violations, []);
  const npm = spawnSync('npm', ['run', 'check:coverage', '--silent'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(npm.status, 0, npm.stderr);
  const statusReport = JSON.parse(npm.stdout);
  assert.equal(statusReport.strictGate, 'pass');
  assert.equal(statusReport.gateStatus, 'clean');
  assert.deepEqual(statusReport.violations, strictReport.violations);
});

void test('attribution registry: closed categories, zero-problem baseline, evidence and honesty', () => {
  const rec = JSON.parse(fs.readFileSync(ATTRIBUTION, 'utf8'));
  assert.deepEqual(Object.keys(rec).sort(), ['attributionHash', 'counts', 'findings', 'keys', 'runId', 'schema']);
  assert.equal(rec.schema, 'convergence-attribution-v1');
  assert.equal(rec.attributionHash, computeAttributionHash(rec));
  assert.equal(rec.counts.error, 0);
  assert.equal(rec.counts.warn, 0);
  assert.equal(rec.counts.problems, 0);
  assert.equal(rec.findings.length, 0);
  assert.equal(rec.keys.length, 0);
  assert.equal(rec.counts.unexplained, 0);
  assert.equal(rec.counts.erpDefectsAwaitingFix, 0);
  assert.deepEqual(attributionKeys(rec), []);
  // fail-loud negative paths kept, exercised on a synthetic single-key/finding record
  const key = {
    check: 'MC-06', code: 'fsm-state-value-not-in-dict', severity: 'warn', count: 1,
    category: 'erp-defect-awaiting-fix', epistemic: 'measured',
    evidence: ['erp:state-machines/generated/x.fsm.xml'],
    rationale: 'synthetic negative-path fixture key',
  };
  const finding = {
    check: 'MC-06', code: 'fsm-state-value-not-in-dict', severity: 'warn',
    instance: { file: 'state-machines/generated/x.fsm.xml' },
    category: 'erp-defect-awaiting-fix', epistemic: 'measured',
    evidence: ['erp:state-machines/generated/x.fsm.xml'],
    rationale: 'synthetic negative-path fixture finding',
  };
  const synthetic = { ...rec, keys: [key], findings: [finding] };
  assert.throws(() => validateAttribution({ ...synthetic, keys: [{ ...key, category: 'PASS' }] }), /illegal attribution category/);
  assert.throws(() => validateAttribution({ ...synthetic, findings: [] }, [{ check: 'MC-06', code: 'fsm-state-value-not-in-dict', backlinks: [{ surface: 'fsm', file: 'state-machines/generated/x.fsm.xml' }] }]), /attribution record missing problem/);
});

void test('CLI --verify-convergence: exit 0 with unexplained=0 and strictGate=pass after WI11 closure', () => {
  const out = path.join(tmp(), 'convergence-check.json');
  const res = run(CLI, ['--verify-convergence', '--out', out]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(report.mode, 'verify-convergence');
  assert.equal(report.strictGate, 'pass');
  assert.equal(report.gateStatus, 'clean');
  assert.equal(report.assertion, 'convergence-unexplained-zero-with-truthful-coverage-violations');
  assert.deepEqual(report.convergence, {
    error: 0, warn: 0, info: 3921, problems: 0, attributed: 0,
    unexplained: 0, deepQuestionsFailed: null, exitCode: 0, unexplainedKeys: [],
  });
  assert.equal(report.attribution.erpDefectsAwaitingFix, 0);
  assert.match(report.attribution.attributionHash, /^[a-f0-9]{64}$/);
  const bad = run(CLI, ['--verify-convergence', '--attribution', path.join(tmp(), 'absent.json')]);
  assert.equal(bad.status, 2);
});

void test('roadmap checkbox consistency: parse, stale tick exit 1, honest reopen exit 0', () => {
  const checked = '- [x] WI10 收敛验收：零未解释问题（deps: E1, E2, E3）';
  const unchecked = '- [ ] WI10 收敛验收：零未解释问题（重开原因：erp 缺陷待修）';
  const rows = parseRoadmapCheckboxes(`# R\n\n${checked}\n\n\`\`\`\n- [x] WI10 fake\n\`\`\`\n`);
  assert.equal(rows.length, 1);
  assert.equal(convergenceClaims(rows).length, 1);
  const coverageFail = buildReport({ denominator: denomFixture([{ surface: 's', checkId: 'c', unknown: 1 }]), mode: 'gate-status' });
  const failWithEmpty = buildReport({ denominator: denomFixture([{ surface: 's', checkId: 'c' }]), mode: 'strict' });
  const coveragePass = buildReport({ denominator: denomFixture([{ surface: 's', checkId: 'c', modeled: 1 }]), mode: 'strict' });
  const dirty = {
    convergence: { unexplained: 0, problems: 1, exitCode: 0 },
    attribution: { erpDefectsAwaitingFix: 1 },
  };
  const clean = {
    convergence: { unexplained: 0, problems: 0, exitCode: 0 },
    attribution: { erpDefectsAwaitingFix: 0 },
  };
  assert.equal(judge({ claims: convergenceClaims(rows), coverage: coverageFail, converge: dirty }).consistent, false);
  assert.equal(judge({ claims: convergenceClaims(rows), coverage: failWithEmpty, converge: dirty }).consistent, false);
  assert.equal(judge({ claims: convergenceClaims(rows), coverage: coveragePass, converge: clean }).consistent, true);
  const openRows = parseRoadmapCheckboxes(`# R\n${unchecked}`);
  assert.equal(judge({ claims: convergenceClaims(openRows), coverage: coverageFail, converge: dirty }).consistent, true);
  assert.equal(judge({ claims: convergenceClaims(openRows), coverage: coverageFail, converge: { ...dirty, convergence: { unexplained: 2, problems: 1, exitCode: 1 } } }).consistent, true);
  assert.equal(judge({ claims: convergenceClaims(openRows), coverage: coveragePass, converge: clean }).consistent, false);
  assert.equal(judge({ claims: [], coverage: coverageFail, converge: dirty }).consistent, false);
  assert.throws(() => validateCoverageReport({ ...coverageFail, strictGate: 'green' }), /illegal strictGate/);
});

void test('CLI check-roadmap-consistency: real roadmap passes honest reopen; stale tick fails exit 1', () => {
  const d = tmp();
  // Frozen committed coverage fixtures (WI25): the seven disposition buckets come
  // from these self-contained constants, never from the live _tmp/wi2/coverage.json,
  // so roadmap-consistency judgments cannot drift with live re-ingest. Buckets sum
  // to dispositions (conservation holds) in both fixtures.
  const frozenSummary = {
    denominatorRows: 15,
    dispositions: 100865,
    modeled: 73705,
    exemptOutOutOfScope: 2605,
    exemptLegacy: 1,
    exemptTechnical: 24554,
    future: 0,
    unknown: 0,
    unmodeled: 0,
  };
  const postClosure = {
    schema: 'coverage-check-v1',
    runId: 'cc-wi25frozenpostclosure1',
    mode: 'gate-status',
    strictGate: 'pass',
    denominatorRunId: 'ad-fcf2b584ad552b8b',
    denominatorSummary: frozenSummary,
    violations: [],
    gateStatus: 'clean',
    assertion: 'truthful-violation-recording-only',
    exitCode: 0,
  };
  const preClosure = {
    ...postClosure,
    runId: 'cc-wi25frozenpreciiosure1',
    strictGate: 'fail',
    denominatorSummary: { ...frozenSummary, modeled: 18873, unknown: 52963 },
    violations: [{ class: 'unknown', count: 52963, detail: 'unknown dispositions remain unmodeled' }],
    gateStatus: 'violations-recorded',
    exitCode: 1,
  };
  const coverageFixture = path.join(d, 'coverage-post-wi11.json');
  fs.writeFileSync(coverageFixture, JSON.stringify(postClosure));
  const real = run(ROADMAP_CLI, ['--roadmap', path.join(REPO, 'docs/roadmaps/erp-analysis-convergence-roadmap.md'), '--coverage', coverageFixture]);
  assert.equal(real.status, 0, real.stderr);
  const realReport = JSON.parse(real.stdout);
  assert.equal(realReport.strictGate, 'pass');
  assert.equal(realReport.convergence.unexplained, 0);
  assert.equal(realReport.erpDefectsAwaitingFix, 0);
  assert.equal(realReport.verdict.consistent, true);
  const stale = path.join(d, 'stale.md');
  fs.writeFileSync(stale, '- [x] WI10 收敛验收：零未解释问题\n');
  const staleFixture = path.join(d, 'coverage-pre-wi11.json');
  fs.writeFileSync(staleFixture, JSON.stringify(preClosure));
  const res = run(ROADMAP_CLI, ['--roadmap', stale, '--coverage', staleFixture]);
  assert.equal(res.status, 1, res.stderr);
  assert.equal(JSON.parse(res.stdout).verdict.problemsFound[0].kind, 'stale-ticked-convergence-claim');
});

void test('fingerprint separates per-state FSM findings with identical backlinks', () => {
  const f = (state) => ({
    check: 'MC-06', code: 'fsm-state-value-not-in-dict', severity: 'warn',
    message: `state-machines/x.fsm.xml: state "${state}" value "${state}" (string) is not an option of dict "erp/doc-status" [DRAFT, ACTIVE, CANCELLED]`,
    backlinks: [
      { surface: 'fsm', file: 'state-machines/x.fsm.xml' },
      { surface: 'orm-field', entity: 'E', field: 'docStatus' },
      { surface: 'dict', name: 'erp/doc-status' },
    ],
  });
  assert.notDeepEqual(fingerprint(f('APPROVED')), fingerprint(f('REJECTED')));
});
