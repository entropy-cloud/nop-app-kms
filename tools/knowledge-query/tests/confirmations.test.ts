// tests/confirmations.test.ts — M2-WI6 Phase 1/2: the T3 `confirmation-v1` contract
// (requirements-traceability design §5.3). Phase 1: closed field set, every rejection
// branch, deterministic identity, dedupe, supersedes append, manual evidence, producer
// allowlist (empty = reject all). Phase 2: effective-verdict/scope derivation, the four
// confirmation states, revoke/reject ordering, conflict priority, latest list, and the
// four reviewState values including the supersedes-reachable pending-review trigger.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openKnowledgeStore, type KnowledgeStore } from '../src/knowledge-store.ts';
import {
  CONFIRMATION_FORMAT,
  CONFIRMATION_REJECT_REASONS,
  CONFIRMATION_SOURCE_PREFIX,
  ConfirmationError,
  canonicalJson,
  deriveConfirmation,
  ingestConfirmations,
  listConfirmations,
  recordConfirmation,
  reviewStateFor,
} from '../src/confirmations.ts';

const OBSERVED = '2026-12-25T09:00:00Z';
const PRODUCER = 'ci:review-pipeline';

function memoryStore(): KnowledgeStore {
  const root = mkdtempSync(path.join(tmpdir(), 'wi6-blobs-'));
  const store = openKnowledgeStore(':memory:', path.join(root, 'blobs'));
  return store;
}

let hashCounter = 0;
function nextHash(): string {
  return (++hashCounter).toString(16).padStart(64, '0');
}

function requirement(
  store: KnowledgeStore,
  over: {
    logicalKey?: string;
    acceptanceRefs?: { ref: string; verification: 'automated' | 'manual' }[];
    title?: string;
  } = {},
) {
  const result = store.put({
    type: 'requirement',
    title: over.title ?? 'req under confirmation',
    status: 'accepted',
    provenance: {
      sourcePath: `requirements/spec.md#${over.logicalKey ?? over.title ?? 'R1'}`,
      contentHash: 'd'.repeat(64),
      capturedAt: OBSERVED,
      producer: 'requirements-producer',
    },
    body: 'requirement body',
    ...(over.logicalKey ? { logicalKey: over.logicalKey } : {}),
    ...(over.acceptanceRefs ? { acceptanceRefs: over.acceptanceRefs } : {}),
  });
  return result.object;
}

function attestation(store: KnowledgeStore): string {
  const hash = store.blobs.put('approval run bytes').hash;
  return `review-pipeline:run-1:${hash}`;
}

function baseRecord(
  store: KnowledgeStore,
  target: { id: string; provenance: { contentHash: string }; logicalKey?: string },
  over: Record<string, unknown> = {},
) {
  return {
    logicalKey: target.logicalKey ?? null,
    targetObjectId: target.id,
    targetContentHash: target.provenance.contentHash,
    verdict: 'confirm',
    actor: 'human:alice',
    rationale: 'reviewed against the acceptance record',
    observedAt: OBSERVED,
    evidence: [],
    attestation: attestation(store),
    ...over,
  };
}

void test('deterministic identity: same record content derives the same ko id', () => {
  const s1 = memoryStore();
  const s2 = memoryStore();
  const r1 = requirement(s1, { logicalKey: 'spec:R1' });
  const r2 = requirement(s2, { logicalKey: 'spec:R1' });
  const a = recordConfirmation(s1, baseRecord(s1, r1), {
    producer: PRODUCER,
  });
  const b = recordConfirmation(s2, baseRecord(s2, r2), {
    producer: PRODUCER,
  });
  assert.equal(a.created, true);
  assert.equal(b.created, true);
  assert.equal(a.object.id, b.object.id);
  assert.equal(a.object.title, `confirmation :: ${r1.id} :: *`);
  assert.equal(a.object.status, 'accepted');
  assert.equal(a.object.provenance.sourcePath, `${CONFIRMATION_SOURCE_PREFIX}spec`);
  assert.equal(a.object.provenance.capturedAt, OBSERVED);
  assert.equal(a.object.provenance.producer, PRODUCER);
  const derived = a.object.links.find((l) => l.type === 'derived-from');
  assert.equal(derived?.to, r1.id);
  assert.equal(derived?.resolved, true);
  s1.close();
  s2.close();
});

void test('dedupe: identical content is a no-op; different rationale/observedAt mint new objects', () => {
  const s = memoryStore();
  const r = requirement(s, { logicalKey: 'spec:R1' });
  const input = baseRecord(s, r);
  const first = recordConfirmation(s, input, { producer: PRODUCER });
  const again = recordConfirmation(s, input, { producer: PRODUCER });
  assert.equal(again.created, false);
  assert.equal(again.object.id, first.object.id);
  const other = recordConfirmation(s, { ...input, rationale: 'second pass' }, { producer: PRODUCER });
  assert.equal(other.created, true);
  assert.notEqual(other.object.id, first.object.id);
  s.close();
});

void test('supersedes: append writes a resolved supersedes link to the prior record', () => {
  const s = memoryStore();
  const r = requirement(s, { logicalKey: 'spec:R1' });
  const input = baseRecord(s, r);
  const first = recordConfirmation(s, input, { producer: PRODUCER });
  const second = recordConfirmation(
    s,
    { ...input, observedAt: '2026-12-25T10:00:00Z', supersedes: first.object.id },
    { producer: PRODUCER },
  );
  const link = second.object.links.find((l) => l.type === 'supersedes');
  assert.equal(link?.to, first.object.id);
  assert.equal(link?.resolved, true);
  const parsed = listConfirmations(s);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0]!.supersedes, []);
  assert.deepEqual(parsed[1]!.supersedes, [first.object.id]);
  s.close();
});

void test('rejection branches: every closed-set reason is reachable and nothing is minted', () => {
  const s = memoryStore();
  const keyed = requirement(s, {
    logicalKey: 'spec:R1',
    acceptanceRefs: [
      { ref: 'AC-1', verification: 'automated' },
      { ref: 'AC-2', verification: 'manual' },
    ],
  });
  const unkeyed = requirement(s, { title: 'unversioned req' });
  const expectReason = (input: Record<string, unknown>, reason: string) => {
    const before = listConfirmations(s).length;
    try {
      recordConfirmation(s, input as Parameters<typeof recordConfirmation>[1], { producer: PRODUCER });
      assert.fail(`expected rejection ${reason}`);
    } catch (e) {
      assert.ok(e instanceof ConfirmationError, `expected ConfirmationError for ${reason}`);
      assert.equal((e as ConfirmationError).reason, reason);
    }
    assert.equal(listConfirmations(s).length, before, `no object minted for ${reason}`);
  };
  const base = baseRecord(s, keyed, { acRefs: ['AC-1'] });
  // actor not human:
  expectReason({ ...base, actor: 'ai:agent-1' }, 'actor-not-human');
  // attestation syntax
  expectReason({ ...base, attestation: 'bad-attestation' }, 'attestation-syntax');
  // attestation bytes not in blob store
  expectReason(
    { ...base, attestation: `review-pipeline:run-1:${'f'.repeat(64)}` },
    'attestation-blob-missing',
  );
  // acRefs: empty, star-mixed, non-string
  expectReason({ ...base, acRefs: [] }, 'empty-ac-refs');
  expectReason({ ...base, acRefs: ['*', 'AC-1'] }, 'ac-ref-star-mixed');
  expectReason({ ...base, acRefs: [42] }, 'invalid-ac-ref');
  // unknown acceptance ref (declared denominator is AC-1/AC-2)
  expectReason({ ...base, acRefs: ['AC-9'] }, 'unknown-acceptance-ref');
  // logicalKey three-state rule
  expectReason({ ...base, logicalKey: 'spec:OTHER' }, 'logical-key-mismatch');
  expectReason({ ...base, logicalKey: null }, 'logical-key-mismatch');
  const unkeyedBase = baseRecord(s, unkeyed);
  expectReason({ ...unkeyedBase, logicalKey: 'spec:R1' }, 'logical-key-not-allowed');
  // target rules
  expectReason(
    { ...base, targetObjectId: 'ko_0000000000000000000000000000dead' },
    'target-not-found',
  );
  expectReason({ ...base, targetObjectId: 'not-a-ko-id' }, 'invalid-target-object-id');
  expectReason({ ...base, targetContentHash: 'b'.repeat(64) }, 'target-content-hash-mismatch');
  // verdict / rationale / observedAt
  expectReason({ ...base, verdict: 'maybe' }, 'invalid-verdict');
  expectReason({ ...base, rationale: '' }, 'invalid-rationale');
  expectReason({ ...base, observedAt: 'not-a-timestamp' }, 'invalid-observed-at');
  // manual coverage requires evidence (["*"] covers the manual AC-2 too)
  expectReason({ ...base, acRefs: ['AC-2'] }, 'evidence-required');
  expectReason({ ...base, acRefs: ['*'] }, 'evidence-required');
  // evidence invalid shape
  expectReason({ ...base, acRefs: ['AC-2'], evidence: [''] }, 'invalid-evidence');
  // unknown field
  expectReason({ ...base, extra: 1 }, 'unknown-field');
  // supersedes validation
  expectReason(
    { ...base, supersedes: 'ko_0000000000000000000000000000beef' },
    'invalid-supersedes',
  );
  // concrete acRefs subset accepted; manual coverage satisfied by evidence
  const ok = recordConfirmation(
    s,
    { ...base, acRefs: ['AC-2'], evidence: ['blob:approval-1'] },
    { producer: PRODUCER },
  );
  assert.equal(ok.created, true);
  s.close();
});

void test('keyless target: logicalKey omitted or null accepted, body writes null uniformly', () => {
  const s = memoryStore();
  const r = requirement(s, { title: 'unversioned req' });
  const omitted = recordConfirmation(
    s,
    baseRecord(s, r, { logicalKey: undefined }),
    { producer: PRODUCER },
  );
  const nulled = recordConfirmation(
    s,
    baseRecord(s, r, { logicalKey: null, rationale: 'alt' }),
    { producer: PRODUCER },
  );
  for (const rec of [omitted.object, nulled.object]) {
    const line = rec.body.split('\n').find((l) => l.startsWith('logicalKey:'));
    assert.equal(line, 'logicalKey: null');
  }
  assert.equal(omitted.object.provenance.sourcePath, `${CONFIRMATION_SOURCE_PREFIX}unversioned`);
  s.close();
});

void test('ingestConfirmations: empty allowlist rejects every record; bad record isolated', () => {
  const s = memoryStore();
  const r = requirement(s, { logicalKey: 'spec:R1' });
  const good = baseRecord(s, r);
  // empty allowlist = honest default: reject all
  const none = ingestConfirmations(s, { producer: PRODUCER, allowlist: [], records: [good] });
  assert.equal(none.accepted, 0);
  assert.equal(none.rejected, 1);
  assert.equal(none.results[0]!.reason, 'producer-not-allowed');
  assert.equal(listConfirmations(s).length, 0);
  // allowlisted producer: good + bad records isolated per record
  const mixed = ingestConfirmations(s, {
    producer: PRODUCER,
    allowlist: [PRODUCER, 'ci:other'],
    records: [good, { ...good, actor: 'robot:x' }],
  });
  assert.equal(mixed.accepted, 1);
  assert.equal(mixed.rejected, 1);
  assert.equal(mixed.results[0]!.ok, true);
  assert.equal(mixed.results[1]!.reason, 'actor-not-human');
  assert.equal(listConfirmations(s).length, 1);
  // non-array records / empty producer rejected outright
  assert.throws(() =>
    ingestConfirmations(s, { producer: PRODUCER, allowlist: [PRODUCER], records: {} }),
  );
  assert.throws(() => ingestConfirmations(s, { producer: '', allowlist: [PRODUCER], records: [] }));
  s.close();
});

void test('canonicalJson: keys UTF-8 sorted, no whitespace', () => {
  assert.equal(canonicalJson({ b: 1, a: [1, { z: 1, y: 2 }] }), '{"a":[1,{"y":2,"z":1}],"b":1}');
  assert.ok(!canonicalJson({ x: 1, y: 2 }).includes(' '));
});

void test('closed sets exported for the API contract', () => {
  assert.equal(CONFIRMATION_FORMAT, 'confirmation-v1');
  for (const reason of [
    'unknown-acceptance-ref',
    'producer-not-allowed',
    'attestation-blob-missing',
  ])
    assert.ok((CONFIRMATION_REJECT_REASONS as readonly string[]).includes(reason));
});

// ---- Phase 2: derivation ---------------------------------------------------------

function seedConfirmed(
  s: KnowledgeStore,
  over: {
    acRefs?: string[];
    verdict?: string;
    observedAt?: string;
    actor?: string;
    supersedes?: string;
    rationale?: string;
  } = {},
  targetOver: Parameters<typeof requirement>[1] = { logicalKey: 'spec:R1' },
) {
  const target = requirement(s, targetOver);
  const result = recordConfirmation(
    s,
    baseRecord(s, target, {
      acRefs: over.acRefs ?? ['*'],
      verdict: over.verdict ?? 'confirm',
      observedAt: over.observedAt ?? OBSERVED,
      ...(over.actor !== undefined ? { actor: over.actor } : {}),
      ...(over.rationale !== undefined ? { rationale: over.rationale } : {}),
      ...(over.supersedes !== undefined ? { supersedes: over.supersedes } : {}),
    }),
    { producer: PRODUCER },
  );
  return { target, recordId: result.object.id };
}

void test('derivation: confirmed / partial / unconfirmed over a declared denominator', () => {
  const s = memoryStore();
  const refs = [
    { ref: 'AC-1', verification: 'automated' as const },
    { ref: 'AC-2', verification: 'automated' as const },
    { ref: 'AC-3', verification: 'automated' as const },
  ];
  // confirmed: all scopes via *
  const { target: t1 } = seedConfirmed(s, {}, { logicalKey: 'spec:R1', acceptanceRefs: refs });
  const c1 = deriveConfirmation(s, t1.id);
  assert.equal(c1.state, 'confirmed');
  assert.deepEqual(c1.confirmedRefs, ['AC-1', 'AC-2', 'AC-3']);
  assert.deepEqual(c1.unconfirmedRefs, []);
  assert.deepEqual(c1.conflicts, []);
  assert.equal(c1.requirementKey, 'spec:R1');
  // partial: one scope confirmed only
  const { target: t2 } = seedConfirmed(
    s,
    { acRefs: ['AC-1'] },
    { logicalKey: 'spec:R2', acceptanceRefs: refs },
  );
  const c2 = deriveConfirmation(s, t2.id);
  assert.equal(c2.state, 'partial');
  assert.deepEqual(c2.confirmedRefs, ['AC-1']);
  assert.deepEqual(c2.unconfirmedRefs, ['AC-2', 'AC-3']);
  // unconfirmed: no confirmations at all
  const t3 = requirement(s, { logicalKey: 'spec:R3', acceptanceRefs: refs });
  const c3 = deriveConfirmation(s, t3.id);
  assert.equal(c3.state, 'unconfirmed');
  assert.deepEqual(c3.confirmedRefs, []);
  assert.deepEqual(c3.unconfirmedRefs, ['AC-1', 'AC-2', 'AC-3']);
  s.close();
});

void test('derivation: requirement-level scope without acceptanceRefs uses ["*"]', () => {
  const s = memoryStore();
  const { target } = seedConfirmed(s, {}, { logicalKey: 'spec:R1' });
  const c = deriveConfirmation(s, target.id);
  assert.equal(c.state, 'confirmed');
  assert.deepEqual(c.confirmedRefs, ['*']);
  assert.deepEqual(c.unconfirmedRefs, []);
  // unconfirmed key-less case
  const t2 = requirement(s, { title: 'bare req' });
  const c2 = deriveConfirmation(s, t2.id);
  assert.equal(c2.state, 'unconfirmed');
  assert.deepEqual(c2.confirmedRefs, []);
  assert.deepEqual(c2.unconfirmedRefs, ['*']);
  s.close();
});

void test('derivation: revoke on top of confirm un-confirms; superseded record leaves latest', () => {
  const s = memoryStore();
  const { target, recordId } = seedConfirmed(s, {}, { logicalKey: 'spec:R1' });
  assert.equal(deriveConfirmation(s, target.id).state, 'confirmed');
  recordConfirmation(
    s,
    baseRecord(s, target, {
      verdict: 'revoke',
      observedAt: '2026-12-25T10:00:00Z',
      supersedes: recordId,
      actor: 'human:bob',
      rationale: 'withdrawn after re-review',
    }),
    { producer: PRODUCER },
  );
  const c = deriveConfirmation(s, target.id);
  assert.equal(c.state, 'unconfirmed');
  assert.equal(c.latest.length, 1); // superseded record is not live
  assert.equal(c.latest[0]!.verdict, 'revoke');
  s.close();
});

void test('derivation: (observedAt, objectId) ordering picks the last record per scope', () => {
  const s = memoryStore();
  const target = requirement(s, { logicalKey: 'spec:R1' });
  // earlier confirm, later reject WITHOUT supersedes: both live, later wins
  recordConfirmation(
    s,
    baseRecord(s, target, { observedAt: '2026-12-25T09:00:00Z' }),
    { producer: PRODUCER },
  );
  recordConfirmation(
    s,
    baseRecord(s, target, {
      verdict: 'reject',
      observedAt: '2026-12-25T10:00:00Z',
      actor: 'human:bob',
      rationale: 'fails the walkthrough',
    }),
    { producer: PRODUCER },
  );
  const c = deriveConfirmation(s, target.id);
  assert.equal(c.state, 'unconfirmed');
  assert.equal(c.latest.length, 2);
  assert.equal(c.latest[0]!.verdict, 'confirm');
  assert.equal(c.latest[1]!.verdict, 'reject');
  s.close();
});

void test('derivation: same observedAt with different verdicts is a conflict, and conflict wins', () => {
  const s = memoryStore();
  const target = requirement(s, { logicalKey: 'spec:R1' });
  recordConfirmation(
    s,
    baseRecord(s, target, { observedAt: '2026-12-25T09:00:00Z' }),
    { producer: PRODUCER },
  );
  recordConfirmation(
    s,
    baseRecord(s, target, {
      verdict: 'reject',
      observedAt: '2026-12-25T09:00:00Z',
      actor: 'human:bob',
      rationale: 'differs',
    }),
    { producer: PRODUCER },
  );
  const c = deriveConfirmation(s, target.id);
  assert.equal(c.state, 'conflict');
  assert.deepEqual(c.unconfirmedRefs, ['*']);
  assert.equal(c.conflicts.length, 1);
  assert.equal(c.conflicts[0]!.scope, '*');
  assert.equal(c.conflicts[0]!.confirmations.length, 2);
  // conflict also lands in unconfirmedRefs even with a declared denominator
  const s2 = memoryStore();
  const refs = [
    { ref: 'AC-1', verification: 'automated' as const },
    { ref: 'AC-2', verification: 'automated' as const },
  ];
  const t2 = requirement(s2, { logicalKey: 'spec:R2', acceptanceRefs: refs });
  recordConfirmation(s2, baseRecord(s2, t2, { acRefs: ['AC-1'] }), { producer: PRODUCER });
  recordConfirmation(
    s2,
    baseRecord(s2, t2, {
      acRefs: ['AC-1'],
      verdict: 'reject',
      actor: 'human:bob',
      rationale: 'x',
    }),
    { producer: PRODUCER },
  );
  const c2 = deriveConfirmation(s2, t2.id);
  assert.equal(c2.state, 'conflict'); // conflict beats partial
  assert.deepEqual(c2.unconfirmedRefs, ['AC-1', 'AC-2']);
  s.close();
  s2.close();
});

void test('reviewState: current / unconfirmed / pending-review / conflict', () => {
  const s = memoryStore();
  // current: unique accepted vertex + confirmed
  const { target: v1 } = seedConfirmed(s, {}, { logicalKey: 'spec:R1' });
  assert.equal(reviewStateFor(s, v1, deriveConfirmation(s, v1.id)), 'current');
  // conflict: any scope conflict
  recordConfirmation(
    s,
    baseRecord(s, v1, {
      verdict: 'reject',
      actor: 'human:bob',
      rationale: 'x',
      observedAt: '2026-12-25T09:00:00Z',
    }),
    { producer: PRODUCER },
  );
  const conflicted = deriveConfirmation(s, v1.id);
  assert.equal(conflicted.state, 'conflict');
  assert.equal(reviewStateFor(s, v1, conflicted), 'conflict');
  s.close();

  // pending-review: v2 supersedes confirmed v1; v2 itself unconfirmed
  const s2 = memoryStore();
  const r1 = requirement(s2, { logicalKey: 'spec:R1', title: 'v1' });
  recordConfirmation(s2, baseRecord(s2, r1), { producer: PRODUCER });
  // new accepted version of the same key, superseding v1
  const v2 = s2
    .put({
      type: 'requirement',
      title: 'v2',
      status: 'accepted',
      provenance: {
        sourcePath: 'requirements/spec.md#R1-v2',
        contentHash: nextHash(),
        capturedAt: OBSERVED,
        producer: 'requirements-producer',
      },
      body: 'requirement body v2',
      logicalKey: 'spec:R1',
      links: [{ type: 'supersedes', to: r1.id }],
    })
    .object;
  const c2 = deriveConfirmation(s2, v2.id);
  assert.equal(c2.state, 'unconfirmed');
  assert.deepEqual(c2.unconfirmedRefs, ['*']);
  assert.equal(reviewStateFor(s2, v2, c2), 'pending-review');
  // a brand-new key with no confirming history is plain unconfirmed
  const fresh = requirement(s2, { logicalKey: 'spec:R9', title: 'fresh' });
  assert.equal(reviewStateFor(s2, fresh, deriveConfirmation(s2, fresh.id)), 'unconfirmed');
  s2.close();
});

// ---- Phase 2: query-face integration ----------------------------------------------

void test('query-face integration: traceabilityChain carries confirmation + reviewState; report rows follow', async () => {
  const { KnowledgeObjectStore } = await import('../src/knowledge-objects.ts');
  const { traceabilityChain } = await import('../src/traceability.ts');
  const { buildTraceabilityReport } = await import('../src/governance-report.ts');
  const root = mkdtempSync(path.join(tmpdir(), 'wi6-int-'));
  try {
    const store: KnowledgeStore = new KnowledgeObjectStore(
      path.join(root, 'ko.sqlite'),
      path.join(root, 'blobs'),
    );
    const refs = [
      { ref: 'AC-1', verification: 'automated' as const },
      { ref: 'AC-2', verification: 'automated' as const },
    ];
    const target = requirement(store, { logicalKey: 'spec:R1', acceptanceRefs: refs });
    // no confirmations yet: unconfirmed across the whole chain
    const bare = await traceabilityChain(store, target.id);
    assert.equal(bare.confirmation.state, 'unconfirmed');
    assert.equal(bare.reviewState, 'unconfirmed');
    // ingest a partial confirmation through the restricted channel
    const ingest = ingestConfirmations(store, {
      producer: PRODUCER,
      allowlist: [PRODUCER],
      records: [
        baseRecord(store, target, { acRefs: ['AC-1'], evidence: ['blob:e-1'] }),
      ],
    });
    assert.equal(ingest.rejected, 0);
    const partial = await traceabilityChain(store, target.id);
    assert.equal(partial.confirmation.state, 'partial');
    assert.deepEqual(partial.confirmation.confirmedRefs, ['AC-1']);
    assert.deepEqual(partial.confirmation.unconfirmedRefs, ['AC-2']);
    assert.equal(partial.reviewState, 'unconfirmed'); // no confirming history anywhere
    assert.equal(partial.confirmation.latest.length, 1);
    assert.equal(partial.confirmation.latest[0]!.actor, 'human:alice');
    assert.deepEqual(partial.confirmation.latest[0]!.acRefs, ['AC-1']);
    // governance report rows carry the same derivation
    const report = await buildTraceabilityReport(store);
    const row = report.requirements.find((r) => r.requirementId === target.id)!;
    assert.equal(row.reviewState, 'unconfirmed');
    assert.equal(row.confirmationState, 'partial');
    // coverage.verified is untouched by confirmations (never interpreted as confirmed)
    assert.equal(typeof partial.coverage.verified, 'boolean');
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- closure-audit regressions (§5.3(3) derivation fidelity) -----------------------

void test('regression: conflict is detected at ANY observedAt, not only the latest tie (confirm@t1, reject@t1, confirm@t2)', () => {
  const s = memoryStore();
  const target = requirement(s, { logicalKey: 'spec:RC1' });
  recordConfirmation(s, baseRecord(s, target, { observedAt: '2026-12-25T09:00:00Z' }), {
    producer: PRODUCER,
  });
  recordConfirmation(
    s,
    baseRecord(s, target, {
      verdict: 'reject',
      observedAt: '2026-12-25T09:00:00Z',
      actor: 'human:bob',
      rationale: 'no',
    }),
    { producer: PRODUCER },
  );
  recordConfirmation(
    s,
    baseRecord(s, target, { observedAt: '2026-12-25T10:00:00Z', rationale: 'later confirm' }),
    { producer: PRODUCER },
  );
  const c = deriveConfirmation(s, target.id);
  assert.equal(c.state, 'conflict'); // the t1 tie survives the later confirm
  assert.equal(c.conflicts.length, 1);
  assert.equal(c.conflicts[0]!.scope, '*');
  assert.equal(c.conflicts[0]!.confirmations.length, 2);
  assert.deepEqual(c.unconfirmedRefs, ['*']);
  s.close();
});

void test('regression: supersedes exclusion is per scope (B supersedes A but does not cover A\'s scope)', () => {
  const s = memoryStore();
  const refs = [
    { ref: 'AC-X', verification: 'automated' as const },
    { ref: 'AC-Y', verification: 'automated' as const },
  ];
  const target = requirement(s, { logicalKey: 'spec:RC2', acceptanceRefs: refs });
  const hash = target.provenance.contentHash;
  const a = recordConfirmation(
    s,
    baseRecord(s, target, { acRefs: ['AC-X'], observedAt: '2026-12-25T09:00:00Z' }),
    { producer: PRODUCER },
  );
  recordConfirmation(
    s,
    baseRecord(s, target, {
      acRefs: ['AC-Y'],
      observedAt: '2026-12-25T10:00:00Z',
      supersedes: a.object.id,
      rationale: 're-confirming the Y scope only',
    }),
    { producer: PRODUCER },
  );
  const c = deriveConfirmation(s, target.id);
  // scope AC-X keeps A's confirm (B does not cover AC-X); AC-Y is confirmed by B
  assert.equal(c.state, 'confirmed');
  assert.deepEqual(c.confirmedRefs, ['AC-X', 'AC-Y']);
  assert.deepEqual(c.unconfirmedRefs, []);
  assert.deepEqual(c.conflicts, []);
  // both records stay visible in latest: each answers a live scope
  assert.equal(c.latest.length, 2);
  s.close();
});

void test('regression: per-scope exclusion still retires a fully-covered superseded record', () => {
  const s = memoryStore();
  const refs = [
    { ref: 'AC-X', verification: 'automated' as const },
    { ref: 'AC-Y', verification: 'automated' as const },
  ];
  const target = requirement(s, { logicalKey: 'spec:RC3', acceptanceRefs: refs });
  const a = recordConfirmation(
    s,
    baseRecord(s, target, { acRefs: ['AC-X'], observedAt: '2026-12-25T09:00:00Z' }),
    { producer: PRODUCER },
  );
  recordConfirmation(
    s,
    baseRecord(s, target, {
      acRefs: ['*'], // covers AC-X too → A is excluded on AC-X
      observedAt: '2026-12-25T10:00:00Z',
      supersedes: a.object.id,
      rationale: 'full re-confirm',
    }),
    { producer: PRODUCER },
  );
  const c = deriveConfirmation(s, target.id);
  assert.equal(c.state, 'confirmed');
  assert.equal(c.latest.length, 1); // A retired on its only scope
  assert.equal(c.latest[0]!.acRefs.join(','), '*');
  s.close();
});
