#!/usr/bin/env node
// signal-calibrate.mjs — heuristic signal 校准 CLI（M4-WI12）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.3/§5；库在 signal-calibration.mjs。
//
// 用法:
//   node signal-calibrate.mjs --reports <dir|file[,file...]> [--min-labels <n>]
//                             [--out <path>] [--out-report <path> --observed-at <iso>]
//
//   --reports       逗号分隔的目录或文件；目录取排序后的 *.json。
//   --min-labels    标签下限（默认 POLICY.minLabels）；不足则该 kind unprovable。
//   --out           写出完整 calibration JSON。
//   --out-report    写出 knowledge-report-v1（每 kind 一条 judgment 建议）；需 --observed-at。
//   --observed-at   判断时间，来自输入记录，不来自时钟（写入 judgment）。
//
// 退出码: 成功 → 0（含全部 unprovable 的诚实结果）；输入非法 → 1
//         （stderr `[signal-calibrate] <message>`）；用法/IO → 2。
// envelope（stdout，键稳定）:
//   {schema: 'signal-calibration-v1', reports, signals, labels, minLabels,
//    recall, recallState, recallReason, positiveLabelsTotal, matchedPositiveLabels,
//    kinds: [{kind, signals, signalsLabeled, positiveLabels, negativeLabels,
//             labeledLabels, precision, state, reason, action}],
//    recommendations, conflicts}
//
// 建议只是 judgment：本 CLI 不修改任何 signal、报告或工具类别（§5）。

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { calibrate, recommend, recommendationReport } from './signal-calibration.mjs';
import { compareUtf8, serializeReport, validateKnowledgeReport } from './knowledge-report.mjs';

const USAGE = [
  '用法:',
  '  node signal-calibrate.mjs --reports <dir|file[,file...]> [--min-labels <n>]',
  '                            [--out <path>] [--out-report <path> --observed-at <iso>]',
].join('\n');

function fail(message, code) {
  console.error(`[signal-calibrate] ${message}`);
  process.exit(code);
}

function readJson(path, what) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    fail(`无法读取${what}: ${path}`, 2);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    fail(`${what}不是合法 JSON (${path}): ${e.message}`, 1);
  }
}

function writeText(path, text, what) {
  try {
    writeFileSync(path, text, 'utf8');
  } catch (e) {
    fail(`写出${what}失败 (${path}): ${e.message}`, 2);
  }
}

/** 展开 --reports：每项是目录（排序后的 *.json）或文件；同一路径只读一次。 */
function expandReports(spec) {
  const paths = [];
  for (const part of spec.split(',')) {
    if (!part) fail('--reports 含空项', 2);
    let st;
    try {
      st = statSync(part);
    } catch {
      fail(`报告路径不存在: ${part}`, 2);
    }
    if (st.isDirectory()) {
      let names;
      try {
        names = readdirSync(part);
      } catch (e) {
        fail(`无法读取目录 ${part}: ${e.message}`, 2);
      }
      const json = names.filter((n) => n.endsWith('.json')).sort(compareUtf8).map((n) => join(part, n));
      if (json.length === 0) fail(`目录中没有 *.json 报告: ${part}`, 2);
      paths.push(...json);
    } else if (st.isFile()) {
      paths.push(part);
    } else {
      fail(`不是文件或目录: ${part}`, 2);
    }
  }
  return [...new Set(paths)];
}

function parseArgs(argv) {
  const opts = { reports: null, minLabels: undefined, out: null, outReport: null, observedAt: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const take = () => {
      const value = argv[++i];
      if (value === undefined) fail(`${arg} 需要一个值`, 2);
      return value;
    };
    if (arg === '--reports') {
      opts.reports = take();
    } else if (arg === '--min-labels') {
      const raw = take();
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) fail(`--min-labels 必须是正整数（得到 "${raw}"）`, 2);
      opts.minLabels = n;
    } else if (arg === '--out') {
      opts.out = take();
    } else if (arg === '--out-report') {
      opts.outReport = take();
    } else if (arg === '--observed-at') {
      opts.observedAt = take();
    } else {
      fail(`未知参数 "${arg}"`, 2);
    }
  }
  if (!opts.reports) fail('缺少 --reports <dir|file[,file...]>', 2);
  if (opts.outReport && !opts.observedAt) fail('--out-report 需要 --observed-at <iso>', 2);
  return opts;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help')) {
    console.log(USAGE);
    return;
  }
  if (argv.length === 0) {
    console.error(USAGE);
    process.exit(2);
  }
  const opts = parseArgs(argv);

  const reports = expandReports(opts.reports).map((path) => {
    const report = readJson(path, '报告');
    try {
      validateKnowledgeReport(report);
    } catch (e) {
      fail(`报告非法 (${path}): ${e.message}`, 1);
    }
    return report;
  });

  let calibration;
  try {
    calibration = calibrate(reports, opts.minLabels === undefined ? {} : { minLabels: opts.minLabels });
  } catch (e) {
    fail(`校准失败: ${e.message}`, 1);
  }
  const recommendations = recommend(calibration);

  if (opts.out) writeText(opts.out, `${JSON.stringify(calibration, null, 2)}\n`, '校准 JSON');
  if (opts.outReport) {
    let rec;
    try {
      rec = recommendationReport(calibration, { observedAt: opts.observedAt });
    } catch (e) {
      fail(`生成建议报告失败: ${e.message}`, 1);
    }
    writeText(opts.outReport, serializeReport(rec), '建议报告');
  }

  const envelope = {
    schema: 'signal-calibration-v1',
    reports: calibration.reports,
    signals: calibration.signals,
    labels: calibration.labels,
    minLabels: calibration.minLabels,
    recall: calibration.recall,
    recallState: calibration.recallState,
    recallReason: calibration.recallReason,
    positiveLabelsTotal: calibration.positiveLabelsTotal,
    matchedPositiveLabels: calibration.matchedPositiveLabels,
    kinds: calibration.kinds.map((k) => ({
      kind: k.kind,
      signals: k.signals,
      signalsLabeled: k.signalsLabeled,
      positiveLabels: k.positiveLabels,
      negativeLabels: k.negativeLabels,
      labeledLabels: k.labeledLabels,
      precision: k.precision,
      state: k.state,
      reason: k.reason,
      action: recommendations.find((r) => r.kind === k.kind).action,
    })),
    recommendations,
    conflicts: calibration.conflicts,
  };
  console.log(JSON.stringify(envelope));
}

main();
