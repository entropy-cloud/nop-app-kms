// analysis-routing.test.mjs — contract and degradation assertions for the M6-WI18
// one-page routing handbook and the analysis-capability benchmark.
//
// Authority: docs/handbook/analysis-query-routing.md, docs/architecture/analysis-benchmark.md.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { validateBenchmark } from '../benchmark-check.mjs';
import { runReplay, toReplayRecord, verifyBenchmark } from '../benchmark-verify.mjs';
import { checkAnswerRecord, parseAnswerSections } from '../check-answer-record.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ROUTING = 'docs/handbook/analysis-query-routing.md';
const BENCHMARK = 'tools/data/analysis-capability-benchmark.json';
const ANSWERS = 'tools/tests/fixtures/analysis-capability-benchmark/answers.md';

const read = (rel) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));

// One real replay pass shared by all tests (bash -c from repo root, 120 s per question).
let cached = null;
function liveRun() {
  if (cached) return cached;
  const data = readJson(BENCHMARK);
  const events = [];
  const result = verifyBenchmark(data, { cwd: REPO_ROOT, onRun: (ev) => events.push(ev) });
  cached = { data, events, result, record: toReplayRecord(data, events, BENCHMARK, REPO_ROOT) };
  return cached;
}

function routingRows(md) {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === '| 问题 | 命令 | 数据面 | 边界 |');
  assert.notEqual(start, -1, 'routing table header must be exact');
  assert.equal(lines[start + 1]?.trim(), '| --- | --- | --- | --- |', 'routing separator row');
  const rows = [];
  for (let i = start + 2; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('|')) break;
    const cells = line.replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
    assert.equal(cells.length, 4, `routing row must have 4 cells: ${line}`);
    assert.ok(cells.every(Boolean), `routing row cells must be non-empty: ${line}`);
    rows.push({ question: cells[0], command: cells[1], dataPlane: cells[2], boundary: cells[3] });
  }
  return rows;
}

test('routing table contract: one-page now-tense table with real commands and honest boundaries', () => {
  const md = read(ROUTING);
  assert.ok(md.includes('## 路由表'), 'routing section present');
  assert.ok(md.includes('## 作答纪律'), 'answer discipline section present');
  assert.ok(!/^##\s+20\d\d/m.test(md), 'normative routing page carries no dated headings');
  assert.ok(!/变更记录|changelog/i.test(md), 'no changelog in normative page');

  for (const token of ['unknown', 'unresolved', 'NONE']) {
    assert.ok(md.includes(token), `legal answer token ${token} declared`);
  }
  assert.match(md, /合法答案/, 'legal-answer ruling stated');
  assert.match(md, /sourceHead/, 'sourceHead baseline labeling required');
  assert.match(md, /先再生/, 'regenerate-before-answer required');
  assert.match(md, /当次实测/, 'real-time measured counts required');
  assert.match(md, /不猜|禁止猜测/, 'no guessing non-statically-decidable items');
  assert.match(md, /absent.*unused|unused.*absent/, 'no-hit to absent/unused transposition forbidden');

  const rows = routingRows(md);
  assert.ok(rows.length >= 8, `expected >=8 routing rows, got ${rows.length}`);
  let commandRefs = 0;
  for (const row of rows) {
    const refs = [...row.command.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    assert.ok(refs.length > 0, `row must contain command tokens: ${row.question}`);
    for (const ref of refs) {
      const m = /^(?:node\s+)?(tools\/[^\s]+\.mjs|bin\/[^\s]+)/.exec(ref);
      if (!m) continue;
      assert.ok(existsSync(resolve(REPO_ROOT, m[1])), `routed command must exist: ${m[1]}`);
      commandRefs++;
    }
  }
  assert.ok(commandRefs >= 10, `expected >=10 real command references, got ${commandRefs}`);
});

test('benchmark schema, >=2 distinct evidence surfaces, deterministic read-only replay', () => {
  const data = readJson(BENCHMARK);
  assert.deepEqual(validateBenchmark(data), [], 'analysis-benchmark-v1 schema valid');
  assert.ok(data.questions.length >= 5, 'at least 5 questions');

  const ids = new Set();
  for (const q of data.questions) {
    assert.ok(!ids.has(q.id), `duplicate question id ${q.id}`);
    ids.add(q.id);
    assert.ok(new Set(q.evidence).size >= 2, `${q.id}: >=2 distinct evidence surface codes`);
    assert.ok(q.answerForm.trim().length >= 10, `${q.id}: answerForm declared`);
    assert.ok(!/^(?:>|>>|tee\s|sed\s+-i|rm\s|mv\s|cp\s|curl\s|wget\s)/.test(q.replay.trim()), `${q.id}: replay is read-only`);
    assert.ok(!/[;&|]\s*(?:rm|mv|sed\s+-i|tee|curl|wget)\b/.test(q.replay), `${q.id}: no destructive or network subprocess`);
    assert.ok(!/--out\s+(?!_tmp\/)/.test(q.replay), `${q.id}: --out only allowed under _tmp/`);
    for (const m of q.replay.matchAll(/tools\/[A-Za-z0-9_./-]+\.mjs|tools\/data\/[A-Za-z0-9_.-]+/g)) {
      assert.ok(existsSync(resolve(REPO_ROOT, m[0])), `${q.id}: replay path exists: ${m[0]}`);
    }
  }
});

test('real expect tokens are present in replay stdout (bash -c, exit 0)', () => {
  const { data, result, record } = liveRun();
  assert.deepEqual(result.schemaErrors, [], 'schema clean');
  for (const r of result.results) {
    assert.equal(r.errors.length, 0, `${r.id}: replay errors ${r.errors.join(', ')}`);
    assert.ok(r.ok, `${r.id}: replay ok`);
  }
  assert.equal(record.questions.length, data.questions.length);
  for (const q of record.questions) {
    assert.equal(q.exit, 0, `${q.id}: exit=0`);
    assert.equal(q.ok, true, `${q.id}: ok=true`);
    for (const e of q.expect) {
      assert.equal(e.found, true, `${q.id}: expect token found in stdout: ${e.token}`);
      assert.ok(q.stdout.includes(e.token), `${q.id}: stdout contains ${e.token}`);
    }
  }
});

test('answer record covers every question and satisfies check-answer-record grammar', () => {
  const answers = read(ANSWERS);
  const { data, record } = liveRun();
  const sections = parseAnswerSections(answers);
  assert.deepEqual(sections.map((s) => s.id), data.questions.map((q) => q.id), 'one section per question in order');
  assert.deepEqual(checkAnswerRecord({ answers, replay: record, benchmark: data }), [], 'answer record clean');
});

test('degradation assertions: tampered expect token and removed question are detectable', () => {
  const answers = read(ANSWERS);
  const { data, record } = liveRun();

  // 1. Tampered expect token in the benchmark fails replay verification on that question.
  const tampered = structuredClone(data);
  const fast = tampered.questions.find((q) => q.id === 'Q5');
  const original = fast.expect.pop();
  fast.expect.push(`${original}:TAMPERED-NOT-IN-STDOUT`);
  const tamperResult = verifyBenchmark(tampered, { cwd: REPO_ROOT, only: ['Q5'] });
  assert.equal(tamperResult.ok, false, 'tampered expect token must fail');
  assert.ok(tamperResult.results[0].errors.some((e) => e.startsWith('missing:')), 'missing token reported');

  // 2. Tampered Tool line in the answer record is detected by check-answer-record.
  const q5Start = answers.indexOf('### Q5');
  assert.notEqual(q5Start, -1, 'Q5 section exists');
  const badAnswers = answers.slice(0, q5Start) + answers.slice(q5Start).replace(/^Tool: .*$/m, 'Tool: TAMPERED-NOT-IN-STDOUT');
  assert.notEqual(badAnswers, answers, 'answer tamper applied');
  assert.ok(checkAnswerRecord({ answers: badAnswers, replay: record, benchmark: data }).some((e) => e.startsWith('Q5: Tool:')), 'tampered answer token detected');

  // 3. Removed benchmark question is detected by answer-record coverage check.
  const removed = structuredClone(data);
  removed.questions = removed.questions.filter((q) => q.id !== 'Q3');
  const removedErrors = checkAnswerRecord({ answers, replay: record, benchmark: removed });
  assert.ok(removedErrors.some((e) => e.includes('Q3') && e.includes('未知题 id')), 'removed question detected as unknown answer section');

  // 4. Missing answer section is detected.
  const truncatedAnswers = answers.replace(/### Q5[\s\S]*$/, '');
  assert.ok(checkAnswerRecord({ answers: truncatedAnswers, replay: record, benchmark: data }).some((e) => e.startsWith('Q5:')), 'missing answer section detected');
});
