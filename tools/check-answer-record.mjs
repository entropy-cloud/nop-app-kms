// check-answer-record.mjs — 机械检查 AI 答案记录（markdown）与 benchmark replay record 的覆盖与引用。
//
// 权威：docs/architecture/analysis-benchmark.md。
// 口径：不评价答案语义正确性，只证明「每题都有答案节、答案引用真实证据面、token 来自该题 replay 的 stdout」。
// 用法：node tools/check-answer-record.mjs --answers <md> --replay <json> --benchmark <json>
// 退出码：0 全过；1 有错逐题列出；2 用法/IO 错误。

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateBenchmark } from './benchmark-check.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const RECORD_SCHEMA = 'benchmark-replay-v1';
const LABELS = ['Tool', 'Joins', 'Answer', 'Evidence'];
const VERDICT_RE = /^Verdict: config cannot absorb it → (\S+)$/;

function readJson(path, what) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new Error(`${what} 无法读取 ${path}: ${e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${what} 不是合法 JSON ${path}: ${e.message}`);
  }
}

/**
 * 把答案记录 md 切成 `### Q<n>` 节；保留重复节以便报错。
 * @param {string} md
 * @returns {{id:string, labels:Record<string,string>, lines:string[]}[]}
 */
export function parseAnswerSections(md) {
  const sections = [];
  let cur = null;
  for (const line of md.split(/\r?\n/)) {
    const m = /^### (Q\d+)\b/.exec(line);
    if (m) {
      cur = { id: m[1], labels: {}, lines: [] };
      sections.push(cur);
      continue;
    }
    if (!cur) continue;
    cur.lines.push(line);
    const lm = /^(Tool|Joins|Answer|Evidence|Verdict):(.*)$/.exec(line);
    if (lm && cur.labels[lm[1]] === undefined) cur.labels[lm[1]] = line;
  }
  return sections;
}

/**
 * 检查一个 answers/replay/benchmark 三元组。
 * @param {{answers:string, replay:object, benchmark:object}} input
 * @returns {string[]} 错误列表（空 = 通过）
 */
export function checkAnswerRecord({ answers, replay, benchmark }) {
  const errors = [];
  const sections = parseAnswerSections(answers);
  const byId = new Map();
  for (const s of sections) {
    if (byId.has(s.id)) errors.push(`${s.id}: 答案节重复（每题恰好一节）`);
    else byId.set(s.id, s);
  }
  const knownIds = new Set(benchmark.questions.map((q) => q.id));
  for (const id of byId.keys()) if (!knownIds.has(id)) errors.push(`${id}: 未知题 id（benchmark 中不存在）`);

  const records = new Map();
  const replayQuestions = Array.isArray(replay.questions) ? replay.questions : [];
  for (const r of replayQuestions) {
    if (records.has(r.id)) errors.push(`${r.id}: replay record 重复`);
    else records.set(r.id, r);
  }

  for (const q of benchmark.questions) {
    const where = q.id;
    const section = byId.get(q.id);
    if (!section) {
      errors.push(`${where}: 缺少答案节（### ${q.id}）`);
      continue;
    }
    const rec = records.get(q.id);
    if (!rec) {
      errors.push(`${where}: replay record 缺少该题`);
      continue;
    }
    if (rec.ok !== true) errors.push(`${where}: record ok=${JSON.stringify(rec.ok)}（必须 true）`);
    if (rec.exit !== 0) errors.push(`${where}: record exit=${JSON.stringify(rec.exit)}（必须 0）`);
    const expect = Array.isArray(rec.expect) ? rec.expect : [];
    const missed = expect.filter((e) => e.found !== true);
    if (missed.length) errors.push(`${where}: expect 未全部命中（${missed.map((e) => e.token).join(', ')}）`);
    const stdout = typeof rec.stdout === 'string' ? rec.stdout : '';
    const command = typeof rec.command === 'string' ? rec.command : '';

    for (const label of LABELS) if (!section.labels[label]) errors.push(`${where}: 缺少行首 ${label}:`);

    const toolLine = section.labels.Tool ?? '';
    const foundTokens = expect.filter((e) => e.found === true).map((e) => e.token);
    if (!foundTokens.some((t) => toolLine.includes(t))) errors.push(`${where}: Tool: 未包含任何已命中的 expect token`);

    const evidenceLine = section.labels.Evidence ?? '';
    const answerValue = (section.labels.Answer ?? '').replace(/^Answer:\s*/, '');
    if (answerValue.length < 20) errors.push(`${where}: Answer: 为空或少于 20 字符`);

    const joins = [...(section.labels.Joins ?? '').matchAll(/([A-Za-z][A-Za-z0-9]*)=`([^`]+)`/g)].map((m) => ({ code: m[1], path: m[2] }));
    if (joins.length < 2) errors.push(`${where}: Joins: 至少两条 <code>=\`<path>\``);
    const codes = new Set();
    for (const j of joins) {
      if (codes.has(j.code)) errors.push(`${where}: Joins code 重复 "${j.code}"`);
      codes.add(j.code);
      if (!existsSync(resolve(REPO_ROOT, j.path))) errors.push(`${where}: Joins 路径不存在 ${j.path}`);
      if (!command.includes(j.path)) errors.push(`${where}: Joins 路径未出现在 record command ${j.path}`);
      if (!evidenceLine.includes(j.path)) errors.push(`${where}: Joins 路径未出现在 Evidence: ${j.path}`);
    }
    for (const code of q.evidence) if (!codes.has(code)) errors.push(`${where}: Joins 未覆盖 benchmark evidence 代号 "${code}"`);

    const spans = [...evidenceLine.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    if (!spans.some((s) => s.includes('/') && existsSync(resolve(REPO_ROOT, s)))) {
      errors.push(`${where}: Evidence: 缺少存在的仓库相对路径（反引号内）`);
    }
    if (!spans.some((s) => q.expect.includes(s) && stdout.includes(s))) {
      errors.push(`${where}: Evidence: 缺少该题 expect token 且出现在 record stdout 的反引号 token`);
    }

    if (q.question.includes('[负例]')) {
      const verdictLine = section.labels.Verdict;
      if (!verdictLine) {
        errors.push(`${where}: 负例题缺少 Verdict:`);
      } else {
        const m = VERDICT_RE.exec(verdictLine);
        if (!m) {
          errors.push(`${where}: Verdict 必须匹配 "Verdict: config cannot absorb it → <means>"`);
        } else {
          const means = /(?:^|\s)means=(\S+)/.exec(stdout)?.[1];
          if (!means) errors.push(`${where}: record stdout 中缺少 means=`);
          else if (m[1] !== means) errors.push(`${where}: Verdict means="${m[1]}" 与 replay means="${means}" 不符`);
        }
      }
    }
  }
  return errors;
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  if (i < 0) return null;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : null;
}

function main(argv) {
  const answersPath = argValue(argv, '--answers');
  const replayPath = argValue(argv, '--replay');
  const benchmarkPath = argValue(argv, '--benchmark');
  if (!answersPath || !replayPath || !benchmarkPath) {
    console.error('用法: node tools/check-answer-record.mjs --answers <md> --replay <json> --benchmark <json>');
    return 2;
  }
  let answers, replay, benchmark;
  try {
    answers = readFileSync(answersPath, 'utf8');
    replay = readJson(replayPath, 'replay record');
    benchmark = readJson(benchmarkPath, 'benchmark');
  } catch (e) {
    console.error(`[check-answer-record] ${e.message}`);
    return 2;
  }
  const schemaErrors = validateBenchmark(benchmark);
  if (schemaErrors.length) {
    console.error(`[check-answer-record] benchmark 不合法 ${benchmarkPath}`);
    for (const e of schemaErrors) console.error(`  - ${e}`);
    return 2;
  }
  if (!replay || replay.schema !== RECORD_SCHEMA || !Array.isArray(replay.questions)) {
    console.error(`[check-answer-record] replay record 必须是 ${RECORD_SCHEMA} 且含 questions 数组：${replayPath}`);
    return 2;
  }
  const errors = checkAnswerRecord({ answers, replay, benchmark });
  if (errors.length) {
    console.error(`[check-answer-record] ${answersPath}: ${errors.length} 处错误`);
    for (const e of errors) console.error(`  - ${e}`);
    return 1;
  }
  console.log(`[check-answer-record] ${answersPath}: OK（${benchmark.questions.length} 题）`);
  return 0;
}

if (process.argv[1] && process.argv[1].endsWith('check-answer-record.mjs')) process.exit(main(process.argv.slice(2)));
