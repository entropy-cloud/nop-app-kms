// src/core/claims.mjs — WI12 pre-gate claim verification.
//
// Re-checks every claim evidence item's `textHash` against the CURRENT canonical page
// section in <workdir>/conversion/full.md. The byte contract is pinned in
// docs/skills/common/evidence-matching.md and reimplemented here independently: no import
// from tools/knowledge-query, no pdfio.pageText() fallback, and never the 12-character
// chapter sidecar hash. `body` is the untrimmed text between the page anchor's `</a>` and
// the next `<a id="pdf-page-`; chars=a-b are 0-indexed offsets into that body (a inclusive,
// b exclusive); textHash is the full 64-hex sha256 of the whole body.

import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readYamlFile } from '../config.mjs';

const URI_PREFIX = 'analyzed://';
const ANCHOR_OPEN = '<a id="pdf-page-';
const ENCODED_TRAVERSAL = /%(?:2e|2f|5c)/i;

function invalid(message) {
  throw new Error(`invalid evidence URI: ${message}`);
}

/** Independent parse of `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>`. */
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
  const rest = decoded.slice(URI_PREFIX.length, hashAt);
  const fragment = decoded.slice(hashAt + 1);
  if (fragment.includes('#')) invalid('extra fragment');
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
  if (!target || path.isAbsolute(target) || target.startsWith('\\') || target.includes('\\'))
    invalid('unsafe target');
  if (target.split('/').some((segment) => segment === '..')) invalid('traversal segment in target');
  return { target, page, start, end };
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

function claimKeyOf(claim) {
  return String(claim?.claimKey ?? claim?.id ?? '');
}

/**
 * Verify <workdir>/claims.yaml against <workdir>/conversion/full.md. Returns
 * `{present, claims, stale}`; `stale` items are `{claimKey,page,uri,reason}` sorted by
 * page then claim key (the stable order used for the rework queue). A missing claims file
 * is a no-op. An unreadable one is a thrown ConfigError so the gate can halt with guidance
 * instead of pretending the claims vanished.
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

  const stale = [];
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
        found = { claimKey, page: null, uri, reason: e.message };
        break;
      }
      if (markdown == null) {
        found = { claimKey, page: parsed.page, uri, reason: 'missing conversion/full.md' };
        break;
      }
      const body = pageBody(markdown, parsed.page);
      if (body == null) {
        found = {
          claimKey,
          page: parsed.page,
          uri,
          reason: `missing anchor: pdf-page-${parsed.page}`,
        };
        break;
      }
      if (parsed.start >= body.length || parsed.end > body.length) {
        found = { claimKey, page: parsed.page, uri, reason: 'character range out of bounds' };
        break;
      }
      const expected = item?.textHash;
      if (typeof expected !== 'string' || !expected) continue; // contract: no hash -> no check
      const actual = bodyHash(body);
      if (expected.toLowerCase() !== actual) {
        found = {
          claimKey,
          page: parsed.page,
          uri,
          reason: `textHash mismatch (expected ${expected.toLowerCase()}, actual ${actual})`,
        };
        break;
      }
    }
    if (found) stale.push(found);
  }
  stale.sort((a, b) => (a.page ?? Number.MAX_SAFE_INTEGER) - (b.page ?? Number.MAX_SAFE_INTEGER) ||
    a.claimKey.localeCompare(b.claimKey) || a.uri.localeCompare(b.uri));
  return { present: true, claims: entries, stale };
}
