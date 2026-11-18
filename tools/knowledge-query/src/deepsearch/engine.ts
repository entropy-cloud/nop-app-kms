// src/deepsearch/engine.ts — engine dispatch (design §0: langgraph 为主，sequential 为退化实现).
// Both engines consume the same kernel; the response names the engine that actually ran
// so a configured-but-unavailable langgraph is never misreported.

import { runSequential, type DeepsearchInput } from './sequential.ts';
import { runLanggraph } from './graph.ts';
import type { DeepsearchState } from './state.ts';
import type { KernelDeps } from './nodes.ts';

export type EngineName = 'langgraph' | 'sequential';

export async function runDeepsearch(
  input: DeepsearchInput,
  deps: KernelDeps,
): Promise<{ state: DeepsearchState; engine: EngineName }> {
  const configured: string = deps.config.deepsearch.engine || 'sequential';
  if (configured === 'langgraph') {
    try {
      return { state: await runLanggraph(input, deps), engine: 'langgraph' };
    } catch (e) {
      // langgraph is wiring, not logic: any wiring-level failure falls back to the
      // dependency-free scheduler instead of failing the request (design risk table).
      deps.log?.(
        `deepsearch: langgraph engine failed (${(e as Error).message}); falling back to sequential`,
      );
      const state = await runSequential(input, deps);
      state.flags.push({
        kind: 'engine-fallback',
        detail: `langgraph: ${(e as Error).message.slice(0, 160)}`,
      });
      return { state, engine: 'sequential' };
    }
  }
  return { state: await runSequential(input, deps), engine: 'sequential' };
}
