// benchmark-verify.test.mjs — replay harness（G3-WI7）。
//
// 真实 replay 会读取 analyzed/ 下的大索引，因此最后一题用真实命令；其余用 stub run。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { verifyBenchmark } from '../benchmark-verify.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const benchmark = () => JSON.parse(readFileSync(new URL('../../docs/analysis/2026-12-22-0730-erp-deep-question-benchmark.json', import.meta.url), 'utf8'));
const stub = (stdout, status = 0) => () => ({ status, stdout, stderr: '' });
const allExpected = (data) => data.questions.map((q) => q.expect.join('\n')).join('\n');

test('stub：全部 expect 命中 → ok', () => {
  const data = benchmark();
  const r = verifyBenchmark(data, { run: stub(allExpected(data)) });
  assert.equal(r.ok, true);
  assert.equal(r.results.length, 11);
});

test('篡改一个声明数字 → 只该题失败并指出 id', () => {
  const data = benchmark();
  data.questions[0].expect = ['999999'];
  const r = verifyBenchmark(data, { run: stub(allExpected(benchmark())) });
  assert.equal(r.ok, false);
  assert.equal(r.results[0].id, data.questions[0].id);
  assert.deepEqual(r.results[0].errors, ['missing:999999']);
});

test('replay 非零退出 → 失败并记录退出码', () => {
  const data = benchmark();
  const r = verifyBenchmark(data, { run: stub('', 3) });
  assert.equal(r.ok, false);
  assert.ok(r.results.every((x) => x.errors.includes('replay-exit:3')));
});

test('only：只执行指定的题', () => {
  const data = benchmark();
  const r = verifyBenchmark(data, { run: stub(allExpected(data)), only: ['Q11'] });
  assert.deepEqual(r.results.map((x) => x.id), ['Q11']);
});

test('schema 非法 → 不执行任何 replay', () => {
  const data = benchmark();
  data.questions[0].evidence = ['O'];
  let calls = 0;
  const r = verifyBenchmark(data, { run: () => { calls++; return { status: 0, stdout: '', stderr: '' }; } });
  assert.equal(calls, 0);
  assert.ok(r.schemaErrors.length > 0);
});

test('真实 11 题 replay 全部通过', () => {
  const r = verifyBenchmark(benchmark(), { cwd: ROOT });
  const bad = r.results.filter((x) => !x.ok);
  assert.equal(r.ok, true, JSON.stringify(bad).slice(0, 800));
  assert.equal(r.results.length, 11);
});
