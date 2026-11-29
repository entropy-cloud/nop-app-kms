// lib/finish.mjs — G3 deterministic finish. Builds index.md from PLAN,
// rewrites internal TOCs, writes drafts under under_review/ only, projects
// located claims, and updates per-page completion records through the WI1
// atomic state writer. A cache hit additionally requires every previously
// written artifact to still exist; no source material is ever mutated.

import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { STATE_FILE, readPlan, readWikiState, writeWikiState } from './state.mjs';
import { parseYaml, stringifyYaml } from './yaml.mjs';
import { createDeterministicProvider, pageTitle } from './provider.mjs';
import { renderPage } from './render.mjs';
import { resolveEvidenceUri, verifyEvidence } from './evidence.mjs';
import { contentHashForRepoUri, resolveRepoEvidence } from './repo-evidence.mjs';
import { tokensFromChars } from './telemetry.mjs';

export const DRAFT_PREFIX = 'under_review';
export const INDEX_FILE = 'index.md';
export const CLAIMS_FILE = 'claims.yaml';
export const REWORK_DIR = 'workitems';

/** Cost caps are preflight-only: a breach writes an ordered workitem, never a draft. */
export const COST_CAP_FILE = path.join(REWORK_DIR, 'wiki-cost-cap.yaml');
export const COST_CAP_CODES = Object.freeze({ pages: 'CAP001', tokens: 'CAP002' });
/** Bounded G3 fan-out; the default stays strictly sequential and byte-identical. */
export const DEFAULT_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 8;
/** Deterministic preflight proxy for system/user prompt scaffolding per page. */
export const PREFLIGHT_FIXED_CHARS = 1024;

export function clampConcurrency(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_CONCURRENCY;
  return Math.min(MAX_CONCURRENCY, Math.max(DEFAULT_CONCURRENCY, Math.trunc(n)));
}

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

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** Whitespace-folded statement used for stable claim identity. */
export function normalizeStatement(statement) {
  return String(statement ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Stable, safe claim identity: the hash of the locked page path and the
 * normalized statement. Unchanged text keeps its key across regenerations;
 * index and slug position never enter the key.
 */
export function claimKeyFor(pagePath, statement) {
  return `claim-${sha256(`${String(pagePath ?? '')}\n${normalizeStatement(statement)}`).slice(0, 16)}`;
}

/**
 * Evidence version stamped on a generated claim. `textHash` is the full
 * analyzed page-body hash; `contentHash` is the full pinned repo file hash.
 * Both are the exact fields the claim verifier re-checks, so an evidence
 * change is detectable without changing a claim whose statement is unchanged.
 */
export async function evidenceVersionFor(uri, statement, { corpusRoot, repoRoot } = {}) {
  if (typeof uri !== 'string' || !uri) return {};
  if (uri.startsWith('analyzed://')) {
    const resolved = verifyEvidence(uri, corpusRoot, statement);
    return resolved.status === 'resolved' && /^[0-9a-f]{64}$/i.test(resolved.textHash ?? '')
      ? { textHash: resolved.textHash }
      : {};
  }
  if (uri.startsWith('repo://')) {
    const contentHash = contentHashForRepoUri(uri, repoRoot);
    return contentHash ? { contentHash } : {};
  }
  return {};
}

async function retainedStaleClaims(previous, freshClaims, { corpusRoot, repoRoot }) {
  const freshKeys = new Set(freshClaims.map((claim) => claim.claimKey));
  const freshByUri = new Map();
  for (const claim of freshClaims) {
    for (const entry of claim.evidence ?? []) {
      if (!freshByUri.has(entry.uri)) freshByUri.set(entry.uri, claim.claimKey);
    }
  }
  const retained = [];
  for (const claim of previous) {
    if (!claim || freshKeys.has(claim.claimKey)) continue;
    const evidence = Array.isArray(claim.evidence) ? claim.evidence : [];
    const versionDifferences = [];
    for (const entry of evidence) {
      const stored = entry?.textHash ?? entry?.contentHash;
      if (!stored) continue;
      const version = await evidenceVersionFor(entry.uri, entry.quote, { corpusRoot, repoRoot });
      const current = version.textHash ?? version.contentHash;
      if (current && current.toLowerCase() !== String(stored).toLowerCase()) {
        versionDifferences.push({
          uri: entry.uri,
          field: entry.textHash ? 'textHash' : 'contentHash',
          stored,
          current,
        });
      }
    }
    const supersededBy = evidence.map((entry) => freshByUri.get(entry.uri)).find(Boolean) ?? null;
    retained.push({
      ...claim,
      status: 'stale',
      versionDifferences,
      ...(supersededBy ? { supersededBy } : {}),
    });
  }
  return retained;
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
  const quickstart = plan?.quickstart;
  if (quickstart && typeof quickstart === 'object' && !Array.isArray(quickstart)) {
    lines.push('', '## Quickstart');
    for (const id of Object.keys(quickstart).sort()) {
      const pagePath = quickstart[id];
      const page = pages.find((candidate) => candidate.path === pagePath);
      lines.push(`- ${id}: [${pageTitle(page ?? { path: pagePath })}](${pagePath})`);
    }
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

/**
 * Deterministic preflight input-size proxy for one page: locked PLAN metadata,
 * resolved evidence text when available, and fixed prompt scaffolding. It is an
 * estimate, not a billed count — no model call happens before the cap decision.
 */
export function estimatePageInputChars(page, { corpusRoot, repoRoot } = {}) {
  const metadata = JSON.stringify({
    path: page?.path,
    title: page?.title,
    role: page?.role,
    input: page?.input,
    instructions: page?.instructions,
    relatedPages: page?.relatedPages,
    evidenceSurface: page?.evidenceSurface,
  });
  let evidenceChars = 0;
  for (const { uri } of evidenceForPage(page)) {
    if (uri.startsWith('analyzed://')) {
      const resolved = resolveEvidenceUri(uri, corpusRoot);
      if (resolved.status === 'resolved') evidenceChars += resolved.text.length;
    } else if (uri.startsWith('repo://')) {
      const resolved = resolveRepoEvidence(uri, repoRoot);
      if (resolved.status === 'resolved') evidenceChars += resolved.text.length;
    }
  }
  return metadata.length + evidenceChars + PREFLIGHT_FIXED_CHARS;
}

export function estimateGenerationTokens(pages, { corpusRoot, repoRoot } = {}) {
  return (Array.isArray(pages) ? pages : [])
    .reduce((sum, page) => sum + tokensFromChars(estimatePageInputChars(page, { corpusRoot, repoRoot })), 0);
}

/** Ordered, stable cap findings. A cap never changes gate severity or exit meaning. */
export function costCapFindings({ pages = [], maxPages, maxTokens, corpusRoot, repoRoot } = {}) {
  const findings = [];
  const count = (Array.isArray(pages) ? pages : []).length;
  if (Number.isFinite(maxPages) && count > maxPages) {
    findings.push({
      code: COST_CAP_CODES.pages,
      severity: 'error',
      page: '(wiki)',
      key: 'max-pages',
      limit: maxPages,
      observed: count,
      message: `page count ${count} exceeds --max-pages ${maxPages}`,
    });
  }
  if (Number.isFinite(maxTokens)) {
    const observed = estimateGenerationTokens(pages, { corpusRoot, repoRoot });
    if (observed > maxTokens) {
      findings.push({
        code: COST_CAP_CODES.tokens,
        severity: 'error',
        page: '(wiki)',
        key: 'max-tokens',
        limit: maxTokens,
        observed,
        message: `estimated input tokens ${observed} exceed --max-tokens ${maxTokens}`,
      });
    }
  }
  return findings.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

/** Atomic ordered workitem for preflight cap breaches; drafts stay untouched. */
export async function writeCostCapWorkitem(wikiDir, findings) {
  const file = path.join(wikiDir, COST_CAP_FILE);
  if (!findings.length) {
    await rm(file, { force: true });
    return file;
  }
  const ordered = findings.slice().sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
    .map(({ code, page, key, limit, observed, message }) => ({ code, page, key, limit, observed, message }));
  await atomicWrite(file, `${stringifyYaml({ cap: ordered })}\n`);
  return file;
}

/** Bounded worker pool: results land in input order regardless of completion order. */
export async function mapWithConcurrency(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(clampConcurrency(limit), Math.max(1, list.length)) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= list.length) return;
      results[index] = await worker(list[index], index);
    }
  });
  await Promise.all(runners);
  return results;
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

/**
 * A completed page is cache-eligible only when its recorded fingerprint still
 * matches the PLAN input. Artifact existence is checked separately per page,
 * so one deleted draft forces only that page to regenerate.
 */
export function pageCacheHit(page, previous) {
  if (!previous || previous.completedRunId === 'unknown') return false;
  if (typeof page.input === 'string' && page.input) {
    return previous.fingerprints?.[page.input] === page.fingerprint;
  }
  return Array.isArray(previous.inputs) && previous.inputs.length === 0;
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
 * Run the deterministic finish over a planned wiki. Cache decisions are made
 * per page: a completed page whose recorded fingerprint still matches the PLAN
 * and whose draft artifact still exists is skipped; every other page is
 * regenerated. `pages` narrows generation to the named locked page paths so a
 * host can drive one queued page at a time; index and claims remain projections
 * of the whole PLAN and never become a second progress ledger.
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
  pages,
  concurrency = DEFAULT_CONCURRENCY,
} = {}) {
  if (!wikiDir) throw new Error('runFinish: wikiDir is required');
  const activePlan = plan ?? await readPlan(wikiDir);
  const activeState = state ?? await readWikiState(wikiDir);
  if (!Array.isArray(activePlan.pages) || !Array.isArray(activeState.pages)) {
    throw new Error('runFinish: plan.pages and state.pages must be lists');
  }

  let targetPages = activePlan.pages;
  if (pages !== undefined) {
    if (!Array.isArray(pages) || pages.some((page) => typeof page !== 'string')) {
      throw new Error('runFinish: pages must be a list of locked page paths');
    }
    const requested = new Set(pages);
    targetPages = activePlan.pages.filter((page) => requested.has(page.path));
    if (!targetPages.length) throw new Error('runFinish: no planned page matches the requested pages');
  }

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

  const existingClaimsDoc = await readClaimsFile(wikiDir);
  const existingClaims = Array.isArray(existingClaimsDoc)
    ? existingClaimsDoc
    : (Array.isArray(existingClaimsDoc?.claims) ? existingClaimsDoc.claims : []);
  const claimsByPage = new Map();
  for (const claim of existingClaims) {
    if (!claim || typeof claim.page !== 'string') continue;
    if (!claimsByPage.has(claim.page)) claimsByPage.set(claim.page, []);
    claimsByPage.get(claim.page).push(claim);
  }

  const previousByPath = new Map(activeState.pages.map((record) => [record?.path, record]));
  const updatedByPath = new Map();
  const artifacts = {};
  const refusals = [];
  const cachedPages = [];
  const regeneratedPages = [];

  // Generation is the only fanned-out slice. It performs no writes: every
  // artifact, claim, refusal and state record is applied below in input order,
  // so any bounded concurrency converges byte-for-byte with a sequential run.
  const prepared = await mapWithConcurrency(targetPages, concurrency, async (page) => {
    const previous = previousByPath.get(page.path);
    const target = draftPath(wikiDir, page.path);
    const pageCache = pageCacheHit(page, previous) && await exists(target);
    if (pageCache) {
      return { page, cached: true, markdown: await readFile(target, 'utf8'), refusals: [], claims: [] };
    }
    const rendered = await renderPage({
      planPage: page,
      provider: countedProvider,
      evidence: evidenceForPage(page),
      corpusRoot,
      repoRoot,
      title: pageTitle(page),
    });
    const freshClaims = [];
    for (const claim of rendered.claims) {
      freshClaims.push({
        claimKey: claimKeyFor(page.path, claim.quote),
        statement: claim.quote,
        page: claim.page,
        status: 'draft',
        evidence: [{
          uri: claim.uri,
          quote: claim.quote,
          ...await evidenceVersionFor(claim.uri, claim.quote, { corpusRoot, repoRoot }),
        }],
      });
    }
    const staleClaims = await retainedStaleClaims(
      claimsByPage.get(page.path) ?? [],
      freshClaims,
      { corpusRoot, repoRoot },
    );
    return {
      page,
      cached: false,
      markdown: rendered.markdown,
      refusals: rendered.refusals.map((refusal) => ({ page: page.path, ...refusal })),
      claims: [...freshClaims, ...staleClaims],
    };
  });

  for (const entry of prepared) {
    const { page } = entry;
    const previous = previousByPath.get(page.path);
    if (entry.cached) cachedPages.push(page.path);
    else {
      refusals.push(...entry.refusals);
      claimsByPage.set(page.path, entry.claims);
      regeneratedPages.push(page.path);
    }
    const markdown = rewriteToc(entry.markdown);
    await atomicWrite(draftPath(wikiDir, page.path), markdown);
    artifacts[page.path] = markdown;

    const versionChanged = !entry.cached
      || previous?.completedBy !== completedBy
      || previous?.completedRunId !== runId
      || previous?.trust !== 'draft';
    updatedByPath.set(page.path, {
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

  const cacheHit = activePlan.pages.length > 0 && activePlan.pages.every((page) => cachedPages.includes(page.path));
  const claimsPath = path.join(wikiDir, CLAIMS_FILE);
  let claimsDoc;
  if (cacheHit && await exists(claimsPath)) {
    // Full cache hit: preserve the exact committed claims bytes.
    const claimsText = await readFile(claimsPath, 'utf8');
    await atomicWrite(claimsPath, claimsText);
    claimsDoc = parseYaml(claimsText) ?? { claims: [] };
  } else {
    claimsDoc = {
      claims: activePlan.pages.flatMap((page) => claimsByPage.get(page.path) ?? []),
    };
    await atomicWrite(claimsPath, `${stringifyYaml(claimsDoc)}\n`);
  }

  const nextPages = activePlan.pages.map((page) => (
    updatedByPath.get(page.path) ?? previousByPath.get(page.path) ?? { path: page.path }
  ));
  const nextState = { ...activeState, pages: nextPages };
  await writeWikiState(wikiDir, nextState);

  return {
    artifacts,
    index,
    claims: Array.isArray(claimsDoc?.claims) ? claimsDoc.claims : [],
    state: nextState,
    cacheHit,
    providerCalls,
    refusals,
    cachedPages,
    regeneratedPages,
  };
}
