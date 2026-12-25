// decision-registry.mjs — 决策登记表的机械校验与查询（append-only 约定）。
//
// 权威格式：docs/architecture/decision-registry.md。一个登记文件 = markdown 决策表 +
// 末尾 `## decisions-json` 代码块里的机器可读副本。
//
// 一致性判据（两边必须同时成立）：
//   - id 集合完全相等，且两边各自唯一；
//   - 每个 id 的 status 在两边相等，且 ∈ STATUSES；
//   - id 形如 D-<两位以上数字>；
//   - JSON 每条含必填字段 {id, date, topic, decision, status, evidence[], alternatives[], query[]}。
// 不做自由文本相等比较：表格是中文摘要、JSON 是规范副本，措辞可以不同。
//
// 用法：node tools/decision-registry.mjs --file <registry.md> --check | --list | --query <term>
// 退出码：0 合法/有结果；1 校验失败或无查询结果；2 用法/IO。

import { readFileSync } from 'node:fs';

export const STATUSES = Object.freeze(['decided', 'implemented', 'superseded', 'deferred']);
const ID_RE = /^D-\d{2,}$/;
const JSON_START = '## decisions-json';

/**
 * 解析登记文件。
 * @param {string} text
 * @returns {{table:{id:string,date:string,topic:string,decision:string,status:string,evidence:string,alternatives:string,query:string}[], json:object|null, errors:string[]}}
 */
export function parseRegistry(text) {
  const errors = [];
  const lines = String(text).split(/\r?\n/);
  const table = [];
  let inTable = false;
  for (const line of lines) {
    if (/^\|\s*id\s*\|/.test(line)) { inTable = true; continue; }
    if (inTable) {
      if (!line.startsWith('|')) { inTable = false; continue; }
      if (/^\|\s*-+/.test(line)) continue;
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.length < 8) { errors.push(`table row has ${cells.length} cells (expected 8): ${line.slice(0, 80)}`); continue; }
      const [id, date, topic, decision, status, evidence, alternatives, query] = cells;
      table.push({ id, date, topic, decision, status, evidence, alternatives, query });
    }
  }
  let json = null;
  const idx = lines.findIndex((l) => l.trim() === JSON_START);
  if (idx >= 0) {
    const fenceStart = lines.findIndex((l, i) => i > idx && l.trim().startsWith('```'));
    const fenceEnd = fenceStart >= 0 ? lines.findIndex((l, i) => i > fenceStart && l.trim() === '```') : -1;
    if (fenceStart < 0 || fenceEnd < 0) errors.push('decisions-json code fence is missing');
    else {
      try { json = JSON.parse(lines.slice(fenceStart + 1, fenceEnd).join('\n')); }
      catch (e) { errors.push(`decisions-json is not valid JSON: ${e.message}`); }
    }
  } else {
    errors.push('missing decisions-json section');
  }
  return { table, json, errors };
}

/**
 * 校验登记文件。
 * @param {string} text
 * @returns {string[]} 错误数组（空 = 合法）
 */
export function checkRegistry(text) {
  const { table, json, errors } = parseRegistry(text);
  const out = [...errors];
  if (!Array.isArray(json)) { out.push('decisions-json must be an array'); return out; }
  const tableIds = table.map((r) => r.id);
  const jsonIds = json.map((d) => d.id);
  for (const [label, ids] of [['table', tableIds], ['json', jsonIds]]) {
    const seen = new Set();
    for (const id of ids) {
      if (!ID_RE.test(id)) out.push(`${label}: bad id ${JSON.stringify(id)}`);
      if (seen.has(id)) out.push(`${label}: duplicate id ${id}`);
      seen.add(id);
    }
  }
  const t = new Set(tableIds);
  const j = new Set(jsonIds);
  for (const id of t) if (!j.has(id)) out.push(`id ${id} is in the table but not in decisions-json`);
  for (const id of j) if (!t.has(id)) out.push(`id ${id} is in decisions-json but not in the table`);
  const tableStatus = new Map(table.map((r) => [r.id, r.status]));
  const jsonStatus = new Map(json.map((d) => [d.id, d.status]));
  for (const id of j) {
    if (!t.has(id)) continue;
    if (tableStatus.get(id) !== jsonStatus.get(id)) out.push(`id ${id}: status differs (table=${tableStatus.get(id)}, json=${jsonStatus.get(id)})`);
  }
  for (const d of json) {
    if (!ID_RE.test(d.id)) continue;
    if (!STATUSES.includes(d.status)) out.push(`${d.id}: bad status ${JSON.stringify(d.status)}`);
    for (const key of ['date', 'topic', 'decision']) if (typeof d[key] !== 'string' || !d[key].trim()) out.push(`${d.id}: missing ${key}`);
    for (const key of ['evidence', 'alternatives', 'query']) {
      if (!Array.isArray(d[key]) || d[key].length === 0) out.push(`${d.id}: ${key} must be a non-empty array`);
    }
  }
  return out;
}

/**
 * 按子串查询（id/topic/decision/query 词；大小写不敏感）。
 * @param {string} text
 * @param {string} term
 * @returns {object[]} 命中的 JSON 决策
 */
export function queryRegistry(text, term) {
  const needle = String(term).toLowerCase();
  const { json } = parseRegistry(text);
  if (!Array.isArray(json)) return [];
  return json.filter((d) => [d.id, d.topic, d.decision, ...(d.query ?? [])]
    .some((v) => String(v).toLowerCase().includes(needle)));
}

function main(argv) {
  const fi = argv.indexOf('--file');
  if (fi < 0 || !argv[fi + 1]) {
    console.error('用法: node tools/decision-registry.mjs --file <registry.md> --check | --list | --query <term>');
    return 2;
  }
  const file = argv[fi + 1];
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { console.error(`[decision-registry] 无法读取 ${file}: ${e.message}`); return 2; }
  if (argv.includes('--check')) {
    const errors = checkRegistry(text);
    if (errors.length) { console.error(`[decision-registry] ${file}: ${errors.length} 处不合法`); for (const e of errors) console.error(`  - ${e}`); return 1; }
    console.log(`[decision-registry] ${file}: OK`);
    return 0;
  }
  const qi = argv.indexOf('--query');
  if (qi >= 0 && argv[qi + 1]) {
    const hits = queryRegistry(text, argv[qi + 1]);
    if (!hits.length) { console.log('无匹配'); return 1; }
    for (const h of hits) console.log(`${h.id} [${h.status}] ${h.topic} — ${h.decision}`);
    return 0;
  }
  if (argv.includes('--list')) {
    const { json } = parseRegistry(text);
    for (const d of json ?? []) console.log(`${d.id} [${d.status}] ${d.topic}`);
    return 0;
  }
  console.error('用法: --check | --list | --query <term>');
  return 2;
}

if (process.argv[1] && process.argv[1].endsWith('decision-registry.mjs')) process.exit(main(process.argv.slice(2)));
