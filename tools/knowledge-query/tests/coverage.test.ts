// tests/coverage.test.ts — WI-D1 deterministic coverage ledger (improvement design §5):
// coverage_gaps computed from program-side aspect coverage, refine gated to uncovered
// aspects, and the coverage-ledger switch.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverageGaps, stateProjection, type DeepsearchState } from '../src/deepsearch/state.ts';
import { runDeepsearch } from '../src/deepsearch/engine.ts';
import { fixtureStore, fixtureConfig, PLAN_JSON, GOOD_SYNTHESIS } from './deepsearch-helpers.ts';

function fakeState(over: Partial<DeepsearchState>): DeepsearchState {
  return {
    question: 'q',
    haltReason: null,
    round: 2,
    zeroRounds: 0,
    aspects: [
      { id: 'a1', text: 'covered one', covered: false, evidenceN: [] },
      { id: 'a2', text: 'missing one', covered: false, evidenceN: [] },
    ],
    queries: [
      { q: 'q1', lang: 'en', hitCount: 3, aspect: 'a1' },
      { q: 'q2', lang: 'en', hitCount: 0, aspect: 'a2' },
    ],
    evidence: [
      {
        n: 1,
        chunkId: 1,
        doc: 'd',
        chapter: 'c',
        ord: 0,
        kind: 'text',
        title: 't',
        pages: [],
        textHash: 'h',
        snippet: 's',
        fullText: 'f',
        via: 'q1',
      },
    ],
    candidates: new Map(),
    answer: null,
    citations: [],
    unsupported: [],
    stats: { stopReason: 'enough' } as any,
    flags: [],
    degraded: [],
    reason: null,
    nextQueries: [],
    clarifications: [],
    openQuestions: [],
    clarifyPending: null,
    codeGraphGaps: [],
    suspiciousEvidence: 0,
    ...over,
  } as DeepsearchState;
}

void test('coverageGaps lists only uncovered aspects with the honest reason template', () => {
  const s = fakeState({});
  const gaps = coverageGaps(s);
  assert.deepEqual(
    gaps.map((g) => g.id),
    ['a2'],
  );
  assert.match(gaps[0].reason, /no ledger evidence attributable/);
});

void test('coverageGaps lists EVERY aspect on an unsupported or unanswerable verdict', () => {
  const unans = fakeState({ stats: { stopReason: 'unanswerable' } as any });
  assert.deepEqual(
    coverageGaps(unans).map((g) => g.id),
    ['a1', 'a2'],
  );
  const unsup = fakeState({ unsupported: [{ n: 1, claim: 'x' }] } as any);
  assert.deepEqual(
    coverageGaps(unsup).map((g) => g.id),
    ['a1', 'a2'],
  );
});

void test('projection omits coverage_gaps when empty or when the ledger is switched off', () => {
  const covered = fakeState({
    queries: [
      { q: 'q1', lang: 'en', hitCount: 3, aspect: 'a1' },
      { q: 'q2', lang: 'en', hitCount: 2, aspect: 'a2' },
    ],
    evidence: [
      {
        n: 1,
        chunkId: 1,
        doc: 'd',
        chapter: 'c',
        ord: 0,
        kind: 'text',
        title: 't',
        pages: [],
        textHash: 'h',
        snippet: 's',
        fullText: 'f',
        via: 'q2',
      },
    ],
  });
  assert.equal('coverage_gaps' in stateProjection(covered), false);
  const off = stateProjection(fakeState({}), false);
  assert.equal('coverage_gaps' in off, false);
  const on = stateProjection(fakeState({}));
  assert.ok(Array.isArray(on.coverage_gaps) && on.coverage_gaps.length === 1);
});

void test('engine run: gaps appear only for aspects whose queries retrieved nothing', async (t) => {
  const config = await fixtureConfig();
  const store = fixtureStore(t);
  const llm = {
    model: 'mock',
    timeoutMs: 60000,
    complete: (messages: { role: string; content: string }[]) => {
      const system = messages.find((m) => m.role === 'system')?.content || '';
      const text = system.includes('decompose a research question')
        ? JSON.stringify(PLAN_JSON)
        : JSON.stringify(GOOD_SYNTHESIS);
      return Promise.resolve({ text, ms: 1, promptChars: 10, outputChars: text.length });
    },
  };
  const { state } = await runDeepsearch(
    { question: 'sync window' },
    {
      store,
      embedder: null,
      config,
      llm: llm,
      log: () => {},
      emit: () => {},
    },
  );
  // PLAN_JSON plans ≥2 aspects over the fee doc; whatever misses admissible evidence
  // must be listed with the template, and covered aspects must never appear
  const gaps = coverageGaps(state);
  const cov = state.aspects;
  for (const a of cov) {
    const listed = gaps.some((g) => g.id === a.id);
    assert.equal(listed, !a.covered, `aspect ${a.id} listed=${listed} covered=${a.covered}`);
  }
});
