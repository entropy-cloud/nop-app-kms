#!/usr/bin/env node
// counterexample-audit.mjs — 反例库自检与 exact 声称审计 CLI（M4-WI13）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.1/§2.2/§3/§4.2；库与审计在
// counterexample-library.mjs（本 CLI 只是薄包装）。
//
// 用法:
//   node counterexample-audit.mjs --verify-library
//   node counterexample-audit.mjs --report <v1.json> --out <path> --observed-at <iso>
//   node counterexample-audit.mjs --help
//
// 动作（恰好一个）:
//   --verify-library  自检 LIBRARY（每条恰好违反目标性质）并打印汇总。
//   --report          审计 v1 报告：--out 必填（用 serializeReport 写出），
//                     --observed-at 必填（judgment 的 observedAt 来自输入记录，不来自时钟）。
//
// 退出码: 用法/IO → 2；报告非法或自检失败 → 1（stderr `[counterexample-audit] <message>`）；成功 → 0。
// envelope（stdout，键稳定）:
//   {schema: 'counterexample-audit-v1', action,
//    counts?: {entries} | {covered, missing, ignored, adjudicated},
//    properties?: [<性质键，升序>], out?: <写出路径>}

import { readFileSync, writeFileSync } from 'node:fs';
import { LIBRARY, auditReport, verifyLibrary } from './counterexample-library.mjs';
import { serializeReport, validateKnowledgeReport } from './knowledge-report.mjs';

const SCHEMA = 'counterexample-audit-v1';

const USAGE = [
  '用法:',
  '  node counterexample-audit.mjs --verify-library',
  '  node counterexample-audit.mjs --report <v1.json> --out <path> --observed-at <iso>',
].join('\n');

function fail(message, code) {
  console.error(`[counterexample-audit] ${message}`);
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

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log(USAGE);
    return;
  }
  let reportPath = null;
  let outPath = null;
  let observedAt = null;
  let verifyAction = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--verify-library') {
      verifyAction = true;
    } else if (arg === '--report') {
      const value = args[++i];
      if (!value) fail('--report 需要一个文件参数', 2);
      reportPath = value;
    } else if (arg === '--out') {
      const value = args[++i];
      if (!value) fail('--out 需要一个文件参数', 2);
      outPath = value;
    } else if (arg === '--observed-at') {
      const value = args[++i];
      if (!value) fail('--observed-at 需要一个 ISO 8601 时间参数', 2);
      observedAt = value;
    } else {
      fail(`未知参数 "${arg}"`, 2);
    }
  }

  if (verifyAction === (reportPath !== null)) {
    fail('必须且只能指定一个动作：--verify-library 或 --report <v1.json>', 2);
  }

  if (verifyAction) {
    let result;
    try {
      result = verifyLibrary(LIBRARY);
    } catch (e) {
      fail(e.message, 1);
    }
    console.log(JSON.stringify({
      schema: SCHEMA,
      action: 'verify-library',
      counts: { entries: result.entries },
      properties: result.properties,
    }));
    return;
  }

  if (!outPath) fail('--report 需要 --out <path>', 2);
  if (!observedAt) {
    fail('--report 需要 --observed-at <iso>（judgment 的 observedAt 来自输入记录，不来自时钟）', 2);
  }
  const report = readJson(reportPath, '报告');
  try {
    validateKnowledgeReport(report);
  } catch (e) {
    fail(`报告非法: ${e.message}`, 1);
  }
  let result;
  try {
    result = auditReport(report, { observedAt });
  } catch (e) {
    fail(e.message, 1);
  }
  try {
    writeFileSync(outPath, serializeReport(result.report), 'utf8');
  } catch (e) {
    fail(`写出审计报告失败: ${e.message}`, 2);
  }
  console.log(JSON.stringify({
    schema: SCHEMA,
    action: 'audit',
    counts: result.counts,
    properties: result.properties,
    out: outPath,
  }));
}

main();
