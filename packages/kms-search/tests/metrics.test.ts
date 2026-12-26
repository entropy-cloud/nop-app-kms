// tests/metrics.test.ts — dependency-free retrieval metric registry (mirrors the
// useful part of llamaIndex evaluation/retrieval/metrics.py plus answer-anchor coverage).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hitRate,
  mrr,
  precision,
  recall,
  averagePrecision,
  ndcg,
  answerAnchorCoverage,
  evaluateRanking,
  METRICS,
  type RankedItem,
} from '../src/metrics.ts';

const ranked: RankedItem[] = [
  { id: 'a', score: 0.9 },
  { id: 'b', score: 0.8 },
  { id: 'c', score: 0.7 },
  { id: 'd', score: 0.6 },
];
const relevant = (item: RankedItem) => item.id === 'b' || item.id === 'd';

void test('core metrics compute the expected values', () => {
  assert.equal(hitRate(ranked, relevant, 10), 1);
  assert.equal(hitRate(ranked, relevant, 1), 0);
  assert.equal(mrr(ranked, relevant, 10), 0.5);
  assert.equal(precision(ranked, relevant, 4), 0.5);
  assert.equal(recall(ranked, relevant, 2, 4), 1);
  assert.equal(averagePrecision(ranked, relevant, 2, 4), (0.5 + 0.5) / 2);
  assert.ok(ndcg(ranked, relevant, 4) > 0 && ndcg(ranked, relevant, 4) <= 1);
});

void test('answer anchor coverage checks content, not page numbers', () => {
  assert.equal(
    answerAnchorCoverage(['01 JSON-CODE\n PICTURE S9(9)'], ['01 JSON-CODE PICTURE S9(9)']),
    1,
  );
  assert.equal(answerAnchorCoverage(['unrelated text'], ['01 JSON-CODE PICTURE S9(9)']), 0);
  assert.equal(answerAnchorCoverage([], []), 0);
});

void test('evaluateRanking returns all registered pure metrics', () => {
  const out = evaluateRanking(ranked, relevant, 2, 4);
  assert.deepEqual(Object.keys(out).sort(), [
    'ap',
    'hit_rate',
    'mrr',
    'ndcg',
    'precision',
    'recall',
  ]);
  assert.deepEqual(Object.keys(METRICS).sort(), [
    'answer_anchor_coverage',
    'ap',
    'hit_rate',
    'mrr',
    'ndcg',
    'precision',
    'recall',
  ]);
});
