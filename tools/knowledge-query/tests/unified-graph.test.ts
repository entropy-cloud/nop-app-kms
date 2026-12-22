// tests/unified-graph.test.ts — WI15 unified graph query surface (design §6 图统一 +
// §7 risk 4): the injected-stub end-to-end join proof, the absent-mode shipped
// default, the fingerprint-provenance invariant (no `matched`/value without a live
// resolver), and the doc↔code shape parity pin. No live nop-code: the only
// nop-code interaction is a stub injected at the named `NopCodeResolver` seam.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { KnowledgeObjectStore } from '../src/knowledge-objects.ts';
import type { LoadedGraph, GraphEdge, GraphNode } from '../src/graph.ts';
import { ABSENT_RESOLVER_REASON, type NopCodeResolver } from '../src/code-anchor.ts';
import {
  UNIFIED_GRAPH_ABSENT_TAG,
  unifiedGraphQuery,
  type UnifiedGraphEnvelope,
} from '../src/unified-graph.ts';

const LIVE_FP = 'a'.repeat(64);
const STORED_FP = 'b'.repeat(64);
const SYMBOL_PATH = 'biz/NabcService.findPage';

function fixtureStore(t: { after: (fn: () => void) => void }): KnowledgeObjectStore {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-unified-graph-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return new KnowledgeObjectStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
}

function putKo(
  store: KnowledgeObjectStore,
  anchors: Array<{ ref: string; graphFingerprint?: string }>,
): string {
  const { object } = store.put({
    type: 'requirement',
    title: 'unified graph fixture',
    status: 'draft',
    provenance: {
      sourcePath: 'fixtures/unified-graph.md',
      contentHash: 'c'.repeat(64),
      capturedAt: '2026-12-18T00:00:00Z',
      producer: 'wi15-test',
    },
    body: 'unified graph fixture body',
    anchors: anchors.map((a) => ({ kind: 'code-symbol', confidence: 'exact', ...a })) as never,
  });
  return object.id;
}

/** in-memory KMS graph fixture (same LoadedGraph shape the graph.ts loaders return). */
function fixtureGraph(rootId: string): LoadedGraph {
  const nodes = new Map<string, GraphNode>();
  for (const [id, label, kind] of [
    [rootId, 'root ko node', 'ko'],
    ['g:nodes/a', 'node a', 'section'],
    ['g:nodes/b', 'node b', 'section'],
  ] as const) {
    nodes.set(id, { id, label, kind });
  }
  const adj = new Map<string, GraphEdge[]>();
  const add = (from: string, to: string, kind: string) => {
    const e: GraphEdge = { from, to, kind };
    adj.set(from, [...(adj.get(from) ?? []), e]);
    adj.set(to, [...(adj.get(to) ?? []), { ...e, from: to, to: from }]);
  };
  add(rootId, 'g:nodes/a', 'relates-to');
  add(rootId, 'g:nodes/b', 'relates-to');
  return { file: 'fixture:graph', nodes, adj };
}

const stubResolver: NopCodeResolver = {
  lookupSymbol: (ref: string) =>
    ref.endsWith('.missing')
      ? Promise.resolve({ found: false })
      : Promise.resolve({
          found: true,
          symbolId: ref.slice('nop-code:'.length),
          path: SYMBOL_PATH,
          graphFingerprint: LIVE_FP,
        }),
};

/** every fingerprint value the envelope carries anywhere. */
function fingerprintValues(envelope: UnifiedGraphEnvelope): string[] {
  const values: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) {
      v.forEach(walk);
      return;
    }
    if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        if (k === 'graphFingerprint' || k === 'storedGraphFingerprint') values.push(val as string);
        else walk(val);
      }
    }
  };
  walk(envelope);
  return values;
}

void test('joined end-to-end: KMS graph + stubbed code-graph side in ONE envelope with live provenance', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    { ref: 'nop-code:nop.NabcService.findPage', graphFingerprint: LIVE_FP },
  ]);
  const envelope = await unifiedGraphQuery({
    koId: id,
    graph: fixtureGraph(id),
    objectStore: store,
    resolver: stubResolver,
  });

  // KMS side: the graph.ts neighbor surface, unchanged shape, both neighbours reached
  assert.ok(envelope.kmsGraph);
  assert.equal(envelope.kmsGraph.node.id, id);
  assert.deepEqual(envelope.kmsGraph.nodes.map((n) => n.id).sort(), ['g:nodes/a', 'g:nodes/b']);
  assert.equal(envelope.kmsGraph.truncated, false);

  // anchor side: live resolver -> matched, code-graph segment present with stub values
  assert.equal(envelope.anchors.fingerprintState, 'matched');
  const res = envelope.anchors.resolutions[0];
  assert.equal(res.status, 'matched');
  assert.ok(res.codeGraph);
  assert.equal(res.codeGraph.symbolPath, SYMBOL_PATH);
  assert.equal(res.codeGraph.graphFingerprint, LIVE_FP);

  // provenance: live-resolver sourced, value EXACTLY what the stub returned
  assert.equal(res.provenance.fingerprintState, 'matched');
  assert.equal(res.provenance.source, 'live-resolver');
  assert.equal(res.provenance.graphFingerprint, LIVE_FP);
  assert.equal(envelope.fingerprintProvenance.fingerprintState, 'matched');
  assert.equal(envelope.fingerprintProvenance.source, 'live-resolver');
  assert.equal(envelope.fingerprintProvenance.graphFingerprint, LIVE_FP);

  // the stub can never make the result claim provenance it did not return: every
  // fingerprint value in the envelope is one the stub returned or the anchor stored
  for (const v of fingerprintValues(envelope)) {
    assert.ok(
      v === LIVE_FP || v === STORED_FP,
      `unprovenanced fingerprint value in envelope: ${v}`,
    );
  }
  // a clean join has no gaps beyond none — matched run carries no degraded/absent tags
  assert.deepEqual(envelope.degraded, []);
});

void test('absent mode is the shipped default: same query, resolver null, truthful degraded envelope', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    { ref: 'nop-code:nop.NabcService.findPage', graphFingerprint: LIVE_FP },
  ]);
  const envelope = await unifiedGraphQuery({
    koId: id,
    graph: fixtureGraph(id),
    objectStore: store,
  });

  assert.equal(envelope.anchors.fingerprintState, 'absent');
  const res = envelope.anchors.resolutions[0];
  assert.equal(res.status, 'degraded');
  assert.equal(res.provenance.fingerprintState, 'absent');
  assert.equal(res.provenance.source, 'absent-mode');
  assert.equal(res.codeGraph, undefined);
  assert.equal(envelope.fingerprintProvenance.fingerprintState, 'absent');
  assert.equal(envelope.fingerprintProvenance.source, 'absent-mode');
  // KMS side still joins; only the code-graph side is absent
  assert.ok(envelope.kmsGraph);
  // NO fingerprint value anywhere — absent mode carries state and reasons, never values
  assert.deepEqual(fingerprintValues(envelope), []);
  // honest gaps channel + degradation tag, never an error
  assert.ok(
    envelope.gaps.some((g) => g.kind === 'absent-resolver' && g.reason === ABSENT_RESOLVER_REASON),
  );
  assert.ok(envelope.gaps.some((g) => g.kind === 'degraded-anchor'));
  assert.deepEqual(envelope.degraded, [UNIFIED_GRAPH_ABSENT_TAG]);
});

void test('invariant: stored fingerprint without a resolver yields absent provenance, never matched', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    { ref: 'nop-code:nop.NabcService.findPage', graphFingerprint: STORED_FP },
  ]);
  const envelope = await unifiedGraphQuery({
    koId: id,
    graph: fixtureGraph(id),
    objectStore: store,
  });

  assert.equal(envelope.anchors.fingerprintState, 'absent');
  assert.equal(envelope.fingerprintProvenance.fingerprintState, 'absent');
  assert.equal(envelope.fingerprintProvenance.source, 'absent-mode');
  assert.equal(envelope.fingerprintProvenance.graphFingerprint, undefined);
  // the stored value alone never leaks as a provenance value
  assert.deepEqual(fingerprintValues(envelope), []);
  assert.notEqual(envelope.anchors.resolutions[0].status, 'matched');
});

void test('invariant: resolver fingerprint mismatch surfaces stale provenance with BOTH values visible', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    { ref: 'nop-code:nop.NabcService.findPage', graphFingerprint: STORED_FP },
  ]);
  const envelope = await unifiedGraphQuery({
    koId: id,
    graph: fixtureGraph(id),
    objectStore: store,
    resolver: stubResolver,
  });

  assert.equal(envelope.anchors.fingerprintState, 'stale');
  const res = envelope.anchors.resolutions[0];
  assert.equal(res.status, 'stale');
  assert.equal(res.provenance.fingerprintState, 'stale');
  assert.equal(res.provenance.source, 'live-resolver');
  assert.ok(res.codeGraph);
  assert.equal(res.codeGraph.storedGraphFingerprint, STORED_FP);
  assert.equal(res.codeGraph.graphFingerprint, LIVE_FP);
  // envelope level stays stale with no single value; both values live on the resolution
  assert.equal(envelope.fingerprintProvenance.fingerprintState, 'stale');
  assert.equal(envelope.fingerprintProvenance.graphFingerprint, undefined);
  assert.deepEqual([...new Set(fingerprintValues(envelope))].sort(), [LIVE_FP, STORED_FP]);
});

void test('invariant: unknown ko id and unresolvable anchors surface through the unresolved channel, never fabricated hits', async (t) => {
  const store = fixtureStore(t);
  const missing = await unifiedGraphQuery({
    koId: 'ko_does_not_exist',
    graph: fixtureGraph('ko_does_not_exist'),
    objectStore: store,
  });
  assert.equal(missing.anchors.fingerprintState, 'absent');
  assert.deepEqual(missing.anchors.resolutions, []);
  assert.equal(missing.anchors.unresolved.length, 1);
  assert.ok(missing.gaps.some((g) => g.kind === 'unresolved-anchor'));
  assert.deepEqual(fingerprintValues(missing), []);

  // a live resolver MISS also stays honest: unresolved, no fabricated symbolPath
  const id = putKo(store, [
    { ref: 'nop-code:nop.NabcService.findPage.missing', graphFingerprint: LIVE_FP },
  ]);
  const missed = await unifiedGraphQuery({
    koId: id,
    graph: fixtureGraph(id),
    objectStore: store,
    resolver: stubResolver,
  });
  const res = missed.anchors.resolutions[0];
  assert.equal(res.status, 'unresolved');
  assert.equal(res.codeGraph, undefined);
  assert.equal(res.provenance.fingerprintState, 'absent');
  assert.deepEqual(fingerprintValues(missed), []);

  // KMS-side miss: graph-node-miss gap, no fabricated subgraph
  const noNode = await unifiedGraphQuery({
    koId: 'ko_does_not_exist',
    nodeId: 'g:absent',
    graph: fixtureGraph(id),
    objectStore: store,
  });
  assert.equal(noNode.kmsGraph, null);
  assert.ok(noNode.gaps.some((g) => g.kind === 'graph-node-miss'));
});

void test('contract-parity pin: envelope shape matches the WI15 owner-doc section field-for-field', async (t) => {
  const store = fixtureStore(t);
  const id = putKo(store, [
    { ref: 'nop-code:nop.NabcService.findPage', graphFingerprint: LIVE_FP },
  ]);
  const envelope = await unifiedGraphQuery({
    koId: id,
    graph: fixtureGraph(id),
    objectStore: store,
    resolver: stubResolver,
  });

  // code shape (any future shape change must update the doc in the same slice)
  assert.deepEqual(Object.keys(envelope), [
    'koId',
    'kmsGraph',
    'anchors',
    'fingerprintProvenance',
    'gaps',
    'degraded',
  ]);
  assert.deepEqual(Object.keys(envelope.anchors), [
    'koId',
    'fingerprintState',
    'resolutions',
    'unresolved',
  ]);
  assert.deepEqual(Object.keys(envelope.kmsGraph!), ['node', 'nodes', 'edges', 'truncated']);
  assert.deepEqual(
    Object.keys(envelope.anchors.resolutions[0]).sort(),
    [
      'codeGraph',
      'confidence',
      'fingerprintState',
      'graphFingerprint',
      'kind',
      'provenance',
      'reason',
      'ref',
      'status',
      'symbolPath',
    ].sort(),
  );
  assert.deepEqual(
    Object.keys(envelope.fingerprintProvenance).sort(),
    ['fingerprintState', 'graphFingerprint', 'reason', 'source'].sort(),
  );

  // doc shape: the WI15 owner-doc section names the same contract fields
  let dir = path.resolve(import.meta.dirname);
  while (
    !existsSync(path.join(dir, 'docs/architecture/knowledge-query.md')) &&
    dir !== path.dirname(dir)
  ) {
    dir = path.dirname(dir);
  }
  const doc = readFileSync(path.join(dir, 'docs/architecture/knowledge-query.md'), 'utf8');
  const start = doc.indexOf('## Unified Graph Query Surface (WI15)');
  const end = doc.indexOf('## Query Pipeline');
  assert.ok(start !== -1 && end > start, 'WI15 section present in the owner doc');
  const section = doc.slice(start, end);
  for (const field of [
    'kmsGraph',
    'anchors',
    'codeGraph',
    'fingerprintProvenance',
    'gaps',
    'degraded',
    'unified-graph.ts',
    'unifiedGraphQuery',
    'ABSENT_RESOLVER_REASON',
    'code-graph-absent',
    'NopCodeResolver',
  ]) {
    assert.ok(section.includes(field), `WI15 doc section pins '${field}'`);
  }
  assert.ok(section.includes('never physically merged'), 'no-physical-merge rule pinned');
  assert.ok(section.includes('WI8'), 'WI8 reopen trigger pinned');
  assert.ok(section.includes('WI10'), 'WI10 reopen trigger pinned');
  assert.ok(
    section.includes('shipped default is degraded absent mode'),
    'absent-mode default pinned',
  );
  assert.match(section, /without a live resolver/);
});
