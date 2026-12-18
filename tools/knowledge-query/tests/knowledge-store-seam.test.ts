// tests/knowledge-store-seam.test.ts — WI14 contract parity suite over the
// `KnowledgeStore` seam (src/knowledge-store.ts; design
// docs/design/nop-platform-knowledge-governance-design.md §6).
//
// LANGUAGE-NEUTRAL ACCEPTANCE CONTRACT: every case below drives ONLY the
// `KnowledgeStore` interface through the `openKnowledgeStore` factory — never the
// concrete `KnowledgeObjectStore`. This suite is the acceptance contract for ANY
// future `KnowledgeStore` implementation, including the nop-entropy
// platform-persistence backend (cross-link: docs/design/nop-kms-bizmodel-mapping.md
// §8 WI14 handoff wording): a second backend is swappable exactly when it passes this
// identical suite with byte-compatible envelopes, honest empty results
// (`list` → `[]`, `get` → `null`) and no consumer change. `count()` is deliberately
// outside the interface contract (no external consumer; recorded in the WI14 plan).
//
// Pinned behaviors (one case each, success + honest-failure modes):
// put idempotence on the content-addressed id; get/has honest misses;
// unresolved-link honesty (self-link and missing target, never a throw);
// setStatus update-not-mint; addLink/addAnchor idempotence; list filters
// (type/status/linkTarget, dedup on linkTarget); listByAnchorRef; resolveAnchors
// degraded absent-mode without an injected resolver.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../src/blobs.ts';
import { openKnowledgeStore, type KnowledgeStore } from '../src/knowledge-store.ts';
import type { KnowledgeObjectInput, ObjectStatus } from '../src/knowledge-objects.ts';

// Compile-time structural assertion (WI16 `Store implements StorePort` pattern): the
// arrow is never called; it exists so any drift between the concrete store and the
// KnowledgeStore seam becomes a compile error.
import type { KnowledgeObjectStore } from '../src/knowledge-objects.ts';
const _storeImplementsKnowledgeStore = (store: KnowledgeObjectStore): KnowledgeStore => store;
void _storeImplementsKnowledgeStore;

function tmpDir(t: any, prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** The ONLY construction path the parity suite uses: the seam factory, default
 *  backend, typed to the interface — never the concrete class. */
function openFixtureStore(t: any): KnowledgeStore {
  const dir = tmpDir(t, 'kqs-seam-');
  return openKnowledgeStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
}

const baseInput = (over: Partial<KnowledgeObjectInput> = {}): KnowledgeObjectInput => ({
  type: 'requirement',
  title: 'parity suite requirement',
  status: 'draft',
  provenance: {
    sourcePath: 'docs/requirements/parity.md',
    contentHash: sha256Hex('parity source'),
    capturedAt: '2026-12-18T00:00:00Z',
    producer: 'executor-wi14',
  },
  body: '哪些实现符号覆盖了这条需求？',
  ...over,
});

void test('put is idempotent on the content-addressed id: created=false on re-put', (t) => {
  const store = openFixtureStore(t);
  const input = baseInput();
  const first = store.put(input);
  assert.ok(first.created);
  const second = store.put({ ...input });
  assert.equal(second.created, false);
  assert.equal(second.object.id, first.object.id);
  assert.equal(second.object.bodyHash, first.object.bodyHash);
});

void test('get/has answer honest misses: null / false, and round-trip on hit', (t) => {
  const store = openFixtureStore(t);
  const id = store.put(baseInput()).object.id;
  assert.equal(store.get('ko_' + '0'.repeat(32)), null);
  assert.equal(store.has('ko_' + '0'.repeat(32)), false);
  const got = store.get(id);
  assert.ok(got);
  assert.equal(got.id, id);
  assert.equal(got.body, baseInput().body);
  assert.ok(store.has(id));
});

void test('unresolved links are stored honestly, never thrown: self-link and missing target', (t) => {
  const store = openFixtureStore(t);
  // put-time: a link to a ko id that does not exist is kept with resolved=false
  const missing = store.put(
    baseInput({
      title: 'missing-target parity case',
      links: [{ type: 'verifies', to: 'ko_' + 'a'.repeat(32) }],
    }),
  );
  assert.equal(missing.created, true);
  assert.deepEqual(missing.object.unresolvedLinks, [
    { type: 'verifies', to: 'ko_' + 'a'.repeat(32), reason: 'target-not-found' },
  ]);
  assert.equal(missing.object.links[0].resolved, false);
  // addLink-time: a self-link takes the same honest path (no throw)
  const added = store.addLink(missing.object.id, { type: 'cites', to: missing.object.id });
  assert.equal(added.created, true);
  assert.equal(added.link.resolved, false);
  const got = store.get(missing.object.id)!;
  assert.ok(got.unresolvedLinks.some((l) => l.reason === 'self-link' && l.to === got.id));
});

void test('setStatus updates in place, never mints a new object id', (t) => {
  const store = openFixtureStore(t);
  const id = store.put(baseInput()).object.id;
  const returned = store.setStatus(id, 'accepted');
  assert.equal(returned, 'accepted');
  const got = store.get(id)!;
  assert.equal(got.id, id);
  assert.equal(got.status, 'accepted');
  // unknown status is a rejected write; missing object is an honest error
  assert.throws(
    () => store.setStatus(id, 'published' as unknown as ObjectStatus),
    /invalid knowledge object status: 'published'/,
  );
  assert.throws(() => store.setStatus('ko_' + 'b'.repeat(32), 'accepted'), /not found/);
});

void test('addLink and addAnchor are idempotent: created=false on identical re-add', (t) => {
  const store = openFixtureStore(t);
  const target = store.put(baseInput({ title: 'parity link target' })).object.id;
  const id = store.put(baseInput({ title: 'parity link source' })).object.id;
  const link = { type: 'implements' as const, to: target };
  const firstLink = store.addLink(id, link);
  assert.ok(firstLink.created);
  assert.equal(firstLink.link.resolved, true);
  const secondLink = store.addLink(id, link);
  assert.equal(secondLink.created, false);
  assert.equal(secondLink.link.to, target);
  const anchor = {
    kind: 'code-symbol' as const,
    ref: 'nop-code:io.nop.kms.Parity',
    confidence: 'exact' as const,
  };
  const firstAnchor = store.addAnchor(id, anchor);
  assert.ok(firstAnchor.created);
  const secondAnchor = store.addAnchor(id, { ...anchor });
  assert.equal(secondAnchor.created, false);
  assert.equal(secondAnchor.anchor.ref, anchor.ref);
});

void test('list filters by type, status and linkTarget (deduped), and empty-honest otherwise', (t) => {
  const store = openFixtureStore(t);
  const decision = store.put(
    baseInput({ title: 'parity decision', type: 'decision', status: 'accepted' }),
  ).object.id;
  const req = store.put(baseInput({ title: 'parity requirement 1' })).object.id;
  const req2 = store.put(baseInput({ title: 'parity requirement 2' })).object.id;
  // two links from one source to the same target: the linkTarget list dedups
  store.addLink(req, { type: 'cites', to: decision });
  store.addLink(req, { type: 'verifies', to: decision });
  store.addLink(req2, { type: 'cites', to: decision });
  assert.equal(store.list({ type: 'decision' }).length, 1);
  assert.equal(store.list({ type: 'requirement' }).length, 2);
  assert.equal(store.list({ status: 'accepted' }).length, 1);
  const pointing = store.list({ linkTarget: decision });
  assert.deepEqual(pointing.map((o) => o.id).sort(), [req, req2].sort());
  assert.equal(store.list({ type: 'analysis-finding' }).length, 0);
});

void test('listByAnchorRef returns exactly the objects carrying that stored anchor ref', (t) => {
  const store = openFixtureStore(t);
  const ref = 'vfs:docs/requirements/parity.md';
  const a = store.put(
    baseInput({
      title: 'anchored a',
      anchors: [{ kind: 'resource-path', ref, confidence: 'exact' }],
    }),
  ).object.id;
  const b = store.put(
    baseInput({
      title: 'anchored b',
      anchors: [{ kind: 'resource-path', ref, confidence: 'heuristic' }],
    }),
  ).object.id;
  store.put(baseInput({ title: 'no anchor' }));
  const hits = store.listByAnchorRef(ref);
  assert.deepEqual(hits.map((o) => o.id).sort(), [a, b].sort());
  assert.deepEqual(store.listByAnchorRef('vfs:docs/none.md'), []);
});

void test('resolveAnchors runs degraded absent-mode without an injected resolver', async (t) => {
  const store = openFixtureStore(t);
  const id = store.put(
    baseInput({
      title: 'anchor resolution parity',
      anchors: [
        { kind: 'code-symbol', ref: 'nop-code:io.nop.kms.Parity', confidence: 'heuristic' },
        { kind: 'resource-path', ref: 'vfs:docs/parity.md', confidence: 'exact' },
      ],
    }),
  ).object.id;
  const result = await store.resolveAnchors(id);
  assert.equal(result.koId, id);
  assert.equal(result.fingerprintState, 'absent');
  assert.equal(result.resolutions.length, 2);
  assert.ok(result.resolutions.every((r) => r.fingerprintState === 'absent'));
  assert.ok(result.resolutions.every((r) => r.status === 'degraded' || r.status === 'unresolved'));
  // the vfs anchor surfaces through the honest unresolved channel, never a fabricated hit
  assert.ok(result.unresolved.length >= 1);
  // unknown ko id: honest unresolved envelope, no throw
  const miss = await store.resolveAnchors('ko_' + 'c'.repeat(32));
  assert.equal(miss.fingerprintState, 'absent');
  assert.deepEqual(miss.resolutions, []);
  assert.equal(miss.unresolved.length, 1);
});

void test('close() terminates the store lifecycle (subsequent use fails, not hangs)', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-seam-close-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const store = openKnowledgeStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
  store.put(baseInput({ title: 'close parity' }));
  store.close();
  assert.throws(() => store.has('ko_' + 'd'.repeat(32)));
});
