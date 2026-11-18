#!/usr/bin/env node
// batch.mjs — drive the analyzed pipeline over every PDF under raw/.
//
// Progress authority is each workdir's state.yaml (the pipeline's own state
// machine): complete docs are skipped, interrupted docs resume, old-pilot or
// corrupt states restart fresh. This driver adds corpus discovery, serial
// execution (StartLux PARALLEL=1), a per-doc timeout, failure parking and a
// run ledger under _tmp/analyzed-batch/ (gitignored).
//
// Target mapping: target = pdf path relative to raw/ minus the extension, so
// raw/<org>/<system>/<doc>.pdf -> org/system/doc and deeper trees work alike.
//
// Usage: node batch.mjs [--raw <dir>] [--output <dir>] [--order size|path]
//        [--limit N] [--only <regex>] [--exclude <regex>] [--dry-run]
//        [--doc-timeout <sec>] [--max-attempts N] [--parked]
//        [--config <yaml>] [--help]

import { existsSync, createWriteStream } from 'node:fs';
import { mkdir, appendFile, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(PACKAGE_DIR, '..', '..');
const LEDGER_DIR = path.join(REPO_ROOT, '_tmp', 'analyzed-batch');
const LEDGER = path.join(LEDGER_DIR, 'ledger.jsonl');
const LOGS_DIR = path.join(LEDGER_DIR, 'logs');

const NEW_PIPELINE = 'analyzed-pipeline-v1';
const LAST_MECHANICAL_STAGE = 'S5-fidelity-review'; // S6 acceptance is the agent loop

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '--dry-run' || a === '--parked') args[a.slice(2)] = true;
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i] ?? true;
  }
  return args;
}

function usage() {
  console.log(`analyzed-pipeline batch driver — every PDF under raw/, one workdir per doc

Options:
  --raw <dir>          raw root (default <repo>/raw)
  --output <dir>       analyzed output root (default <repo>/analyzed)
  --order <mode>       size (ascending, default) | path
  --limit <n>          run at most n docs this invocation (skips don't count)
  --only <regex>       restrict to targets matching
  --exclude <regex>    skip targets matching
  --dry-run            print the plan without executing
  --doc-timeout <sec>  kill a stuck doc after this long (default 1800)
  --max-attempts <n>   park a doc after n failed runs (default 3)
  --parked             include parked docs again
  --config <yaml>      user config passed through to every doc run
`);
}

async function discover(rawRoot) {
  const docs = [];
  async function walk(dir) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && /\.pdf$/i.test(e.name)) {
        const target = path.relative(rawRoot, p).replace(/\.pdf$/i, '').split(path.sep).join('/');
        docs.push({ pdf: p, target, bytes: (await stat(p)).size });
      }
    }
  }
  await walk(rawRoot);
  return docs;
}

async function classifyDoc(workdir) {
  const p = path.join(workdir, 'state.yaml');
  if (!existsSync(p)) return { action: 'run', resume: false, reason: 'fresh' };
  let state;
  try {
    state = yaml.load(await readFile(p, 'utf8'));
  } catch {
    return { action: 'run', resume: false, reason: 'corrupt-state' };
  }
  if (!state || state.pipeline !== NEW_PIPELINE) return { action: 'run', resume: false, reason: 'stale-format' };
  const st = state.stages?.[LAST_MECHANICAL_STAGE]?.status;
  if (st === 'done' || st === 'skipped') return { action: 'skip', reason: 'complete' };
  return { action: 'run', resume: true, reason: 'resume' };
}

async function loadLedger() {
  const stats = new Map();
  if (!existsSync(LEDGER)) return stats;
  for (const line of (await readFile(LEDGER, 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const s = stats.get(e.target) || { runs: 0, fails: 0, lastExit: null };
    if (e.action === 'run') {
      s.runs++;
      s.lastExit = e.exit;
      // exit 1 = 未捕获异常（stage 代码崩溃）：同样计入 fails，否则对某份 PDF
      // 稳定崩溃的文档每轮全量重跑、永不停靠（2026-10-19 审计 F-07）。
      if (e.exit === 1 || e.exit === 3 || e.exit === 124) s.fails++;
    }
    stats.set(e.target, s);
  }
  return stats;
}

// Ring-buffer the child output; the full stream goes to a per-doc log file.
async function runDoc({ pdf, target, workdir, resume, docTimeoutSec, config }) {
  const logPath = logPathFor(target);
  await mkdir(path.dirname(logPath), { recursive: true }).catch(() => {});
  return new Promise((resolve) => {
    const cli = path.join(PACKAGE_DIR, 'cli.mjs');
    const args = [
      cli, '--input', pdf, '--output', path.dirname(workdir),
      '--target', target, '--until', 'S5',
      ...(resume ? ['--resume'] : []),
      ...(config ? ['--config', config] : []),
    ];
    const child = spawn('node', args, { cwd: REPO_ROOT });
    const tail = [];
    let out = '';
    // Stream to the per-doc log as it happens: a giant doc can run for hours, and
    // buffering until close made live progress invisible (the log only appeared
    // once the doc finished). The tail ring buffer is still kept for the console.
    const logStream = createWriteStream(logPath, { flags: 'a' });
    logStream.on('error', () => {});
    logStream.write(`\n=== run ${new Date().toISOString()} (${resume ? 'resume' : 'fresh'}) ===\n`);
    child.stdout.on('data', (d) => {
      logStream.write(d);
      out += d;
      let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i + 1);
        out = out.slice(i + 1);
        tail.push(line);
        if (tail.length > 40) tail.shift();
      }
    });
    child.stderr.on('data', (d) => { logStream.write(d); tail.push(String(d)); });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.killed || child.exitCode !== null || child.kill('SIGKILL'), 10000);
    }, docTimeoutSec * 1000);
    child.on('close', async (code) => {
      clearTimeout(timer);
      const exit = timedOut ? 124 : (code ?? 1);
      logStream.end(`=== exit ${exit}${timedOut ? ' (timeout)' : ''} ===\n`);
      resolve({ exit, tail: tail.join('') });
    });
  });
}

function logPathFor(target) {
  return path.join(LOGS_DIR, `${target.replace(/\//g, '__')}.log`);
}

async function readOutcome(workdir) {
  try {
    const state = yaml.load(await readFile(path.join(workdir, 'state.yaml'), 'utf8'));
    const done = Object.entries(state?.stages || {})
      .filter(([, v]) => v.status === 'done' || v.status === 'skipped').map(([k]) => k);
    const failed = Object.entries(state?.stages || {}).find(([, v]) => v.status === 'failed');
    return { done: done.length, failed: failed ? failed[0] : null, s5: state?.stages?.[LAST_MECHANICAL_STAGE]?.status };
  } catch {
    return { done: 0, failed: null, s5: null };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return usage();
  const rawRoot = path.resolve(REPO_ROOT, String(args.raw || 'raw'));
  const outRoot = path.resolve(REPO_ROOT, String(args.output || 'analyzed'));
  const order = String(args.order || 'size');
  const limit = args.limit ? Number(args.limit) : Infinity;
  const docTimeoutSec = args['doc-timeout'] ? Number(args['doc-timeout']) : 1800;
  const maxAttempts = args['max-attempts'] ? Number(args['max-attempts']) : 3;
  const onlyRe = args.only ? new RegExp(String(args.only)) : null;
  const excludeRe = args.exclude ? new RegExp(String(args.exclude)) : null;

  const docs = await discover(rawRoot);
  docs.sort(order === 'path' ? (a, b) => a.target.localeCompare(b.target) : (a, b) => a.bytes - b.bytes);
  const ledger = await loadLedger();

  const plan = [];
  for (const d of docs) {
    if (onlyRe && !onlyRe.test(d.target)) continue;
    if (excludeRe && excludeRe.test(d.target)) continue;
    const workdir = path.join(outRoot, ...d.target.split('/'));
    const cls = await classifyDoc(workdir);
    let parked = false;
    if (cls.action === 'run' && !args.parked) {
      const s = ledger.get(d.target);
      parked = !!(s && s.fails >= maxAttempts && (s.lastExit === 1 || s.lastExit === 3 || s.lastExit === 124));
    }
    plan.push({ ...d, workdir, ...cls, parked });
  }

  const counts = {};
  for (const p of plan) {
    const key = p.action === 'skip' ? 'skip-complete' : p.parked ? 'parked' : p.reason;
    counts[key] = (counts[key] || 0) + 1;
  }
  console.log(`discovered ${docs.length} pdf(s) under ${rawRoot}; plan: ${JSON.stringify(counts)}`);

  if (args['dry-run']) {
    for (const p of plan) {
      console.log(`  ${p.action.padEnd(4)} ${String(p.reason).padEnd(14)} ${p.parked ? 'PARKED ' : ''}${p.target} (${Math.round(p.bytes / 1024)}KB)`);
    }
    return;
  }

  await mkdir(LEDGER_DIR, { recursive: true });
  await mkdir(LOGS_DIR, { recursive: true });
  const startedAll = Date.now();
  let executed = 0;
  const outcomeCounts = {};

  for (const p of plan) {
    if (p.action === 'skip') {
      outcomeCounts['skip-complete'] = (outcomeCounts['skip-complete'] || 0) + 1;
      continue;
    }
    if (p.parked) {
      console.log(`[parked] ${p.target} — ${ledger.get(p.target).fails} failed run(s), fix tools then re-run with --parked`);
      outcomeCounts.parked = (outcomeCounts.parked || 0) + 1;
      continue;
    }
    if (executed >= limit) break;
    executed++;
    const t0 = Date.now();
    process.stdout.write(`[${executed}/${limit === Infinity ? '?' : limit}] RUN ${p.reason.padEnd(14)} ${p.target} ... `);
    const { exit, tail } = await runDoc({
      pdf: p.pdf, target: p.target, workdir: p.workdir, resume: p.resume,
      docTimeoutSec, config: args.config ? path.resolve(REPO_ROOT, String(args.config)) : null,
    });
    const secs = Math.round((Date.now() - t0) / 1000);
    const oc = await readOutcome(p.workdir);
    const outcome = exit === 0
      ? (oc.s5 === 'done' || oc.s5 === 'skipped' ? 'complete' : 'no-progress')
      : exit === 2 ? 'halted' : exit === 124 ? 'timeout' : 'failed';
    outcomeCounts[outcome] = (outcomeCounts[outcome] || 0) + 1;
    console.log(`${outcome} (${secs}s, stages-done ${oc.done}${oc.failed ? `, failed-at ${oc.failed}` : ''})`);
    if (outcome !== 'complete') {
      const last = tail.trim().split('\n').slice(-6).join('\n');
      if (last) console.log(last.split('\n').map((l) => `    | ${l}`).join('\n'));
      console.log(`    | log: ${logPathFor(p.target)}`);
    }
    await appendFile(LEDGER, `${JSON.stringify({
      ts: new Date().toISOString(), target: p.target, action: 'run', reason: p.reason,
      exit, secs, outcome, bytes: p.bytes,
    })}\n`);
  }

  const mins = Math.round((Date.now() - startedAll) / 60000);
  console.log(`\nbatch summary — executed ${executed}, ${mins} min; outcomes: ${JSON.stringify(outcomeCounts)}`);
  console.log(`ledger: ${LEDGER}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    process.stderr.write(`[FATAL batch] ${e?.stack || e?.message || String(e)}\n`);
    process.exit(1);
  });
}
