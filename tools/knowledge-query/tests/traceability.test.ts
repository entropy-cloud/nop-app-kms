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
import { ABSENT_RESOLVER_REASON, type NopCodeResolver } from '../src/code-anchor.ts';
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
