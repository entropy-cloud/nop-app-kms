#!/usr/bin/env node
// run-ci-gate.mjs — WI18 聚合入口 check:ci-gate 的一键门脚本（set -e 语义：任一非零即整体红）。
//
// 序列（计划 2026-12-29-2130-wi18-ci-gate-plan.md Phase 1）：
//   test:erp-rules（五 checker fixture 回归）
//   → 五 checker --baseline 对账（对 ../nop-app-erp 棘轮；存量 FAIL 面在 baseline 内即绿，只挡新增）
//   → test:spec（规约对账 fixture 测试）
//   → check:proofs + check:docs（kms 证明链与文档卫生）
// 每步继承 stdio 实时输出；非零即停并整体 exit 1。不静默（无 continue-on-error 语义）。

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const STEPS = [
  ['test:erp-rules（五 checker fixture 回归）', ['npm', ['run', 'test:erp-rules']]],
  ['check:java-style --baseline 对账', ['node', ['tools/check-java-platform-style.mjs', '--repo', '../nop-app-erp', '--baseline', 'tools/data/erp-rules-baseline/java-style.json']]],
  ['check:biz-structure --baseline 对账', ['node', ['tools/check-biz-structure.mjs', '--repo', '../nop-app-erp', '--orm', 'analyzed/erp-orm', '--baseline', 'tools/data/erp-rules-baseline/biz-structure.json']]],
  ['check:orm-rules --baseline 对账', ['node', ['tools/check-orm-model-rules.mjs', '--repo', '../nop-app-erp', '--baseline', 'tools/data/erp-rules-baseline/orm-rules.json']]],
  ['check:test-e2e --baseline 对账', ['node', ['tools/check-test-e2e-rules.mjs', '--repo', '../nop-app-erp', '--baseline', 'tools/data/erp-rules-baseline/test-e2e.json']]],
  ['check:repo-process --baseline 对账', ['node', ['tools/check-repo-process-rules.mjs', '--repo', '../nop-app-erp', '--baseline', 'tools/data/erp-rules-baseline/repo-process.json']]],
  ['test:spec（规约对账 fixture 测试）', ['npm', ['run', 'test:spec']]],
  ['check:proofs（kms 证明链）', ['npm', ['run', 'check:proofs']]],
  ['check:docs（kms 文档卫生）', ['npm', ['run', 'check:docs']]],
];

let failed = null;
for (const [label, [cmd, args]] of STEPS) {
  console.log(`\n===== ci-gate: ${label} =====`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (r.error) {
    console.error(`ci-gate: ${label} 启动失败（${r.error.message}）`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`ci-gate: ${label} exit=${r.status} —— 非零即红（set -e 语义，停止后续步骤）`);
    failed = { label, status: r.status };
    break;
  }
}

if (failed) process.exit(failed.status ?? 1);
console.log('\n===== ci-gate: 全部步骤绿（五 checker 棘轮对账 + 规约对账 + proofs/docs）=====');
process.exit(0);
