// src/deepsearch/state.ts — the deepsearch run state (design §3).
//
// One shape serves both engines: the sequential engine folds node partials step by step
// with applyPartial, the langgraph engine folds them through the SAME reducer functions
// wired into Annotation.Root (WI-DS3). Reducer semantics (design §3):
//   - candidates: MERGE by chunkId (refine rounds never lose earlier hits)
//   - evidence:   APPEND deduped by (chunkId, textHash) — interrupt re-entry must not
//                 duplicate entries
//   - lists:      append; scalars: replace

export interface Evidence {
  n: number; // stable citation number, 1-based, assigned at append time
  chunkId: number;
  doc: string;
  chapter: string;
  ord: number;
  kind: string;
  title: string;
  pages: number[];
  textHash: string;
  snippet: string;
  fullText: string;
  // the query that pulled this entry in (provenance for program-side aspect coverage)
  via?: string;
}

export interface Citation {
  n: number;
  claim: string;
  quote: string | null;
  // filled by the deterministic verify node; absent before verification runs
  verdict?:
    'supported' | 'no-such-evidence' | 'untraceable-number' | 'quote-mismatch' | 'page-mismatch';
}

export interface Aspect {
  id: string;
  text: string;
  covered: boolean;
  evidenceN: number[];
}

export interface QueryRecord {
  q: string;
  lang: 'zh' | 'en' | 'other';
  hitCount: number;
  aspect?: string; // set for plan/refine queries, absent for the raw question pass
}

export interface Flag {
  kind: string; // 'suspicious-evidence' | 'plan-failed' | 'contract-retry' | ...
  detail: string;
}

export type StopReason =
  | 'complete'
  | 'enough'
  | 'converged'
  | 'max-rounds'
  | 'budget'
  | 'unanswerable'
  | 'error'
  | 'cancelled';

export interface DeepsearchStats {
  llmCalls: number;
  inputChars: number;
  outputChars: number;
  round: number;
  startedAt: number;
  stopReason: StopReason;
}

export interface CandidateInfo {
  doc: string;
  chapter: string;
  ord: number;
  kind: string;
  score: number;
  channels: Record<string, unknown>;
}

export type HaltReason = StopReason | null;

export interface DeepsearchState {
  question: string;
  filter: unknown;
  aspects: Aspect[];
  round: number;
  queries: QueryRecord[];
  candidates: Map<number, CandidateInfo>;
  evidence: Evidence[];
  openQuestions: string[];
  clarifications: { asked: string; answered: string | null }[];
  answer: string | null;
  citations: Citation[];
  unsupported: Citation[];
  stats: DeepsearchStats;
  flags: Flag[];
  degraded: string[]; // e.g. ['plan-failed', 'budget', 'llm-unavailable', 'partial-citations']
  reason: string | null;
  // ---- WI-DS3 graph machinery (replace reducers) ----
  // pending queries produced by plan/refine, consumed by the next retrieve
  nextQueries: { aspect: string; q: string }[];
  // non-null once a termination criterion fires; every engine routes to finalize
  haltReason: HaltReason;
  // verify->synthesize repair loops consumed
  reworkUsed: number;
  // consecutive rounds that added zero evidence (unanswerable fires at 2)
  zeroRounds: number;
  // non-null while an assess clarification awaits the clarify node (REPLACE semantics:
  // append-only channels cannot be cleared, and the clarify route must be clearable)
  clarifyPending: string | null;
  // per-round new-evidence count, used by the enough/converged criteria
  roundAdded: number;
  // ---- WI-DM7 domain layer ----
  // glossary-normalized question (identity when no term hit; null = glossary unavailable)
  normalizedQuestion: string | null;
  // glossary term hits from the understand node (C.1 shape)
  understoodTerms: { surface: string; canonical: string; kind: string }[];
  // ---- WI6 cross-code-graph ----
  // code-graph gaps surfaced by the cross-code-graph node, carried VERBATIM (design §3:
  // gaps are never swallowed, never summarized away)
  codeGraphGaps: { ref: string; reason: string }[];
}

export function initialState(
  question: string,
  filter: unknown,
  { startedAt = Date.now() }: { startedAt?: number } = {},
): DeepsearchState {
  return {
    question,
    filter,
    aspects: [],
    round: 0,
    queries: [],
    candidates: new Map(),
    evidence: [],
    openQuestions: [],
    clarifications: [],
    answer: null,
    citations: [],
    unsupported: [],
    stats: {
      llmCalls: 0,
      inputChars: 0,
      outputChars: 0,
      round: 0,
      startedAt,
      stopReason: 'complete',
    },
    flags: [],
    degraded: [],
    reason: null,
    nextQueries: [],
    haltReason: null,
    reworkUsed: 0,
    zeroRounds: 0,
    roundAdded: 0,
    clarifyPending: null,
    normalizedQuestion: null,
    understoodTerms: [],
    codeGraphGaps: [],
  };
}

// ---- shared reducers (wired into langgraph Annotation.Root AND applyPartial) ----

export function mergeCandidates(
  existing: Map<number, CandidateInfo>,
  incoming: Map<number, CandidateInfo> | undefined,
): Map<number, CandidateInfo> {
  if (!incoming) return existing;
  const merged = new Map(existing);
  for (const [id, info] of incoming) if (!merged.has(id)) merged.set(id, info);
  return merged;
}

export function dedupAppendEvidence(
  existing: Evidence[],
  incoming: Omit<Evidence, 'n'>[] | undefined,
): Evidence[] {
  if (!incoming || !incoming.length) return existing;
  const out = [...existing];
  let nextN = existing.length + 1;
  for (const e of incoming) {
    if (out.some((x) => x.chunkId === e.chunkId && x.textHash === e.textHash)) continue;
    out.push({ ...e, n: nextN });
    nextN += 1;
  }
  return out;
}

// Program-side aspect coverage (design §11: coverage is computed, never claimed). An
// aspect is covered when (a) ledger evidence is attributable to its queries, or (b) at
// least one of its queries hit — two aspects often retrieve the SAME chunk, and dedup
// keeps only the first owner, so hit counts remain the honest secondary signal. The
// single-aspect degenerate plan keeps the aspectless question pass linked.
export function aspectsCoverage(state: DeepsearchState): Aspect[] {
  const aspectOf = new Map(
    state.queries.map((q) => [
      q.q,
      q.aspect ?? (state.aspects.length === 1 ? state.aspects[0].id : undefined),
    ]),
  );
  return state.aspects.map((a) => {
    const evidenceN = state.evidence
      .filter((e) => {
        const owner = aspectOf.get(e.via ?? '');
        return owner === a.id || (owner !== undefined && state.aspects.length === 1);
      })
      .map((e) => e.n);
    const queryHit = state.queries.some((q) => {
      const owner = q.aspect ?? (state.aspects.length === 1 ? state.aspects[0].id : undefined);
      return owner === a.id && q.hitCount > 0;
    });
    return { ...a, evidenceN, covered: evidenceN.length > 0 || queryHit };
  });
}

// A partial BEFORE folding: evidence entries are numbered by the reducer, so they travel
// as Omit<Evidence,'n'>. Both engines fold through this one type.
export type StatePartial = Partial<Omit<DeepsearchState, 'evidence' | 'candidates'>> & {
  evidence?: Omit<Evidence, 'n'>[];
  candidates?: Map<number, CandidateInfo>;
};

// Folding semantics shared by both engines. Field-by-field: lists append, Maps merge,
// scalars replace. `evidence` renumbers on fold — callers must read n AFTER applyPartial.
export function applyPartial(state: DeepsearchState, partial: StatePartial): DeepsearchState {
  if (partial.candidates) state.candidates = mergeCandidates(state.candidates, partial.candidates);
  if (partial.evidence) state.evidence = dedupAppendEvidence(state.evidence, partial.evidence);
  if (partial.queries) state.queries.push(...partial.queries);
  if (partial.flags) state.flags.push(...partial.flags);
  if (partial.openQuestions) state.openQuestions.push(...partial.openQuestions);
  if (partial.degraded) state.degraded.push(...partial.degraded);
  if (partial.aspects) state.aspects = partial.aspects;
  if (partial.citations) state.citations = partial.citations;
  if (partial.unsupported) state.unsupported = partial.unsupported;
  if (partial.clarifications) state.clarifications = partial.clarifications;
  if (partial.nextQueries) state.nextQueries = partial.nextQueries;
  if (partial.question !== undefined) state.question = partial.question;
  if (partial.filter !== undefined) state.filter = partial.filter;
  if (partial.round !== undefined) state.round = partial.round;
  if (partial.answer !== undefined) state.answer = partial.answer;
  if (partial.reason !== undefined) state.reason = partial.reason;
  if (partial.haltReason !== undefined) state.haltReason = partial.haltReason;
  if (partial.reworkUsed !== undefined) state.reworkUsed = partial.reworkUsed;
  if (partial.clarifyPending !== undefined) state.clarifyPending = partial.clarifyPending;
  if (partial.zeroRounds !== undefined) state.zeroRounds = partial.zeroRounds;
  if (partial.normalizedQuestion !== undefined)
    state.normalizedQuestion = partial.normalizedQuestion;
  if (partial.understoodTerms !== undefined) state.understoodTerms = partial.understoodTerms;
  if (partial.roundAdded !== undefined) state.roundAdded = partial.roundAdded;
  if (partial.codeGraphGaps) state.codeGraphGaps.push(...partial.codeGraphGaps);
  if (partial.stats) state.stats = { ...state.stats, ...partial.stats };
  return state;
}

// WI-D1 (improvement design §5): deterministic coverage gaps over the program-side
// aspect coverage. Empty -> the field is omitted; unsupported/unanswerable verdicts list
// EVERY aspect (an unbacked answer has no covered sub-questions). Zero LLM.
export function coverageGaps(state: DeepsearchState): {
  id: string;
  text: string;
  reason: string;
}[] {
  const stop = state.stats.stopReason;
  const unsupported = stop === 'unanswerable' || state.unsupported.length > 0;
  const cov = aspectsCoverage(state);
  const list = unsupported ? cov : cov.filter((a) => !a.covered);
  if (!list.length) return [];
  return list.map((a) => ({
    id: a.id,
    text: a.text,
    reason: unsupported
      ? 'no admissible evidence backs this sub-question (verdict: unsupported)'
      : 'no ledger evidence attributable to this sub-question after the final round',
  }));
}

// Plain-JSON projection of the state for HTTP responses / job records. Maps and internal
// full texts stay out: responses carry snippets, the evidence ledger lives in decisions/.
export function stateProjection(state: DeepsearchState, coverageLedger = true) {
  const gaps = coverageLedger ? coverageGaps(state) : [];
  return {
    question: state.question,
    aspects: state.aspects.map((a) => ({ id: a.id, text: a.text, covered: a.covered })),
    ...(gaps.length ? { coverage_gaps: gaps } : {}),
    round: state.round,
    queries: state.queries,
    evidence: state.evidence.map((e) => ({
      n: e.n,
      doc: e.doc,
      chapter: e.chapter,
      pages: e.pages,
      title: e.title,
    })),
    answer: state.answer,
    citations: state.citations,
    unsupported: state.unsupported,
    ...(state.codeGraphGaps.length ? { code_graph_gaps: state.codeGraphGaps } : {}),
    stats: state.stats,
    flags: state.flags,
    degraded: state.degraded,
    reason: state.reason,
  };
}
