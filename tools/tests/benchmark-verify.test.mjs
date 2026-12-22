// benchmark-verify.test.mjs — replay harness（G3-WI7）。
//
// 真实 replay 会读取 analyzed/ 下的大索引，因此最后一题用真实命令；其余用 stub run。

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyBenchmark } from '../benchmark-verify.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = fileURLToPath(new URL('../benchmark-verify.mjs', import.meta.url));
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

// ---- --record 模式（CLI 级） ----

const runCli = (args, options = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', ...options });
const q = (id, replay, expect) => ({ id, question: '一个足够长的测试业务问题？', evidence: ['A', 'B'], answerForm: 'table: a | b', replay, expect });
const fixtureBenchmark = () => ({
  schema: 'analysis-benchmark-v1',
  project: 'test-project',
  questions: [
    q('Q1', `node -e "console.log('alpha=1')"`, ['alpha=1']),
    q('Q2', 'node -e "process.exit(3)"', ['beta=2']),
  ],
});
const WORK = mkdtempSync(join(ROOT, '_tmp', 'benchmark-verify-test-'));
const writeBenchmark = (name, data) => {
  const p = join(WORK, name);
  writeFileSync(p, JSON.stringify(data));
  return p;
};
after(() => rmSync(WORK, { recursive: true, force: true }));

test('CLI 默认 stdout 逐字不变且不写文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-verify-default-'));
  const bench = fileURLToPath(new URL('../../docs/analysis/2026-12-22-0730-erp-deep-question-benchmark.json', import.meta.url));
  const r = runCli(['--benchmark', bench], { cwd: dir });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `[benchmark-verify] ${bench}: OK（11 题）\n`);
  assert.equal(r.stderr, '');
  assert.deepEqual(readdirSync(dir), []);
  rmSync(dir, { recursive: true, force: true });
});

test('--record 写 benchmark-replay-v1：逐题 exit/expect/stdout/stderr 与失败题 ok=false', () => {
  const bench = writeBenchmark('bench.json', fixtureBenchmark());
  const rec = join(WORK, 'replay.json');
  const r = runCli(['--benchmark', bench, '--record', rec]);
  assert.equal(r.status, 1);
  const record = JSON.parse(readFileSync(rec, 'utf8'));
  assert.equal(record.schema, 'benchmark-replay-v1');
  assert.equal(record.project, 'test-project');
  assert.ok(record.benchmark.startsWith('_tmp/benchmark-verify-test-'), record.benchmark);
  assert.equal(record.questions.length, 2);
  assert.deepEqual(record.questions.map((x) => x.id), ['Q1', 'Q2']);
  assert.equal(record.questions[0].ok, true);
  assert.equal(record.questions[0].exit, 0);
  assert.deepEqual(record.questions[0].expect, [{ token: 'alpha=1', found: true }]);
  assert.equal(record.questions[0].stdout.trim(), 'alpha=1');
  assert.equal(record.questions[0].stderr, '');
  assert.equal(record.questions[1].ok, false);
  assert.equal(record.questions[1].exit, 3);
  assert.deepEqual(record.questions[1].expect, [{ token: 'beta=2', found: false }]);
  assert.ok(record.questions[1].errors.includes('replay-exit:3'));
});

test('--only 只记录所选题', () => {
  const bench = writeBenchmark('only-bench.json', fixtureBenchmark());
  const rec = join(WORK, 'only-replay.json');
  const r = runCli(['--benchmark', bench, '--only', 'Q1', '--record', rec]);
  assert.equal(r.status, 0);
  const record = JSON.parse(readFileSync(rec, 'utf8'));
  assert.deepEqual(record.questions.map((x) => x.id), ['Q1']);
});

test('非法 benchmark 不写 record 且 exit 1', () => {
  const bad = fixtureBenchmark();
  bad.questions[0].evidence = ['A'];
  const bench = writeBenchmark('bad-bench.json', bad);
  const rec = join(WORK, 'bad-replay.json');
  const r = runCli(['--benchmark', bench, '--record', rec]);
  assert.equal(r.status, 1);
  assert.equal(existsSync(rec), false);
});

test('--record 缺参数 exit 2', () => {
  const bench = writeBenchmark('missing-arg-bench.json', fixtureBenchmark());
  const r = runCli(['--benchmark', bench, '--record']);
  assert.equal(r.status, 2);
});

test('--record 路径不在 _tmp/ 下 exit 2 且不写文件', () => {
  const bench = writeBenchmark('outside-bench.json', fixtureBenchmark());
  const outside = join(ROOT, `benchmark-verify-outside-${process.pid}.json`);
  const r = runCli(['--benchmark', bench, '--record', outside]);
  assert.equal(r.status, 2);
  assert.equal(existsSync(outside), false);
  const traversal = join(WORK, '..', '..', `benchmark-verify-traversal-${process.pid}.json`);
  const r2 = runCli(['--benchmark', bench, '--record', traversal]);
  assert.equal(r2.status, 2);
  assert.equal(existsSync(traversal), false);
});

test('--json --record 两者都生效', () => {
  const bench = writeBenchmark('json-bench.json', fixtureBenchmark());
  const rec = join(WORK, 'json-replay.json');
  const r = runCli(['--benchmark', bench, '--json', '--record', rec]);
  assert.equal(r.status, 1);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.results.length, 2);
  assert.equal(parsed.ok, false);
  assert.equal(existsSync(rec), true);
  assert.equal(JSON.parse(readFileSync(rec, 'utf8')).questions.length, 2);
});
