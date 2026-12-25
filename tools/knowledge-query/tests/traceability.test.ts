// tests/traceability.test.ts — WI7 proof: the §2.4 chain (requirement —implements→
// code-symbol anchor ←verifies— test-result, plus derived-from) derives honest
// envelopes — missing legs are typed gaps (never errors), unresolved targets surface as
// `unresolved-link`, absent-mode anchors surface as `degraded-anchor` with the truthful
// ABSENT_RESOLVER_REASON and never as matched, unrelated link types are ignored (not
// misclassified), evidence-backed links round-trip through the blob store, and a
// nonexistent requirement id is the single error case.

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
  ABSENT_RESOLVER_REASON,
  ABSENT_RESOURCE_PATH_RESOLVER_REASON,
  type NopCodeResolver,
} from '../src/code-anchor.ts';
import {
  TRACEABILITY_GAP_KINDS,
  resolveRequirementVersion,
  requirementVersionState,
  traceabilityChain,
  writeEvidenceBackedLink,
} from '../src/traceability.ts';

function fixtureStore(t: any): KnowledgeObjectStore {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-trace-'));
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
      producer: 'wi7-test-fixture',
    },
    body: input.body ?? `body of ${input.title}`,
    anchors: input.anchors,
    links: input.links,
  });
  return result.object;
}

const STUB_FINGERPRINT = 'f'.repeat(64);

/** Live-seam stub: injected ONLY at the named NopCodeResolver seam boundary. */
const stubResolver: NopCodeResolver = {
  lookupSymbol(ref: string): Promise<Awaited<ReturnType<NopCodeResolver['lookupSymbol']>>> {
    if (ref === 'nop-code:svc:order')
      return Promise.resolve({
        found: true as const,
        symbolId: 'svc:order',
        path: 'src/order.ts#order',
        graphFingerprint: STUB_FINGERPRINT,
      });
    return Promise.resolve({ found: false as const });
  },
};

const CODE_ANCHOR: ObjectAnchor = {
  kind: 'code-symbol',
  ref: 'nop-code:svc:order',
  confidence: 'heuristic',
};

void test('gap taxonomy is the closed four-kind union', () => {
  assert.deepEqual(
    [...TRACEABILITY_GAP_KINDS],
    ['unimplemented', 'untested', 'unresolved-link', 'degraded-anchor'],
  );
});

void test('full chain with a seam stub derives coverage implemented+verified, matched only via the live seam', async (t) => {
  const store = fixtureStore(t);
  // stored anchor WITH the matching fingerprint → the only path to a matched leg
  const req = seed(store, {
    type: 'requirement',
    title: 'R1 order flow',
    anchors: [{ ...CODE_ANCHOR, graphFingerprint: STUB_FINGERPRINT }],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  seed(store, {
    type: 'test-result',
    title: 'TR1 order tests',
    links: [{ type: 'verifies', to: req.id }],
  });
  const result = await traceabilityChain(store, req.id, { resolver: stubResolver });
  assert.equal(result.coverage.implemented, true);
  assert.equal(result.coverage.verified, true);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.fingerprintState, 'matched');
  const implementsLeg = result.chain.find((l) => l.leg === 'implements');
  assert.ok(implementsLeg);
  assert.equal(implementsLeg.resolved, true);
  assert.equal(implementsLeg.anchor!.status, 'matched');
  // the verifying test-result leg is incoming from the test-result object
  const verifiesLeg = result.chain.find((l) => l.leg === 'verifies');
  assert.ok(verifiesLeg);
  assert.equal(verifiesLeg.direction, 'incoming');
  assert.equal(verifiesLeg.resolved, true);
});

void test('absent-mode anchors (shipped default) surface degraded-anchor with the truthful reason, never matched', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'R2 no resolver',
    anchors: [CODE_ANCHOR],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  const result = await traceabilityChain(store, req.id); // no resolver injected
  assert.equal(result.coverage.implemented, true); // the reference exists; degraded ≠ dropped
  assert.equal(result.fingerprintState, 'absent');
  assert.ok(result.chain.every((l) => l.anchor?.fingerprintState !== 'matched'));
  const degraded = result.gaps.filter((g) => g.kind === 'degraded-anchor');
  assert.ok(degraded.length >= 1);
  for (const gap of degraded) assert.equal(gap.reason, ABSENT_RESOLVER_REASON);
  assert.ok(result.gaps.every((g) => g.kind !== 'unimplemented'));
});

void test('missing test leg yields the untested gap with zero errors thrown', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'R3 untested',
    anchors: [CODE_ANCHOR],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  const result = await traceabilityChain(store, req.id);
  assert.equal(result.coverage.verified, false);
  assert.equal(result.coverage.implemented, true);
  assert.deepEqual(result.gaps.map((g) => g.kind).sort(), [
    'degraded-anchor',
    'degraded-anchor',
    'untested',
  ]);
  const untested = result.gaps.find((g) => g.kind === 'untested')!;
  assert.equal(untested.leg, 'verifies');
  assert.equal(untested.expectedTarget, 'test-result-object');
  assert.match(untested.reason, /no resolved verifies leg/);
});

void test('missing implements leg yields the unimplemented gap', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, { type: 'requirement', title: 'R4 unimplemented' });
  seed(store, {
    type: 'test-result',
    title: 'TR4 verifies R4',
    links: [{ type: 'verifies', to: req.id }],
  });
  const result = await traceabilityChain(store, req.id);
  assert.equal(result.coverage.implemented, false);
  assert.equal(result.coverage.verified, true);
  const gap = result.gaps.find((g) => g.kind === 'unimplemented')!;
  assert.equal(gap.leg, 'implements');
  assert.equal(gap.expectedTarget, 'code-symbol-anchor');
});

void test('unresolved link targets surface as unresolved-link gaps, not errors', async (t) => {
  const store = fixtureStore(t);
  const missingId = `ko_${'0'.repeat(32)}`;
  const req = seed(store, {
    type: 'requirement',
    title: 'R5 dangling implements',
    links: [{ type: 'implements', to: missingId }],
  });
  assert.equal(req.unresolvedLinks.length, 1); // stored honestly at write time
  const result = await traceabilityChain(store, req.id);
  const gap = result.gaps.find((g) => g.kind === 'unresolved-link')!;
  assert.equal(gap.leg, 'implements');
  assert.equal(gap.ref, missingId);
  assert.match(gap.reason, /target not found/);
  assert.equal(result.coverage.implemented, false);
});

void test('unrelated link types are ignored by the chain, not misclassified', async (t) => {
  const store = fixtureStore(t);
  const other = seed(store, { type: 'requirement', title: 'R6 predecessor' });
  const req = seed(store, {
    type: 'requirement',
    title: 'R6 supersedes-only',
    links: [
      { type: 'supersedes', to: other.id },
      { type: 'affects', to: other.id },
      { type: 'cites', to: other.id },
    ],
  });
  const result = await traceabilityChain(store, req.id);
  assert.deepEqual(result.chain, []);
  assert.deepEqual(result.gaps.map((g) => g.kind).sort(), ['unimplemented', 'untested']);
});

void test('derived-from legs from design/plan objects appear in the chain', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, { type: 'requirement', title: 'R7 derived' });
  seed(store, {
    type: 'design',
    title: 'D7 design derived-from R7',
    links: [{ type: 'derived-from', to: req.id }],
  });
  const result = await traceabilityChain(store, req.id);
  const leg = result.chain.find((l) => l.leg === 'derived-from');
  assert.ok(leg);
  assert.equal(leg.direction, 'incoming');
  assert.equal(leg.resolved, true);
  assert.ok(result.gaps.every((g) => g.kind !== 'unresolved-link'));
});

void test('a nonexistent requirement id is the one error case (caller mistake)', async (t) => {
  const store = fixtureStore(t);
  await assert.rejects(
    () => traceabilityChain(store, `ko_${'a'.repeat(32)}`),
    /requirement object not found/,
  );
});

void test('evidence-backed links round-trip through the blob store and dedupe', (t) => {
  const store = fixtureStore(t);
  const target = seed(store, { type: 'design', title: 'D8 evidence target' });
  const req = seed(store, { type: 'requirement', title: 'R8 evidence source' });
  const first = writeEvidenceBackedLink(
    store,
    req.id,
    { type: 'derived-from', to: target.id },
    'evidence: plan §2',
  );
  assert.equal(first.link.resolved, true);
  assert.equal(first.link.evidence, first.evidence.hash);
  assert.equal(store.blobs.getText(first.evidence.hash), 'evidence: plan §2');
  const stored = store.get(req.id)!;
  assert.equal(stored.links.find((l) => l.type === 'derived-from')!.evidence, first.evidence.hash);
  // identical evidence content → same hash, addLink no-op
  const second = writeEvidenceBackedLink(
    store,
    req.id,
    { type: 'derived-from', to: target.id },
    'evidence: plan §2',
  );
  assert.equal(second.evidence.hash, first.evidence.hash);
  assert.equal(second.evidence.created, false);
  assert.equal(second.created, false);
  const chainResult = store.get(req.id)!;
  assert.equal(chainResult.links.filter((l) => l.type === 'derived-from').length, 1);
});

void test('chain query over mixed WI2-shaped fixtures: verified, unverified, missing-anchor — field by field', async (t) => {
  const store = fixtureStore(t);
  // verified requirement (absent mode: anchor + implements + verifying test-result)
  const verified = seed(store, {
    type: 'requirement',
    title: 'R-A verified',
    anchors: [CODE_ANCHOR],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  seed(store, {
    type: 'test-result',
    title: 'TR-A verifies R-A',
    links: [{ type: 'verifies', to: verified.id }],
  });
  // unverified requirement: implements exists, no test leg
  const unverified = seed(store, {
    type: 'requirement',
    title: 'R-B unverified',
    links: [{ type: 'implements', to: 'nop-code:svc:missing' }],
  });
  // bare requirement: no anchor leg, no implements, no tests
  const bare = seed(store, { type: 'requirement', title: 'R-C bare' });

  const a = await traceabilityChain(store, verified.id);
  assert.equal(a.coverage.implemented, true);
  assert.equal(a.coverage.verified, true);
  assert.equal(a.fingerprintState, 'absent');
  assert.deepEqual(
    a.chain.map((l) => [l.leg, l.direction]),
    [
      ['code-symbol-anchor', 'stored-anchor'],
      ['implements', 'outgoing'],
      ['verifies', 'incoming'],
    ],
  );
  // stored-anchor leg AND implements leg both degrade in absent mode
  assert.deepEqual(
    a.gaps.map((g) => g.kind),
    ['degraded-anchor', 'degraded-anchor'],
  );
  for (const gap of a.gaps) assert.equal(gap.reason, ABSENT_RESOLVER_REASON);

  const b = await traceabilityChain(store, unverified.id);
  assert.deepEqual(b.coverage, { implemented: true, verified: false });
  // implements → anchor ref absent-mode: degraded-anchor legs + untested
  // implements → link-level anchor ref (no stored anchor): one degraded leg + untested
  assert.deepEqual(b.gaps.map((g) => g.kind).sort(), ['degraded-anchor', 'untested']);

  const c = await traceabilityChain(store, bare.id);
  assert.deepEqual(c.coverage, { implemented: false, verified: false });
  assert.deepEqual(c.gaps.map((g) => g.kind).sort(), ['unimplemented', 'untested']);
  assert.equal(c.chain.length, 0);
});

// ---- T1 version resolution (requirements-traceability design §2.2(4)/(5)) ----

function seedReq(
  store: KnowledgeObjectStore,
  input: {
    title: string;
    logicalKey?: string;
    status?: KnowledgeObject['status'];
    links?: { type: any; to: string }[];
    acceptanceRefs?: { ref: string; verification: 'automated' | 'manual' }[];
  },
): KnowledgeObject {
  return store
    .put({
      type: 'requirement',
      title: input.title,
      status: input.status ?? 'accepted',
      provenance: {
        sourcePath: `fixture://t1/${input.title}`,
        contentHash: `hash-${input.title}`,
        capturedAt: '2026-12-25T00:00:00.000Z',
        producer: 't1-test-fixture',
      },
      body: `body of ${input.title}`,
      ...(input.logicalKey ? { logicalKey: input.logicalKey } : {}),
      ...(input.acceptanceRefs ? { acceptanceRefs: input.acceptanceRefs } : {}),
      links: input.links,
    })
    .object;
}

void test('resolveRequirementVersion picks the unique supersedes vertex', (t) => {
  const store = fixtureStore(t);
  const old = seedReq(store, { title: 'v1', logicalKey: 'acme:one' });
  const newer = seedReq(store, {
    title: 'v2',
    logicalKey: 'acme:one',
    links: [{ type: 'supersedes', to: old.id }],
  });
  const res = resolveRequirementVersion(store, 'acme:one');
  assert.deepEqual(res, { state: 'resolved', requirementId: newer.id });
  // vertex versionState is current; the superseded accepted member is historical
  assert.equal(requirementVersionState(newer, store), 'current');
  assert.equal(requirementVersionState(old, store), 'historical');
});

void test('resolveRequirementVersion reports both conflict reasons over all candidates', (t) => {
  const store = fixtureStore(t);
  const a = seedReq(store, { title: 'a', logicalKey: 'acme:multi' });
  const b = seedReq(store, { title: 'b', logicalKey: 'acme:multi' });
  const multi = resolveRequirementVersion(store, 'acme:multi');
  assert.equal(multi.state, 'logical-key-conflict');
  assert.equal(multi.reason, 'multiple-accepted-vertices');
  assert.deepEqual(multi.candidates, [a.id, b.id].sort());
  // cycle: x supersedes y supersedes x
  const x = seedReq(store, { title: 'x', logicalKey: 'acme:cycle' });
  const y = seedReq(store, {
    title: 'y',
    logicalKey: 'acme:cycle',
    links: [{ type: 'supersedes', to: x.id }],
  });
  store.addLink(x.id, { type: 'supersedes', to: y.id });
  const cyc = resolveRequirementVersion(store, 'acme:cycle');
  assert.equal(cyc.state, 'logical-key-conflict');
  assert.equal(cyc.reason, 'supersedes-cycle');
  assert.deepEqual(cyc.candidates!.sort(), [x.id, y.id].sort());
  // conflict candidates carry versionState=conflict, never a tiebreak
  assert.equal(requirementVersionState(x, store), 'conflict');
  assert.equal(requirementVersionState(y, store), 'conflict');
});

void test('resolveRequirementVersion empty-set states and vfs: rejection-by-no-candidate', (t) => {
  const store = fixtureStore(t);
  // draft-only key → no-accepted-version
  const draft = seedReq(store, { title: 'draft-only', logicalKey: 'acme:draft', status: 'draft' });
  assert.deepEqual(resolveRequirementVersion(store, 'acme:draft'), { state: 'no-accepted-version' });
  assert.equal(requirementVersionState(draft, store), 'unaccepted');
  // unknown key → not-found; a vfs: path#section string is just a key with no candidates
  assert.deepEqual(resolveRequirementVersion(store, 'acme:never'), { state: 'not-found' });
  assert.deepEqual(resolveRequirementVersion(store, 'vfs:/docs/r.md#sec'), { state: 'not-found' });
  // no key at all → unversioned
  const bare = seedReq(store, { title: 'bare', status: 'draft' });
  assert.equal(requirementVersionState(bare, store), 'unversioned');
});

void test('traceabilityChain echoes requirementKey and versionState (T1 response fields)', async (t) => {
  const store = fixtureStore(t);
  const old = seedReq(store, { title: 'c1', logicalKey: 'acme:echo' });
  const newer = seedReq(store, {
    title: 'c2',
    logicalKey: 'acme:echo',
    links: [{ type: 'supersedes', to: old.id }],
  });
  const head = await traceabilityChain(store, newer.id);
  assert.equal(head.requirementKey, 'acme:echo');
  assert.equal(head.versionState, 'current');
  const prior = await traceabilityChain(store, old.id);
  assert.equal(prior.requirementKey, 'acme:echo');
  assert.equal(prior.versionState, 'historical');
  const bare = seedReq(store, { title: 'bare2', status: 'draft' });
  const noKey = await traceabilityChain(store, bare.id);
  assert.equal(noKey.requirementKey, undefined);
  assert.equal(noKey.versionState, 'unversioned');
});

// ---- T7 chain-leg evidence aggregation (requirements-traceability-design §4.1) ----

void test('T7: one leg keeps ALL of its distinct evidences, UTF-8 sorted and deduped; evidence is the evidenceRefs[0] projection', async (t) => {
  const store = fixtureStore(t);
  const target = seed(store, { type: 'design', title: 'T7 design target' });
  const req = seed(store, {
    type: 'requirement',
    title: 'T7 evidence fan',
    links: [{ type: 'derived-from', to: target.id, evidence: 'bbb' }],
  });
  assert.equal(store.addLink(req.id, { type: 'derived-from', to: target.id, evidence: 'aaa' }).created, true);
  // identical (type, to, evidence) re-add is a no-op — dedupe never double-counts
  assert.equal(store.addLink(req.id, { type: 'derived-from', to: target.id, evidence: 'bbb' }).created, false);
  assert.equal(store.addLink(req.id, { type: 'derived-from', to: target.id, evidence: 'ccc' }).created, true);
  const result = await traceabilityChain(store, req.id);
  assert.equal(result.chain.length, 1); // one logical leg, not three
  const leg = result.chain[0];
  assert.deepEqual(leg.evidenceRefs, ['aaa', 'bbb', 'ccc']); // UTF-8 sorted
  assert.equal(leg.evidence, 'aaa'); // legacy consumers keep reading evidenceRefs[0]
  // coverage/gaps do not change with the evidence count
  assert.deepEqual(result.coverage, { implemented: false, verified: false });
  assert.deepEqual(result.gaps.map((g) => g.kind).sort(), ['unimplemented', 'untested']);
});

void test('T7: evidence-free legs carry evidenceRefs=[] with no evidence field (all three directions)', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'T7 bare legs',
    anchors: [CODE_ANCHOR], // stored-anchor direction, never carries link evidence
    links: [
      { type: 'implements', to: 'nop-code:svc:order' }, // outgoing direction
      { type: 'derived-from', to: `ko_${'3'.repeat(32)}` }, // unresolved outgoing leg
    ],
  });
  seed(store, {
    type: 'test-result',
    title: 'T7 bare verifier',
    links: [{ type: 'verifies', to: req.id }], // incoming direction
  });
  const result = await traceabilityChain(store, req.id);
  assert.ok(result.chain.length >= 4);
  for (const leg of result.chain) {
    assert.deepEqual(leg.evidenceRefs, []);
    assert.equal('evidence' in leg, false); // absent, not null/empty-string
  }
});

void test('T7: each direction merges its same logical legs — outgoing anchor-ref, incoming verifies — into one leg with unioned evidence', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'T7 direction merges',
    anchors: [CODE_ANCHOR],
    links: [{ type: 'implements', to: 'nop-code:svc:order', evidence: 'ev-out-2' }],
  });
  assert.equal(
    store.addLink(req.id, { type: 'implements', to: 'nop-code:svc:order', evidence: 'ev-out-1' })
      .created,
    true,
  );
  const verifier = seed(store, {
    type: 'test-result',
    title: 'T7 merging verifier',
    links: [{ type: 'verifies', to: req.id, evidence: 'ev-in-2' }],
  });
  assert.equal(
    store.addLink(verifier.id, { type: 'verifies', to: req.id, evidence: 'ev-in-1' }).created,
    true,
  );
  const result = await traceabilityChain(store, req.id);
  // stored-anchor leg + merged outgoing implements leg + merged incoming verifies leg
  assert.equal(result.chain.length, 3);
  const anchorLeg = result.chain.find((l) => l.leg === 'code-symbol-anchor')!;
  assert.equal(anchorLeg.direction, 'stored-anchor');
  assert.deepEqual(anchorLeg.evidenceRefs, []);
  const implementsLeg = result.chain.find((l) => l.leg === 'implements')!;
  assert.equal(implementsLeg.direction, 'outgoing');
  assert.deepEqual(implementsLeg.evidenceRefs, ['ev-out-1', 'ev-out-2']);
  const verifiesLeg = result.chain.find((l) => l.leg === 'verifies')!;
  assert.equal(verifiesLeg.direction, 'incoming');
  assert.equal(verifiesLeg.fromId, verifier.id);
  assert.deepEqual(verifiesLeg.evidenceRefs, ['ev-in-1', 'ev-in-2']);
  assert.equal(verifiesLeg.evidence, 'ev-in-1');
  assert.deepEqual(result.coverage, { implemented: true, verified: true });
});

void test('T7: mixed resolved/unresolved links on ONE logical leg merge to resolved=true while the unresolved write still reaches the gap channel', async (t) => {
  // Same-(type,to) links always share one write-time resolution through the concrete
  // store (targets are never deleted), so the mixed case is driven at the KnowledgeStore
  // seam with crafted rows — the accumulator rule (any resolved=true wins) is what T7
  // pins, and the unresolved link must still surface in gaps link by link.
  const missingId = `ko_${'4'.repeat(32)}`;
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'T7 mixed resolution',
    links: [{ type: 'implements', to: missingId }],
  });
  const stored = store.get(req.id)!;
  const fakeChain = await traceabilityChain(
    {
      get: (id: string) => (id === req.id ? stored : undefined),
      list: (q: any) => (q.linkTarget ? [] : []),
      resolveAnchors: async () => ({ resolutions: [], fingerprintState: 'absent' }),
    } as any,
    req.id,
  );
  assert.equal(fakeChain.chain.length, 1);
  assert.equal(fakeChain.chain[0].resolved, false);
  assert.equal(fakeChain.coverage.implemented, false);
  assert.equal(fakeChain.gaps.filter((g) => g.kind === 'unresolved-link').length, 1);
  // now the crafted mixed rows: one resolved + one unresolved implements link to the
  // SAME target — the merged leg reports resolved=true, the gap channel still names
  // the unresolved write, and both evidences are unioned.
  const mixedReq = {
    ...stored,
    id: req.id,
    links: [
      { type: 'implements', to: missingId, resolved: true, evidence: 'ev-resolved' },
      { type: 'implements', to: missingId, resolved: false, evidence: 'ev-unresolved' },
    ],
    unresolvedLinks: [{ type: 'implements', to: missingId, reason: 'target-not-found' }],
  };
  const mixed = await traceabilityChain(
    {
      get: (id: string) => (id === req.id ? mixedReq : undefined),
      list: (q: any) => (q.linkTarget ? [] : []),
      resolveAnchors: async () => ({ resolutions: [], fingerprintState: 'absent' }),
    } as any,
    req.id,
  );
  assert.equal(mixed.chain.length, 1);
  assert.equal(mixed.chain[0].resolved, true);
  assert.deepEqual(mixed.chain[0].evidenceRefs, ['ev-resolved', 'ev-unresolved']);
  assert.equal(mixed.coverage.implemented, true); // coverage follows the resolved leg
  const unresolvedGap = mixed.gaps.find(
    (g) => g.kind === 'unresolved-link' && g.ref === missingId,
  );
  assert.ok(unresolvedGap, 'the unresolved write still reaches the gap channel');
});

// ---- T8: resource-path (`vfs:`) anchors resolve per scheme (design §4.2) --------

const stubResourceResolver = (
  hit: boolean,
  resourceHash?: string,
): import('../src/code-anchor.ts').ResourcePathResolver => ({
  lookupResource: () =>
    Promise.resolve(
      hit
        ? {
            found: true as const,
            path: '/a/b/view.xml',
            ...(resourceHash !== undefined ? { resourceHash } : {}),
          }
        : { found: false as const },
    ),
});

const VFS_ANCHOR: ObjectAnchor = {
  kind: 'resource-path',
  ref: 'vfs:/a/b/view.xml',
  confidence: 'heuristic',
};

void test('T8: stored vfs anchor without a resolver is a real chain leg + unresolved-link gap', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, { type: 'requirement', title: 'R9 vfs anchored', anchors: [VFS_ANCHOR] });
  const result = await traceabilityChain(store, req.id);
  // no longer silently skipped: the leg exists with the generic <anchorKind>-anchor name
  const leg = result.chain.find((l) => l.leg === 'resource-path-anchor');
  assert.ok(leg, 'resource-path stored anchor produces a chain leg');
  assert.equal(leg.direction, 'stored-anchor');
  assert.equal(leg.resolved, false);
  assert.equal(leg.anchor?.status, 'unresolved');
  assert.equal(leg.anchor?.reason, ABSENT_RESOURCE_PATH_RESOLVER_REASON);
  const gap = result.gaps.find(
    (g) => g.kind === 'unresolved-link' && g.ref === VFS_ANCHOR.ref,
  );
  assert.ok(gap, 'resolver absence produces an unresolved-link gap');
  assert.equal(gap.leg, 'resource-path-anchor');
  assert.equal(gap.expectedTarget, 'resource-path-anchor');
  assert.equal(result.coverage.implemented, false);
  assert.equal(result.fingerprintState, 'absent');
});

void test('T8: stored vfs anchor resolves matched through the injected resource-path seam', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'R10 vfs matched',
    anchors: [{ ...VFS_ANCHOR, graphFingerprint: STUB_FINGERPRINT }],
  });
  const result = await traceabilityChain(store, req.id, {
    resourcePathResolver: stubResourceResolver(true, STUB_FINGERPRINT),
  });
  const leg = result.chain.find((l) => l.leg === 'resource-path-anchor')!;
  assert.equal(leg.resolved, true);
  assert.equal(leg.anchor?.status, 'matched');
  assert.equal(leg.anchor?.fingerprintState, 'matched');
  assert.ok(!result.gaps.some((g) => g.ref === VFS_ANCHOR.ref));
  assert.equal(result.fingerprintState, 'matched');
});

void test('T8: link-level vfs implements ref without a resolver is unresolved, not implemented', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'R11 vfs implements unresolved',
    links: [{ type: 'implements', to: 'vfs:/a/b/view.xml' }],
  });
  const result = await traceabilityChain(store, req.id);
  assert.equal(result.coverage.implemented, false);
  const gap = result.gaps.find(
    (g) => g.kind === 'unresolved-link' && g.ref === 'vfs:/a/b/view.xml',
  );
  assert.ok(gap, 'unresolved vfs implements ref reaches the gap channel');
  assert.equal(gap.expectedTarget, 'resource-path-anchor');
  assert.equal(result.fingerprintState, 'absent');
});

void test('T8: link-level vfs implements ref with a hash-less hit degrades but stays implemented', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'R12 vfs implements degraded',
    links: [{ type: 'implements', to: 'vfs:/a/b/view.xml' }],
  });
  const result = await traceabilityChain(store, req.id, {
    resourcePathResolver: stubResourceResolver(true), // no resourceHash
  });
  assert.equal(result.coverage.implemented, true); // degraded ≠ dropped (nop-code parity)
  const leg = result.chain.find((l) => l.leg === 'implements')!;
  assert.equal(leg.anchor?.status, 'degraded');
  assert.equal(leg.anchor?.kind, 'resource-path');
  const gap = result.gaps.find(
    (g) => g.kind === 'degraded-anchor' && g.ref === 'vfs:/a/b/view.xml',
  );
  assert.ok(gap, 'the incomparable hit is reported as degraded-anchor');
});

void test('T8: nop-code stored-anchor regression — degraded leg + code-symbol-anchor naming unchanged', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, {
    type: 'requirement',
    title: 'R13 nop-code regression',
    anchors: [CODE_ANCHOR],
  });
  const result = await traceabilityChain(store, req.id);
  const leg = result.chain.find((l) => l.leg === 'code-symbol-anchor')!;
  assert.equal(leg.resolved, true); // degraded ≠ unresolved
  assert.equal(leg.anchor?.status, 'degraded');
  assert.ok(result.gaps.some((g) => g.kind === 'degraded-anchor'));
});

// ---- T2 source consistency + verification (requirements-traceability-design §5.2) ----

const V1_BODY = (outcome: string, acs: string[], raw: string): string =>
  [
    `test-result-format: "test-result-v1"`,
    `outcome: ${JSON.stringify(outcome)}`,
    `acs: ${JSON.stringify(acs)}`,
    `rawEvidence: ${JSON.stringify(raw)}`,
  ].join('\n');

void test('T2 source consistency: only test-result verifies legs count as verified, order-independently', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, { type: 'requirement', title: 'T2 mixed verifiers' });
  const testResult = seed(store, {
    type: 'test-result',
    title: 'T2 real verifier',
    links: [{ type: 'verifies', to: req.id }],
  });
  // a NON-test-result source also verifies: it must never contribute to coverage
  seed(store, {
    type: 'plan',
    title: 'T2 bogus verifier',
    links: [{ type: 'verifies', to: req.id }],
  });
  const result = await traceabilityChain(store, req.id);
  // order-independent verdict: the legitimate test-result verifier keeps verified=true
  // even though a later-traversed non-test-result link also resolves
  assert.equal(result.coverage.verified, true);
  // the bogus source still surfaces as an unresolved-link gap with the closed target
  const gap = result.gaps.find(
    (g) => g.kind === 'unresolved-link' && g.ref === undefined,
  ) ?? result.gaps.find((g) => g.kind === 'unresolved-link' && g.leg === 'verifies');
  assert.ok(gap, 'non-test-result verifies source produces an unresolved-link gap');
  assert.equal(gap.expectedTarget, 'test-result-object');
  assert.match(gap.reason, /not a test-result/);
  // verification carries ONLY the test-result verifier, deduped by objectId
  assert.deepEqual(result.verification.tests, [
    {
      objectId: testResult.id,
      outcome: 'unknown', // legacy (non-v1) body
      acs: [],
      rawEvidence: store.get(testResult.id)!.bodyHash,
    },
  ]);
  assert.deepEqual(result.verification.outcomes, { passed: 0, failed: 0, skipped: 0, unknown: 1 });
  // chain legs: both incoming verifies legs still present, each from its own source
  const verifiesLegs = result.chain.filter((l) => l.leg === 'verifies');
  assert.deepEqual(
    verifiesLegs.map((l) => l.fromId).sort(),
    [testResult.id, store.list({ type: 'plan' })[0].id].sort(),
  );
});

void test('T2 source consistency: verifies from ONLY non-test-result sources leaves verified=false with the gap', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, { type: 'requirement', title: 'T2 bogus-only' });
  seed(store, {
    type: 'design',
    title: 'T2 bogus design verifier',
    links: [{ type: 'verifies', to: req.id }],
  });
  const result = await traceabilityChain(store, req.id);
  assert.equal(result.coverage.verified, false);
  const gap = result.gaps.find((g) => g.kind === 'unresolved-link' && g.leg === 'verifies')!;
  assert.ok(gap);
  assert.equal(gap.expectedTarget, 'test-result-object');
  assert.deepEqual(result.verification, { tests: [], outcomes: { passed: 0, failed: 0, skipped: 0, unknown: 0 } });
});

void test('T2 verification: v1 objects project normalized fields; outcomes count over tests[]', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, { type: 'requirement', title: 'T2 verification fan' });
  const raw = store.blobs.put('raw runner bytes').hash;
  const passed = seed(store, {
    type: 'test-result',
    title: 'T2 v1 passed',
    body: V1_BODY('passed', ['a:ac', 'b:ac'], raw), // v1 bodies are producer-normalized
    links: [{ type: 'verifies', to: req.id }],
  });
  const failed = seed(store, {
    type: 'test-result',
    title: 'T2 v1 failed',
    body: V1_BODY('failed', [], 'f'.repeat(64)),
    links: [{ type: 'verifies', to: req.id }, { type: 'verifies', to: req.id }],
  });
  const legacy = seed(store, {
    type: 'test-result',
    title: 'T2 legacy unknown',
    links: [{ type: 'verifies', to: req.id }],
  });
  const result = await traceabilityChain(store, req.id);
  assert.equal(result.coverage.verified, true);
  // dedup by objectId (the double verifies link from `failed` counts once), UTF-8 sorted
  assert.deepEqual(
    result.verification.tests.map((e) => e.objectId).sort(),
    [passed.id, failed.id, legacy.id].sort(),
  );
  const byId = new Map(result.verification.tests.map((e) => [e.objectId, e]));
  assert.deepEqual(byId.get(passed.id), { objectId: passed.id, outcome: 'passed', acs: ['a:ac', 'b:ac'], rawEvidence: raw });
  assert.deepEqual(byId.get(failed.id), { objectId: failed.id, outcome: 'failed', acs: [], rawEvidence: 'f'.repeat(64) });
  assert.deepEqual(byId.get(legacy.id), {
    objectId: legacy.id,
    outcome: 'unknown',
    acs: [],
    rawEvidence: store.get(legacy.id)!.bodyHash,
  });
  assert.deepEqual(result.verification.outcomes, { passed: 1, failed: 1, skipped: 0, unknown: 1 });
});

void test('T2: verification is always present and empty for requirements without verifiers', async (t) => {
  const store = fixtureStore(t);
  const req = seed(store, { type: 'requirement', title: 'T2 no verifiers' });
  const result = await traceabilityChain(store, req.id);
  assert.deepEqual(result.verification, {
    tests: [],
    outcomes: { passed: 0, failed: 0, skipped: 0, unknown: 0 },
  });
});

// ---- T6 acceptanceRefs echo (requirements-traceability design §2.3) --------------

void test('T6: the chain echoes the declared acceptanceRefs denominator verbatim; absence stays absent', async (t) => {
  const store = fixtureStore(t);
  const declared = seedReq(store, {
    title: 'with-denominator',
    logicalKey: 'acme:den',
    acceptanceRefs: [
      { ref: 'acme:ac-2', verification: 'manual' },
      { ref: 'acme:ac-1', verification: 'automated' },
    ],
  });
  const bare = seedReq(store, { title: 'no-denominator', logicalKey: 'acme:bare-den' });
  const withRefs = await traceabilityChain(store, declared.id);
  assert.deepEqual(withRefs.acceptanceRefs, [
    { ref: 'acme:ac-1', verification: 'automated' },
    { ref: 'acme:ac-2', verification: 'manual' },
  ]);
  const withoutRefs = await traceabilityChain(store, bare.id);
  // no sidecar → no denominator field at all: absence is never faked with []
  assert.equal(withoutRefs.acceptanceRefs, undefined);
  assert.equal('acceptanceRefs' in withoutRefs, false);
});
