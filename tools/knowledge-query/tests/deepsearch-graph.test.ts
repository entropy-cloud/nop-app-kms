// tests/deepsearch-graph.test.ts — WI-DS3 completion condition: the sequential and
// langgraph engines produce EQUIVALENT final states over the same kernel, the same
// scripted LLM and the same fixture; plus langgraph-specific guarantees (real
// StateGraph execution, recursionLimit sizing, engine dispatch naming).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSequential, recursionLimit } from '../src/deepsearch/sequential.ts';
import { runLanggraph, preloadLanggraph } from '../src/deepsearch/graph.ts';
import { runDeepsearch } from '../src/deepsearch/engine.ts';
import type { KernelDeps } from '../src/deepsearch/nodes.ts';
import type { DeepsearchState } from '../src/deepsearch/state.ts';
import {
  fixtureStore,
  fixtureConfig,
  scriptedLlm,
  PLAN_JSON,
  GOOD_SYNTHESIS,
} from './deepsearch-helpers.ts';

const ASSESS_MORE = {
  action: 'more',
  covered: ['a1'],
  missing: ['a2'],
  next_queries: [{ aspect: 'a2', q: 'qqxxxzz wwvvvv timing' }],
};

function scriptLlm() {
  return scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    assess: JSON.stringify(ASSESS_MORE),
    refine: JSON.stringify({ queries: [{ aspect: 'a2', q: 'nnnddd qqxxxzz settlement' }] }),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
}

function fingerprint(state: DeepsearchState) {
  return {
    stopReason: state.stats.stopReason,
    round: state.round,
    llmCalls: state.stats.llmCalls,
    aspects: state.aspects,
    queries: state.queries,
    evidence: state.evidence.map((e) => ({
      n: e.n,
      chunkId: e.chunkId,
      textHash: e.textHash,
      via: e.via ?? null,
    })),
    candidates: [...state.candidates.entries()]
      .map(([id, c]) => ({ id, doc: c.doc, chapter: c.chapter, ord: c.ord, kind: c.kind }))
      .sort((a, b) => a.id - b.id),
    answer: state.answer,
    citations: state.citations,
    unsupported: state.unsupported,
    degraded: state.degraded,
    flags: state.flags,
    haltReason: state.haltReason,
    reworkUsed: state.reworkUsed,
    zeroRounds: state.zeroRounds,
    nextQueries: state.nextQueries,
  };
}

async function runBoth(t: any, { maxRounds }: { maxRounds?: number } = {}) {
  // WI-E2: langgraph is a lazily-loaded optional dep — tests that exercise the engine
  // directly must preload it first (the sync entry throws otherwise)
  assert.equal(await preloadLanggraph(), true, 'langgraph optional dep expected in dev env');
  const config = await fixtureConfig(maxRounds ? { budget: { 'max-rounds': maxRounds } } : {});
  const sequentialState = await runSequential(
    { question: 'interchange fee assessment and settlement' },
    {
      store: fixtureStore(t),
      embedder: null,
      config,
      llm: scriptLlm(),
    },
  );
  const langgraphState = await runLanggraph(
    { question: 'interchange fee assessment and settlement' },
    {
      store: fixtureStore(t),
      embedder: null,
      config,
      llm: scriptLlm(),
    },
  );
  return { sequentialState, langgraphState };
}

void test('engines agree state-for-state on the enough path', async (t) => {
  const { sequentialState, langgraphState } = await runBoth(t);
  const a = fingerprint(sequentialState);
  const b = fingerprint(langgraphState);
  assert.deepEqual(b, a);
  assert.equal(a.stopReason, 'enough');
  assert.ok(a.answer);
});

void test('engines agree state-for-state on a refine round', async (t) => {
  // a2 misses in round 1, forcing assess -> refine -> retrieve -> assess -> enough
  const config = await fixtureConfig();
  const spec = {
    plan: JSON.stringify({
      aspects: [
        { id: 'a1', text: 'interchange fee assessment' },
        { id: 'a2', text: 'wallet lifecycle' },
      ],
      queries: [
        { aspect: 'a1', q: 'interchange fee assessment' },
        { aspect: 'a2', q: 'zzqqxx yywvvv' },
      ],
    }),
    assess: JSON.stringify(ASSESS_MORE),
    refine: JSON.stringify({ queries: [{ aspect: 'a2', q: 'settlement clearing cycle' }] }),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  };
  const sequentialState = await runSequential(
    { question: 'interchange fee' },
    {
      store: fixtureStore(t),
      embedder: null,
      config,
      llm: scriptedLlm(spec),
    },
  );
  const langgraphState = await runLanggraph(
    { question: 'interchange fee' },
    {
      store: fixtureStore(t),
      embedder: null,
      config,
      llm: scriptedLlm(spec),
    },
  );
  assert.deepEqual(fingerprint(langgraphState), fingerprint(sequentialState));
  assert.equal(sequentialState.stats.stopReason, 'enough');
  assert.ok(sequentialState.round >= 2, 'the refine round actually ran');
});

void test('engines agree on the unanswerable path', async (t) => {
  const config = await fixtureConfig();
  const zeroScript = {
    plan: JSON.stringify({
      aspects: [
        { id: 'a1', text: 'token provisioning' },
        { id: 'a2', text: 'wallet lifecycle' },
      ],
      queries: [
        { aspect: 'a1', q: 'zzqqxx yywvvv' },
        { aspect: 'a2', q: 'qqxxxzz ywwvvvv' },
      ],
    }),
    assess: (n: number) =>
      JSON.stringify({
        action: 'more',
        covered: [],
        missing: ['a1', 'a2'],
        next_queries: [{ aspect: 'a1', q: `zzqqxx attempt ${n}` }],
      }),
    refine: (n: number) =>
      JSON.stringify({ queries: [{ aspect: 'a2', q: `qqxxxzz attempt ${n}` }] }),
  };
  const sequentialState = await runSequential(
    { question: 'zzqqxx' },
    {
      store: fixtureStore(t),
      embedder: null,
      config,
      llm: scriptedLlm(zeroScript),
    },
  );
  const langgraphState = await runLanggraph(
    { question: 'zzqqxx' },
    {
      store: fixtureStore(t),
      embedder: null,
      config,
      llm: scriptedLlm(zeroScript),
    },
  );
  assert.deepEqual(fingerprint(langgraphState), fingerprint(sequentialState));
  assert.equal(sequentialState.stats.stopReason, 'unanswerable');
});

void test('recursionLimit stays bounded and respects the configured cap', async (_t) => {
  const config = await fixtureConfig();
  const deps = { config } as KernelDeps;
  const limit = recursionLimit(deps);
  assert.ok(limit >= 8, 'never below the floor');
  assert.ok(limit <= config.deepsearch.graph['recursion-limit'], 'never above the configured cap');
  const capped = await fixtureConfig({ budget: { 'max-rounds': 9 } });
  assert.ok(
    recursionLimit({ config: capped } as KernelDeps) <= capped.deepsearch.graph['recursion-limit'],
  );
});

void test('engine dispatch: langgraph runs the real StateGraph and names itself', async (t) => {
  const config = await fixtureConfig();
  config.deepsearch.engine = 'langgraph';
  const { state, engine } = await runDeepsearch(
    { question: 'interchange fee' },
    {
      store: fixtureStore(t),
      embedder: null,
      config,
      llm: scriptLlm(),
    },
  );
  assert.equal(engine, 'langgraph');
  assert.equal(state.stats.stopReason, 'enough');
  assert.ok(state.answer);
  assert.ok(!state.flags.some((f) => f.kind === 'engine-fallback'), 'no silent fallback');
});

void test('engine dispatch: unknown engines fall back to sequential naming', async (t) => {
  const config = await fixtureConfig();
  (config.deepsearch as unknown as Record<string, unknown>).engine = 'mystery';
  const { engine } = await runDeepsearch(
    { question: 'interchange fee' },
    {
      store: fixtureStore(t),
      embedder: null,
      config,
      llm: scriptLlm(),
    },
  );
  assert.equal(engine, 'sequential');
});

// understand is a zero-cost passthrough until the glossary lands (WI-DM7), but its C.1
// contract is already pinned so the future node cannot drift.
void test('understand contract parses normalized question + bounded terms', async () => {
  const { parseUnderstand, ContractError } = await import('../src/deepsearch/contracts.ts');
  const ok = parseUnderstand(
    JSON.stringify({
      normalized: 'interchange fee schedule',
      terms: [{ surface: 'IRF', canonical: 'IRF', kind: 'acronym' }],
    }),
  );
  assert.equal(ok.normalized, 'interchange fee schedule');
  assert.equal(ok.terms[0].kind, 'acronym');
  assert.throws(() => parseUnderstand(JSON.stringify({ normalized: '' })), ContractError);
  assert.throws(
    () =>
      parseUnderstand(
        JSON.stringify({
          normalized: 'x',
          terms: [{ surface: 'a', canonical: 'a', kind: 'vibe' }],
        }),
      ),
    ContractError,
  );
});
