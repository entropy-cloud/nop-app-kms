// benchmark-check.test.mjs — analysis-benchmark-v1 结构校验（G3-WI6）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SCHEMA, validateBenchmark } from '../benchmark-check.mjs';

const question = () => ({
  id: 'Q1',
  question: '一个足够长的业务问题？',
  evidence: ['O', 'M'],
  answerForm: 'table: entity | module',
  replay: 'node -e "console.log(1)"',
  expect: ['1'],
});

test('合法基准集合通过', () => {
  assert.deepEqual(validateBenchmark({ schema: SCHEMA, project: 'p', questions: [question()] }), []);
});

test('真实 erp 11 题集合通过校验', () => {
  const data = JSON.parse(readFileSync(
    new URL('../../docs/analysis/2026-12-22-0730-erp-deep-question-benchmark.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateBenchmark(data), []);
  assert.equal(data.questions.length, 11);
});

test('非法：schema/键/重复 id/证据面不足/缺 replay', () => {
  const base = { schema: SCHEMA, project: 'p', questions: [question()] };
  assert.match(validateBenchmark({ ...base, schema: 'x' }).join('\n'), /schema/);
  assert.match(validateBenchmark({ ...base, extra: 1 }).join('\n'), /未知键/);
  assert.match(validateBenchmark({ ...base, questions: [] }).join('\n'), /questions/);
  assert.match(validateBenchmark({ ...base, project: '' }).join('\n'), /project/);
  const dup = { ...base, questions: [question(), question()] };
  assert.match(validateBenchmark(dup).join('\n'), /重复/);
  const oneSurface = { ...base, questions: [{ ...question(), evidence: ['O', 'O'] }] };
  assert.match(validateBenchmark(oneSurface).join('\n'), /证据面|不得重复/);
  const noReplay = { ...base, questions: [{ ...question(), replay: '' }] };
  assert.match(validateBenchmark(noReplay).join('\n'), /replay/);
  const badId = { ...base, questions: [{ ...question(), id: 'X1' }] };
  assert.match(validateBenchmark(badId).join('\n'), /id/);
  assert.match(validateBenchmark(null).join('\n'), /顶层必须是对象/);
});
