#!/usr/bin/env node
// failset-equality.mjs — 双仓 FAIL 集对账（WI4 计划 verify 键 failset-eq）。
//
// 流程（按计划 Verification 草案钉死）：
//   1. XDEF_TEXT 物化：erp 单体常量未导出时，以正则从源码提取 JSON 字符串反序列化写入
//      mktemp 临时目录（不入仓）。Phase 3 单体改为具名导出后优先 import 消费，物化兜底。
//   2. 分别跑 erp 单体（npm 面文件默认白名单）与 kms fsm-check（--methods 同一白名单文件）
//      于 erp 全部 107 个模型。
//   3. 归一化：两侧输出各取 FAIL 行，解析为 (modelBasename, checkId) 有序对集合
//      （detail 自由文本不参与比较）。
//   4. 集合 diff 为空且两侧均等于基线 fixture（6 条）→ exit 0；否则打印差异并 exit 1。
//
// 用法: node tools/tests/failset-equality.mjs   （在 kms 仓库根运行）
// 环境: ERP_DIR（默认 /Volumes/data2/app/nop-app-erp）

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KMS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ERP_ROOT = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
const WHITELIST = path.join(ERP_ROOT, 'tools', 'state-machine-methods.whitelist');
const FIXTURE = path.join(KMS_ROOT, 'tools', 'tests', 'fixtures', 'failset-baseline.json');

function fail(msg) {
  console.error(`[failset-equality] FAIL ${msg}`);
  process.exit(1);
}

// ---- 1. XDEF 物化 ----
function materializeXdef(tmpDir) {
  const monolithPath = path.join(ERP_ROOT, 'tools', 'check-state-machine-proofs.mjs');
  // 单体为 CLI 入口（顶层即执行校验），不可 import 消费；按 WI4 计划钉死的物化机制：
  // 以正则从源码提取 XDEF_TEXT JSON 字符串反序列化写入临时目录（兼容 `export const` 具名导出形态）。
  const src = readFileSync(monolithPath, 'utf8');
  const m = src.match(/^(?:export )?const XDEF_TEXT = (".*");$/m);
  if (!m) fail(`无法从 erp 单体提取 XDEF_TEXT（${monolithPath}）`);
  const text = JSON.parse(m[1]);
  const p = path.join(tmpDir, 'state-machine.xdef');
  writeFileSync(p, text);
  return p;
}

function collectModels() {
  const models = [];
  for (const dir of ['state-machines', path.join('state-machines', 'generated')]) {
    const abs = path.join(ERP_ROOT, dir);
    let found;
    try {
      found = readdirSync(abs).filter((f) => f.endsWith('.fsm.xml')).sort();
    } catch (e) {
      fail(`无法读取模型目录 ${abs}: ${e.message}`);
    }
    if (!found.length) fail(`模型目录为空: ${abs}`);
    models.push(...found.map((f) => path.join(abs, f)));
  }
  return models;
}

// ---- 3. FAIL 行归一化为 (modelBasename, checkId) 集合 ----
export function parseFailPairs(stdout) {
  const pairs = new Set();
  let model = null;
  for (const line of stdout.split(/\r?\n/)) {
    const h = line.match(/^== (.+?)(?: — states=|$)/);
    if (h) { model = path.basename(h[1]); continue; }
    if (!line.startsWith('FAIL')) continue;
    const m = line.match(/^FAIL {2}(.+?)(?: {2}\[|$)/);
    if (!m) fail(`无法解析 FAIL 行: ${line}`);
    if (!model) fail(`FAIL 行缺少模型上下文: ${line}`);
    pairs.add(`${model}::${m[1].trim()}`);
  }
  return pairs;
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (r.error) fail(`无法执行 ${cmd}: ${r.error.message}`);
  return r;
}

function fmt(pairs) {
  return [...pairs].sort().map((s) => `  ${s}`).join('\n') || '  (空)';
}

// ---- main（仅直接执行时运行；被 erp-full-baseline.mjs import 时不触发） ----
const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === new URL(`file://${realpathSync(process.argv[1])}`).href;
  } catch {
    return false;
  }
})();
if (!invokedDirectly) {
  // 仅供复用 parseFailPairs 的调用方：跳过对账主流程
} else {
const tmpDir = mkdtempSync(path.join(tmpdir(), 'wi4-failset-'));
try {
  const xdef = materializeXdef(tmpDir);
  const models = collectModels();

  const erp = run(process.execPath, [path.join(ERP_ROOT, 'tools', 'check-state-machine-proofs.mjs'),
    path.join(ERP_ROOT, 'state-machines'), path.join(ERP_ROOT, 'state-machines', 'generated')],
  { cwd: ERP_ROOT });
  const kms = run(process.execPath, [path.join(KMS_ROOT, 'tools', 'fsm-check.mjs'),
    '--methods', WHITELIST, xdef, ...models], { cwd: KMS_ROOT });

  const erpPairs = parseFailPairs(erp.stdout);
  const kmsPairs = parseFailPairs(kms.stdout);
  const baseline = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  const expected = new Set(baseline.expectedPairs.map((p) => `${p.model}::${p.checkId}`));

  console.log(`[failset-equality] models=${models.length} erpFAIL=${erpPairs.size} kmsFAIL=${kmsPairs.size} baseline=${expected.size}`);

  const onlyErp = [...erpPairs].filter((p) => !kmsPairs.has(p));
  const onlyKms = [...kmsPairs].filter((p) => !erpPairs.has(p));
  if (onlyErp.length || onlyKms.length) {
    console.error(`[failset-equality] 两侧 FAIL 集不一致\n仅 erp:\n${fmt(new Set(onlyErp))}\n仅 kms:\n${fmt(new Set(onlyKms))}`);
    process.exitCode = 1;
  } else {
    console.log('[failset-equality] 两侧 FAIL 集一致');
  }
  const driftBaseline = [...kmsPairs].filter((p) => !expected.has(p));
  const missingBaseline = [...expected].filter((p) => !kmsPairs.has(p));
  if (driftBaseline.length || missingBaseline.length) {
    console.error(`[failset-equality] 与基线 fixture 不符\n多出:\n${fmt(new Set(driftBaseline))}\n缺失:\n${fmt(new Set(missingBaseline))}`);
    process.exitCode = 1;
  } else {
    console.log(`[failset-equality] 命中基线 ${expected.size} 条（fixture comment: ${baseline.comment?.slice(0, 40)}…）`);
  }
  if (process.exitCode) process.exit(process.exitCode);
  console.log('[failset-equality] OK');
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
}
