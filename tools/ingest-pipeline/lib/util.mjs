// tools/lib/util.mjs — 基础工具：路径/参数/日志/根解析
// 适配 data-analysis-tpl 的 lib/util.mjs 风格。

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

export const TOOL_ROOT = (() => {
  try {
    return realpathSync(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
  } catch {
    return process.cwd();
  }
})();

export function resolveRoot(arg) {
  if (arg) {
    const r = path.resolve(arg);
    if (!existsSync(r)) fail('util', `--root does not exist: ${r}`);
    return r;
  }
  // 缺省：从 cwd 向上找含 schemas/ 的目录（修复 cd tools && node validate.mjs 红灯问题）
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (existsSync(path.join(dir, 'schemas'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(process.cwd());
}

export function argValue(flag, fallback) {
  const i = process.argv.indexOf(flag);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  return fallback;
}

export function argFlag(flag) {
  return process.argv.includes(flag);
}

export function log(tool, msg) {
  const t = new Date().toISOString().slice(11, 19);
  process.stdout.write(`[${t} ${tool}] ${msg}\n`);
}

export function fail(tool, msg) {
  process.stderr.write(`[FATAL ${tool}] ${msg}\n`);
  process.exit(1);
}

// --help 短路（审计 A-6）：根工具曾全部不识别 --help，写错参数会带着真实副作用
// 直接运行（gen-index 直接写文件）。用法文本一行足矣——示例命令 + 关键旗标。
export function usage(tool, text) {
  if (process.argv.includes('--help')) {
    process.stdout.write(`[${tool}] ${text}\n`);
    process.exit(0);
  }
}

// 显式 --target/--org 解析出的目录必须存在：拼错 target 落入 skip/空集分支后按
// "0 问题" exit 0，"跑了等于没跑"与"查了全绿"不可区分（2026-10-19 审计 F-04）。
export function requireDir(tool, p) {
  if (!existsSync(p)) fail(tool, `no such directory: ${p}`);
  return p;
}

export async function ensureDir(p) {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(p, { recursive: true });
}

export function fileBase(p) {
  return path.basename(p).replace(/\.[^.]+$/, '');
}

export function slugify(text, fallback) {
  // NFKC + 保留 CJK：纯中文标题（FISC 附件等）剥成空 slug 会全部回退 part-N 文件名，
  // 章节名与文件名失去对应（gate-reason/source-chapters 引用不可读）。
  const ascii = String(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return ascii || (fallback != null ? `part-${fallback}` : 'section');
}

// 有界并发 map：全库扫描（数千文件）的并行读必须有固定并发上限——
// 无界 Promise.all 会让 in-flight 文件句柄/缓冲随输入线性上涨。
// 返回顺序与输入一致，调用方可保持原有遍历语义。
export async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
