// lib/review.mjs — page-level review authority (G4.5). Applies a human page
// ruling from decisions/page-ruling-<safe-key>.yaml and promotes a draft's
// trust to `reviewed` only when the ruling approves AND the draft gate is clean.
//
// Refusal is trust-read-only: no state write, no trust stamp, no implicit retry.
// The agent never authors a ruling; this module only reads one. Page keys are
// derived from locked page paths and re-validated, so no key can escape the
// decisions/ surface as a path.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DRAFT_PREFIX } from './finish.mjs';
import { runGate } from './gate.mjs';
import { isLockedPagePath } from './schema.mjs';
import { readWikiState, writeWikiState } from './state.mjs';
import { parseYaml } from './yaml.mjs';

export const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const RULING_STATUSES = new Set(['approved', 'rejected']);
const RULING_BASENAME = /^page-ruling-([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.yaml$/;

export const REVIEW_CODES = Object.freeze({
  unsafeKey: 'RV001',
  invalidRuling: 'RV002',
  unruled: 'RV003',
  rejected: 'RV004',
  dirtyGate: 'RV005',
  notDraft: 'RV006',
  unplanned: 'RV007',
  missingDraft: 'RV008',
});

/** Deterministic, non-escaping file key for a locked page path. */
export function pageRulingKey(pagePath) {
  if (!isLockedPagePath(pagePath)) return '';
  const key = String(pagePath)
    .replace(/\.md$/i, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return SAFE_KEY.test(key) ? key : '';
}

export function isSafeKey(key) {
  return typeof key === 'string' && SAFE_KEY.test(key);
}

function resolveRulingFile(wikiDir, key, rulingPath) {
  if (!key) return { unsafe: true, reason: 'unsafe page key refused without path escape' };
  if (rulingPath === undefined || rulingPath === null) {
    return { file: path.join(wikiDir, 'decisions', `page-ruling-${key}.yaml`), key };
  }
  if (typeof rulingPath !== 'string' || !rulingPath || /[\\]/.test(rulingPath)) {
    return { unsafe: true, reason: 'invalid ruling path refused without path escape' };
  }
  const file = path.isAbsolute(rulingPath)
    ? path.resolve(rulingPath)
    : path.resolve(wikiDir, rulingPath);
  const match = RULING_BASENAME.exec(path.basename(file));
  if (!match || match[1] !== key) {
    return { unsafe: true, reason: 'ruling must be decisions/page-ruling-<safe-key>.yaml for this page' };
  }
  if (!path.isAbsolute(rulingPath)) {
    const relative = path.relative(wikiDir, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return { unsafe: true, reason: 'ruling path escapes the wiki directory' };
    }
  }
  return { file, key };
}

async function readRuling(file) {
  let doc;
  try {
    doc = parseYaml(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { missing: true };
    throw error;
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { invalid: true };
  if (!RULING_STATUSES.has(doc.status)) return { invalid: true };
  if (typeof doc.reviewer !== 'string' || !doc.reviewer.trim()) return { invalid: true };
  const claimRefs = doc.claimRefs === undefined ? [] : doc.claimRefs;
  if (!Array.isArray(claimRefs) || claimRefs.some((ref) => typeof ref !== 'string' || !ref)) {
    return { invalid: true };
  }
  return { ruling: { status: doc.status, reviewer: doc.reviewer, claimRefs } };
}

/**
 * Apply a human ruling to one draft page.
 *
 * Returns `{ ok, page, key, verdict, code, reason, ruling, gate, findings,
 * changed, state }`. On every refusal `changed` is false and the wiki-state
 * trust values are untouched. `corpusRoot` defaults to two levels above the
 * wiki dir (artifact layout `<corpusRoot>/wiki/<target>/`).
 */
export async function reviewPage(wikiDir, pagePath, { rulingPath, corpusRoot, repoRoot } = {}) {
  if (!wikiDir) throw new Error('reviewPage: wikiDir is required');
  const root = path.resolve(wikiDir);
  const page = typeof pagePath === 'string' ? pagePath : '';
  const key = pageRulingKey(page);
  const state = await readWikiState(root);
  const base = {
    ok: false,
    page,
    key,
    verdict: null,
    code: null,
    reason: '',
    ruling: null,
    gate: null,
    findings: [],
    changed: false,
    state,
  };
  const refuse = (code, reason, extra = {}) => ({ ...base, code, reason, ...extra });

  if (!key) return refuse(REVIEW_CODES.unsafeKey, 'unsafe page key refused without path escape');

  const record = (Array.isArray(state.pages) ? state.pages : [])
    .find((item) => item?.path === page);
  if (!record) return refuse(REVIEW_CODES.unplanned, 'page has no wiki-state record');
  if (record.trust !== 'draft') {
    return refuse(REVIEW_CODES.notDraft, `page trust is ${record.trust}, expected draft`);
  }

  const resolved = resolveRulingFile(root, key, rulingPath);
  if (resolved.unsafe) return refuse(REVIEW_CODES.unsafeKey, resolved.reason);

  const loaded = await readRuling(resolved.file);
  if (loaded.missing) {
    return refuse(REVIEW_CODES.unruled, 'page ruling file is missing', { rulingPath: path.relative(root, resolved.file) });
  }
  if (loaded.invalid) {
    return refuse(REVIEW_CODES.invalidRuling, 'page ruling has invalid status, reviewer or claimRefs');
  }
  const ruling = loaded.ruling;

  if (ruling.status === 'rejected') {
    return refuse(REVIEW_CODES.rejected, 'human ruling rejected the draft', { ruling });
  }

  const effectiveCorpus = corpusRoot ? path.resolve(corpusRoot) : path.resolve(root, '..', '..');
  const gate = await runGate({
    wikiDir: root,
    corpusRoot: effectiveCorpus,
    repoRoot: repoRoot ? path.resolve(repoRoot) : undefined,
    pagePrefix: DRAFT_PREFIX,
  });
  const gateView = { exitCode: gate.exitCode, scope: gate.scope, findings: gate.findings };
  if (gate.exitCode !== 0) {
    return refuse(REVIEW_CODES.dirtyGate, 'draft gate is dirty; trust unchanged', {
      ruling, gate: gateView, findings: gate.findings,
    });
  }

  const nextState = {
    ...state,
    pages: state.pages.map((item) => (item?.path === page ? { ...item, trust: 'reviewed' } : item)),
  };
  await writeWikiState(root, nextState);
  return {
    ...base,
    ok: true,
    verdict: 'approved',
    ruling,
    gate: gateView,
    changed: true,
    state: nextState,
  };
}

/** Stable, single-surface text report for the CLI. JSON uses the raw result. */
export function formatReviewReport(result) {
  const lines = [];
  if (!result.ok) {
    lines.push(`[${result.code}] ${result.page || '(page)'}: ${result.reason}`);
  } else {
    lines.push(`review: ${result.page} trust=reviewed reviewer=${result.ruling.reviewer}`);
  }
  for (const finding of result.findings ?? []) {
    lines.push(`[${finding.severity}] ${finding.code} ${finding.page} ${finding.key}: ${finding.message}`);
  }
  return lines.join('\n');
}
