#!/usr/bin/env node
// regen-comment-check.mjs — generated 模型再生的机械化 diff 断言（WI4 Phase 3）。
//
// 断言 `git -C <erp> diff -- state-machines/generated` 中：
//   - 每个改动文件的新增行必须全部是 `<!--` 前缀的注释行（inferred 打标注释形态）
//   - 无删除行、无内容改写
// 目测不做数。任何违反即 exit 1。
//
// 用法: node tools/tests/regen-comment-check.mjs   （在 kms 仓库根运行）
// 环境: ERP_DIR（默认 /Volumes/data2/app/nop-app-erp）

import { spawnSync } from 'node:child_process';

const ERP = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
const r = spawnSync('git', ['-C', ERP, 'diff', '--', 'state-machines/generated'], { encoding: 'utf8' });
if (r.error) {
  console.error(`[regen-comment-check] FAIL 无法执行 git: ${r.error.message}`);
  process.exit(1);
}
if (r.stderr.trim()) console.error('[regen-comment-check] git stderr:', r.stderr.trim());

let added = 0;
let removed = 0;
const bad = [];
for (const line of r.stdout.split('\n')) {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) continue;
  if (line.startsWith('+')) {
    added++;
    const body = line.slice(1).trim();
    if (!body.startsWith('<!--')) bad.push(line);
  } else if (line.startsWith('-')) {
    removed++;
    bad.push(line);
  }
}
console.log(`[regen-comment-check] diff: 新增行=${added} 删除行=${removed}`);
if (bad.length || removed) {
  for (const l of bad) console.error(`[regen-comment-check] 违规行: ${l}`);
  console.error('[regen-comment-check] FAIL generated 改动含非注释新增或删除行');
  process.exit(1);
}
console.log('[regen-comment-check] OK: generated 改动仅 `<!--` 注释新增，无删除行');
