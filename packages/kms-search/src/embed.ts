// src/embed.ts — embedding client (design S3): OpenAI-compatible /v1/embeddings with
// batching, retry, per-item poison isolation and a content-level cache (text hash is the
// cache key — re-runs never pay twice for unchanged text, pathway UDF-cache pattern).
//
// Adapters:
//   openai-compat — any /v1/embeddings endpoint (omlx bge-m3, OpenAI API, ...). The
//                   dimension is auto-probed from the first response and asserted
//                   consistent afterwards.
//   none          — vector channel unavailable; search degrades to FTS5 (design S1.5).
//   hash          — deterministic pseudo-embeddings FOR TESTS ONLY (stable, seeded by the
//                   text hash; captures no semantics). Lets the fusion/vector/degradation
//                   paths be tested without a live model. Never configure for a real index.

import { createHash } from 'node:crypto';
import { resolveUpstreamApiKey } from './config.ts';
import { assertEgressEndpoint } from './deepsearch/netgate.ts';

// The chunker's default body budget is 6000 characters (config.index.max-chunk-chars).
// Truncating the embedding input at 2000 left the last two thirds of long chunks out of
// the vector representation (only FTS saw them). Keep the full default-sized chunk in the
// embedding input; indexers that raise max-chunk-chars still cap the body at this budget.
// Changing this string changes the embed-input cache key: bump EMBED_TEXT_RECIPE_VERSION.
const EMBED_TEXT_PREFIX_CHARS = 6000;
const MAX_RETRIES = 2;
const RETRY_BACKOFF_MS = 500;

export class EmbedError extends Error {}

export function embedTextFor(title: any, breadcrumb: any, summary: any, text: any): string {
  const parts = [
    title,
    (breadcrumb || []).join(' > '),
    summary,
    text.slice(0, EMBED_TEXT_PREFIX_CHARS),
  ];
  return parts.filter((p) => p && String(p).trim() !== '').join('\n');
}

// The content-level cache key: sha256 of the EMBED INPUT string, not of the raw chunk text.
// These are different domains on purpose — two chunks with identical bodies but different
// titles are different embeddings, so keying the cache by body text would hand back the
// wrong vector. Every writer must go through this function (store.attachVector, the pack
// exporter and the pack importer all call it) or the mapping stops resolving.
export function embedCacheKey(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// Key for a stored chunk row, read straight from its own columns.
export function embedCacheKeyForChunk(row: {
  title?: any;
  breadcrumb?: any;
  summary?: any;
  text?: any;
}): string {
  return embedCacheKey(embedTextFor(row.title, row.breadcrumb, row.summary, row.text ?? ''));
}

// Startup liveness probe for the embedding endpoint.
//
// Why this exists: without it a deployment machine that has no model still starts with
// `adapter: openai-compat`, so every single query pays MAX_RETRIES + RETRY_BACKOFF_MS before
// search() catches the failure and falls back to FTS5 — measured ~1.5 s of dead wait per
// request, forever. Probing once at startup turns that into one decision, reported, instead
// of a per-request tax.
//
// The probe sends one short string through the same client (so it also catches a wrong model
// id or a shape mismatch, not just a dead port) and is bounded by its own timeout so a
// black-holed endpoint cannot stall startup.
export interface ProbeResult {
  ok: boolean;
  disabled: boolean; // adapter: none — not a failure, the vector channel is off by design
  dim: number | null;
  reason: string | null;
  ms: number;
}

export async function probeEmbedder(
  config: any,
  embedder: any,
  {
    timeoutMs = 5000,
    text = 'probe',
    fetchImpl = fetch,
    log = () => {},
  }: {
    timeoutMs?: number;
    text?: string;
    fetchImpl?: any;
    log?: (...m: string[]) => void;
  } = {},
): Promise<ProbeResult> {
  const adapter = config?.embedding?.adapter || 'none';
  if (!embedder || adapter === 'none') {
    return {
      ok: false,
      disabled: true,
      dim: null,
      reason: adapter === 'none' ? 'adapter=none' : 'no embedder',
      ms: 0,
    };
  }
  if (adapter === 'hash') return { ok: true, disabled: false, dim: null, reason: null, ms: 0 };
  const started = Date.now();
  try {
    // Aborting the request (not just racing it) is load-bearing: a lost Promise.race leaves
    // the socket open and the process alive until undici's 300s headersTimeout — observed as
    // a test file that finished its assertions in seconds yet hung for five minutes.
    const abort = new AbortController();
    const timeout = new Promise<never>((_, reject) => {
      const t = setTimeout(() => {
        abort.abort();
        reject(new EmbedError(`probe timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      if (typeof (t as any).unref === 'function') (t as any).unref();
    });
    // withCache: false is deliberate — a cached hit for the probe text would make a DEAD
    // endpoint look alive, which is the one thing this function exists to detect.
    // retries: 1 — tolerate a single blip, but do not spend MAX_RETRIES + backoff before
    // startup can proceed.
    const [vec] = await Promise.race([
      embedder.embed([`${text}-${Date.now().toString(36)}`], {
        fetchImpl,
        withCache: false,
        retries: 1,
        signal: abort.signal,
      }),
      timeout,
    ]);
    if (!vec) {
      // Surface the endpoint's own error: "no vector returned" alone sends an operator
      // hunting when the endpoint answered 404 all along (wrong service on the port).
      const detail = typeof embedder.lastError === 'function' ? embedder.lastError() : null;
      return {
        ok: false,
        disabled: false,
        dim: null,
        ms: Date.now() - started,
        reason: `no vector returned${detail ? ` — ${((detail as Error).message || JSON.stringify(detail) || 'error').slice(0, 160)}` : ' (endpoint unreachable, or it rejected the model)'}`,
      };
    }
    log(`embed: probe ok (dim ${vec.length}, ${Date.now() - started} ms)`);
    return { ok: true, disabled: false, dim: vec.length, reason: null, ms: Date.now() - started };
  } catch (e) {
    const reason = String((e as Error).message || e).slice(0, 160);
    return { ok: false, disabled: false, dim: null, reason, ms: Date.now() - started };
  }
}

// Factory: returns { adapter, embed(texts) -> Float32Array[], dims } or null for 'none'.
export function createEmbedder(
  config: any,
  {
    store,
    log = () => {},
    fetchImpl = fetch,
  }: { store?: any; log?: (...m: string[]) => void; fetchImpl?: any } = {},
) {
  const adapter = config.embedding?.adapter || 'none';
  if (adapter === 'none') return null;
  if (adapter === 'hash') return createHashEmbedder(config);
  if (adapter === 'openai-compat') {
    // Same shared egress decision as deepsearch: a named host needs the explicit
    // allow-remote-endpoint switch before text is sent to /v1/embeddings.
    const endpoint = String(config.embedding?.endpoint || '');
    if (endpoint) assertEgressEndpoint(config, 'embedding.endpoint', endpoint);
    return createOpenAICompatEmbedder(config, { store, log, fetchImpl });
  }
  throw new EmbedError(`unknown embedding adapter: ${adapter}`);
}

function createHashEmbedder(config: any) {
  const dims = Number(config.embedding?.['hash-dims'] || 256);
  const embed = (texts: string[]) => Promise.resolve(texts.map((t: string) => hashVector(t, dims)));
  return {
    adapter: 'hash',
    model: config.embedding?.model || 'hash',
    dims,
    probe: () => Promise.resolve(dims),
    embed,
  };
}

// Seeded PRNG over token hashes: deterministic, uniformly spread, zero semantics.
// Persist a batch's vectors inside one transaction; the caller decides how each row is
// recorded (model tagging, embedded_at) via `persist`. Poison (null) vectors stay pending.
export function persistVectors(
  store: { transaction: (fn: () => void) => void },
  rows: Array<{ id: number }>,
  vectors: Array<Float32Array | null>,
  persist: (row: { id: number }, vec: Float32Array) => void,
): { embedded: number; poison: number } {
  let embedded = 0;
  let poison = 0;
  store.transaction(() => {
    for (let i = 0; i < rows.length; i++) {
      const v = vectors[i];
      if (!v) {
        poison += 1;
        continue;
      }
      persist(rows[i], v);
      embedded += 1;
    }
  });
  return { embedded, poison };
}

export function hashVector(text: string, dims: number): Float32Array {
  const vec = new Float32Array(dims);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter(Boolean);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(16777619, h);
    }
    const slot = Math.abs(h) % dims;
    const sign = h & 0x1000000 ? -1 : 1;
    vec[slot] += sign;
    // a second, shifted slot widens the pseudo-space enough for cosine ranking in tests
    vec[Math.abs(Math.imul(h, 31)) % dims] += sign * 0.5;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  for (let i = 0; i < dims; i++) vec[i] /= norm;
  return vec;
}

function createOpenAICompatEmbedder(
  config: any,
  {
    store,
    log,
    fetchImpl: fetchImplDefault,
  }: { store?: any; log: (...m: string[]) => void; fetchImpl: any },
) {
  const { endpoint, model } = config.embedding;
  const batch = Number(config.index?.['embed-batch'] || 32);
  let dims: number | null = null;
  // Kept for probeEmbedder: without it the probe can only report "no vector returned",
  // which hides the actionable cause (404 from the wrong service, model id rejected, ...).
  let lastError: unknown = null;

  async function callOnce(texts: string[], callFetch = fetchImplDefault, signal?: AbortSignal) {
    // Per-call timeout: the probe only guards process start; a runtime hang (model stuck,
    // connection black-hole) otherwise parks every /search on undici's 300s headersTimeout
    // (2026-10-19 audit P2-7). Scales with batch size for cold/large batches.
    const perCallMs = Number(
      config.embedding['timeout-ms'] ?? Math.max(10_000, texts.length * 500),
    );
    const timeout = AbortSignal.timeout(perCallMs);
    const signal2 = signal ? AbortSignal.any([signal, timeout]) : timeout;
    // API-key auth on the local model services (LAN bind): see config.resolveUpstreamApiKey
    const key = resolveUpstreamApiKey(config.embedding['api-key'], endpoint);
    const res = await callFetch(`${String(endpoint).replace(/\/$/, '')}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ model, input: texts }),
      signal: signal2,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new EmbedError(`embeddings endpoint ${res.status}: ${body.slice(0, 200)}`);
    }
    const json = await res.json();
    const data = Array.isArray(json.data) ? json.data : null;
    if (!data || data.length !== texts.length)
      throw new EmbedError('embeddings response shape mismatch');
    data.sort((a: any, b: any) => a.index - b.index);
    return {
      vectors: data.map((d: any) => Float32Array.from(d.embedding)),
      usage: json.usage || null,
    };
  }

  async function embedBatch(
    texts: string[],
    callFetch = fetchImplDefault,
    maxRetries = MAX_RETRIES,
    signal?: AbortSignal,
  ) {
    let lastErr;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await callOnce(texts, callFetch, signal);
      } catch (e) {
        lastErr = e;
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS * (attempt + 1)));
        }
      }
    }
    throw lastErr;
  }

  // Returns Float32Array[] aligned with input; entries whose embedding failed are null
  // (poison isolation — the caller decides; the batch is never blocked by one bad item).
  async function embed(
    texts: string[],
    {
      fetchImpl: callFetch = fetchImplDefault,
      withCache = true,
      retries = MAX_RETRIES,
      signal,
    }: { fetchImpl?: any; withCache?: boolean; retries?: number; signal?: AbortSignal } = {},
  ) {
    const out = new Array(texts.length).fill(null);
    const keys = texts.map((t: string) => embedCacheKey(t));
    // pass 1: content-level cache (store-provided; may be absent in unit contexts)
    const needTexts = [];
    const needAt = [];
    for (let i = 0; i < texts.length; i++) {
      if (store && withCache) {
        const hit = store.getEmbedCache(keys[i], model);
        if (hit && (dims === null || hit.dim === dims)) {
          out[i] = hit.vec;
          continue;
        }
      }
      needTexts.push(texts[i]);
      needAt.push(i);
    }
    let totalTokens = 0;
    for (let start = 0; start < needTexts.length; start += batch) {
      const slice = needTexts.slice(start, start + batch);
      const sliceAt = needAt.slice(start, start + batch);
      try {
        const { vectors, usage } = await embedBatch(slice, callFetch, retries, signal);
        if (usage?.total_tokens) totalTokens += Number(usage.total_tokens);
        for (let j = 0; j < vectors.length; j++) {
          const v = vectors[j];
          if (dims === null) {
            dims = v.length;
            log(`embed: dimension probed = ${dims}`);
          } else if (v.length !== dims) {
            log(`embed: poison item (dim ${v.length} != ${dims}) at input ${sliceAt[j]}`);
            continue;
          }
          out[sliceAt[j]] = v;
          if (store) store.putEmbedCache(keys[sliceAt[j]], v, model);
        }
      } catch (e) {
        // whole batch failed: fall back to per-item isolation so one poison text
        // cannot block the batch (design S3 / DocsGPT lesson)
        lastError = e;
        log(
          `embed: batch failed (${((e as Error).message || String(e)).slice(0, 120)}), isolating per item`,
        );
        for (let j = 0; j < slice.length; j++) {
          try {
            const { vectors, usage } = await embedBatch([slice[j]], callFetch, retries, signal);
            if (usage?.total_tokens) totalTokens += Number(usage.total_tokens);
            const v = vectors[0];
            if (dims === null) dims = v.length;
            if (v.length === dims) {
              out[sliceAt[j]] = v;
              if (store) store.putEmbedCache(keys[sliceAt[j]], v, model);
            }
          } catch {
            log(`embed: poison item isolated at input ${sliceAt[j]}`);
          }
        }
      }
    }
    if (totalTokens) log(`embed: usage total_tokens=${totalTokens}`);
    return out;
  }

  return {
    adapter: 'openai-compat',
    endpoint,
    model,
    get dims() {
      return dims;
    },
    lastError: () => lastError,
    // Cheap round-trip used before a bulk run to learn the output dimension. The stored
    // vectors are pinned to it, so a model swap (or a same-dimension swap) is detected
    // before any work is done rather than silently mismatching at query time.
    probe: async () => {
      if (dims !== null) return dims;
      const [v] = await embed(['dimension probe']);
      if (!v) {
        throw new EmbedError(
          `embedding endpoint returned no vector${lastError ? ` (${((lastError as Error).message || JSON.stringify(lastError) || 'error').slice(0, 120)})` : ''}`,
        );
      }
      return v.length;
    },
    embed,
  };
}
