// tests/governance-report.test.ts — WI9 proof: the governance report generator runs the
// frozen WI8 traceabilityChain derivation over stored requirements and assembles an
// honest envelope (gaps ALWAYS present, possibly empty; empty store minted like any
// other), the pure evidence-citation publish gate rejects each violation class ((a)
// missing/non-array gaps, (b) every forbidden conclusion token, (c) withGaps/gaps count
// inconsistency) and a gate rejection mints NOTHING, identical inputs dedupe to the same
// content-addressed id (timestamp-free bodies), changed store state mints a new id with
// a supersedes link to the previous report, the pinned fingerprint value is truthfully
// 'absent' and hashed into provenance.contentHash, and the CLI exits 0 on mint/dedupe,
// 2 on a gate rejection / derivation error, with usage/help on 0.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  KnowledgeObjectStore,
  type KnowledgeObject,
  type ObjectAnchor,
} from '../src/knowledge-objects.ts';
import {
  buildTraceabilityReport,
  DEFAULT_REPORT_SCOPE,
  FORBIDDEN_CONCLUSION_PHRASES,
  generateGovernanceReport,
  main,
  REPORT_PRODUCER,
  validateReportEnvelope,
  type GovernanceReport,
} from '../src/governance-report.ts';

function fixtureStore(t: any): KnowledgeObjectStore {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-wi9-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const store = new KnowledgeObjectStore(
    path.join(root, '_state', 'ko.sqlite'),
    path.join(root, '_state', 'blobs'),
  );
  t.after(() => {
    store.close();
  });
  return store;
}

const CAPTURED_AT = '2026-12-18T00:00:00.000Z';

function seed(
  store: KnowledgeObjectStore,
  input: {
    type: KnowledgeObject['type'];
    title: string;
    body?: string;
    anchors?: ObjectAnchor[];
    links?: { type: any; to: string; evidence?: string }[];
  },
): KnowledgeObject {
  const result = store.put({
    type: input.type,
    title: input.title,
    status: 'draft',
    provenance: {
      sourcePath: `fixture://${input.type}/${input.title}`,
      contentHash: `hash-${input.type}-${input.title}`,
      capturedAt: CAPTURED_AT,
      producer: 'wi9-test-fixture',
    },
    body: input.body ?? `body of ${input.title}`,
    anchors: input.anchors,
    links: input.links,
  });
  return result.object;
}

const CODE_ANCHOR: ObjectAnchor = {
  kind: 'code-symbol',
  ref: 'nop-code:svc:order',
  confidence: 'heuristic',
};

function reportObjects(store: KnowledgeObjectStore): KnowledgeObject[] {
  return store
    .list({ type: 'governance-state' })
    .filter((o) => o.provenance.producer === REPORT_PRODUCER);
}

// ---- derivation + honest envelope -------------------------------------------------

void test('report over a covered store carries implemented+verified rows and a non-empty honest gaps list', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'R1 order flow',
    anchors: [CODE_ANCHOR],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  seed(store, {
    type: 'test-result',
    title: 'TR1 order tests',
    links: [{ type: 'verifies', to: req.id }],
  });
  const report = await buildTraceabilityReport(store);
  assert.equal(report.scope, DEFAULT_REPORT_SCOPE);
  assert.equal(report.generatedFrom.requirementCount, 1);
  assert.deepEqual(report.generatedFrom.kinds, [
    'unimplemented',
    'untested',
    'unresolved-link',
    'degraded-anchor',
  ]);
  assert.deepEqual(report.coverage, { requirements: 1, implemented: 1, verified: 1, withGaps: 1 });
  assert.equal(report.requirements[0].requirementId, req.id);
  assert.equal(report.requirements[0].coverage.implemented, true);
  assert.equal(report.requirements[0].coverage.verified, true);
  // absent-mode anchors are honest degraded-anchor gaps, never dropped or claimed matched
  assert.ok(report.gaps.length >= 1);
  assert.ok(report.gaps.every((g) => g.kind === 'degraded-anchor' && g.requirementId === req.id));
  assert.equal(report.fingerprintState, 'absent');
  assert.equal(report.evidence.graphFingerprint, 'absent');
  assert.equal(validateReportEnvelope(report).ok, true);
});

void test('missing test leg / missing anchor leg / unresolved link each surface in the report gaps', async (t) => {
  const store = fixtureStore(t);
  const untested = seed(store, {
    type: 'requirement',
    title: 'R2 untested',
    anchors: [CODE_ANCHOR],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  const unimplemented = seed(store, {
    type: 'requirement',
    title: 'R3 unimplemented',
    links: [{ type: 'implements', to: `ko_${'0'.repeat(32)}` }],
  });
  const report = await buildTraceabilityReport(store);
  const kindsByReq = new Map<string, Set<string>>();
  for (const gap of report.gaps) {
    if (!kindsByReq.has(gap.requirementId)) kindsByReq.set(gap.requirementId, new Set());
    kindsByReq.get(gap.requirementId)!.add(gap.kind);
  }
  assert.ok(kindsByReq.get(untested.id)!.has('untested'));
  assert.ok(kindsByReq.get(unimplemented.id)!.has('unresolved-link'));
  assert.ok(kindsByReq.get(unimplemented.id)!.has('unimplemented'));
  assert.equal(report.coverage.withGaps, 2);
  assert.equal(validateReportEnvelope(report).ok, true);
});

void test('empty store yields the honest empty report — minted like any other, never an error', async (t) => {
  const store = fixtureStore(t);
  const report = await buildTraceabilityReport(store);
  assert.equal(report.coverage.requirements, 0);
  assert.deepEqual(report.gaps, []);
  assert.ok(Array.isArray(report.gaps)); // always present, even when empty
  assert.equal(validateReportEnvelope(report).ok, true);
  const result = await generateGovernanceReport(store, { capturedAt: CAPTURED_AT });
  assert.equal(result.gate, 'pass');
  assert.equal(result.created, true);
});

// ---- publish gate -----------------------------------------------------------------

void test('gate rejects a missing or non-array gaps field (rule a)', () => {
  const withGaps = {
    gaps: [],
    coverage: { withGaps: 0 },
    requirements: [],
    summary: 'fine.',
  } as Record<string, unknown>;
  const verdict = validateReportEnvelope({
    coverage: { withGaps: 0 },
    requirements: [],
    summary: 'fine.',
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.violations.some((v) => v.includes('rule (a)')));
  const nonArray = validateReportEnvelope({ ...withGaps, gaps: 'none' });
  assert.equal(nonArray.ok, false);
  assert.ok(nonArray.violations.some((v) => v.includes("'gaps' must be an array")));
});

void test('gate rejects every forbidden conclusion token in a summary sentence (rule b)', () => {
  for (const phrase of FORBIDDEN_CONCLUSION_PHRASES) {
    const report = {
      gaps: [],
      coverage: { withGaps: 0 },
      requirements: [],
      summary: `The store currently has ${phrase}.`,
    };
    const verdict = validateReportEnvelope(report);
    assert.equal(verdict.ok, false, `expected rejection for '${phrase}'`);
    assert.ok(verdict.violations[0].includes(`'${phrase}'`));
  }
});

void test('gate is sentence-scoped: a bare "complete" inside a gap reason does NOT trip it', () => {
  const report = {
    gaps: [
      {
        kind: 'unimplemented',
        leg: 'implements',
        expectedTarget: 'code-symbol-anchor',
        reason: 'chain incomplete for ko_1',
      },
    ],
    coverage: { withGaps: 1 },
    requirements: [
      {
        requirementId: 'ko_1',
        coverage: { implemented: false, verified: false },
        gapCount: 1,
        fingerprintState: 'absent',
      },
    ],
    summary: 'One requirement carries an open gap item.',
  };
  assert.equal(validateReportEnvelope(report).ok, true);
});

void test('gate rejects the withGaps=0 / non-empty gaps inconsistency (rule c)', () => {
  const report = {
    gaps: [
      {
        kind: 'untested',
        leg: 'verifies',
        expectedTarget: 'test-result-object',
        reason: 'no test',
      },
    ],
    coverage: { withGaps: 0 },
    requirements: [
      {
        requirementId: 'ko_1',
        coverage: { implemented: true, verified: false },
        gapCount: 1,
        fingerprintState: 'absent',
      },
    ],
    summary: 'Open items exist and are listed.',
  };
  const verdict = validateReportEnvelope(report);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.violations[0].includes('rule (c)'));
});

void test('gate verdict is pure: same input → same verdict, no store or I/O', async (t) => {
  const store = fixtureStore(t);
  seed(store, { type: 'requirement', title: 'R4 purity' });
  const report = await buildTraceabilityReport(store);
  const a = validateReportEnvelope(report);
  const b = validateReportEnvelope(report);
  assert.deepEqual(a, b);
});

// ---- mint path: gate first, content addressing, supersedes --------------------------

void test('mint path: gate pass → stored governance-state object with honest provenance', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'R5 minted',
    anchors: [CODE_ANCHOR],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  seed(store, {
    type: 'test-result',
    title: 'TR5 verifies R5',
    links: [{ type: 'verifies', to: req.id }],
  });
  const result = await generateGovernanceReport(store, { capturedAt: CAPTURED_AT });
  assert.equal(result.gate, 'pass');
  assert.equal(result.created, true);
  const objs = reportObjects(store);
  assert.equal(objs.length, 1);
  const obj = objs[0];
  assert.equal(obj.id, result.objectId);
  assert.equal(obj.title, 'governance-state: traceability-report traceability');
  assert.equal(obj.provenance.producer, REPORT_PRODUCER);
  assert.equal(obj.provenance.sourcePath, 'derived://traceability-report/traceability');
  assert.equal(obj.provenance.capturedAt, CAPTURED_AT);
  const report = JSON.parse(obj.body) as GovernanceReport;
  assert.ok(Array.isArray(report.gaps));
  assert.equal(report.evidence.graphFingerprint, 'absent'); // pinned truthfully
  // option (a): the pinned value is hashed into provenance.contentHash with the body
  const { sha256Hex } = await import('../src/blobs.ts');
  assert.equal(obj.provenance.contentHash, sha256Hex(obj.body));
  // retrievable through the existing object surface
  assert.equal(store.get(result.objectId!)!.id, obj.id);
});

void test('gate rejection mints NOTHING — the store is unchanged', async (t) => {
  const store = fixtureStore(t);
  seed(store, { type: 'requirement', title: 'R6 dishonest' });
  const before = store.count();
  const doctored = {
    ...(await buildTraceabilityReport(store)),
    summary: 'This store has proven complete traceability with no gaps.',
  };
  const result = await generateGovernanceReport(store, { report: doctored });
  assert.equal(result.gate, 'rejected');
  assert.equal(result.objectId, null);
  assert.ok(result.violations!.length >= 1);
  assert.equal(store.count(), before);
  assert.equal(reportObjects(store).length, 0);
});

void test('identical inputs re-run dedupe to the same content-addressed id (timestamp-free body)', async (t) => {
  const store = fixtureStore(t);
  seed(store, { type: 'requirement', title: 'R7 idempotent' });
  const first = await generateGovernanceReport(store, { capturedAt: '2026-12-18T00:00:00.000Z' });
  const second = await generateGovernanceReport(store, { capturedAt: '2026-12-18T09:00:00.000Z' });
  assert.equal(first.created, true);
  assert.equal(second.gate, 'pass');
  assert.equal(second.created, false);
  assert.equal(second.deduped, true);
  assert.equal(second.objectId, first.objectId);
  assert.equal(reportObjects(store).length, 1);
});

void test('changed store state mints a NEW id chained to the previous report via supersedes', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, { type: 'requirement', title: 'R8 evolves' });
  const first = await generateGovernanceReport(store, { capturedAt: '2026-12-18T00:00:00.000Z' });
  assert.equal(first.created, true);
  // change the derived inputs: the requirement gains a verifying test-result
  seed(store, {
    type: 'test-result',
    title: 'TR8 verifies R8',
    links: [{ type: 'verifies', to: req.id }],
  });
  const second = await generateGovernanceReport(store, { capturedAt: '2026-12-18T01:00:00.000Z' });
  assert.equal(second.created, true);
  assert.notEqual(second.objectId, first.objectId);
  assert.equal(second.supersedes, first.objectId);
  // the old report stays stored and is back-linked by the new one (design §4 supersede)
  const fresh = store.get(second.objectId!)!;
  const backLink = fresh.links.find((l) => l.type === 'supersedes');
  assert.ok(backLink);
  assert.equal(backLink.to, first.objectId);
  assert.equal(backLink.resolved, true);
  assert.ok(store.get(first.objectId!)); // retained, never deleted
  // a deduping re-run attaches no new supersedes chain entry
  const third = await generateGovernanceReport(store, { capturedAt: '2026-12-18T02:00:00.000Z' });
  assert.equal(third.deduped, true);
  assert.equal(third.supersedes, undefined);
});

// ---- CLI --------------------------------------------------------------------------

void test('CLI generate on a seeded store exits 0 and prints the pass envelope; re-run dedupes (exit 0)', async (t) => {
  const store = fixtureStore(t);
  seed(store, {
    type: 'requirement',
    title: 'R9 cli',
    anchors: [CODE_ANCHOR],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  const code1 = await main(['generate'], { store });
  assert.equal(code1, 0);
  assert.equal(reportObjects(store).length, 1);
  const code2 = await main(['generate'], { store });
  assert.equal(code2, 0);
  assert.equal(reportObjects(store).length, 1);
});

void test('CLI gate rejection on a doctored dishonest payload exits 2 with violations and mints nothing', async (t) => {
  const store = fixtureStore(t);
  seed(store, { type: 'requirement', title: 'R10 doctored' });
  const before = store.count();
  const doctored = {
    ...(await buildTraceabilityReport(store)),
    summary: 'Coverage is complete for every requirement in this store.',
  };
  const code = await main(['generate'], { store, report: doctored });
  assert.equal(code, 2);
  assert.equal(store.count(), before);
  assert.equal(reportObjects(store).length, 0);
});

void test('CLI usage error exits 1 via ConfigError; --help exits 0 printing usage', async (t) => {
  const store = fixtureStore(t);
  await assert.rejects(() => main(['frobnicate'], { store }), /Usage:/);
  const code = await main(['--help'], { store });
  assert.equal(code, 0);
});

void test('CLI minted object is retrievable via the existing store surface', async (t) => {
  const store = fixtureStore(t);
  seed(store, { type: 'requirement', title: 'R11 retrieve' });
  await main(['generate'], { store });
  const objs = store.list({ type: 'governance-state' });
  assert.equal(objs.length, 1);
  assert.ok(store.get(objs[0].id));
  const report = JSON.parse(objs[0].body) as GovernanceReport;
  assert.ok(Array.isArray(report.gaps));
  assert.equal(report.evidence.graphFingerprint, 'absent');
});

// ---- T1 keyed rowset (requirements-traceability design §2.2(6)) ----

void test('report rows follow the keyed rowset: vertex rows, conflicts, unresolved keys', async (t) => {
  const store = fixtureStore(t);
  const seed = (
    title: string,
    logicalKey?: string,
    status: KnowledgeObject['status'] = 'accepted',
    links?: { type: any; to: string }[],
  ) =>
    store
      .put({
        type: 'requirement',
        title,
        status,
        provenance: {
          sourcePath: `fixture://t1/${title}`,
          contentHash: `hash-${title}`,
          capturedAt: CAPTURED_AT,
          producer: 't1-report-test-fixture',
        },
        body: `body of ${title}`,
        ...(logicalKey ? { logicalKey } : {}),
        links,
      })
      .object;
  // keyed chain: prior (accepted, superseded) ← current head — one row for the vertex
  const prior = seed('g prior', 'acme:chain');
  const head = seed('g head', 'acme:chain', 'accepted', [{ type: 'supersedes', to: prior.id }]);
  // conflict group: two independent accepted vertices
  const ambA = seed('g amb a', 'acme:amb');
  const ambB = seed('g amb b', 'acme:amb');
  // unresolved key: draft only
  seed('g draft', 'acme:draft', 'draft');
  // unkeyed: baseline per-object row
  seed('g bare', undefined, 'draft');
  const report = await buildTraceabilityReport(store, { scope: 'traceability' });
  // rows: head vertex + unkeyed object only; the superseded accepted prior is excluded
  assert.equal(report.requirements.length, 2);
  const headRow = report.requirements.find((r) => r.requirementId === head.id)!;
  assert.equal(headRow.requirementKey, 'acme:chain');
  assert.equal(headRow.versionState, 'current');
  assert.deepEqual(
    Object.keys(headRow).sort(),
    [
      'confirmationState',
      'coverage',
      'fingerprintState',
      'gapCount',
      'requirementId',
      'requirementKey',
      'reviewState',
      'versionState',
    ].sort(),
  );
  assert.equal(headRow.reviewState, 'unconfirmed');
  assert.equal(headRow.confirmationState, 'unconfirmed');
  const bareRow = report.requirements.find((r) => r.requirementId !== head.id)!;
  assert.equal(bareRow.requirementKey, undefined);
  assert.equal(bareRow.versionState, 'unversioned');
  void prior;
  // conflict channel: sorted, all candidates, never a tiebreak row
  assert.deepEqual(report.conflicts, [
    {
      logicalKey: 'acme:amb',
      candidateIds: [ambA.id, ambB.id].sort(),
      reason: 'multiple-accepted-vertices',
    },
  ]);
  // unresolved keys channel
  const draftIds = store
    .list({ type: 'requirement' })
    .filter((o) => o.logicalKey === 'acme:draft')
    .map((o) => o.id)
    .sort();
  assert.deepEqual(report.unresolvedKeys, [
    { logicalKey: 'acme:draft', state: 'no-accepted-version', objectIds: draftIds },
  ]);
  // coverage counts ROWS only (2 rows), conflict groups not counted
  assert.equal(report.coverage.requirements, 2);
});
