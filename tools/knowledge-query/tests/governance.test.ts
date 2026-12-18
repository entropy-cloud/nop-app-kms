// tests/governance.test.ts — WI3 Phase 1 proof: status transitions validate against the
// explicit allowed-transition table (illegal transitions and `from` mismatches are
// rejected and write nothing), each legal transition appends exactly one decision-type
// record (content-addressed, immutable on re-append), supersede writes the `supersedes`
// back-link on the successor with `resolved=1` while the old object is retained with
// only its status changed, and transitionHistory reads back sorted by the body
// `capturedAt` (the store's list() orders by content-hash id, not capture time).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../src/blobs.ts';
import { KnowledgeObjectStore } from '../src/knowledge-objects.ts';
import { ALLOWED_TRANSITIONS, transitionHistory, transitionObject } from '../src/governance.ts';

const T0 = '2026-12-18T00:00:00.000Z';
const T1 = '2026-12-18T01:00:00.000Z';
const T2 = '2026-12-18T02:00:00.000Z';

function fixture(t: any): { store: KnowledgeObjectStore } {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-gov-'));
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
  return { store };
}

const PROV = {
  sourcePath: 'docs/demo.md',
  contentHash: 'a'.repeat(64),
  capturedAt: T0,
  producer: 'test-fixture',
} as const;

function seed(store: KnowledgeObjectStore, title: string, status: any = 'draft'): any {
  return store.put({
    type: 'requirement',
    title,
    status,
    provenance: { ...PROV, sourcePath: `docs/${title}.md` },
    body: `body of ${title}`,
  }).object;
}

void test('legal transitions land a record and update the status', (t) => {
  const { store } = fixture(t);
  const obj = seed(store, 'legal-ok');
  const result = transitionObject(store, {
    koId: obj.id,
    from: 'draft',
    to: 'accepted',
    reason: 'reviewed',
    capturedAt: T1,
  });
  assert.equal(result.object.status, 'accepted');
  assert.equal(result.recordCreated, true);
  assert.equal(result.record.from, 'draft');
  assert.equal(result.record.to, 'accepted');
  assert.equal(result.record.reason, 'reviewed');
  assert.equal(result.record.capturedAt, T1);
  // exactly one decision record from wi3-governance for this object
  const records = store
    .list({ type: 'decision' })
    .filter((r) => r.provenance.producer === 'wi3-governance');
  assert.equal(records.length, 1);
  assert.equal(records[0].provenance.sourcePath, `ko:${obj.id}`);
  // the record body carries the capturedAt (list() orders by content-hash id)
  const body = JSON.parse(records[0].body);
  assert.equal(body.capturedAt, T1);
  assert.equal(store.get(obj.id)!.status, 'accepted');
});

void test('illegal transitions are rejected with a clear error and write nothing', (t) => {
  const { store } = fixture(t);
  const obj = seed(store, 'illegal', 'deprecated');
  assert.deepEqual(ALLOWED_TRANSITIONS.deprecated, []);
  assert.throws(
    () =>
      transitionObject(store, {
        koId: obj.id,
        from: 'deprecated',
        to: 'draft',
        reason: 'resurrect',
      }),
    /not an allowed transition/,
  );
  // draft→... table check via a fresh object: draft→accepted is legal, accepted→draft is not
  const obj2 = seed(store, 'illegal-2');
  transitionObject(store, {
    koId: obj2.id,
    from: 'draft',
    to: 'accepted',
    reason: 'ok',
    capturedAt: T1,
  });
  assert.throws(
    () => transitionObject(store, { koId: obj2.id, from: 'accepted', to: 'draft', reason: 'nope' }),
    /not an allowed transition/,
  );
  // nothing was written by the rejected calls
  const records = store
    .list({ type: 'decision' })
    .filter((r) => r.provenance.producer === 'wi3-governance');
  assert.equal(records.length, 1);
  assert.equal(store.get(obj.id)!.status, 'deprecated');
  assert.equal(store.get(obj2.id)!.status, 'accepted');
});

void test('from mismatch with the current status is rejected before any write', (t) => {
  const { store } = fixture(t);
  const obj = seed(store, 'mismatch'); // status draft
  assert.throws(
    () =>
      transitionObject(store, {
        koId: obj.id,
        from: 'accepted',
        to: 'deprecated',
        reason: 'wrong from',
      }),
    /is currently 'draft', caller declared 'accepted'/,
  );
  assert.equal(
    store.list({ type: 'decision' }).filter((r) => r.provenance.producer === 'wi3-governance')
      .length,
    0,
  );
});

void test('missing reason is rejected', (t) => {
  const { store } = fixture(t);
  const obj = seed(store, 'no-reason');
  assert.throws(
    () => transitionObject(store, { koId: obj.id, from: 'draft', to: 'accepted', reason: '   ' }),
    /non-empty reason is required/,
  );
  assert.throws(
    () => transitionObject(store, { koId: obj.id, from: 'draft', to: 'accepted', reason: '' }),
    /non-empty reason is required/,
  );
});

void test('supersede writes the supersedes back-link new→old and retains the old object', (t) => {
  const { store } = fixture(t);
  const oldObj = seed(store, 'old-doc', 'accepted');
  const successor = seed(store, 'new-doc');
  const result = transitionObject(store, {
    koId: oldObj.id,
    from: 'accepted',
    to: 'superseded',
    reason: 'replaced by v2',
    successorId: successor.id,
    capturedAt: T1,
  });
  assert.equal(result.backLink!.resolved, true);
  assert.equal(result.backLink!.created, true);
  // back-link lives on the successor, resolved to the old id
  const succ = store.get(successor.id)!;
  assert.equal(succ.links.length, 1);
  assert.equal(succ.links[0].type, 'supersedes');
  assert.equal(succ.links[0].to, oldObj.id);
  assert.equal(succ.links[0].resolved, true);
  assert.equal(succ.unresolvedLinks.length, 0);
  // the old object row is retained unchanged apart from its status field
  const oldAfter = store.get(oldObj.id)!;
  assert.equal(oldAfter.status, 'superseded');
  assert.equal(oldAfter.body, 'body of old-doc');
  assert.equal(oldAfter.provenance.sourcePath, 'docs/old-doc.md');
  assert.equal(oldAfter.links.length, 0);
  // visible via the linkTarget query
  assert.deepEqual(
    store.list({ linkTarget: oldObj.id }).map((o) => o.id),
    [successor.id],
  );
});

void test('supersede without a successor (or with a missing one) is rejected', (t) => {
  const { store } = fixture(t);
  const obj = seed(store, 'solo', 'accepted');
  assert.throws(
    () =>
      transitionObject(store, {
        koId: obj.id,
        from: 'accepted',
        to: 'superseded',
        reason: 'no successor',
      }),
    /requires a successorId/,
  );
  assert.throws(
    () =>
      transitionObject(store, {
        koId: obj.id,
        from: 'accepted',
        to: 'superseded',
        reason: 'ghost successor',
        successorId: 'ko_' + '0'.repeat(32),
      }),
    /successor object not found/,
  );
  assert.equal(store.get(obj.id)!.status, 'accepted');
  assert.equal(
    store.list({ type: 'decision' }).filter((r) => r.provenance.producer === 'wi3-governance')
      .length,
    0,
  );
});

void test('transitionHistory reads back sorted by body capturedAt, not list() id order', (t) => {
  const { store } = fixture(t);
  const obj = seed(store, 'history');
  // append deliberately out of chronological order
  transitionObject(store, {
    koId: obj.id,
    from: 'draft',
    to: 'accepted',
    reason: 'second timestamp',
    capturedAt: T2,
  });
  transitionObject(store, {
    koId: obj.id,
    from: 'accepted',
    to: 'deprecated',
    reason: 'third timestamp',
    capturedAt: T0,
  });
  const history = transitionHistory(store, obj.id);
  assert.equal(history.length, 2);
  assert.deepEqual(
    history.map((h) => h.capturedAt),
    [...history.map((h) => h.capturedAt)].sort(),
  );
  assert.deepEqual(
    history.map((h) => h.reason),
    ['third timestamp', 'second timestamp'],
  );
  // history of an object with no transitions is empty
  const other = seed(store, 'quiet');
  assert.deepEqual(transitionHistory(store, other.id), []);
  // records of other objects do not leak in
  const leaked = transitionHistory(store, 'ko_' + 'f'.repeat(32));
  assert.deepEqual(leaked, []);
});

void test('record bodies are immutable: identical record content dedups to the same id', (t) => {
  const { store } = fixture(t);
  const obj = seed(store, 'immutable');
  const first = transitionObject(store, {
    koId: obj.id,
    from: 'draft',
    to: 'accepted',
    reason: 'same decision',
    capturedAt: T1,
  });
  assert.equal(first.recordCreated, true);
  // a replay of the identical transition is rejected at the from-gate (status already
  // moved) — the record path itself is content-addressed, proven by replaying the exact
  // same record put (same body bytes → same bodyHash → same id, put created=false)
  const recordBody = JSON.stringify(
    { koId: obj.id, from: 'draft', to: 'accepted', reason: 'same decision', capturedAt: T1 },
    null,
    2,
  );
  const replay = store.put({
    type: 'decision',
    title: `transition ${obj.id} draft→accepted`,
    status: 'accepted',
    provenance: {
      sourcePath: `ko:${obj.id}`,
      contentHash: sha256Hex(recordBody),
      capturedAt: T1,
      producer: 'wi3-governance',
    },
    body: recordBody,
  });
  assert.equal(replay.created, false);
  assert.equal(replay.object.id, first.record.recordId);
  assert.equal(
    store.list({ type: 'decision' }).filter((r) => r.provenance.producer === 'wi3-governance')
      .length,
    1,
  );
  // a different reason mints a distinct record (append-only, no rewrite of the first)
  const otherObj = seed(store, 'immutable-two');
  const third = transitionObject(store, {
    koId: otherObj.id,
    from: 'draft',
    to: 'accepted',
    reason: 'different decision',
    capturedAt: T1,
  });
  assert.equal(third.recordCreated, true);
  assert.notEqual(third.record.recordId, first.record.recordId);
});

void test('nonexistent object id is rejected', (t) => {
  const { store } = fixture(t);
  assert.throws(
    () =>
      transitionObject(store, {
        koId: 'ko_' + 'e'.repeat(32),
        from: 'draft',
        to: 'accepted',
        reason: 'ghost',
      }),
    /not found/,
  );
});
