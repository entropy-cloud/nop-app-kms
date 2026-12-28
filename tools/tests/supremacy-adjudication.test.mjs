// tools/tests/supremacy-adjudication.test.mjs — analysis-supremacy-adjudication-v1
// contract tests (analysis-capability-supremacy M7-WI25 Phase 2/3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SCHEMA, TOP_KEYS, DIMENSION_KEYS, PENDING_KEYS, DEEP_AUDIT_KEYS,
  AUDIT_MANDATE, CLAIMS, STATUSES, canonicalJson,
} from '../supremacy-adjudication.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO, 'tools', 'supremacy-adjudication.mjs');
const OUT = '_tmp/wi27/supremacy-adjudication-test.json';
const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function generate(extra = []) {
  const r = run(['--out', OUT, ...extra]);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(readFileSync(join(REPO, OUT), 'utf8'));
}

void test('closed schema keys, seven dimensions with evidence runIds, no timestamps', () => {
  const report = generate();
  assert.equal(report.schema, SCHEMA);
  assert.deepEqual(Object.keys(report).sort(), [...TOP_KEYS].sort());
  assert.match(report.runId, /^adj-[a-f0-9]{16}$/);
  const body = { ...report };
  delete body.runId;
  const expected = `adj-${createHash('sha256').update(JSON.stringify(canonicalJson(body))).digest('hex').slice(0, 16)}`;
  assert.equal(report.runId, expected, 'runId = adj- + sha256(canonicalJson(input))[0:16]');
  assert.equal(JSON.stringify(report).match(/\d{4}-\d{2}-\d{2}T\d{2}:/), null, 'no ISO timestamps');
  assert.equal(JSON.stringify(report).includes('generatedAt'), false);
  assert.deepEqual(report.dimensions.map((d) => d.id), ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7'], 'M1–M7 covered');
  for (const d of report.dimensions) {
    assert.deepEqual(Object.keys(d).sort(), [...DIMENSION_KEYS].sort(), `dimension ${d.id} closed keys`);
    assert.ok(STATUSES.includes(d.status), `dimension ${d.id} legal status`);
    assert.ok(d.evidence.length >= 1, `dimension ${d.id} has evidence`);
    for (const e of d.evidence) {
      assert.deepEqual(Object.keys(e).sort(), ['path', 'runId']);
      assert.ok(e.runId && e.runId.length >= 6, `dimension ${d.id} evidence carries a runId`);
      assert.ok(e.path.startsWith('tools/') || e.path.startsWith('docs/'), `dimension ${d.id} evidence path is repo-relative`);
    }
    for (const p of d.pending) assert.ok(report.pendingRegister.some((x) => x.id === p), `${d.id} pending id ${p} registered`);
  }
  for (const p of report.pendingRegister) {
    assert.deepEqual(Object.keys(p).sort(), [...PENDING_KEYS].sort());
    assert.ok(p.reopeningCondition.length >= 10, 'every pending entry has a reopening condition');
  }
  assert.ok(report.pendingRegister.length > 0, 'pending register non-empty (honest open items)');
});

void test('supremacyClaim gate: empty receipt -> not-claimable; receipt + pending -> adjudicated-gated; unconditional unwritable', () => {
  const report = generate();
  assert.equal(report.deepAudit.receiptId, null);
  assert.equal(report.supremacyClaim, 'not-claimable', 'empty deepAudit receipt forces not-claimable');
  assert.deepEqual(Object.keys(report.deepAudit).sort(), [...DEEP_AUDIT_KEYS].sort());
  assert.equal(report.deepAudit.required, true);
  assert.equal(report.deepAudit.mandate, AUDIT_MANDATE);
  assert.deepEqual(CLAIMS, ['not-claimable', 'adjudicated-gated'], 'no unconditional value exists in the closed claim set');
  const receiptOut = '_tmp/wi27/supremacy-adjudication-receipt.json';
  const r = run(['--out', receiptOut, '--receipt', 'closure-audit-rev1', '--auditor', 'audit-wi25']);
  assert.equal(r.status, 0, r.stderr);
  const withReceipt = JSON.parse(readFileSync(join(REPO, receiptOut), 'utf8'));
  assert.equal(withReceipt.deepAudit.receiptId, 'closure-audit-rev1');
  assert.equal(withReceipt.supremacyClaim, 'adjudicated-gated', 'receipt + pending register -> only writable claim is adjudicated-gated');
});

void test('determinism: byte-identical rerun; strict exit 1 on gated-pending; analyzed/ exit 2', () => {
  const a = generate();
  const b = generate();
  assert.equal(JSON.stringify(a), JSON.stringify(b), 'double run byte-identical');
  const strict = run(['--out', '_tmp/wi27/supremacy-adjudication-strict.json', '--strict']);
  assert.equal(strict.status, 1, 'strict exits 1 while gated-pending dimensions exist');
  assert.ok(/gated-pending/.test(strict.stderr));
  const refused = run(['--out', 'analyzed/x.json']);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /analyzed/);
  const usage = run([]);
  assert.equal(usage.status, 2);
});

void test('M4 harness ①③ adjudicated: closed measured.harness13 + ledger evidence, pendingRegister 7, M2/M3 still gated', () => {
  const report = generate();
  const m4 = report.dimensions.find((d) => d.id === 'M4');
  assert.equal(m4.status, 'adjudicated');
  assert.equal(m4.gateStatus, 'runtime-differential-green');
  assert.deepEqual(m4.pending, []);
  assert.deepEqual(m4.measured.harness13, {
    status: 'differential-green',
    load: { verdict: 'proved', total: 107, proved: 107 },
    step: { verdict: 'proved', traces: 107, total: 2364, proved: 2364 },
    outOfVocabularyCells: 1,
    approxOverReports: 3,
  });
  assert.equal(
    m4.measured.split,
    'wftask ④–⑨ declaration face + bean-guard adjudicated; harness ①③ differential-green (erp 107 truth scope; 1 six-kind-out-of-vocabulary cell excluded); ④⑨ runtime clauses pending',
  );
  const ledger = JSON.parse(readFileSync(join(REPO, 'tools/data/fsm-runtime/harness13-truth-rejudge-v1.json'), 'utf8'));
  const evidence = m4.evidence.find((e) => e.path === 'tools/data/fsm-runtime/harness13-truth-rejudge-v1.json');
  assert.ok(evidence, 'M4 evidence carries the harness13 truth ledger');
  assert.equal(evidence.runId, ledger.runId);
  assert.equal(m4.measured.harness13.status, ledger.conclusion.step);
  assert.equal(m4.measured.harness13.load.total, ledger.loadDiff.denominator);
  assert.equal(m4.measured.harness13.load.proved, ledger.loadDiff.summary.proved);
  assert.equal(m4.measured.harness13.step.traces, ledger.stepDiff.total);
  assert.equal(m4.measured.harness13.step.total, ledger.stepDiff.steps.total);
  assert.equal(m4.measured.harness13.step.proved, ledger.stepDiff.steps.proved);
  assert.equal(m4.measured.harness13.outOfVocabularyCells, ledger.coverage.outOfVocabularyCells);
  assert.equal(m4.measured.harness13.approxOverReports, ledger.coverage.approxOverReports);
  assert.equal(report.pendingRegister.length, 7);
  assert.equal(report.pendingRegister.some((p) => p.id === 'harness-1-3-ask-first'), false);
  assert.deepEqual(Object.fromEntries(report.dimensions.map((d) => [d.id, d.status])), {
    M1: 'adjudicated', M2: 'gated-pending', M3: 'gated-pending', M4: 'adjudicated',
    M5: 'adjudicated', M6: 'adjudicated', M7: 'adjudicated',
  });
  assert.equal(report.supremacyClaim, 'not-claimable', 'no-receipt execution report is not claimable');
});

void test('verify mode: recompute passes on the honest report and fails loud on tampered measured', () => {
  const r1 = run(['--verify', OUT]);
  assert.equal(r1.status, 0, r1.stderr);
  const report = JSON.parse(readFileSync(join(REPO, OUT), 'utf8'));
  const tampered = structuredClone(report);
  tampered.dimensions[0].measured.modeled = 1;
  const tamperedPath = '_tmp/wi27/supremacy-adjudication-tampered.json';
  writeFileSync(join(REPO, tamperedPath), JSON.stringify(tampered, null, 2));
  const r2 = run(['--verify', tamperedPath]);
  assert.equal(r2.status, 1, 'tampered measured must fail loud against evidence recompute');
  assert.match(r2.stderr, /dimensions differ/);
  rmSync(join(REPO, tamperedPath), { force: true });
});
