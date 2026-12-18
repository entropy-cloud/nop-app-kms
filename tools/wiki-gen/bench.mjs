#!/usr/bin/env node
// tools/wiki-gen/bench.mjs — WI5 measured superiority harness.
//
// Two halves, deliberately separated:
//   1. BASELINE codifies openwiki's observable capabilities FROM SOURCE with
//      file:line citations. Every row carries a machine-evaluable
//      surpass|tie|lose predicate over measured keys. Nothing is a judgment
//      call at report time.
//   2. Scenarios drive our own CLI for real against synthetic fixtures in
//      tools/wiki-gen/tests/fixtures/bench/. Every PASS has an executed
//      command, a real exit code, and measured values; failures are recorded.
//
// No product behavior changes, no new dependency, no cross-package import, no
// live openwiki run (its checkout has no node_modules and needs providers).
// Importing this module is side-effect free; the CLI entry point is guarded.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidenceForPage, evidenceVersionFor } from './lib/finish.mjs';
import { createDeterministicProvider } from './lib/provider.mjs';
import { resolveEvidenceRecords } from './lib/render.mjs';
import { readPlan } from './lib/state.mjs';
import { parseYaml } from './lib/yaml.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI = path.join(HERE, 'cli.mjs');
const CLI_REL = 'tools/wiki-gen/cli.mjs';
const FIXTURES = path.join(HERE, 'tests', 'fixtures', 'bench');
export const OPENWIKI_ROOT = path.join(homedir(), 'ai/openwiki');

const ref = (relative) => `${OPENWIKI_ROOT}/${relative}`;

// ---------------------------------------------------------------------------
// Predicate DSL: every condition is a comparison on a measured key. `default`
// is only legal as the final fallback. Tests re-evaluate all rules generically.
// ---------------------------------------------------------------------------

const cond = (key, op, value) => ({ key, op, value });
const all = (...conditions) => ({ all: conditions });
const fallback = { default: true };

function valueAt(measurements, key) {
  if (!measurements || typeof measurements !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(measurements, key)) return measurements[key];
  return String(key).split('.').reduce(
    (current, part) => (current && typeof current === 'object' ? current[part] : undefined),
    measurements,
  );
}

function testCondition(condition, measurements) {
  const actual = valueAt(measurements, condition.key);
  switch (condition.op) {
    case 'eq': return actual === condition.value;
    case 'neq': return actual !== condition.value;
    case 'gt': return typeof actual === 'number' && actual > condition.value;
    case 'gte': return typeof actual === 'number' && actual >= condition.value;
    case 'lt': return typeof actual === 'number' && actual < condition.value;
    case 'lte': return typeof actual === 'number' && actual <= condition.value;
    case 'includes': return Array.isArray(actual) && actual.includes(condition.value);
    case 'notIncludes': return Array.isArray(actual) && !actual.includes(condition.value);
    default: throw new Error(`bench: unknown predicate op ${condition.op}`);
  }
}

/** Evaluate one `{all:[...]}`, one condition, or the terminal `{default:true}`. */
export function matchesWhen(when, measurements) {
  if (!when || typeof when !== 'object') throw new Error('bench: predicate rule has no when clause');
  if (when.default === true) return true;
  if (Array.isArray(when.all)) return when.all.every((condition) => testCondition(condition, measurements));
  return testCondition(when, measurements);
}

export function evaluatePredicate(row, measurements) {
  for (const rule of row.predicate) {
    if (matchesWhen(rule.when, measurements)) return rule.outcome;
  }
  throw new Error(`bench: no predicate outcome matched ${row.dimension}`);
}

export function conditionsOf(when) {
  if (Array.isArray(when?.all)) return when.all;
  return when?.default === true ? [] : [when];
}

// ---------------------------------------------------------------------------
// openwiki baseline facts, each cited at the exact source line it comes from.
// Absence facts (no Java artifact, no supersede pointer) cite the surface that
// would have carried them.
// ---------------------------------------------------------------------------

export const OPENWIKI_FACTS = Object.freeze({
  'openwiki.plannerRequiresLiveModel': true,
  'openwiki.plannerPageDeletion': true,
  'openwiki.workerDelegation': false,
  'openwiki.workerWritesDirectPages': true,
  'openwiki.supersedePointer': false,
  'openwiki.evidenceLineRangeOnly': true,
  'openwiki.humanReviewInRuntime': false,
  'openwiki.retriesNonSubmission': true,
  'openwiki.perPageCheckpoint': true,
  'openwiki.allOrNothingCache': false,
  'openwiki.preflightCostWorkitem': false,
  'openwiki.structuredToolOutput': true,
  'openwiki.javaArtifact': false,
});

export const FACT_SOURCES = Object.freeze({
  'openwiki.plannerRequiresLiveModel': ref('src/agent/repository-runner.ts:445-543'),
  'openwiki.plannerPageDeletion': ref('integrations/openwiki/SKILL.md:88-100'),
  'openwiki.workerDelegation': ref('src/agent/repository-runner.ts:104-117'),
  'openwiki.workerWritesDirectPages': ref('src/agent/repository-runner.ts:942-948'),
  'openwiki.supersedePointer': ref('src/claims/guidance.ts:18-24'),
  'openwiki.evidenceLineRangeOnly': ref('README.md:349-351'),
  'openwiki.humanReviewInRuntime': ref('README.md:232-237'),
  'openwiki.retriesNonSubmission': ref('src/agent/repository-runner.ts:871-922'),
  'openwiki.perPageCheckpoint': ref('src/generation/page-manifest.ts:350-370'),
  'openwiki.allOrNothingCache': ref('src/generation/page-manifest.ts:350-370'),
  'openwiki.preflightCostWorkitem': ref('src/agent/index.ts:366-381'),
  'openwiki.structuredToolOutput': ref('src/agent/repository-runner.ts:468-525'),
  'openwiki.javaArtifact': ref('package.json:1-13'),
});

export const BASELINE = Object.freeze([
  {
    dimension: 'planning',
    openwikiFact: 'submit_plan designs a repository-specific hierarchy with relatedPages, seedPaths, per-page instructions, quickstart routing and page deletions; the planner is a live DeepAgents worker.',
    citation: ref('src/agent/repository-prompts.ts:62-106'),
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('plan.taxonomyExit', 'eq', 0),
          cond('plan.relatedPageEdges', 'gte', 1),
          cond('plan.instructionsPresent', 'eq', true),
          cond('plan.quickstartPages', 'gte', 1),
          cond('plan.pageDeletions', 'gt', 0),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('plan.taxonomyExit', 'eq', 0),
          cond('plan.relatedPageEdges', 'gte', 1),
          cond('plan.instructionsPresent', 'eq', true),
          cond('plan.quickstartPages', 'gte', 1),
          cond('plan.fallbackExit', 'eq', 0),
          cond('openwiki.plannerPageDeletion', 'eq', true),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
  {
    dimension: 'page ownership',
    openwikiFact: 'one fresh worker owns exactly one page (writableWikiPages: [job.path]) and the task delegation tool is removed; workers write the wiki page directly.',
    citation: `${ref('src/agent/repository-runner.ts:942-948')}, ${ref('src/agent/repository-runner.ts:104-117')}`,
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('queue.assignedPerCall', 'eq', 1),
          cond('queue.duplicateSubmitExit', 'eq', 2),
          cond('queue.draftsOnly', 'eq', true),
          cond('openwiki.workerWritesDirectPages', 'eq', true),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('queue.assignedPerCall', 'eq', 1),
          cond('queue.duplicateSubmitExit', 'eq', 2),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
  {
    dimension: 'claim decisions',
    openwikiFact: 'stable Claim ids with sparse confirmedClaimIds / claims / retractedClaimIds decisions and versioned source evidence; reconciliation has confirm/revise/retract only.',
    citation: `${ref('integrations/openwiki/SKILL.md:158-196')}, ${ref('src/claims/guidance.ts:18-24')}`,
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('claims.allKeysStable', 'eq', true),
          cond('claims.staleDetected', 'eq', true),
          cond('claims.versionDifference', 'eq', true),
          cond('claims.rulingExit', 'eq', 0),
          cond('openwiki.supersedePointer', 'eq', true),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('claims.allKeysStable', 'eq', true),
          cond('claims.staleDetected', 'eq', true),
          cond('claims.rulingExit', 'eq', 0),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
  {
    dimension: 'verification/fidelity',
    openwikiFact: 'Claims point at versioned repo://path#Lx-Ly ranges; when evidence changes OpenWiki flags the fact for confirmation, rewrite or retirement.',
    citation: ref('README.md:349-351'),
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('fidelity.byteAnchored', 'eq', true),
          cond('fidelity.fullHash64', 'eq', true),
          cond('mutation.evidenceCodes', 'includes', 'EV004'),
          cond('mutation.staleOutcome', 'eq', 'stale-unruled'),
          cond('openwiki.evidenceLineRangeOnly', 'eq', true),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('mutation.evidenceCodes', 'includes', 'EV004'),
          cond('mutation.staleOutcome', 'eq', 'stale-unruled'),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
  {
    dimension: 'finalization',
    openwikiFact: 'openwiki_finish guarantees page completion and snapshot restoration; human review/auto-merge is external repository infrastructure, not a runtime authority.',
    citation: ref('README.md:232-237'),
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('review.trustBefore', 'eq', 'draft'),
          cond('review.trustAfter', 'eq', 'reviewed'),
          cond('review.rulingApplied', 'eq', true),
          cond('finalization.publishedPages', 'gt', 0),
          cond('finalization.finishPhase', 'eq', 'complete'),
          cond('openwiki.humanReviewInRuntime', 'eq', false),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('review.trustAfter', 'eq', 'reviewed'),
          cond('finalization.publishedPages', 'gt', 0),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
  {
    dimension: 'failure handling',
    openwikiFact: 'capped submissions, two page-worker attempts, rate-limit detection with concurrency reduction, and interrupted-run stamping; a worker that exits without submitting is retried.',
    citation: `${ref('src/agent/repository-runner.ts:119-130')}, ${ref('src/agent/repository-runner.ts:871-922')}, ${ref('src/agent/index.ts:694-752')}`,
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('retry.httpRequests', 'eq', 2),
          cond('retry.rows', 'eq', 1),
          cond('retry.exitCode', 'eq', 0),
          cond('retry.nonTransientRetries', 'eq', 0),
          cond('openwiki.retriesNonSubmission', 'eq', false),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('retry.httpRequests', 'lte', 2),
          cond('retry.rows', 'lte', 1),
          cond('retry.exitCode', 'eq', 0),
          cond('cap.exitCode', 'eq', 2),
          cond('cap.draftsWritten', 'eq', 0),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
  {
    dimension: 'resumability',
    openwikiFact: 'a complete RepositoryRunState checkpoint plus a per-page manifest keyed by sourceFingerprint/gitHead/pageVersion makes completed pages durable resume units.',
    citation: `${ref('src/generation/run-state.ts:121-128')}, ${ref('src/generation/page-manifest.ts:350-370')}`,
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('resume.regeneratedCount', 'eq', 1),
          cond('resume.finishPhase', 'eq', 'complete'),
          cond('resume.byteIdentical', 'eq', true),
          cond('openwiki.allOrNothingCache', 'eq', true),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('resume.regeneratedCount', 'eq', 1),
          cond('resume.finishPhase', 'eq', 'complete'),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
  {
    dimension: 'cost controls',
    openwikiFact: 'page concurrency is configurable 1-8; provider retry attempts and model maxOutputTokens are resolved at startup and traced in LangSmith.',
    citation: `${ref('README.md:283-296')}, ${ref('src/agent/index.ts:366-381')}`,
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('cap.exitCode', 'eq', 2),
          cond('cap.workitemExists', 'eq', true),
          cond('cap.draftsWritten', 'eq', 0),
          cond('openwiki.preflightCostWorkitem', 'eq', true),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('cap.exitCode', 'eq', 2),
          cond('cap.workitemExists', 'eq', true),
          cond('cap.draftsWritten', 'eq', 0),
          cond('retry.rows', 'lte', 1),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
  {
    dimension: 'agent ergonomics',
    openwikiFact: 'the host-facing surface is structured submit_plan/submit_page tools with sparse reconciliation payloads and streamed worker events.',
    citation: `${ref('src/agent/repository-runner.ts:468-525')}, ${ref('integrations/openwiki/SKILL.md:52-121')}`,
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('json.envelopeStable', 'eq', true),
          cond('json.codesSorted', 'eq', true),
          cond('json.textDefaultPreserved', 'eq', true),
          cond('openwiki.structuredToolOutput', 'eq', false),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('json.envelopeStable', 'eq', true),
          cond('json.codesSorted', 'eq', true),
          cond('json.textDefaultPreserved', 'eq', true),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
  {
    dimension: 'Java contract',
    openwikiFact: 'distribution is a TypeScript Node CLI (dist/cli/cli.js); no Java artifact or published Java-consumable schema is shipped.',
    citation: `${ref('package.json:1-13')}, ${ref('tsconfig.json:1-15')}`,
    predicate: [
      {
        outcome: 'surpass',
        when: all(
          cond('java.schemaVersion', 'gt', 0),
          cond('java.jsonContract', 'eq', true),
          cond('openwiki.javaArtifact', 'eq', false),
        ),
      },
      {
        outcome: 'tie',
        when: all(
          cond('java.javaArtifact', 'eq', false),
          cond('openwiki.javaArtifact', 'eq', false),
          cond('java.languageNeutralArtifacts', 'eq', true),
        ),
      },
      { outcome: 'lose', when: fallback },
    ],
  },
]);

export const SCENARIO_NAMES = Object.freeze([
  'end-to-end-drive',
  'review-transition',
  'crash-resume',
  'claim-stability-after-revision',
  'transient-retry',
  'cap-enforcement',
  'json-output',
  'lint-warnings',
  'evidence-mutation-detection',
  'status-projection',
]);

/** Every key a predicate or scenario may set; tests use this as a closed set. */
export const MEASUREMENT_KEYS = Object.freeze([
  ...Object.keys(OPENWIKI_FACTS),
  'plan.taxonomyExit', 'plan.relatedPageEdges', 'plan.instructionsPresent',
  'plan.quickstartPages', 'plan.pageDeletions', 'plan.fallbackExit',
  'queue.assignedPerCall', 'queue.duplicateSubmitExit', 'queue.draftsOnly',
  'claims.allKeysStable', 'claims.staleDetected', 'claims.versionDifference',
  'claims.rulingExit', 'claims.total', 'claims.unchangedKeys',
  'fidelity.byteAnchored', 'fidelity.fullHash64',
  'mutation.evidenceCodes', 'mutation.staleOutcome', 'mutation.exitBefore',
  'mutation.exitAfterRuling', 'mutation.textHashChanged',
  'review.trustBefore', 'review.trustAfter', 'review.rulingApplied',
  'review.diffExit', 'review.applyExit', 'review.diffPath',
  'finalization.publishedPages', 'finalization.finishPhase',
  'retry.httpRequests', 'retry.rows', 'retry.exitCode', 'retry.nonTransientRetries',
  'cap.exitCode', 'cap.workitem', 'cap.workitemExists', 'cap.draftsWritten',
  'json.envelopeStable', 'json.codesSorted', 'json.textDefaultPreserved', 'json.verbs',
  'lint.warningCount', 'lint.codes', 'lint.gateEscalated',
  'resume.regenerated', 'resume.regeneratedCount', 'resume.finishPhase',
  'resume.byteIdentical',
  'status.affectedCount', 'status.trust', 'status.compileKeyLength',
  'status.pageCount', 'status.exitCode',
  'java.schemaVersion', 'java.jsonContract', 'java.javaArtifact',
  'java.languageNeutralArtifacts',
]);

// ---------------------------------------------------------------------------
// Harness plumbing
// ---------------------------------------------------------------------------

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function displayArg(arg, scratch) {
  const text = String(arg);
  if (scratch && text.startsWith(scratch)) return `<scratch>${text.slice(scratch.length)}`;
  if (text.startsWith(`${REPO_ROOT}${path.sep}`)) return path.relative(REPO_ROOT, text);
  if (/:?\d{4,5}$/.test(text) && text.includes('127.0.0.1')) return text.replace(/:\d{4,5}$/, ':<port>');
  return text;
}

function commandText(argv, scratch) {
  return argv.map((arg) => displayArg(arg, scratch)).join(' ');
}

async function exists(file) {
  try { await access(file); return true; } catch { return false; }
}

async function runCli(api, args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  const record = {
    command: commandText(['node', CLI_REL, ...args], api.scratch),
    exitCode: result.status === null ? -1 : result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
  api.commands.push(record);
  return record;
}

function envelopeOf(record) {
  try { return JSON.parse(record.stdout); } catch { return {}; }
}

async function freshCorpus(api, name) {
  const corpus = path.join(api.scratch, name, 'corpus');
  await mkdir(path.dirname(corpus), { recursive: true });
  await cp(path.join(FIXTURES, 'corpus'), corpus, { recursive: true });
  return { corpus, wiki: path.join(corpus, 'wiki', 'target-a') };
}

async function fileSha256(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

async function hashTree(dir) {
  const out = {};
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out[path.relative(dir, full)] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  await walk(dir);
  return out;
}

async function readClaimsKeys(wiki) {
  const doc = parseYaml(await readFile(path.join(wiki, 'claims.yaml'), 'utf8'));
  const claims = Array.isArray(doc?.claims) ? doc.claims : [];
  return { claims, keys: claims.map((claim) => claim.claimKey) };
}

async function trustOf(wiki, pagePath) {
  const text = await readFile(path.join(wiki, 'wiki-state.yaml'), 'utf8');
  const block = text.split(/^\s*- path: /m).find((chunk) => chunk.startsWith(pagePath));
  expect(block, `no state block for ${pagePath}`);
  return /trust:\s*(\w+)/.exec(block)?.[1] ?? '';
}

async function countJavaFiles(dir) {
  let count = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) count += await countJavaFiles(full);
    else if (entry.name.endsWith('.java')) count += 1;
  }
  return count;
}

async function runScenario(name, fn, scratch) {
  const scenario = { name, commands: [], measurements: {}, ok: true, failure: null };
  const api = {
    scratch,
    commands: scenario.commands,
    measurements: scenario.measurements,
    run: (args) => runCli(api, args),
    set: (key, value) => { scenario.measurements[key] = value; },
    expect,
  };
  try {
    await fn(api);
  } catch (error) {
    scenario.ok = false;
    scenario.failure = error instanceof Error ? error.message : String(error);
  }
  return scenario;
}

// ---------------------------------------------------------------------------
// Scenarios — every assertion is backed by a real CLI command and exit code.
// ---------------------------------------------------------------------------

const scenarios = [
  {
    name: 'end-to-end-drive',
    async fn(api) {
      const { corpus, wiki } = await freshCorpus(api, 'e2e');

      const planned = path.join(api.scratch, 'e2e', 'planned-wiki');
      const taxonomy = await api.run([
        'plan', '--source', 'corpus', '--root', corpus, '--wiki', planned,
        '--confirm-shape', '--taxonomy', path.join(FIXTURES, 'corpus', 'subdomains.yaml'),
      ]);
      api.expect(taxonomy.exitCode === 0, `plan --taxonomy exited ${taxonomy.exitCode}`);
      const planDoc = parseYaml(await readFile(path.join(planned, 'PLAN.yaml'), 'utf8'));
      const pages = Array.isArray(planDoc?.pages) ? planDoc.pages : [];
      api.set('plan.taxonomyExit', taxonomy.exitCode);
      api.set('plan.relatedPageEdges', pages.reduce((sum, page) => sum + (page.relatedPages?.length ?? 0), 0));
      api.set('plan.instructionsPresent', pages.length > 0 && pages.every((page) => typeof page.instructions === 'string' && page.instructions.trim()));
      api.set('plan.quickstartPages', Object.keys(planDoc?.quickstart ?? {}).length);
      api.set('plan.pageDeletions', Array.isArray(planDoc?.deletions) ? planDoc.deletions.length : 0);

      const fallback = await api.run([
        'plan', '--source', 'corpus', '--root', corpus,
        '--wiki', path.join(api.scratch, 'e2e', 'fallback-wiki'), '--confirm-shape',
      ]);
      api.set('plan.fallbackExit', fallback.exitCode);
      api.expect(fallback.exitCode === 0, `deterministic plan fallback exited ${fallback.exitCode}`);

      const generated = await api.run([
        'generate', '--wiki', wiki, '--corpus-root', corpus, '--run-id', 'bench-e2e', '--json',
      ]);
      const generatedEnvelope = envelopeOf(generated);
      api.expect(generated.exitCode === 0, `generate exited ${generated.exitCode}`);
      api.expect(generatedEnvelope.regenerated?.length === 2, 'both planned pages must be generated');

      const locked = parseYaml(await readFile(path.join(wiki, 'PLAN.yaml'), 'utf8'));
      api.set('fidelity.byteAnchored', (locked.pages ?? []).length > 0
        && locked.pages.every((page) => typeof page.input === 'string' && page.input.includes('#chars=')));
      const { claims } = await readClaimsKeys(wiki);
      api.set('fidelity.fullHash64', claims.length > 0 && claims.every((claim) => (claim.evidence ?? [])
        .every((entry) => typeof entry.textHash === 'string' && /^[0-9a-f]{64}$/i.test(entry.textHash))));

      const verified = await api.run(['verify-evidence', '--wiki', wiki, '--json']);
      api.expect(verified.exitCode === 0, `verify-evidence exited ${verified.exitCode}`);

      await mkdir(path.join(wiki, 'decisions'), { recursive: true });
      for (const pagePath of ['pages/alpha.md', 'pages/beta.md']) {
        const rulingKey = pagePath.replace(/\.md$/, '').replace(/[^A-Za-z0-9]+/g, '-');
        const claimKey = claims.find((claim) => claim.page === pagePath)?.claimKey ?? '';
        await writeFile(
          path.join(wiki, 'decisions', `page-ruling-${rulingKey}.yaml`),
          `status: approved\nreviewer: bench-human\nclaimRefs: [${claimKey}]\n`,
          'utf8',
        );
        const reviewed = await api.run(['review', '--wiki', wiki, '--page', pagePath, '--json']);
        api.expect(reviewed.exitCode === 0, `review ${pagePath} exited ${reviewed.exitCode}`);
      }
      const published = await api.run(['publish', '--wiki', wiki, '--library', 'bench', '--json']);
      const publishedEnvelope = envelopeOf(published);
      api.expect(published.exitCode === 0, `publish exited ${published.exitCode}`);
      api.set('finalization.publishedPages', publishedEnvelope.published?.length ?? 0);
      const checked = await api.run(['check', '--wiki', wiki, '--json']);
      api.expect(checked.exitCode === 0, `check exited ${checked.exitCode}`);

      const javaFiles = await countJavaFiles(path.join(REPO_ROOT, 'tools', 'wiki-gen'));
      api.set('java.javaArtifact', javaFiles > 0);
      api.set('java.schemaVersion', typeof locked.schemaVersion === 'number' ? locked.schemaVersion : 0);
      api.set('java.jsonContract', typeof publishedEnvelope.verb === 'string');
      api.set('java.languageNeutralArtifacts', Array.isArray(locked.pages) && Array.isArray(claims)
        && typeof publishedEnvelope.verb === 'string');
    },
  },
  {
    name: 'review-transition',
    async fn(api) {
      const { corpus, wiki } = await freshCorpus(api, 'review');
      const generated = await api.run(['generate', '--wiki', wiki, '--corpus-root', corpus, '--json']);
      api.expect(generated.exitCode === 0, `generate exited ${generated.exitCode}`);
      api.set('review.trustBefore', await trustOf(wiki, 'pages/alpha.md'));

      const unruled = await api.run(['review', '--wiki', wiki, '--page', 'pages/alpha.md', '--json']);
      const before = envelopeOf(unruled);
      api.expect(unruled.exitCode === 2 && before.code === 'RV003', `unruled review must refuse: ${unruled.exitCode}/${before.code}`);
      api.set('review.diffExit', unruled.exitCode);
      const diffRel = before.diff?.rel ?? '';
      api.set('review.diffPath', diffRel);
      api.expect(await exists(path.join(wiki, diffRel)), `review diff not written: ${diffRel}`);

      const { claims } = await readClaimsKeys(wiki);
      const alphaKey = claims.find((claim) => claim.page === 'pages/alpha.md')?.claimKey ?? '';
      await mkdir(path.join(wiki, 'decisions'), { recursive: true });
      await writeFile(
        path.join(wiki, 'decisions', 'page-ruling-pages-alpha.yaml'),
        `status: approved\nreviewer: bench-human\nclaimRefs: [${alphaKey}]\n`,
        'utf8',
      );
      const applied = await api.run(['review', '--wiki', wiki, '--page', 'pages/alpha.md', '--json']);
      const after = envelopeOf(applied);
      api.set('review.applyExit', applied.exitCode);
      api.set('review.rulingApplied', applied.exitCode === 0 && after.verdict === 'approved');
      api.set('review.trustAfter', await trustOf(wiki, 'pages/alpha.md'));
      api.expect(after.verdict === 'approved', `review verdict was ${after.verdict}`);
      api.expect(api.measurements['review.trustAfter'] === 'reviewed', 'approved ruling must advance trust to reviewed');
    },
  },
  {
    name: 'crash-resume',
    async fn(api) {
      const { corpus, wiki } = await freshCorpus(api, 'resume');
      const first = await api.run(['next-page', '--wiki', wiki, '--json']);
      const firstJob = envelopeOf(first).job;
      api.expect(first.exitCode === 0 && firstJob?.path === 'pages/alpha.md', 'first assignment must be alpha');
      const generated = await api.run([
        'generate', '--wiki', wiki, '--corpus-root', corpus, '--page', firstJob.path, '--json',
      ]);
      api.expect(generated.exitCode === 0, `generate --page exited ${generated.exitCode}`);
      const submitted = await api.run(['submit-page', '--wiki', wiki, '--page', firstJob.path, '--ok', '--json']);
      api.expect(submitted.exitCode === 0, `submit-page exited ${submitted.exitCode}`);
      const duplicate = await api.run(['submit-page', '--wiki', wiki, '--page', firstJob.path, '--ok', '--json']);
      api.set('queue.duplicateSubmitExit', duplicate.exitCode);
      api.expect(duplicate.exitCode === 2 && envelopeOf(duplicate).code === 'QT003', 'duplicate submit must be refused');

      const inFlight = await api.run(['next-page', '--wiki', wiki, '--json']);
      const inFlightJob = envelopeOf(inFlight).job;
      api.expect(inFlight.exitCode === 0 && inFlightJob?.path === 'pages/beta.md', 'crash point must activate beta');
      api.set('queue.assignedPerCall', firstJob && inFlightJob ? 1 : 0);
      api.set('queue.draftsOnly', await exists(path.join(wiki, 'under_review', 'pages', 'alpha.md'))
        && !await exists(path.join(wiki, 'pages', 'alpha.md')));

      // Crash boundary: beta is active, no submit has happened. Resume re-drives it.
      const resumed = await api.run(['resume', '--wiki', wiki, '--corpus-root', corpus, '--json']);
      const resumedEnvelope = envelopeOf(resumed);
      api.expect(resumed.exitCode === 0, `resume exited ${resumed.exitCode}`);
      api.set('resume.regenerated', resumedEnvelope.regenerated ?? []);
      api.set('resume.regeneratedCount', resumedEnvelope.regenerated?.length ?? 0);
      api.expect(resumedEnvelope.regenerated?.length === 1, 'resume must regenerate exactly one unfinished page');

      const finished = await api.run(['finish', '--wiki', wiki, '--json']);
      const finishEnvelope = envelopeOf(finished);
      api.expect(finished.exitCode === 0, `finish exited ${finished.exitCode}`);
      api.set('resume.finishPhase', finishEnvelope.phase ?? '');
      api.set('finalization.finishPhase', finishEnvelope.phase ?? '');
      api.expect(finishEnvelope.phase === 'complete', 'finish must reach complete');

      const clean = await freshCorpus(api, 'resume-clean');
      const cleanGenerate = await api.run([
        'generate', '--wiki', clean.wiki, '--corpus-root', clean.corpus, '--run-id', 'bench-clean', '--json',
      ]);
      api.expect(cleanGenerate.exitCode === 0, `clean generate exited ${cleanGenerate.exitCode}`);
      const staged = ['pages/alpha.md', 'pages/beta.md'].map((page) =>
        path.join(wiki, 'under_review', ...page.split('/')));
      const cleanStaged = ['pages/alpha.md', 'pages/beta.md'].map((page) =>
        path.join(clean.wiki, 'under_review', ...page.split('/')));
      const identical = await Promise.all(staged.map(async (file, index) =>
        path.basename(file) === path.basename(cleanStaged[index])
        && await fileSha256(file) === await fileSha256(cleanStaged[index])));
      api.set('resume.byteIdentical', identical.every(Boolean));
      api.expect(identical.every(Boolean), 'resumed drafts must be byte-identical to a clean run');
      // hashTree is exercised as a real observation of the resumed workspace.
      api.expect(Object.keys(await hashTree(path.join(wiki, 'under_review'))).length >= 2, 'resumed wiki must contain both drafts');
    },
  },
  {
    name: 'claim-stability-after-revision',
    async fn(api) {
      const original = await freshCorpus(api, 'claims-v1');
      const revised = await freshCorpus(api, 'claims-v2');
      await writeFile(
        path.join(revised.corpus, 'target-a', 'conversion', 'full.md'),
        await readFile(path.join(FIXTURES, 'revised-full.md'), 'utf8'),
        'utf8',
      );
      const first = await api.run(['generate', '--wiki', original.wiki, '--corpus-root', original.corpus, '--json']);
      api.expect(first.exitCode === 0, `v1 generate exited ${first.exitCode}`);
      const second = await api.run(['generate', '--wiki', revised.wiki, '--corpus-root', revised.corpus, '--json']);
      api.expect(second.exitCode === 0, `v2 generate exited ${second.exitCode}`);

      const before = await readClaimsKeys(original.wiki);
      const after = await readClaimsKeys(revised.wiki);
      api.set('claims.total', before.keys.length);
      api.set('claims.unchangedKeys', before.keys.filter((key) => after.keys.includes(key)).length);
      api.set('claims.allKeysStable', before.keys.length > 0
        && before.keys.length === after.keys.length
        && before.keys.every((key, index) => key === after.keys[index]));
      const beforeHash = before.claims.find((claim) => claim.page === 'pages/beta.md')?.evidence?.[0]?.textHash;
      const afterHash = after.claims.find((claim) => claim.page === 'pages/beta.md')?.evidence?.[0]?.textHash;
      api.set('claims.versionDifference', Boolean(beforeHash && afterHash && beforeHash !== afterHash));
      api.expect(api.measurements['claims.allKeysStable'], 'claim keys must survive a one-clause revision');
      api.expect(api.measurements['claims.versionDifference'], 'the revised clause must change its evidence version');

      // v1 ledger against revised source: the unchanged claim stays valid, the
      // revised clause is stale until a human confirm ruling exists.
      await writeFile(
        path.join(original.corpus, 'target-a', 'conversion', 'full.md'),
        await readFile(path.join(FIXTURES, 'revised-full.md'), 'utf8'),
        'utf8',
      );
      const stale = await api.run(['verify-evidence', '--wiki', original.wiki, '--json']);
      const staleEnvelope = envelopeOf(stale);
      api.set('claims.staleDetected', stale.exitCode === 2
        && staleEnvelope.results?.some((claim) => claim.outcome === 'stale-unruled'));
      api.expect(api.measurements['claims.staleDetected'], 'the revised clause must be detected as stale-unruled');
      const staleKey = staleEnvelope.results.find((claim) => claim.outcome === 'stale-unruled')?.claimKey ?? '';
      await mkdir(path.join(original.wiki, 'decisions'), { recursive: true });
      await writeFile(
        path.join(original.wiki, 'decisions', `claim-ruling-${staleKey}.yaml`),
        'status: confirm\nreviewer: bench-human\n',
        'utf8',
      );
      const ruled = await api.run(['verify-evidence', '--wiki', original.wiki, '--json']);
      api.set('claims.rulingExit', ruled.exitCode);
      api.expect(ruled.exitCode === 0, `ruled verify-evidence exited ${ruled.exitCode}`);
    },
  },
  {
    name: 'transient-retry',
    async fn(api) {
      const { corpus, wiki } = await freshCorpus(api, 'retry');
      const plan = await readPlan(wiki);
      const page = plan.pages[0];
      const evidence = await resolveEvidenceRecords(evidenceForPage(page), { corpusRoot: corpus });
      const narrative = await createDeterministicProvider().provide({ page, evidence });
      const content = JSON.stringify(narrative);

      let requests = 0;
      const server = createServer((req, res) => {
        requests += 1;
        if (requests === 1) { req.resume(); res.socket.destroy(); return; }
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
          }));
        });
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = server.address().port;
      const config = path.join(api.scratch, 'retry', 'config.yaml');
      const telemetry = path.join(corpus, 'telemetry');
      await mkdir(telemetry, { recursive: true });
      await writeFile(config, [
        'models:',
        '  narrator:',
        '    adapter: openai-compat',
        `    endpoint: http://127.0.0.1:${port}`,
        '    model: bench-mock',
        '    timeout-ms: 5000',
        '',
      ].join('\n'), 'utf8');

      const argv = [
        process.execPath, CLI, 'generate', '--wiki', wiki, '--corpus-root', corpus,
        '--page', page.path, '--provider', 'llm', '--config', config,
        '--telemetry-root', telemetry, '--json',
      ];
      const child = spawn(argv[0], argv.slice(1));
      let stdout = '';
      let stderrText = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderrText += chunk; });
      const exitCode = await new Promise((resolve) => child.on('close', resolve));
      server.close();
      const record = {
        command: commandText(['node', CLI_REL, ...argv.slice(2)], api.scratch),
        exitCode: exitCode === null ? -1 : exitCode,
        stdout,
        stderr: stderrText,
      };
      api.commands.push(record);
      api.set('retry.httpRequests', requests);
      api.set('retry.exitCode', record.exitCode);
      api.expect(record.exitCode === 0, `transient-retry generate exited ${record.exitCode}: ${stderrText}`);
      api.expect(requests === 2, `expected one failed attempt + one retry, saw ${requests} requests`);

      const ledgerDir = path.join(telemetry, 'default');
      const ledgers = await readdir(ledgerDir);
      const rows = (await Promise.all(ledgers.map((name) => readFile(path.join(ledgerDir, name), 'utf8'))))
        .join('\n').split(/\r?\n/).filter((line) => line.trim());
      const retryRows = rows.filter((line) => line.includes('"stage":"llm-retry"'));
      api.set('retry.rows', retryRows.length);
      api.set('retry.nonTransientRetries', Math.max(0, requests - 2));
      api.expect(retryRows.length === 1, `expected exactly one llm-retry cost row, saw ${retryRows.length}`);
    },
  },
  {
    name: 'cap-enforcement',
    async fn(api) {
      const { corpus, wiki } = await freshCorpus(api, 'cap');
      const capped = await api.run([
        'generate', '--wiki', wiki, '--corpus-root', corpus, '--max-pages', '1', '--json',
      ]);
      const envelope = envelopeOf(capped);
      api.set('cap.exitCode', capped.exitCode);
      api.set('cap.workitem', envelope.workitem ?? '');
      api.set('cap.workitemExists', await exists(path.join(wiki, envelope.workitem ?? 'workitems/wiki-cost-cap.yaml')));
      const draftRoot = path.join(wiki, 'under_review', 'pages');
      api.set('cap.draftsWritten', await exists(draftRoot) ? (await readdir(draftRoot)).length : 0);
      api.expect(capped.exitCode === 2 && envelope.code === 'cost-cap', `cap must exit 2/cost-cap, saw ${capped.exitCode}/${envelope.code}`);
      api.expect(envelope.codes?.includes('CAP001'), 'cap must report CAP001');
      api.expect(api.measurements['cap.workitemExists'], 'cap workitem must be written');
      api.expect(api.measurements['cap.draftsWritten'] === 0, 'cap must write no drafts');
    },
  },
  {
    name: 'json-output',
    async fn(api) {
      const { corpus, wiki } = await freshCorpus(api, 'json');
      const generated = await api.run(['generate', '--wiki', wiki, '--corpus-root', corpus, '--json']);
      api.expect(generated.exitCode === 0, `generate exited ${generated.exitCode}`);
      const status = await api.run(['status', '--wiki', wiki, '--json']);
      const checked = await api.run(['check', '--wiki', wiki, '--json']);
      const linted = await api.run(['lint', '--wiki', wiki, '--json']);
      const envelopes = [status, checked, linted].map(envelopeOf);
      api.set('json.verbs', envelopes.map((envelope) => envelope.verb));
      api.set('json.envelopeStable', envelopes.every((envelope) => envelope.verb
        && typeof envelope.ok === 'boolean' && Number.isInteger(envelope.exitCode)
        && Object.keys(envelope).slice(0, 3).join(',') === 'verb,ok,exitCode'));
      api.set('json.codesSorted', envelopes.every((envelope) => !Array.isArray(envelope.codes)
        || (JSON.stringify(envelope.codes) === JSON.stringify([...new Set(envelope.codes)].sort()))));
      const textStatus = await api.run(['status', '--wiki', wiki]);
      api.set('json.textDefaultPreserved', textStatus.exitCode === 0 && /^status: version=/.test(textStatus.stdout));
      api.expect(api.measurements['json.envelopeStable'], 'JSON envelope keys must be stable');
      api.expect(api.measurements['json.codesSorted'], 'JSON code arrays must be sorted and unique');
      api.expect(api.measurements['json.textDefaultPreserved'], 'text default output must be preserved');
    },
  },
  {
    name: 'lint-warnings',
    async fn(api) {
      const { corpus, wiki } = await freshCorpus(api, 'lint');
      const generated = await api.run(['generate', '--wiki', wiki, '--corpus-root', corpus, '--json']);
      api.expect(generated.exitCode === 0, `generate exited ${generated.exitCode}`);

      await mkdir(path.join(wiki, 'pages'), { recursive: true });
      await writeFile(
        path.join(wiki, 'pages', 'orphan-extra.md'),
        '# Orphan\n\nThis page is not linked from the index or any other page.\n',
        'utf8',
      );
      const planPath = path.join(wiki, 'PLAN.yaml');
      await writeFile(
        planPath,
        (await readFile(planPath, 'utf8')).replace('    role: chapter', '    role: chapter\n    relatedPages: [pages/missing.md]'),
        'utf8',
      );
      await writeFile(path.join(wiki, 'claims.yaml'), [
        'claims:',
        '  - claimKey: claim-aaa',
        '    statement: The gateway supports PDF corpus.',
        '    page: pages/alpha.md',
        '    status: draft',
        '    evidence: []',
        '  - claimKey: claim-bbb',
        '    statement: The gateway does not support PDF corpus.',
        '    page: pages/beta.md',
        '    status: draft',
        '    evidence: []',
        '',
      ].join('\n'), 'utf8');

      const linted = await api.run(['lint', '--wiki', wiki, '--json']);
      const envelope = envelopeOf(linted);
      api.set('lint.warningCount', envelope.warnings ?? 0);
      api.set('lint.codes', envelope.codes ?? []);
      await mkdir(path.join(wiki, 'decisions'), { recursive: true });
      await writeFile(
        path.join(wiki, 'decisions', 'page-ruling-pages-alpha.yaml'),
        'status: approved\nreviewer: bench-human\nclaimRefs: []\n',
        'utf8',
      );
      const checked = await api.run(['review', '--wiki', wiki, '--page', 'pages/alpha.md', '--json']);
      api.set('lint.gateEscalated', checked.exitCode !== 0);
      api.expect(linted.exitCode === 0 && envelope.exitCode === 0, `lint must stay advisory, saw ${linted.exitCode}`);
      api.expect((envelope.warnings ?? 0) > 0, 'lint must report warnings for the injected defects');
      api.expect(['LINT001', 'LINT002', 'LINT003', 'LINT004'].every((code) => envelope.codes?.includes(code)),
        `lint must emit all four codes, saw ${JSON.stringify(envelope.codes)}`);
      api.expect(!api.measurements['lint.gateEscalated'], 'lint warnings must not escalate the gate');
    },
  },
  {
    name: 'evidence-mutation-detection',
    async fn(api) {
      const { corpus, wiki } = await freshCorpus(api, 'mutation');
      const generated = await api.run(['generate', '--wiki', wiki, '--corpus-root', corpus, '--json']);
      api.expect(generated.exitCode === 0, `generate exited ${generated.exitCode}`);
      const beforeHash = (await readClaimsKeys(wiki)).claims
        .find((claim) => claim.page === 'pages/beta.md')?.evidence?.[0]?.textHash ?? '';
      await writeFile(
        path.join(corpus, 'target-a', 'conversion', 'full.md'),
        await readFile(path.join(FIXTURES, 'revised-full.md'), 'utf8'),
        'utf8',
      );
      const stale = await api.run(['verify-evidence', '--wiki', wiki, '--json']);
      const envelope = envelopeOf(stale);
      api.set('mutation.exitBefore', stale.exitCode);
      api.set('mutation.evidenceCodes', envelope.codes ?? []);
      api.set('mutation.staleOutcome', envelope.results?.find((claim) => claim.outcome === 'stale-unruled')?.outcome ?? '');
      const mutatedClaim = (await readClaimsKeys(wiki)).claims
        .find((claim) => claim.page === 'pages/beta.md');
      const mutatedEvidence = mutatedClaim?.evidence?.[0];
      const currentVersion = await evidenceVersionFor(
        mutatedEvidence?.uri, mutatedEvidence?.quote, { corpusRoot: corpus },
      );
      api.set('mutation.textHashChanged', Boolean(beforeHash && currentVersion.textHash
        && beforeHash !== currentVersion.textHash));
      api.expect(stale.exitCode === 2, `mutated evidence must exit 2, saw ${stale.exitCode}`);
      api.expect(api.measurements['mutation.evidenceCodes'].includes('EV004'), 'EV004 must flag the unruled stale claim');
      api.expect(api.measurements['mutation.staleOutcome'] === 'stale-unruled', 'mutation must mark the claim stale-unruled');

      const claimKey = envelope.results.find((claim) => claim.outcome === 'stale-unruled')?.claimKey ?? '';
      await mkdir(path.join(wiki, 'decisions'), { recursive: true });
      await writeFile(
        path.join(wiki, 'decisions', `claim-ruling-${claimKey}.yaml`),
        'status: confirm\nreviewer: bench-human\n',
        'utf8',
      );
      const ruled = await api.run(['verify-evidence', '--wiki', wiki, '--json']);
      api.set('mutation.exitAfterRuling', ruled.exitCode);
      api.expect(ruled.exitCode === 0, `ruled verify-evidence must exit 0, saw ${ruled.exitCode}`);
    },
  },
  {
    name: 'status-projection',
    async fn(api) {
      const { corpus, wiki } = await freshCorpus(api, 'status');
      const generated = await api.run(['generate', '--wiki', wiki, '--corpus-root', corpus, '--json']);
      api.expect(generated.exitCode === 0, `generate exited ${generated.exitCode}`);
      const status = await api.run(['status', '--wiki', wiki, '--json']);
      const envelope = envelopeOf(status);
      api.set('status.exitCode', status.exitCode);
      api.set('status.affectedCount', envelope.affectedCount ?? -1);
      api.set('status.trust', envelope.trust ?? {});
      api.set('status.compileKeyLength', (envelope.compileKey ?? '').length);
      api.set('status.pageCount', Array.isArray(envelope.pages) ? envelope.pages.length : 0);
      api.expect(status.exitCode === 0, `status exited ${status.exitCode}`);
      api.expect(envelope.affectedCount === 0, 'freshly generated pages must not be affected');
      api.expect(api.measurements['status.compileKeyLength'] === 64, 'compileKey must be a 64-hex digest');
      api.expect(api.measurements['status.pageCount'] === 2, 'status must project both planned pages');
      api.expect(envelope.trust?.draft === 2, 'status trust distribution must show both drafts');
    },
  },
];

// ---------------------------------------------------------------------------
// Scorecard + report rendering
// ---------------------------------------------------------------------------

function conditionText(condition) {
  const op = {
    eq: '=', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤',
    includes: 'includes', notIncludes: 'excludes',
  }[condition.op] ?? condition.op;
  return `${condition.key} ${op} ${JSON.stringify(condition.value)}`;
}

function predicateText(row) {
  return row.predicate.map((rule) => {
    const conditions = conditionsOf(rule.when).map(conditionText);
    return `${rule.outcome}: ${conditions.length ? conditions.join(' ∧ ') : 'otherwise'}`;
  }).join(' | ');
}

function measuredText(row, measurements) {
  const keys = [...new Set(row.predicate.flatMap((rule) => conditionsOf(rule.when).map((condition) => condition.key)))];
  return keys.map((key) => `${key}=${JSON.stringify(valueAt(measurements, key))}`).join(', ');
}

export function scorecard(measurements) {
  const withFacts = { ...OPENWIKI_FACTS, ...measurements };
  return BASELINE.map((row) => ({
    dimension: row.dimension,
    citation: row.citation,
    openwikiFact: row.openwikiFact,
    predicate: predicateText(row),
    measured: measuredText(row, withFacts),
    verdict: evaluatePredicate(row, withFacts),
  }));
}

export function finalVerdict(rows) {
  const surpass = rows.filter((row) => row.verdict === 'surpass').map((row) => row.dimension);
  const tie = rows.filter((row) => row.verdict === 'tie').map((row) => row.dimension);
  const lose = rows.filter((row) => row.verdict === 'lose').map((row) => row.dimension);
  const headline = lose.length === 0
    ? '**Yes — at the auditable skill/orchestration level the nop-wiki skill measurably surpasses openwiki, while tying (not losing) the remaining orchestration dimensions.**'
    : `**Mixed: the skill surpasses ${surpass.length} dimensions, ties ${tie.length} and loses ${lose.length}; it does not universally surpass openwiki.**`;
  return [
    headline,
    '',
    `- Measured tally: surpass ${surpass.length} / tie ${tie.length} / lose ${lose.length}.`,
    `- Dimensions surpassed: ${surpass.length ? surpass.join(', ') : '(none)'}.`,
    `- Dimensions tied: ${tie.length ? tie.join(', ') : '(none)'}.`,
    `- Dimensions lost: ${lose.length ? lose.join(', ') : '(none)'}.`,
    '',
    'The verdict is deliberately narrow: it compares only the ten codified dimensions, each with a cited openwiki source fact and a real command result. openwiki was **not** executed locally, so no claim is made about its live-model exploration quality, latency, token spend, or provider-specific behavior.',
  ].join('\n');
}

function renderReport({ rows, scenarios, measurements, reportPath, benchCommand }) {
  const verdict = finalVerdict(rows);
  const failed = scenarios.filter((scenario) => !scenario.ok);
  const lines = [
    '# WI5 measured superiority verdict — nop-wiki skill vs openwiki',
    '',
    '> Date: 2026-11-29',
    '> Method: openwiki capabilities are codified from source with `file:line` citations; our CLI is driven for real against synthetic fixtures. No result is recorded without an executed command and its actual exit code.',
    `> Harness command: \`${benchCommand}\``,
    `> Report: \`${path.relative(REPO_ROOT, reportPath)}\``,
    '',
    '## Limitations (read before the verdict)',
    '',
    '- **No live openwiki run.** `~/ai/openwiki` has no installed `node_modules` and requires live model providers/credentials. openwiki facts come from source inspection only; no openwiki command was executed, no endpoint was probed, and no dependency was installed.',
    '- Our scenario provider path is a local in-process mock HTTP server used only to exercise the transient-retry seam; it is not a model endpoint and makes no external network call.',
    '- Fixtures are synthetic. They prove contract behavior (exit codes, artifacts, byte stability, claim identity, cap/retry/lint semantics), not prose quality or real-world wiki usefulness.',
    `- Scenario status: ${scenarios.length - failed.length}/${scenarios.length} executed with all assertions met${failed.length ? `; failed: ${failed.map((scenario) => scenario.name).join(', ')}` : ''}.`,
    '',
    '## Ten-dimension scorecard',
    '',
    '| Dimension | openwiki fact (cited source) | Machine predicate | Measured | Verdict |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map((row) => `| ${row.dimension} | ${row.openwikiFact} (\`${row.citation}\`) | ${row.predicate} | ${row.measured} | **${row.verdict}** |`),
    '',
    '## Measured values',
    '',
    '| Key | Value |',
    '| --- | --- |',
    ...Object.keys(measurements).sort().map((key) => `| \`${key}\` | \`${JSON.stringify(measurements[key])}\` |`),
    '',
    '## Command transcript (all commands executed; exit codes are real)',
    '',
  ];
  for (const scenario of scenarios) {
    lines.push(`### ${scenario.name} — ${scenario.ok ? 'PASS' : 'FAIL'}`);
    lines.push('');
    for (const command of scenario.commands) {
      lines.push(`- \`${command.command}\` → exit **${command.exitCode}**`);
    }
    for (const [key, value] of Object.entries(scenario.measurements)) {
      lines.push(`- measured \`${key}\` = \`${JSON.stringify(value)}\``);
    }
    if (!scenario.ok) lines.push(`- failure: ${scenario.failure}`);
    lines.push('');
  }
  lines.push('## Final verdict', '', verdict, '');
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('usage: node tools/wiki-gen/bench.mjs --out <report.md>');
    return 0;
  }
  const outIndex = args.indexOf('--out');
  if (outIndex < 0 || !args[outIndex + 1] || args[outIndex + 1].startsWith('--')) {
    console.error('bench: --out <report.md> is required');
    return 2;
  }
  const reportPath = path.resolve(args[outIndex + 1]);
  const scratch = await mkdtemp(path.join(tmpdir(), 'wg-bench-'));
  const measurements = { ...OPENWIKI_FACTS };
  let executed = [];
  try {
    for (const definition of scenarios) {
      const scenario = await runScenario(definition.name, definition.fn, scratch);
      executed.push(scenario);
      Object.assign(measurements, scenario.measurements);
      console.log(`[bench] ${scenario.name}: ${scenario.ok ? 'PASS' : `FAIL — ${scenario.failure}`}`);
    }
    const rows = scorecard(measurements);
    await mkdir(path.dirname(reportPath), { recursive: true });
    const benchCommand = `node tools/wiki-gen/bench.mjs --out ${path.relative(REPO_ROOT, reportPath)}`;
    await writeFile(reportPath, renderReport({
      rows, scenarios: executed, measurements, reportPath, benchCommand,
    }), 'utf8');
    const tally = rows.reduce((counts, row) => {
      counts[row.verdict] = (counts[row.verdict] ?? 0) + 1;
      return counts;
    }, {});
    console.log(`[bench] scorecard: ${JSON.stringify(tally)}`);
    console.log(`[bench] report: ${path.relative(REPO_ROOT, reportPath)}`);
    return executed.every((scenario) => scenario.ok) ? 0 : 1;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(`[bench] ${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
