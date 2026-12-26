// tests/derived-knowledge.test.ts — M3-WI9 Phase 1: the read-only `derived-knowledge`
// query module. Fixtures are WI8-shaped objects written through the real projection
// (src/knowledge-report.ts) into an in-memory SQLite knowledge-object store; no server,
// no ingest CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openKnowledgeStore } from '../src/knowledge-store.ts';
import { knowledgeEntryInput } from '../src/knowledge-report.ts';
import type { KnowledgeStore } from '../src/knowledge-store.ts';
import {
  CHANNEL_FILTERS,
  DERIVED_KNOWLEDGE_TYPE,
  EPISTEMIC_FILTERS,
  derivedKnowledgeFor,
  parseDerivedBody,
} from '../src/derived-knowledge.ts';

const CAPTURED_AT = '2026-12-21T00:00:00.000Z';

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
const SIGNAL = {
  id: 'S1',
  kind: 'risk-rank',
  subject: 'svc/order',
  epistemic: 'heuristic',
  score: 0.8,
  confidence: 0.6,
  reason: 'C1 ranks above average risk',
  provenance: 'fsm-check P1',
  suggests: ['review:C1'],
};
const JUDGMENT = {
  id: 'J1',
  question: 'Is the C1 failure a real defect?',
  verdict: 'accept',
  epistemic: 'judged',
  actor: 'human:maintainer',
  rationale: 'the witness replays',
  inputs: ['F1'],
  observedAt: '2026-12-21T04:02:00Z',
};

/** Four WI8-shaped objects, one per channel, in one in-memory store. */
function seedStore(): KnowledgeStore {
  const store = openKnowledgeStore(':memory:', mkdtempSync(path.join(tmpdir(), 'wi9-blobs-')));
  const rows: ['checks' | 'facts' | 'signals' | 'judgments', Record<string, unknown>][] = [
    ['checks', CHECK],
    ['facts', FACT],
    ['signals', SIGNAL],
    ['judgments', JUDGMENT],
  ];
  for (const [channel, entry] of rows)
    store.put(knowledgeEntryInput(entry, channel, { capturedAt: CAPTURED_AT, domain: 'wi9-test' }));
  return store;
}

/** A raw object with a hand-written body (damage the WI8 writer cannot produce). */
function putRaw(store: KnowledgeStore, title: string, body: string): void {
  store.put({
    type: 'derived-knowledge',
    title,
    status: 'accepted',
    provenance: {
      sourcePath: `wi9-test:${title}`,
      contentHash: `hash-${title}`,
      capturedAt: CAPTURED_AT,
      producer: 'wi9-test',
    },
    body,
  });
}

void test('closed filter sets and the object type are the owner-doc values verbatim', () => {
  assert.equal(DERIVED_KNOWLEDGE_TYPE, 'derived-knowledge');
  assert.deepEqual([...EPISTEMIC_FILTERS], ['proved', 'measured', 'heuristic', 'judged']);
  assert.deepEqual([...CHANNEL_FILTERS], ['checks', 'facts', 'signals', 'judgments']);
});

void test('parseDerivedBody: first ": " split, JSON values, malformed lines counted', () => {
  const parsed = parseDerivedBody(
    [
      'epistemic: "proved"',
      'channel: "checks"',
      'note: "a: b, c"',
      'broken line without separator',
      'kind: {not json',
      '',
    ].join('\n'),
  );
  assert.deepEqual(parsed.fields, {
    epistemic: 'proved',
    channel: 'checks',
    note: 'a: b, c',
  });
  assert.equal(parsed.malformed, 2);
});

void test('all four channels are read, counted by epistemic and channel, total = items', () => {
  const store = seedStore();
  const all = derivedKnowledgeFor(store);
  assert.equal(all.total, 4);
  assert.equal(all.total, all.items.length);
  assert.deepEqual(all.counts.byEpistemic, {
    proved: 1,
    measured: 1,
    heuristic: 1,
    judged: 1,
  });
  assert.deepEqual(all.counts.byChannel, {
    checks: 1,
    facts: 1,
    signals: 1,
    judgments: 1,
  });
  assert.equal(all.malformed, 0);
  assert.equal(all.skipped, 0);
  assert.deepEqual(all.filters, {});
  for (const item of all.items) {
    assert.ok(item.objectId.startsWith('ko_'));
    assert.ok(item.epistemic);
    assert.ok(item.channel);
  }
  store.close();
});

void test('filters: epistemic/channel/kind/subject/scope exact-match; counts are post-filter', () => {
  const store = seedStore();
  const byEpistemic = derivedKnowledgeFor(store, { epistemic: 'proved' });
  assert.equal(byEpistemic.total, 1);
  assert.equal(byEpistemic.items[0].channel, 'checks');
  assert.deepEqual(byEpistemic.counts.byEpistemic, { proved: 1 });

  const byChannel = derivedKnowledgeFor(store, { channel: 'facts' });
  assert.equal(byChannel.total, 1);
  assert.equal(byChannel.items[0].kind, 'coverage');

  assert.equal(derivedKnowledgeFor(store, { kind: 'coverage' }).total, 1);
  // three entries share one subject: the post-filter counts carry all three classes
  const bySubject = derivedKnowledgeFor(store, { subject: 'svc/order' });
  assert.equal(bySubject.total, 3);
  assert.deepEqual(bySubject.counts.byEpistemic, { proved: 1, measured: 1, heuristic: 1 });
  assert.deepEqual(bySubject.counts.byChannel, { checks: 1, facts: 1, signals: 1 });
  // scope is carried by the check and the fact
  assert.equal(derivedKnowledgeFor(store, { scope: 'module-order' }).total, 2);
  // combined filters intersect
  assert.equal(
    derivedKnowledgeFor(store, { channel: 'facts', scope: 'module-order', kind: 'coverage' }).total,
    1,
  );
  store.close();
});

void test('unknown filter values are the honest empty set, never an error', () => {
  const store = seedStore();
  for (const filters of [
    { epistemic: 'certain' },
    { channel: 'rumors' },
    { kind: 'no-such-kind' },
    { subject: 'no/such/subject' },
    { scope: 'no-such-scope' },
  ]) {
    const result = derivedKnowledgeFor(store, filters);
    assert.equal(result.total, 0);
    assert.deepEqual(result.items, []);
    assert.deepEqual(result.counts, { byEpistemic: {}, byChannel: {} });
    assert.deepEqual(result.filters, filters);
  }
  store.close();
});

void test('stable deterministic order: (channel, subject ?? question ?? "", objectId)', () => {
  const store = seedStore();
  const first = derivedKnowledgeFor(store);
  const second = derivedKnowledgeFor(store);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  const channels = first.items.map((i) => i.channel);
  assert.deepEqual(channels, [...channels].sort());
  // same channel + same secondary key -> objectId breaks the tie deterministically
  putRaw(store, 'zzz extra check', 'epistemic: "proved"\nchannel: "checks"\nsubject: "svc/order"');
  const sorted = derivedKnowledgeFor(store, { channel: 'checks' }).items;
  assert.equal(sorted.length, 2);
  assert.ok(sorted[0].objectId < sorted[1].objectId);
  store.close();
});

void test('judgments expose actor/rationale/question/verdict; other channels never do', () => {
  const store = seedStore();
  const judged = derivedKnowledgeFor(store, { channel: 'judgments' }).items[0];
  assert.equal(judged.question, 'Is the C1 failure a real defect?');
  assert.equal(judged.verdict, 'accept');
  assert.equal(judged.actor, 'human:maintainer');
  assert.equal(judged.rationale, 'the witness replays');
  assert.equal('kind' in judged, false);
  assert.equal('subject' in judged, false);
  assert.equal('scope' in judged, false);
  for (const channel of ['checks', 'facts', 'signals']) {
    const item = derivedKnowledgeFor(store, { channel }).items[0];
    assert.equal('actor' in item, false, `${channel} carries no actor`);
    assert.equal('rationale' in item, false, `${channel} carries no rationale`);
  }
  // a filter never rewrites the judgment fields
  const filtered = derivedKnowledgeFor(store, { subject: 'svc/order' });
  assert.equal(
    filtered.items.some((i) => i.channel === 'judgments'),
    false,
  );
  assert.equal(
    derivedKnowledgeFor(store, { epistemic: 'judged' }).items[0].rationale,
    'the witness replays',
  );
  store.close();
});

void test('read-only: a query changes neither the object count nor any stored field', () => {
  const store = seedStore();
  const snapshot = () =>
    store.list().map((o) => ({
      id: o.id,
      body: o.body,
      bodyHash: o.bodyHash,
      status: o.status,
      links: o.links,
      anchors: o.anchors,
      provenance: o.provenance,
    }));
  const before = snapshot();
  derivedKnowledgeFor(store, { epistemic: 'judged' });
  derivedKnowledgeFor(store, { subject: 'svc/order' });
  derivedKnowledgeFor(store);
  assert.deepEqual(snapshot(), before);
  store.close();
});

void test('null store: the honest empty envelope, never an error', () => {
  assert.deepEqual(derivedKnowledgeFor(null, { epistemic: 'proved' }), {
    filters: { epistemic: 'proved' },
    items: [],
    counts: { byEpistemic: {}, byChannel: {} },
    malformed: 0,
    skipped: 0,
    total: 0,
  });
  assert.deepEqual(derivedKnowledgeFor(null), {
    filters: {},
    items: [],
    counts: { byEpistemic: {}, byChannel: {} },
    malformed: 0,
    skipped: 0,
    total: 0,
  });
});

void test('damaged bodies: malformed lines counted, valid-part objects still returned', () => {
  const store = seedStore();
  putRaw(
    store,
    'damaged body',
    'epistemic: "proved"\nchannel: "checks"\nno separator here\nkind: {not json',
  );
  const result = derivedKnowledgeFor(store);
  assert.equal(result.malformed, 2);
  assert.equal(result.skipped, 0);
  assert.equal(result.total, 5); // the damaged object still contributes its valid fields
  const damaged = result.items.find((i) => i.channel === 'checks' && i.epistemic === 'proved');
  assert.ok(damaged);
  store.close();
});

void test('objects without a valid epistemic/channel are skipped and counted', () => {
  const store = seedStore();
  putRaw(store, 'unknown epistemic', 'epistemic: "certain"\nchannel: "checks"');
  putRaw(store, 'missing channel', 'epistemic: "proved"');
  putRaw(store, 'bad channel', 'epistemic: "proved"\nchannel: "rumors"');
  const result = derivedKnowledgeFor(store);
  assert.equal(result.skipped, 3);
  assert.equal(result.total, 4);
  assert.equal(result.malformed, 0);
  store.close();
});
