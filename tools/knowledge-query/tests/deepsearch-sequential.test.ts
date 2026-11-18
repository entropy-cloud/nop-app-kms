// tests/deepsearch-sequential.test.ts — the sequential engine over the shared kernel
// (WI-DS3): full multi-round graph, every termination criterion and budget cap asserted.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSequential } from '../src/deepsearch/sequential.ts';
import {
  fixtureStore,
  fixtureConfig,
  scriptedLlm,
  PLAN_JSON,
  GOOD_SYNTHESIS,
  type ScriptedCall,
} from './deepsearch-helpers.ts';

const ASSESS_MORE = {
  action: 'more',
  covered: ['a1'],
  missing: ['a2'],
  next_queries: [{ aspect: 'a2', q: 'fee settlement clearing timing' }],
};

async function run(store: any, config: any, llm: any, options: { max_rounds?: number } = {}) {
  return runSequential(
    { question: 'interchange fee assessment and settlement', options },
    {
      store,
      embedder: null,
      config,
      llm,
    },
  );
}

// a1 hits the fixture, a2 keeps missing: the loop has something to refine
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

void test('enough: all aspects program-covered with fresh evidence ends the loop', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const calls: ScriptedCall[] = [];
  const llm = scriptedLlm(
    {
      plan: JSON.stringify(PLAN_JSON),
      // even though the model says "more", the program coverage matrix says enough
      assess: JSON.stringify(ASSESS_MORE),
      synthesize: JSON.stringify(GOOD_SYNTHESIS),
    },
    { calls },
  );
  const state = await run(store, config, llm);
  assert.equal(state.stats.stopReason, 'enough');
  assert.ok(state.answer);
  assert.ok(
    state.aspects.every((a) => a.covered),
    'program coverage marks every aspect',
  );
  assert.ok(state.stats.llmCalls >= 2, 'plan + synthesize at minimum');
  assert.ok(calls.some((c) => c.node === 'plan'));
  assert.ok(calls.some((c) => c.node === 'synthesize'));
  assert.equal(state.unsupported.length, 0);
});

void test('converged: a round with no new chunks and no new coverage stops the loop', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  // a2's queries never hit; the model keeps proposing new a2 queries that also miss
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_WITH_MISSING),
    assess: (n: number) =>
      JSON.stringify({
        ...ASSESS_MORE,
        next_queries: [{ aspect: 'a2', q: `qqxxxzz wwvvvv variant ${n}` }],
      }),
    refine: (n: number) =>
      JSON.stringify({ queries: [{ aspect: 'a2', q: `nnnddd qqxxxzz wording ${n}` }] }),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = await run(store, config, llm);
  assert.equal(state.stats.stopReason, 'converged');
  assert.ok(state.round >= 2, 'convergence needs a stalled round after the first');
});

void test('max-rounds: the configured round ceiling stops refinement', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig({ budget: { 'max-rounds': 1 } });
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_WITH_MISSING),
    assess: JSON.stringify(ASSESS_MORE),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = await run(store, config, llm);
  assert.equal(state.stats.stopReason, 'max-rounds');
  assert.equal(state.round, 1);
});

void test('budget: max-llm-calls reports budget when refine needs the next call', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig({ budget: { 'max-llm-calls': 2 } });
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_WITH_MISSING),
    assess: JSON.stringify(ASSESS_MORE),
    refine: JSON.stringify({ queries: [{ aspect: 'a2', q: 'another a2 attempt' }] }),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = await run(store, config, llm);
  assert.equal(
    state.stats.stopReason,
    'budget',
    'plan(1) + assess(2) spent the budget; refine gets nothing',
  );
  assert.equal(state.stats.llmCalls, 2);
});

void test('budget: wall-clock deadline bounds the run (soft stop; synthesis may still pay off)', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig({ budget: { 'wall-clock-ms': 5 } });
  const llm = scriptedLlm(
    {
      plan: JSON.stringify(PLAN_JSON),
      assess: JSON.stringify(ASSESS_MORE),
      synthesize: JSON.stringify(GOOD_SYNTHESIS),
    },
    { delayMs: 30 },
  );
  // WI-D1 envelope semantics: the wall clock bounds dispatch; synthesis gets a bounded
  // grace (design section 9 — budget exhaustion still answers from the evidence at
  // hand), so the run must terminate FAST with either a budget stop or a grace answer.
  const t0 = Date.now();
  const state = await run(store, config, llm);
  assert.ok(Date.now() - t0 < 5_000, 'wall clock bounds the run');
  assert.ok(
    ['budget', 'enough', 'converged', 'max-rounds'].includes(state.stats.stopReason),
    `soft terminal state, got ${state.stats.stopReason}`,
  );
});

void test('unanswerable: two consecutive zero-hit rounds end the run', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const llm = scriptedLlm({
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
  });
  const state = await run(store, config, llm);
  assert.equal(state.stats.stopReason, 'unanswerable');
  assert.equal(state.answer, null, 'never synthesizes without evidence');
});

void test('cancelled: a pre-aborted signal halts before synthesis', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const controller = new AbortController();
  controller.abort();
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    assess: JSON.stringify(ASSESS_MORE),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = await runSequential(
    { question: 'interchange fee' },
    {
      store,
      embedder: null,
      config,
      llm,
      signal: controller.signal,
    },
  );
  assert.equal(state.stats.stopReason, 'cancelled');
});

void test('plan contract failure degrades to a single aspect and still answers', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const llm = scriptedLlm({
    plan: 'prose, not json',
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = await run(store, config, llm);
  assert.equal(state.stats.stopReason, 'enough');
  assert.deepEqual(
    state.aspects.map((a) => a.id),
    ['a1'],
  );
  assert.ok(state.flags.some((f) => f.kind === 'plan-failed'));
  assert.ok(state.answer, 'single-aspect fallback still retrieves and synthesizes');
});

void test('assess contract failure judges enough with a flag (design 4.4)', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_WITH_MISSING),
    assess: 'prose, not json',
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = await run(store, config, llm);
  assert.equal(state.stats.stopReason, 'enough');
  assert.ok(state.flags.some((f) => f.kind === 'assess-failed'));
  assert.ok(state.answer);
});

void test('synthesize contract failure degrades synthesis-failed with plan-failed flag', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    synthesize: 'prose, not json',
  });
  const state = await run(store, config, llm);
  assert.equal(state.stats.stopReason, 'error');
  assert.ok(state.degraded.includes('synthesis-failed'));
  assert.equal(state.answer, null);
});

void test('rework: verify->synthesize loop consumes rework-on-unsupported once', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  let synthCalls = 0;
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    assess: JSON.stringify(ASSESS_MORE),
    synthesize: (n: number) => {
      synthCalls = n;
      // first attempt declares a page the evidence does not carry; second is verbatim
      return JSON.stringify(
        n === 1
          ? {
              answer: 'Rates are published on page 99 [1].',
              citations: [
                {
                  n: 1,
                  claim: 'rates are published on page 99',
                  quote: 'Regional rates are published per program tier and region.',
                },
              ],
            }
          : GOOD_SYNTHESIS,
      );
    },
  });
  const state = await run(store, config, llm);
  assert.equal(synthCalls, 2, 'rework ran exactly once');
  assert.equal(state.reworkUsed, 1);
  assert.equal(state.unsupported.length, 0, 'the repaired citation verifies');
  assert.equal(state.stats.stopReason, 'enough');
});

void test('no LLM client: llm-unavailable degrade without a crash', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const state = await run(store, config, null);
  assert.ok(state.degraded.includes('llm-unavailable'));
  assert.equal(state.stats.stopReason, 'error');
});

void test('max-evidence caps the ledger across rounds', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig({ budget: { 'max-evidence': 1 } });
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    assess: JSON.stringify(ASSESS_MORE),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const state = await run(store, config, llm);
  assert.ok(state.evidence.length <= 1);
  assert.deepEqual(
    state.evidence.map((e) => e.n),
    state.evidence.map((_, i) => i + 1),
    'citation numbers stay contiguous',
  );
});

void test('events: the kernel emits the design event vocabulary in order', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const events: [string, unknown][] = [];
  const llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    assess: JSON.stringify(ASSESS_MORE),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  await runSequential(
    { question: 'interchange fee' },
    {
      store,
      embedder: null,
      config,
      llm,
      emit: (event: string, payload: unknown) => events.push([event, payload]),
    },
  );
  const names = events.map(([e]) => e);
  assert.equal(names[0], 'started');
  assert.equal(names.at(-1), 'done');
  for (const expected of ['queries', 'evidence', 'answer']) {
    assert.ok(names.includes(expected), `event ${expected} emitted`);
  }
  assert.ok(names.filter((n) => n === 'node').length >= 5, 'node events for every kernel node');
});
