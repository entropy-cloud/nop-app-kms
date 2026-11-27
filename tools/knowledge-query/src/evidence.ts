// src/evidence.ts — library-scoped evidence URI resolver (design §4). The cross-package
// byte contract is pinned in docs/skills/common/evidence-matching.md; ingest implements it
// independently, so this file must not be imported across package boundaries.
//
// `body` is the RAW substring of <target>/conversion/full.md immediately after the closing
// `</a>` of `<a id="pdf-page-N"></a>` and immediately before the next `<a id="pdf-page-`
// (or EOF). No trimming, no anchor tag. `chars=a-b` are 0-indexed offsets into that body
// (a inclusive, b exclusive); `textHash` is the full 64-hex sha256 of the body's UTF-8 bytes.
// On any failure the resolver reports `unresolved` — it never guesses a neighboring page,
// another target, or a location outside the supplied corpusRoot.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { matchQuote, type MatchMode } from './deepsearch/verify.ts';

export interface EvidenceUri {
  target: string;
  page: number;
  start: number;
  end: number;
}

export interface ResolvedEvidence extends EvidenceUri {
  status: 'resolved';
  text: string;
  /** full 64-hex sha256 of the UTF-8 bytes of the WHOLE body (not just [start,end)) */
  textHash: string;
  /** true only when the caller supplied a textHash and it matched */
  verified: boolean;
}

export interface UnresolvedEvidence {
  status: 'unresolved';
  reason: string;
}

export type EvidenceResolution = ResolvedEvidence | UnresolvedEvidence;

const URI_PREFIX = 'analyzed://';
const ANCHOR_OPEN = '<a id="pdf-page-';
// Case-insensitive encoded traversal forms: reject the raw URI and, after decoding once,
// any residual forms (double-encoded input must not become a second decode).
const ENCODED_TRAVERSAL = /%(?:2e|2f|5c)/i;

function invalid(message: string): never {
  throw new Error(`invalid evidence URI: ${message}`);
}

/**
 * Parse `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>`. Percent-decodes exactly once,
 * then rejects unsafe targets (empty, absolute, `..`, encoded traversal), non-positive
 * pages, and reversed/zero-length ranges.
 */
export function parseEvidenceUri(uri: string): EvidenceUri {
  const raw = typeof uri === 'string' ? uri : '';
  if (!raw) invalid('empty URI');
  if (ENCODED_TRAVERSAL.test(raw)) invalid('encoded traversal');

  let decoded: string;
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
  if (target.split('/').some((segment) => segment === '..')) invalid('traversal segment in target');

  return { target, page, start, end };
}

/**
 * Resolve an evidence URI against ONE corpus root. `corpusRoot` is made absolute with
 * path.resolve; a target whose resolved path is not strictly inside `corpusRoot + path.sep`
 * is rejected (defense in depth: the caller passes the selected library's storage.location).
 */
export function resolveEvidenceUri(
  uri: string,
  corpusRoot: string,
  options: { textHash?: string } = {},
): EvidenceResolution {
  let parsed: EvidenceUri;
  try {
    parsed = parseEvidenceUri(uri);
  } catch (error) {
    return { status: 'unresolved', reason: (error as Error).message };
  }

  const root = path.resolve(corpusRoot);
  const resolvedTarget = path.resolve(root, parsed.target);
  const inside = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolvedTarget === root || !resolvedTarget.startsWith(inside)) {
    return { status: 'unresolved', reason: 'target escapes corpus root' };
  }

  const fullPath = path.join(resolvedTarget, 'conversion', 'full.md');
  let markdown: string;
  try {
    markdown = readFileSync(fullPath, 'utf8');
  } catch {
    return { status: 'unresolved', reason: `missing or unreadable full.md: ${fullPath}` };
  }

  const anchor = `${ANCHOR_OPEN}${parsed.page}"></a>`;
  const anchorAt = markdown.indexOf(anchor);
  if (anchorAt < 0) {
    return { status: 'unresolved', reason: `missing anchor: pdf-page-${parsed.page}` };
  }
  const bodyStart = anchorAt + anchor.length;
  const nextAnchor = markdown.indexOf(ANCHOR_OPEN, bodyStart);
  const body = nextAnchor < 0 ? markdown.slice(bodyStart) : markdown.slice(bodyStart, nextAnchor);

  if (parsed.start >= body.length || parsed.end > body.length) {
    return { status: 'unresolved', reason: 'character range out of bounds' };
  }
  const text = body.slice(parsed.start, parsed.end);
  const textHash = createHash('sha256').update(body, 'utf8').digest('hex'); // 64 lowercase hex

  const expected = options.textHash;
  if (expected !== undefined) {
    if (expected.toLowerCase() !== textHash) {
      return { status: 'unresolved', reason: 'textHash mismatch' };
    }
  }

  return {
    status: 'resolved',
    text,
    target: parsed.target,
    page: parsed.page,
    start: parsed.start,
    end: parsed.end,
    textHash,
    verified: expected !== undefined,
  };
}

/** The shared exact -> normalized -> fuzzy(0.8) + number-guard ladder, one implementation. */
export function matchEvidence(quote: string, evidenceText: string): { mode: MatchMode; ratio: number } {
  return matchQuote(quote, evidenceText);
}
