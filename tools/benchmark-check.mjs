// benchmark-check.mjs — 分析基准（analysis-benchmark-v1）结构校验器。
//
// 权威：docs/architecture/analysis-benchmark.md。
// 用法：node tools/benchmark-check.mjs --benchmark <file.json> [--json]
// 退出码：0 合法；1 校验失败（逐条列出）；2 用法/IO 错误。

import { readFileSync } from 'node:fs';

export const SCHEMA = 'analysis-benchmark-v1';
export const MIN_EVIDENCE_SURFACES = 2;
const ID_RE = /^Q\d+[a-z]?$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * 结构校验：返回错误字符串数组（空 = 合法）。
 * @param {unknown} data
 * @returns {string[]}
 */
export function validateBenchmark(data) {
  const errors = [];
  if (!isPlainObject(data)) return ['benchmark: 顶层必须是对象'];
  const allowed = new Set(['schema', 'project', 'sourceRecord', 'questions']);
  for (const key of Object.keys(data)) if (!allowed.has(key)) errors.push(`benchmark: 未知键 "${key}"`);
  if (data.schema !== SCHEMA) errors.push(`schema: 必须是 "${SCHEMA}"（得到 ${JSON.stringify(data.schema)}）`);
  if (!isNonEmptyString(data.project)) errors.push('project: 非空字符串必填');
  if (data.sourceRecord !== undefined && !isNonEmptyString(data.sourceRecord)) errors.push('sourceRecord: 若出现必须是非空字符串');
  if (!Array.isArray(data.questions) || data.questions.length === 0) {
    errors.push('questions: 非空数组必填');
    return errors;
  }
  const seen = new Set();
  data.questions.forEach((q, i) => {
    const where = `questions[${i}]`;
    if (!isPlainObject(q)) { errors.push(`${where}: 必须是对象`); return; }
    const keys = new Set(['id', 'question', 'evidence', 'answerForm', 'replay', 'expect']);
    for (const key of Object.keys(q)) if (!keys.has(key)) errors.push(`${where}: 未知键 "${key}"`);
    if (typeof q.id !== 'string' || !ID_RE.test(q.id)) errors.push(`${where}.id: 必须匹配 Q<n>[a-z]?（得到 ${JSON.stringify(q.id)}）`);
    else if (seen.has(q.id)) errors.push(`${where}.id: 重复 "${q.id}"`);
    else seen.add(q.id);
    if (!isNonEmptyString(q.question) || q.question.trim().length < 10) errors.push(`${where}.question: 非空且至少 10 字符`);
    if (!Array.isArray(q.evidence) || q.evidence.length < MIN_EVIDENCE_SURFACES) {
      errors.push(`${where}.evidence: 至少 ${MIN_EVIDENCE_SURFACES} 个证据面`);
    } else {
      const surfaces = new Set(q.evidence);
      if (surfaces.size !== q.evidence.length) errors.push(`${where}.evidence: 不得重复`);
      if ([...surfaces].some((s) => !isNonEmptyString(s))) errors.push(`${where}.evidence: 每项必须是非空字符串`);
      if (surfaces.size < MIN_EVIDENCE_SURFACES) errors.push(`${where}.evidence: 去重后仍须至少 ${MIN_EVIDENCE_SURFACES} 个不同证据面`);
    }
    if (!isNonEmptyString(q.answerForm)) errors.push(`${where}.answerForm: 非空字符串必填`);
    if (!isNonEmptyString(q.replay)) errors.push(`${where}.replay: 非空命令字符串必填（WI7 harness 会执行它）`);
    if (!Array.isArray(q.expect) || q.expect.length === 0 || !q.expect.every(isNonEmptyString)) {
      errors.push(`${where}.expect: 非空字符串数组必填（replay 输出中必须出现的片段）`);
    } else if (new Set(q.expect).size !== q.expect.length) {
      errors.push(`${where}.expect: 不得重复`);
    }
  });
  return errors;
}

function main(argv) {
  const i = argv.indexOf('--benchmark');
  if (i < 0 || !argv[i + 1]) {
    console.error('用法: node tools/benchmark-check.mjs --benchmark <file.json> [--json]');
    return 2;
  }
  const file = argv[i + 1];
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`[benchmark-check] 无法读取 ${file}: ${e.message}`);
    return 2;
  }
  const errors = validateBenchmark(data);
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ok: errors.length === 0, file, questions: Array.isArray(data?.questions) ? data.questions.length : 0, errors }, null, 2));
  } else if (errors.length) {
    console.error(`[benchmark-check] ${file}: ${errors.length} 处不合法`);
    for (const e of errors) console.error(`  - ${e}`);
  } else {
    console.log(`[benchmark-check] ${file}: OK（${data.questions.length} 题）`);
  }
  return errors.length ? 1 : 0;
}

if (process.argv[1] && process.argv[1].endsWith('benchmark-check.mjs')) process.exit(main(process.argv.slice(2)));
