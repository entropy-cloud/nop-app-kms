// lib/repo-evidence.mjs — repository evidence adapter for the wiki generator.
// Parses and resolves `repo://<repo>@<commit>/<path>#Lx-Ly` inside a supplied
// repository root. Pure local I/O: no network, no model, no writes.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const URI_RE = /^repo:\/\/([^@#\s]+)@([0-9a-fA-F]+)\/([^#]+)#(L\d+(?:-L?\d+)?)$/;
const ENCODED_TRAVERSAL = /%(?:2e|2f|5c)/i;
const HASH_64 = /^[0-9a-f]{64}$/i;
export const REPO_DEGRADE_CODE = 'EV-REPO-DEGRADE';

function invalid(message) {
  throw new Error(`invalid repo evidence URI: ${message}`);
}

/** Parse `repo://<repo>@<commit>/<path>#Lx-Ly` (single-line `#Lx` is accepted). */
export function parseRepoEvidenceUri(uri) {
  const raw = typeof uri === 'string' ? uri : '';
  if (!raw) invalid('empty URI');
  if (ENCODED_TRAVERSAL.test(raw)) invalid('encoded traversal');

  const match = URI_RE.exec(raw);
  if (!match) invalid('expected repo://<repo>@<commit>/<path>#Lx-Ly');

  const [, repoRaw, commit, pathRaw, rangeRaw] = match;
  const repoSegments = repoRaw.split('/');
  if (repoSegments.some((segment) => segment === '' || segment === '.' || segment === '..') || repoRaw.includes('\\')) {
    invalid('unsafe repo name');
  }

  let filePath;
  try {
    filePath = decodeURIComponent(pathRaw);
  } catch {
    invalid('malformed percent-encoding in path');
  }
  if (ENCODED_TRAVERSAL.test(filePath)) invalid('encoded traversal after decoding');
  if (!filePath || path.posix.isAbsolute(filePath) || path.win32.isAbsolute(filePath) || filePath.includes('\\')) {
    invalid('unsafe path');
  }
  const segments = filePath.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    invalid('traversal segment in path');
  }

  const rangeMatch = /^L(\d+)(?:-L?(\d+))?$/.exec(rangeRaw);
  if (!rangeMatch) invalid('non-numeric line range');
  const start = Number(rangeMatch[1]);
  const end = rangeMatch[2] === undefined ? start : Number(rangeMatch[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    invalid('invalid line range');
  }
  return { repo: repoRaw, commit, path: filePath, start, end };
}

/**
 * Resolve the pinned file and line range inside ONE repository root. Confined by
 * path.resolve; a missing file or out-of-range line is an explicit `unresolved`
 * result. No network call and no guess about another commit or path.
 */
export function resolveRepoEvidence(uri, repoRoot, options = {}) {
  let parsed;
  try {
    parsed = parseRepoEvidenceUri(uri);
  } catch (error) {
    return { status: 'unresolved', reason: error.message, relocation: 'unverified' };
  }

  const root = path.resolve(repoRoot ?? '');
  const resolvedPath = path.resolve(root, ...parsed.path.split('/'));
  const inside = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolvedPath === root || !resolvedPath.startsWith(inside)) {
    return { status: 'unresolved', reason: 'path escapes repository root', relocation: 'unverified' };
  }

  let source;
  try {
    source = readFileSync(resolvedPath, 'utf8');
  } catch {
    return {
      status: 'unresolved',
      reason: `missing or unreadable file: ${parsed.path}`,
      relocation: 'missing',
    };
  }
  const lineCount = source.split(/\r?\n/).length;
  if (parsed.start > lineCount || parsed.end > lineCount) {
    return {
      status: 'unresolved',
      reason: `line range out of bounds (file has ${lineCount} lines)`,
      relocation: 'changed',
    };
  }

  const expected = options.contentHash;
  if (expected !== undefined) {
    if (typeof expected !== 'string' || !HASH_64.test(expected)) {
      return { status: 'unresolved', reason: 'malformed contentHash: expected full 64-hex sha256', relocation: 'unverified' };
    }
    const contentHash = createHash('sha256').update(source, 'utf8').digest('hex');
    if (expected.toLowerCase() !== contentHash) {
      return { status: 'unresolved', reason: 'contentHash mismatch', relocation: 'changed' };
    }
  }

  const lines = source.split(/\r?\n/);
  return {
    status: 'resolved',
    ...parsed,
    text: lines.slice(parsed.start - 1, parsed.end).join('\n'),
    lineCount,
    relocation: 'intact',
  };
}

/**
 * Full-file content version of a repo anchor, confined exactly like
 * `resolveRepoEvidence`. Returns null when the URI or root cannot resolve;
 * never guesses another path or commit. Used to stamp claims with an evidence
 * version that the same resolver can verify byte-for-byte.
 */
export function contentHashForRepoUri(uri, repoRoot) {
  let parsed;
  try {
    parsed = parseRepoEvidenceUri(uri);
  } catch {
    return null;
  }
  const root = path.resolve(repoRoot ?? '');
  const resolvedPath = path.resolve(root, ...parsed.path.split('/'));
  const inside = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolvedPath === root || !resolvedPath.startsWith(inside)) return null;
  try {
    return createHash('sha256').update(readFileSync(resolvedPath, 'utf8'), 'utf8').digest('hex');
  } catch {
    return null;
  }
}

/** Stable remote blob URL for a parsed repo anchor. */
export function permalink(uri) {
  const parsed = typeof uri === 'string' ? parseRepoEvidenceUri(uri) : uri;
  if (!parsed || !parsed.repo || !parsed.commit || !parsed.path) invalid('incomplete repo anchor');
  return `https://${parsed.repo}/blob/${parsed.commit}/${parsed.path}#L${parsed.start}-L${parsed.end}`;
}

/** Degrade an unresolvable remote link to a repo-relative link plus a finding. */
export function degrade(uri, reason = 'remote link unresolved') {
  const parsed = typeof uri === 'string' ? parseRepoEvidenceUri(uri) : uri;
  if (!parsed || !parsed.path) invalid('incomplete repo anchor');
  return {
    link: `${parsed.path}#L${parsed.start}-L${parsed.end}`,
    finding: {
      code: REPO_DEGRADE_CODE,
      severity: 'warning',
      key: parsed.path,
      message: `${reason}; degraded ${permalink(parsed)} to repository-relative link`,
    },
  };
}
