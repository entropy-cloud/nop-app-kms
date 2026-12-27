#!/usr/bin/env node
/**
 * wf-task-differential-cli.mjs — 差分 ④–⑨ 与 Bean 守卫穷举对账 / 状态轴双口径普查 CLI。
 *
 * 用法:
 *   node tools/fsm-lib/wf-task-differential-cli.mjs diff --input <input.json> [--strict] [--out <path>]
 *   node tools/fsm-lib/wf-task-differential-cli.mjs census-dual --input <census.json> [--out <path>]
 *
 * 退出码（契约钉死）：
 *   2 = usage / 缺输入 / 封闭键错 / --out 写 analyzed/
 *   1 = violated ∧ approx:exact 且 --strict（WARN 封顶取消后的阻塞门禁）
 *   0 = proved / skipped / unprovable，或 violated 不带 --strict、或 violated ∧ approx≠exact
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  DifferentialError, censusDualScope, diff, gateDecision, isProtectedOut,
  validateInput,
} from './wf-task-differential.mjs';
import { validateCensus } from './census.mjs';

const USAGE = '用法: node tools/fsm-lib/wf-task-differential-cli.mjs (diff --input <input.json> | census-dual --input <census.json>) [--strict] [--out <path>]';

function parseArgs(argv) {
  if (argv.length < 2) return null;
  const mode = argv[0];
  if (mode !== 'diff' && mode !== 'census-dual') return null;
  const opts = { mode, input: null, strict: false, out: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') { opts.strict = true; continue; }
    if (a === '--input' || a === '--out') {
      if (i + 1 >= argv.length) return null;
      opts[a.slice(2)] = argv[++i];
      continue;
    }
    return null;
  }
  if (!opts.input) return null;
  return opts;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  if (opts.out !== null && isProtectedOut(opts.out)) {
    process.stderr.write(`[wf-task-differential] --out refuses protected analyzed/ path: ${opts.out}\n`);
    return 2;
  }
  let report;
  try {
    const raw = JSON.parse(await readFile(opts.input, 'utf8'));
    if (opts.mode === 'diff') {
      report = await diff(validateInput(raw));
    } else {
      report = censusDualScope(validateCensus(raw));
    }
  } catch (e) {
    if (e instanceof DifferentialError || e instanceof SyntaxError || e.code === 'ENOENT' || e.code === 'EISDIR') {
      process.stderr.write(`[wf-task-differential] ${e.message}\n`);
      return 2;
    }
    process.stderr.write(`[wf-task-differential] ${e.message}\n`);
    return 2;
  }
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.out !== null) {
    await mkdir(path.dirname(path.resolve(opts.out)), { recursive: true });
    await writeFile(opts.out, text, 'utf8');
  } else {
    process.stdout.write(text);
  }
  if (opts.mode === 'diff' && opts.strict && gateDecision(report) === 'blocked') return 1;
  return 0;
}

const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) {
  process.exitCode = await main(process.argv.slice(2));
}
