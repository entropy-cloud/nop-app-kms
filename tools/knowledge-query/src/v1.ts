// src/v1.ts — the /v1 additive contract (deployment design §2): guidance block, unified
// error taxonomy, and classification helpers. Old routes never import anything here —
// their bytes stay frozen (roadmap invariant 1); /v1 responses may add fields freely.
//
// Everything in guidance is deterministic (glossary + bilingual view + concept map + hit
// metadata, zero LLM); absent fields are omitted, never placeholdered (design §2.3).

import { FilterError } from './search.ts';
import { LlmError } from './deepsearch/llm.ts';
import {
  loadGlossary,
  loadConceptMap,
  loadBilingual,
  resolveGlossaryPath,
  normalizeKey,
  understandQuery,
  type LoadedGlossary,
  type LoadedBilingual,
  type LoadedConceptMap,
  type QueryUnderstanding,
} from './glossary.ts';
import { graphDigForQuery, graphRelatedForQuery } from './graph.ts';

// coverage thresholds (plan WI-A1, anchored to the deepsearch seed-min-score convention):
// empty result set or weak top hit -> sparse; strong top hit -> direct; between -> related
const COVERAGE_DIRECT = 0.6;
const COVERAGE_SPARSE = 0.5;

export type Coverage = 'direct' | 'related' | 'sparse';

export function judgeCoverage(results: { score: number }[] | null | undefined): Coverage {
  const top = results && results.length ? results[0].score : 0;
  if (!results || !results.length || top < COVERAGE_SPARSE) return 'sparse';
  return top >= COVERAGE_DIRECT ? 'direct' : 'related';
}

// related_terms (≤5): glossary surfaces the query hit + their concept-map 1-hop
// neighbours, deduped; surfaces already present in the query are dropped first
export function collectRelatedTerms(
  glossary: LoadedGlossary,
  understanding: QueryUnderstanding,
  conceptMap: LoadedConceptMap | null,
  q: string,
  cap = 5,
): string[] {
  const norm = normalizeKey(q);
  const byId = new Map(glossary.terms.map((t) => [t.id, t]));
  const out: string[] = [];
  const push = (id: string) => {
    const term = byId.get(id);
    const surface = term?.en || id.replace(/^term:/, '');
    const key = normalizeKey(surface);
    if (!key || norm.includes(key) || out.some((s) => normalizeKey(s) === key)) return;
    if (out.length < cap) out.push(surface);
  };
  for (const hit of understanding.terms) {
    push(hit.canonical);
    const neighbours = conceptMap?.neighbors.get(hit.canonical.replace(/^term:/, '')) ?? [];
    for (const n of neighbours) {
      if (out.length >= cap) break;
      push(n);
    }
  }
  return out;
}

// follow_ups (≤3): deterministic question templates from the top hits' chapter titles —
// the agent reads one and knows where the next query goes without another catalog round
export function buildFollowUps(results: { doc: string; title: string }[], cap = 3): string[] {
  const out: string[] = [];
  for (const r of results) {
    if (!r.title) continue;
    const t = `"${r.title}" (${r.doc}) — full definition and usage`;
    if (out.includes(t)) continue;
    out.push(t);
    if (out.length >= cap) break;
  }
  return out;
}

export function buildDigDeeper(
  results: { doc: string; chapter_file: string; pages: number[] | null }[],
  cap = 3,
): { doc: string; chapter: string | null; pages: number[] | null }[] {
  const seen = new Set<string>();
  const out: { doc: string; chapter: string | null; pages: number[] | null }[] = [];
  for (const r of results) {
    const key = `${r.doc}#${r.chapter_file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ doc: r.doc, chapter: r.chapter_file, pages: r.pages ?? null });
    if (out.length >= cap) break;
  }
  return out;
}

// filters_seen: echo of the flat equality filters the request actually applied, so an
// agent can narrow ("org=acme came back — try adding system=...")
export function echoFilters(flat: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['class', 'org', 'system', 'kind', 'doc', 'chapter']) {
    const v = flat[k];
    if (v) out[k] = v;
  }
  return out;
}

export interface Guidance {
  coverage: Coverage;
  honest_empty?: boolean;
  corpus_external?: boolean;
  note?: string;
  related_terms?: string[];
  follow_ups?: string[];
  dig_deeper?: { doc: string; chapter: string | null; pages: number[] | null }[];
  filters_seen: Record<string, string>;
}

const HONEST_EMPTY_NOTE =
  'no strong corpus evidence for this question; results suppressed rather than guessed';

// Corpus-external probe (deployment design §3, WI-S2): does the corpus' own metadata
// (title + chapter summary of the top hits) show ANY lexical grip on the query's
// alphabetic content? Digit codes ("2030", "5411") never decide: real metadata rarely
// lists them, and a number match is meaningless without the words around it. Glossary /
// bilingual expansions join the token set so acronym queries (category-code -> category manual
// code) get their metadata grip. Verdict surfaces as guidance.corpus_external — a FLAG,
// never result suppression: on this corpus a weak-scored hit is often the right document
// (the category-code 5411 case scores 0.44 onto the category manual), so suppressing would
// destroy correct answer paths; the flag lets an honest client disbelieve weak evidence.
export function detectCorpusExternal(
  q: string,
  results: { score: number; title: string | null; summary_snippet?: string }[],
  expansions: string[] = [],
): boolean {
  if (!results.length) return false;
  // No score exemption: on the vector channel the rerank composite saturates for ANY
  // query (a fabricated brand scored 0.77), so scores cannot veto the lexical verdict.
  // A grip failure IS the honest signal; the flag never suppresses results, so a rare
  // body-only match being flagged costs an agent one extra look, not an answer.
  const tokens = [
    ...new Set((q.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []).map(normalizeKey).filter(Boolean)),
  ];
  if (!tokens.length) return false;
  // expansions only count as grip when they are MULTI-WORD: single dictionary words
  // ("payment", "regulatory") grip nearly any metadata in the domain and would defeat
  // the probe for genuinely absent topics; multi-word surfaces ("category code
  // code", "reversal advice") are specific enough to certify topical grip
  const specific = (e: string) => {
    const k = normalizeKey(e);
    return k.includes(' ');
  };
  const candidates = [...tokens, ...expansions.filter(specific).map((e) => normalizeKey(e))];
  const metadata = results
    .slice(0, 3)
    .map((r) => `${r.title ?? ''} ${r.summary_snippet ?? ''}`.toLowerCase());
  const grip = candidates.some((token) => metadata.some((text) => text.includes(token)));
  return !grip;
}

export function buildGuidance(
  q: string,
  results: {
    score: number;
    doc: string;
    chapter_file: string;
    title: string;
    pages: number[] | null;
    summary_snippet?: string;
  }[],
  flatFilter: Record<string, string | undefined>,
  config: any,
): Guidance {
  const glCfg = config?.domain?.glossary;
  const glossary = glCfg?.enabled
    ? loadGlossary(resolveGlossaryPath(String(glCfg.path || '')))
    : null;
  const cmCfg = config?.domain?.conceptMap;
  const cmap = cmCfg?.enabled
    ? loadConceptMap(resolveGlossaryPath(String(cmCfg.path || '')))
    : null;
  const bCfg = config?.domain?.bilingual;
  const bilingual = bCfg?.enabled
    ? loadBilingual(resolveGlossaryPath(String(bCfg.path || '')))
    : null;

  // related_terms: glossary hits first; a CJK query the glossary missed but the
  // bilingual table understood still earns its English counterparts here
  let related: string[] = [];
  const understanding = glossary ? understandQuery(glossary, q, 3) : null;
  if (glossary && understanding?.terms.length) {
    related = collectRelatedTerms(glossary, understanding, cmap, q);
  } else if (bilingual) {
    related = collectBilingualRelated(bilingual, q, cmap);
  }

  const guidance: Guidance = {
    coverage: judgeCoverage(results),
    filters_seen: echoFilters(flatFilter),
  };
  // honest-empty flag (WI-S2): a naturally empty result set is itself the honest answer —
  // mark it so a client can distinguish "no evidence" from "search broke"
  if (!results.length) {
    guidance.honest_empty = true;
    guidance.note = HONEST_EMPTY_NOTE;
  } else {
    const expansions = [
      ...(understanding?.expansions ?? []),
      ...(related.length || !bilingual ? [] : collectBilingualRelated(bilingual, q, cmap)),
    ];
    if (detectCorpusExternal(q, results, expansions)) {
      guidance.corpus_external = true;
      guidance.note =
        'no corpus metadata shows lexical grip on this question; the hits below are weak incidental matches';
    }
  }
  // graph enrichment (improvement design §3): typed-edge neighbours of the query's
  // glossary terms widen related_terms and take a dig_deeper slot (query-side — works
  // whether or not structure chunks are in the candidate set). A no-op when the concept
  // map is disabled (byte-identical legacy behaviour).
  related = graphRelatedForQuery(config, q, related);
  if (related.length) guidance.related_terms = related;

  const followUps = buildFollowUps(results);
  if (followUps.length) guidance.follow_ups = followUps;
  const dig = buildDigDeeper(results);
  // navigation-first slot allocation: up to two chapter-anchored hits keep their
  // slots, a typed-edge graph neighbour takes the next slot (it beats the 3rd
  // near-duplicate chapter hit as a "read next" pointer), then leftovers backfill.
  // Query-side: fires even on an empty result set — arguably most valuable there.
  const insertAt = Math.min(2, dig.length);
  const taken = new Set(dig.map((d) => d.doc));
  const room = Math.max(0, 3 - insertAt);
  const chosen = graphDigForQuery(config, q, room).filter((g) => !taken.has(g.doc));
  dig.splice(insertAt, 0, ...chosen);
  if (dig.length) guidance.dig_deeper = dig.slice(0, 3);
  return guidance;
}

// bilingual fallback (WI-DM4 view): zh hits in the query map to their en counterparts,
// optionally widened by concept-map neighbours over the glossary id space
function collectBilingualRelated(
  bilingual: LoadedBilingual,
  q: string,
  cmap: LoadedConceptMap | null,
  cap = 5,
): string[] {
  const understanding = understandQuery(bilingual.view, q, 3);
  if (!understanding.terms.length) return [];
  const norm = normalizeKey(q);
  const out: string[] = [];
  for (const hit of understanding.terms) {
    const pair = bilingual.pairs.find((p) => normalizeKey(p['zh-Hans']) === hit.surface);
    const surface = pair?.en;
    if (
      surface &&
      !norm.includes(normalizeKey(surface)) &&
      !out.includes(surface) &&
      out.length < cap
    )
      out.push(surface);
    const id = surface ? `term:${normalizeKey(surface)}` : null;
    const neighbours = id ? (cmap?.neighbors.get(id) ?? []) : [];
    for (const n of neighbours) {
      if (out.length >= cap) break;
      const term = n.replace(/^term:/, '');
      if (!norm.includes(term) && !out.includes(term)) out.push(term);
    }
  }
  return out;
}

// ---- error taxonomy (design §2.1) ----

export const ERROR_CODES: Record<number, string> = {
  400: 'invalid-parameter',
  401: 'auth-required',
  403: 'permission-denied',
  404: 'not-found',
  409: 'index-mismatch',
  429: 'rate-limited',
  503: 'index-not-ready',
};

export function codeForStatus(status: number, fallback = 'internal-error'): string {
  return ERROR_CODES[status] ?? fallback;
}

export function sendV1Error(
  res: any,
  status: number,
  code: string,
  message: string,
  detail?: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = {
    error: { code, message, ...(detail !== undefined ? { detail } : {}) },
  };
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

// Map a thrown error onto the /v1 taxonomy. LlmError with a non-client kind is the
// documented 503 llm-unavailable (deployment design §2.1; deepsearch design §9
// degradation) — the fix for the ledger #11-#15 500s. FilterError is a 400.
export function classifyThrown(e: unknown): { status: number; code: string; message: string } {
  if (e instanceof FilterError)
    return { status: 400, code: 'invalid-parameter', message: e.message };
  if (e instanceof LlmError) {
    if (e.kind === 'aborted') return { status: 499, code: 'client-closed', message: e.message };
    const prefix = e.kind === 'shape' || e.kind === 'config' ? 'llm endpoint misconfigured: ' : '';
    return { status: 503, code: 'llm-unavailable', message: `${prefix}${e.message}` };
  }
  return { status: 500, code: 'internal-error', message: 'internal error' };
}
