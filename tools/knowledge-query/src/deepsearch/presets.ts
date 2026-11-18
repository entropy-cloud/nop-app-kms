// src/deepsearch/presets.ts — the preset dial for non-agentic clients (deployment design
// §2.4, decision ledger #3). A preset is a service-side budget: quick/standard/deep map to
// (max-rounds, max-llm-calls, wall-clock-ms). Explicit request options override the preset
// field by field. The materialization clones the config's budget block per request — the
// engine's budget reads (deps.config.deepsearch.budget.*) stay untouched.

export type DeepsearchPreset = 'quick' | 'standard' | 'deep';

export const PRESETS: Record<
  DeepsearchPreset,
  { 'max-rounds': number; 'max-llm-calls': number; 'wall-clock-ms': number }
> = {
  quick: { 'max-rounds': 1, 'max-llm-calls': 4, 'wall-clock-ms': 30_000 },
  standard: { 'max-rounds': 2, 'max-llm-calls': 8, 'wall-clock-ms': 120_000 },
  deep: { 'max-rounds': 3, 'max-llm-calls': 12, 'wall-clock-ms': 300_000 },
};

export function isPreset(value: unknown): value is DeepsearchPreset {
  return typeof value === 'string' && value in PRESETS;
}

export interface DeepsearchRequestOptions {
  max_rounds?: number;
  max_llm_calls?: number;
  wall_clock_ms?: number;
  clarify?: boolean;
}

// Per-request budget: preset first, explicit options on top. Returns a CLONE — mutating
// the shared config would leak one request's dial into every later one.
export function withDeepsearchPreset(
  config: any,
  preset: DeepsearchPreset | null,
  options: DeepsearchRequestOptions | null,
): any {
  const budget: Record<string, number> = { ...config.deepsearch.budget };
  if (preset) Object.assign(budget, PRESETS[preset]);
  if (options?.max_rounds !== undefined) budget['max-rounds'] = options.max_rounds;
  if (options?.max_llm_calls !== undefined) budget['max-llm-calls'] = options.max_llm_calls;
  if (options?.wall_clock_ms !== undefined) budget['wall-clock-ms'] = options.wall_clock_ms;
  return {
    ...config,
    deepsearch: { ...config.deepsearch, budget },
  };
}
