// tests/code-anchor.test.ts — WI6 code-anchor.ts contract (design §2.3/§3): absent-mode
// degradation, the injected-seam boundary (stub ONLY at the seam), the fingerprint
// three-state surface, and the unresolved-evidence channel for unresolvable anchors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { KnowledgeObjectStore } from '../src/knowledge-objects.ts';
import {
  FINGERPRINT_STATES,
  ABSENT_RESOLVER_REASON,
  ABSENT_RESOURCE_PATH_RESOLVER_REASON,
  resolveObjectAnchors,
  unresolvedNopCodeEvidence,
  type NopCodeResolver,
  type ResourcePathResolver,
} from '../src/code-anchor.ts';

function fixtureStore(t: { after: (fn: () => void) => void }): KnowledgeObjectStore {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-code-anchor-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return new KnowledgeObjectStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
}

function putKo(store: KnowledgeObjectStore, anchors: Record<string, unknown>[]): string {
  const { object } = store.put({
    type: 'requirement',
    title: 'anchor fixture',
    status: 'draft',
    provenance: {
      sourcePath: 'fixtures/anchor.md',
      contentHash: 'a'.repeat(64),
      capturedAt: '2026-12-18T00:00:00Z',
      producer: 'wi6-test',
    },
    body: 'anchor fixture body',
    anchors: anchors as never,
  });
  return object.id;
}

const stubResolver = (hit: boolean, fingerprint = 'f'.repeat(64)): NopCodeResolver => ({
  lookupSymbol: () =>
    Promise.resolve(
      hit
        ? {
            found: true,
            symbolId: 'nop.NabcService.findPage',
            path: 'biz/NabcService.findPage',
            graphFingerprint: fingerprint,
          }
        : { found: false },
    ),
});

const stubResourceResolver = (hit: boolean, resourceHash?: string): ResourcePathResolver => ({
  lookupResource: () =>
    Promise.resolve(
      hit ? { found: true as const, path: '/a/b/view.xml', ...(resourceHash !== undefined ? { resourceHash } : {}) } : { found: false as const },
    ),
});

void test('FINGERPRINT_STATES carries the full three-state surface (§2.3)', () => {
  assert.deepEqual([...FINGERPRINT_STATES], ['absent', 'matched', 'stale']);
});

void test('absent seam: nop-code anchor degrades to absent fingerprint mode, never matched', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    { kind: 'code-symbol', ref: 'nop-code:nop.NabcService.findPage', confidence: 'exact' },
  ]);
  const result = await resolveObjectAnchors(id, { objectStore: store, resolver: null });
  assert.equal(result.resolutions.length, 1);
  const r = result.resolutions[0];
  assert.equal(r.status, 'degraded');
  assert.equal(r.fingerprintState, 'absent');
  assert.equal(r.confidence, 'heuristic');
  assert.equal(r.reason, ABSENT_RESOLVER_REASON);
  assert.equal(result.fingerprintState, 'absent');
  assert.equal(result.unresolved.length, 0, 'degraded anchors are not unresolved');
  assert.equal(r.symbolPath, undefined);
  // store-level delegation path behaves identically
  const viaStore = await store.resolveAnchors(id);
  assert.equal(viaStore.fingerprintState, 'absent');
  assert.equal(viaStore.resolutions[0].status, 'degraded');
});

void test('injected seam (ONLY at the boundary): fingerprint match -> matched/exact', async (t) => {
  const store = fixtureStore(t);
  const fp = 'c'.repeat(64);
  const id = putKo(store, [
    {
      kind: 'code-symbol',
      ref: 'nop-code:nop.NabcService.findPage',
      graphFingerprint: fp,
      confidence: 'exact',
    },
  ]);
  const result = await resolveObjectAnchors(id, {
    objectStore: store,
    resolver: stubResolver(true, fp),
  });
  const r = result.resolutions[0];
  assert.equal(r.status, 'matched');
  assert.equal(r.fingerprintState, 'matched');
  assert.equal(r.confidence, 'exact');
  assert.equal(r.symbolPath, 'biz/NabcService.findPage');
  assert.equal(result.fingerprintState, 'matched');
  assert.equal(result.unresolved.length, 0);
});

void test('injected seam: fingerprint mismatch -> stale, surfaced honestly', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    {
      kind: 'code-symbol',
      ref: 'nop-code:nop.NabcService.findPage',
      graphFingerprint: 'a'.repeat(64),
      confidence: 'exact',
    },
  ]);
  const result = await resolveObjectAnchors(id, {
    objectStore: store,
    resolver: stubResolver(true, 'b'.repeat(64)),
  });
  const r = result.resolutions[0];
  assert.equal(r.status, 'stale');
  assert.equal(r.fingerprintState, 'stale');
  assert.match(r.reason, /graphFingerprint mismatch/);
  assert.equal(result.fingerprintState, 'stale');
});

void test('live-seam miss and unknown ko surface through the unresolved channel', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    { kind: 'code-symbol', ref: 'nop-code:nop.Missing.symbol', confidence: 'exact' },
  ]);
  const miss = await resolveObjectAnchors(id, {
    objectStore: store,
    resolver: stubResolver(false),
  });
  assert.equal(miss.resolutions[0].status, 'unresolved');
  assert.match(miss.unresolved[0].reason, /symbol not found/);
  assert.equal(miss.unresolved[0].status, 'unresolved');

  const ghost = await resolveObjectAnchors(`ko_${'0'.repeat(32)}`, { objectStore: store });
  assert.equal(ghost.resolutions.length, 0);
  assert.match(ghost.unresolved[0].reason, /knowledge object not found/);
});

void test('vfs anchors with no resource-path resolver are honestly unresolved (T8)', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    { kind: 'resource-path', ref: 'vfs:/a/b/view.xml', confidence: 'heuristic' },
  ]);
  const result = await resolveObjectAnchors(id, {
    objectStore: store,
    resolver: stubResolver(true),
  });
  const r = result.resolutions[0];
  assert.equal(r.status, 'unresolved');
  assert.equal(r.reason, ABSENT_RESOURCE_PATH_RESOLVER_REASON);
  assert.equal(result.unresolved.length, 1);
});

void test('T8 resource-path resolver: found:false resolves unresolved, not degraded', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    {
      kind: 'resource-path',
      ref: 'vfs:/a/b/view.xml',
      graphFingerprint: 'c'.repeat(64),
      confidence: 'exact',
    },
  ]);
  const result = await resolveObjectAnchors(id, {
    objectStore: store,
    resourcePathResolver: stubResourceResolver(false),
  });
  const r = result.resolutions[0];
  assert.equal(r.status, 'unresolved');
  assert.match(r.reason, /resource path not found/);
  assert.equal(result.fingerprintState, 'absent');
});

void test('T8 resource-path resolver: hit without resourceHash is degraded absent', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    {
      kind: 'resource-path',
      ref: 'vfs:/a/b/view.xml',
      graphFingerprint: 'c'.repeat(64),
      confidence: 'exact',
    },
  ]);
  const result = await resolveObjectAnchors(id, {
    objectStore: store,
    resourcePathResolver: stubResourceResolver(true),
  });
  const r = result.resolutions[0];
  assert.equal(r.status, 'degraded');
  assert.equal(r.fingerprintState, 'absent');
  assert.equal(r.confidence, 'heuristic');
  assert.match(r.reason, /no resourceHash/);
});

void test('T8 resource-path resolver: stored fingerprint vs resourceHash -> matched / stale', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    {
      kind: 'resource-path',
      ref: 'vfs:/a/b/view.xml',
      graphFingerprint: 'c'.repeat(64),
      confidence: 'exact',
    },
  ]);
  const matched = await resolveObjectAnchors(id, {
    objectStore: store,
    resourcePathResolver: stubResourceResolver(true, 'c'.repeat(64)),
  });
  assert.equal(matched.resolutions[0].status, 'matched');
  assert.equal(matched.resolutions[0].fingerprintState, 'matched');
  assert.equal(matched.resolutions[0].confidence, 'exact');
  assert.equal(matched.fingerprintState, 'matched');
  const stale = await resolveObjectAnchors(id, {
    objectStore: store,
    resourcePathResolver: stubResourceResolver(true, 'd'.repeat(64)),
  });
  assert.equal(stale.resolutions[0].status, 'stale');
  assert.equal(stale.resolutions[0].fingerprintState, 'stale');
  assert.match(stale.resolutions[0].reason, /resourceHash mismatch/);
  assert.equal(stale.fingerprintState, 'stale');
});

void test('T8: fingerprintState aggregate over mixed nop-code + vfs anchors (stale > matched > absent)', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    {
      kind: 'code-symbol',
      ref: 'nop-code:nop.NabcService.findPage',
      graphFingerprint: 'a'.repeat(64),
      confidence: 'exact',
    },
    {
      kind: 'resource-path',
      ref: 'vfs:/a/b/view.xml',
      graphFingerprint: 'c'.repeat(64),
      confidence: 'exact',
    },
  ]);
  // stale resource-path beats the matched nop-code anchor
  const stale = await resolveObjectAnchors(id, {
    objectStore: store,
    resolver: stubResolver(true, 'a'.repeat(64)),
    resourcePathResolver: stubResourceResolver(true, 'd'.repeat(64)),
  });
  assert.equal(stale.fingerprintState, 'stale');
  // no resolvers at all: nop-code degrades (absent), vfs stays unresolved — aggregate absent
  const absent = await resolveObjectAnchors(id, { objectStore: store });
  assert.equal(absent.fingerprintState, 'absent');
});

void test('no object store configured: honest unresolved, never a fake result', async () => {
  const result = await resolveObjectAnchors(`ko_${'1'.repeat(32)}`, {});
  assert.equal(
    result.unresolved[0].reason,
    'no knowledge-object store configured for anchor resolution',
  );
  assert.equal(result.fingerprintState, 'absent');
});

void test('unresolvedNopCodeEvidence names the absent resolver and the symbol', () => {
  const out = unresolvedNopCodeEvidence('nop.X.y');
  assert.equal(out.status, 'unresolved');
  assert.match(out.reason, /nop-code resolver absent/);
  assert.match(out.reason, /nop\.X\.y/);
});
