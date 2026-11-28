// lib/evidence.mjs — independent PDF evidence adapter for the wiki generator.
// The byte contract and match ladder are pinned in
// docs/skills/common/evidence-matching.md. This file re-implements them locally:
// it must NOT import ingest or knowledge-query resolvers (no cross-package import).

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const URI_PREFIX = 'analyzed://';
const ANCHOR_OPEN = '<a id="pdf-page-';
const ANCHOR_CLOSE = '"></a>';
const ENCODED_TRAVERSAL = /%(?:2e|2f|5c)/i;
const HASH_64 = /^[0-9a-f]{64}$/i;
const FUZZY_THRESHOLD = 0.8;
const SHINGLE = 8;

export const RELOCATION_STATES = Object.freeze(['intact', 'moved', 'changed', 'missing', 'unverified']);
export const MATCH_MODES = Object.freeze(['exact', 'normalized', 'fuzzy', 'none']);

function invalid(message) {
  throw new Error(`invalid evidence URI: ${message}`);
}

/**
 * Parse `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>`. Percent-decode exactly
 * once, reject encoded traversal (before and after decoding), unsafe targets
 * (empty/absolute/backslash/`..`), non-positive pages and reversed ranges.
 */
export function parseEvidenceUri(uri) {
  const raw = typeof uri === 'string' ? uri : '';
  if (!raw) invalid('empty URI');
  if (ENCODED_TRAVERSAL.test(raw)) invalid('encoded traversal');

  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    invalid('malformed percent-encoding');
  }
  if (!decoded.startsWith(URI_PREFIX)) invalid('missing analyzed:// prefix');
  if (ENCODED_TRAVERSAL.test(decoded)) invalid('encoded traversal after decoding');

  const hashAt = decoded.indexOf('#');
  if (hashAt < 0) invalid('missing chars fragment');
  const pathPart = decoded.slice(0, hashAt);
  const fragment = decoded.slice(hashAt + 1);
  if (fragment.includes('#')) invalid('extra fragment');

  const rest = pathPart.slice(URI_PREFIX.length);
  const pageMatch = /^(.+)\/pdf-page-(\d+)$/.exec(rest);
  if (!pageMatch) invalid('missing pdf-page-N anchor');
  const target = pageMatch[1];
  const page = Number(pageMatch[2]);
  if (!Number.isSafeInteger(page) || page <= 0) invalid('non-positive page');

  const rangeMatch = /^chars=(\d+)-(\d+)$/.exec(fragment);
  if (!rangeMatch) invalid('malformed chars range');
  const start = Number(rangeMatch[1]);
  const end = Number(rangeMatch[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) invalid('non-integer chars range');
  if (start >= end) invalid('reversed or empty chars range');

  if (!target || path.isAbsolute(target) || target.startsWith('\\') || target.includes('\\')) {
    invalid('unsafe target');
  }
  const segments = target.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) {
    invalid('traversal segment in target');
  }
  return { target, page, start, end };
}

// The raw body is the substring immediately after the page's closing anchor and
// immediately before the next page-opening anchor (or EOF). Never trimmed.
function pageBody(markdown, page) {
  const anchor = `${ANCHOR_OPEN}${page}${ANCHOR_CLOSE}`;
  const anchorAt = markdown.indexOf(anchor);
  if (anchorAt < 0) return null;
  const bodyStart = anchorAt + anchor.length;
  const nextAnchor = markdown.indexOf(ANCHOR_OPEN, bodyStart);
  return nextAnchor < 0 ? markdown.slice(bodyStart) : markdown.slice(bodyStart, nextAnchor);
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Resolve an evidence URI against ONE corpus root. The target must stay strictly
 * inside the root; a missing file/anchor, out-of-range span or hash mismatch is an
 * explicit `unresolved` result. This function never guesses a neighboring page or
 * a different target.
 */
export function resolveEvidenceUri(uri, corpusRoot, options = {}) {
  let parsed;
  try {
    parsed = parseEvidenceUri(uri);
  } catch (error) {
    return { status: 'unresolved', reason: error.message };
  }

  const root = path.resolve(corpusRoot ?? '');
  const resolvedTarget = path.resolve(root, parsed.target);
  const inside = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolvedTarget === root || !resolvedTarget.startsWith(inside)) {
    return { status: 'unresolved', reason: 'target escapes corpus root' };
  }

  const fullPath = path.join(resolvedTarget, 'conversion', 'full.md');
  let markdown;
  try {
    markdown = readFileSync(fullPath, 'utf8');
  } catch {
    return { status: 'unresolved', reason: `missing or unreadable full.md: ${fullPath}` };
  }

  const body = pageBody(markdown, parsed.page);
  if (body === null) {
    return { status: 'unresolved', reason: `missing anchor: pdf-page-${parsed.page}` };
  }
  if (parsed.start >= body.length || parsed.end > body.length) {
    return { status: 'unresolved', reason: 'character range out of bounds' };
  }

  const expected = options.textHash;
  if (expected !== undefined && (typeof expected !== 'string' || !HASH_64.test(expected))) {
    return { status: 'unresolved', reason: 'malformed textHash: expected full 64-hex sha256' };
  }
  const textHash = sha256Hex(body);
  if (expected !== undefined && expected.toLowerCase() !== textHash) {
    return { status: 'unresolved', reason: 'textHash mismatch' };
  }

  return {
    status: 'resolved',
    text: body.slice(parsed.start, parsed.end),
    target: parsed.target,
    page: parsed.page,
    start: parsed.start,
    end: parsed.end,
    textHash,
    verified: expected !== undefined,
  };
}

function normalizeForMatch(text) {
  // Strip non-whitespace control characters, fold whitespace, lowercase.
  // Tab/newline/carriage-return remain whitespace and are folded below.
  return String(text ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function fuzzyRatio(needle, haystack) {
  if (needle.length < SHINGLE) return haystack.includes(needle) ? 1 : 0;
  if (!haystack) return 0;
  const grams = new Set();
  for (let i = 0; i + SHINGLE <= haystack.length; i += 1) grams.add(haystack.slice(i, i + SHINGLE));
  let hit = 0;
  let total = 0;
  for (let i = 0; i + SHINGLE <= needle.length; i += 1) {
    total += 1;
    if (grams.has(needle.slice(i, i + SHINGLE))) hit += 1;
  }
  return total ? hit / total : 0;
}

/**
 * Shared ladder: exact -> normalized -> fuzzy(8-gram, 0.8) -> number guard.
 * Returns one of `exact | normalized | fuzzy | none` with the computed ratio.
 */
export function matchEvidence(quote, evidenceText) {
  const rawQuote = String(quote ?? '').trim();
  const rawText = String(evidenceText ?? '');
  if (!rawQuote) return { mode: 'none', ratio: 0 };
  if (rawText.includes(rawQuote)) return { mode: 'exact', ratio: 1 };

  const nq = normalizeForMatch(rawQuote);
  const nt = normalizeForMatch(rawText);
  if (nq && nt.includes(nq)) return { mode: 'normalized', ratio: 1 };

  const ratio = fuzzyRatio(nq, nt);
  if (ratio < FUZZY_THRESHOLD) return { mode: 'none', ratio };
  // Fuzzy leniency must never forgive a changed number: every numeric token in
  // the quote must appear in the evidence text with digit boundaries.
  for (const num of nq.match(/\d+(?:\.\d+)?/g) ?? []) {
    const escaped = num.replace(/\./g, '\\.');
    if (!new RegExp(`(?<![\\d.])${escaped}(?![\\d])`).test(nt)) return { mode: 'none', ratio };
  }
  return { mode: 'fuzzy', ratio };
}

// Enumerate every page body of one target's full.md for controlled relocation.
function allPageBodies(markdown) {
  const pages = [];
  let cursor = 0;
  while (true) {
    const at = markdown.indexOf(ANCHOR_OPEN, cursor);
    if (at < 0) break;
    const closeAt = markdown.indexOf(ANCHOR_CLOSE, at);
    if (closeAt < 0) break;
    const anchor = markdown.slice(at, closeAt + ANCHOR_CLOSE.length);
    const pageMatch = /^<a id="pdf-page-(\d+)"><\/a>$/.exec(anchor);
    const bodyStart = closeAt + ANCHOR_CLOSE.length;
    const nextAnchor = markdown.indexOf(ANCHOR_OPEN, bodyStart);
    const body = nextAnchor < 0 ? markdown.slice(bodyStart) : markdown.slice(bodyStart, nextAnchor);
    if (pageMatch) {
      pages.push({
        page: Number(pageMatch[1]),
        body,
        textHash: sha256Hex(body),
      });
    }
    cursor = bodyStart;
  }
  return pages;
}

/**
 * Scan the SAME target (never another target) for the quote. Used only to
 * classify a `moved` anchor; resolveEvidenceUri itself never guesses.
 */
export function locateQuote(uri, corpusRoot, quote) {
  let parsed;
  try {
    parsed = parseEvidenceUri(uri);
  } catch {
    return null;
  }
  const root = path.resolve(corpusRoot ?? '');
  const resolvedTarget = path.resolve(root, parsed.target);
  const inside = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolvedTarget === root || !resolvedTarget.startsWith(inside)) return null;
  let markdown;
  try {
    markdown = readFileSync(path.join(resolvedTarget, 'conversion', 'full.md'), 'utf8');
  } catch {
    return null;
  }

  let best = null;
  for (const candidate of allPageBodies(markdown)) {
    const match = matchEvidence(quote, candidate.body);
    if (match.mode === 'exact' || match.mode === 'normalized') {
      return { page: candidate.page, text: candidate.body, textHash: candidate.textHash, ...match };
    }
    if (match.mode === 'fuzzy' && (!best || match.ratio > best.ratio)) {
      best = { page: candidate.page, text: candidate.body, textHash: candidate.textHash, ...match };
    }
  }
  return best;
}

function relocationForReason(reason) {
  if (/missing|unreadable/i.test(reason)) return 'missing';
  if (/out of bounds|textHash mismatch/i.test(reason)) return 'changed';
  return 'unverified';
}

/**
 * Higher-level anchor verification used by the claims layer. Combines strict
 * resolution, the match ladder and controlled relocation into one deterministic
 * result carrying a relocation state.
 */
export function verifyEvidence(uri, corpusRoot, quote, options = {}) {
  const resolved = resolveEvidenceUri(uri, corpusRoot, options);
  if (resolved.status === 'unresolved') {
    return { ...resolved, relocation: relocationForReason(resolved.reason), mode: 'none', ratio: 0 };
  }
  const match = matchEvidence(quote, resolved.text);
  let relocation;
  let relocated = null;
  if (match.mode === 'exact' || match.mode === 'normalized') {
    relocation = resolved.verified ? 'intact' : 'unverified';
  } else {
    const found = locateQuote(uri, corpusRoot, quote);
    if (found && found.page !== resolved.page) {
      relocation = 'moved';
      relocated = { page: found.page, text: found.text, textHash: found.textHash, mode: found.mode, ratio: found.ratio };
    } else {
      relocation = 'changed';
    }
  }
  return { ...resolved, relocation, relocated, mode: match.mode, ratio: match.ratio };
}
