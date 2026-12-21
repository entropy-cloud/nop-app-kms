// tests/decision-records.test.ts — M3-WI10 Phase 1: decision records and the human
// review face. Consumed inputs are real WI8-shaped derived-knowledge objects written
// through the real projection; no server, no ingest CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openKnowledgeStore, type KnowledgeStore } from '../src/knowledge-store.ts';
import { knowledgeEntryInput } from '../src/knowledge-report.ts';
import { transitionObject } from '../src/governance.ts';
import {
  DECISION_TYPE,
  REVIEW_STATUSES,
  decisionReviewFor,
  parseDecisionBody,
  recordDecision,
  reviewDecision,
} from '../src/decision-records.ts';

const CAPTURED_AT = '2026-12-21T00:00:00.000Z';
const OBSERVED_AT = '2026-12-21T11:00:00Z';

const CHECK = {
  id: 'C1',
  subject: 'svc/order',
  scope: 'module-order',
  verdict: 'FAIL',
  message: 'terminal unreachable',
  epistemic: 'proved',
  approx: 'exact',
  polarity: 'reach',
  assumptions: [],
};
const FACT = {
  id: 'F1',
  kind: 'coverage',
  subject: 'svc/order',
  scope: 'module-order',
  epistemic: 'measured',
  value: 6,
  provenance: 'fsm-check P1 census',
  derivedFrom: ['C1'],
};

function memoryStore(): KnowledgeStore {
  return openKnowledgeStore(':memory:', mkdtempSync(path.join(tmpdir(), 'wi10-blobs-')));
}

/** Two real derived-knowledge objects: one measured fact, one proved check. */
function seedKnowledge(store: KnowledgeStore): { factId: string; checkId: string } {
  const fact = store.put(
    knowledgeEntryInput(FACT, 'facts', { capturedAt: CAPTURED_AT, domain: 'wi10-test' }),
  ).object;
  const check = store.put(
    knowledgeEntryInput(CHECK, 'checks', { capturedAt: CAPTURED_AT, domain: 'wi10-test' }),
  ).object;
  return { factId: fact.id, checkId: check.id };
}

function baseInput(over: Record<string, unknown> = {}): Parameters<typeof recordDecision>[1] {
  return {
    question: 'Accept the C1 terminal-unreachable failure?',
    verdict: 'accept',
    actor: 'ai:maintainer',
    rationale: 'the witness replays against the declared model',
    observedAt: OBSERVED_AT,
    ...over,
  };
}

void test('constants: decision type and the four review statuses', () => {
  assert.equal(DECISION_TYPE, 'decision');
  assert.deepEqual([...REVIEW_STATUSES], ['draft', 'accepted', 'superseded', 'deprecated']);
});

void test('parseDecisionBody: shared line encoding, format marker defaults to other', () => {
  const parsed = parseDecisionBody(
    [
      'record-format: "decision-record-v1"',
      'question: "Q: is it real?"',
      'broken line without separator',
      'inputs: [{"id":"ko_x"}]',
    ].join('\n'),
  );
  assert.equal(parsed.format, 'decision-record-v1');
  assert.equal(parsed.fields.question, 'Q: is it real?');
  assert.deepEqual(parsed.fields.inputs, [{ id: 'ko_x' }]);
  assert.equal(parsed.malformed, 1);
  assert.equal(parseDecisionBody('epistemic: "proved"').format, 'other');
  assert.equal(parseDecisionBody('').format, 'other');
  assert.equal(parseDecisionBody('record-format: 42').format, 'other');
});

void test('recordDecision: verbatim class/channel snapshot, sorted deduped inputs, links, idempotence', () => {
  const store = memoryStore();
  const { factId, checkId } = seedKnowledge(store);
  const result = recordDecision(store, baseInput({ consumed: [checkId, factId, factId] }));
  assert.equal(result.created, true);
  const object = result.object;
  assert.equal(object.type, 'decision');
  assert.equal(object.title, 'decision :: Accept the C1 terminal-unreachable failure?');
  assert.equal(object.status, 'draft');
  assert.equal(object.provenance.sourcePath, 'decision-record:ai:maintainer');
  assert.equal(object.provenance.producer, 'ai:maintainer');
  assert.equal(object.provenance.capturedAt, OBSERVED_AT);

  const parsed = parseDecisionBody(object.body);
  assert.equal(parsed.format, 'decision-record-v1');
  assert.equal(parsed.malformed, 0);
  assert.equal(parsed.fields.question, 'Accept the C1 terminal-unreachable failure?');
  assert.equal(parsed.fields.verdict, 'accept');
  assert.equal(parsed.fields.actor, 'ai:maintainer');
  assert.equal(parsed.fields.observedAt, OBSERVED_AT);
  const inputs = parsed.fields.inputs as Array<Record<string, unknown>>;
  assert.deepEqual(
    inputs.map((i) => i.id),
    [factId, checkId].sort(),
  );
  const byId = new Map(inputs.map((i) => [i.id as string, i]));
  assert.deepEqual(byId.get(factId), {
    id: factId,
    epistemic: 'measured',
    channel: 'facts',
    resolved: true,
  });
  assert.deepEqual(byId.get(checkId), {
    id: checkId,
    epistemic: 'proved',
    channel: 'checks',
    resolved: true,
  });
  assert.deepEqual(
    object.links.map((l) => [l.type, l.to, l.resolved]),
    [
      ['derived-from', factId, true],
      ['derived-from', checkId, true],
    ].sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
  );
  assert.deepEqual(object.unresolvedLinks, []);

  // identical content (same snapshots) is the same content-addressed object
  const again = recordDecision(store, baseInput({ consumed: [factId, checkId] }));
  assert.equal(again.created, false);
  assert.equal(again.object.id, object.id);
  store.close();
});

void test('status is creation-only: put() short-circuits and never mutates an existing status', () => {
  const store = memoryStore();
  const first = recordDecision(store, baseInput({ status: 'accepted' }));
  assert.equal(first.created, true);
  assert.equal(first.object.status, 'accepted');
  const second = recordDecision(store, baseInput({ status: 'draft' }));
  assert.equal(second.created, false);
  assert.equal(second.object.id, first.object.id);
  assert.equal(second.object.status, 'accepted');
  assert.equal(store.get(first.object.id)?.status, 'accepted');
  store.close();
});

void test('missing consumed target: resolved false, class null, honest unresolved link', () => {
  const store = memoryStore();
  const missing = `ko_${'a'.repeat(32)}`;
  const result = recordDecision(store, baseInput({ consumed: [missing] }));
  assert.equal(result.created, true);
  const inputs = parseDecisionBody(result.object.body).fields.inputs as Array<
    Record<string, unknown>
  >;
  assert.deepEqual(inputs, [{ id: missing, epistemic: null, channel: null, resolved: false }]);
  // read back: the in-memory link carries `evidence: undefined`, the persisted row drops it
  assert.deepEqual(store.get(result.object.id)?.links, [
    { type: 'derived-from', to: missing, resolved: false },
  ]);
  assert.deepEqual(result.object.unresolvedLinks, [
    { type: 'derived-from', to: missing, reason: 'target-not-found' },
  ]);
  store.close();
});

void test('consumed must be ko ids and observedAt must be an ISO timestamp containing T', () => {
  const store = memoryStore();
  for (const consumed of [['fact-1'], ['C1'], ['nop-code:Foo.bar'], [''], ['ko_xyz']]) {
    assert.throws(
      () => recordDecision(store, baseInput({ consumed })),
      /is not a ko_ knowledge object id/,
      JSON.stringify(consumed),
    );
  }
  for (const observedAt of ['2026-12-21', 'not-a-date', '']) {
    assert.throws(
      () => recordDecision(store, baseInput({ observedAt })),
      /observedAt must be an ISO 8601 timestamp/,
      observedAt,
    );
  }
  assert.throws(() => recordDecision(store, baseInput({ actor: '' })), /actor must be a non-empty/);
  store.close();
});

void test('decisionReviewFor: namespace only, filters, post-filter counts, stable order, malformed', () => {
  const store = memoryStore();
  const first = recordDecision(
    store,
    baseInput({ question: 'Q1', actor: 'ai:a', observedAt: '2026-12-21T10:00:00Z' }),
  );
  const second = recordDecision(
    store,
    baseInput({
      question: 'Q2',
      actor: 'ai:b',
      observedAt: '2026-12-21T09:00:00Z',
      status: 'accepted',
    }),
  );

  // foreign decision producer 1: the governance transition log (sourcePath ko:<id>)
  const target = store.put({
    type: 'requirement',
    title: 'a plain requirement',
    status: 'draft',
    provenance: {
      sourcePath: 'docs/requirements/r.md',
      contentHash: 'hash-r',
      capturedAt: CAPTURED_AT,
      producer: 'wi2-adapter/requirement',
    },
    body: 'requirement body',
  }).object;
  transitionObject(store, {
    koId: target.id,
    from: 'draft',
    to: 'accepted',
    reason: 'human: approved',
    capturedAt: '2026-12-21T12:00:00Z',
  });

  // foreign decision producer 2: an ADR (markdown body, other source path)
  store.put({
    type: 'decision',
    title: 'ADR-1 use SQLite',
    status: 'accepted',
    provenance: {
      sourcePath: 'docs/decisions/adr-1.md',
      contentHash: 'hash-adr',
      capturedAt: CAPTURED_AT,
      producer: 'wi2-adapter/decisions',
    },
    body: '# ADR-1\n\nUse SQLite.',
  });

  // namespaced object with a damaged body: counted, never listed
  store.put({
    type: 'decision',
    title: 'damaged decision record',
    status: 'draft',
    provenance: {
      sourcePath: 'decision-record:ai:broken',
      contentHash: 'hash-broken',
      capturedAt: CAPTURED_AT,
      producer: 'ai:broken',
    },
    body: ['record-format: "decision-record-v1"', 'question: "no verdict"', 'broken line'].join(
      '\n',
    ),
  });

  const all = decisionReviewFor(store);
  assert.deepEqual(all.filters, {});
  assert.equal(all.total, 2);
  assert.equal(all.total, all.decisions.length);
  assert.deepEqual(
    all.decisions.map((d) => d.objectId),
    [second.object.id, first.object.id], // observedAt 09:00 before 10:00
  );
  assert.equal(all.malformed, 1, 'only the damaged namespaced object counts');
  assert.deepEqual(all.counts, {
    byStatus: { accepted: 1, draft: 1 },
    byActor: { 'ai:a': 1, 'ai:b': 1 },
  });
  assert.deepEqual(all.decisions[0].inputs, []);

  const drafts = decisionReviewFor(store, { status: 'draft' });
  assert.equal(drafts.total, 1);
  assert.deepEqual(drafts.filters, { status: 'draft' });
  assert.deepEqual(drafts.counts, { byStatus: { draft: 1 }, byActor: { 'ai:a': 1 } });

  const byActor = decisionReviewFor(store, { actor: 'ai:b' });
  assert.equal(byActor.total, 1);
  assert.equal(byActor.decisions[0].objectId, second.object.id);

  // unknown filter values are the honest empty set
  const none = decisionReviewFor(store, { status: 'deprecated' });
  assert.equal(none.total, 0);
  assert.deepEqual(none.counts, { byStatus: {}, byActor: {} });
  store.close();
});

void test('reviewDecision: governed transition from the stored status, successor, body untouched', () => {
  const store = memoryStore();
  const { factId } = seedKnowledge(store);
  const record = recordDecision(store, baseInput({ consumed: [factId] }));
  const successor = recordDecision(
    store,
    baseInput({ question: 'Successor decision', observedAt: '2026-12-21T11:05:00Z' }),
  );
  const bodyBefore = record.object.body;
  const linksBefore = store.get(record.object.id)?.links;
  const consumedBefore = store.get(factId);

  const result = reviewDecision(store, {
    koId: record.object.id,
    to: 'accepted',
    actor: 'human:maintainer',
    rationale: 'rechecked the classes',
    capturedAt: '2026-12-21T12:00:00Z',
  });
  assert.equal(result.object.status, 'accepted');
  assert.equal(result.record.from, 'draft');
  assert.equal(result.record.to, 'accepted');
  assert.equal(result.record.reason, 'human:maintainer: rechecked the classes');
  assert.equal(result.record.capturedAt, '2026-12-21T12:00:00Z');
  assert.equal(result.recordCreated, true);

  // the decision body and links are not rewritten by a review
  const reviewed = store.get(record.object.id);
  assert.ok(reviewed);
  assert.equal(reviewed.body, bodyBefore);
  assert.deepEqual(reviewed.links, linksBefore);

  // the review left a governance decision record carrying actor+rationale
  const governanceRecord = store.get(result.record.recordId);
  assert.ok(governanceRecord);
  assert.equal(governanceRecord.type, 'decision');
  assert.equal(governanceRecord.provenance.sourcePath, `ko:${record.object.id}`);
  assert.equal(JSON.parse(governanceRecord.body).reason, result.record.reason);

  // accepted → draft is not in ALLOWED_TRANSITIONS
  assert.throws(
    () =>
      reviewDecision(store, {
        koId: record.object.id,
        to: 'draft',
        actor: 'human:maintainer',
        rationale: 'undo',
      }),
    /not an allowed transition/,
  );

  // `from` comes from the store: after an out-of-band status change the table is
  // applied to the real status (deprecated is terminal), not to a caller's belief
  store.setStatus(record.object.id, 'deprecated');
  assert.throws(
    () =>
      reviewDecision(store, {
        koId: record.object.id,
        to: 'accepted',
        actor: 'human:maintainer',
        rationale: 'revive',
      }),
    /not an allowed transition/,
  );

  // → superseded requires and uses the successor (with the governance back-link)
  assert.throws(
    () =>
      reviewDecision(store, {
        koId: successor.object.id,
        to: 'superseded',
        actor: 'human:maintainer',
        rationale: 'replaced',
      }),
    /requires a successorId/,
  );
  const superseded = reviewDecision(store, {
    koId: successor.object.id,
    to: 'superseded',
    actor: 'human:maintainer',
    rationale: 'replaced',
    successorId: record.object.id,
  });
  assert.equal(superseded.object.status, 'superseded');
  assert.ok(
    store
      .get(record.object.id)
      ?.links.some((l) => l.type === 'supersedes' && l.to === successor.object.id),
  );

  // the consumed object is byte-identical after every record/review operation
  assert.deepEqual(store.get(factId), consumedBefore);
  store.close();
});

void test('no rewrite path: consumed objects are never written by recordDecision/reviewDecision', () => {
  const store = memoryStore();
  const { factId, checkId } = seedKnowledge(store);
  const consumed = [factId, checkId];
  const snapshot = () =>
    consumed.map((id) => {
      const o = store.get(id);
      return {
        id,
        body: o?.body,
        bodyHash: o?.bodyHash,
        status: o?.status,
        links: o?.links,
        anchors: o?.anchors,
        provenance: o?.provenance,
        unresolvedLinks: o?.unresolvedLinks,
      };
    });
  const before = snapshot();

  const writes: string[] = [];
  const writtenObjectIds: string[] = [];
  const originalSetStatus = store.setStatus.bind(store);
  store.setStatus = (id, status) => {
    writes.push(`setStatus:${id}`);
    return originalSetStatus(id, status);
  };
  const originalAddLink = store.addLink.bind(store);
  store.addLink = (fromId, link) => {
    writes.push(`addLink:${fromId}`);
    return originalAddLink(fromId, link);
  };
  const originalAddAnchor = store.addAnchor.bind(store);
  store.addAnchor = (id, anchor) => {
    writes.push(`addAnchor:${id}`);
    return originalAddAnchor(id, anchor);
  };
  const originalPut = store.put.bind(store);
  store.put = (input) => {
    const result = originalPut(input);
    writtenObjectIds.push(result.object.id);
    return result;
  };

  const first = recordDecision(store, baseInput({ consumed }));
  const successor = recordDecision(
    store,
    baseInput({ question: 'Successor', observedAt: '2026-12-21T11:05:00Z' }),
  );
  reviewDecision(store, {
    koId: first.object.id,
    to: 'superseded',
    actor: 'human:maintainer',
    rationale: 'newer record',
    successorId: successor.object.id,
  });

  assert.deepEqual(snapshot(), before);
  for (const id of consumed) {
    assert.equal(
      writes.some((w) => w.endsWith(`:${id}`)),
      false,
      `no direct write to consumed object ${id}: ${writes.join(', ')}`,
    );
    assert.equal(writtenObjectIds.includes(id), false, `put never returned consumed ${id}`);
  }
  // the review itself did write the decision's status and a governance record
  assert.ok(writes.includes(`setStatus:${first.object.id}`));
  store.close();
});
