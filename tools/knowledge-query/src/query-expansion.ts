// src/query-expansion.ts — query-side expansions applied to the FTS match before the
// text channel runs (extracted from search.ts to keep the retrieval core under the
// max-lines cap). Three independent, config-gated blocks:
//   WI-DM3 glossary understanding — use-for query-expansion / rerank-feature
//   WI-DM4 bilingual cross-lingual — CJK query gains English counterparts on the SAME
//     FTS channel (the vector-off degradation path, not a new channel)
//   WI-DM5 concept-map neighbours — glossary term hits pull graph neighbours into the
//     FTS branches (default OFF; the eval gate decides promotion)
// STRICT no-op on a miss: no field, no branch — the response stays byte-identical
// (§3E, decision appendix D #8).

import {
  loadGlossary,
  loadBilingual,
  loadConceptMap,
  resolveGlossaryPath,
  understandQuery,
} from './glossary.ts';
import type { QueryUnderstanding } from './glossary.ts';

const CJK_QUERY_RE = /[\u4e00-\u9fff]/;

// Function words contribute little BM25 signal but still fan out a trigram term branch and
// count in rerank keyword coverage. The whole-query phrase branch below keeps exact recall;
// these words are skipped only from the OR-ed per-term branches. Modality words (shall,
// should, may, must, not) stay: NIST/规范 questions use them as meaning, not filler.
const ENGLISH_STOPWORDS = new Set(
  'a an the and or of to in on at by for with from as is are was were be been being it its this that these those which who whom whose what when where why how does do did there their but if then than so such also into about after before between during over under again further once here all any both each few more most other some only own same too very just now up out off'.split(
    ' ',
  ),
);

// ---- trigram query construction (open question #3 query-side rules) ----
// (lives here so the expansion module owns the whole query-side text pipeline without a
// circular import; search.ts re-exports it for its existing import surface)

export function buildFtsQuery(q: any): { match: string | null; terms: string[] } {
  const raw = String(q || '').trim();
  if (!raw) return { match: null, terms: [] };
  const branches = new Set();
  if (raw.length >= 3) branches.add(`"${raw.replace(/"/g, '""')}"`);
  // standalone terms under 3 chars cannot match a trigram index; the whole-query phrase
  // branch above is what preserves short code precision ("response code 05")
  const terms = raw
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !ENGLISH_STOPWORDS.has(t.toLowerCase()));
  for (const t of terms) branches.add(`"${t.replace(/"/g, '""')}"`);
  // A CJK query usually has no whitespace, so the branch above is one exact phrase that
  // only matches the full wording. FTS5's trigram tokenizer can match any 3-character
  // window; add a bounded set of windows so a reworded Chinese question still recalls.
  // (bisheng's group_keywordsOR pattern; the same idea, without the LLM keyword extractor.)
  let cjkWindows = 0;
  for (const run of raw.match(/[\u4e00-\u9fff]+/g) || []) {
    for (let i = 0; i + 3 <= run.length && cjkWindows < 12; i++) {
      branches.add(`"${run.slice(i, i + 3).replace(/"/g, '""')}"`);
      cjkWindows += 1;
    }
  }
  const match = [...branches].join(' OR ');
  return { match: match || null, terms };
}

export interface QueryExpansion {
  ftsMatch: string | null;
  terms: string[];
  rerankTerms: string[];
  understanding: QueryUnderstanding | null;
  bilingualOut: { expansions: string[] } | null;
  conceptMapOut: { expanded: string[] } | null;
}

export function expandQuery(q: string, config: any): QueryExpansion {
  const parsed = buildFtsQuery(q);
  const terms = parsed.terms;
  let ftsMatch = parsed.match;
  let rerankTerms = terms;

  // query understanding (WI-DM3): glossary hit -> append expansion branches to the FTS
  // match (use-for query-expansion) and feed expansion tokens to the rerank keyword
  // feature (use-for rerank-feature).
  let understanding: QueryUnderstanding | null = null;
  let g: ReturnType<typeof loadGlossary> = null;
  const quCfg = config.search?.queryUnderstanding;
  const glCfg = config.domain?.glossary;
  const useFor = Array.isArray(glCfg?.['use-for']) ? glCfg['use-for'].map(String) : [];
  if (quCfg?.enabled && glCfg?.enabled) {
    g = loadGlossary(resolveGlossaryPath(String(glCfg.path || '')));
    if (g) {
      understanding = understandQuery(g, q, Number(quCfg['max-expansions'] ?? 3));
      if (understanding.expansions.length) {
        const extra = understanding.expansions.map((e) => buildFtsQuery(e)).filter((x) => x.match);
        if (useFor.includes('query-expansion') && extra.length) {
          ftsMatch = [ftsMatch, ...extra.map((x) => x.match)].filter(Boolean).join(' OR ');
        }
        if (useFor.includes('rerank-feature') && extra.length) {
          rerankTerms = [...terms, ...extra.flatMap((x) => x.terms)];
        }
      }
    }
  }

  // bilingual cross-lingual expansion (WI-DM4, discussion §3B): independent of the
  // glossary switch; strict no-op when the query has no CJK or nothing matches.
  let bilingualOut: { expansions: string[] } | null = null;
  const blCfg = config.domain?.bilingual;
  if (blCfg?.enabled && blCfg?.['expand-queries'] && CJK_QUERY_RE.test(q)) {
    const bl = loadBilingual(resolveGlossaryPath(String(blCfg.path || '')));
    if (bl?.view.surfaces.size) {
      const u = understandQuery(bl.view, q, Number(quCfg?.['max-expansions'] ?? 3));
      const enExpansions = [...new Set(u.expansions.map((e) => e))].filter(
        (e) => !CJK_QUERY_RE.test(e),
      );
      if (enExpansions.length) {
        const extra = enExpansions.map((e) => buildFtsQuery(e).match).filter(Boolean);
        if (extra.length) {
          ftsMatch = [ftsMatch, ...extra].filter(Boolean).join(' OR ');
          // en tokens join the rerank keyword feature unconditionally: a zh query
          // without them scores zero keyword coverage against English text
          rerankTerms = [...rerankTerms, ...enExpansions.flatMap((e) => buildFtsQuery(e).terms)];
          bilingualOut = { expansions: enExpansions };
        }
      }
    }
  }

  // concept-map neighbour expansion (WI-DM5, default OFF): when a glossary term hit
  // has graph neighbours within `domain.conceptMap.neighbors` hops, their names join
  // the FTS branches.
  let conceptMapOut: { expanded: string[] } | null = null;
  const cmCfg = config.domain?.conceptMap;
  if (
    cmCfg?.enabled &&
    cmCfg?.['search-expansion'] === true &&
    understanding &&
    understanding.terms.length &&
    useFor.includes('query-expansion')
  ) {
    const cm = loadConceptMap(resolveGlossaryPath(String(cmCfg.path || '')));
    const hops = Math.max(1, Number(cmCfg?.neighbors ?? 1));
    if (cm?.neighbors.size && g) {
      const labelById = new Map(g.terms.map((t) => [t.id, t.en] as const));
      const frontier = understanding.terms.map((t) => t.canonical);
      const seen = new Set(frontier);
      let ring = [...frontier];
      for (let hop = 0; hop < hops; hop++) {
        const next: string[] = [];
        for (const id of ring) {
          for (const nb of cm.neighbors.get(id) ?? []) {
            if (!seen.has(nb)) {
              seen.add(nb);
              next.push(nb);
            }
          }
        }
        ring = next;
      }
      const names = ring
        .map((id) => labelById.get(id))
        .filter((x): x is string => Boolean(x) && !ftsMatch?.includes(String(x)));
      if (names.length) {
        const extra = names.map((e) => buildFtsQuery(e).match).filter(Boolean);
        if (extra.length) {
          ftsMatch = [ftsMatch, ...extra].filter(Boolean).join(' OR ');
          rerankTerms = [...rerankTerms, ...names.flatMap((e) => buildFtsQuery(e).terms)];
          conceptMapOut = { expanded: names };
        }
      }
    }
  }

  return { ftsMatch, terms, rerankTerms, understanding, bilingualOut, conceptMapOut };
}
