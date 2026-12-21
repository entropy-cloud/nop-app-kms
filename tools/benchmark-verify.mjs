// benchmark-verify.mjs — 执行 benchmark 每题的 replay 并核对声明的关键数字（G3-WI7）。
//
// 权威：docs/guides/analysis-benchmark.md。
// 信任模型：benchmark 文件与测试文件同级，属受信任输入（命令由提交者 review）。
// 只读：replay 命令必须是只读命令；harness 不写仓库。
//
// 用法：node tools/benchmark-verify.mjs --benchmark <file.json> [--only Q1,Q2] [--json]
// 退出码：0 全部通过；1 有题失败（逐题列出）；2 用法/IO 错误。

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateBenchmark } from './benchmark-check.mjs';

export const REPLAY_TIMEOUT_MS = 120000;

/**
 * 执行一条 replay 命令。
 * @param {string} command
 * @param {{cwd?:string, timeoutMs?:number}} [options]
 * @returns {{status:number|null, stdout:string, stderr:string, error?:string}}
 */
export function runReplay(command, { cwd = process.cwd(), timeoutMs = REPLAY_TIMEOUT_MS } = {}) {
  if (typeof command !== 'string' || !command.trim()) throw new Error('runReplay: 非空命令必填');
  const r = spawnSync('bash', ['-c', command], { cwd, encoding: 'utf8', timeout: timeoutMs });
  return {
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    ...(r.error ? { error: r.error.message } : {}),
  };
}

/**
 * 验证一个 benchmark：先 schema，再逐题 replay + expect 核对。
 * @param {unknown} data
 * @param {{cwd?:string, run?:Function, only?:string[]|null}} [options]
 * @returns {{ok:boolean, schemaErrors:string[], results:{id:string, ok:boolean, errors:string[], stdout:string}[]}}
 */
export function verifyBenchmark(data, { cwd = process.cwd(), run = runReplay, only = null } = {}) {
  const schemaErrors = validateBenchmark(data);
  if (schemaErrors.length) return { ok: false, schemaErrors, results: [] };
  const results = [];
  for (const q of data.questions) {
    if (only && !only.includes(q.id)) continue;
    const errors = [];
    const r = run(q.replay, { cwd });
    if (r.error) errors.push(`replay-error:${r.error}`);
    else if (r.status !== 0) errors.push(`replay-exit:${r.status}`);
    const stdout = r.stdout ?? '';
    for (const token of q.expect) if (!stdout.includes(token)) errors.push(`missing:${token}`);
    results.push({ id: q.id, ok: errors.length === 0, errors, stdout: stdout.trim().slice(0, 400) });
  }
  return { ok: results.every((x) => x.ok), schemaErrors: [], results };
}

function main(argv) {
  const i = argv.indexOf('--benchmark');
  if (i < 0 || !argv[i + 1]) {
    console.error('用法: node tools/benchmark-verify.mjs --benchmark <file.json> [--only Q1,Q2] [--json]');
    return 2;
  }
  const file = argv[i + 1];
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`[benchmark-verify] 无法读取 ${file}: ${e.message}`);
    return 2;
  }
  const oi = argv.indexOf('--only');
  const only = oi >= 0 && argv[oi + 1] ? argv[oi + 1].split(',').map((x) => x.trim()).filter(Boolean) : null;
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const result = verifyBenchmark(data, { cwd: repoRoot, only });
  if (argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.ok) {
    const bad = result.schemaErrors.length ? result.schemaErrors : result.results.filter((x) => !x.ok).flatMap((x) => x.errors.map((e) => `${x.id}: ${e}`));
    console.error(`[benchmark-verify] ${file}: ${bad.length} 处失败`);
    for (const e of bad) console.error(`  - ${e}`);
  } else {
    console.log(`[benchmark-verify] ${file}: OK（${result.results.length} 题）`);
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith('benchmark-verify.mjs')) process.exit(main(process.argv.slice(2)));
