#!/usr/bin/env node
// erp-full-baseline.mjs — erp-full 键的机械包装（WI4 交付门修复）。
//
// `npm run check:state-machine-proofs` 的 raw exit 1 是计划钉死的基线预期（真实结构判定
// failed=64（WI13 D 驱动重生成后基线，原 WI4 基线为 6）不消失），无法产生 exit=0 pass 行。本 wrapper 把"基线不回归"机械化：
//   1. spawn `npm run check:state-machine-proofs`（cwd=erp 仓）
//   2. 解析输出 models=107、failed=64
//   3. FAIL 集按 (modelBasename, checkId) 规则（复用 failset-equality 的解析）与
//      tools/tests/fixtures/failset-baseline.json 比对
// 全部命中 → exit 0；任何不符 → exit 1 并打印差异。
//
// 用法: node tools/tests/erp-full-baseline.mjs   （在 kms 仓库根运行）
// 环境: ERP_DIR（默认 /Volumes/data2/app/nop-app-erp）

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFailPairs } from './failset-equality.mjs';

const KMS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ERP_ROOT = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
const FIXTURE = path.join(KMS_ROOT, 'tools', 'tests', 'fixtures', 'failset-baseline.json');

function fail(msg) {
  console.error(`[erp-full-baseline] FAIL ${msg}`);
  process.exit(1);
}

const r = spawnSync('npm', ['run', 'check:state-machine-proofs'], {
  cwd: ERP_ROOT,
  encoding: 'utf8',
});
if (r.error) fail(`无法执行 npm run check:state-machine-proofs: ${r.error.message}`);
const out = (r.stdout ?? '') + (r.stderr ?? '');

const summary = out.match(/\[check-state-machine-proofs\] models=(\d+) failed=(\d+)/);
if (!summary) fail(`未解析到汇总行（models/failed）。原始输出尾部:\n${out.slice(-400)}`);
const [, models, failed] = summary;

const pairs = parseFailPairs(r.stdout ?? '');
const baseline = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const expected = new Set(baseline.expectedPairs.map((p) => `${p.model}::${p.checkId}`));

console.log(`[erp-full-baseline] raw exit=${r.status} models=${models} failed=${failed} baseline=${expected.size}`);

let bad = 0;
if (models !== '107') { console.error(`[erp-full-baseline] models 预期 107，实得 ${models}`); bad++; }
if (failed !== '64') { console.error(`[erp-full-baseline] failed 预期 64（WI13 基线），实得 ${failed}`); bad++; }
const extra = [...pairs].filter((p) => !expected.has(p));
const missing = [...expected].filter((p) => !pairs.has(p));
if (extra.length) { console.error(`[erp-full-baseline] 多出基线之外的 FAIL:\n${extra.map((s) => `  ${s}`).join('\n')}`); bad++; }
if (missing.length) { console.error(`[erp-full-baseline] 缺失基线 FAIL:\n${missing.map((s) => `  ${s}`).join('\n')}`); bad++; }

if (bad) process.exit(1);
console.log('[erp-full-baseline] OK: failed=64 基线不回归（WI13 版本切换），FAIL 集与 fixture 逐条命中');
