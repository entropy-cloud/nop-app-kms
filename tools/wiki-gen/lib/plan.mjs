// lib/plan.mjs — turn a deterministic scan into a schema-valid PLAN contract
// and an initial wiki-state. Pure transformation plus byte-stable writes; the
// source root is read only through the scan object and is never touched here.

import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ARTIFACT_VERSION, ROLES, assertValidPlan, isLockedPagePath } from './schema.mjs';
import {
  PLAN_FILE,
  createPageRecord,
  emptyWikiState,
  expectedCompileKey,
} from './state.mjs';
import { stringifyYaml } from './yaml.mjs';
import { serializeScan } from './scan.mjs';
import { taxonomyFingerprint, taxonomyPages } from './taxonomy.mjs';

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function defaultSurface(shape) {
  return shape === 'corpus' ? 'pdf-corpus' : 'git-repo';
}

/**
 * Deterministic source kernel: a hash of the canonical scan inputs (paths,
 * surfaces, fingerprints and declared coverage gaps). No timestamps, no
 * absolute paths, no model state.
 */
export function sourceKernelForScan(scan) {
  if (!scan || typeof scan !== 'object' || !Array.isArray(scan.entries)) {
    throw new Error('sourceKernelForScan: scan.entries must be a list');
  }
  const basis = {
    version: scan.version,
    shape: scan.shape,
    sourceKind: scan.sourceKind,
    entries: scan.entries.map((entry) => ({
      path: entry?.path,
      evidenceSurface: entry?.evidenceSurface,
      fingerprint: entry?.fingerprint,
    })),
    evidenceSurfaces: scan.evidenceSurfaces ?? [],
    gaps: scan.gaps ?? [],
  };
  return sha256(serializeScan(basis));
}

function pagePathFor(entry, index) {
  const base = String(entry.id ?? entry.path ?? index + 1)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || `page-${index + 1}`;
  return `pages/${base}.md`;
}

function uniquePagePath(entry, index, used) {
  const candidate = pagePathFor(entry, index);
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  const stem = candidate.slice(0, -'.md'.length);
  let suffix = 2;
  while (used.has(`${stem}-${suffix}.md`)) suffix += 1;
  const resolved = `${stem}-${suffix}.md`;
  used.add(resolved);
  return resolved;
}

function normalizeGaps(scan) {
  const gaps = scan.gaps ?? [];
  if (!Array.isArray(gaps)) throw new Error('buildPlan: scan.gaps must be a list');
  return gaps.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`buildPlan: coverageGaps[${index}] must be a mapping`);
    }
    if (entry.kind !== 'skipped' && entry.kind !== 'truncated') {
      throw new Error(`buildPlan: coverageGaps[${index}].kind must be skipped|truncated`);
    }
    if (typeof entry.path !== 'string' || !entry.path.trim()) {
      throw new Error(`buildPlan: coverageGaps[${index}].path is required`);
    }
    return {
      kind: entry.kind,
      path: entry.path,
      reason: typeof entry.reason === 'string' && entry.reason.trim() ? entry.reason.trim() : 'unspecified',
    };
  }).sort((a, b) => compareText(a.path, b.path) || compareText(a.kind, b.kind) || compareText(a.reason, b.reason));
}

/**
 * Map scan entries to locked page paths, valid roles and evidence surfaces.
 * `confirmed` must be the literal true — an unconfirmed shape is refused before
 * any artifact is produced. Every scan gap is carried into the PLAN.
 */
export function buildPlan(scan, shape, confirmed) {
  if (confirmed !== true) {
    throw new Error('buildPlan: shape must be confirmed explicitly (confirmed === true)');
  }
  if (shape !== 'corpus' && shape !== 'repo') {
    throw new Error(`buildPlan: unsupported shape ${String(shape)}`);
  }
  if (!scan || typeof scan !== 'object' || Array.isArray(scan) || !Array.isArray(scan.entries)) {
    throw new Error('buildPlan: scan.entries must be a list');
  }
  if (scan.shape !== shape) {
    throw new Error(`buildPlan: scan shape ${String(scan.shape)} does not match requested shape ${shape}`);
  }
  if (!scan.entries.length) {
    throw new Error('buildPlan: scan produced no entries; a schema-valid PLAN needs at least one page');
  }

  const used = new Set();
  const pages = scan.entries.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`buildPlan: entries[${index}] must be a mapping`);
    }
    const pagePath = uniquePagePath(entry, index, used);
    if (!isLockedPagePath(pagePath)) {
      throw new Error(`buildPlan: generated page path is not lockable: ${pagePath}`);
    }
    const role = ROLES.includes(entry.role) ? entry.role : shape === 'corpus' ? 'chapter' : 'module';
    const evidenceSurface = typeof entry.evidenceSurface === 'string' && entry.evidenceSurface.trim()
      ? entry.evidenceSurface.trim()
      : defaultSurface(shape);
    const input = typeof entry.path === 'string' && entry.path.trim() ? entry.path : '';
    if (!input) throw new Error(`buildPlan: entries[${index}].path is required`);
    const fingerprint = typeof entry.fingerprint === 'string' && entry.fingerprint.trim()
      ? entry.fingerprint.trim()
      : sha256(input);
    return { path: pagePath, role, evidenceSurface, input, fingerprint };
  });

  const plan = {
    version: ARTIFACT_VERSION,
    source: shape,
    sourceKind: scan.sourceKind ?? defaultSurface(shape),
    sourceKernel: sourceKernelForScan(scan),
    pageBudget: pages.length,
    coverageGaps: normalizeGaps(scan),
    pages,
  };
  assertValidPlan(plan);
  return plan;
}

/**
 * Semantic planner: a versioned taxonomy groups scan entries into subdomains
 * and chapters, attaching titles, roles, evidence surfaces, per-page
 * instructions, relatedPages and quickstart routing. Locked page paths are
 * derived from the SCAN entry (or an explicit taxonomy override), never from
 * chapter position, so regrouping cannot silently rename unrelated pages.
 */
export function buildTaxonomyPlan(scan, taxonomy, confirmed) {
  if (confirmed !== true) {
    throw new Error('buildTaxonomyPlan: shape must be confirmed explicitly (confirmed === true)');
  }
  if (!scan || typeof scan !== 'object' || Array.isArray(scan) || !Array.isArray(scan.entries)) {
    throw new Error('buildTaxonomyPlan: scan.entries must be a list');
  }
  const shape = scan.shape;
  if (shape !== 'corpus' && shape !== 'repo') {
    throw new Error(`buildTaxonomyPlan: unsupported shape ${String(shape)}`);
  }
  if (!scan.entries.length) {
    throw new Error('buildTaxonomyPlan: scan produced no entries; a schema-valid PLAN needs at least one page');
  }

  const configured = taxonomyPages(taxonomy);
  if (!configured.length) {
    // No usable taxonomy: deterministic one-entry-per-page fallback.
    return buildPlan(scan, shape, confirmed);
  }

  const entriesByPath = new Map(scan.entries.map((entry) => [entry?.path, entry]));
  const used = new Set();
  const skipped = [];
  const grouped = [];
  for (const [groupIndex, { page, subdomain, chapter }] of configured.entries()) {
    const entry = entriesByPath.get(page.path);
    if (!entry) {
      skipped.push({ kind: 'skipped', path: page.path, reason: 'subdomains.yaml path is absent from the scan' });
      continue;
    }
    let lockedPath;
    if (page.pagePath) {
      if (used.has(page.pagePath)) {
        throw new Error(`buildTaxonomyPlan: duplicate locked page path ${page.pagePath}`);
      }
      used.add(page.pagePath);
      lockedPath = page.pagePath;
    } else {
      lockedPath = uniquePagePath(entry, groupIndex, used);
    }
    if (!isLockedPagePath(lockedPath)) {
      throw new Error(`buildTaxonomyPlan: unsafe locked page path ${lockedPath}`);
    }
    const role = page.role ?? (ROLES.includes(entry.role) ? entry.role : shape === 'corpus' ? 'chapter' : 'module');
    const evidenceSurface = page.evidenceSurface
      ?? (typeof entry.evidenceSurface === 'string' && entry.evidenceSurface.trim()
        ? entry.evidenceSurface.trim()
        : defaultSurface(shape));
    grouped.push({
      sourcePath: page.path,
      page: {
        path: lockedPath,
        role,
        evidenceSurface,
        input: entry.path,
        fingerprint: typeof entry.fingerprint === 'string' && entry.fingerprint.trim()
          ? entry.fingerprint.trim()
          : sha256(entry.path),
        title: page.title,
        instructions: page.instructions ?? '',
        relatedPages: page.relatedPages,
        subdomain: subdomain.id,
        subdomainTitle: subdomain.title,
        chapter: chapter.title,
      },
      subdomain,
    });
  }

  if (!grouped.length) {
    // A taxonomy that matches nothing is not a plan; use the fallback and let
    // the scan's own gaps carry the coverage truth.
    return buildPlan(scan, shape, confirmed);
  }

  const lockedBySource = new Map(grouped.map((item) => [item.sourcePath, item.page.path]));
  const resolveRef = (value) => lockedBySource.get(value) ?? (isLockedPagePath(value) ? value : value);
  const pages = grouped.map(({ page }) => ({
    ...page,
    relatedPages: [...new Set(page.relatedPages.map(resolveRef))].sort(compareText),
  }));
  const seenSources = new Set(grouped.map((item) => item.sourcePath));
  for (const entry of scan.entries) {
    if (!seenSources.has(entry.path)) {
      skipped.push({ kind: 'skipped', path: entry.path, reason: 'ungrouped by subdomains.yaml' });
    }
  }

  const quickstart = {};
  for (const subdomain of taxonomy.subdomains ?? []) {
    const own = pages.filter((page) => page.subdomain === subdomain.id);
    if (!own.length) continue;
    const requested = subdomain.quickstart;
    let selected;
    if (requested) {
      selected = own.find((page) => page.path === requested)?.path
        ?? own.find((page) => page.input === requested)?.path
        ?? (isLockedPagePath(requested) ? requested : null);
      if (!selected) throw new Error(`buildTaxonomyPlan: quickstart ${requested} is not a page of subdomain ${subdomain.id}`);
    } else selected = own[0].path;
    quickstart[subdomain.id] = selected;
  }

  const gaps = normalizeGaps({ ...scan, gaps: [...(scan.gaps ?? []), ...skipped] });
  const plan = {
    version: ARTIFACT_VERSION,
    source: shape,
    sourceKind: scan.sourceKind ?? defaultSurface(shape),
    sourceKernel: sha256(`${sourceKernelForScan(scan)}\n${taxonomyFingerprint(taxonomy)}`),
    pageBudget: pages.length,
    coverageGaps: gaps,
    pages,
    quickstart,
    taxonomyFingerprint: taxonomyFingerprint(taxonomy),
  };
  assertValidPlan(plan);
  return plan;
}

/** Deterministic, atomic PLAN.yaml write (temp file + rename). */
export async function writePlan(dir, plan) {
  assertValidPlan(plan);
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, PLAN_FILE);
  const temp = path.join(dir, `.${PLAN_FILE}.tmp`);
  await writeFile(temp, `${stringifyYaml(plan)}\n`, 'utf8');
  await rename(temp, target);
  return plan;
}

/**
 * Initial wiki-state via the WI1 state writer: deterministic sourceKernel,
 * derived compileKey, and one draft page record per planned page.
 */
export function buildInitialState(scan, plan) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.pages)) {
    throw new Error('buildInitialState: plan.pages must be a list');
  }
  const sourceKernel = plan.sourceKernel ?? sourceKernelForScan(scan);
  const state = emptyWikiState(sourceKernel, expectedCompileKey(sourceKernel));
  state.pages = plan.pages.map((page) => createPageRecord({
    path: page.path,
    inputs: page.input ? [page.input] : [],
    fingerprints: page.input && page.fingerprint ? { [page.input]: page.fingerprint } : {},
    pageVersion: 1,
    completedBy: 'unknown',
    completedRunId: 'unknown',
    trust: 'draft',
  }));
  return state;
}
