// tests/deepsearch-cross-code-graph.test.ts — WI6 cross-code-graph node (design §3):
// wired in BOTH engines at the retrieve -> [node] -> assess position (before verify),
// budget-constrained (skips when exhausted, never fails the chain), and code-graph gaps
// pass through to the result envelope VERBATIM.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSequential } from '../src/deepsearch/sequential.ts';
import { runLanggraph, preloadLanggraph } from '../src/deepsearch/graph.ts';
import { crossCodeGraphNode, anchorCandidateIds } from '../src/deepsearch/nodes-deterministic.ts';
import type { KernelDeps } from '../src/deepsearch/nodes.ts';
import type { DeepsearchState } from '../src/deepsearch/state.ts';
import {
  fixtureStore,
  fixtureConfig,
  scriptedLlm,
  PLAN_JSON,
  GOOD_SYNTHESIS,
} from './deepsearch-helpers.ts';
import type { NopCodeResolver } from '../src/code-anchor.ts';

const KO_ID = `ko_${'ab'.repeat(16)}`;
const MISSING_REF = 'nop-code:nop.Missing.symbol';

const ASSESS_MORE = {
  action: 'more',
  covered: ['a1'],
  missing: ['a2'],
  next_queries: [{ aspect: 'a2', q: 'fee settlement session-b timing' }],
};

// adds one knowledge-object doc whose text matches the fixture question, so retrieve
// pulls it into the ledger and the node sees the candidate ko id
function storeWithKoDoc(t: { after: (fn: () => void) => void }) {
  const store = fixtureStore(t);
  store.upsertDoc({
    target: `ko/requirement/${KO_ID}`,
    docClass: 'ko',
    chunks: [
      {
        chapterFile: '000-ko.md',
        kind: 'text',
        ord: 0,
        title: 'KO: sync window assessment requirement',
        summary: 'knowledge object',
        keywords: ['sync'],
        pages: [],
        breadcrumb: ['ko'],
        text: 'The sync window is assessed per transaction on the provider side.',
      },
    ],
  });
  return store;
}

function objectStoreStub() {
  return {
    get: (id: string) =>
      id === KO_ID
        ? { id, anchors: [{ kind: 'code-symbol', ref: MISSING_REF, confidence: 'exact' }] }
        : null,
  };
}

const missResolver: NopCodeResolver = { lookupSymbol: () => Promise.resolve({ found: false }) };

function deps(base: {
  store: unknown;
  config: unknown;
  llm: unknown;
  objectStore?: unknown;
  codeAnchorResolver?: NopCodeResolver | null;
}): KernelDeps {
  return {
    store: base.store,
    embedder: null,
    config: base.config,
    llm: base.llm as KernelDeps['llm'],
    objectStore: (base.objectStore ?? null) as KernelDeps['objectStore'],
    codeAnchorResolver: base.codeAnchorResolver ?? null,
  };
}

async function runEngine(
  engine: 'sequential' | 'langgraph',
  d: KernelDeps,
): Promise<DeepsearchState> {
  const input = { question: 'sync window assessment and settlement' };
  return engine === 'sequential' ? runSequential(input, d) : runLanggraph(input, d);
}

void test('anchorCandidateIds extracts ko ids from object-targeted evidence only', () => {
  const ids = anchorCandidateIds({
    evidence: [
      { doc: `ko/requirement/${KO_ID}` },
      { doc: 'org-b/fee-doc' },
      { doc: 'ko/plan/not-a-ko-id' },
    ],
  });
  assert.deepEqual(ids, [KO_ID]);
});

void test('node runs in the sequential engine; gaps pass through verbatim', async (t) => {
  const store = storeWithKoDoc(t);
  const config = await fixtureConfig();
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    assess: JSON.stringify(ASSESS_MORE),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = await runEngine(
    'sequential',
    deps({
      store,
      config,
      llm,
      objectStore: objectStoreStub(),
      codeAnchorResolver: missResolver,
    }),
  );
  assert.equal(state.stats.stopReason, 'enough');
  const gap = state.codeGraphGaps.find((g) => g.ref === MISSING_REF);
  assert.ok(gap, 'gap present in the envelope');
  assert.match(gap.reason, /symbol not found/);
  // verbatim: the reason text is the seam resolution reason, byte-for-byte
  const direct = await resolveDirect();
  assert.equal(gap.reason, direct);
});

async function resolveDirect(): Promise<string> {
  const { resolveObjectAnchors } = await import('../src/code-anchor.ts');
  const result = await resolveObjectAnchors(KO_ID, {
    objectStore: objectStoreStub() as never,
    resolver: missResolver,
  });
  return result.unresolved[0].reason;
}

void test('node runs in the langgraph engine: absent mode visible without an injected resolver', async (t) => {
  const lgReady = await preloadLanggraph();
  if (!lgReady) {
    t.skip('langgraph optional dependency not installed');
    return;
  }
  const store = storeWithKoDoc(t);
  const config = await fixtureConfig();
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    assess: JSON.stringify(ASSESS_MORE),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = await runEngine(
    'langgraph',
    deps({ store, config, llm, objectStore: objectStoreStub() }),
  );
  assert.equal(state.stats.stopReason, 'enough');
  assert.ok(state.degraded.includes('code-graph-absent'));
});

void test('deterministic skip: no object store, or no anchor candidates, is a clean no-op', async (t) => {
  const store = storeWithKoDoc(t);
  const config = await fixtureConfig();
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const noObjectStore = await runEngine('sequential', deps({ store, config, llm }));
  assert.equal(noObjectStore.codeGraphGaps.length, 0);
  assert.equal(noObjectStore.degraded.includes('code-graph-absent'), false);

  const noCandidates = await runEngine(
    'sequential',
    deps({
      store: fixtureStore(t),
      config: await fixtureConfig(),
      llm,
      objectStore: objectStoreStub(),
    }),
  );
  assert.equal(noCandidates.codeGraphGaps.length, 0);
});

void test('budget exhaustion before the work skips the node without failing the chain', async () => {
  const config = await fixtureConfig({ budget: { 'max-llm-calls': 2 } });
  const state = {
    haltReason: null,
    round: 1,
    stats: {
      llmCalls: 2,
      inputChars: 0,
      outputChars: 0,
      round: 1,
      startedAt: Date.now(),
      stopReason: 'complete',
    },
    codeGraphGaps: [],
    evidence: [{ doc: `ko/requirement/${KO_ID}` }],
  } as unknown as DeepsearchState;
  const d = deps({
    store: null,
    config,
    llm: null,
    objectStore: objectStoreStub(),
    codeAnchorResolver: missResolver,
  });
  const partial = await crossCodeGraphNode(state, d);
  assert.deepEqual(partial, {}, 'exhausted llm budget skips the node cleanly');

  // wall-clock exhausted: same clean skip
  const pastState = { ...state, stats: { ...state.stats, startedAt: Date.now() - 999_999 } };
  const skipped = await crossCodeGraphNode(pastState, d);
  assert.deepEqual(skipped, {});
});

void test('gaps reach the projected result envelope untouched (stateProjection passthrough)', async () => {
  const { stateProjection } = await import('../src/deepsearch/state.ts');
  const state = {
    question: 'q',
    aspects: [],
    round: 1,
    queries: [],
    evidence: [],
    answer: null,
    citations: [],
    unsupported: [],
    stats: {
      llmCalls: 0,
      inputChars: 0,
      outputChars: 0,
      round: 1,
      startedAt: 0,
      stopReason: 'complete',
    },
    flags: [],
    degraded: [],
    reason: null,
    codeGraphGaps: [
      { ref: MISSING_REF, reason: 'nop-code symbol not found in the external graph' },
    ],
  } as unknown as DeepsearchState;
  const projection = stateProjection(state) as {
    code_graph_gaps?: { ref: string; reason: string }[];
  };
  assert.deepEqual(projection.code_graph_gaps, [
    { ref: MISSING_REF, reason: 'nop-code symbol not found in the external graph' },
  ]);
});
