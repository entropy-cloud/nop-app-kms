#!/usr/bin/env node
// census.mjs — nop-census-v1 普查账本 CLI。
//
// 权威：docs/design/fsm-proof-toolchain.md §7。编排/校验在 tools/fsm-lib/census.mjs。
//
// 用法:
//   node tools/census.mjs --erp-dir <nop-app-erp> --entropy-dir <nop-entropy> [--out <file>]
//   --erp-dir / --entropy-dir 必填（不设绝对路径缺省，跨机可跑）；--out 缺省 _tmp/census/census.json（gitignore 面，不入库）。
//
// 退出码: 0=成功非空；1=语料为 0 或 schema 校验失败；2=参数/IO 错误。

import { mkdirSync, writeFileSync, statSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildCensus, validateCensus, totalCount } from './fsm-lib/census.mjs';

const PROGRAM = 'census.mjs';

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { out: '_tmp/census/census.json' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--erp-dir') opts.erpDir = argv[++i];
    else if (a === '--entropy-dir') opts.entropyDir = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else fail(`未知参数 "${a}"。用法: node tools/census.mjs --erp-dir <erp> --entropy-dir <entropy> [--out <file>]`, 2);
  }
  if (!opts.erpDir || !opts.entropyDir) {
    fail('缺少必填参数 --erp-dir / --entropy-dir。用法: node tools/census.mjs --erp-dir <erp> --entropy-dir <entropy> [--out <file>]', 2);
  }
  return opts;
}

function assertDir(label, p) {
  let real;
  try {
    real = realpathSync(p);
  } catch {
    fail(`${label} 不存在或不可读: ${p}`, 2);
  }
  if (!statSync(real).isDirectory()) fail(`${label} 不是目录: ${p}`, 2);
  return real;
}

function summaryLines(census) {
  const lines = [];
  for (const a of census.artifacts) {
    lines.push(`${a.repo}\t${a.kind}\tcount=${a.count}\twithExclusions=${a.dualCount.withExclusions}\twithoutExclusions=${a.dualCount.withoutExclusions}\tdeltaLayers=[${a.deltaLayers.join(',')}]`);
  }
  return lines;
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
  const opts = parseArgs(process.argv.slice(2));
  const erpDir = assertDir('--erp-dir', opts.erpDir);
  const entropyDir = assertDir('--entropy-dir', opts.entropyDir);

  let census;
  try {
    census = buildCensus({ erpDir, entropyDir, generatedAt: new Date().toISOString() });
  } catch (e) {
    fail(`schema 校验失败: ${e.message}`, 1);
  }
  if (totalCount(census) === 0) {
    fail('语料为 0（全部 kind count 之和 = 0）——零输出即失败', 1);
  }

  console.log(`schema=${census.schema} generatedAt=${census.generatedAt} artifacts=${census.artifacts.length}`);
  for (const line of summaryLines(census)) console.log(line);
  console.log(`hypotheses=${census.hypotheses.length} verified=${census.hypotheses.filter((h) => h.verified).length}/${census.hypotheses.length}`);
  for (const n of census.notes) console.log(`NOTE ${n}`);

  try {
    const outAbs = path.resolve(opts.out);
    mkdirSync(path.dirname(outAbs), { recursive: true });
    const json = JSON.stringify(census, null, 2);
    writeFileSync(outAbs, `${json}\n`);
    validateCensus(JSON.parse(json)); // 落盘后回读再校验：持久化形态仍是封闭键
    console.log(`out=${outAbs}`);
  } catch (e) {
    fail(`--out 落盘/回读校验失败: ${e.message}`, 2);
  }
  process.exit(0);
}
