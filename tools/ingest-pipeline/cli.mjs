#!/usr/bin/env node
// cli.mjs — analyzed-pipeline entry point.
//
// Usage:
//   node cli.mjs --input <pdf> --output <dir> [--config <yaml>] [--resume]
//                [--until S<N>] [--strict-prefix] [--orchestrator sequential] [--target <t>] [--help]
//
// State machine: <output>/<pdf-stem>/state.yaml is the sole authority. Exit codes:
//   0 complete (or --until stage reached)   2 halt (agent arbitration required)   3 failed

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { loadConfig, PACKAGE_ROOT } from './src/config.mjs';
import { makeProviders, ProviderError } from './src/core/providers.mjs';
import { PrefixCacheGuard, lintPromptLibrary, loadPrompt, renderSegments } from './src/core/prompts.mjs';
import { writeWorkitem, writeDecision } from './src/core/artifacts.mjs';
import {
  STAGES, initialState, readState, writeState, nextPendingStage, shortStage,
} from './src/core/state.mjs';
import { STAGE_TABLE } from './src/core/stages/index.mjs';
import {
  SOURCE_UNTIL_CAP, SourceAdapterError, prepareSource, resolveSourceFormat, sourceStem,
} from './src/core/source-adapter.mjs';

const TOOL = 'analyzed-pipeline';

function log(msg) {
  const t = new Date().toISOString().slice(11, 19);
  process.stdout.write(`[${t} ${TOOL}] ${msg}\n`);
}

function die(msg, code = 1) {
  process.stderr.write(`[FATAL ${TOOL}] ${msg}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help') args.help = true;
    else if (a === '--resume') args.resume = true;
    else if (a === '--strict-prefix') args.strictPrefix = true;
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i] ?? true;
  }
  return args;
}

function usage() {
  console.log(`analyzed-pipeline — one source document in, analyzed workdir out (S0-S6)

Usage:
  node cli.mjs --input <source> --output <dir> [options]

Options:
  --config <yaml>        user config deep-merged over config.default.yaml
  --input <source>       source document (required): pdf, docx, pptx, xlsx,
                         doc, xls, ppt, odt, ods, odp, rtf or md (html is refused);
                         an extension-less or unknown-extension path is sniffed for %PDF-
  --output <dir>         output root; the workdir is <dir>/<source-stem>/ (required)
  --resume               continue from state.yaml (skip done stages)
  --until S<N>           stop after the given stage (e.g. --until S3)
  --strict-prefix        fail on any prefix-cache violation (overrides config)
  --orchestrator <impl>  langgraph | sequential (overrides config)
  --target <t>           record this target id in state/records (default: source stem)
  --help                 this text

Non-PDF sources are capped at S3 until WI9 (no MinerU call; S1 is skipped).

Exit codes: 0 complete / until reached · 2 halt (agent arbitration) · 3 stage or source failed`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return usage();
  if (!args.input || !args.output) {
    return die('--input <source> and --output <dir> are required (see --help)');
  }
  const input = path.resolve(String(args.input));
  const outRoot = path.resolve(String(args.output));
  const sourceFormat = await resolveSourceFormat(input);
  if (sourceFormat === null) {
    return die(`unsupported source format: ${path.basename(input)} (see --help)`, 3);
  }
  const stem = sourceStem(input);
  const outDir = path.join(outRoot, stem);
  const target = args.target ? String(args.target) : stem;

  const config = await loadConfig(args.config ? { userConfig: String(args.config) } : {});
  if (args['strict-prefix']) config.strict_prefix = true;

  const providers = makeProviders(config);
  const guard = new PrefixCacheGuard({ strict: config.strict_prefix === true });
  const promptsDir = path.isAbsolute(config.prompts.dir)
    ? config.prompts.dir
    : path.resolve(PACKAGE_ROOT, config.prompts.dir);

  const ctx = {
    config,
    input,
    outDir,
    outRoot,
    stem,
    target,
    providers,
    guard,
    promptsDir,
    packageRoot: PACKAGE_ROOT,
    log,
    workitem: (id, obj) => writeWorkitem(outDir, id, obj),
    decision: (id, obj) => writeDecision(outDir, id, obj),
    decide: async (role, request) => {
      const p = providers[role];
      if (!p) throw new Error(`no provider for role ${role}`);
      return p.decide ? p.decide(request) : die(`role ${role} has no decide() (adapter ${p.adapter})`);
    },
    complete: async (role, rendered, opts = {}) => {
      const p = providers[role];
      if (!p || typeof p.complete !== 'function') throw new Error(`role ${role} cannot complete()`);
      guard.observe(rendered.name || rendered.stage, rendered.system, rendered.userPrefix);
      return p.complete({
        system: rendered.system,
        userPrefix: rendered.userPrefix,
        userData: rendered.userData,
        images: opts.images || null,
      });
    },
  };

  await mkdir(outDir, { recursive: true });

  // prompt library lint before any AI call (three segments, no vars outside user-data)
  const lintIssues = await lintPromptLibrary(promptsDir);
  if (lintIssues.length) return die(`prompt library lint failed:\n  ${lintIssues.join('\n  ')}`);

  // state: fresh unless --resume
  let state = await readState(outDir);
  if (!state || !args.resume) {
    if (state && !args.resume) log('existing state found but --resume not given — restarting all stages');
    state = initialState({ target, source: input });
    await writeState(outDir, state);
  }

  let until = args.until ? shortStage(String(args.until)) : (config.run?.until ? shortStage(String(config.run.until)) : null);
  if (args.until && !until) return die(`unknown --until stage ${args.until}`);

  // Source dispatch: a PDF is a no-op here (the S0-S2 path runs unchanged); every
  // other format is converted first and pinned up to S3 (page-less split). S4/S5
  // stay beyond the cap until WI9.
  const source = await prepareSource(ctx);
  if (!source.pdf && (!until || STAGES.indexOf(until) > STAGES.indexOf(SOURCE_UNTIL_CAP))) {
    until = SOURCE_UNTIL_CAP;
    log('non-PDF source: capping at S3 until WI9');
  }

  const implName = args.orchestrator ? String(args.orchestrator) : (config.orchestrator?.impl || 'langgraph');
  let orchestrator;
  if (implName === 'langgraph') {
    orchestrator = (await import('./src/orchestrator/langgraph-impl.mjs')).runPipeline;
  } else if (implName === 'sequential') {
    orchestrator = (await import('./src/orchestrator/sequential.mjs')).runPipeline;
  } else {
    return die(`unknown orchestrator impl "${implName}" (langgraph | sequential)`);
  }

  state = (await readState(outDir)) || state;
  const startedAt = Date.now();
  let prevSnapshot = JSON.stringify(state.stages);
  for (let iter = 0; iter < 20; iter++) {
    await orchestrator(STAGE_TABLE, ctx, { until });
    if (guard.hasViolations()) {
      await writeWorkitem(outDir, 'prefix-cache-violations', {
        stage: 'runner',
        kind: 'prefix-cache-violation',
        detail: guard.violations,
      });
    }
    if (ctx.failed) {
      await printSummaryFromState(outDir, 'failed', startedAt);
      process.exit(3);
    }
    if (ctx.halt) {
      await printSummaryFromState(outDir, 'halted', startedAt, ctx.halt);
      process.exit(2);
    }
    state = await readState(outDir);
    const snapshot = JSON.stringify(state.stages);
    if (snapshot === prevSnapshot) {
      log('no progress — terminating');
      break;
    }
    prevSnapshot = snapshot;
    const next = nextPendingStage(state);
    if (!next || next === 'S7-extract' || (until && stageDone(state, until))) break;
  }
  await printSummaryFromState(outDir, 'complete', startedAt);

  // Retrieval handoff: make the finished document searchable. Runs only when the workdir
  // reached S5, which is the exact gate the retrieval service walks on
  // (knowledge-query/src/walk.ts isS5Done: pipeline id + S5 done/skipped). A run that
  // halted earlier must not pretend to have produced indexable content.
  const finalState = await readState(outDir);
  if (isRetrievalIndexable(finalState)) {
    await runRetrievalHandoff(config, target, log);
  } else {
    log('retrieval handoff skipped: S5 is not done/skipped (nothing indexable yet)');
  }
}

// Mirrors the consumer-side walk gate. Kept local rather than imported so the pipeline
// package stays independent of the retrieval package.
function isRetrievalIndexable(state) {
  return state?.pipeline === 'analyzed-pipeline-v1'
    && ['done', 'skipped'].includes(state?.stages?.['S5-fidelity-review']?.status);
}

// Hands the finished document to the knowledge-query pre-index. The index is a disposable
// artifact owned by that tool, so a failure here degrades retrieval without touching the
// workdir or the pipeline verdict — unless retrieval.on-failure is set to `fail`.
async function runRetrievalHandoff(config, target, log) {
  const cfg = config.retrieval || {};
  if (cfg.index === false) {
    log('retrieval handoff disabled by config (retrieval.index: false)');
    return;
  }
  // `{target}` is the analyzed doc target; `{project-root}` lets the config reference the
  // index CLI without assuming the caller's cwd (spawn runs from the project root, so a
  // bare relative command path would resolve against the project root and escape it).
  // `{repo-root}` is kept as a legacy alias.
  const repoRoot = path.resolve(PACKAGE_ROOT, '..', '..');
  const projectRoot = repoRoot;
  const command = String(cfg.command || '')
    .replace(/\{target\}/g, target)
    .replace(/\{repo-root\}/g, projectRoot)
    .replace(/\{project-root\}/g, projectRoot);
  if (!command.trim()) {
    log('retrieval handoff skipped: retrieval.command is empty');
    return;
  }
  const args = (Array.isArray(cfg.args) ? cfg.args : [])
    .map((a) => String(a)
      .replace(/\{target\}/g, target)
      .replace(/\{repo-root\}/g, projectRoot)
      .replace(/\{project-root\}/g, projectRoot));
  const [bin, ...rest] = command.split(/\s+/).filter(Boolean);
  log(`retrieval handoff: ${bin} ${rest.join(' ')} ${args.join(' ')}`);

  const code = await new Promise((resolve) => {
    const child = spawn(bin, [...rest, ...args], {
      cwd: repoRoot,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    const timer = setTimeout(() => {
      log(`retrieval handoff timed out after ${cfg['timeout-ms'] ?? 1800000}ms — killing`);
      child.kill('SIGKILL');
    }, Number(cfg['timeout-ms'] || 1800000));
    child.on('error', (e) => {
      clearTimeout(timer);
      log(`retrieval handoff failed to start: ${e.message}`);
      resolve(-1);
    });
    child.on('close', (c) => {
      clearTimeout(timer);
      resolve(c ?? -1);
    });
  });

  if (code !== 0) {
    const msg = `retrieval handoff exited ${code} — the document is analyzed but not indexed`;
    if ((cfg['on-failure'] || 'warn') === 'fail') return die(msg, 3);
    log(`${msg} (continuing; rerun tools/knowledge-query/backfill-embeddings.ts to catch up)`);
    return;
  }
  log(`retrieval handoff done: ${target} is searchable`);
}

function stageDone(state, stage) {
  return state.stages[stage]?.status === 'done' || state.stages[stage]?.status === 'skipped';
}

async function printSummaryFromState(outDir, outcome, startedAt, haltMessage = null) {
  const state = await readState(outDir);
  const secs = Math.round((Date.now() - startedAt) / 1000);
  const rows = STAGES.map((s) => `  ${s.padEnd(22)} ${state?.stages?.[s]?.status ?? 'pending'}`);
  process.stdout.write([
    '',
    `analyzed-pipeline run summary — outcome: ${outcome.toUpperCase()} (${secs}s)`,
    `  workdir: ${outDir}`,
    ...rows,
    ...(haltMessage ? [`  halt: ${haltMessage}`] : []),
    '',
  ].join('\n'));
}

const isMain = (() => {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((e) => {
    if (e instanceof SourceAdapterError) {
      process.stderr.write(`[FATAL ${TOOL}] source ${e.code}: ${e.message}${e.detail !== undefined ? ` (${JSON.stringify(e.detail)})` : ''}\n`);
      process.exit(3);
    }
    die(e?.stack || e?.message || String(e));
  });
}

export { main };
