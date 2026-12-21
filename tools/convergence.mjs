// convergence.mjs — 收敛报告：把检查器输出与归因登记合成一个问题计数台账。
//
// 口径（与 docs/roadmaps/erp-analysis-convergence-roadmap.md 的「问题定义」一致）：
//   - problem = severity 为 error 或 warn 的 finding；
//   - attributed = problem 中 (check/code) 出现在 --attributed 名单里的；
//   - unexplained = problem - attributed；
//   - deepQuestionsFailed = 若给 --benchmark，则 replay harness 失败的题数；
//   - exitCode = unexplained > 0 或 deepQuestionsFailed > 0 ? 1 : 0。
//   info 级 finding 不是问题（它们是可校准的信号面）。
//
// 用法：node tools/convergence.mjs --consistency <report.json> [--attributed <list.json>]
//          [--benchmark <benchmark.json>] [--json]
// 退出码：0 收敛；1 有未解释问题或失败题；2 用法/IO。

import { readFileSync } from 'node:fs';
import { verifyBenchmark } from './benchmark-verify.mjs';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** MC 报告的 findings 容器既可能是键控对象，也可能是扁平数组。 */
export function flattenFindings(consistency) {
  if (!isPlainObject(consistency)) throw new Error('flattenFindings: 报告必须是对象');
  const f = consistency.findings ?? [];
  if (Array.isArray(f)) return f;
  if (isPlainObject(f)) return Object.values(f).flat();
  throw new Error('flattenFindings: findings 必须是数组或键控对象');
}

/**
 * @param {{consistency:object, attributed?:string[], benchmark?:object|null}} input
 * @returns {{error:number,warn:number,info:number,problems:number,attributed:number,unexplained:number,deepQuestionsFailed:number|null,exitCode:number,unexplainedKeys:string[]}}
 */
export function buildConvergence({ consistency, attributed = [], benchmark = null }) {
  const rows = flattenFindings(consistency);
  const sev = (r) => (r?.severity === 'error' || r?.severity === 'warn' ? r.severity : 'info');
  const counts = { error: 0, warn: 0, info: 0 };
  for (const r of rows) counts[sev(r)]++;
  const attributedSet = new Set(attributed);
  const problems = rows.filter((r) => sev(r) !== 'info');
  const unattributed = problems.filter((r) => !attributedSet.has(`${r.check}/${r.code}`));
  const deepQuestionsFailed = benchmark ? verifyBenchmark(benchmark).results.filter((x) => !x.ok).length : null;
  return {
    error: counts.error,
    warn: counts.warn,
    info: counts.info,
    problems: problems.length,
    attributed: problems.length - unattributed.length,
    unexplained: unattributed.length,
    deepQuestionsFailed,
    exitCode: unattributed.length > 0 || (deepQuestionsFailed ?? 0) > 0 ? 1 : 0,
    unexplainedKeys: [...new Set(unattributed.map((r) => `${r.check}/${r.code}`))].sort(),
  };
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${label}: 无法读取 ${file}: ${e.message}`);
  }
}

function main(argv) {
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
  };
  const consistencyFile = opt('--consistency');
  if (!consistencyFile) {
    console.error('用法: node tools/convergence.mjs --consistency <report.json> [--attributed <list.json>] [--benchmark <benchmark.json>] [--json]');
    return 2;
  }
  let result;
  try {
    const attributedFile = opt('--attributed');
    const benchmarkFile = opt('--benchmark');
    result = buildConvergence({
      consistency: readJson(consistencyFile, 'consistency'),
      attributed: attributedFile ? readJson(attributedFile, 'attributed') : [],
      benchmark: benchmarkFile ? readJson(benchmarkFile, 'benchmark') : null,
    });
  } catch (e) {
    console.error(`[convergence] ${e.message}`);
    return 2;
  }
  if (argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`[convergence] error=${result.error} warn=${result.warn} info=${result.info} ` +
      `attributed=${result.attributed} unexplained=${result.unexplained}` +
      (result.deepQuestionsFailed === null ? '' : ` deepQuestionsFailed=${result.deepQuestionsFailed}`));
    if (result.unexplainedKeys.length) console.log(`  unexplained: ${result.unexplainedKeys.join(', ')}`);
  }
  return result.exitCode;
}

if (process.argv[1] && process.argv[1].endsWith('convergence.mjs')) process.exit(main(process.argv.slice(2)));
