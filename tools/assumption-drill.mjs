#!/usr/bin/env node
// assumption-drill.mjs — 假定账本枚举与降级演练 CLI（M4-WI11）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.1/§3/§4.2；库在 assumption-ledger.mjs。
//
// 用法:
//   node assumption-drill.mjs --report <v1.json> --ledger [--out <path>]
//   node assumption-drill.mjs --report <v1.json> --refute <refutation.json> --out <path>
//
// 动作（恰好一个）:
//   --ledger   stdout 输出 envelope；--out 写出 collectAssumptions 的完整账本 JSON
//              （含 text/entries/emptyAssumptions，供后续取假定 id）。
//   --refute   refutation 文件为单个对象或对象数组；--out 必填，用 serializeReport
//              写出演练后的 knowledge-report-v1。
//
// 退出码: 用法/IO → 2；报告或 refutation 非法（含 owner-doc 指针不可解析）→ 1
//         （stderr `[assumption-drill] <message>`）；成功 → 0。
// envelope（stdout，键稳定）:
//   {schema: 'assumption-drill-v1', action,
//    ledger?: {assumptions: [{id, count}], empty: <number>, total},
//    drill?: {downgraded, retainedChecks, judgmentsAdded, idempotent, out}}

import { readFileSync, writeFileSync } from 'node:fs';
import { collectAssumptions, drillReport } from './assumption-ledger.mjs';
import { serializeReport, validateKnowledgeReport } from './knowledge-report.mjs';

const USAGE = [
  '用法:',
  '  node assumption-drill.mjs --report <v1.json> --ledger [--out <path>]',
  '  node assumption-drill.mjs --report <v1.json> --refute <refutation.json> --out <path>',
].join('\n');

function fail(message, code) {
  console.error(`[assumption-drill] ${message}`);
  process.exit(code);
}

function readJson(path, what) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    fail(`无法读取 ${what}: ${path}`, 2);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    fail(`${what} 不是合法 JSON: ${e.message}`, 1);
  }
}

function writeText(path, text, what) {
  try {
    writeFileSync(path, text, 'utf8');
  } catch (e) {
    fail(`写出 ${what} 失败: ${e.message}`, 2);
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log(USAGE);
    return;
  }
  let reportPath = null;
  let refutePath = null;
  let outPath = null;
  let ledgerAction = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--report') {
      const value = args[++i];
      if (!value) fail('--report 需要一个文件参数', 2);
      reportPath = value;
    } else if (arg === '--refute') {
      const value = args[++i];
      if (!value) fail('--refute 需要一个文件参数', 2);
      refutePath = value;
    } else if (arg === '--out') {
      const value = args[++i];
      if (!value) fail('--out 需要一个文件参数', 2);
      outPath = value;
    } else if (arg === '--ledger') {
      ledgerAction = true;
    } else {
      fail(`未知参数 "${arg}"`, 2);
    }
  }
  if (!reportPath) fail('缺少 --report <v1.json>', 2);
  if (ledgerAction === (refutePath !== null)) fail('必须且只能指定一个动作：--ledger 或 --refute', 2);
  if (refutePath !== null && !outPath) fail('--refute 需要 --out <path>', 2);

  const report = readJson(reportPath, '报告');
  try {
    validateKnowledgeReport(report);
  } catch (e) {
    fail(`报告非法: ${e.message}`, 1);
  }

  if (ledgerAction) {
    let ledger;
    try {
      ledger = collectAssumptions(report);
    } catch (e) {
      fail(`账本枚举失败: ${e.message}`, 1);
    }
    if (outPath) writeText(outPath, `${JSON.stringify(ledger, null, 2)}\n`, '完整账本');
    console.log(JSON.stringify({
      schema: 'assumption-drill-v1',
      action: 'ledger',
      ledger: {
        assumptions: ledger.assumptions.map((a) => ({ id: a.id, count: a.count })),
        empty: ledger.emptyAssumptions.length,
        total: ledger.total,
      },
    }));
    return;
  }

  const refutations = readJson(refutePath, 'refutation');
  let result;
  try {
    result = drillReport(report, refutations, { artifactPath: outPath });
  } catch (e) {
    fail(e.message, 1);
  }
  writeText(outPath, serializeReport(result.report), '演练报告');
  console.log(JSON.stringify({
    schema: 'assumption-drill-v1',
    action: 'refute',
    drill: {
      downgraded: result.downgraded,
      retainedChecks: result.retainedChecks,
      judgmentsAdded: result.judgmentsAdded,
      idempotent: result.idempotent,
      out: outPath,
    },
  }));
}

main();
