// src/derived-refs.ts — M3-WI7 (T5) exact-reference derivation over `derived-knowledge`
// objects (contract authority: docs/design/requirements-traceability-design.md §6.1
// "T5 契约"; projection baseline: src/knowledge-report.ts).
//
// What this module is: the ONE derivation point that turns the exact reference tokens of
// a knowledge-report-v1 entry into typed links / anchors / unresolvedRefs on the minted
// `derived-knowledge` object. The ingest CLI (src/ingest-knowledge-report.ts) calls it
// after EVERY successful put — on the created AND the deduped path — so re-ingesting a
// report re-executes token resolution: a requirement object that arrived late clears the
// stale unresolvedRefs rows and gains the now-resolvable links, idempotently.
//
// Decisions (plan Phase 1; review iteration 2):
//
// 1. Exact tokens only (§6.1): a token is recognized when the WHOLE field string (or the
//    whole array element string) matches the closed set
//    `requirement:<logicalKey>` | `ko_<32hex>` | `nop-code:<symbolId>` | `vfs:<path>`.
//    No free-text parsing, no trim, no case folding. Any other string — including other
//    anchor schemes like `artifact:...` — is ordinary content and is ignored (no
//    unresolvedRefs row for it: only in-set tokens can fail).
// 2. A FAILED token writes NO link and NO anchor (plan Decision, contract-forbidden
//    otherwise): `addLink` would mint a resolved=0 link + an `unresolvedLinks` entry for
//    a ko_ not-found, or a fake resolved `cites` for wrong-target-type; a failed token
//    only records an unresolvedRefs row. `wrong-target-type` likewise never links to the
//    existing non-requirement ko.
// 3. Replacement semantics (plan Decision): unresolvedRefs are written through
//    `store.replaceUnresolvedRefs` (delete-all + insert per object), while links/anchors
//    go through the idempotent `addLink`/`addAnchor` attach paths. Re-derivation is
//    therefore order-independent and never doubles links/anchors, and late-resolvable
//    tokens heal without a second ingest channel.
// 4. Derivation NEVER fails the ingest (§6.1): token resolution failures are data
//    (unresolvedRefs rows), not errors; object content identity is untouched because
//    links/anchors/unresolvedRefs are all outside `canonicalIdentity`.

import { isKoId, validateLogicalKey } from './knowledge-objects.ts';
import type { UnresolvedRefRecord } from './knowledge-objects.ts';
import type { KnowledgeReportEntry, ReportChannel } from './knowledge-report.ts';
import type { KnowledgeStore } from './knowledge-store.ts';
import { resolveRequirementVersion } from './traceability.ts';

/** The exact reference-token schemes (§6.1 closed set). */
export const REF_TOKEN_SCHEMES = ['requirement:', 'ko_', 'nop-code:', 'vfs:'] as const;

/** `ko_` + exactly 32 hex chars (the same shape `isKoId` accepts). */
const KO_ID_RE = /^ko_[0-9a-f]{32}$/;

/** The closed reason set of `unresolvedRefs` (§6.1). */
export const UNRESOLVED_REF_REASONS = [
  'not-found',
  'no-accepted-version',
  'logical-key-conflict',
  'wrong-target-type',
] as const;

export type UnresolvedRefReason = (typeof UNRESOLVED_REF_REASONS)[number];

/**
 * Classify one exact token. Returns null for anything outside the closed set — including
 * near-misses with surrounding whitespace, wrong case, or a foreign scheme — which the
 * derivation then ignores entirely.
 */
export function parseRefToken(
  token: string,
): { kind: 'requirement'; logicalKey: string } | { kind: 'ko'; id: string } | { kind: 'code'; ref: string } | { kind: 'vfs'; ref: string } | null {
  if (token.startsWith('requirement:')) {
    const logicalKey = token.slice('requirement:'.length);
    // exact-token discipline: the remainder must be a syntactically valid logical key
    // (T1 closed syntax) — a near-miss like a trailing space is not the token, it is
    // content, and is ignored (never an unresolvedRefs row).
    try {
      validateLogicalKey(logicalKey);
    } catch {
      return null;
    }
    return { kind: 'requirement', logicalKey };
  }
  if (KO_ID_RE.test(token)) return { kind: 'ko', id: token };
  if (token.startsWith('nop-code:')) {
    const ref = token.slice('nop-code:'.length);
    return ref === '' ? null : { kind: 'code', ref: token };
  }
  if (token.startsWith('vfs:')) {
    const ref = token.slice('vfs:'.length);
    return ref === '' ? null : { kind: 'vfs', ref: token };
  }
  return null;
}

/** The report fields whose tokens derive references, per channel (§6.1 field mapping). */
const REF_FIELDS: Record<ReportChannel, readonly { field: string; set: boolean }[]> = {
  checks: [{ field: 'subject', set: false }],
  facts: [
    { field: 'subject', set: false },
    { field: 'derivedFrom', set: true },
  ],
  signals: [
    { field: 'subject', set: false },
    { field: 'suggests', set: true },
  ],
  judgments: [{ field: 'inputs', set: true }],
};

/** subject/suggests tokens cite; derivedFrom/inputs tokens derive-from (§6.1 mapping). */
function linkTypeFor(field: string): 'cites' | 'derived-from' {
  return field === 'subject' || field === 'suggests' ? 'cites' : 'derived-from';
}

/** Anchor kind per anchor token (§6.1: nop-code → code-symbol, vfs → resource-path). */
function anchorKindFor(kind: 'code' | 'vfs'): 'code-symbol' | 'resource-path' {
  return kind === 'code' ? 'code-symbol' : 'resource-path';
}

/**
 * Resolve one requirement/ko token to a link target or an unresolved reason. The three
 * `requirement:` failure states reuse the shared T1 version resolver verbatim; a `ko_`
 * token must exist AND be a requirement object (`wrong-target-type` otherwise).
 */
function resolveTargetToken(
  store: KnowledgeStore,
  parsed: { kind: 'requirement'; logicalKey: string } | { kind: 'ko'; id: string },
): { target: string } | { unresolved: UnresolvedRefRecord } {
  if (parsed.kind === 'ko') {
    const obj = store.get(parsed.id);
    if (!obj) return { unresolved: { field: '', token: parsed.id, reason: 'not-found' } };
    if (obj.type !== 'requirement')
      return {
        unresolved: { field: '', token: parsed.id, reason: 'wrong-target-type' },
      };
    return { target: parsed.id };
  }
  const resolution = resolveRequirementVersion(store, parsed.logicalKey);
  if (resolution.state === 'resolved') return { target: resolution.requirementId! };
  const base: UnresolvedRefRecord = {
    field: '',
    token: `requirement:${parsed.logicalKey}`,
    reason: resolution.state === 'not-found' ? 'not-found' : resolution.state,
  };
  if (resolution.state === 'logical-key-conflict')
    base.candidates = [...resolution.candidates!].sort();
  return { unresolved: base };
}

/** The `(field, token, reason)` UTF-8 byte-order canonical sort (§6.1). */
function compareRefs(a: UnresolvedRefRecord, b: UnresolvedRefRecord): number {
  const utf8 = (x: string, y: string): number => {
    const ab = new TextEncoder().encode(x);
    const bb = new TextEncoder().encode(y);
    const n = Math.min(ab.length, bb.length);
    for (let i = 0; i < n; i++) if (ab[i] !== bb[i]) return ab[i] - bb[i];
    return ab.length - bb.length;
  };
  return utf8(a.field, b.field) || utf8(a.token, b.token) || utf8(a.reason, b.reason);
}

/**
 * Derive the T5 references of one projected `derived-knowledge` object: exact tokens of
 * the entry's reference fields become `cites`/`derived-from` links, heuristic anchors,
 * and/or `unresolvedRefs` records. Runs on the created AND the deduped ingest path.
 * Never throws on resolution failure and never writes a link/anchor for a failed token;
 * the caller keeps the ingest exit honest (0).
 */
export function deriveDerivedKnowledgeRefs(
  store: KnowledgeStore,
  objectId: string,
  entry: KnowledgeReportEntry,
  channel: ReportChannel,
): UnresolvedRefRecord[] {
  const unresolved: UnresolvedRefRecord[] = [];
  const pendingLinks: { type: 'cites' | 'derived-from'; to: string }[] = [];
  const pendingAnchors: { kind: 'code-symbol' | 'resource-path'; ref: string }[] = [];
  for (const { field, set } of REF_FIELDS[channel]) {
    const value = entry[field];
    if (value === undefined) continue;
    const items = set ? (value as string[]) : [value as string];
    for (const token of items) {
      if (typeof token !== 'string') continue;
      const parsed = parseRefToken(token);
      if (parsed === null) continue; // outside the closed set: ordinary content
      if (parsed.kind === 'code' || parsed.kind === 'vfs') {
        pendingAnchors.push({ kind: anchorKindFor(parsed.kind), ref: parsed.ref });
        continue;
      }
      const result = resolveTargetToken(store, parsed);
      if ('target' in result) pendingLinks.push({ type: linkTypeFor(field), to: result.target });
      else unresolved.push({ ...result.unresolved, field });
    }
  }
  // resolved tokens first (so the unresolved write below is the last word), then the
  // failed-token rows — which are the ONLY unresolved output; no link/anchor exists for
  // them (Decision: never addLink/addAnchor a failed token).
  for (const link of pendingLinks) store.addLink(objectId, link);
  for (const anchor of pendingAnchors)
    store.addAnchor(objectId, { kind: anchor.kind, ref: anchor.ref, confidence: 'heuristic' });
  const sorted = unresolved.sort(compareRefs);
  if (sorted.length > 0 || store.getUnresolvedRefs(objectId).length > 0)
    store.replaceUnresolvedRefs(objectId, sorted);
  return sorted;
}
