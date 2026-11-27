// src/deepsearch/llm.ts — OpenAI-compatible chat client for the deepsearch layer
// (deepsearch design §0 provider + §4 guardrail 3 + §10.2 redaction contract).
//
// Deliberately NOT @langchain core chat models: the client is a thin fetch wrapper so
// the AbortSignal, the retry policy and the redaction boundary stay in our own code and
// the langgraph engine (WI-DS3) can consume it as a plain dependency-injected function.
//
// Retry policy (design §4.3): at most ONE transport-level retry, and only for errors
// that provably never reached the model (connection refused / DNS failure / a 5xx that
// returned no body). A timeout is NEVER retried here — §8 makes resend-after-timeout a
// caller decision (safe for the default local endpoint, forbidden for remote ones).

import { assertEgressPolicy } from './netgate.ts';
import { resolveUpstreamApiKey } from '../config.ts';

export class LlmError extends Error {
  kind: 'timeout' | 'aborted' | 'transport' | 'http' | 'shape' | 'config';
  status?: number;

  constructor(kind: LlmError['kind'], message: string, status?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

export interface LlmCompletion {
  text: string;
  ms: number;
  promptChars: number;
  outputChars: number;
}

export interface LlmClient {
  model: string;
  // the configured provider timeout; the kernel caps it further per call with the
  // request's remaining wall-clock budget (deployment design section 2.4 envelope)
  timeoutMs: number;
  // messages: [{role: 'system'|'user'|'assistant', content: string}]
  complete(
    messages: { role: string; content: string }[],
    opts?: { signal?: AbortSignal; maxTokens?: number; temperature?: number; timeoutMs?: number },
  ): Promise<LlmCompletion>;
}

export function createLlmClient(
  config: any,
  { fetchImpl = fetch, log = () => {} }: { fetchImpl?: any; log?: (...m: string[]) => void } = {},
): LlmClient {
  // defense in depth: the egress policy is checked again per client construction, so a
  // config that reaches the client without the startup gate still cannot call out
  assertEgressPolicy(config);
  const provider = config.deepsearch.provider;
  const base = String(provider['base-url']).replace(/\/$/, '');
  const model = String(provider.model || '');
  const defaultMaxTokens = Number(provider.params?.max_tokens || 2048);
  const defaultTemperature = Number(provider.params?.temperature ?? 0.2);
  const timeoutMs = Number(provider['timeout-ms'] || 60000);
  // config value -> env -> machine token file (LAN bind of the local services); the file
  // fallback is skipped for non-local base-urls, so a remote endpoint never sees it
  const apiKey = resolveUpstreamApiKey(provider['api-key'], provider['base-url']);

  async function callOnce(
    messages: { role: string; content: string }[],
    {
      signal,
      maxTokens,
      temperature,
      timeoutMs: timeoutOverride,
    }: {
      signal?: AbortSignal;
      maxTokens?: number;
      temperature?: number;
      timeoutMs?: number;
    },
  ): Promise<LlmCompletion> {
    if (!model) throw new LlmError('config', 'deepsearch.provider.model is empty');
    const started = Date.now();
    // per-call cap: an explicit override (budget envelope) may only TIGHTEN the provider
    // timeout, never extend it
    const effectiveTimeout = Math.max(
      1000,
      Math.min(timeoutMs, Math.floor(timeoutOverride ?? timeoutMs)),
    );
    const timeoutSignal = AbortSignal.timeout(effectiveTimeout);
    const merged = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const promptChars = messages.reduce((s, m) => s + m.content.length, 0);
    let res: any;
    try {
      res = await fetchImpl(`${base}/v1/chat/completions`, {
        method: 'POST',
        redirect: 'manual', // design §10.3: any 3xx is a failure, never a silent hop
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: temperature ?? defaultTemperature,
          max_tokens: maxTokens ?? defaultMaxTokens,
          // local oMLX honours this vLLM-style kwarg; without it reasoning leaks into the
          // answer text (same contract as the ingest pipeline's generative roles)
          chat_template_kwargs: { enable_thinking: false },
        }),
        signal: merged,
      });
    } catch (e) {
      const err = e as { name?: string; message?: string };
      if (err.name === 'TimeoutError' || /timed?\s?out/i.test(String(err.message))) {
        throw new LlmError('timeout', `llm call timed out after ${effectiveTimeout} ms`);
      }
      if (signal?.aborted || err.name === 'AbortError')
        throw new LlmError('aborted', 'llm call aborted');
      throw new LlmError(
        'transport',
        `llm transport failure: ${String(err.message || e).slice(0, 200)}`,
      );
    }
    if (res.status >= 300 && res.status < 400) {
      throw new LlmError(
        'http',
        `llm endpoint returned redirect ${res.status} (blocked by policy)`,
        res.status,
      );
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new LlmError('http', `llm endpoint ${res.status}: ${body.slice(0, 200)}`, res.status);
    }
    let json: any;
    // A streaming endpoint (headers first, body as it generates) can abort MID-BODY when
    // the deadline fires: the fetch promise has already resolved with 200, so the abort
    // surfaces here. Map it back to timeout/aborted instead of misreporting a shape error.
    const rawBody = await res.text().catch((e: any) => {
      if (timeoutSignal.aborted)
        throw new LlmError('timeout', `llm call timed out after ${effectiveTimeout} ms`);
      if (signal?.aborted) throw new LlmError('aborted', 'llm call aborted');
      throw new LlmError(
        'shape',
        `llm response body unreadable: ${String(e?.message || e).slice(0, 120)}`,
      );
    });
    try {
      json = JSON.parse(rawBody);
    } catch {
      throw new LlmError('shape', `llm response is not JSON: ${rawBody.slice(0, 160)}`);
    }
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== 'string')
      throw new LlmError('shape', 'llm response missing choices[0].message.content');
    const out: LlmCompletion = {
      text,
      ms: Date.now() - started,
      promptChars,
      outputChars: text.length,
    };
    log(`llm: ${model} answered in ${out.ms} ms (${promptChars} in / ${text.length} out)`);
    return out;
  }

  async function complete(
    messages: { role: string; content: string }[],
    opts: {
      signal?: AbortSignal;
      maxTokens?: number;
      temperature?: number;
      timeoutMs?: number;
    } = {},
  ): Promise<LlmCompletion> {
    try {
      return await callOnce(messages, opts);
    } catch (e) {
      // Single retry, provably-not-accepted failures only (design §4.3): the request
      // never reached the server (transport) or the server 5xx'd WITHOUT a body, which
      // means it cannot have started generating. Everything else surfaces immediately.
      const err = e as LlmError;
      const retryable = err.kind === 'transport';
      if (!retryable) throw e;
      log(`llm: transport failure (${err.message.slice(0, 120)}), one retry`);
      return callOnce(messages, opts);
    }
  }

  return { model, timeoutMs, complete };
}

export interface LlmProbeResult {
  ok: boolean;
  reason: string | null;
  ms: number;
  model: string | null;
}

// Startup liveness probe, probeEmbedder's pattern applied to the chat endpoint: one real
// round trip through the same client (catches a wrong model id and a shape mismatch, not
// just a dead port), bounded by its own timeout so a black-holed endpoint cannot stall
// boot. enabled-but-unreachable is a STARTUP fact: endpoints 404 with this reason
// (design §9 row 1) instead of degrading per request.
export async function probeLlm(
  config: any,
  client: LlmClient | null,
  {
    timeoutMs = 10000,
    log = () => {},
  }: { timeoutMs?: number; log?: (...m: string[]) => void } = {},
): Promise<LlmProbeResult> {
  const provider = config.deepsearch.provider;
  const model = String(provider.model || '');
  if (!client || !model) {
    return {
      ok: false,
      reason: 'no model configured (deepsearch.provider.model is empty)',
      ms: 0,
      model: model || null,
    };
  }
  const started = Date.now();
  try {
    // Abort the underlying request, not just the race: embed.ts's probe comment
    // ("Aborting the request (not just racing it) is load-bearing") applies here too —
    // a lost race leaves the socket open until undici's headersTimeout and keeps
    // short-lived test processes alive minutes past their assertions
    // (2026-10-19 audit P3-6).
    const controller = new AbortController();
    const t = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    if (typeof (t as any).unref === 'function') (t as any).unref();
    const out = await client.complete(
      [{ role: 'user', content: 'Reply with the single word: ok' }],
      {
        maxTokens: 8,
        temperature: 0,
        signal: controller.signal,
      },
    );
    log(`llm: probe ok (${out.ms} ms)`);
    return { ok: true, reason: null, ms: Date.now() - started, model };
  } catch (e) {
    const reason = String((e as Error).message || e).slice(0, 160);
    return { ok: false, reason, ms: Date.now() - started, model };
  }
}
