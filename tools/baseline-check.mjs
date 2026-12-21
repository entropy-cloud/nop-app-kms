// baseline-check.mjs — 基线变更纪律：变化必须可枚举且有新理由。
//
// 基线的例子：tools/tests/fixtures/failset-baseline.json（{comment, expectedPairs}）、
// corpus-inventory.json（{whitelistSha256, models}）。
//
// 判据（对 --field 指定的列表字段）：
//   - 无变化 -> ok（added/removed 为空）；
//   - 有变化且 --reason-field 指定的文本与 before 不同（非空）-> ok，理由被视为已登记；
//   - 有变化但理由缺失或未变 -> 失败：不允许静默移动基线。
// 条目归一化：对象取 canonical JSON（键升序），字符串原样；集合比较不看顺序。
//
// 用法：node tools/baseline-check.mjs --after <file> [--before <file>]
//          [--field expectedPairs] [--reason-field comment] [--json]
// before 可用文件或进程替换（如 `--before <(git show <rev>:<path>)`）。
// 退出码：0 合规；1 违规；2 用法/IO。

import { readFileSync } from 'node:fs';

const canonical = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
};

const readJson = (file) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { throw new Error(`无法读取 ${file}: ${e.message}`); }
};

/**
 * @param {{before?:object|null, after:object, field?:string, reasonField?:string}} input
 * @returns {{ok:boolean, added:string[], removed:string[], reasonChanged:boolean, reason:string}}
 */
export function checkBaseline({ before = null, after, field = 'expectedPairs', reasonField = 'comment' }) {
  if (!after || typeof after !== 'object' || Array.isArray(after)) throw new Error('after: 必须是对象');
  if (!Array.isArray(after[field])) throw new Error(`after.${field}: 必须是数组`);
  const afterItems = new Set(after[field].map(canonical));
  const beforeItems = new Set(Array.isArray(before?.[field]) ? before[field].map(canonical) : []);
  const added = [...afterItems].filter((x) => !beforeItems.has(x)).sort();
  const removed = [...beforeItems].filter((x) => !afterItems.has(x)).sort();
  const reason = typeof after[reasonField] === 'string' ? after[reasonField].trim() : '';
  const beforeReason = typeof before?.[reasonField] === 'string' ? before[reasonField].trim() : '';
  const changed = added.length > 0 || removed.length > 0;
  const reasonChanged = !changed || (reason !== '' && reason !== beforeReason);
  return { ok: reasonChanged, added, removed, reasonChanged, reason };
}

function main(argv) {
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
  };
  const afterFile = opt('--after');
  if (!afterFile) {
    console.error('用法: node tools/baseline-check.mjs --after <file> [--before <file>] [--field <listField>] [--reason-field <textField>] [--json]');
    return 2;
  }
  let result;
  try {
    const beforeFile = opt('--before');
    result = checkBaseline({
      before: beforeFile ? readJson(beforeFile) : null,
      after: readJson(afterFile),
      field: opt('--field') ?? 'expectedPairs',
      reasonField: opt('--reason-field') ?? 'comment',
    });
  } catch (e) {
    console.error(`[baseline-check] ${e.message}`);
    return 2;
  }
  if (argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else if (result.ok) {
    console.log(`[baseline-check] OK added=${result.added.length} removed=${result.removed.length}`);
  } else {
    console.error(`[baseline-check] baseline moved without a fresh reason: added=${result.added.length} removed=${result.removed.length}`);
    for (const a of result.added) console.error(`  + ${a}`);
    for (const r of result.removed) console.error(`  - ${r}`);
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith('baseline-check.mjs')) process.exit(main(process.argv.slice(2)));
