// src/metrics.ts — dependency-free retrieval metric registry.
//
// Mirrors the useful part of llamaIndex's evaluation/retrieval/metrics.py (hit_rate,
// mrr, precision, recall, ap, ndcg) plus KMS's own answer-anchor coverage: the question
// is not "was a page hit" but "does the returned context contain the answer facts".
// Pure functions; no LLM and no index access.

export interface RankedItem {
  id: string;
  score?: number;
}

export type Relevance = (item: RankedItem, rank: number) => boolean;

const top = (ranked: RankedItem[], k: number) => ranked.slice(0, Math.max(1, k));

export function hitRate(ranked: RankedItem[], relevant: Relevance, k = 10): number {
  const head = top(ranked, k);
  return head.some((item, i) => relevant(item, i + 1)) ? 1 : 0;
}

export function mrr(ranked: RankedItem[], relevant: Relevance, k = 10): number {
  const head = top(ranked, k);
  for (let i = 0; i < head.length; i++) if (relevant(head[i], i + 1)) return 1 / (i + 1);
  return 0;
}

export function precision(ranked: RankedItem[], relevant: Relevance, k = 10): number {
  const head = top(ranked, k);
  if (!head.length) return 0;
  return head.filter((item, i) => relevant(item, i + 1)).length / head.length;
}

export function recall(
  ranked: RankedItem[],
  relevant: Relevance,
  totalRelevant: number,
  k = 10,
): number {
  if (totalRelevant <= 0) return 0;
  return top(ranked, k).filter((item, i) => relevant(item, i + 1)).length / totalRelevant;
}

export function averagePrecision(
  ranked: RankedItem[],
  relevant: Relevance,
  totalRelevant: number,
  k = 10,
): number {
  if (totalRelevant <= 0) return 0;
  const head = top(ranked, k);
  let hits = 0;
  let sum = 0;
  for (let i = 0; i < head.length; i++) {
    if (relevant(head[i], i + 1)) {
      hits += 1;
      sum += hits / (i + 1);
    }
  }
  return sum / Math.min(totalRelevant, k);
}

export function ndcg(ranked: RankedItem[], relevant: Relevance, k = 10): number {
  const head = top(ranked, k);
  let dcg = 0;
  for (let i = 0; i < head.length; i++) {
    if (relevant(head[i], i + 1)) dcg += 1 / Math.log2(i + 2);
  }
  let ideal = 0;
  for (let i = 0; i < Math.min(k, head.length); i++) ideal += 1 / Math.log2(i + 2);
  return ideal > 0 ? dcg / ideal : 0;
}

/** KMS-specific: are the defining sentences present in the returned contexts? */
export function answerAnchorCoverage(contexts: string[], anchors: string[]): number {
  if (!anchors.length) return 0;
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const blob = norm(contexts.join('\n'));
  return anchors.filter((a) => blob.includes(norm(a))).length / anchors.length;
}

export const METRICS = Object.freeze({
  hit_rate: hitRate,
  mrr,
  precision,
  recall,
  ap: averagePrecision,
  ndcg,
  answer_anchor_coverage: answerAnchorCoverage,
} as const);

export function evaluateRanking(
  ranked: RankedItem[],
  relevant: Relevance,
  totalRelevant: number,
  k = 10,
): Record<string, number> {
  return {
    hit_rate: hitRate(ranked, relevant, k),
    mrr: mrr(ranked, relevant, k),
    precision: precision(ranked, relevant, k),
    recall: recall(ranked, relevant, totalRelevant, k),
    ap: averagePrecision(ranked, relevant, totalRelevant, k),
    ndcg: ndcg(ranked, relevant, k),
  };
}
