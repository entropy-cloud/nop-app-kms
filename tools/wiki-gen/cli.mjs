#!/usr/bin/env node
// Operator CLI for wiki artifacts. Exposes `check` and `verify-evidence`
// (both unchanged), `plan` (unchanged), `generate` (drafts only, combined gate),
// and `publish`, which promotes reviewed drafts to pages/ with human deltas.

import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkWiki, formatReport } from './lib/check.mjs';
import { formatClaimReport, verifyClaims } from './lib/claims.mjs';
import { detectShape, scanCorpus, scanRepo, serializeScan } from './lib/scan.mjs';
import { buildInitialState, buildPlan, writePlan } from './lib/plan.mjs';
import { writeWikiState } from './lib/state.mjs';
import { createDeterministicProvider } from './lib/provider.mjs';
import {
  createLlmProvider,
  DEFAULT_CONFIG_PATH,
  DEFAULT_PROMPTS_DIR,
  loadConfig,
  loadNarratorConfig,
  loadPrompts,
} from './lib/llm-provider.mjs';
import { DRAFT_PREFIX, runFinish } from './lib/finish.mjs';
import { formatGateReport, runGate } from './lib/gate.mjs';
import { formatPublishReport, publishWiki } from './lib/publish.mjs';
import { appendWikiCost, buildWikiCostRow, wikiCostTraceId } from './lib/telemetry.mjs';

const USAGE = 'usage: node tools/wiki-gen/cli.mjs check --wiki <dir>\n'
  + '       node tools/wiki-gen/cli.mjs verify-evidence --wiki <dir> [--repo <dir>]\n'
  + '       node tools/wiki-gen/cli.mjs plan --source <corpus|repo> --root <dir> --wiki <dir> --confirm-shape\n'
  + '       node tools/wiki-gen/cli.mjs generate --wiki <dir> [--corpus-root <dir>] [--repo <dir>] [--run-id <id>] [--completed-by <name>] [--library <id>] [--telemetry-root <dir>] [--provider llm|deterministic] [--config <path>]\n'
  + '       node tools/wiki-gen/cli.mjs publish --wiki <dir> --library <id> [--telemetry-root <dir>]';

function fail(message) {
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

const args = process.argv.slice(2);
if (args[0] === '-h' || args[0] === '--help') {
  console.log(USAGE);
  process.exit(0);
}
const VERBS = new Set(['check', 'verify-evidence', 'plan', 'generate', 'publish']);
if (args[0] && !VERBS.has(args[0]) && args[0] !== '--wiki') fail(`unknown verb ${args[0]}`);
const verb = VERBS.has(args[0]) ? args[0] : 'check';
const options = VERBS.has(args[0]) ? args.slice(1) : args;

let wiki;
let repo;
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
for (let i = 0; i < options.length; i += 1) {
  const option = options[i];
  if (option === '--wiki') {
    wiki = options[++i];
    if (!wiki || wiki.startsWith('--')) fail('--wiki requires a directory');
  } else if ((verb === 'verify-evidence' || verb === 'generate') && option === '--repo') {
    repo = options[++i];
    if (!repo || repo.startsWith('--')) fail('--repo requires a directory');
  } else if (verb === 'generate' && option === '--corpus-root') {
    corpusRootOption = options[++i];
    if (!corpusRootOption || corpusRootOption.startsWith('--')) fail('--corpus-root requires a directory');
  } else if (verb === 'generate' && option === '--run-id') {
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
  } else if ((verb === 'publish' || verb === 'generate') && option === '--library') {
    library = options[++i];
    if (!library || library.startsWith('--') || /[/\\]/.test(library)) fail('--library requires a library id');
  } else if ((verb === 'publish' || verb === 'generate') && option === '--telemetry-root') {
    telemetryRoot = options[++i];
    if (!telemetryRoot || telemetryRoot.startsWith('--')) fail('--telemetry-root requires a directory');
  } else if (verb === 'generate' && option === '--provider') {
    providerChoice = options[++i];
    if (!providerChoice || providerChoice.startsWith('--')) fail('--provider requires llm or deterministic');
    if (providerChoice !== 'llm' && providerChoice !== 'deterministic') fail(`unsupported provider ${providerChoice}`);
  } else if (verb === 'generate' && option === '--config') {
    configOption = options[++i];
    if (!configOption || configOption.startsWith('--')) fail('--config requires a path');
  } else fail(`unknown option ${option}`);
}
if (!wiki) fail('missing --wiki <dir>');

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

if (verb === 'check') {
  const result = await checkWiki(path.resolve(wiki));
  console.log(formatReport(result));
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
    console.log(formatClaimReport(result));
    process.exitCode = result.exitCode;
  } catch (error) {
    fail(error.message);
  }
} else if (verb === 'generate') {
  const startedAt = Date.now();
  const wikiDir = path.resolve(wiki);
  const corpusRoot = corpusRootOption ? path.resolve(corpusRootOption) : path.resolve(wikiDir, '..', '..');
  const repoRoot = repo ? path.resolve(repo) : undefined;
  let activeProvider = createDeterministicProvider();
  let modelLabel = 'deterministic';
  if (providerChoice === 'llm') {
    // Explicit opt-in only: the default path above never loads this config or
    // touches an endpoint. Missing config/prompt files are a hard refusal.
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
      activeProvider = createLlmProvider(narrator, { fetchImpl: globalThis.fetch, prompts });
      modelLabel = String(narrator.model ?? 'llm');
    } catch (error) {
      fail(`--provider llm: ${error.message}`);
    }
  }
  try {
    const run = runId ?? 'run-local';
    const finishResult = await runFinish({
      wikiDir,
      corpusRoot,
      repoRoot,
      provider: activeProvider,
      runId: run,
      completedBy: completedBy ?? 'wiki-gen',
    });
    const gate = await runGate({ wikiDir, corpusRoot, repoRoot, pagePrefix: DRAFT_PREFIX });
    emitCost('generate', {
      promptChars: JSON.stringify(finishResult.state ?? {}).length,
      outputChars: textChars(finishResult.artifacts),
      startedAt,
      outcome: gate.exitCode === 0 ? 'ok' : 'error',
      runId: run,
      root: telemetryRoot ?? path.join(corpusRoot, 'telemetry'),
      model: modelLabel,
    });
    console.log(`generate: ${finishResult.state.pages.length} drafts in ${DRAFT_PREFIX}/; cache=${finishResult.cacheHit ? 'hit' : 'miss'}`);
    console.log(formatGateReport(gate));
    process.exitCode = gate.exitCode;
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
    console.log(formatPublishReport(result));
    console.log(`publish: ${result.published.length} page(s) for library ${library}`);
    process.exitCode = result.ok ? 0 : 2;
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
    const plan = buildPlan(scan, source, true);
    await mkdir(wikiDir, { recursive: true });
    await writeFile(path.join(wikiDir, 'scan.json'), `${serializeScan(scan)}\n`, 'utf8');
    await writePlan(wikiDir, plan);
    await writeWikiState(wikiDir, buildInitialState(scan, plan));
    console.log(`plan: ${source} ${plan.pages.length} pages; sourceKernel=${plan.sourceKernel}`);
  } catch (error) {
    fail(error.message);
  }
}
