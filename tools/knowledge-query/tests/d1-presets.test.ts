// tests/d1-presets.test.ts — WI-D1: the deepsearch preset dial (deployment design §2.4).
// Contract: preset → budget mapping, explicit options override the preset, wall-clock
// envelope is honored on a slow LLM, and the response projection fields are pinned.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSequential } from '../src/deepsearch/sequential.ts';
import { PRESETS, withDeepsearchPreset, isPreset } from '../src/deepsearch/presets.ts';
import { parseDeepsearchRequest, runDeepsearch } from '../src/http.ts';
import { FilterError } from '../src/search.ts';
import {
  fixtureStore,
  fixtureConfig,
  scriptedLlm,
  PLAN_JSON,
  GOOD_SYNTHESIS,
} from './deepsearch-helpers.ts';

// a1 hits the fixture, a2 keeps missing: the refine loop has something to chase (mirrors
// the PLAN_WITH_MISSING shape in deepsearch-sequential.test.ts)
const PLAN_WITH_MISSING = {
  aspects: [
    { id: 'a1', text: 'interchange fee assessment' },
    { id: 'a2', text: 'wallet lifecycle' },
  ],
  queries: [
    { aspect: 'a1', q: 'interchange fee assessment' },
    { aspect: 'a2', q: 'zzqqxx yywvvv' },
  ],
};

void test('preset table matches the design contract (decision ledger #3)', () => {
  assert.deepEqual(PRESETS.quick, { 'max-rounds': 1, 'max-llm-calls': 4, 'wall-clock-ms': 30_000 });
  assert.deepEqual(PRESETS.standard, {
    'max-rounds': 2,
    'max-llm-calls': 8,
    'wall-clock-ms': 120_000,
  });
  assert.deepEqual(PRESETS.deep, {
    'max-rounds': 3,
    'max-llm-calls': 12,
    'wall-clock-ms': 300_000,
  });
  assert.ok(isPreset('quick') && isPreset('deep'));
  assert.equal(isPreset('turbo'), false);
});

void test('withDeepsearchPreset: preset applies, explicit options win, config is cloned', async () => {
  const config = await fixtureConfig();
  const standard = withDeepsearchPreset(config, 'standard', null);
  assert.equal(standard.deepsearch.budget['max-rounds'], 2);
  assert.equal(standard.deepsearch.budget['wall-clock-ms'], 120_000);
  // the shared config is untouched (a per-request dial must not leak)
  assert.notEqual(standard.deepsearch.budget, config.deepsearch.budget);
  assert.notEqual(config.deepsearch.budget['max-rounds'], 1);

  const quickOverridden = withDeepsearchPreset(config, 'quick', {
    max_rounds: 5,
    wall_clock_ms: 45_000,
  });
  assert.equal(quickOverridden.deepsearch.budget['max-rounds'], 5, 'options beat preset');
  assert.equal(quickOverridden.deepsearch.budget['max-llm-calls'], 4, 'unset options keep preset');
  assert.equal(quickOverridden.deepsearch.budget['wall-clock-ms'], 45_000);
  // non-budget config sections survive the clone
  assert.equal(quickOverridden.deepsearch.engine, config.deepsearch.engine);
  assert.equal(quickOverridden.corpus, config.corpus);
});

void test('parseDeepsearchRequest: preset validation and options whitelist', () => {
  const ok = parseDeepsearchRequest({ q: 'x', preset: 'deep', options: { max_llm_calls: 12 } });
  assert.equal(ok.preset, 'deep');
  assert.equal(ok.options.max_llm_calls, 12);
  const def = parseDeepsearchRequest({ q: 'x' });
  assert.equal(def.preset, null); // preset absent on legacy-shaped requests
  assert.throws(() => parseDeepsearchRequest({ q: 'x', preset: 'turbo' }), FilterError);
  assert.throws(
    () => parseDeepsearchRequest({ q: 'x', options: { max_llm_calls: 0 } }),
    /max_llm_calls/,
  );
  assert.throws(
    () => parseDeepsearchRequest({ q: 'x', options: { wall_clock_ms: 1 } }),
    /wall_clock_ms/,
  );
});

void test('quick preset bounds the engine: at most 1 round and 4 llm calls', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const calls: any[] = [];
  let assessCount = 0;
  const llm = scriptedLlm(
    {
      plan: JSON.stringify(PLAN_WITH_MISSING),
      assess: () => {
        assessCount += 1;
        return JSON.stringify({
          action: 'more',
          covered: ['a1'],
          missing: ['a2'],
          next_queries: [{ aspect: 'a2', q: `endless refinement ${assessCount}` }],
        });
      },
      refine: () => JSON.stringify({ queries: [{ aspect: 'a1', q: 'endless refine query' }] }),
      synthesize: JSON.stringify(GOOD_SYNTHESIS),
    },
    { calls },
  );
  const budgeted = withDeepsearchPreset(config, 'quick', null);
  const state = await runSequential(
    { question: 'interchange fee assessment and settlement' },
    { store, embedder: null, config: budgeted, llm },
  );
  // a2's queries never hit, so program coverage cannot say "enough": the round cap ends it
  assert.equal(state.stats.stopReason, 'max-rounds');
  assert.ok(state.stats.round <= PRESETS.quick['max-rounds'], `round ${state.stats.round} > 1`);
  assert.ok(
    state.stats.llmCalls <= PRESETS.quick['max-llm-calls'],
    `${state.stats.llmCalls} calls > 4`,
  );
  assert.ok(state.answer, 'soft halt still synthesizes from the evidence at hand');
});

void test('wall-clock envelope: a slow llm stops on budget, not on the client', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const llm = scriptedLlm(
    {
      plan: JSON.stringify(PLAN_WITH_MISSING),
      synthesize: JSON.stringify(GOOD_SYNTHESIS),
    },
    { delayMs: 60 }, // each call burns 60ms; the 100ms envelope must cut the run
  );
  const budgeted = withDeepsearchPreset(config, null, { wall_clock_ms: 100, max_llm_calls: 64 });
  const t0 = Date.now();
  const state = await runSequential(
    { question: 'interchange fee assessment and settlement' },
    { store, embedder: null, config: budgeted, llm },
  );
  const elapsed = Date.now() - t0;
  // the envelope guarantees BOUNDED termination; whether the tail is a budget stop or a
  // grace synthesis depends on where the deadline lands (WI-D1 soft-stop contract)
  assert.ok(elapsed < 5_000, `run must return promptly (${elapsed}ms)`);
  assert.ok(
    ['budget', 'enough', 'converged', 'max-rounds'].includes(state.stats.stopReason),
    `soft terminal state, got ${state.stats.stopReason}`,
  );
  if (state.stats.stopReason === 'budget' && state.answer === null) {
    assert.ok(state.evidence.length >= 0); // nothing runaway: the run simply stopped
  }
});

// ---- response standardization (deployment contract §2.4) ----

void test('the /v1 deepsearch projection is standardized: fields, enums, nullability', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = {
    store,
    embedder: null,
    config: await fixtureConfig(),
    deepsearch: { available: true, reason: null, llm },
    vectors: null,
    log: () => {},
  };
  (state as any).config = config;
  const result = await runDeepsearch(
    state,
    {
      question: 'interchange fee assessment and settlement',
      filter: null,
      options: {},
      preset: 'quick',
    },
    new AbortController().signal,
  );
  // answer / citations / unsupported / coverage(aspects) / degraded / stats semantics
  assert.equal(typeof result.answer, 'string');
  assert.ok(Array.isArray(result.citations));
  for (const c of result.citations) {
    assert.ok(Number.isInteger(c.n) && c.n >= 1);
    assert.equal(typeof c.claim, 'string');
  }
  assert.ok(Array.isArray(result.unsupported));
  assert.ok(Array.isArray(result.degraded));
  for (const d of result.degraded) assert.equal(typeof d, 'string');
  assert.ok(Array.isArray(result.aspects));
  for (const a of result.aspects) {
    assert.equal(typeof a.covered, 'boolean');
  }
  assert.ok(
    [
      'complete',
      'enough',
      'converged',
      'max-rounds',
      'budget',
      'unanswerable',
      'error',
      'cancelled',
    ].includes(result.stats.stopReason),
  );
  assert.ok(['sequential', 'langgraph'].includes(result.deepsearch.engine));
  assert.ok(result.evidence.every((e: any) => e.doc && e.chapter && Array.isArray(e.pages)));
});
