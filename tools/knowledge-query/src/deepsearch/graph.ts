// src/deepsearch/graph.ts — the langgraph engine (design §0/§3): the shared kernel wired
// into a StateGraph. The reducers are the SAME functions the sequential engine folds with
// applyPartial, and routing goes through the SAME routeAfter — langgraph contributes the
// wiring (supersteps, checkpointer, interrupt support for WI-DS5), never the logic.
//
// Routing: every node returns its partial; the conditional-edge router receives the
// POST-fold state (langgraph applied the reducers) and calls routeAfter — the same
// fold-then-route order the sequential loop uses.
//
// Checkpointer: MemorySaver re-exported from the langgraph main package (process-local).
// It is what `interrupt()` + `Command({resume})` require at compile time (design §8);
// process restarts are handled by the job DB replay, not by this saver.
//
// Fan-out note (design §0/§6): retrieve issues its queries sequentially inside a SINGLE
// node, so langgraph's per-superstep maxConcurrency never sees them — the global
// in-flight LLM semaphore (WI-DS4) is the real cap. graph.max-concurrency stays a guard
// for a future Send-based rewrite.

// WI-E2: @langchain/langgraph is an OPTIONAL enhancement dependency (S0 zero-heavy-deps).
// It loads lazily and is only required when the langgraph ENGINE is actually used; a
// missing module surfaces as an engine-fallback to the dependency-free sequential
// scheduler (engine.ts), so search-only deployments boot without it.
let langgraphMod: any = null;
export async function preloadLanggraph(): Promise<boolean> {
  if (langgraphMod) return true;
  try {
    langgraphMod = await import('@langchain/langgraph');
    return true;
  } catch {
    return false;
  }
}
function lg(): any {
  if (!langgraphMod) {
    throw new Error(
      '@langchain/langgraph not available (optional dep) - deepsearch falls back to sequential',
    );
  }
  return langgraphMod;
}
import { routeAfter, runNode, type KernelDeps, type NodeName } from './nodes.ts';
import {
  dedupAppendEvidence,
  initialState,
  mergeCandidates,
  type CandidateInfo,
  type DeepsearchState,
  type Evidence,
} from './state.ts';
import type { DeepsearchInput } from './sequential.ts';
import { recursionLimit } from './sequential.ts';

const appendList = <T>(existing: T[], incoming: T[] | undefined) =>
  incoming && incoming.length ? [...existing, ...incoming] : existing;
const replaceList = <T>(existing: T[], incoming: T[] | undefined) =>
  incoming === undefined ? existing : incoming;
const replaceScalar = <T>(existing: T, incoming: T | undefined) =>
  incoming === undefined ? existing : incoming;

let DSStateCache: any = null;
function dsState(): any {
  if (!DSStateCache) {
    const { Annotation } = lg();
    DSStateCache = Annotation.Root({
      question: Annotation({ reducer: replaceScalar, default: () => '' }),
      filter: Annotation({ reducer: replaceScalar, default: () => null }),
      aspects: Annotation({ reducer: replaceList, default: () => [] }),
      round: Annotation({ reducer: replaceScalar, default: () => 0 }),
      queries: Annotation({ reducer: appendList, default: () => [] }),
      candidates: Annotation({
        reducer: (a: Map<number, CandidateInfo>, b?: Map<number, CandidateInfo>) =>
          mergeCandidates(a, b),
        default: () => new Map(),
      }),
      evidence: Annotation({
        reducer: (a: Evidence[], b?: Omit<Evidence, 'n'>[]) => dedupAppendEvidence(a, b),
        default: () => [],
      }),
      openQuestions: Annotation({ reducer: appendList, default: () => [] }),
      clarifications: Annotation({
        reducer: replaceList,
        default: () => [],
      }),
      answer: Annotation({ reducer: replaceScalar, default: () => null }),
      citations: Annotation({ reducer: replaceList, default: () => [] }),
      unsupported: Annotation({ reducer: replaceList, default: () => [] }),
      stats: Annotation({
        reducer: (a: any, b?: any) => (b === undefined ? a : { ...a, ...b }),
        default: () => initialState('', null).stats,
      }),
      flags: Annotation({ reducer: appendList, default: () => [] }),
      degraded: Annotation({ reducer: appendList, default: () => [] }),
      reason: Annotation({ reducer: replaceScalar, default: () => null }),
      nextQueries: Annotation({
        reducer: replaceList,
        default: () => [],
      }),
      haltReason: Annotation({
        reducer: replaceScalar,
        default: () => null,
      }),
      reworkUsed: Annotation({ reducer: replaceScalar, default: () => 0 }),
      zeroRounds: Annotation({ reducer: replaceScalar, default: () => 0 }),
      roundAdded: Annotation({ reducer: replaceScalar, default: () => 0 }),
      clarifyPending: Annotation({ reducer: replaceScalar, default: () => null }),
      normalizedQuestion: Annotation({ reducer: replaceScalar, default: () => null }),
      understoodTerms: Annotation({
        reducer: replaceList,
        default: () => [],
      }),
      codeGraphGaps: Annotation({ reducer: appendList, default: () => [] }),
    });
  }
  return DSStateCache;
}

// langgraph-compiled state shape at runtime; the annotation is built lazily (WI-E2)
export type LanggraphState = any;

export function buildDeepsearchGraph(deps: KernelDeps) {
  const { END, interrupt, MemorySaver, START, StateGraph } = lg();
  const node = (name: NodeName) => async (state: LanggraphState) => {
    if (name === 'clarify') {
      // The clarify node is a langgraph interrupt (design §3): the graph suspends here,
      // the job flips to status 'clarify', and POST .../resume continues THIS thread via
      // Command({resume}). Requires the compile-time checkpointer (MemorySaver).
      const question = state.openQuestions[0] || 'clarification needed';
      const answer = interrupt({ question });
      return {
        openQuestions: [],
        clarifyPending: null,
        clarifications: state.clarifications.map((c: any) =>
          c.answered === null ? { ...c, answered: String(answer).slice(0, 500) } : c,
        ),
      };
    }
    return runNode(name, state, deps);
  };
  // Conditional-edge router: receives the post-fold state, routes with the shared
  // routeAfter; END maps through the router return value.
  const route = (after: NodeName) => (state: LanggraphState) => {
    const next = routeAfter(state, after);
    return next === 'END' ? END : next;
  };

  return new StateGraph(dsState())
    .addNode('understand', node('understand'))
    .addNode('plan', node('plan'))
    .addNode('retrieve', node('retrieve'))
    .addNode('cross-code-graph', node('cross-code-graph'))
    .addNode('assess', node('assess'))
    .addNode('refine', node('refine'))
    .addNode('clarify', node('clarify'))
    .addNode('expand-evidence', node('expand-evidence'))
    .addNode('synthesize', node('synthesize'))
    .addNode('verify', node('verify'))
    .addNode('finalize', node('finalize'))
    .addEdge(START, 'understand')
    .addConditionalEdges('understand', route('understand'), { plan: 'plan', finalize: 'finalize' })
    .addConditionalEdges('plan', route('plan'), { retrieve: 'retrieve', finalize: 'finalize' })
    .addConditionalEdges('retrieve', route('retrieve'), {
      'cross-code-graph': 'cross-code-graph',
      finalize: 'finalize',
    })
    .addConditionalEdges('cross-code-graph', route('cross-code-graph'), {
      assess: 'assess',
      finalize: 'finalize',
    })
    .addConditionalEdges('assess', route('assess'), {
      clarify: 'clarify',
      refine: 'refine',
      'expand-evidence': 'expand-evidence',
      finalize: 'finalize',
    })
    .addConditionalEdges('clarify', route('clarify'), { assess: 'assess', finalize: 'finalize' })
    .addConditionalEdges('refine', route('refine'), {
      retrieve: 'retrieve',
      'expand-evidence': 'expand-evidence',
      finalize: 'finalize',
    })
    .addConditionalEdges('expand-evidence', route('expand-evidence'), {
      synthesize: 'synthesize',
      finalize: 'finalize',
    })
    .addConditionalEdges('synthesize', route('synthesize'), {
      verify: 'verify',
      finalize: 'finalize',
    })
    .addConditionalEdges('verify', route('verify'), {
      synthesize: 'synthesize',
      finalize: 'finalize',
    })
    .addEdge('finalize', END)
    .compile({ checkpointer: new MemorySaver() });
}

export interface LanggraphRun {
  done: Promise<DeepsearchState & { __interrupt__?: unknown }>;
  threadId: string;
  // continues the suspended thread after interrupt() — clarify resume (WI-DS5)
  resume(answer: string): Promise<DeepsearchState & { __interrupt__?: unknown }>;
}

// The run HANDLE is what makes clarify resumable: the compiled graph owns the
// MemorySaver, so the same instance + thread_id must serve the resume call. JobManager
// holds the handle for the process lifetime; after a restart the thread is gone (the
// job becomes 'interrupted' and resume replays from START instead).
export function startLanggraphRun(input: DeepsearchInput, deps: KernelDeps): LanggraphRun {
  const { Command } = lg();
  const log = deps.log || (() => {});
  const graph = buildDeepsearchGraph(deps);
  const start = initialState(input.question, input.filter ?? null);
  deps.emit?.('started', {
    question: start.question,
    aspects: [],
    budget: deps.config.deepsearch.budget,
  });
  const threadId = `ds-${start.stats.startedAt}-${Math.random().toString(36).slice(2, 8)}`;
  const config = {
    recursionLimit: recursionLimit(deps),
    configurable: { thread_id: threadId },
  };
  const done = graph.invoke(start, config).then((out: any) => {
    const final = { ...start, ...(out as Record<string, unknown>) } as DeepsearchState & {
      __interrupt__?: unknown;
    };
    log(
      `deepsearch: langgraph done (${final.evidence.length} evidence, stop=${final.stats.stopReason})`,
    );
    deps.emit?.('done', { stopReason: final.stats.stopReason, stats: final.stats });
    return final;
  }) as LanggraphRun['done'];
  return {
    done,
    threadId,
    resume: async (answer: string) => {
      const out = await graph.invoke(new Command({ resume: answer }), config);
      const final = { ...start, ...(out as Record<string, unknown>) } as DeepsearchState & {
        __interrupt__?: unknown;
      };
      deps.emit?.('done', { stopReason: final.stats.stopReason, stats: final.stats });
      return final;
    },
  };
}

export async function runLanggraph(
  input: DeepsearchInput,
  deps: KernelDeps,
): Promise<DeepsearchState> {
  const run = startLanggraphRun(input, deps);
  return run.done;
}
