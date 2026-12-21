#!/usr/bin/env node
// fact-extract.mjs — 派生事实提取 CLI：任意组合的输入 → 只含 facts 的 knowledge-report-v1。
//
// 用法:
//   node tools/fact-extract.mjs [--report <v1.json>] [--census <census.json>] [--references] [--out <path>]
//
// 输入契约（至少一个）：
//   --report     knowledge-report-v1 报告（经 validateKnowledgeReport；legacy 报告 exit 2）
//   --census     nop-census-v1 产物（经 tools/fsm-lib/census.mjs 的 validateCensus）
//   --references 只读调用 checkReferences(repoRoot)（仓库根由本模块位置决定，不依赖 cwd）
//   --out        写文件；缺省写 stdout
//
// 退出码: 0=成功；2=用法/IO/输入非法（facts 永不阻塞，成功即 0）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.2/§4；提取器在 tools/derived-facts.mjs。

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { checkReferences } from './check-doc-references.mjs';
import { validateCensus } from './fsm-lib/census.mjs';
import { serializeReport, validateKnowledgeReport } from './knowledge-report.mjs';
import { extractFacts, factsReport } from './derived-facts.mjs';

const USAGE = '用法: node tools/fact-extract.mjs [--report <v1.json>] [--census <census.json>] [--references] [--out <path>]';
// 仓库根由模块位置决定：tools/fact-extract.mjs → '..' 即仓库根，与 cwd 无关。
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function fail(message) {
  console.error(`[fact-extract] ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { references: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--report' || arg === '--census' || arg === '--out') {
      const value = argv[++i];
      if (!value) fail(`${arg} 缺少参数\n${USAGE}`);
      opts[arg.slice(2)] = value;
    } else if (arg === '--references') {
      opts.references = true;
    } else {
      fail(`未知参数 "${arg}"\n${USAGE}`);
    }
  }
  if (!opts.report && !opts.census && !opts.references) fail(USAGE);
  return opts;
}

async function readJson(file, label) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    fail(`${label} 不可读: ${file}（${e.code ?? e.message}）`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    fail(`${label} JSON 非法: ${file}: ${e.message}`);
  }
}

const opts = parseArgs(process.argv.slice(2));
const sources = {};
if (opts.report) {
  const report = await readJson(opts.report, '--report');
  try {
    validateKnowledgeReport(report);
  } catch (e) {
    fail(`输入不是 knowledge-report-v1: ${e.message}`);
  }
  sources.report = report;
}
if (opts.census) {
  const census = await readJson(opts.census, '--census');
  try {
    validateCensus(census);
  } catch (e) {
    fail(`census 非法: ${e.message}`);
  }
  sources.census = census;
}
if (opts.references) {
  try {
    sources.references = await checkReferences(REPO_ROOT);
  } catch (e) {
    fail(`references 扫描失败: ${e.message}`);
  }
}

let report;
try {
  report = factsReport(extractFacts(sources));
} catch (e) {
  fail(`提取失败: ${e.message}`);
}

let text;
try {
  text = serializeReport(report);
} catch (e) {
  fail(`输出报告非法: ${e.message}`);
}
if (opts.out) {
  try {
    await writeFile(opts.out, text, 'utf8');
  } catch (e) {
    fail(`--out 写入失败: ${opts.out}: ${e.message}`);
  }
} else {
  process.stdout.write(text);
}
