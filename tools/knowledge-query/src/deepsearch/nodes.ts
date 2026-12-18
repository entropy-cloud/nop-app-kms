// src/deepsearch/nodes.ts — the engine-agnostic deepsearch kernel (design §3/§4):
// the LLM nodes (plan/assess/refine/synthesize/clarify), the shared routing
// and the node dispatcher. Deterministic nodes live in nodes-deterministic.ts; shared
// plumbing (types, callLlm, budget helpers) in kernel.ts. Any behaviour not in these
// files cannot be observed by both engines — which keeps the equivalence test honest.
//
// Structural failure policy (design §4.4): one corrective retry per LLM call (callLlm in
// kernel.ts), then the node degrades — plan falls back to a single aspect, assess judges
// enough, refine converges — always with a flags entry.

import { parseAssess, parsePlan, parseRefine, parseSynthesis } from './contracts.ts';
import {
  assessMessages,
  planMessages,
  refineMessages,
  reworkFeedback,
  synthesizeMessages,
} from './prompts.ts';
import {
  crossCodeGraphNode,
  retrieveNode,
  expandEvidenceNode,
  verifyNode,
  finalizeNode,
} from './nodes-deterministic.ts';
import { aspectsCoverage, type DeepsearchState } from './state.ts';
import { loadGlossary, resolveGlossaryPath, understandQuery } from '../glossary.ts';
import {
  budgetLeft,
  callLlm,
  clarifyAllowed,
  expiryHalt,
  maxRounds,
  type KernelDeps,
  type NodeName,
  type NodePartial,
} from './kernel.ts';

export type { KernelDeps, NodeName, NodePartial } from './kernel.ts';
export { maxRounds } from './kernel.ts';
export {
  crossCodeGraphNode,
  retrieveNode,
  expandEvidenceNode,
  verifyNode,
  finalizeNode,
} from './nodes-deterministic.ts';

// The kernel dispatcher — the ONLY place node names map to implementations. Both engines
// go through it; adding a node means adding it here and to routeAfter.
export async function runNode(
  name: NodeName,
  state: DeepsearchState,
  deps: KernelDeps,
): Promise<NodePartial> {
  switch (name) {
    case 'understand':
      return understandNode(state, deps);
    case 'plan':
      return planNode(state, deps);
    case 'retrieve':
      return retrieveNode(state, deps);
    case 'cross-code-graph':
      return crossCodeGraphNode(state, deps);
    case 'assess':
      return assessNode(state, deps);
    case 'refine':
      return refineNode(state, deps);
    case 'clarify':
      return clarifyNode(state, deps);
    case 'expand-evidence':
      return expandEvidenceNode(state, deps);
    case 'synthesize':
      return synthesizeNode(state, deps);
    case 'verify':
      return verifyNode(state, deps);
    case 'finalize':
      return finalizeNode(state, deps);
    default:
      return { haltReason: 'error', reason: 'unknown node' };
  }
}

// ---- understand (deterministic since WI-DM7) ----
// Design §3 planned an LLM normalization pass, but the C.1 contract itself requires
// canonical values to be glossary ids — deterministic longest-match over the glossary
// satisfies the contract with zero LLM cost and no injection surface. Passthrough when
// the glossary is unavailable (设计 §3: 词表不可用则零调用透传).
export function understandNode(state: DeepsearchState, deps: KernelDeps): NodePartial {
  const glCfg = deps.config.domain?.glossary;
  if (!glCfg?.enabled) return {};
  const g = loadGlossary(resolveGlossaryPath(String(glCfg.path || '')));
  if (!g || !g.surfaces.size) return {};
  const u = understandQuery(g, state.question, 20);
  const normalized = state.question.length <= 240 ? state.question : state.question.slice(0, 240);
  return {
    normalizedQuestion: normalized,
    understoodTerms: u.terms.map((t) => ({
      surface: t.surface,
      canonical: t.canonical,
      kind: t.kind,
    })),
  };
}

// ---- plan (LLM) ----

// ---- plan (LLM) ----
export async function planNode(state: DeepsearchState, deps: KernelDeps): Promise<NodePartial> {
  const halt = expiryHalt(state, deps);
  if (halt) return { haltReason: halt };
  const stats = { ...state.stats };

  let planned = null as Awaited<ReturnType<typeof parsePlan>> | null;
  if (deps.llm) {
    const planQ = state.normalizedQuestion || state.question;
    const r = await callLlm(
      stats,
      deps,
      deps.llm,
      'plan',
      0,
      planMessages(planQ, state.understoodTerms),
      (raw) =>
        parsePlan(raw, {
          maxQueriesPerRound:
            Number(deps.config.deepsearch.retrieval['max-queries-per-round']) || 4,
        }),
    );
    if (r.ok) planned = r.value;
  }
  if (!planned) {
    // degrade: single aspect = the question itself (design §4.4 plan 退单轮)
    return {
      stats,
      aspects: [{ id: 'a1', text: state.question.slice(0, 120), covered: false, evidenceN: [] }],
      nextQueries: [{ aspect: 'a1', q: state.question }],
      flags: [
        { kind: 'plan-failed', detail: 'plan output failed its contract; single-round fallback' },
      ],
    };
  }
  return {
    stats,
    aspects: planned.aspects.map((a) => ({
      id: a.id,
      text: a.text,
      covered: false,
      evidenceN: [],
    })),
    nextQueries: planned.queries,
  };
}

// ---- assess (LLM; coverage decided by the program, §11) ----

// ---- assess (LLM 小; coverage decided by the program, §11) ----
export async function assessNode(state: DeepsearchState, deps: KernelDeps): Promise<NodePartial> {
  if (state.haltReason) return {};
  const stats = { ...state.stats };
  const rounds = maxRounds(deps);

  // Program-side coverage (never the model's claim): an aspect is covered iff its
  // queries pulled evidence into the ledger.
  const coverage = aspectsCoverage({ ...state, aspects: state.aspects });
  const allCovered = coverage.length > 0 && coverage.every((a) => a.covered);

  // deterministic stall detection (design §4 converged): this round added no chunks AND
  // covered no new aspect — only meaningful after the first retrieve round
  const prevCovered = new Set(state.aspects.filter((a) => a.covered).map((a) => a.id));
  const newCoverage = coverage.some((a) => a.covered && !prevCovered.has(a.id));
  if (state.round >= 2 && state.roundAdded === 0 && !newCoverage) {
    return { stats, aspects: coverage, haltReason: 'converged' };
  }
  if (allCovered && state.roundAdded >= 1) {
    return { stats, aspects: coverage, haltReason: 'enough' };
  }
  if (state.round >= rounds) {
    return { stats, aspects: coverage, haltReason: 'max-rounds' };
  }
  const halt = expiryHalt(state, deps);
  if (halt) return { stats, aspects: coverage, haltReason: halt };

  // one cheap LLM opinion; its ONLY lever is more-queries vs clarify
  let opinion = null as Awaited<ReturnType<typeof parseAssess>> | null;
  if (deps.llm && budgetLeft(state, deps)) {
    const before = stats.llmCalls;
    const r = await callLlm(
      stats,
      deps,
      deps.llm,
      'assess',
      state.round,
      assessMessages({
        question: state.question,
        aspects: coverage.map((a) => ({
          id: a.id,
          text: a.text,
          covered: a.covered,
          evidenceCount: a.evidenceN.length,
        })),
        zeroHitQueries: state.queries.filter((q) => q.hitCount === 0).map((q) => q.q),
        round: state.round,
        maxRounds: rounds,
      }),
      (raw) =>
        parseAssess(raw, {
          aspectIds: coverage.map((a) => a.id),
          maxQueriesPerRound:
            Number(deps.config.deepsearch.retrieval['max-queries-per-round']) || 4,
        }),
    );
    if (!r.ok && r.why === 'contract' && stats.llmCalls > before) {
      // structural failure after a real retry -> judge enough with the evidence at hand
      return {
        stats,
        aspects: coverage,
        haltReason: 'enough',
        flags: [
          { kind: 'assess-failed', detail: 'assess output failed its contract; judged enough' },
        ],
      };
    }
    if (r.ok) opinion = r.value;
    else if (r.why === 'gate') {
      // gate timeout counts into the budget: stop with what the ledger has (design §6)
      return {
        stats,
        aspects: coverage,
        haltReason: 'budget',
        flags: [{ kind: 'llm-gate-timeout', detail: 'global LLM gate acquisition timed out' }],
      };
    }
  }

  if (
    opinion?.action === 'clarify' &&
    opinion.clarify &&
    clarifyAllowed(deps) &&
    state.clarifications.length < 2
  ) {
    const question = opinion.clarify.question;
    return {
      stats,
      aspects: coverage,
      openQuestions: [question],
      clarifyPending: question,
      clarifications: [...state.clarifications, { asked: question, answered: null }],
    };
  }
  if (opinion?.next_queries.length) {
    return { stats, aspects: coverage, nextQueries: opinion.next_queries };
  }
  // budget spent mid-node reports budget, not enough (design §9: degraded: budget)
  if (stats.llmCalls >= Number(deps.config.deepsearch.budget['max-llm-calls'])) {
    return { stats, aspects: coverage, haltReason: 'budget' };
  }
  // no usable opinion and nothing to converge on: one more refine round would only
  // re-run the same queries — judge enough with what the ledger has
  return { stats, aspects: coverage, haltReason: 'enough' };
}

// ---- clarify (interrupt; the langgraph wiring lives in graph.ts) ----

// ---- clarify (interrupt; wired for real in WI-DS5) ----
// DS3 placeholder: parks the question into clarifications and clears the pending set so
// the assess route cannot loop. WI-DS5 turns this node into a langgraph interrupt().
export function clarifyNode(state: DeepsearchState, _deps: KernelDeps): NodePartial {
  return {
    openQuestions: [],
    clarifyPending: null,
    clarifications: state.clarifications.map((c) =>
      c.answered === null ? { ...c, answered: '' } : c,
    ),
  };
}

// ---- refine (LLM) ----

// ---- refine (LLM) ----
export async function refineNode(state: DeepsearchState, deps: KernelDeps): Promise<NodePartial> {
  if (state.haltReason) return {};
  const stats = { ...state.stats };
  const halt = expiryHalt(state, deps);
  if (halt) return { haltReason: halt };
  const coverage = aspectsCoverage(state);
  const uncovered = coverage.filter((a) => !a.covered);
  if (!uncovered.length) return { haltReason: 'enough' };

  let refined = null as Awaited<ReturnType<typeof parseRefine>> | null;
  if (deps.llm) {
    const r = await callLlm(
      stats,
      deps,
      deps.llm,
      'refine',
      state.round,
      refineMessages({
        question: state.question,
        uncovered: uncovered.map((a) => ({ id: a.id, text: a.text })),
        previousQueries: state.queries.map((q) => q.q),
      }),
      (raw) =>
        parseRefine(raw, {
          aspectIds: coverage.map((a) => a.id),
          maxQueriesPerRound:
            Number(deps.config.deepsearch.retrieval['max-queries-per-round']) || 4,
        }),
    );
    if (r.ok) refined = r.value;
    else if (r.why === 'gate') {
      return {
        stats,
        haltReason: 'budget',
        flags: [{ kind: 'llm-gate-timeout', detail: 'global LLM gate acquisition timed out' }],
      };
    }
  }
  if (!refined) {
    // budget spent mid-node reports budget; otherwise no usable rewritten queries means
    // the loop would stall (design §4.4) -> converged
    const budgetSpent = stats.llmCalls >= Number(deps.config.deepsearch.budget['max-llm-calls']);
    return { stats, haltReason: budgetSpent ? 'budget' : 'converged' };
  }
  // WI-D1: refinement is a gap-directed tool — covered aspects never earn re-retrieval,
  // no matter what the model proposed (program-side, never claimed)
  const covered = new Set(coverage.filter((a) => a.covered).map((a) => a.id));
  const gapQueries = refined.queries.filter((q) => !covered.has(q.aspect));
  if (!gapQueries.length) {
    return { stats, haltReason: 'enough' };
  }
  return { stats, nextQueries: gapQueries };
}

// ---- synthesize (LLM) ----

// ---- synthesize (LLM) ----
export async function synthesizeNode(
  state: DeepsearchState,
  deps: KernelDeps,
): Promise<NodePartial> {
  // soft halts (enough/converged/max-rounds/budget) still synthesize from the evidence at
  // hand; only hard halts skip the tail (routeAfter already sends those to finalize)
  if (
    state.haltReason === 'unanswerable' ||
    state.haltReason === 'error' ||
    state.haltReason === 'cancelled'
  )
    return {};
  const stats = { ...state.stats };
  // budget past the deadline does NOT skip synthesis (design section 9: budget 耗尽 ->
  // 用已有证据作答): the payoff call dispatches with the kernel's synthesis grace, so a
  // wall-clock stop still yields an answer built from the evidence at hand. callLlm's
  // envelope cap bounds it; on a mid-call cut the answer stays null honestly.
  if (!state.evidence.length) return { stats, haltReason: 'unanswerable' };
  if (!deps.llm) {
    return {
      stats,
      haltReason: 'error',
      degraded: ['llm-unavailable'],
      reason: 'no LLM client available for deepsearch',
    };
  }
  const { messages } = synthesizeMessages(state, {
    maxInputChars: Number(deps.config.deepsearch.budget['max-input-chars']) || 120000,
  });
  if (state.reworkUsed > 0 && state.unsupported.length) {
    messages.push(...reworkFeedback(state.unsupported));
  }
  const r = await callLlm(
    stats,
    deps,
    deps.llm,
    'synthesize',
    state.round,
    messages,
    (raw) =>
      parseSynthesis(raw, {
        maxAnswerChars: Number(deps.config.deepsearch.budget['max-output-chars']),
      }),
    { graceMs: 90_000 }, // synthesis grace: bounded payoff past the wall clock
  );
  if (!r.ok) {
    if (r.why === 'budget' || r.why === 'gate') {
      return { stats, haltReason: 'budget' };
    }
    return {
      stats,
      haltReason: 'error',
      degraded: ['synthesis-failed'],
      reason: 'synthesis contract could not be satisfied',
      flags: [{ kind: 'plan-failed', detail: 'synthesize output failed its contract twice' }],
    };
  }
  return { stats, answer: r.value.answer, citations: r.value.citations };
}

// ---- routing (pure; both engines call the same functions) ----

export function routeAfter(state: DeepsearchState, after: NodeName): NodeName | 'END' {
  // HARD halts skip straight to finalize (nothing left to synthesize / nothing usable).
  // SOFT halts (enough/converged/max-rounds/budget) only cut the retrieve loop — the
  // synthesis tail still runs on the evidence at hand (design §9: budget 耗尽 -> 用已有
  // 证据作答). Nodes themselves no-op once halted, so the unwind spends nothing.
  const hard =
    state.haltReason === 'unanswerable' ||
    state.haltReason === 'error' ||
    state.haltReason === 'cancelled';
  if (after !== 'finalize' && hard) return 'finalize';
  switch (after) {
    case 'understand':
      return 'plan';
    case 'plan':
      return 'retrieve';
    case 'retrieve':
      // WI6 (design §3): the anchor bridge runs after retrieve, before the synthesis
      // tail and its verify node; both engines share this route.
      return 'cross-code-graph';
    case 'cross-code-graph':
      return 'assess';
    case 'assess':
      // a halt here cuts the retrieve loop: whatever the halt, the synthesis tail follows
      if (state.haltReason) return 'expand-evidence';
      // clarifyPending is only non-null when the run opted into clarify (options.clarify)
      // AND the assess opinion asked one — otherwise assess degrades to the refine path.
      if (state.clarifyPending) return 'clarify';
      // assess "more" always routes through refine (design §3), which owns the round's
      // rewritten queries; no pending queries means the material is ready for synthesis.
      if (state.nextQueries.length) return 'refine';
      return 'expand-evidence';
    case 'clarify':
      return 'assess';
    case 'refine':
      // a halt here (e.g. budget spent on the rewrite) skips straight to the tail
      if (state.haltReason) return 'expand-evidence';
      return 'retrieve';
    case 'expand-evidence':
      return 'synthesize';
    case 'synthesize':
      return 'verify';
    case 'verify':
      // verifyNode signals "rework" by returning empty answer + consumed rework credit
      return state.reworkUsed > 0 && !state.answer ? 'synthesize' : 'finalize';
    case 'finalize':
      return 'END';
    default:
      return 'END';
  }
}
