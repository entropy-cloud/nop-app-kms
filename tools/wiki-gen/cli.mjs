#!/usr/bin/env node
// Operator CLI for wiki artifacts. Exposes `check` and `verify-evidence`
// (both unchanged), `plan` (unchanged), `generate` (drafts only, combined gate),
// `publish`, which promotes reviewed drafts to pages/ with human deltas,
// `review`, which applies a human page ruling, and read-only `status`.
// The durable page queue adds `next-page`, `submit-page`, `resume` and `finish`
// so a host can drive one page at a time and recover after an interruption.
// Every verb except `plan` accepts `--json` for a stable `{verb,ok,exitCode}`
// envelope; default text output and exit codes are unchanged.

import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkWiki, formatReport } from './lib/check.mjs';
import { formatLintReport, lintWiki } from './lib/lint.mjs';
import { formatClaimReport, verifyClaims } from './lib/claims.mjs';
import { detectShape, scanCorpus, scanRepo, serializeScan } from './lib/scan.mjs';
import { buildInitialState, buildPlan, buildTaxonomyPlan, writePlan } from './lib/plan.mjs';
import { loadSubdomains } from './lib/taxonomy.mjs';
import { readPlan, writeWikiState } from './lib/state.mjs';
import { createDeterministicProvider } from './lib/provider.mjs';
import {
  createLlmProvider,
  DEFAULT_CONFIG_PATH,
  DEFAULT_PROMPTS_DIR,
  loadConfig,
  loadNarratorConfig,
  loadPrompts,
} from './lib/llm-provider.mjs';
import {
  clampConcurrency,
  COST_CAP_FILE,
  costCapFindings,
  DRAFT_PREFIX,
  runFinish,
  writeCostCapWorkitem,
} from './lib/finish.mjs';
import { formatGateReport, runGate } from './lib/gate.mjs';
import { formatPublishReport, publishWiki } from './lib/publish.mjs';
import { appendWikiCost, buildWikiCostRow, wikiCostTraceId } from './lib/telemetry.mjs';
import { buildReviewDiff } from './lib/diff.mjs';
import { formatReviewReport, reviewPage } from './lib/review.mjs';
import { formatReconcileReport, reconcileClaims } from './lib/reconcile.mjs';
import {
  ensureRunQueue,
  finishRun,
  nextPage,
  readRunQueue,
  submitPage,
} from './lib/queue.mjs';
import {
  buildStatus,
  codesFor,
  formatStatusReport,
  jsonEnvelope,
} from './lib/json-report.mjs';

const USAGE = 'usage: node tools/wiki-gen/cli.mjs check --wiki <dir>\n'
  + '       node tools/wiki-gen/cli.mjs verify-evidence --wiki <dir> [--repo <dir>]\n'
  + '       node tools/wiki-gen/cli.mjs plan --source <corpus|repo> --root <dir> --wiki <dir> --confirm-shape [--taxonomy <path>]\n'
  + '       node tools/wiki-gen/cli.mjs generate --wiki <dir> [--page <path>] [--corpus-root <dir>] [--repo <dir>] [--run-id <id>] [--completed-by <name>] [--library <id>] [--telemetry-root <dir>] [--provider llm|deterministic] [--config <path>] [--max-pages <n>] [--max-tokens <n>] [--concurrency <n>]\n'
  + '       node tools/wiki-gen/cli.mjs lint --wiki <dir>\n'
  + '       node tools/wiki-gen/cli.mjs next-page --wiki <dir>\n'
  + '       node tools/wiki-gen/cli.mjs submit-page --wiki <dir> --page <path> [--ok|--fail] [--reason <text>|--result <json>]\n'
  + '       node tools/wiki-gen/cli.mjs resume --wiki <dir> [--corpus-root <dir>] [--run-id <id>] [--provider llm|deterministic] [--config <path>]\n'
  + '       node tools/wiki-gen/cli.mjs finish --wiki <dir>\n'
  + '       node tools/wiki-gen/cli.mjs publish --wiki <dir> --library <id> [--telemetry-root <dir>]\n'
  + '       node tools/wiki-gen/cli.mjs review --wiki <dir> --page <path> [--ruling <path>] [--repo <dir>]\n'
  + '       node tools/wiki-gen/cli.mjs reconcile --wiki <dir> [--repo <dir>]\n'
  + '       node tools/wiki-gen/cli.mjs status --wiki <dir>\n'
  + '       append --json to check, verify-evidence, generate, lint, next-page, submit-page, resume, finish, publish, review, reconcile or status for a JSON envelope';

let jsonMode = false;

function fail(message) {
  if (jsonMode) {
    console.log(JSON.stringify(jsonEnvelope(String(process.argv[2] ?? 'check'), {
      ok: false, exitCode: 2, error: message,
    })));
    process.exit(2);
  }
  console.error(`wiki-gen: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function nonNegativeInt(raw, label) {
  if (!raw || raw.startsWith('--') || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    fail(`${label} requires a non-negative integer`);
  }
  return Number(raw);
}

const args = process.argv.slice(2);
if (args[0] === '-h' || args[0] === '--help') {
  console.log(USAGE);
  process.exit(0);
}
const VERBS = new Set([
  'check', 'verify-evidence', 'plan', 'generate', 'lint',
  'next-page', 'submit-page', 'resume', 'finish',
  'publish', 'review', 'reconcile', 'status',
]);
if (args[0] && !VERBS.has(args[0]) && args[0] !== '--wiki') fail(`unknown verb ${args[0]}`);
const verb = VERBS.has(args[0]) ? args[0] : 'check';
const options = VERBS.has(args[0]) ? args.slice(1) : args;

let wiki;
let repo;
let page;
let rulingPath;
let source;
let root;
let corpusRootOption;
let runId;
let completedBy;
let library;
let telemetryRoot;
let providerChoice = 'deterministic';
let configOption;
let confirmShape = false;
let taxonomyPath;
let submittedResult;
let reason;
let maxPages;
let maxTokens;
let concurrency = 1;
let okFlag = false;
let failFlag = false;
for (let i = 0; i < options.length; i += 1) {
  const option = options[i];
  if (option === '--json') {
    jsonMode = true;
  } else if (option === '--wiki') {
    wiki = options[++i];
    if (!wiki || wiki.startsWith('--')) fail('--wiki requires a directory');
  } else if ((verb === 'verify-evidence' || verb === 'generate' || verb === 'review' || verb === 'reconcile') && option === '--repo') {
    repo = options[++i];
    if (!repo || repo.startsWith('--')) fail('--repo requires a directory');
  } else if ((verb === 'generate' || verb === 'submit-page' || verb === 'review') && option === '--page') {
    page = options[++i];
    if (!page || page.startsWith('--')) fail('--page requires a page path');
  } else if (verb === 'review' && option === '--ruling') {
    rulingPath = options[++i];
    if (!rulingPath || rulingPath.startsWith('--')) fail('--ruling requires a path');
  } else if (verb === 'submit-page' && option === '--result') {
    const raw = options[++i];
    if (!raw || raw.startsWith('--')) fail('--result requires a JSON value');
    try {
      submittedResult = JSON.parse(raw);
    } catch {
      fail('--result must be valid JSON');
    }
  } else if (verb === 'submit-page' && option === '--ok') {
    okFlag = true;
  } else if (verb === 'submit-page' && option === '--fail') {
    failFlag = true;
  } else if (verb === 'submit-page' && option === '--reason') {
    reason = options[++i];
    if (reason === undefined || reason.startsWith('--')) fail('--reason requires text');
  } else if ((verb === 'generate' || verb === 'resume') && option === '--corpus-root') {
    corpusRootOption = options[++i];
    if (!corpusRootOption || corpusRootOption.startsWith('--')) fail('--corpus-root requires a directory');
  } else if ((verb === 'generate' || verb === 'resume') && option === '--run-id') {
    runId = options[++i];
    if (!runId || runId.startsWith('--')) fail('--run-id requires an id');
  } else if (verb === 'generate' && option === '--completed-by') {
    completedBy = options[++i];
    if (!completedBy || completedBy.startsWith('--')) fail('--completed-by requires a name');
  } else if (verb === 'plan' && option === '--source') {
    source = options[++i];
    if (!source || source.startsWith('--')) fail('--source requires corpus or repo');
  } else if (verb === 'plan' && option === '--root') {
    root = options[++i];
    if (!root || root.startsWith('--')) fail('--root requires a directory');
  } else if (verb === 'plan' && option === '--confirm-shape') {
    confirmShape = true;
  } else if (verb === 'plan' && option === '--taxonomy') {
    taxonomyPath = options[++i];
    if (!taxonomyPath || taxonomyPath.startsWith('--')) fail('--taxonomy requires a subdomains.yaml path');
  } else if ((verb === 'publish' || verb === 'generate') && option === '--library') {
    library = options[++i];
    if (!library || library.startsWith('--') || /[/\\]/.test(library)) fail('--library requires a library id');
  } else if ((verb === 'publish' || verb === 'generate') && option === '--telemetry-root') {
    telemetryRoot = options[++i];
    if (!telemetryRoot || telemetryRoot.startsWith('--')) fail('--telemetry-root requires a directory');
  } else if ((verb === 'generate' || verb === 'resume') && option === '--provider') {
    providerChoice = options[++i];
    if (!providerChoice || providerChoice.startsWith('--')) fail('--provider requires llm or deterministic');
    if (providerChoice !== 'llm' && providerChoice !== 'deterministic') fail(`unsupported provider ${providerChoice}`);
  } else if ((verb === 'generate' || verb === 'resume') && option === '--config') {
    configOption = options[++i];
    if (!configOption || configOption.startsWith('--')) fail('--config requires a path');
  } else if (verb === 'generate' && option === '--max-pages') {
    maxPages = nonNegativeInt(options[++i], '--max-pages');
  } else if (verb === 'generate' && option === '--max-tokens') {
    maxTokens = nonNegativeInt(options[++i], '--max-tokens');
  } else if (verb === 'generate' && option === '--concurrency') {
    concurrency = clampConcurrency(nonNegativeInt(options[++i], '--concurrency'));
  } else fail(`unknown option ${option}`);
}
if (!wiki) fail('missing --wiki <dir>');

/** A retry row uses the same cost stream and contract; never a stdout line. */
function emitRetryCost(row, root) {
  try {
    appendWikiCost({ root, library: row.library, row });
  } catch {
    // Observational only: a full disk or bad root never breaks generation.
  }
}

/** Cost rows are observational: no stdout/stderr line and no exit-code change. */
function emitCost(stage, { promptChars, outputChars, startedAt, outcome, runId, root, model = 'deterministic' }) {
  try {
    const id = library || 'default';
    appendWikiCost({
      root,
      library: id,
      row: buildWikiCostRow({
        traceId: wikiCostTraceId(id, stage, runId),
        library: id,
        stage,
        model,
        promptChars,
        outputChars,
        ms: Date.now() - startedAt,
        outcome,
      }),
    });
  } catch {
    // a full disk or a bad root must never break the generate/publish contract
  }
}

function textChars(map) {
  return Object.values(map ?? {}).reduce((sum, text) => sum + String(text ?? '').length, 0);
}

/** Explicit opt-in LLM provider; the default path stays offline and byte-stable. */
async function resolveProvider({ onRetry } = {}) {
  if (providerChoice !== 'llm') return { provider: createDeterministicProvider(), model: 'deterministic' };
  const configPath = configOption ? path.resolve(configOption) : DEFAULT_CONFIG_PATH;
  if (!(await exists(configPath))) fail(`--provider llm requires config file: ${configPath}`);
  try {
    const narrator = await loadNarratorConfig(configPath);
    const fullConfig = await loadConfig(configPath);
    const promptOptions = fullConfig.prompts ?? {};
    const promptsDir = promptOptions.dir
      ? path.resolve(path.dirname(configPath), String(promptOptions.dir))
      : DEFAULT_PROMPTS_DIR;
    const prompts = await loadPrompts(promptsDir, {
      system: promptOptions.system,
      user: promptOptions.user,
    });
    return {
      provider: createLlmProvider(narrator, {
        fetchImpl: globalThis.fetch,
        prompts,
        onRetry,
        retryTelemetry: { library: library ?? 'default', runId: runId ?? 'run-local' },
      }),
      model: String(narrator.model ?? 'llm'),
    };
  } catch (error) {
    fail(`--provider llm: ${error.message}`);
  }
}

if (verb === 'lint') {
  try {
    const result = await lintWiki(path.resolve(wiki));
    if (jsonMode) {
      console.log(JSON.stringify(jsonEnvelope('lint', {
        ok: true,
        exitCode: 0,
        findings: result.findings,
        codes: result.codes,
        warnings: result.warnings,
      })));
    } else console.log(formatLintReport(result));
    process.exitCode = 0; // warnings only: lint never escalates to a gate error
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'check') {
  const result = await checkWiki(path.resolve(wiki));
  if (jsonMode) {
    console.log(JSON.stringify(jsonEnvelope('check', {
      ok: result.exitCode === 0,
      exitCode: result.exitCode,
      findings: result.findings,
      codes: codesFor(result.findings),
      reworkQueue: result.reworkQueue,
    })));
  } else console.log(formatReport(result));
  process.exitCode = result.exitCode;
} else if (verb === 'verify-evidence') {
  // Artifacts live at <corpusRoot>/wiki/<target>/, so the corpus root is two
  // directory levels above the wiki directory (analyzed workdir stays authoritative).
  const wikiDir = path.resolve(wiki);
  const corpusRoot = path.resolve(wikiDir, '..', '..');
  try {
    const result = await verifyClaims({
      wikiDir,
      corpusRoot,
      repoRoot: repo ? path.resolve(repo) : undefined,
    });
    if (jsonMode) {
      console.log(JSON.stringify(jsonEnvelope('verify-evidence', {
        ok: result.exitCode === 0,
        exitCode: result.exitCode,
        results: result.results,
        findings: result.findings,
        codes: codesFor(result.findings),
        reworkQueue: result.reworkQueue,
      })));
    } else console.log(formatClaimReport(result));
    process.exitCode = result.exitCode;
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'generate') {
  const startedAt = Date.now();
  const wikiDir = path.resolve(wiki);
  const corpusRoot = corpusRootOption ? path.resolve(corpusRootOption) : path.resolve(wikiDir, '..', '..');
  const repoRoot = repo ? path.resolve(repo) : undefined;
  const retryRoot = telemetryRoot ?? path.join(corpusRoot, 'telemetry');
  // Preflight caps run before any provider or draft write. A breach writes an
  // ordered workitem and exits 2; it never runs the gate or mutates drafts.
  let capFindings = [];
  if (maxPages !== undefined || maxTokens !== undefined) {
    try {
      const plan = await readPlan(wikiDir);
      const targetPages = page ? plan.pages.filter((entry) => entry.path === page) : plan.pages;
      capFindings = costCapFindings({
        pages: targetPages,
        maxPages,
        maxTokens,
        corpusRoot,
        repoRoot,
      });
    } catch (error) {
      fail(error.message);
    }
  }
  if (capFindings.length) {
    try {
      await writeCostCapWorkitem(wikiDir, capFindings);
    } catch (error) {
      fail(error.message);
    }
    const codes = [...new Set(capFindings.map((finding) => finding.code))].sort();
    if (jsonMode) {
      console.log(JSON.stringify(jsonEnvelope('generate', {
        ok: false,
        exitCode: 2,
        code: 'cost-cap',
        codes,
        findings: capFindings,
        workitem: COST_CAP_FILE,
      })));
    } else {
      console.log('generate: cost cap exceeded; no drafts written');
      for (const finding of capFindings) {
        console.log(`[${finding.severity}] ${finding.code} ${finding.page} ${finding.key}: ${finding.message}`);
      }
    }
    process.exitCode = 2;
  } else {
    const { provider: activeProvider, model: modelLabel } = await resolveProvider({
      onRetry: (row) => emitRetryCost(row, retryRoot),
    });
    try {
      const run = runId ?? 'run-local';
      await ensureRunQueue(wikiDir, { runId: run });
      const finishResult = await runFinish({
        wikiDir,
        corpusRoot,
        repoRoot,
        provider: activeProvider,
        runId: run,
        completedBy: completedBy ?? 'wiki-gen',
        pages: page ? [page] : undefined,
        concurrency,
      });
      // A single queued page is a partial generation step; the whole-set gate
      // belongs to `finish`/`check`, not to one page of a resume loop.
      const gate = page
        ? { exitCode: 0, findings: [], reworkQueue: [] }
        : await runGate({ wikiDir, corpusRoot, repoRoot, pagePrefix: DRAFT_PREFIX });
      emitCost('generate', {
        promptChars: JSON.stringify(finishResult.state ?? {}).length,
        outputChars: textChars(finishResult.artifacts),
        startedAt,
        outcome: gate.exitCode === 0 ? 'ok' : 'error',
        runId: run,
        root: telemetryRoot ?? path.join(corpusRoot, 'telemetry'),
        model: modelLabel,
      });
      if (jsonMode) {
        console.log(JSON.stringify(jsonEnvelope('generate', {
          ok: gate.exitCode === 0,
          exitCode: gate.exitCode,
          runId: run,
          drafts: finishResult.state.pages.length,
          cacheHit: finishResult.cacheHit,
          regenerated: finishResult.regeneratedPages,
          findings: gate.findings,
          codes: codesFor(gate.findings),
          reworkQueue: gate.reworkQueue,
        })));
      } else if (page) {
        console.log(`generate: ${finishResult.regeneratedPages.length} page(s) regenerated in ${DRAFT_PREFIX}/; cache=${finishResult.cacheHit ? 'hit' : 'miss'}`);
      } else {
        console.log(`generate: ${finishResult.state.pages.length} drafts in ${DRAFT_PREFIX}/; cache=${finishResult.cacheHit ? 'hit' : 'miss'}`);
        console.log(formatGateReport(gate));
      }
      process.exitCode = gate.exitCode;
    } catch (error) {
      fail(error.message);
    }
  }
} else if (verb === 'next-page') {
  const wikiDir = path.resolve(wiki);
  try {
    await ensureRunQueue(wikiDir, { runId: runId ?? 'run-local' });
    const result = await nextPage(wikiDir);
    const payload = {
      ok: result.ok,
      exitCode: result.ok ? 0 : 2,
      status: result.status,
      code: result.code ?? null,
      job: result.job,
    };
    if (jsonMode) console.log(JSON.stringify(jsonEnvelope('next-page', payload)));
    else console.log(result.job ? `next-page: ${result.job.path}` : `next-page: ${result.status}`);
    process.exitCode = payload.exitCode;
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'submit-page') {
  if (!page) fail('missing --page <path>');
  if (okFlag && failFlag) fail('--ok and --fail are mutually exclusive');
  const wikiDir = path.resolve(wiki);
  try {
    await ensureRunQueue(wikiDir, { runId: runId ?? 'run-local' });
    const result = submittedResult === undefined
      ? (failFlag ? { ok: false, code: 'submit-failed', reason: reason ?? '' } : { ok: true })
      : submittedResult;
    const submitted = await submitPage(wikiDir, page, result);
    const payload = {
      ok: submitted.ok,
      exitCode: submitted.ok ? 0 : 2,
      status: submitted.status,
      code: submitted.code ?? null,
      page,
      job: submitted.job,
    };
    if (jsonMode) console.log(JSON.stringify(jsonEnvelope('submit-page', payload)));
    else if (submitted.ok) console.log(`submit-page: ${page} ${submitted.status}`);
    else console.log(`[${submitted.code}] ${page}: ${submitted.reason}`);
    process.exitCode = payload.exitCode;
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'resume') {
  const startedAt = Date.now();
  const wikiDir = path.resolve(wiki);
  const corpusRoot = corpusRootOption ? path.resolve(corpusRootOption) : path.resolve(wikiDir, '..', '..');
  const repoRoot = repo ? path.resolve(repo) : undefined;
  const retryRoot = telemetryRoot ?? path.join(corpusRoot, 'telemetry');
  const { provider: activeProvider, model: modelLabel } = await resolveProvider({
    onRetry: (row) => emitRetryCost(row, retryRoot),
  });
  try {
    const activeQueue = await ensureRunQueue(wikiDir, { runId: runId ?? 'run-local' });
    const regenerated = [];
    for (;;) {
      const next = await nextPage(wikiDir);
      if (!next.job) break;
      await runFinish({
        wikiDir,
        corpusRoot,
        repoRoot,
        provider: activeProvider,
        runId: activeQueue.runId,
        completedBy: completedBy ?? 'wiki-gen',
        pages: [next.job.path],
      });
      const submitted = await submitPage(wikiDir, next.job.path, { ok: true });
      if (!submitted.ok) fail(`${submitted.code}: ${submitted.reason}`);
      regenerated.push(next.job.path);
    }
    const finalQueue = await readRunQueue(wikiDir);
    const failed = finalQueue.jobs.filter((job) => job.status === 'failed').map((job) => job.path);
    const ok = failed.length === 0;
    emitCost('resume', {
      promptChars: JSON.stringify(finalQueue ?? {}).length,
      outputChars: regenerated.length,
      startedAt,
      outcome: ok ? 'ok' : 'error',
      runId: activeQueue.runId,
      root: telemetryRoot ?? path.join(corpusRoot, 'telemetry'),
      model: modelLabel,
    });
    if (jsonMode) {
      console.log(JSON.stringify(jsonEnvelope('resume', {
        ok,
        exitCode: ok ? 0 : 2,
        runId: activeQueue.runId,
        regenerated,
        failed,
        phase: finalQueue.phase,
      })));
    } else {
      console.log(`resume: ${regenerated.length} page(s) regenerated; failed=${failed.length}`);
    }
    process.exitCode = ok ? 0 : 2;
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'finish') {
  const wikiDir = path.resolve(wiki);
  try {
    await ensureRunQueue(wikiDir, { runId: runId ?? 'run-local' });
    const result = await finishRun(wikiDir);
    const payload = {
      ok: result.ok,
      exitCode: result.ok ? 0 : 2,
      code: result.code ?? null,
      phase: result.ok ? result.queue.phase : null,
      unfinished: result.unfinished,
    };
    if (jsonMode) console.log(JSON.stringify(jsonEnvelope('finish', payload)));
    else if (result.ok) console.log(`finish: ${result.queue.phase} ${result.queue.jobs.length} page(s)`);
    else console.log(`[${result.code}] ${result.reason}`);
    process.exitCode = payload.exitCode;
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'publish') {
  if (!library) fail('missing --library <id>');
  const startedAt = Date.now();
  const wikiDir = path.resolve(wiki);
  // Artifact layout: <corpusRoot>/wiki/<target>/ — the analyzed workdir stays authoritative.
  const corpusRoot = path.resolve(wikiDir, '..', '..');
  try {
    const result = await publishWiki(wikiDir, {
      corpusRoot,
      runId: `publish-${library}`,
    });
    let promptChars = 0;
    let outputChars = 0;
    for (const page of result.published) {
      try {
        promptChars += (await readFile(path.join(wikiDir, DRAFT_PREFIX, ...page.split('/')), 'utf8')).length;
        outputChars += (await readFile(path.join(wikiDir, ...page.split('/')), 'utf8')).length;
      } catch {
        /* a page removed between publish and accounting contributes zero chars */
      }
    }
    emitCost('publish', {
      promptChars,
      outputChars,
      startedAt,
      outcome: result.ok ? 'ok' : 'error',
      runId: `publish-${library}`,
      root: telemetryRoot ?? path.join(corpusRoot, 'telemetry'),
    });
    if (jsonMode) {
      console.log(JSON.stringify(jsonEnvelope('publish', {
        ok: result.ok,
        exitCode: result.ok ? 0 : 2,
        reasons: result.reasons,
        codes: [...new Set(result.reasons.map((item) => item.kind))].sort(),
        published: result.published,
        merged: result.merged,
      })));
    } else {
      console.log(formatPublishReport(result));
      console.log(`publish: ${result.published.length} page(s) for library ${library}`);
    }
    process.exitCode = result.ok ? 0 : 2;
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'review') {
  if (!page) fail('missing --page <path>');
  const wikiDir = path.resolve(wiki);
  const repoRoot = repo ? path.resolve(repo) : undefined;
  try {
    const diff = await buildReviewDiff(wikiDir, page, { repoRoot });
    const result = await reviewPage(wikiDir, page, { rulingPath, repoRoot });
    const exitCode = result.ok ? 0 : 2;
    if (jsonMode) {
      console.log(JSON.stringify(jsonEnvelope('review', {
        ok: result.ok,
        exitCode,
        page: result.page,
        verdict: result.verdict,
        code: result.code,
        reason: result.reason,
        ruling: result.ruling,
        codes: [...new Set([...(result.code ? [result.code] : []), ...codesFor(result.findings)])].sort(),
        findings: result.findings,
        diff: { ok: diff.ok, rel: diff.rel ?? null, anchors: diff.anchors ?? null, needsRuling: diff.needsRuling ?? [] },
      })));
    } else {
      console.log(formatReviewReport(result));
      if (diff.ok && result.ok) console.log(`diff: ${diff.rel}`);
    }
    process.exitCode = exitCode;
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'reconcile') {
  const wikiDir = path.resolve(wiki);
  const corpusRoot = path.resolve(wikiDir, '..', '..');
  const repoRoot = repo ? path.resolve(repo) : undefined;
  try {
    const result = await reconcileClaims(wikiDir, undefined, { corpusRoot, repoRoot });
    if (jsonMode) {
      console.log(JSON.stringify(jsonEnvelope('reconcile', {
        ok: result.ok,
        exitCode: result.exitCode,
        changed: result.changed,
        wrote: result.wrote,
        applied: result.applied,
        skipped: result.skipped,
        refused: result.refused,
        codes: [...new Set(result.refused.map((item) => item.code))].sort(),
      })));
    } else console.log(formatReconcileReport(result));
    process.exitCode = result.exitCode;
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'status') {
  try {
    const status = await buildStatus(path.resolve(wiki));
    if (jsonMode) {
      console.log(JSON.stringify(jsonEnvelope('status', { ok: true, exitCode: 0, ...status })));
    } else console.log(formatStatusReport(status));
    process.exitCode = 0;
  } catch (error) {
    fail(error.message);
  }
} else {
  if (!source) fail('missing --source <corpus|repo>');
  if (source !== 'corpus' && source !== 'repo') fail(`unsupported source ${source}`);
  if (!root) fail('missing --root <dir>');
  if (!confirmShape) fail('plan requires --confirm-shape');

  const wikiDir = path.resolve(wiki);
  try {
    const detected = await detectShape(path.resolve(root));
    if (detected.shape !== source || detected.declaredShape !== source) {
      fail(`declared source ${source} does not match detected shape ${detected.shape} (${detected.marker})`);
    }
    const scan = source === 'corpus'
      ? await scanCorpus(path.resolve(root))
      : await scanRepo(path.resolve(root));
    const taxonomy = taxonomyPath ? await loadSubdomains(path.resolve(taxonomyPath)) : null;
    const plan = taxonomy
      ? buildTaxonomyPlan(scan, taxonomy, true)
      : buildPlan(scan, source, true);
    await mkdir(wikiDir, { recursive: true });
    await writeFile(path.join(wikiDir, 'scan.json'), `${serializeScan(scan)}\n`, 'utf8');
    await writePlan(wikiDir, plan);
    await writeWikiState(wikiDir, buildInitialState(scan, plan));
    console.log(`plan: ${source} ${plan.pages.length} pages; sourceKernel=${plan.sourceKernel}`);
  } catch (error) {
    fail(error.message);
  }
}
