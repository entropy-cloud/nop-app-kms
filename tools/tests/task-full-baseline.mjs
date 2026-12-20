#!/usr/bin/env node
// task-full-baseline.mjs — task-check 全量语料基线（WI14 交付，erp-full-baseline 先例）。
//
// 1. census walkFiles 同款递归枚举语料（排除 target/_dump/_tmp/_delta；禁用 find）
//    = task.xml 163（erp 0 + entropy 163，含 0 字节 throttle-01/v1.task.xml）
// 2. spawn `node tools/task-check.mjs <files...>`（raw exit 1 是基线预期：真实缺陷 +
//    load-failure 按计划钉死保留；WI14 修复原 0 字节裸崩）
// 3. 解析汇总行 files/findings/warns/loadFailures 与 FAIL 集，与
//    tools/tests/fixtures/task-failset-baseline.json 比对。
//    解析选择（计划钉死）：FAIL 行格式与 failset-equality parseFailPairs 兼容
//    （`FAIL  <id>  [detail]` + `== <model>` 头），但对账键 = 仓内全路径（语料 basename
//    大量同名 v1.task.xml，basename 对会错误折叠），故自带 parseFailPairsFullPath。
// 全部命中 → exit 0；任何漂移 → exit 1 并打印差异。
//
// 用法: node tools/tests/task-full-baseline.mjs   （在 kms 仓库根运行）
// 环境: ERP_DIR（默认 /Volumes/data2/app/nop-app-erp）、ENTROPY_DIR（默认 /Volumes/data2/app/nop-entropy）

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../fsm-lib/census.mjs';

const KMS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ERP_ROOT = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
const ENTROPY_ROOT = process.env.ENTROPY_DIR ?? '/Volumes/data2/app/nop-entropy';
const FIXTURE = path.join(KMS_ROOT, 'tools', 'tests', 'fixtures', 'task-failset-baseline.json');

function fail(msg) {
  console.error(`[task-full-baseline] FAIL ${msg}`);
  process.exit(1);
}

/** FAIL 行 → (全路径 model, checkId) 集合（自带解析，键为全路径——basename 同名折叠防护） */
export function parseFailPairsFullPath(stdout, stripPrefix = '/Volumes/data2/app/') {
  const pairs = new Set();
  let model = null;
  for (const line of stdout.split(/\r?\n/)) {
    const h = line.match(/^== (.+?)(?: — |$)/);
    if (h) { model = h[1].startsWith(stripPrefix) ? h[1].slice(stripPrefix.length) : h[1]; continue; }
    if (!line.startsWith('FAIL')) continue;
    const m = line.match(/^FAIL {2}(.+?)(?: {2}\[|$)/);
    if (!m) fail(`无法解析 FAIL 行: ${line}`);
    if (!model) fail(`FAIL 行缺少模型上下文: ${line}`);
    pairs.add(`${model}::${m[1].trim()}`);
  }
  return pairs;
}

const files = [
  ...walkFiles(ERP_ROOT).filter((f) => f.endsWith('task.xml')).sort().map((f) => path.join(ERP_ROOT, f)),
  ...walkFiles(ENTROPY_ROOT).filter((f) => f.endsWith('task.xml')).sort().map((f) => path.join(ENTROPY_ROOT, f)),
];
if (files.length !== 163) fail(`语料应为 163 个 task.xml，实得 ${files.length}`);

// spawnSync 在高负载下偶发 stdout 截断（实测两次，无 error/status 异常）→ maxBuffer 抬高 + 汇总行缺失重试一次
function runOnce() {
  const r = spawnSync(process.execPath, [path.join(KMS_ROOT, 'tools/task-check.mjs'), ...files], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return r;
}
let r = runOnce();
if (!(new RegExp('\\[task-check\\] files=\\d+ models findings=').test(r.stdout ?? ''))) r = runOnce();
if (r.error) fail(`无法执行 wf-check: ${r.error.message}`);
const out = r.stdout ?? '';

const summary = out.match(/\[task-check\] files=(\d+) models findings=(\d+) warns=(\d+) loadFailures=(\d+)/);
if (!summary) fail(`未解析到汇总行。原始输出尾部:\n${out.slice(-400)}`);
const [, filesN, findings, warns, loadFailures] = summary;
const baseline = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const expected = new Set(baseline.expectedPairs.map((p) => `${p.model}::${p.checkId}`));
const pairs = parseFailPairsFullPath(out);

console.log(`[task-full-baseline] raw exit=${r.status} files=${filesN} findings=${findings} warns=${warns} loadFailures=${loadFailures} baseline=${expected.size}`);

let bad = 0;
const expect = (cond, msg) => { if (!cond) { console.error(`[task-full-baseline] ${msg}`); bad++; } };
expect(filesN === String(baseline.models), `files 预期 ${baseline.models}，实得 ${filesN}`);
expect(findings === String(baseline.failCount), `findings 预期 ${baseline.failCount}，实得 ${findings}`);
expect(warns === String(baseline.warns), `warns 预期 ${baseline.warns}（WARN 封顶通道指纹），实得 ${warns}`);
expect(loadFailures === String(baseline.loadFailures), `loadFailures 预期 ${baseline.loadFailures}，实得 ${loadFailures}`);
const extra = [...pairs].filter((p) => !expected.has(p));
const missing = [...expected].filter((p) => !pairs.has(p));
if (extra.length) { console.error(`[task-full-baseline] 多出基线之外的 FAIL:\n${extra.map((s) => `  ${s}`).join('\n')}`); bad++; }
if (missing.length) { console.error(`[task-full-baseline] 缺失基线 FAIL:\n${missing.map((s) => `  ${s}`).join('\n')}`); bad++; }

if (bad) process.exit(1);
console.log('[task-full-baseline] OK: task.xml 163 全量判定与 fixture 逐条命中（findings=77 含 load-failure×1 + warns=18 WARN 封顶）');
