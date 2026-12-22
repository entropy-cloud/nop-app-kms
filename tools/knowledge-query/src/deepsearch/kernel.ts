// src/deepsearch/kernel.ts — shared kernel plumbing for the deepsearch nodes: types,
// the LLM call wrapper (contract retry + LLM gate + replay journal) and budget helpers.
// Split from nodes.ts to keep both under the 700-line gate; nodes.ts remains the public
// import surface (re-exports everything the engines need).

import { createHash } from 'node:crypto';
import { ContractError, correctiveFeedback } from './contracts.ts';
import type { DeepsearchState, DeepsearchStats, HaltReason, StatePartial } from './state.ts';
import type { LlmClient } from './llm.ts';
import type { NopCodeResolver } from '../code-anchor.ts';

export type NodeName =
  | 'understand'
  | 'plan'
  | 'retrieve'
  | 'cross-code-graph'
  | 'assess'
  | 'refine'
  | 'clarify'
  | 'expand-evidence'
  | 'synthesize'
  | 'verify'
  | 'finalize';

export interface KernelDeps {
  store: any;
  embedder: any;
  config: any;
  llm: LlmClient | null;
  vectors?: Map<number, Float32Array> | null;
  // WI6 cross-code-graph: minimal read surface over stored knowledge objects. Absent =>
  // the node deterministically skips (no objects to anchor); never fabricated.
  objectStore?: { get(id: string): any } | null;
  // WI6: injected ONLY at the NopCodeResolver seam boundary (tests today, the real
  // nop-code GraphQL client when nop-entropy WI10 lands). null/absent = degraded
  // absent fingerprint mode — never a fake success.
  codeAnchorResolver?: NopCodeResolver | null;
  signal?: AbortSignal;
  log?: (...m: string[]) => void;
  emit?: (event: string, payload: Record<string, unknown>) => void;
  options?: { max_rounds?: number; clarify?: boolean };
  // global in-flight LLM semaphore (WI-DS4), acquired per single call
  llmGate?: {
    acquire(opts: { signal?: AbortSignal; timeoutMs?: number }): Promise<boolean>;
    release(): void;
  };
  // replay journal (WI-DS5): records every call under (node, round, callIndex,
  // promptSha256); replay mode returns logged responses instead of re-calling
  llmJournal?: LlmJournal;
}

export interface LlmJournalRecord {
  node: string;
  round: number;
  callIndex: number;
  promptSha256: string;
  status: 'ok' | 'error' | 'in-flight-unknown';
  response: string | null;
  error: string | null;
  startedAt: number;
  endedAt: number;
}

export interface LlmJournal {
  mode: 'record' | 'replay';
  nextIndex(node: string, round: number): number;
  lookup(
    node: string,
    round: number,
    callIndex: number,
  ): { promptSha256: string; status: string; response: string | null } | null;
  record(rec: LlmJournalRecord): void;
}

export type NodePartial = StatePartial;

export function maxRounds(deps: KernelDeps): number {
  const requested = Number(deps.options?.max_rounds);
  const configured = Number(deps.config.deepsearch.budget['max-rounds']) || 3;
  return Number.isInteger(requested) && requested >= 1
    ? Math.min(requested, configured)
    : configured;
}

export function deadlineOf(state: DeepsearchState, deps: KernelDeps): number {
  return state.stats.startedAt + Number(deps.config.deepsearch.budget['wall-clock-ms'] || 120000);
}

// Pre-call guard shared by every node: cancelled beats budget beats expiry.
export function expiryHalt(state: DeepsearchState, deps: KernelDeps): HaltReason {
  if (deps.signal?.aborted) return 'cancelled';
  if (Date.now() > deadlineOf(state, deps)) return 'budget';
  return null;
}

export function budgetLeft(state: DeepsearchState, deps: KernelDeps): boolean {
  return state.stats.llmCalls < Number(deps.config.deepsearch.budget['max-llm-calls']);
}

export function clarifyAllowed(deps: KernelDeps): boolean {
  return Boolean(deps.options?.clarify);
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// One LLM call with its contract: parse -> (ContractError) -> ONE corrective retry.
// stats is the node's LOCAL counter draft; the caller folds it back via the partial.
// The global in-flight LLM gate (WI-DS4) is acquired per SINGLE call with the job's
// remaining wall clock as the timeout — a gate timeout reports 'gate', which callers
// turn into a budget-style stop (return what we have, never a 500; design §6).
export type LlmCallFailure = 'budget' | 'gate' | 'contract' | 'journal-unknown';

export async function callLlm<T>(
  stats: DeepsearchStats,
  deps: KernelDeps,
  llm: LlmClient,
  nodeName: string,
  round: number,
  messages: { role: string; content: string }[],
  parse: (raw: string) => T,
  opts: { graceMs?: number } = {},
): Promise<{ ok: true; value: T } | { ok: false; why: LlmCallFailure }> {
  const budget = deps.config.deepsearch.budget;
  const thread = [...messages];
  for (let attempt = 0; attempt < 2; attempt++) {
    if (stats.llmCalls >= Number(budget['max-llm-calls'])) return { ok: false, why: 'budget' };
    const callIndex = deps.llmJournal ? deps.llmJournal.nextIndex(nodeName, round) : 0;
    const promptSha256 = sha256Hex(thread.map((m) => m.content).join('\u0000'));
    if (deps.llmJournal?.mode === 'replay') {
      const hit = deps.llmJournal.lookup(nodeName, round, callIndex);
      if (hit && hit.status === 'in-flight-unknown') {
        // a call whose fate could not be observed (remote + timeout) is never resent
        return { ok: false, why: 'journal-unknown' };
      }
      if (hit && hit.status === 'ok') {
        // replay hit: the logged response IS the call, at zero cost (design §8)
        stats.llmCalls += 1;
        try {
          return { ok: true, value: parse(hit.response ?? '') };
        } catch (e) {
          if (!(e instanceof ContractError)) throw e;
          return { ok: false, why: 'contract' };
        }
      }
    }
    if (deps.llmGate) {
      const deadline = stats.startedAt + Number(budget['wall-clock-ms'] || 120000);
      const got = await deps.llmGate.acquire({
        signal: deps.signal,
        timeoutMs: Math.max(1, deadline - Date.now()),
      });
      if (!got) return { ok: false, why: 'gate' };
    }
    // wall-clock envelope (deployment design section 2.4): a dispatched call may not run
    // unbounded past the request budget — the per-call timeout is capped at remaining
    // budget plus a grace. Synthesis passes a larger grace: it is the payoff call that
    // turns already-collected evidence into an answer (design section 9), so a budget
    // stop must not throw the whole run's work away. An abort by OUR cap is a budget
    // stop (soft), never an error.
    const deadline = stats.startedAt + Number(budget['wall-clock-ms'] || 120000);
    const budgetCapMs = deadline - Date.now() + (opts.graceMs ?? 5_000);
    if (budgetCapMs <= 0) {
      deps.llmGate?.release();
      return { ok: false, why: 'budget' };
    }
    const providerTimeout = llm.timeoutMs || Number(budget['wall-clock-ms'] || 120000);
    const callTimeoutMs = Math.min(providerTimeout, budgetCapMs);
    const budgetCapped = callTimeoutMs < providerTimeout;
    let out;
    const startedAt = Date.now();
    try {
      out = await llm.complete(thread, {
        signal: deps.signal,
        maxTokens: Number(budget['max-output-chars']),
        timeoutMs: callTimeoutMs,
      });
    } catch (e) {
      deps.llmGate?.release();
      if (budgetCapped && (e as { kind?: string }).kind === 'timeout') {
        // our envelope cut the call: soft budget stop (design section 9 — never a 500)
        if (deps.llmJournal) {
          deps.llmJournal.record({
            node: nodeName,
            round,
            callIndex,
            promptSha256,
            status: 'error',
            response: null,
            error: 'budget envelope cut the call',
            startedAt,
            endedAt: Date.now(),
          });
        }
        return { ok: false, why: 'budget' };
      }
      if (deps.llmJournal) {
        // remote + timeout: the request MAY have been accepted — record the ambiguity so
        // replay never resends it (design §8 in-flight-unknown)
        const remote = Boolean(deps.config.deepsearch.provider?.['allow-remote-endpoint']);
        const timedOut = (e as { kind?: string }).kind === 'timeout';
        deps.llmJournal.record({
          node: nodeName,
          round,
          callIndex,
          promptSha256,
          status: remote && timedOut ? 'in-flight-unknown' : 'error',
          response: null,
          error: String((e as Error).message || e).slice(0, 300),
          startedAt,
          endedAt: Date.now(),
        });
      }
      throw e;
    }
    deps.llmGate?.release();
    deps.llmJournal?.record({
      node: nodeName,
      round,
      callIndex,
      promptSha256,
      status: 'ok',
      response: out.text,
      error: null,
      startedAt,
      endedAt: Date.now(),
    });
    stats.llmCalls += 1;
    stats.inputChars += out.promptChars;
    stats.outputChars += out.outputChars;
    try {
      return { ok: true, value: parse(out.text) };
    } catch (e) {
      if (!(e instanceof ContractError)) throw e;
      deps.emit?.('flags', {
        kind: 'contract-retry',
        detail: e.violations.join('; ').slice(0, 300),
      });
      if (attempt === 0) {
        thread.push({ role: 'assistant', content: out.text.slice(0, 2000) });
        thread.push({ role: 'user', content: correctiveFeedback(e.violations) });
        continue;
      }
      return { ok: false, why: 'contract' };
    }
  }
  return { ok: false, why: 'contract' };
}
