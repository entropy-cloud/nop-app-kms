// check-answer-record.test.mjs — 答案记录覆盖检查器的失败面（不评价答案语义）。

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../check-answer-record.mjs', import.meta.url));
const DOC = 'docs/architecture/analysis-benchmark.md';
const TOOL = 'tools/benchmark-check.mjs';
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const benchmark = () => ({
  schema: 'analysis-benchmark-v1',
  project: 'test-project',
  questions: [
    {
      id: 'Q1',
      question: '这是一个足够长的正例业务问题？',
      evidence: ['D', 'T'],
      answerForm: 'table: a | b',
      replay: replayCmd('alpha=1'),
      expect: ['alpha=1'],
    },
    {
      id: 'Q2',
      question: '[负例] 这是一个足够长的负例业务问题？',
      evidence: ['D', 'T'],
      answerForm: 'verdict + means',
      replay: replayCmd('means=delta NO-CONFIG-PATH'),
      expect: ['NO-CONFIG-PATH'],
    },
  ],
});

function replayCmd(out) {
  return `node -e "require('fs').readFileSync('${DOC}');require('fs').readFileSync('${TOOL}');console.log('${out}')"`;
}

const replay = () => ({
  schema: 'benchmark-replay-v1',
  benchmark: 'fixture.json',
  project: 'test-project',
  questions: [
    {
      id: 'Q1',
      command: replayCmd('alpha=1'),
      ok: true,
      errors: [],
      exit: 0,
      expect: [{ token: 'alpha=1', found: true }],
      stdout: 'alpha=1\n',
      stderr: '',
    },
    {
      id: 'Q2',
      command: replayCmd('means=delta NO-CONFIG-PATH'),
      ok: true,
      errors: [],
      exit: 0,
      expect: [{ token: 'NO-CONFIG-PATH', found: true }],
      stdout: 'means=delta NO-CONFIG-PATH\n',
      stderr: '',
    },
  ],
});

const answers = () => `# 答案记录

### Q1 正例

Joins: D=\`${DOC}\`, T=\`${TOOL}\`

Tool: \`alpha=1\`

Answer: 这是一个足够长的答案，引用两个证据面并给出 replay token。

Evidence: \`${DOC}\`, \`${TOOL}\`, \`alpha=1\`

### Q2 负例

Joins: D=\`${DOC}\`, T=\`${TOOL}\`

Tool: \`NO-CONFIG-PATH\`

Answer: 配置不能吸收该需求，必须转开发，并说明 registry 依据。

Evidence: \`${DOC}\`, \`${TOOL}\`, \`NO-CONFIG-PATH\`

Verdict: config cannot absorb it → delta
`;

function run({ a = answers(), r = replay(), b = benchmark() } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'answer-record-'));
  dirs.push(dir);
  const answersPath = join(dir, 'answers.md');
  const replayPath = join(dir, 'replay.json');
  const benchmarkPath = join(dir, 'benchmark.json');
  writeFileSync(answersPath, a);
  writeFileSync(replayPath, typeof r === 'string' ? r : JSON.stringify(r));
  writeFileSync(benchmarkPath, JSON.stringify(b));
  return spawnSync(process.execPath, [CLI, '--answers', answersPath, '--replay', replayPath, '--benchmark', benchmarkPath], { encoding: 'utf8' });
}

const stderrOf = (res) => res.stderr;

test('全过：exit 0', () => {
  const res = run();
  assert.equal(res.status, 0, stderrOf(res));
  assert.match(res.stdout, /OK（2 题）/);
});

test('缺节：exit 1', () => {
  const res = run({ a: answers().split('### Q2')[0] });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Q2: 缺少答案节/);
});

test('缺 label：exit 1', () => {
  const res = run({ a: answers().replace(/^Answer:.*\n/m, '') });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Q1: 缺少行首 Answer:/);
});

test('Evidence 路径不存在：exit 1', () => {
  const res = run({ a: answers().replace(`Evidence: \`${DOC}\`, \`${TOOL}\`, \`alpha=1\``, 'Evidence: `alpha=1`') });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Evidence: 缺少存在的仓库相对路径/);
});

test('Evidence token 不在该题 stdout：exit 1', () => {
  const res = run({ a: answers().replace('`alpha=1`\n\n### Q2', '`beta=2`\n\n### Q2') });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Q1: Evidence: 缺少该题 expect token/);
});

test('负例缺 Verdict：exit 1', () => {
  const res = run({ a: answers().replace(/^Verdict:.*\n/m, '') });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Q2: 负例题缺少 Verdict:/);
});

test('负例 Verdict 与 means 不符：exit 1', () => {
  const res = run({ a: answers().replace('→ delta', '→ model-first') });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Verdict means="model-first" 与 replay means="delta" 不符/);
});

test('无条件哨兵（Tool 无 found token）：exit 1', () => {
  const res = run({ a: answers().replace('Tool: `NO-CONFIG-PATH`', 'Tool: `registry-rows=2`') });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Q2: Tool: 未包含任何已命中的 expect token/);
});

test('record ok=false（含一个 expect 未命中）：exit 1', () => {
  const r = replay();
  r.questions[0].ok = false;
  r.questions[0].expect[0].found = false;
  const res = run({ r });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Q1: record ok=false/);
  assert.match(stderrOf(res), /Q1: expect 未全部命中/);
});

test('Joins 路径未出现在 command：exit 1', () => {
  const r = replay();
  r.questions[0].command = `node -e "console.log('alpha=1')"`;
  const res = run({ r });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Q1: Joins 路径未出现在 record command/);
});

test('重复节与未知 id：exit 1', () => {
  const extra = `\n### Q1 重复\n\nTool: \`alpha=1\`\n\n### Q9 未知\n\nTool: \`x\`\n`;
  const res = run({ a: answers() + extra });
  assert.equal(res.status, 1);
  assert.match(stderrOf(res), /Q1: 答案节重复/);
  assert.match(stderrOf(res), /Q9: 未知题 id/);
});

test('坏 JSON：exit 2', () => {
  const res = run({ r: '{not json' });
  assert.equal(res.status, 2);
  assert.match(stderrOf(res), /不是合法 JSON/);
});

test('缺参数：exit 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'answer-record-'));
  dirs.push(dir);
  const answersPath = join(dir, 'answers.md');
  writeFileSync(answersPath, answers());
  const res = spawnSync(process.execPath, [CLI, '--answers', answersPath], { encoding: 'utf8' });
  assert.equal(res.status, 2);
  assert.match(stderrOf(res), /用法:/);
});
