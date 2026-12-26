#!/usr/bin/env node
// assert-arch-counts.mjs — arch-counts verify 键的断言包装（真实数据面，只读）。
//
// 跑两遍 `node tools/check-arch-patterns.mjs --data analyzed/erp-codegraph --json`
// （depth=1 与 depth=6，exit 1 为工具的诚实行为——PROC-01 实有 per-mutation FAIL），
// 对两份报告断言 2350 audit §2.5(c) 验收数字：
//   1. bizMutationOnClass + bizMutationOnInterfaceDecl = 469 + 472 拆分成立；
//   2. PROC-01 模型 summary applicable + notApplicable = 469；
//   3. PROC-02：depth=1 命中对象 0、depth=6 命中对象 > 0；
//   4. 两份报告的 PROC-02/PROC-03 assumptions 均携带 judgmentDepth。
// 全部成立 exit 0；任一不成立 exit 1 并列出失败项。
//
// 用法: node tools/tests/assert-arch-counts.mjs [--data analyzed/erp-codegraph]

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, '..', 'check-arch-patterns.mjs');

function parseArgs(argv) {
  const opts = { data: 'analyzed/erp-codegraph' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') opts.data = argv[++i];
    else {
      console.error(`assert-arch-counts.mjs: 未知参数 ${a}`);
      process.exit(2);
    }
  }
  return opts;
}

function runTool(data, depth) {
  const r = spawnSync(process.execPath, [TOOL, '--data', data, '--depth', String(depth), '--json'], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (!r.stdout || !r.stdout.includes('{')) {
    console.error(`assert-arch-counts.mjs: depth=${depth} 运行无 JSON 输出（stderr: ${String(r.stderr).slice(0, 400)}）`);
    process.exit(1);
  }
  const jsonText = r.stdout.slice(r.stdout.indexOf('{'));
  const split = /^bizMutationOnClass=(\d+) bizMutationOnInterfaceDecl=(\d+) judgmentDepth=(\d+)$/m.exec(r.stdout);
  if (!split) {
    console.error(`assert-arch-counts.mjs: depth=${depth} stdout 缺 bizMutationOnClass/… 拆分行`);
    process.exit(1);
  }
  return { report: JSON.parse(jsonText), split: { onClass: Number(split[1]), onInterface: Number(split[2]), depth: Number(split[3]) } };
}

const failures = [];
function expect(cond, label) {
  if (!cond) failures.push(label);
}

const opts = parseArgs(process.argv.slice(2));
const d1 = runTool(opts.data, 1);
const d6 = runTool(opts.data, 6);

// 1. 469 + 472 拆分（两遍运行一致；原始总数 941 = 469 + 472）
for (const [tag, run] of [['depth=1', d1], ['depth=6', d6]]) {
  const { split } = run;
  expect(split.onClass === 469, `${tag}: bizMutationOnClass=${split.onClass} ≠ 469`);
  expect(split.onInterface === 472, `${tag}: bizMutationOnInterfaceDecl=${split.onInterface} ≠ 472`);
  expect(split.onClass + split.onInterface === 941, `${tag}: 拆分和 ${split.onClass + split.onInterface} ≠ 941`);
  expect(split.depth === Number(tag.slice(6)), `${tag}: 拆分行 judgmentDepth=${split.depth} 与请求深度不一致`);
}

// 1. 判定对象拆分（工具 stdout 首行已在 stdout；报告侧以 PROC-01 summary 与
//    PROC-01 check 总数对账：判定对象逐条出 check）
const p01 = (rep) => rep.models.find((m) => m.model.startsWith('PROC-01'));
const p02 = (rep) => rep.models.find((m) => m.model === 'PROC-02 exemption-no-cross-domain-biz');
const p03 = (rep) => rep.models.find((m) => m.model === 'PROC-03 exemption-no-engine-components');

for (const [tag, rep] of [['depth=1', d1], ['depth=6', d6]]) {
  const s = p01(rep.report).summary;
  expect(s.applicable + s.notApplicable === 469, `${tag}: PROC-01 applicable+notApplicable=${s.applicable + s.notApplicable} ≠ 469`);
  const assumptions = [...p02(rep.report).checks, ...p03(rep.report).checks]
    .map((c) => String(c.message ?? ''))
    .filter((m) => m.includes('封闭世界假设'));
  expect(assumptions.length >= 2 && assumptions.every((m) => m.includes('judgmentDepth=')), `${tag}: PROC-02/PROC-03 assumptions 缺 judgmentDepth`);
}

const s1 = p02(d1.report).checks[0];
const s6 = p02(d6.report).checks[0];
expect(s1.verdict === 'PASS' && /命中对象 0 处/.test(s1.message ?? ''), `depth=1: PROC-02 应 PASS 且命中对象 0（实际 ${s1.verdict} / ${s1.message ?? ''}）`);
expect(s6.verdict === 'FAIL' && /命中对象 [1-9]/.test(s6.message ?? ''), `depth=6: PROC-02 应 FAIL 且命中对象非 0（实际 ${s6.verdict} / ${s6.message ?? ''}）`);
expect(/判定深度=1/.test(s1.message ?? ''), 'depth=1: 报告未标明判定深度');
expect(/判定深度=6/.test(s6.message ?? ''), 'depth=6: 报告未标明判定深度');

if (failures.length > 0) {
  console.error('assert-arch-counts.mjs: FAIL');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('assert-arch-counts: OK — split=469+472 applicable+notApplicable=469 proc02@depth1=0 proc02@depth6>0 judgmentDepth labeled');
process.exit(0);
