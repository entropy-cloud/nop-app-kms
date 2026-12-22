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
  resolveObjectAnchors,
  unresolvedNopCodeEvidence,
  type NopCodeResolver,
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

void test('vfs anchors stay outside the seam and are reported unresolved, behavior unchanged', async (t) => {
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
  assert.match(r.reason, /outside the nop-code GraphQL seam/);
  assert.equal(result.unresolved.length, 1);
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
