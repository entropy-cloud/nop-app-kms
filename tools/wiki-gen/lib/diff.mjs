// lib/diff.mjs — human-readable review artifact. Renders a deterministic
// draft-vs-published diff, changed evidence anchors, and the claims that need a
// human ruling into decisions/<page-key>-review.md. Read-only against pages;
// only the diff artifact is written (atomically, through the WI1 writer).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { verifyClaims } from './claims.mjs';
import { atomicWrite, DRAFT_PREFIX } from './finish.mjs';
import { REVIEW_CODES, pageRulingKey } from './review.mjs';

const ANCHOR_RE = /((?:analyzed|repo):\/\/[^\s"'<>`)\]]+)/g;

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

function anchorsIn(text) {
  return [...String(text ?? '').matchAll(ANCHOR_RE)].map((match) => match[1]);
}

/** Minimal deterministic LCS line diff: `-` published-only, `+` draft-only. */
export function lineDiff(published, draft) {
  const before = String(published ?? '').split(/\r?\n/);
  const after = String(draft ?? '').split(/\r?\n/);
  if (before[before.length - 1] === '') before.pop();
  if (after[after.length - 1] === '') after.pop();
  const rows = before.length;
  const cols = after.length;
  const lcs = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      lcs[i][j] = before[i] === after[j]
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const lines = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (before[i] === after[j]) {
      lines.push(` ${before[i]}`);
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      lines.push(`-${before[i]}`);
      i += 1;
    } else {
      lines.push(`+${after[j]}`);
      j += 1;
    }
  }
  while (i < rows) lines.push(`-${before[i++]}`);
  while (j < cols) lines.push(`+${after[j++]}`);
  return lines;
}

async function readOptional(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Build decisions/<page-key>-review.md for one page. Returns
 * `{ ok, page, key, file, rel, text, anchors, needsRuling }`. A missing draft
 * is a refusal; a missing published page is represented explicitly in the
 * artifact (first review of a draft).
 */
export async function buildReviewDiff(wikiDir, pagePath, { corpusRoot, repoRoot } = {}) {
  if (!wikiDir) throw new Error('buildReviewDiff: wikiDir is required');
  const root = path.resolve(wikiDir);
  const page = typeof pagePath === 'string' ? pagePath : '';
  const key = pageRulingKey(page);
  if (!key) {
    return {
      ok: false,
      page,
      key,
      code: REVIEW_CODES.unsafeKey,
      reason: 'unsafe page key refused without path escape',
    };
  }
  const draftText = await readOptional(path.join(root, DRAFT_PREFIX, ...page.split('/')));
  if (draftText === null) {
    return { ok: false, page, key, code: REVIEW_CODES.missingDraft, reason: 'draft page is missing' };
  }
  const publishedText = await readOptional(path.join(root, ...page.split('/')));
  const draftAnchors = anchorsIn(draftText);
  const publishedAnchors = anchorsIn(publishedText);
  const anchors = {
    added: uniqueSorted(draftAnchors.filter((uri) => !publishedAnchors.includes(uri))),
    removed: uniqueSorted(publishedAnchors.filter((uri) => !draftAnchors.includes(uri))),
  };

  const effectiveCorpus = corpusRoot ? path.resolve(corpusRoot) : path.resolve(root, '..', '..');
  let needsRuling = [];
  try {
    const claims = await verifyClaims({
      wikiDir: root,
      corpusRoot: effectiveCorpus,
      repoRoot: repoRoot ? path.resolve(repoRoot) : undefined,
    });
    needsRuling = claims.results
      .filter((claim) => claim.page === page && claim.needsRuling)
      .map((claim) => ({
        claimKey: claim.claimKey,
        outcome: claim.outcome,
        status: claim.status,
        relocations: claim.evidence.map((item) => item.relocation),
        evidenceVersions: claim.evidenceVersions ?? [],
        versionDifferences: claim.versionDifferences ?? [],
      }));
  } catch (error) {
    if (error.code !== 'ENOENT' || !/claims\.yaml/.test(String(error.message))) throw error;
  }

  const lines = [
    `# Review diff: ${page}`,
    '',
    '## Draft vs published',
  ];
  if (publishedText === null) lines.push('(no published page yet)', '');
  lines.push(...lineDiff(publishedText ?? '', draftText), '');
  lines.push('## Evidence anchors');
  lines.push(`- added: ${anchors.added.length ? anchors.added.join(', ') : '(none)'}`);
  lines.push(`- removed: ${anchors.removed.length ? anchors.removed.join(', ') : '(none)'}`);
  lines.push('', '## Claims needing ruling');
  if (needsRuling.length) {
    for (const claim of needsRuling) {
      lines.push(`- ${claim.claimKey} outcome=${claim.outcome} status=${claim.status} relocations=${claim.relocations.join(',') || '(none)'}`);
      for (const version of claim.evidenceVersions) {
        if (!version.textHash && !version.contentHash) continue;
        const field = version.textHash ? 'textHash' : 'contentHash';
        lines.push(`  - version ${version.uri} ${field}=${version[field]}`);
      }
      for (const difference of claim.versionDifferences) {
        lines.push(`  - version-difference ${difference.field} stored=${difference.stored} current=${difference.current}`);
      }
    }
  } else lines.push('(none)');
  const text = `${lines.join('\n').trimEnd()}\n`;

  const rel = `decisions/${key}-review.md`;
  const file = path.join(root, rel);
  await atomicWrite(file, text);
  return { ok: true, page, key, file, rel, text, anchors, needsRuling };
}
