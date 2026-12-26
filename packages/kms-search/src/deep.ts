// src/deep.ts — deepsearch: deterministic pseudo-relevance feedback over the vector
// channel (design S10). Deliberately NOT query rewriting by an LLM: design principle 4
// keeps judgment out of this service, so expansion is a pure function of the seed set.
//
// Pipeline:
//   1. seed pass     — the user query is embedded once and run against the vector channel.
//   2. seed set      — the top-scoring chunks above `seed-min-score` become pseudo-relevant
//                      anchors for the request.
//   3. expansion     — each seed contributes its title / breadcrumb / keywords / leading
//                      snippet terms; the strongest terms are packed into a small number
//                      of follow-up queries (never LLM-authored, never free text).
//   4. expansion pass— every follow-up query is embedded and run through the SAME
//                      pre-filter, so expansion can never escape the caller's filter scope.
//   5. fusion        — seed and expansion passes are combined with weighted RRF, alongside
//                      whatever the text channel already produced.
//   6. neighbours    — siblings of the surviving hits (same chapter, adjacent ord) are
//                      pulled in as extra candidates, recovering answers that a chunk split
//                      cut in half.
//
//   The result is a superset request: deepsearch can surface material the single-pass
//   hybrid ranking left out, and it degrades to the plain hybrid search whenever the vector
//   channel or the seed set is unavailable.

const DEFAULT_DEEP = {
  'seed-k': 8,
  'seed-min-score': 0.35,
  expansion: 'titles',
  'max-terms': 12,
  'max-expansions': 3,
  weights: { seed: 0.35, expansion: 0.65 },
  neighbors: 1,
};

export function deepConfig(config: any, override: any): any {
  const base = { ...DEFAULT_DEEP, ...(config.search?.deep || {}) };
  const deep = { ...base, ...(override || {}) };
  deep.weights = { ...base.weights, ...(override?.weights || {}) };
  return deep;
}

// Words that describe the document rather than its subject: they appear in every seed and
// therefore carry no retrieval signal, so they are dropped from an expansion query.
const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'of',
  'for',
  'to',
  'in',
  'on',
  'by',
  'is',
  'are',
  'be',
  'this',
  'that',
  'these',
  'those',
  'it',
  'as',
  'at',
  'from',
  'with',
  'or',
  'shall',
  'must',
  'may',
  'will',
  'which',
  'when',
  'not',
  'but',
  'all',
  'any',
  'each',
  'if',
  'than',
  'then',
  'there',
  'their',
  'has',
  'have',
  'was',
  'were',
  'been',
  'such',
  'other',
  'more',
  'most',
]);

// Cheap, deterministic term scoring: frequency weighted by a mild length preference, with
// the seed's own cosine carried along so a strong anchor can promote its rare terms.
function tokenize(text: any): string[] {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9一-鿿]+/)
    .filter((t) => t.length >= 2);
}

// Vector-channel hits carry the cosine in `raw`; hydrated/fused items carry a normalized
// `score`. Seeds are read before fusion, so accept both spellings rather than silently
// dropping every seed on a property-name mismatch.
function seedScore(hit: any): number {
  const n = Number(hit?.raw ?? hit?.score);
  return Number.isFinite(n) ? n : 0;
}

function extractTerms(seeds: any[], mode: any, maxTerms: number): string[] {
  const score = new Map();
  const bump = (term: string, weight: number) => {
    if (!term || term.length < 2) return;
    if (STOPWORDS.has(term)) return;
    if (/^\d+$/.test(term) && term.length < 3) return;
    score.set(term, (score.get(term) || 0) + weight);
  };

  for (const s of seeds) {
    const w = seedScore(s) > 0 ? seedScore(s) : 0.5;
    for (const t of tokenize(s.title)) bump(t, 3 * w);
    for (const t of (s.breadcrumb || []).flatMap((b: unknown) => tokenize(b))) bump(t, 1.5 * w);
    for (const t of (s.keywords || []).flatMap((k: unknown) => tokenize(k))) bump(t, 2 * w);
    if (mode !== 'titles') {
      const body = tokenize(s.text || '');
      const seen = new Set();
      for (const t of body) {
        if (seen.has(t)) continue;
        seen.add(t);
        bump(t, w);
      }
    }
  }

  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxTerms)
    .map(([term]) => term);
}

// The seeds already contain the vocabulary of the neighbourhood; the follow-up queries are
// combinations of that vocabulary, never the seed text verbatim (which would just re-run
// the same query and waste an embedding round-trip).
export function buildExpansions(seeds: any[], cfg: any): { queries: string[]; terms: string[] } {
  const terms = extractTerms(seeds, cfg.expansion, cfg['max-terms']);
  if (terms.length < 2) return { queries: [], terms };
  const queries = [];
  const perQuery = Math.max(2, Math.ceil(terms.length / Math.max(1, cfg['max-expansions'])));
  for (let i = 0; i < cfg['max-expansions']; i++) {
    const slice = terms.slice(i * perQuery, (i + 1) * perQuery);
    if (slice.length >= 2) queries.push(slice.join(' '));
  }
  // A single query carrying every term is the broadest formulation; keep it when there is
  // room, because it is the one most likely to reach material no individual term hits.
  if (queries.length < cfg['max-expansions'] && terms.length >= 4) {
    queries.push(terms.slice(0, Math.ceil(cfg['max-terms'] * 0.75)).join(' '));
  }
  return { queries: [...new Set(queries)], terms };
}

// Sibling chunks of the hits, used to repair chunk splits. Restricted to the same chapter
// so a neighbour is always about the same subject.
export function neighborIds(store: any, hitIds: number[], neighbors: number): number[] {
  if (!neighbors || !hitIds.length) return [];
  const ids = [];
  const anchor = store.db.prepare(
    'SELECT id, doc, chapter_file, kind, ord FROM chunks WHERE id = ?',
  );
  const sibling = store.db.prepare(
    'SELECT id FROM chunks WHERE doc = ? AND chapter_file = ? AND kind = ? AND ord BETWEEN ? AND ?',
  );
  // one anchor at a time: the statement takes a single id, so the ids must not be spread
  // over the bind parameters
  for (const id of hitIds) {
    const row = anchor.get(id);
    if (!row) continue;
    for (const r of sibling.all(
      row.doc,
      row.chapter_file,
      row.kind,
      row.ord - neighbors,
      row.ord + neighbors,
    )) {
      if (r.id !== row.id) ids.push(r.id);
    }
  }
  return [...new Set(ids)];
}

// Selects the seed set: strongest chunks from the seed vector pass above the floor.
export function pickSeeds(ranked: any[], cfg: any): any[] {
  return ranked.filter((r: any) => seedScore(r) >= cfg['seed-min-score']).slice(0, cfg['seed-k']);
}
