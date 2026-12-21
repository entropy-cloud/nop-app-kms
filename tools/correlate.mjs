#!/usr/bin/env node
// correlate.mjs — 跨产物关联 CLI：任意输入子集 → 只含 facts 的 knowledge-report-v1。
//
// 用法:
//   node tools/correlate.mjs [--model <p>] [--orm <p>] [--runtime <p>] [--annotations <p>]
//                            [--check-report <p>] [--gap-registry <p>] [--out <p>]
//
// 输入契约（至少一个）：
//   --model          analyzed/erp-model/indexes.json
//   --orm            analyzed/erp-orm/indexes.json
//   --runtime        analyzed/erp-runtime/runtime-analysis.json
//   --annotations    analyzed/erp-annotations/annotations.json
//   --check-report   analyzed/erp-orm/check-reports/state-machine-proofs.json
//   --gap-registry   docs/reports/model-knowledge-ingestion/gap-registry.json
//   --out            写文件；缺省写 stdout
//
// 缺失输入的 join 以 join-skipped 事实登记（state: absent），不是错误。
// 退出码: 0=成功；2=用法 / IO / 非法 JSON / 形状不符（facts 永不阻塞，成功即 0）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.2/§4；实现在 tools/correlation-facts.mjs。

import { writeFile } from 'node:fs/promises';
import { CorrelationError, correlate, factsReport, loadArtifacts } from './correlation-facts.mjs';
import { serializeReport } from './knowledge-report.mjs';

const USAGE = '用法: node tools/correlate.mjs [--model <p>] [--orm <p>] [--runtime <p>] [--annotations <p>] [--check-report <p>] [--gap-registry <p>] [--out <p>]';

const INPUT_FLAGS = Object.freeze({
  '--model': 'model',
  '--orm': 'orm',
  '--runtime': 'runtime',
  '--annotations': 'annotations',
  '--check-report': 'checkReport',
  '--gap-registry': 'gapRegistry',
});

function fail(message) {
  console.error(`[correlate] ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const paths = {};
  let out;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (INPUT_FLAGS[arg]) {
      const value = argv[++i];
      if (!value) fail(`${arg} 缺少参数\n${USAGE}`);
      paths[INPUT_FLAGS[arg]] = value;
    } else if (arg === '--out') {
      const value = argv[++i];
      if (!value) fail(`--out 缺少参数\n${USAGE}`);
      out = value;
    } else {
      fail(`未知参数 "${arg}"\n${USAGE}`);
    }
  }
  if (Object.keys(paths).length === 0) fail(USAGE);
  return { paths, out };
}

const { paths, out } = parseArgs(process.argv.slice(2));

let report;
try {
  const artifacts = await loadArtifacts(paths);
  report = factsReport(correlate(artifacts));
} catch (e) {
  fail(e instanceof CorrelationError ? e.message : `关联失败: ${e.message}`);
}

let text;
try {
  text = serializeReport(report);
} catch (e) {
  fail(`输出报告非法: ${e.message}`);
}

if (out) {
  try {
    await writeFile(out, text, 'utf8');
  } catch (e) {
    fail(`--out 写入失败: ${out}: ${e.message}`);
  }
} else {
  process.stdout.write(text);
}
