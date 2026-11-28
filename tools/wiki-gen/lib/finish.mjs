// lib/finish.mjs — G3 deterministic finish. Builds index.md from PLAN,
// rewrites internal TOCs, writes drafts under under_review/ only, projects
// located claims, and updates per-page completion records through the WI1
// atomic state writer. A cache hit additionally requires every previously
// written artifact to still exist; no source material is ever mutated.

import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { STATE_FILE, readPlan, readWikiState, writeWikiState } from './state.mjs';
import { parseYaml, stringifyYaml } from './yaml.mjs';
import { createDeterministicProvider, pageTitle } from './provider.mjs';
import { renderPage } from './render.mjs';

export const DRAFT_PREFIX = 'under_review';
export const INDEX_FILE = 'index.md';
export const CLAIMS_FILE = 'claims.yaml';
export const REWORK_DIR = 'workitems';

export async function atomicWrite(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
  await writeFile(temp, text, 'utf8');
  await rename(temp, file);
}

export function draftPath(wikiDir, pagePath) {
  return path.join(wikiDir, DRAFT_PREFIX, ...String(pagePath).split('/'));
}

function slug(title) {
  return String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section';
}

function tocFor(headings) {
  return headings.length
    ? headings.map((heading) => `- [${heading}](#${slug(heading)})`).join('\n')
    : '- (none)';
}

/** Regenerate the trailing `## On this page` list from the actual headings. */
export function rewriteToc(markdown) {
  const text = String(markdown ?? '');
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => /^##\s+On this page\s*$/i.test(line));
  if (at < 0) return text;
  const headings = lines.slice(0, at)
    .filter((line) => /^##\s+/.test(line))
    .map((line) => line.replace(/^##\s+/, '').trim())
    .filter((heading) => !/^(Sources|On this page)$/i.test(heading));
  return `${[...lines.slice(0, at + 1), '', tocFor(headings)].join('\n').trimEnd()}\n`;
}

/** PLAN-derived index: plan order, derived titles, roles. No model writing. */
export function buildIndex(plan) {
  const pages = Array.isArray(plan?.pages) ? plan.pages : [];
  const lines = ['# Wiki index', '', `${pages.length} planned page(s).`, ''];
  for (const page of pages) {
    lines.push(`- [${pageTitle(page)}](${page.path}) — ${typeof page.role === 'string' ? page.role : 'topic'}`);
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

function isEvidenceUri(value) {
  return typeof value === 'string' && /^(analyzed|repo):\/\//.test(value);
}

/** Evidence surface of a planned page: an explicit URI input wins. */
export function evidenceForPage(page) {
  const input = typeof page?.input === 'string' ? page.input.trim() : '';
  if (isEvidenceUri(input)) return [{ uri: input }];
  if (input && page?.evidenceSurface === 'pdf-corpus') {
    return [{ uri: `analyzed://${input}/pdf-page-1#chars=0-1` }];
  }
  return [];
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function fingerprintMatches(plan, state) {
  if (!Array.isArray(state?.pages) || state.pages.length !== plan.pages.length) return false;
  return plan.pages.every((page) => {
    const record = state.pages.find((item) => item?.path === page.path);
    if (!record) return false;
    if (page.input) return record.fingerprints?.[page.input] === page.fingerprint;
    return Array.isArray(record.inputs) && record.inputs.length === 0;
  });
}

async function readClaimsFile(wikiDir) {
  try {
    return parseYaml(await readFile(path.join(wikiDir, CLAIMS_FILE), 'utf8')) ?? { claims: [] };
  } catch (error) {
    if (error.code === 'ENOENT') return { claims: [] };
    throw error;
  }
}

/**
 * Run the deterministic finish over a planned wiki. `cacheHit` means all
 * previously written artifacts still exist and the recorded inputs still match
 * the PLAN; in that case the provider is not invoked and page versions stay
 * byte-stable for the same run id.
 */
export async function runFinish({
  wikiDir,
  plan,
  state,
  corpusRoot,
  repoRoot,
  provider,
  runId = 'run-local',
  completedBy = 'wiki-gen',
} = {}) {
  if (!wikiDir) throw new Error('runFinish: wikiDir is required');
  const activePlan = plan ?? await readPlan(wikiDir);
  const activeState = state ?? await readWikiState(wikiDir);
  if (!Array.isArray(activePlan.pages) || !Array.isArray(activeState.pages)) {
    throw new Error('runFinish: plan.pages and state.pages must be lists');
  }

  const artifactPaths = [
    path.join(wikiDir, INDEX_FILE),
    path.join(wikiDir, CLAIMS_FILE),
    path.join(wikiDir, STATE_FILE),
    ...activePlan.pages.map((page) => draftPath(wikiDir, page.path)),
  ];
  const allExist = await (async () => {
    for (const file of artifactPaths) {
      if (!await exists(file)) return false;
    }
    return true;
  })();
  const cacheHit = allExist && fingerprintMatches(activePlan, activeState);

  const sourceProvider = provider ?? createDeterministicProvider();
  if (typeof sourceProvider.provide !== 'function') throw new TypeError('runFinish: provider.provide is required');
  let providerCalls = 0;
  const countedProvider = {
    id: sourceProvider.id ?? 'injected',
    async provide(args) {
      providerCalls += 1;
      return sourceProvider.provide(args);
    },
  };

  const artifacts = {};
  const claims = [];
  const refusals = [];
  const nextPages = [];

  for (const page of activePlan.pages) {
    const previous = activeState.pages.find((record) => record?.path === page.path);
    const target = draftPath(wikiDir, page.path);
    let markdown;
    let located = [];
    if (cacheHit) {
      markdown = await readFile(target, 'utf8');
    } else {
      const rendered = await renderPage({
        planPage: page,
        provider: countedProvider,
        evidence: evidenceForPage(page),
        corpusRoot,
        repoRoot,
        title: pageTitle(page),
      });
      markdown = rendered.markdown;
      located = rendered.claims;
      refusals.push(...rendered.refusals.map((refusal) => ({ page: page.path, ...refusal })));
      located.forEach((claim, index) => {
        claims.push({
          claimKey: `claim-${index + 1}-${slug(page.path)}`,
          statement: claim.quote,
          page: claim.page,
          status: 'draft',
          evidence: [{ uri: claim.uri, quote: claim.quote }],
        });
      });
    }
    markdown = rewriteToc(markdown);
    await atomicWrite(target, markdown);
    artifacts[page.path] = markdown;

    const versionChanged = !cacheHit
      || previous?.completedBy !== completedBy
      || previous?.completedRunId !== runId
      || previous?.trust !== 'draft';
    nextPages.push({
      ...(previous ?? {}),
      path: page.path,
      inputs: page.input ? [page.input] : [],
      fingerprints: page.input && page.fingerprint ? { [page.input]: page.fingerprint } : {},
      pageVersion: versionChanged ? (previous?.pageVersion ?? 0) + 1 : (previous?.pageVersion ?? 1),
      completedBy,
      completedRunId: runId,
      trust: 'draft',
    });
  }

  const index = buildIndex(activePlan);
  await atomicWrite(path.join(wikiDir, INDEX_FILE), index);
  const claimsDoc = cacheHit ? await readClaimsFile(wikiDir) : { claims };
  await atomicWrite(path.join(wikiDir, CLAIMS_FILE), `${stringifyYaml(claimsDoc)}\n`);

  const nextState = { ...activeState, pages: nextPages };
  await writeWikiState(wikiDir, nextState);

  return { artifacts, index, claims: claimsDoc.claims ?? [], state: nextState, cacheHit, providerCalls, refusals };
}
