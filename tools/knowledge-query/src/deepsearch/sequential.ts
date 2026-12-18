// src/deepsearch/sequential.ts — the sequential engine: a dependency-free scheduler over
// the shared kernel (src/deepsearch/nodes.ts). It is the fallback engine
// (`deepsearch.engine: sequential`) and the reference implementation the langgraph engine
// must reproduce state-for-state (tests/deepsearch-graph.test.ts pins the equivalence).
//
// The loop applies each node's partial through the SAME applyPartial reducers the
// langgraph Annotation.Root uses, and routes through the SAME routeAfter function, so the
// only difference from the langgraph engine is who drives the while-loop.

import { initialState, applyPartial, type DeepsearchState } from './state.ts';
import {
  finalizeNode,
  maxRounds,
  routeAfter,
  runNode,
  type KernelDeps,
  type NodeName,
} from './nodes.ts';

export interface DeepsearchInput {
  question: string;
  filter?: unknown;
  options?: { max_rounds?: number; clarify?: boolean };
  // preset dial (deployment design §2.4): materialized into deps.config by the service
  // layer (withDeepsearchPreset) before the engine ever sees it; carried here only so
  // the job surface can persist and re-apply it on resume
  preset?: 'quick' | 'standard' | 'deep' | null;
}

// langgraph's recursionLimit counts supersteps; this loop counts node executions. The
// budget is sized the same way (rounds x nodes-per-round + slack) and is the last hard
// stop against a routing bug.
export function recursionLimit(deps: KernelDeps): number {
  const configured = Number(deps.config.deepsearch.graph?.['recursion-limit']) || 40;
  // WI6: rounds carry one more node (cross-code-graph after retrieve) — sized 6/round.
  const derived = maxRounds(deps) * 6 + 10;
  return Math.max(8, Math.min(configured, derived + 10));
}

export async function runSequential(
  input: DeepsearchInput,
  deps: KernelDeps,
): Promise<DeepsearchState> {
  const log = deps.log || (() => {});
  const state = initialState(input.question, input.filter ?? null);
  deps.emit?.('started', {
    question: state.question,
    aspects: [],
    budget: deps.config.deepsearch.budget,
  });

  let node: NodeName | 'END' = 'understand';
  const limit = recursionLimit(deps);
  let steps = 0;
  while (node !== 'END') {
    if (steps++ >= limit) {
      // last hard stop against a routing bug: finalize with an explicit error
      applyPartial(state, { haltReason: 'error', reason: 'recursion limit exceeded' });
      applyPartial(state, finalizeNode(state, deps));
      break;
    }
    const partial = await runNode(node, state, deps);
    applyPartial(state, partial);
    deps.emit?.('node', { node, round: state.round, ms: 0 });
    node = routeAfter(state, node);
  }
  log(
    `deepsearch: sequential done (${state.evidence.length} evidence, stop=${state.stats.stopReason})`,
  );
  deps.emit?.('done', { stopReason: state.stats.stopReason, stats: state.stats });
  return state;
}
