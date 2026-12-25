// benchmark-verify.mjs — 执行 benchmark 每题的 replay 并核对声明的关键数字（G3-WI7）。
//
// 权威：docs/architecture/analysis-benchmark.md。
// 信任模型：benchmark 文件与测试文件同级，属受信任输入（命令由提交者 review）。
// 只读：replay 命令必须是只读命令；除显式 --record（限 _tmp/）外 harness 不写仓库。
//
// 用法：node tools/benchmark-verify.mjs --benchmark <file.json> [--only Q1,Q2] [--json] [--record <file>]
// 退出码：0 全部通过；1 有题失败（逐题列出）；2 用法/IO 错误。

import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateBenchmark } from './benchmark-check.mjs';

export const REPLAY_TIMEOUT_MS = 120000;
export const RECORD_SCHEMA = 'benchmark-replay-v1';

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
 * @param {{cwd?:string, run?:Function, only?:string[]|null, onRun?:(event:{id:string,command:string,result:object})=>void}} [options]
 * @returns {{ok:boolean, schemaErrors:string[], results:{id:string, ok:boolean, errors:string[], stdout:string}[]}}
 */
export function verifyBenchmark(data, { cwd = process.cwd(), run = runReplay, only = null, onRun = null } = {}) {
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
    if (onRun) onRun({ id: q.id, command: q.replay, result: r });
  }
  return { ok: results.every((x) => x.ok), schemaErrors: [], results };
}

/**
 * 把 onRun 事件折叠为 benchmark-replay-v1 记录（不含 AI 答案，只含工具侧可复现事实）。
 * @param {object} data 合法 benchmark
 * @param {{id:string,command:string,result:object}[]} events
 * @param {string} benchmarkPath
 * @param {string} repoRoot
 */
export function toReplayRecord(data, events, benchmarkPath, repoRoot) {
  const rel = relative(repoRoot, resolve(benchmarkPath));
  const benchmark = rel.startsWith('..') ? resolve(benchmarkPath) : rel.split(sep).join('/');
  return {
    schema: RECORD_SCHEMA,
    benchmark,
    project: data.project,
    questions: events.map(({ id, command, result }) => {
      const q = data.questions.find((x) => x.id === id);
      const stdout = result.stdout ?? '';
      const stderr = result.stderr ?? '';
      const expect = q.expect.map((token) => ({ token, found: stdout.includes(token) }));
      const errors = [];
      if (result.error) errors.push(`replay-error:${result.error}`);
      else if (result.status !== 0) errors.push(`replay-exit:${result.status}`);
      for (const e of expect) if (!e.found) errors.push(`missing:${e.token}`);
      return { id, command, ok: errors.length === 0, errors, exit: result.status, expect, stdout, stderr };
    }),
  };
}

/**
 * 解析并守卫 --record 路径：父目录必须存在且 realpath 后位于 <repo>/_tmp/ 下。
 * 不对尚未创建的 record 路径直接 realpath（会 ENOENT）。
 * @param {string} recordArg
 * @param {{cwd?:string, repoRoot:string}} options
 * @returns {string} 可写的最终路径
 */
export function resolveRecordPath(recordArg, { cwd = process.cwd(), repoRoot } = {}) {
  const tmpRoot = join(repoRoot, '_tmp');
  mkdirSync(tmpRoot, { recursive: true });
  const realTmp = realpathSync(tmpRoot);
  const abs = isAbsolute(recordArg) ? recordArg : resolve(cwd, recordArg);
  const parent = dirname(abs);
  let realParent;
  try {
    realParent = realpathSync(parent);
  } catch (e) {
    throw new Error(`--record 父目录不可用 ${parent}: ${e.message}`);
  }
  const finalPath = join(realParent, basename(abs));
  const inside = (p) => p === realTmp || p.startsWith(realTmp + sep);
  if (!inside(finalPath)) throw new Error(`--record 路径必须位于 ${tmpRoot}${sep} 下（解析为 ${finalPath}）`);
  let existing = null;
  try {
    existing = lstatSync(finalPath);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (existing) {
    let real;
    try {
      real = realpathSync(finalPath);
    } catch (e) {
      throw new Error(`--record 目标不可解析 ${finalPath}: ${e.message}`);
    }
    if (!inside(real)) throw new Error(`--record 目标经符号链接逃逸 ${tmpRoot}${sep}（解析为 ${real}）`);
  }
  return finalPath;
}

function main(argv) {
  const i = argv.indexOf('--benchmark');
  if (i < 0 || !argv[i + 1]) {
    console.error('用法: node tools/benchmark-verify.mjs --benchmark <file.json> [--only Q1,Q2] [--json] [--record <file>]');
    return 2;
  }
  const file = argv[i + 1];
  const ri = argv.indexOf('--record');
  if (ri >= 0 && (!argv[ri + 1] || argv[ri + 1].startsWith('--'))) {
    console.error('用法: --record 需要一个文件路径（限 _tmp/ 下）');
    return 2;
  }
  const recordArg = ri >= 0 ? argv[ri + 1] : null;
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
  let recordPath = null;
  if (recordArg) {
    try {
      recordPath = resolveRecordPath(recordArg, { repoRoot });
    } catch (e) {
      console.error(`[benchmark-verify] ${e.message}`);
      return 2;
    }
  }
  const events = [];
  const result = verifyBenchmark(data, { cwd: repoRoot, only, ...(recordPath ? { onRun: (ev) => events.push(ev) } : {}) });
  let record = null;
  if (recordPath && result.schemaErrors.length === 0) {
    record = toReplayRecord(data, events, file, repoRoot);
    writeFileSync(recordPath, JSON.stringify(record, null, 2) + '\n');
  }
  if (argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.ok) {
    const bad = result.schemaErrors.length ? result.schemaErrors : result.results.filter((x) => !x.ok).flatMap((x) => x.errors.map((e) => `${x.id}: ${e}`));
    console.error(`[benchmark-verify] ${file}: ${bad.length} 处失败`);
    for (const e of bad) console.error(`  - ${e}`);
  } else {
    console.log(`[benchmark-verify] ${file}: OK（${result.results.length} 题）`);
  }
  if (record && !argv.includes('--json')) console.log(`[benchmark-verify] record: ${recordArg}（${record.questions.length} 题）`);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith('benchmark-verify.mjs')) process.exit(main(process.argv.slice(2)));
