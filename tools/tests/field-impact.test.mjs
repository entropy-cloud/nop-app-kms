// tests/field-impact.test.mjs — M3-WI8 field-impact-v1 engine + CLI contract tests.
// Multi-hop projection, per-candidate direction/epistemic/via, exact-contract write
// semantics, heuristic filtering, NONE legal empty set, determinism, analyzed/ refusal
// and the CLI exit table (0/1/2) over both fixture and real artifact graphs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeFieldImpact,
  REPORT_TOP_KEYS,
  CANDIDATE_KEYS,
  WRITE_CONTRACT_KEYS,
  WRITE_CANDIDATE_KEYS,
  READ_ONLY_TARGET_KEYS,
  SUMMARY_KEYS,
  CHANNEL_EVIDENCE_KEYS,
  canonicalJson,
  sha256,
} from '../../packages/kms-search/src/field-impact.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(HERE, '..');
const REPO = path.resolve(TOOLS, '..');
const FIX = path.join(HERE, 'fixtures', 'field-impact');
const GRAPH = path.join(FIX, 'graph-mini.json');
const EXACT = path.join(FIX, 'contract-exact.json');
const MISS = path.join(FIX, 'contract-miss.json');
const CLI = path.join(TOOLS, 'field-impact.mjs');
const FIELD = 'orm-field:app.erp.sal.dao.entity.ErpSalOrder.docStatus';
const FIELD_NONE = 'orm-field:app.erp.sal.dao.entity.ErpSalOrder.unusedField';
const FIELD_HEUR = 'orm-field:app.erp.sal.dao.entity.ErpSalOrder.heuristicOnly';

const runCli = (args) =>
  spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    cwd: REPO,
    maxBuffer: 64 * 1024 * 1024,
  });

function assertClosedKeys(obj, expected, label) {
  assert.deepEqual(Object.keys(obj).sort(), [...expected].sort(), `${label} closed keys`);
}

void test('field-impact-v1: closed keys, runId, multi-hop, direction, provenance, epistemic', () => {
  const contract = JSON.parse(readFileSync(EXACT, 'utf8'));
  const report = computeFieldImpact({ graph: GRAPH, field: FIELD, contract });
  assertClosedKeys(report, REPORT_TOP_KEYS, 'top-level');
  assert.equal(report.schema, 'field-impact-v1');
  assert.equal(
    report.runId,
    'fi-' + sha256(canonicalJson({ field: FIELD, includeHeuristic: false, contract })).slice(0, 16),
  );
  assert.equal(report.field, FIELD);
  for (const c of report.candidates) assertClosedKeys(c, CANDIDATE_KEYS, 'candidate');
  assertClosedKeys(report.writeContract, WRITE_CONTRACT_KEYS, 'writeContract');
  assertClosedKeys(report.summary, SUMMARY_KEYS, 'summary');
  assertClosedKeys(report.summary.channelEvidence, CHANNEL_EVIDENCE_KEYS, 'channelEvidence');
  assert.equal(report.summary.none, false);
  assert.equal(report.summary.heuristicCount, 0);

  const byId = new Map(report.candidates.map((c) => [c.targetId, c]));
  const expectedKinds = ['view-col', 'dict', 'java-method', 'state-transition', 'test'];
  assert.deepEqual(
    [...new Set(report.candidates.map((c) => c.targetKind))].sort(),
    expectedKinds.sort(),
    'all five graph-native target kinds reached',
  );
  // direct incoming edges (stored view-col/dict -> field) are direction 'in'
  const viewCol = byId.get('view-col:erp/sal/ErpSalOrder.view.xml#list/docStatus');
  assert.equal(viewCol.hops, 1);
  assert.equal(viewCol.direction, 'in');
  assert.equal(viewCol.provenance, 'structural');
  assert.equal(viewCol.epistemic, 'measured');
  assert.deepEqual(viewCol.via, ['displays']);
  const dict = byId.get('dict:erp/doc-status');
  assert.equal(dict.hops, 1);
  assert.equal(dict.direction, 'in');
  assert.deepEqual(dict.via, ['validates-by-dict']);
  // multi-hop outgoing chain: field -> page -> xbiz-action -> bean -> java-method
  // -> state-transition -> test (stored direction follows traversal = 'out')
  const method = byId.get('java-method:app.erp.sal.service.ErpSalOrderApproveProcessor.handle');
  assert.equal(method.hops, 4);
  assert.equal(method.direction, 'out');
  assert.deepEqual(method.via, ['displays', 'binds-by-name', 'injects', 'calls']);
  const stateTransition = byId.get('state-transition:app.erp.sal.ErpSalOrder#approve');
  assert.equal(stateTransition.hops, 5);
  assert.equal(stateTransition.direction, 'out');
  assert.deepEqual(stateTransition.via, ['displays', 'binds-by-name', 'injects', 'calls', 'derives-from']);
  const tc = byId.get('test:SAL-ORDER-001');
  assert.equal(tc.hops, 6);
  assert.equal(tc.direction, 'out');
  assert.equal(tc.via.length, 6);
  assert.equal(report.summary.candidateCount, report.candidates.length);
  assert.equal(report.summary.reachableNodes > report.summary.candidateCount, true);
});

void test('exact operation contract: create/update write candidates + read-only view-col/dict', () => {
  const exact = JSON.parse(readFileSync(EXACT, 'utf8'));
  const report = computeFieldImpact({ graph: GRAPH, field: FIELD, contract: exact });
  assert.equal(report.writeContract.mode, 'exact-contract');
  assert.equal(report.writeContract.reason, 'exact-contract-matched');
  assert.equal(report.writeContract.writeCandidates.length, 1);
  for (const w of report.writeContract.writeCandidates)
    assertClosedKeys(w, WRITE_CANDIDATE_KEYS, 'writeCandidate');
  assert.equal(report.writeContract.writeCandidates[0].targetId, FIELD);
  assert.equal(report.writeContract.writeCandidates[0].operation, 'ErpSalOrder.update');
  assert.equal(report.writeContract.writeCandidates[0].action, 'update');
  assert.deepEqual(report.writeContract.writeCandidates[0].actors, [
    'ErpSalOrderApproveProcessor',
    'ErpSalOrderBizModel',
  ]);
  assert.equal(report.summary.writeCandidateCount, 1);
  for (const r of report.writeContract.readOnlyTargets) {
    assertClosedKeys(r, READ_ONLY_TARGET_KEYS, 'readOnlyTarget');
    assert.equal(r.write, false);
    assert.ok(['view-col', 'dict'].includes(r.targetKind));
  }
  assert.ok(report.writeContract.readOnlyTargets.some((r) => r.targetKind === 'view-col'));
  assert.ok(report.writeContract.readOnlyTargets.some((r) => r.targetKind === 'dict'));
  // java-method never becomes a write candidate (no heuristic write inference)
  assert.equal(
    report.writeContract.writeCandidates.some((w) => w.targetId.startsWith('java-method:')),
    false,
  );
  // create action via exact operation segment
  const create = computeFieldImpact({
    graph: GRAPH,
    field: FIELD,
    contract: { ...exact, operation: 'ErpSalOrder.create' },
  });
  assert.equal(create.writeContract.writeCandidates[0].action, 'create');
});

void test('contract miss: mode none, zero write candidates, no heuristic write inference', () => {
  const miss = JSON.parse(readFileSync(MISS, 'utf8'));
  const report = computeFieldImpact({ graph: GRAPH, field: FIELD, contract: miss });
  assert.equal(report.writeContract.mode, 'none');
  assert.equal(report.writeContract.reason, 'no-exact-operation-contract');
  assert.deepEqual(report.writeContract.writeCandidates, []);
  assert.equal(report.summary.writeCandidateCount, 0);
  // heuristic-looking operation name never produces a write candidate
  const heuristic = computeFieldImpact({
    graph: GRAPH,
    field: FIELD,
    contract: { ...miss, operation: 'guessUpdateFromJavaMethod', targetField: FIELD },
  });
  assert.equal(heuristic.writeContract.mode, 'none');
});

void test('heuristic filtering: name-match always heuristic and filterable via includeHeuristic', () => {
  const off = computeFieldImpact({ graph: GRAPH, field: FIELD_HEUR, includeHeuristic: false });
  assert.equal(off.summary.none, true);
  assert.deepEqual(off.candidates, []);
  const on = computeFieldImpact({ graph: GRAPH, field: FIELD_HEUR, includeHeuristic: true });
  assert.equal(on.summary.none, false);
  assert.equal(on.candidates.length, 5);
  assert.ok(on.candidates.every((c) => c.epistemic === 'heuristic'));
  assert.ok(on.candidates.some((c) => c.provenance === 'name-match'));
  const main = computeFieldImpact({ graph: GRAPH, field: FIELD, includeHeuristic: true });
  assert.ok(main.summary.heuristicCount >= 1);
  assert.equal(
    main.candidates.find((c) => c.targetKind === 'java-method' && c.targetId.includes('HeuristicAccessor')).epistemic,
    'heuristic',
  );
});

void test('NONE is a legal empty set with denominator and channelEvidence, never absent/unused', () => {
  const report = computeFieldImpact({ graph: GRAPH, field: FIELD_NONE });
  assert.equal(report.summary.none, true);
  assert.equal(report.summary.candidateCount, 0);
  assert.equal(report.summary.writeCandidateCount, 0);
  assert.ok(report.summary.denominatorNodes > 0);
  assert.ok(report.summary.denominatorEdges > 0);
  assert.equal(report.summary.channelEvidence.hitCount, 0);
  assert.equal(report.summary.channelEvidence.sweepEvidence.noHitToAbsentOrUnused, false);
  assert.equal(report.summary.channelEvidence.sweepEvidence.noneIsValidEmptySet, true);
  assert.equal(JSON.stringify(report).includes('absent/unused'), false);
});

void test('determinism: identical inputs produce byte-identical reports, no timestamps', () => {
  const contract = JSON.parse(readFileSync(EXACT, 'utf8'));
  const a = computeFieldImpact({ graph: GRAPH, field: FIELD, contract });
  const b = computeFieldImpact({ graph: GRAPH, field: FIELD, contract });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal('timestamp' in a, false);
  assert.equal('generatedAt' in a, false);
});

void test('CLI exit table: 0 analysis, 1 strict missing graph/field, 2 usage/keys/analyzed-out', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'fi-cli-'));
  try {
    const ok = runCli(['--graph', GRAPH, '--field', FIELD, '--contract', EXACT]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).runId, computeFieldImpact({ graph: GRAPH, field: FIELD, contract: JSON.parse(readFileSync(EXACT, 'utf8')) }).runId);
    const out = path.join(tmp, 'impact.json');
    const withOut = runCli(['--graph', GRAPH, '--field', FIELD, '--contract', EXACT, '--out', out]);
    assert.equal(withOut.status, 0, withOut.stderr);
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), JSON.parse(ok.stdout));

    assert.equal(runCli([]).status, 2, 'usage');
    assert.equal(runCli(['--graph', GRAPH]).status, 2, 'missing field');
    assert.equal(runCli(['--graph', path.join(tmp, 'missing.sqlite'), '--field', FIELD]).status, 2, 'missing graph');
    assert.equal(runCli(['--graph', path.join(tmp, 'missing.sqlite'), '--field', FIELD, '--strict']).status, 1, 'strict missing graph');
    assert.equal(
      runCli(['--graph', GRAPH, '--field', 'orm-field:app.erp.sal.dao.entity.ErpSalOrder.notInGraph', '--strict']).status,
      1,
      'strict missing field',
    );
    assert.equal(runCli(['--graph', GRAPH, '--field', FIELD, '--out', 'analyzed/erp-orm/impact.json']).status, 2, 'analyzed/ write');
    const badKeys = path.join(tmp, 'bad-contract.json');
    writeFileSync(badKeys, JSON.stringify({ operation: 'ErpSalOrder.update', match: 'exact' }));
    assert.equal(runCli(['--graph', GRAPH, '--field', FIELD, '--contract', badKeys]).status, 2, 'closed key violation');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('real artifact graph: pinned orm-field CLI exit 0 and honest closed report', () => {
  const graph = path.join(REPO, 'packages/kms-search/index-data/artifact-graph.sqlite');
  const r = runCli(['--graph', graph, '--field', FIELD, '--strict']);
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assertClosedKeys(report, REPORT_TOP_KEYS, 'real top-level');
  assert.equal(report.summary.denominatorNodes, 103040);
  assert.equal(report.summary.denominatorEdges, 181811, 'measured-only edge denominator');
  assert.equal(report.summary.heuristicCount, 0);
  assert.ok(report.candidates.length >= 3, 'multi-hop reachability on real graph');
  assert.ok(report.candidates.some((c) => c.targetKind === 'view-col' && c.direction === 'in'));
  assert.ok(report.candidates.some((c) => c.targetKind === 'dict' && c.direction === 'in'));
  assert.ok(report.candidates.some((c) => c.targetKind === 'test'), 'multi-hop test');
  assert.equal(report.writeContract.mode, 'none');
  const withHeur = JSON.parse(
    runCli([
      '--graph',
      graph,
      '--field',
      FIELD,
      '--include-heuristic',
      '--strict',
      '--contract',
      EXACT,
    ]).stdout,
  );
  assert.ok(withHeur.candidates.some((c) => c.targetKind === 'java-method' && c.epistemic === 'heuristic'));
  assert.equal(withHeur.writeContract.mode, 'exact-contract');
  assert.ok(report.writeContract.readOnlyTargets.every((t) => t.write === false));
});
