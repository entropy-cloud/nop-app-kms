// src/core/claims.mjs — WI12/WI20 pre-gate claim verification.
//
// Re-checks every claim evidence item's `textHash` against the CURRENT canonical body
// in <workdir>/conversion/full.md. Two URI forms share one validator and one hash rule:
//
//   analyzed://<target>/pdf-page-<N>#chars=<a>-<b>
//   analyzed://<target>/full.md#chars=<a>-<b>[&section=<encoded heading>]
//
// The page body is the untrimmed text between the page anchor's `</a>` and the next
// `pdf-page-` anchor. The markdown body is the enclosing section: it starts after the
// heading line terminator and ends at the first character of the next ATX heading line
// of the same or higher level, or EOF (untrimmed). chars=a-b are 0-indexed UTF-16
// code-unit offsets into that body (a inclusive, b exclusive); textHash is the full
// 64-hex sha256 of the whole body, never a slice and never the 12-character chapter
// sidecar hash. The byte contract is pinned in docs/skills/common/evidence-matching.md
// and reimplemented here independently: no import from tools/knowledge-query and no
// pdfio.pageText() fallback.

import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readYamlFile } from '../config.mjs';
import { scanMarkdownHeadings } from './conversion-workdir.mjs';

const URI_PREFIX = 'analyzed://';
const ANCHOR_OPEN = '<a id="pdf-page-';
const ENCODED_TRAVERSAL = /%(?:2e|2f|5c)/i;
const PAGE_PATH = /^(.+)\/pdf-page-(\d+)$/;
const MARKDOWN_PATH = /^(.+)\/full\.md$/;
const SECTION_SEPARATOR = '&section=';
const CHARS_RANGE = /^chars=(\d+)-(\d+)$/;
const CLOSING_SEQUENCE = /\s+#+\s*$/;

function invalid(message) {
  throw new Error(`invalid evidence URI: ${message}`);
}

/** Target safety shared by both forms: relative, no `\`, no `..` segment. */
function checkTarget(target) {
  if (!target || path.isAbsolute(target) || target.startsWith('\\') || target.includes('\\'))
    invalid('unsafe target');
  if (target.split('/').some((segment) => segment === '..')) invalid('traversal segment in target');
}

/**
 * Independent parse of both evidence URI forms.
 *
 * Returns `{target, kind: 'pdf', page, start, end}` or
 * `{target, kind: 'md', start, end, section?}`. The path is decoded once; the raw
 * fragment is split on `chars=` / `&section=` before any further decoding, and only
 * the section value is decoded once (so `%23`, `%26` and `%3D` inside a heading are
 * safe).
 */
export function parseEvidenceUri(uri) {
  const raw = typeof uri === 'string' ? uri : '';
  if (!raw) invalid('empty URI');
  const hashAt = raw.indexOf('#');
  if (hashAt < 0) invalid('missing chars fragment');
  const pathRaw = raw.slice(0, hashAt);
  const fragmentRaw = raw.slice(hashAt + 1);
  if (fragmentRaw.includes('#')) invalid('extra fragment');
  if (ENCODED_TRAVERSAL.test(pathRaw)) invalid('encoded traversal');
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathRaw);
  } catch {
    invalid('malformed percent-encoding');
  }
  if (!decodedPath.startsWith(URI_PREFIX)) invalid('missing analyzed:// prefix');
  if (ENCODED_TRAVERSAL.test(decodedPath)) invalid('encoded traversal after decoding');
  const rest = decodedPath.slice(URI_PREFIX.length);

  const sectionAt = fragmentRaw.indexOf(SECTION_SEPARATOR);
  const rangeRaw = sectionAt < 0 ? fragmentRaw : fragmentRaw.slice(0, sectionAt);
  const rangeMatch = CHARS_RANGE.exec(rangeRaw);
  if (!rangeMatch) invalid('malformed chars range');
  const start = Number(rangeMatch[1]);
  const end = Number(rangeMatch[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) invalid('non-integer chars range');
  if (start >= end) invalid('reversed or empty chars range');

  let section;
  if (sectionAt >= 0) {
    try {
      section = decodeURIComponent(fragmentRaw.slice(sectionAt + SECTION_SEPARATOR.length));
    } catch {
      invalid('malformed percent-encoding in section');
    }
  }

  const pageMatch = PAGE_PATH.exec(rest);
  if (pageMatch) {
    if (section !== undefined) invalid('section on a page URI');
    const page = Number(pageMatch[2]);
    if (!Number.isSafeInteger(page) || page <= 0) invalid('non-positive page');
    checkTarget(pageMatch[1]);
    return { target: pageMatch[1], kind: 'pdf', page, start, end };
  }
  const markdownMatch = MARKDOWN_PATH.exec(rest);
  if (!markdownMatch) invalid('missing pdf-page-N or full.md path');
  checkTarget(markdownMatch[1]);
  return {
    target: markdownMatch[1],
    kind: 'md',
    start,
    end,
    ...(section === undefined ? {} : { section }),
  };
}

/** Raw page body: never trimmed, never including an anchor tag. */
export function pageBody(markdown, page) {
  const anchor = `${ANCHOR_OPEN}${page}"></a>`;
  const at = markdown.indexOf(anchor);
  if (at < 0) return null;
  const from = at + anchor.length;
  const next = markdown.indexOf(ANCHOR_OPEN, from);
  return next < 0 ? markdown.slice(from) : markdown.slice(from, next);
}

/** Full 64-hex sha256 of the untrimmed body's UTF-8 bytes. */
export function bodyHash(body) {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

/** The heading label consumers compare: closing sequence stripped, trimmed. */
function headingTitle(heading) {
  return String(heading?.title ?? '').replace(CLOSING_SEQUENCE, '').trim();
}

/**
 * The section enclosing one offset: the last heading starting at or before it,
 * with the body between that heading's line terminator and the next heading line
 * of the same or higher level (or EOF). Returns null before the first heading.
 */
function sectionAt(headings, markdown, offset) {
  let index = -1;
  for (let i = 0; i < headings.length; i++) {
    if (headings[i].lineStart > offset) break;
    index = i;
  }
  if (index < 0) return null;
  const heading = headings[index];
  let bodyEnd = markdown.length;
  for (let i = index + 1; i < headings.length; i++) {
    if (headings[i].level <= heading.level) {
      bodyEnd = headings[i].lineStart;
      break;
    }
  }
  return {
    heading,
    bodyStart: heading.contentStart,
    body: markdown.slice(heading.contentStart, bodyEnd),
    inHeadingLine: offset < heading.contentStart,
  };
}

/**
 * Verify one markdown-form claim. Returns the stale reason or null.
 *
 * Precedence is deterministic: out-of-bounds first (including a span that lies
 * inside full.md but outside the enclosing section), then the preamble case,
 * then a section mismatch (including an offset landing inside a heading line).
 */
function verifyMarkdownClaim({ markdown, headings, parsed, item }) {
  const { start, end, section } = parsed;
  if (start >= end) return 'character range out of bounds';
  if (start >= markdown.length || end > markdown.length) return 'character range out of bounds';
  const located = sectionAt(headings, markdown, start);
  if (!located) return 'preamble claim (no enclosing section)';
  if (located.inHeadingLine) {
    return section === undefined
      ? 'character range out of bounds'
      : 'section mismatch (offset inside a heading line)';
  }
  const relativeStart = start - located.bodyStart;
  const relativeEnd = end - located.bodyStart;
  if (relativeStart < 0 || relativeStart >= located.body.length || relativeEnd > located.body.length)
    return 'character range out of bounds';
  if (section !== undefined) {
    const title = headingTitle(located.heading);
    if (section !== title) return `section mismatch (expected ${JSON.stringify(title)}, got ${JSON.stringify(section)})`;
  }
  const expected = item?.textHash;
  if (typeof expected !== 'string' || !expected) return null; // contract: no hash -> no check
  const actual = bodyHash(located.body);
  if (expected.toLowerCase() !== actual)
    return `textHash mismatch (expected ${expected.toLowerCase()}, actual ${actual})`;
  return null;
}

function claimKeyOf(claim) {
  return String(claim?.claimKey ?? claim?.id ?? '');
}

/** Sort rank: page items, then valid md items, then malformed rows. */
function rankOf(record) {
  if (record.page !== null && record.page !== undefined) return 0;
  if (record.start !== null && record.start !== undefined) return 1;
  return 2;
}

function compareStale(a, b) {
  const rankA = rankOf(a);
  const rankB = rankOf(b);
  if (rankA !== rankB) return rankA - rankB;
  if (rankA === 0) {
    return a.page - b.page
      || a.claimKey.localeCompare(b.claimKey)
      || a.uri.localeCompare(b.uri);
  }
  if (rankA === 1) {
    return a.start - b.start
      || a.claimKey.localeCompare(b.claimKey)
      || a.uri.localeCompare(b.uri);
  }
  return a.claimKey.localeCompare(b.claimKey) || a.uri.localeCompare(b.uri);
}

/**
 * Verify <workdir>/claims.yaml against <workdir>/conversion/full.md. Returns
 * `{present, claims, stale}`; `stale` items are `{claimKey,page,uri,reason}` sorted
 * for the rework queue: page items by (page, claimKey, uri), then valid md items
 * by (start, claimKey, uri), then malformed rows by (claimKey, uri). A missing
 * claims file is a no-op. An unreadable one is a thrown ConfigError so the gate can
 * halt with guidance instead of pretending the claims vanished.
 */
export async function verifyClaims(outDir) {
  const claimsPath = path.join(outDir, 'claims.yaml');
  let doc;
  try {
    doc = await readYamlFile(claimsPath);
  } catch (e) {
    if (/ENOENT/.test(String(e?.message))) return { present: false, claims: [], stale: [] };
    throw e;
  }
  const entries = Array.isArray(doc) ? doc : doc && Array.isArray(doc.claims) ? doc.claims : [];
  if (!entries.length && doc != null && !Array.isArray(doc) && doc.claims === undefined)
    throw new Error(`claims file ${claimsPath} must define a claims array`);

  let markdown = null;
  if (entries.length) {
    try {
      markdown = await readFile(path.join(outDir, 'conversion', 'full.md'), 'utf8');
    } catch (e) {
      if (!/ENOENT/.test(String(e?.message))) throw e;
    }
  }

  const records = [];
  let headings = null;
  for (const claim of entries) {
    if (!claim || typeof claim !== 'object' || Array.isArray(claim))
      throw new Error(`claims file ${claimsPath}: entry must be a mapping`);
    const claimKey = claimKeyOf(claim);
    let found = null;
    for (const item of Array.isArray(claim.evidence) ? claim.evidence : []) {
      const uri = String(item?.uri ?? '');
      let parsed;
      try {
        parsed = parseEvidenceUri(uri);
      } catch (e) {
        found = { claimKey, page: null, start: null, uri, reason: e.message };
        break;
      }
      const page = parsed.kind === 'pdf' ? parsed.page : null;
      const start = parsed.kind === 'md' ? parsed.start : null;
      if (markdown == null) {
        found = { claimKey, page, start, uri, reason: 'missing conversion/full.md' };
        break;
      }
      if (parsed.kind === 'pdf') {
        const body = pageBody(markdown, parsed.page);
        if (body == null) {
          found = { claimKey, page, start, uri, reason: `missing anchor: pdf-page-${parsed.page}` };
          break;
        }
        if (parsed.start >= body.length || parsed.end > body.length) {
          found = { claimKey, page, start, uri, reason: 'character range out of bounds' };
          break;
        }
        const expected = item?.textHash;
        if (typeof expected !== 'string' || !expected) continue; // contract: no hash -> no check
        const actual = bodyHash(body);
        if (expected.toLowerCase() !== actual) {
          found = {
            claimKey,
            page,
            start,
            uri,
            reason: `textHash mismatch (expected ${expected.toLowerCase()}, actual ${actual})`,
          };
          break;
        }
      } else {
        if (headings === null) headings = scanMarkdownHeadings(markdown);
        const reason = verifyMarkdownClaim({ markdown, headings, parsed, item });
        if (reason) {
          found = { claimKey, page, start, uri, reason };
          break;
        }
      }
    }
    if (found) records.push(found);
  }
  records.sort(compareStale);
  const stale = records.map(({ claimKey, page, uri, reason }) => ({ claimKey, page, uri, reason }));
  return { present: true, claims: entries, stale };
}
