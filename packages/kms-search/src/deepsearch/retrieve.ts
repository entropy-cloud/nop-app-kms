// src/deepsearch/retrieve.ts — deterministic query execution behind the retrieve node
// (design §3). Stateless by contract: reads nothing from the graph state except what is
// passed in, returns partials the engines fold through the shared reducers.
//
// Every query runs through the EXISTING dual-channel search() (FTS5 + vector, fusion,
// MMR, rerank), with the caller's filter pushed down verbatim
// (deepsearch.retrieval.inherit-filter). WI-DS2 additions: per-round query budgeting and
// zero-hit reporting; full-chapter recovery stays in the expand-evidence node.

import { search } from '../search.ts';
import { graphSeedDocs } from '../graph.ts';
import type { CandidateInfo, Evidence, QueryRecord } from './state.ts';

export interface RetrievalOutcome {
  records: QueryRecord[];
  newEvidence: Omit<Evidence, 'n'>[]; // without final n — the reducer numbers them
  candidates: Map<number, CandidateInfo>;
}

function detectLang(q: string): 'zh' | 'en' | 'other' {
  if (/[\u4e00-\u9fff]/.test(q)) return 'zh';
  if (/[a-z]/i.test(q)) return 'en';
  return 'other';
}

export async function runQueries(
  queries: { aspect?: string; q: string; doc?: string }[],
  deps: {
    store: any;
    embedder: any;
    config: any;
    filter: unknown;
    limit: number;
    round?: number;
    vectors?: Map<number, Float32Array> | null;
    log?: (...m: string[]) => void;
    signal?: AbortSignal;
  },
): Promise<RetrievalOutcome> {
  const { store, embedder, config, filter, limit, vectors, log, signal } = deps;
  const outcome: RetrievalOutcome = { records: [], newEvidence: [], candidates: new Map() };
  const hydrate = store.db.prepare(
    'SELECT id, doc, chapter_file, kind, ord, title, text, text_hash, pages FROM chunks WHERE id = ?',
  );
  type HydratedRow = {
    id: number;
    doc: string;
    chapter_file: string;
    kind: string;
    ord: number;
    title: string | null;
    text: string;
    text_hash: string;
    pages: string;
  };

  // graph seeds (improvement design §3, WI-G2): rounds 1-2 gain up to 2 doc-filtered
  // runs of the first query against typed-edge structure neighbours. The evidence gate
  // and caps below apply unchanged — a seed is just another query with a narrower net.
  const effective: { aspect?: string; q: string; doc?: string }[] = [...queries];
  const round = deps.round ?? 1;
  if (round <= 2 && queries.length) {
    for (const doc of graphSeedDocs(config, queries[0].q)) {
      if (effective.length >= queries.length + 2) break;
      effective.push({ aspect: 'graph-seed', q: queries[0].q, doc });
    }
  }
  for (const { aspect, q, doc: docFilter } of effective) {
    const appliedFilter = docFilter
      ? { ...((filter as Record<string, unknown> | null) ?? {}), doc: docFilter }
      : filter;
    const result = await search(
      store,
      embedder,
      config,
      { q, limit, filter: appliedFilter ?? undefined, debug: true },
      { vectors: vectors || undefined, log, signal },
    );
    // evidence quality gate (deployment design §3, WI-S2): hits below the floor are
    // incidental matches, not evidence. Without it a corpus-external question keeps
    // "finding" noise, and the unanswerable degradation (deepsearch design §9) can
    // never fire because every round looks productive. Same anchor as search.deep
    // seed-min-score; reported hit counts reflect ADMITTED hits so the assess prompt
    // and the zeroRounds convergence stay truthful.
    const minScore = Number(config.deepsearch?.retrieval?.['min-evidence-score'] ?? 0.35);
    const admitted = result.results.filter((hit: any) => (hit.score || 0) >= minScore);
    outcome.records.push({ q, lang: detectLang(q), hitCount: admitted.length, aspect });
    for (const hit of admitted) {
      const id = Number(hit.debug?.id);
      if (!Number.isFinite(id)) continue;
      const row = hydrate.get(id) as HydratedRow | undefined;
      if (!row) continue;
      const pages: number[] = JSON.parse(row.pages || '[]');
      outcome.newEvidence.push({
        chunkId: id,
        doc: row.doc,
        chapter: row.chapter_file,
        ord: row.ord || 0,
        kind: row.kind || 'text',
        title: row.title || '',
        pages,
        textHash: row.text_hash || '',
        snippet: (hit.text_snippet || '').slice(0, 320),
        fullText: row.text || '',
        via: q,
      });
      if (!outcome.candidates.has(id)) {
        outcome.candidates.set(id, {
          doc: row.doc,
          chapter: row.chapter_file,
          ord: row.ord || 0,
          kind: row.kind || 'text',
          score: hit.score || 0,
          channels: hit.debug?.channels || {},
        });
      }
    }
  }
  return outcome;
}

// First round uses the wider seed budget; refine rounds cap per-query.
export function retrievalLimit(config: any, round: number): number {
  const retrieval = config.deepsearch?.retrieval || {};
  const perRoundK = Number(retrieval['per-query-k']) || 6;
  const seedK = Number(retrieval['seed-k']) || 8;
  return round <= 1 ? seedK : perRoundK;
}
