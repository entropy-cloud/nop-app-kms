// tests/derived-refs.test.ts — M3-WI7 (T5) Phase 1: exact-reference derivation over
// `derived-knowledge` objects (contract authority: docs/design/requirements-traceability-
// design.md §6.1). Covers the four-token × field mapping matrix, exact-match discipline,
// the three `requirement:` failure states + the two `ko_` failure states, the
// no-link-no-anchor rule for failed tokens, idempotent re-derivation, unchanged object
// identity, late-resolvable tokens, and the derivedKnowledge items projection.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openKnowledgeStore } from '../src/knowledge-store.ts';
import type { KnowledgeStore } from '../src/knowledge-store.ts';
import { deriveObjectId } from '../src/knowledge-objects.ts';
import { knowledgeEntryInput } from '../src/knowledge-report.ts';
import {
  REF_TOKEN_SCHEMES,
  UNRESOLVED_REF_REASONS,
  deriveDerivedKnowledgeRefs,
  parseRefToken,
} from '../src/derived-refs.ts';
import { derivedKnowledgeFor } from '../src/derived-knowledge.ts';

const CAPTURED_AT = '2026-12-25T00:00:00.000Z';

function openStore(): KnowledgeStore {
  return openKnowledgeStore(':memory:', mkdtempSync(path.join(tmpdir(), 't5-refs-')));
}

/** One accepted (or draft) requirement version under a logical key. */
let requirementSeq = 0;
function putRequirement(store: KnowledgeStore, logicalKey: string, status = 'accepted'): string {
  requirementSeq += 1;
  return store.put({
    type: 'requirement',
    title: `requirement ${logicalKey}`,
    status: status as 'accepted',
    provenance: {
      sourcePath: `docs/requirements/${logicalKey}.md`,
      contentHash: `hash-${logicalKey}-${status}-${requirementSeq}`,
      capturedAt: CAPTURED_AT,
      producer: 't5-test',
    },
    body: 'requirement body',
    logicalKey,
  }).object.id;
}

function putNonRequirement(store: KnowledgeStore): string {
  return store.put({
    type: 'analysis-finding',
    title: 'a finding, not a requirement',
    status: 'accepted',
    provenance: {
      sourcePath: 'analysis:finding',
      contentHash: 'hash-finding',
      capturedAt: CAPTURED_AT,
      producer: 't5-test',
    },
    body: 'finding body',
  }).object.id;
}

/** Minimal valid entries, one per channel, carrying `token` in the reference field. */
const CHECK = (subject: string) => ({
  id: 'C1',
  subject,
  verdict: 'FAIL',
  message: 'terminal unreachable',
  epistemic: 'proved',
});
const FACT = (derivedFrom: string[]) => ({
  id: 'F1',
  kind: 'coverage',
  subject: 'svc/order',
  epistemic: 'measured',
  value: 6,
  provenance: 'census',
  derivedFrom,
});
const SIGNAL = (subject: string, suggests: string[]) => ({
  id: 'S1',
  kind: 'risk-rank',
  subject,
  epistemic: 'heuristic',
  score: 0.8,
  confidence: 0.6,
  reason: 'risky',
  provenance: 'census',
  suggests,
});
const JUDGMENT = (inputs: string[]) => ({
  id: 'J1',
  question: 'real defect?',
  verdict: 'accept',
  epistemic: 'judged',
  actor: 'human:maintainer',
  rationale: 'replays',
  inputs,
  observedAt: '2026-12-25T00:00:00Z',
});

/** Project an entry through the REAL ingest projection, then derive its references. */
function ingestAndDerive(
  store: KnowledgeStore,
  entry: Record<string, unknown>,
  channel: 'checks' | 'facts' | 'signals' | 'judgments',
): string {
  const input = knowledgeEntryInput(entry, channel, { capturedAt: CAPTURED_AT, domain: 't5' });
  const { object } = store.put(input);
  deriveDerivedKnowledgeRefs(store, object.id, entry, channel);
  return object.id;
}

void test('the closed token set and the closed reason set are the contract values', () => {
  assert.deepEqual([...REF_TOKEN_SCHEMES], ['requirement:', 'ko_', 'nop-code:', 'vfs:']);
  assert.deepEqual([...UNRESOLVED_REF_REASONS], [
    'not-found',
    'no-accepted-version',
    'logical-key-conflict',
    'wrong-target-type',
  ]);
});

void test('parseRefToken: whole-string match only — whitespace, case and foreign schemes miss', () => {
  assert.deepEqual(parseRefToken('requirement:acme:r1'), { kind: 'requirement', logicalKey: 'acme:r1' });
  assert.deepEqual(parseRefToken('ko_' + 'a'.repeat(32)), { kind: 'ko', id: 'ko_' + 'a'.repeat(32) });
  assert.deepEqual(parseRefToken('nop-code:Erp.OrderSvc'), {
    kind: 'code',
    ref: 'nop-code:Erp.OrderSvc',
  });
  assert.deepEqual(parseRefToken('vfs:erp/module/Order.java'), {
    kind: 'vfs',
    ref: 'vfs:erp/module/Order.java',
  });
  // near-misses: leading/trailing whitespace, wrong case, wrong hex length, foreign scheme
  assert.equal(parseRefToken(' requirement:acme:r1'), null);
  assert.equal(parseRefToken('requirement:acme:r1 '), null);
  assert.equal(parseRefToken('REQUIREMENT:acme:r1'), null);
  assert.equal(parseRefToken('KO_' + 'a'.repeat(32)), null);
  assert.equal(parseRefToken('ko_short'), null);
  assert.equal(parseRefToken('artifact:model'), null);
  assert.equal(parseRefToken('review:C1'), null);
  assert.equal(parseRefToken('nop-code:'), null);
  assert.equal(parseRefToken('requirement:'), null);
});

void test('field → link matrix: subject/suggests cite, derivedFrom/inputs derive-from', () => {
  const store = openStore();
  const r1 = putRequirement(store, 'acme:r1');
  const koTarget = putRequirement(store, 'acme:r2');

  const checkId = ingestAndDerive(store, CHECK('requirement:acme:r1'), 'checks');
  const check = store.get(checkId)!;
  assert.deepEqual(
    check.links.map((l) => ({ type: l.type, to: l.to, resolved: l.resolved })),
    [{ type: 'cites', to: r1, resolved: true }],
  );
  assert.deepEqual(check.unresolvedLinks, []);

  const factId = ingestAndDerive(store, FACT(['requirement:acme:r1']), 'facts');
  assert.deepEqual(store.get(factId)!.links, [{ type: 'derived-from', to: r1, resolved: true }]);

  const signalId = ingestAndDerive(store, SIGNAL(koTarget, []), 'signals');
  assert.deepEqual(store.get(signalId)!.links, [{ type: 'cites', to: koTarget, resolved: true }]);

  const judgmentId = ingestAndDerive(store, JUDGMENT([koTarget]), 'judgments');
  assert.deepEqual(store.get(judgmentId)!.links, [
    { type: 'derived-from', to: koTarget, resolved: true },
  ]);

  // suggests[] carries requirement tokens too → cites (§6.1 mapping row 3)
  const signal2 = SIGNAL('svc/order', ['requirement:acme:r1']);
  const signal2Id = ingestAndDerive(store, signal2, 'signals');
  assert.deepEqual(store.get(signal2Id)!.links, [{ type: 'cites', to: r1, resolved: true }]);
  store.close();
});

void test('anchor tokens: nop-code → code-symbol, vfs → resource-path, both heuristic', () => {
  const store = openStore();
  const signalId = ingestAndDerive(
    store,
    SIGNAL('nop-code:Erp.OrderSvc', ['vfs:erp/module/Order.java']),
    'signals',
  );
  const obj = store.get(signalId)!;
  assert.deepEqual(
    obj.anchors.map((a) => ({ kind: a.kind, ref: a.ref, confidence: a.confidence })),
    [
      { kind: 'code-symbol', ref: 'nop-code:Erp.OrderSvc', confidence: 'heuristic' },
      { kind: 'resource-path', ref: 'vfs:erp/module/Order.java', confidence: 'heuristic' },
    ],
  );
  assert.deepEqual(obj.links, []);
  assert.deepEqual(obj.unresolvedLinks, []);
  assert.deepEqual(store.getUnresolvedRefs(signalId), []);
  store.close();
});

void test('requirement: three failure states — not-found, no-accepted-version, conflict with sorted candidates', () => {
  const store = openStore();
  const draftOnly = putRequirement(store, 'acme:draft', 'draft');
  const c1 = putRequirement(store, 'acme:conflict');
  const c2 = putRequirement(store, 'acme:conflict');

  const notFoundId = ingestAndDerive(store, CHECK('requirement:acme:missing'), 'checks');
  const noAcceptedId = ingestAndDerive(store, CHECK('requirement:acme:draft'), 'checks');
  const conflictId = ingestAndDerive(store, CHECK('requirement:acme:conflict'), 'checks');

  for (const id of [notFoundId, noAcceptedId, conflictId]) {
    const obj = store.get(id)!;
    assert.deepEqual(obj.links, [], `no link for the failed token on ${id}`);
    assert.deepEqual(obj.anchors, [], `no anchor for the failed token on ${id}`);
    assert.deepEqual(obj.unresolvedLinks, [], `no unresolvedLinks entry on ${id}`);
  }
  const sorted = (id: string) => store.getUnresolvedRefs(id);
  assert.deepEqual(sorted(notFoundId), [
    { field: 'subject', token: 'requirement:acme:missing', reason: 'not-found' },
  ]);
  assert.deepEqual(sorted(noAcceptedId), [
    { field: 'subject', token: 'requirement:acme:draft', reason: 'no-accepted-version' },
  ]);
  const conflict = sorted(conflictId);
  assert.deepEqual(conflict, [
    {
      field: 'subject',
      token: 'requirement:acme:conflict',
      reason: 'logical-key-conflict',
      candidates: [c1, c2].sort(),
    },
  ]);
  store.close();
});

void test('ko_ failure states: not-found and wrong-target-type — never a link to the non-requirement ko', () => {
  const store = openStore();
  const findingId = putNonRequirement(store);

  const missingId = ingestAndDerive(store, FACT([`ko_${'c'.repeat(32)}`]), 'facts');
  const wrongTypeId = ingestAndDerive(store, FACT([findingId]), 'facts');

  for (const id of [missingId, wrongTypeId]) {
    const obj = store.get(id)!;
    assert.deepEqual(obj.links, [], `no link for the failed ko_ token on ${id}`);
    assert.deepEqual(obj.unresolvedLinks, [], `no resolved=0 link row on ${id}`);
  }
  assert.deepEqual(store.getUnresolvedRefs(missingId), [
    { field: 'derivedFrom', token: `ko_${'c'.repeat(32)}`, reason: 'not-found' },
  ]);
  assert.deepEqual(store.getUnresolvedRefs(wrongTypeId), [
    { field: 'derivedFrom', token: findingId, reason: 'wrong-target-type' },
  ]);
  store.close();
});

void test('exact-match discipline: near-miss tokens are ignored, not recorded, not linked', () => {
  const store = openStore();
  putRequirement(store, 'acme:r1');
  const id = ingestAndDerive(
    store,
    SIGNAL(' requirement:acme:r1', ['REQUIREMENT:acme:r1', 'artifact:model', '']),
    'signals',
  );
  const obj = store.get(id)!;
  assert.deepEqual(obj.links, []);
  assert.deepEqual(store.getUnresolvedRefs(id), []);
  store.close();
});

void test('mixed outcome: the resolvable token links, the failed one only records unresolvedRefs', () => {
  const store = openStore();
  const r1 = putRequirement(store, 'acme:r1');
  const id = ingestAndDerive(
    store,
    SIGNAL('requirement:acme:r1', [`ko_${'d'.repeat(32)}`]),
    'signals',
  );
  const obj = store.get(id)!;
  assert.deepEqual(obj.links, [{ type: 'cites', to: r1, resolved: true }]);
  assert.deepEqual(obj.unresolvedLinks, []);
  assert.deepEqual(store.getUnresolvedRefs(id), [
    { field: 'suggests', token: `ko_${'d'.repeat(32)}`, reason: 'not-found' },
  ]);
  store.close();
});

void test('unresolvedRefs output is sorted by (field, token, reason) and deduped by (field, token)', () => {
  const store = openStore();
  const id = ingestAndDerive(
    store,
    FACT([`ko_${'e'.repeat(32)}`, 'requirement:zzz:missing', 'requirement:aaa:missing']),
    'facts',
  );
  assert.deepEqual(store.getUnresolvedRefs(id), [
    { field: 'derivedFrom', token: `ko_${'e'.repeat(32)}`, reason: 'not-found' },
    { field: 'derivedFrom', token: 'requirement:aaa:missing', reason: 'not-found' },
    { field: 'derivedFrom', token: 'requirement:zzz:missing', reason: 'not-found' },
  ]);
  store.close();
});

void test('idempotent re-derivation: links/anchors/unresolvedRefs never double', () => {
  const store = openStore();
  putRequirement(store, 'acme:r1');
  const entry = SIGNAL('nop-code:Erp.OrderSvc', ['requirement:acme:r1', `ko_${'f'.repeat(32)}`]);
  const id = ingestAndDerive(store, entry, 'signals');
  const snapshot = () => ({
    links: store.get(id)!.links,
    anchors: store.get(id)!.anchors,
    unresolved: store.getUnresolvedRefs(id),
    unresolvedLinks: store.get(id)!.unresolvedLinks,
  });
  const first = snapshot();
  deriveDerivedKnowledgeRefs(store, id, entry, 'signals');
  deriveDerivedKnowledgeRefs(store, id, entry, 'signals');
  assert.deepEqual(snapshot(), first);
  store.close();
});

void test('derived references never change the object content identity', () => {
  const store = openStore();
  putRequirement(store, 'acme:r1');
  const entry = CHECK('requirement:acme:r1');
  const input = knowledgeEntryInput(entry, 'checks', { capturedAt: CAPTURED_AT, domain: 't5' });
  const before = deriveObjectId(input, store.put(input).object.bodyHash);
  const id = ingestAndDerive(store, entry, 'checks');
  assert.equal(id, before);
  store.close();
});

void test('late-resolvable token: re-derivation clears the stale row and attaches the link', () => {
  const store = openStore();
  const entry = FACT(['requirement:acme:late']);
  const id = ingestAndDerive(store, entry, 'facts');
  assert.deepEqual(store.get(id)!.links, []);
  assert.deepEqual(store.getUnresolvedRefs(id), [
    { field: 'derivedFrom', token: 'requirement:acme:late', reason: 'not-found' },
  ]);

  // the requirement arrives late
  const lateId = putRequirement(store, 'acme:late');
  deriveDerivedKnowledgeRefs(store, id, entry, 'facts');

  const obj = store.get(id)!;
  assert.deepEqual(obj.links, [{ type: 'derived-from', to: lateId, resolved: true }]);
  assert.deepEqual(obj.unresolvedLinks, []);
  assert.deepEqual(store.getUnresolvedRefs(id), []);
  store.close();
});

void test('derivedKnowledge items expose unresolvedRefs only when non-empty (T5 read face)', () => {
  const store = openStore();
  putRequirement(store, 'acme:r1');
  const okId = ingestAndDerive(store, CHECK('requirement:acme:r1'), 'checks');
  const badId = ingestAndDerive(store, CHECK('requirement:acme:missing'), 'checks');

  const result = derivedKnowledgeFor(store);
  assert.equal(result.total, 2);
  const okItem = result.items.find((i) => i.objectId === okId)!;
  const badItem = result.items.find((i) => i.objectId === badId)!;
  assert.equal('unresolvedRefs' in okItem, false, 'clean objects carry no unresolvedRefs field');
  assert.deepEqual(badItem.unresolvedRefs, [
    { field: 'subject', token: 'requirement:acme:missing', reason: 'not-found' },
  ]);
  store.close();
});
