// src/derived-knowledge.ts — M3-WI9 read-only query face over `derived-knowledge`
// objects (contract: docs/design/knowledge-surface-epistemics.md §5; plan
// docs/plans/knowledge-surface/2026-12-21-1845-wi9-query-face-plan.md).
//
// What this module is: the ONE derivation point shared by the canonical
// `KnowledgeQueryApi__derivedKnowledge` operation, the `GET /v1/knowledge/derived`
// adapter and the `derived_knowledge` MCP tool. Transport faces only parse flat
// filters and project the envelope; they own no derivation logic.
//
// The objects are written by the M3-WI8 ingest CLI (src/knowledge-report.ts): one
// `derived-knowledge` object per knowledge-report-v1 entry, body lines encoded as
// `<key>: <JSON.stringify(value)>` (the single encoding rule, see knowledge-report.ts).
//
// Decisions (plan Phase 1):
//
// 1. Read-only by construction: this module exports no write method and never calls
//    `put`/`setStatus`/`addLink`/`addAnchor`. Judgment `actor`/`rationale` are returned
//    as plain fields; no filter or projection rewrites them (§5: AI may cite judgments
//    but must not rewrite their class, rationale or actor).
// 2. An absent store (`KnowledgeStore | null`) is the honest empty envelope, never a
//    500: an empty answer is an answer (same contract as `__modelChecks`).
// 3. A malformed body line is counted, not thrown: WI8 writes a controlled format, so
//    a bad line can only come from an externally damaged object; one bad object must
//    not make the whole face unusable (honest absence instead of a crash).
// 4. `counts` and `total` are computed AFTER every filter (no pagination, so
//    `total === items.length`); `malformed` counts BAD BODY LINES and `skipped` counts
//    OBJECTS dropped for a missing/invalid `epistemic` or `channel`.
// 5. Unknown filter values are the honest empty set, not an error: the caller may probe
//    any string without a closed-enum gate (matching the `__modelChecks` precedent).

import { compareUtf8 } from './knowledge-report.ts';
import type { UnresolvedRefRecord } from './knowledge-objects.ts';
import type { KnowledgeStore } from './knowledge-store.ts';

/** Object type written by the M3-WI8 ingest projection. */
export const DERIVED_KNOWLEDGE_TYPE = 'derived-knowledge';

/** Closed epistemic classes (§2): the filter values are the owner-doc set verbatim. */
export const EPISTEMIC_FILTERS = ['proved', 'measured', 'heuristic', 'judged'] as const;

/** The four report channels (§4.1). */
export const CHANNEL_FILTERS = ['checks', 'facts', 'signals', 'judgments'] as const;

export type EpistemicFilter = (typeof EPISTEMIC_FILTERS)[number];
export type ChannelFilter = (typeof CHANNEL_FILTERS)[number];

/** Flat optional filters: every value is matched exactly against the parsed body. */
export interface DerivedKnowledgeFilters {
  epistemic?: string;
  channel?: string;
  kind?: string;
  subject?: string;
  scope?: string;
}

/** One projected entry. `objectId`/`epistemic`/`channel` are always present. */
export interface DerivedKnowledgeItem {
  objectId: string;
  epistemic: string;
  channel: string;
  kind?: string;
  subject?: string;
  scope?: string;
  question?: string;
  verdict?: string;
  actor?: string;
  rationale?: string;
  /** T5 (requirements-traceability design §6.1): failed exact-reference tokens, read
   *  from the `knowledge_object_unresolved_refs` table. Present ONLY when the object
   *  carries at least one — absence is never faked with an empty array. */
  unresolvedRefs?: UnresolvedRefRecord[];
}

export interface DerivedKnowledgeCounts {
  byEpistemic: Record<string, number>;
  byChannel: Record<string, number>;
}

export interface DerivedKnowledgeResult {
  filters: DerivedKnowledgeFilters;
  items: DerivedKnowledgeItem[];
  counts: DerivedKnowledgeCounts;
  /** body lines that failed the `<key>: <JSON>` parse (line level) */
  malformed: number;
  /** objects dropped because `epistemic`/`channel` was missing or outside the set */
  skipped: number;
  /** always `items.length` */
  total: number;
}

/** The honest empty envelope: an absent store answers it, never an error. */
function emptyResult(filters: DerivedKnowledgeFilters): DerivedKnowledgeResult {
  return {
    filters,
    items: [],
    counts: { byEpistemic: {}, byChannel: {} },
    malformed: 0,
    skipped: 0,
    total: 0,
  };
}

/**
 * Parse a WI8 body into its fields. One field per line, `<key>: <JSON.stringify(value)>`:
 * split on the FIRST `: ` and `JSON.parse` the rest, so colons/commas inside free text are
 * lossless. A line without the separator or with invalid JSON is counted in `malformed`
 * and skipped (never thrown, never guessed). Blank lines are not field lines and are
 * ignored. Duplicate keys keep the last value (WI8 writes each key once).
 */
export function parseDerivedBody(body: string): {
  fields: Record<string, unknown>;
  malformed: number;
} {
  const fields: Record<string, unknown> = {};
  let malformed = 0;
  for (const line of body.split('\n')) {
    if (line.trim() === '') continue;
    const at = line.indexOf(': ');
    if (at <= 0) {
      malformed++;
      continue;
    }
    const key = line.slice(0, at);
    try {
      fields[key] = JSON.parse(line.slice(at + 2));
    } catch {
      malformed++;
    }
  }
  return { fields, malformed };
}

function nonEmptyString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

/** Fixed field order of `items[]`; judgment-owned fields are only projected there. */
function projectItem(
  objectId: string,
  fields: Record<string, unknown>,
  epistemic: string,
  channel: string,
): DerivedKnowledgeItem {
  const item: DerivedKnowledgeItem = { objectId, epistemic, channel };
  const kind = nonEmptyString(fields.kind);
  const subject = nonEmptyString(fields.subject);
  const scope = nonEmptyString(fields.scope);
  if (kind !== undefined) item.kind = kind;
  if (subject !== undefined) item.subject = subject;
  if (scope !== undefined) item.scope = scope;
  if (channel === 'judgments') {
    // Only judgments own these; other channels never carry actor/rationale (§4).
    const question = nonEmptyString(fields.question);
    const verdict = nonEmptyString(fields.verdict);
    const actor = nonEmptyString(fields.actor);
    const rationale = nonEmptyString(fields.rationale);
    if (question !== undefined) item.question = question;
    if (verdict !== undefined) item.verdict = verdict;
    if (actor !== undefined) item.actor = actor;
    if (rationale !== undefined) item.rationale = rationale;
  }
  return item;
}

/** Stable order: `(channel, subject ?? question ?? '', objectId)` in UTF-8 byte order. */
function compareItems(a: DerivedKnowledgeItem, b: DerivedKnowledgeItem): number {
  const byChannel = compareUtf8(a.channel, b.channel);
  if (byChannel !== 0) return byChannel;
  const bySecondary = compareUtf8(a.subject ?? a.question ?? '', b.subject ?? b.question ?? '');
  if (bySecondary !== 0) return bySecondary;
  return compareUtf8(a.objectId, b.objectId);
}

/**
 * Read every `derived-knowledge` object, parse its body, apply the exact-match filters
 * and return the stable, counted envelope. Never writes to the store.
 */
export function derivedKnowledgeFor(
  store: KnowledgeStore | null,
  filters: DerivedKnowledgeFilters = {},
): DerivedKnowledgeResult {
  const echoed: DerivedKnowledgeFilters = { ...filters };
  if (!store) return emptyResult(echoed);
  const items: DerivedKnowledgeItem[] = [];
  const byEpistemic: Record<string, number> = {};
  const byChannel: Record<string, number> = {};
  let malformed = 0;
  let skipped = 0;
  for (const obj of store.list({ type: DERIVED_KNOWLEDGE_TYPE })) {
    const parsed = parseDerivedBody(obj.body);
    malformed += parsed.malformed;
    const epistemic = parsed.fields.epistemic;
    const channel = parsed.fields.channel;
    if (
      typeof epistemic !== 'string' ||
      !(EPISTEMIC_FILTERS as readonly string[]).includes(epistemic) ||
      typeof channel !== 'string' ||
      !(CHANNEL_FILTERS as readonly string[]).includes(channel)
    ) {
      skipped++;
      continue;
    }
    const item = projectItem(obj.id, parsed.fields, epistemic, channel);
    // T5: the unresolved exact-reference tokens ride on the item, read from the
    // unresolved-refs table (attached metadata, sorted by (field, token, reason)).
    const unresolvedRefs = store.getUnresolvedRefs(obj.id);
    if (unresolvedRefs.length > 0) item.unresolvedRefs = unresolvedRefs;
    if (filters.epistemic !== undefined && item.epistemic !== filters.epistemic) continue;
    if (filters.channel !== undefined && item.channel !== filters.channel) continue;
    if (filters.kind !== undefined && item.kind !== filters.kind) continue;
    if (filters.subject !== undefined && item.subject !== filters.subject) continue;
    if (filters.scope !== undefined && item.scope !== filters.scope) continue;
    items.push(item);
    byEpistemic[item.epistemic] = (byEpistemic[item.epistemic] ?? 0) + 1;
    byChannel[item.channel] = (byChannel[item.channel] ?? 0) + 1;
  }
  items.sort(compareItems);
  return {
    filters: echoed,
    items,
    counts: { byEpistemic, byChannel },
    malformed,
    skipped,
    total: items.length,
  };
}
