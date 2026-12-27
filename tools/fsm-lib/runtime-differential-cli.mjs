#!/usr/bin/env node
/**
 * runtime-differential-cli.mjs — 差分 ①③ harness CLI。
 *
 * 用法:
 *   node tools/fsm-lib/runtime-differential-cli.mjs load-diff --corpus <dir> --xdef <xdef> --snapshot <snapshot.json> [--strict] [--out <path>]
 *   node tools/fsm-lib/runtime-differential-cli.mjs step-diff --trace <trace.json> [--strict] [--out <path>]
 *
 * 退出码（契约钉死）：
 *   2 = usage / 缺输入 / 封闭键错 / --out 写 analyzed/
 *   1 = violated 且 --strict
 *   0 = proved / skipped / unprovable，或 violated 不带 --strict
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  DifferentialError, isProtectedOut, loadDiff, stepDiff, validateTrace,
} from './runtime-differential.mjs';

const USAGE = '用法: node tools/fsm-lib/runtime-differential-cli.mjs (load-diff --corpus <dir> --xdef <xdef> --snapshot <snapshot.json> | step-diff --trace <trace.json>) [--strict] [--out <path>]';

function parseArgs(argv) {
  if (argv.length < 2) return null;
  const mode = argv[0];
  if (mode !== 'load-diff' && mode !== 'step-diff') return null;
  const opts = { mode, strict: false, out: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') { opts.strict = true; continue; }
    if (a === '--out') {
      if (i + 1 >= argv.length) return null;
      opts.out = argv[++i];
      continue;
    }
    if (a === '--corpus' || a === '--xdef' || a === '--snapshot' || a === '--trace') {
      if (i + 1 >= argv.length) return null;
      opts[a.slice(2)] = argv[++i];
      continue;
    }
    return null;
  }
  if (mode === 'load-diff') {
    if (!opts.corpus || !opts.xdef || !opts.snapshot) return null;
    if (opts.trace) return null;
  } else {
    if (!opts.trace || opts.corpus || opts.xdef || opts.snapshot) return null;
  }
  return opts;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  if (opts.out !== null && isProtectedOut(opts.out)) {
    process.stderr.write(`[runtime-differential] --out refuses protected analyzed/ path: ${opts.out}\n`);
    return 2;
  }
  let report;
  try {
    if (opts.mode === 'load-diff') {
      let snapshot;
      try {
        snapshot = JSON.parse(await readFile(opts.snapshot, 'utf8'));
      } catch (e) {
        if (e.code === 'ENOENT') {
          // 缺受控快照：按契约输出 skipped(non-projectable) 报告，不报 proved
          report = await loadDiff({ corpus: opts.corpus, xdef: opts.xdef, snapshot: null, corpusLabel: opts.corpus });
          const text = `${JSON.stringify(report, null, 2)}\n`;
          if (opts.out !== null) {
            await mkdir(path.dirname(path.resolve(opts.out)), { recursive: true });
            await writeFile(opts.out, text, 'utf8');
          } else process.stdout.write(text);
          return 0;
        }
        throw new DifferentialError('E_SCHEMA', `snapshot is not valid JSON: ${e.message}`);
      }
      report = await loadDiff({
        corpus: opts.corpus, xdef: opts.xdef, snapshot,
        corpusLabel: opts.corpus,
      });
    } else {
      let trace;
      try {
        trace = validateTrace(JSON.parse(await readFile(opts.trace, 'utf8')));
      } catch (e) {
        if (e.code === 'ENOENT') {
          throw new DifferentialError('E_SCHEMA', `trace file not found: ${opts.trace}`);
        }
        throw e;
      }
      report = await stepDiff({ trace, tracePath: opts.trace });
    }
  } catch (e) {
    if (e instanceof DifferentialError || e instanceof SyntaxError) {
      process.stderr.write(`[runtime-differential] ${e.message}\n`);
      return 2;
    }
    if (e.code === 'ENOENT' || e.code === 'EISDIR') {
      process.stderr.write(`[runtime-differential] missing input: ${e.message}\n`);
      return 2;
    }
    process.stderr.write(`[runtime-differential] ${e.message}\n`);
    return 2;
  }
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.out !== null) {
    await mkdir(path.dirname(path.resolve(opts.out)), { recursive: true });
    await writeFile(opts.out, text, 'utf8');
  } else {
    process.stdout.write(text);
  }
  if (report.verdict === 'violated' && opts.strict) return 1;
  return 0;
}

const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) {
  process.exitCode = await main(process.argv.slice(2));
}
