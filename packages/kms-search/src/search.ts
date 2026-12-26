// src/search.ts — dual-channel retrieval (design S4): FTS5 BM25 text channel + cosine
// vector channel, weighted RRF fusion normalized to [0,1], haystack-style three-key
// filters pushed down to SQL before retrieval, two-level rerank (optional cross-encoder
// service, else deterministic metadata composite), MMR de-redundancy, and a final
// reading-order restore for single-document hit sets. Every hit carries the full
// provenance path (doc target + chapter file + PDF pages + text hash + hit sentence).
//
// Degradation contract (design S1.5): vector channel unavailable (adapter none / no
// vectors / embed failure) -> pure FTS5; text channel unavailable (no usable trigram
// terms) -> pure vector; both unavailable -> empty result, not an error; rerank
// unconfigured or failing -> deterministic composite score.

import { EmbedError } from './embed.ts';
import { assertEgressEndpoint } from './deepsearch/netgate.ts';

import { deepConfig, buildExpansions, pickSeeds, neighborIds } from './deep.ts';
import { expandQuery } from './query-expansion.ts';
import { compileFilter } from './filter-compile.ts';
import { llmListwiseRerank } from './rerank-llm.ts';

// filter compilation + its error type live in filter-compile.ts; re-exported here for
// the existing import surface (http layer, v1 API, tests)
export { compileFilter, FilterError } from './filter-compile.ts';

// ---- trigram query construction ----
// (implementation lives in query-expansion.ts; re-exported for the existing import
// surface — tests and the deepsearch layer import it from here)

export { buildFtsQuery } from './query-expansion.ts';

// ---- channel runners ----

function textChannel(
  store: any,
  matchExpr: string | null,
  filterSql: string | null,
  params: any[],
  candidates: number,
) {
  if (!matchExpr) return [];
  const rows = store.db
    .prepare(
      `SELECT c.id, bm25(chunks_fts) AS score
     FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid
     WHERE chunks_fts MATCH ? ${filterSql ? `AND (${filterSql})` : ''}
     ORDER BY bm25(chunks_fts), c.id LIMIT ?`,
    )
    .all(matchExpr, ...params, candidates);
  // bm25 is negative-scaled (lower = better); expose a positive "more is better" score
  return rows.map((r: any, i: number) => ({ id: r.id, rank: i + 1, raw: -r.score }));
}

function vectorChannel(
  store: any,
  vectors: any,
  queryVec: any,
  filterSql: string | null,
  params: any[],
  candidates: number,
) {
  if (!queryVec) return [];
  // pre-filter: candidate ids come from SQL so filtering happens before the scan
  const rows = store.db
    .prepare(`SELECT id FROM chunks ${filterSql ? `WHERE (${filterSql})` : ''}`)
    .all(...params);
  const vecDim = queryVec.length;
  const scored = [];
  for (const r of rows) {
    const v = vectors.get(r.id);
    if (!v || v.length !== vecDim) continue;
    let dot = 0;
    for (let i = 0; i < vecDim; i++) dot += queryVec[i] * v[i];
    scored.push({ id: r.id, raw: dot });
  }
  scored.sort((a, b) => b.raw - a.raw);
  return scored.slice(0, candidates).map((s, i) => ({ id: s.id, rank: i + 1, raw: s.raw }));
}

// ---- scoring stages ----

export function weightedRRF(
  channelResults: Record<string, any[]>,
  { k, weights }: { k: number; weights: Record<string, number> },
) {
  // Normalize by the theoretical maximum over EVERY configured channel, not just
  // text+vector: deepsearch fuses three passes (text/seed/expansion), and a hardcoded
  // text+vector sum yields NaN there, which silently flattens every fusion score to 0
  // and destroys the ranking.
  const totalWeight = Object.values(weights).reduce((s, w) => s + (w || 0), 0);
  const max = totalWeight / (k + 1);
  const byId = new Map();
  for (const [channel, list] of Object.entries(channelResults)) {
    const w = weights[channel] || 0;
    if (w <= 0) continue;
    for (const hit of list) {
      const cur = byId.get(hit.id) || { id: hit.id, raw: 0, channels: {} };
      cur.raw += w / (k + hit.rank);
      cur.channels[channel] = { rank: hit.rank, raw: hit.raw };
      byId.set(hit.id, cur);
    }
  }
  for (const item of byId.values()) item.fusion = max > 0 ? item.raw / max : 0;
  return [...byId.values()].sort((a, b) => b.fusion - a.fusion || a.id - b.id);
}

function keywordCoverage(item: any, terms: string[]): number {
  if (!terms.length) return 0;
  // breadcrumb carries [chapter title, sub-section heading] (see chunk.ts). Including it
  // lets composite rerank match section-title queries such as "Level-numbers (01 and 77)".
  const hay =
    `${item.title || ''} ${(item.breadcrumb || []).join(' ')} ${(item.keywords || []).join(' ')}`.toLowerCase();
  let hits = 0;
  for (const t of terms) if (hay.includes(t.toLowerCase())) hits += 1;
  return hits / terms.length;
}

function classPrior(item: any, classBoost: any): number {
  const entries = Object.entries(classBoost || {});
  if (!entries.length) return 0;
  const max = Math.max(...entries.map(([, v]) => Math.abs(Number(v)))) || 1e-9;
  return Math.abs(Number(classBoost[item.class] || 0)) / max;
}

async function crossEncoderRerank(
  query: any,
  items: any[],
  rerankCfg: any,
  fetchImpl: any,
  log: any,
  config: any,
): Promise<boolean> {
  const endpoint = String(rerankCfg.endpoint || '').replace(/\/$/, '');
  try {
    // Same shared egress decision as deepsearch/embedding: query + document bodies
    // must not POST to an unauthorized named host. A refusal degrades to composite.
    if (endpoint) assertEgressEndpoint(config, 'search.rerank.endpoint', endpoint);
    // bounded like the embed channel (2026-10-19 audit P2-7): a hung rerank endpoint
    // otherwise parks each search for undici's 300s headersTimeout
    const res = await fetchImpl(`${endpoint}/v1/rerank`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: rerankCfg.model,
        query,
        documents: items.map((it) => it.text || ''),
        top_n: items.length,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new EmbedError(`rerank endpoint ${res.status}`);
    const json = await res.json();
    const results = Array.isArray(json.results) ? json.results : null;
    if (!results) throw new EmbedError('rerank response shape mismatch');
    // A rerank response is a score list, not a partial sample: an endpoint that returns
    // only a handful of rows must not silently demote every other candidate to 0 and
    // let the surviving subset win by default. Fall back to the deterministic composite
    // when fewer than half of the requested documents carry a finite score.
    const scores = new Map<number, number>();
    for (const r of results) {
      const index = Number(r.index);
      const score = Number(r.relevance_score);
      if (Number.isInteger(index) && index >= 0 && index < items.length && Number.isFinite(score)) {
        scores.set(index, score);
      }
    }
    if (scores.size < Math.ceil(items.length / 2)) {
      throw new EmbedError(`rerank response covered ${scores.size}/${items.length} candidates`);
    }
    const vals = items.map((_: any, i: number) => scores.get(i) ?? 0);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = hi - lo || 1;
    items.forEach((it: any, i: number) => {
      it.rerank = (vals[i] - lo) / span; // min-max normalize within the result set
    });
    items.sort((a: any, b: any) => b.rerank - a.rerank);
    return true;
  } catch (e) {
    log?.(
      `rerank: endpoint unavailable (${((e as Error).message || String(e)).slice(0, 80)}), falling back to composite`,
    );
    return false;
  }
}

// token Jaccard over a cheap lowercase token set (MMR fallback when vectors are absent)
function tokenSet(text: any): Set<string> {
  return new Set(
    String(text)
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((t) => t.length >= 2),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function cosine(a: any, b: any): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / ((Math.sqrt(na) || 1) * (Math.sqrt(nb) || 1));
}

export function mmrSelect(
  candidates: any[],
  {
    lambda,
    vectors,
    k,
    relevance = (c: any) => c.score,
  }: { lambda: number; vectors: any; k: number; relevance?: (c: any) => number },
): any[] {
  const selected = [];
  const pools = candidates.map((c: any) => ({ ...c, tokens: tokenSet(c.text || '') }));
  while (selected.length < k && pools.length) {
    let bestIdx = -1;
    let bestVal = -Infinity;
    for (let i = 0; i < pools.length; i++) {
      const c = pools[i];
      let maxSim = 0;
      for (const s of selected) {
        let sim;
        const cv = vectors.get(c.id);
        const sv = vectors.get(s.id);
        if (cv && sv && cv.length === sv.length) sim = cosine(cv, sv);
        else sim = jaccard(c.tokens, s.tokens);
        if (sim > maxSim) maxSim = sim;
      }
      // MMR's relevance term is the score the caller actually ranks by. The search
      // pipeline passes the reranked (cross-encoder / listwise / composite) score here,
      // so de-duplication can no longer discard the reranker's preferred hit.
      const val = lambda * relevance(c) - (1 - lambda) * maxSim;
      if (val > bestVal) {
        bestVal = val;
        bestIdx = i;
      }
    }
    const [picked] = pools.splice(bestIdx, 1);
    selected.push(picked);
  }
  return selected;
}

// ---- payload shaping ----

export function hitSentence(text: any, terms: string[], width = 320): string {
  const clean = String(text || '')
    .replace(/<a id="pdf-page-\d+"><\/a>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  let best = -1;
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase());
    if (i >= 0 && (best < 0 || i < best)) best = i;
  }
  if (best < 0) return clean.slice(0, width);
  const start = Math.max(0, best - width / 4);
  const slice = clean.slice(start, start + width);
  return `${start > 0 ? '...' : ''}${slice}${start + width < clean.length ? '...' : ''}`;
}

// ---- main entry ----

// opts: { q, limit, filter, channels: {text, vector}, overrides: {...}, debug }
export async function search(
  store: any,
  embedder: any,
  config: any,
  opts: any,
  {
    fetchImpl = fetch,
    log = () => {},
    vectors = null,
    signal,
    llm = null,
  }: {
    fetchImpl?: any;
    log?: (...m: string[]) => void;
    llm?: any;
    vectors?: Map<number, Float32Array> | null;
    signal?: AbortSignal;
  } = {},
) {
  const t0 = Date.now();
  const q = String(opts.q || '');
  const limit = Math.max(1, Math.min(100, Number(opts.limit || 8)));
  const cfg = config.search;
  const weights = { ...cfg.weights, ...(opts.overrides?.weights || {}) };
  const rrfK = Number(opts.overrides?.['rrf-k'] ?? cfg['rrf-k']);
  const candidateFactor = Number(opts.overrides?.['candidate-factor'] ?? cfg['candidate-factor']);
  const lambda = Number(opts.overrides?.['mmr-lambda'] ?? cfg['mmr-lambda']);
  const channels = opts.channels || { text: true, vector: true };
  const candidates = limit * candidateFactor;

  const timings: Record<string, number> = {};
  const degraded = { text: false, vector: false };

  // pre-filter SQL (haystack three-key + AND/OR, compiled once, shared by both channels)
  const params: any[] = [];
  let filterSql = opts.filter ? compileFilter(opts.filter, params) : null;
  // kinds 语义糖 (deepsearch design §2/§9): explicit request kinds > enabled
  // kinds-default [text,image-text,structure] > disabled default [text,image-text].
  // The disabled default ALWAYS excludes structure chunks — otherwise a pilot index
  // would leak them into baseline searches. A request kinds=<x> while DISABLED stays a
  // hard 400 at the HTTP layer; the core honours it as an ordinary kind IN filter.
  const kindsEnabled = Boolean(config.domain?.structure?.enabled);
  const defaultKinds = kindsEnabled
    ? config.domain?.structure?.['kinds-default'] || ['text', 'image-text', 'structure']
    : ['text', 'image-text'];
  if (config.domain?.tables?.enabled && !defaultKinds.includes('table-row')) {
    defaultKinds.push('table-row');
  }
  const kinds = opts.kinds || defaultKinds;
  if (kinds?.length) {
    const kindParams: any[] = [];
    const kindSql = compileFilter(
      { field: 'kind', operator: 'in', value: kinds.map(String) },
      kindParams,
    );
    filterSql = filterSql ? `(${filterSql}) AND (${kindSql})` : kindSql;
    params.push(...kindParams);
  }

  // text channel
  const tText0 = Date.now();
  // query-side expansions (glossary WI-DM3 + bilingual WI-DM4 + concept-map WI-DM5)
  // live in query-expansion.ts; each block is a strict no-op unless its config enables it
  const expansion = expandQuery(q, config);
  const { understanding, bilingualOut, conceptMapOut } = expansion;
  const ftsMatch = expansion.ftsMatch;
  const terms = expansion.terms;
  const rerankTerms = expansion.rerankTerms;
  let textHits: any[] = [];
  if (channels.text && ftsMatch) {
    textHits = textChannel(store, ftsMatch, filterSql, params, candidates);
  } else {
    degraded.text = Boolean(channels.text);
  }
  timings.textMs = Date.now() - tText0;

  // vector channel (query embedded once, shared across channels per DocsGPT)
  const tVec0 = Date.now();
  let vectorHits: any[] = [];
  if (channels.vector && embedder) {
    try {
      vectors = vectors || store.loadVectors();
      if ((vectors as Map<number, Float32Array>).size) {
        const [qv] = await embedder.embed([q], { signal });
        if (qv) {
          vectorHits = vectorChannel(store, vectors, qv, filterSql, params, candidates);
        } else {
          degraded.vector = true;
        }
      } else {
        degraded.vector = true;
      }
    } catch (e) {
      log(`search: vector channel degraded (${((e as Error).message || String(e)).slice(0, 80)})`);
      degraded.vector = true;
    }
  } else {
    degraded.vector = true;
  }
  timings.vectorMs = Date.now() - tVec0;

  if (!channels.text) degraded.text = true;

  // deepsearch (opt-in): the vector pass above is the seed pass. Its top hits become
  // pseudo-relevant anchors, follow-up queries are generated from them, and the extra
  // passes join the fusion as their own channels.
  const deep = opts.deep ? deepConfig(config, opts.deep === true ? {} : opts.deep) : null;
  const deepTrace: Record<string, any> = {
    enabled: Boolean(deep),
    applied: false,
    seeds: [],
    terms: [],
    queries: [],
    expansionHits: 0,
  };
  let seedHits: any = null;
  let expansionHits: any[] = [];
  if (deep && !degraded.vector && vectorHits.length) {
    const tDeep0 = Date.now();
    try {
      vectors = vectors || store.loadVectors();
      seedHits = vectorHits;
      // hydrate the seed candidates only (bounded by seed-k) to read their vocabulary
      const seedRows = store.db.prepare(
        'SELECT id, title, summary, keywords, breadcrumb, text FROM chunks WHERE id = ?',
      );
      const seeds = pickSeeds(seedHits, deep).map((h) => {
        const row = seedRows.get(h.id);
        return {
          ...h,
          title: row?.title || '',
          keywords: row ? JSON.parse(row.keywords || '[]') : [],
          breadcrumb: row ? JSON.parse(row.breadcrumb || '[]') : [],
          text: row?.text || '',
        };
      });
      deepTrace.seeds = seeds.map((s) => ({
        id: s.id,
        score: Number(Number(s.raw ?? s.score ?? 0).toFixed(4)),
        title: s.title,
      }));

      const { queries, terms } = buildExpansions(seeds, deep);
      deepTrace.terms = terms;
      deepTrace.queries = queries;
      if (queries.length) {
        // one embedding round-trip for every expansion query, then the same pre-filtered
        // vector scan — expansion can never widen the caller's filter scope
        const vecs = await embedder.embed(queries, { signal });
        // A chunk found by several expansion queries must contribute ONE vote, keeping its
        // best rank. Concatenating the per-query lists would let weightedRRF accumulate the
        // same id repeatedly, which both double-counts agreement and pushes fusion past the
        // normalization ceiling (a doc can then outrank the theoretical maximum of 1.0).
        const best = new Map();
        for (let i = 0; i < queries.length; i++) {
          if (!vecs[i]) continue;
          for (const hit of vectorChannel(store, vectors, vecs[i], filterSql, params, candidates)) {
            const cur = best.get(hit.id);
            if (!cur || hit.rank < cur.rank) best.set(hit.id, hit);
          }
        }
        expansionHits = [...best.values()].sort((a, b) => a.rank - b.rank);
        deepTrace.expansionHits = expansionHits.length;
        deepTrace.expansionQueries = queries.length;
        deepTrace.applied = true;
      }
    } catch (e) {
      log(
        `search: deepsearch expansion degraded (${((e as Error).message || String(e)).slice(0, 80)})`,
      );
      deepTrace.error = ((e as Error).message || String(e)).slice(0, 120);
    }
    timings.deepMs = Date.now() - tDeep0;
  }

  // fusion: weighted RRF normalized; a single live channel preserves its raw order
  const tFuse0 = Date.now();
  const fusionInput: Record<string, any> = {};
  if (!degraded.text && channels.text) fusionInput.text = textHits;
  if (!degraded.vector && channels.vector)
    fusionInput.vector = deepTrace.applied ? seedHits : vectorHits;
  if (deepTrace.applied) {
    // the deep channel weights replace the plain text/vector pair so the three passes
    // (lexical, seed-semantic, expanded-semantic) share one normalization
    fusionInput.seed = fusionInput.vector || seedHits;
    delete fusionInput.vector;
    fusionInput.expansion = expansionHits;
  }
  const fusionWeights = deepTrace.applied
    ? {
        text: (weights.text || 0) * (deep.weights.seed + deep.weights.expansion),
        seed: deep.weights.seed,
        expansion: deep.weights.expansion,
      }
    : weights;
  const fused = weightedRRF(fusionInput, { k: rrfK, weights: fusionWeights });
  timings.fusionMs = Date.now() - tFuse0;
  // the deepsearch trace is a request-level artifact: it appears only when the caller
  // opted in, so a plain /search response stays byte-compatible with the WI-3 contract
  const deepOut = opts.deep ? { deep: deepTrace } : {};
  const understandingOut =
    understanding && (understanding.terms.length || understanding.expansions.length)
      ? { understanding: { terms: understanding.terms, expansions: understanding.expansions } }
      : {};
  if (!fused.length) {
    return { results: [], degraded, timings, total: 0, ...deepOut, ...understandingOut };
  }

  // hydrate fused candidates from the store
  const tRerank0 = Date.now();
  const byId = new Map();
  const stmt = store.db.prepare(
    'SELECT id, doc, class, chapter_file, kind, ord, title, summary, keywords, pages, breadcrumb, text, text_hash FROM chunks WHERE id = ?',
  );
  for (const f of fused) {
    const row = stmt.get(f.id);
    if (!row) continue;
    byId.set(f.id, {
      ...f,
      ...row,
      keywords: JSON.parse(row.keywords || '[]'),
      pages: JSON.parse(row.pages || '[]'),
      breadcrumb: JSON.parse(row.breadcrumb || '[]'),
      score: f.fusion,
    });
  }
  const ranked = [...byId.values()];

  // deepsearch neighbour repair: a chunk split can cut an answer in half, so the sibling
  // chunks of the fused hits enter the candidate pool at a discounted score — rerank and
  // MMR still decide whether they survive.
  if (deepTrace.applied && deep.neighbors) {
    const siblings = neighborIds(
      store,
      ranked.slice(0, Math.max(limit * 2, 8)).map((r) => r.id),
      deep.neighbors,
    );
    let added = 0;
    for (const id of siblings) {
      if (byId.has(id)) continue;
      const row = stmt.get(id);
      if (!row) continue;
      const item = {
        ...row,
        id,
        channels: { neighbor: { rank: null, raw: null } },
        fusion: 0,
        keywords: JSON.parse(row.keywords || '[]'),
        pages: JSON.parse(row.pages || '[]'),
        breadcrumb: JSON.parse(row.breadcrumb || '[]'),
      };
      byId.set(id, item);
      ranked.push(item);
      added += 1;
    }
    // seed the neighbour score from the strongest hit so ordering stays meaningful
    if (added) {
      const top = Math.max(...ranked.filter((r) => !r.channels.neighbor).map((r) => r.fusion), 0);
      for (const r of ranked) if (r.channels.neighbor) r.fusion = top * 0.6;
      ranked.sort((a, b) => b.fusion - a.fusion || a.id - b.id);
    }
    deepTrace.neighbors = added;
  }

  // rerank level 1: cross-encoder when configured; else deterministic composite;
  // request-level rerank=false skips scoring and falls back to fusion order (§9.4)
  let rerankMode = 'composite';
  const rerankCfg = cfg.rerank || {};
  if (opts.overrides?.rerank === false) {
    rerankMode = 'off';
    for (const it of ranked) it.rerank = it.fusion;
  } else if (rerankCfg.adapter === 'openai-compat') {
    const ok = await crossEncoderRerank(q, ranked, rerankCfg, fetchImpl, log, config);
    rerankMode = ok ? 'cross-encoder' : 'composite';
  } else if (rerankCfg.adapter === 'llm') {
    const ok = await llmListwiseRerank(q, ranked, llm, log);
    rerankMode = ok ? 'llm' : 'llm-fallback';
  }
  if (rerankMode !== 'cross-encoder' && rerankMode !== 'off') {
    // §3E #4 intent prior was TRIED and REVERTED (WI-DM2 pilot, 2026-10-17): a code-shaped
    // query boost for structure chunks moved codes R@10 0.35 -> 0.30 — the source
    // documents contain the same tables as prose, so the structure chunk has no unique
    // lexical edge. Recorded honestly; the levers that DID move the pilot metrics are
    // the structure chunks themselves (fields 0 -> 0.42) plus their keyword sets.
    for (const it of ranked) {
      it.rerank =
        0.6 * it.fusion +
        0.3 * keywordCoverage(it, rerankTerms) +
        0.1 * classPrior(it, rerankCfg['class-boost']);
    }
    ranked.sort((a, b) => b.rerank - a.rerank || b.fusion - a.fusion);
  }

  // rerank level 2: MMR de-redundancy; the kept hits are presented in rerank-score
  // order (MMR decides WHO survives, not the presentation order)
  vectors = vectors || store.loadVectors();
  const mmrPool = ranked.slice(0, Math.max(limit * 3, limit));
  const selected = mmrSelect(mmrPool, {
    lambda,
    vectors,
    k: limit,
    relevance: (it: any) => it.rerank ?? it.score,
  });
  timings.rerankMs = Date.now() - tRerank0;

  // final post-processing: reading-order restore when all hits share one document
  const tPost0 = Date.now();
  let final = [...selected].sort((a, b) => b.rerank - a.rerank || b.fusion - a.fusion);
  // everything in the payload survived MMR by definition (mmrSelect works on copies)
  for (const it of final) it.mmr_kept = true;
  const uniqueDocs = new Set(final.map((s) => s.doc));
  if (uniqueDocs.size === 1 && final.length > 1) {
    // Reading-order restore is only valid WITHIN one chapter: text before structure
    // entries before image-text, then sub-chunk ord. Sorting by chapter_file across
    // different chapters destroyed the rerank order (a technical manual's chapters are
    // distinct sections, not parts of one continued chapter), pushing the definition
    // chunk to rank 5 even when it had the highest score. Cross-chapter order stays
    // relevance-driven; only same-chapter siblings are restored to reading order.
    const kindRank = (k: string) => (k === 'text' ? 0 : k === 'structure' ? 1 : 2);
    final = [...final].sort((a, b) => {
      if (a.chapter_file === b.chapter_file)
        // kind order only (text -> structure -> image); within a kind keep relevance —
        // ord order would push a later definition behind earlier incidental mentions.
        return kindRank(a.kind) - kindRank(b.kind) || b.rerank - a.rerank || b.fusion - a.fusion;
      return b.rerank - a.rerank || b.fusion - a.fusion;
    });
  }
  timings.postMs = Date.now() - tPost0;
  timings.totalMs = Date.now() - t0;

  const results = final.map((it) => ({
    doc: it.doc,
    class: it.class,
    chapter_file: it.chapter_file,
    kind: it.kind,
    title: it.title,
    pages: it.pages,
    breadcrumb: it.breadcrumb,
    score: Math.max(0, Math.min(1, Number(it.rerank.toFixed(6)))),
    summary_snippet: String(it.summary || '').slice(0, 240),
    text_snippet: hitSentence(it.text, terms),
    source: {
      doc: it.doc,
      chapter_file: it.chapter_file,
      pages: it.pages,
      text_hash: it.text_hash,
    },
    ...(opts.debug
      ? {
          debug: {
            id: it.id,
            channels: it.channels,
            fusion: Number(it.fusion.toFixed(6)),
            rerank_score: Number((it.rerank ?? 0).toFixed(6)),
            mmr_kept: it.mmr_kept,
          },
        }
      : {}),
  }));

  return {
    results,
    // a channel counts as degraded when it did not contribute to the fusion:
    // disabled by the request, unavailable (no embedder/vectors), or empty
    degraded: {
      text: degraded.text || !channels.text,
      vector: degraded.vector || !channels.vector,
    },
    rerankMode,
    timings,
    ...deepOut,
    // glossary query understanding (WI-DM3): present ONLY on a hit — a miss adds
    // nothing so the no-glossary response stays byte-identical
    ...understandingOut,
    ...(bilingualOut ? { bilingual: bilingualOut } : {}),
    ...(conceptMapOut ? { conceptMap: conceptMapOut } : {}),
    // total = fused candidates before MMR top-k (so a caller can see more matches exist);
    // results.length is the returned top-k
    total: ranked.length,
    returned: results.length,
  };
}
