// src/decision-records.ts — M3-WI10 decision records: an AI ruling becomes a `decision`
// knowledge object that snapshots the epistemic class and channel of every consumed
// knowledge object, and humans review it through the governance transition table.
// Contract: docs/design/knowledge-surface-epistemics.md §5 (consumption rules);
// lifecycle: docs/design/nop-platform-knowledge-governance-design.md §4.
//
// Module contract (decisions recorded here per repo convention):
//
// 1. Namespace by provenance, not by type. `decision` is shared with the governance
//    transition log (`sourcePath=ko:<id>`, JSON body) and the ADR producer (markdown
//    body), so `decisionReviewFor` only reads objects whose `sourcePath` starts with
//    `decision-record:`. Those foreign objects never enter the review list and are
//    never counted as malformed. Inside the namespace the body marker
//    `record-format: "decision-record-v1"` is required: an object that carries the
//    prefix but has a missing marker, a malformed body line, or a missing/invalid
//    required field is counted once in `malformed` (an OBJECT count, not a line count)
//    and dropped from `decisions[]`/`total` — damage stays visible as a count instead
//    of silently vanishing from the list.
// 2. Consumed inputs are knowledge object ids only (`isKoId`), deduped and sorted in
//    UTF-8 byte order. Each one is snapshotted verbatim from the consumed object's own
//    body (`epistemic`, `channel` via the shared `<key>: <JSON>` line encoding) and
//    linked with `derived-from`; a missing target is `resolved:false` with null class
//    (never inferred from the channel). This module exports no rewrite path and never
//    calls put/setStatus/addLink/addAnchor on a consumed object.
// 3. Review transitions delegate to governance.transitionObject: ALLOWED_TRANSITIONS is
//    the single transition table, a reason is mandatory, and every review appends a
//    governance decision record with reason `<actor>: <rationale>`. The current status
//    (`from`) is read from the store, never trusted from a caller, and `to: superseded`
//    passes the successor through (transitionObject requires it and writes the
//    back-link). A review never rewrites the decision body or a consumed class (§5).
// 4. `status` on recordDecision is CREATION-ONLY: `KnowledgeObjectStore.put()`
//    short-circuits on an existing content-addressed id and never mutates status, so
//    re-recording the same content with another status is a dedupe, not an update.

import { sha256Hex } from './blobs.ts';
import { parseDerivedBody } from './derived-knowledge.ts';
import { transitionObject, type TransitionRecord } from './governance.ts';
import {
  isKoId,
  KNOWLEDGE_OBJECT_STATUSES,
  type KnowledgeObject,
  type ObjectStatus,
  type PutObjectResult,
} from './knowledge-objects.ts';
import type { KnowledgeStore } from './knowledge-store.ts';
import { compareUtf8 } from './knowledge-report.ts';

/** Object type of a decision record (shared with governance records and ADRs). */
export const DECISION_TYPE = 'decision';

/** The four lifecycle statuses a decision can be reviewed in (design §4). */
export const REVIEW_STATUSES = ['draft', 'accepted', 'superseded', 'deprecated'] as const;

/** Version token of the record body marker; also the CLI envelope `schema` value. */
export const DECISION_RECORD_FORMAT = 'decision-record-v1';

/** Provenance namespace claimed by this module's writer. */
export const DECISION_SOURCE_PREFIX = 'decision-record:';

export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

// ---- body encoding ---------------------------------------------------------------

export interface ParsedDecisionBody {
  /** `record-format` value; `'other'` when absent/blank (not this namespace) */
  format: string;
  fields: Record<string, unknown>;
  /** body lines that failed the `<key>: <JSON>` parse (line level, like WI8) */
  malformed: number;
}

/**
 * Parse a decision-record body with the single WI8 line encoding
 * (`<key>: <JSON.stringify(value)>`, split on the first `: `). Duplicate keys keep the
 * last value; the writer emits each key once.
 */
export function parseDecisionBody(body: string): ParsedDecisionBody {
  const { fields, malformed } = parseDerivedBody(body);
  const marker = fields['record-format'];
  const format = typeof marker === 'string' && marker.trim() !== '' ? marker : 'other';
  return { format, fields, malformed };
}

function jsonLine(key: string, value: unknown): string {
  return `${key}: ${JSON.stringify(value)}`;
}

// ---- record ----------------------------------------------------------------------

/** One consumed object as snapshotted into the record body (class/channel verbatim). */
export interface DecisionInputSnapshot {
  id: string;
  epistemic: string | null;
  channel: string | null;
  /** false when no object with this ko id exists (class stays null, never guessed) */
  resolved: boolean;
}

export interface RecordDecisionInput {
  question: string;
  verdict: string;
  actor: string;
  rationale: string;
  /** ISO 8601 timestamp; becomes provenance.capturedAt and the body line */
  observedAt: string;
  /** ko ids of the consumed facts/signals/judgments/checks (deduped, sorted) */
  consumed?: string[];
  /** creation-only initial status (default `draft`); `put()` never updates it later */
  status?: ObjectStatus;
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`invalid decision record: ${field} must be a non-empty string`);
  return value;
}

function requireIsoTimestamp(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.includes('T') || Number.isNaN(Date.parse(value)))
    throw new Error(
      `invalid decision record: ${field} must be an ISO 8601 timestamp string (e.g. 2026-12-21T11:00:00Z)`,
    );
  return value;
}

function normalizeConsumed(consumed: unknown): string[] {
  if (!Array.isArray(consumed))
    throw new Error('invalid decision record: consumed must be an array of ko_ ids');
  for (const id of consumed) {
    if (typeof id !== 'string' || !isKoId(id))
      throw new Error(
        `invalid decision record: consumed id '${String(id)}' is not a ko_ knowledge object id`,
      );
  }
  return [...new Set(consumed as string[])].sort(compareUtf8);
}

/** Verbatim class/channel snapshot of one consumed object, read through the shared body
 *  line encoding. Existence is `resolved`; a non-derived body simply has no class. */
function snapshotInput(store: KnowledgeStore, id: string): DecisionInputSnapshot {
  const object = store.get(id);
  if (!object) return { id, epistemic: null, channel: null, resolved: false };
  const { fields } = parseDerivedBody(object.body);
  return {
    id,
    epistemic: typeof fields.epistemic === 'string' ? fields.epistemic : null,
    channel: typeof fields.channel === 'string' ? fields.channel : null,
    resolved: true,
  };
}

/**
 * Write one decision record: the ruling fields plus a single `inputs` line carrying the
 * verbatim `{id, epistemic, channel, resolved}` snapshot of every consumed object, and
 * one `derived-from` link per consumed id. Idempotent through `put()`: identical content
 * (including the snapshots) returns the existing object with `created:false`.
 */
export function recordDecision(store: KnowledgeStore, input: RecordDecisionInput): PutObjectResult {
  const question = requireText(input.question, 'question');
  const verdict = requireText(input.verdict, 'verdict');
  const actor = requireText(input.actor, 'actor');
  const rationale = requireText(input.rationale, 'rationale');
  const observedAt = requireIsoTimestamp(input.observedAt, 'observedAt');
  const status = input.status ?? 'draft';
  if (!KNOWLEDGE_OBJECT_STATUSES.includes(status))
    throw new Error(
      `invalid decision record: status '${status}' (expected one of ${KNOWLEDGE_OBJECT_STATUSES.join(', ')})`,
    );
  const consumed = normalizeConsumed(input.consumed ?? []);
  const inputs = consumed.map((id) => snapshotInput(store, id));
  const body = [
    jsonLine('record-format', DECISION_RECORD_FORMAT),
    jsonLine('question', question),
    jsonLine('verdict', verdict),
    jsonLine('actor', actor),
    jsonLine('rationale', rationale),
    jsonLine('observedAt', observedAt),
    jsonLine('inputs', inputs),
  ].join('\n');
  return store.put({
    type: DECISION_TYPE,
    title: `decision :: ${question}`,
    status,
    provenance: {
      sourcePath: `${DECISION_SOURCE_PREFIX}${actor}`,
      // fixed key order and sorted consumed ids: the identity input is canonical
      contentHash: sha256Hex(
        JSON.stringify({ question, verdict, actor, rationale, observedAt, consumed }),
      ),
      capturedAt: observedAt,
      producer: actor,
    },
    body,
    links: consumed.map((id) => ({ type: 'derived-from' as const, to: id })),
  });
}

// ---- review (read-only list) ------------------------------------------------------

export interface DecisionReviewFilters {
  status?: string;
  actor?: string;
}

/** One projected record; `inputs` is the class snapshot written at record time. */
export interface DecisionReviewItem {
  objectId: string;
  status: ObjectStatus;
  question: string;
  verdict: string;
  actor: string;
  rationale: string;
  observedAt: string;
  inputs: DecisionInputSnapshot[];
}

export interface DecisionReviewResult {
  filters: DecisionReviewFilters;
  decisions: DecisionReviewItem[];
  /** post-filter counts (same rule as the WI9 query face) */
  counts: { byStatus: Record<string, number>; byActor: Record<string, number> };
  /** namespaced objects dropped for a missing marker/bad line/bad required field */
  malformed: number;
  total: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function projectInput(raw: unknown): DecisionInputSnapshot | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || !isKoId(raw.id)) return null;
  if (!(raw.epistemic === null || typeof raw.epistemic === 'string')) return null;
  if (!(raw.channel === null || typeof raw.channel === 'string')) return null;
  if (typeof raw.resolved !== 'boolean') return null;
  return {
    id: raw.id,
    epistemic: raw.epistemic,
    channel: raw.channel,
    resolved: raw.resolved,
  };
}

function projectDecision(
  object: KnowledgeObject,
  parsed: ParsedDecisionBody,
): DecisionReviewItem | null {
  if (parsed.malformed > 0) return null;
  const question = nonEmptyString(parsed.fields.question);
  const verdict = nonEmptyString(parsed.fields.verdict);
  const actor = nonEmptyString(parsed.fields.actor);
  const rationale = nonEmptyString(parsed.fields.rationale);
  const observedAt = nonEmptyString(parsed.fields.observedAt);
  if (question === null || verdict === null || actor === null || rationale === null) return null;
  if (observedAt === null) return null;
  const rawInputs = parsed.fields.inputs;
  if (!Array.isArray(rawInputs)) return null;
  const inputs: DecisionInputSnapshot[] = [];
  for (const raw of rawInputs) {
    const projected = projectInput(raw);
    if (projected === null) return null;
    inputs.push(projected);
  }
  return {
    objectId: object.id,
    status: object.status,
    question,
    verdict,
    actor,
    rationale,
    observedAt,
    inputs,
  };
}

/**
 * Read the decision-record namespace, project every well-formed record and apply the
 * exact-match status/actor filters. Read-only: the module exports no body writer, and
 * this function only calls `list`/`get`. Stable order `(observedAt, objectId)` in UTF-8
 * byte order; unknown filter values are the honest empty set.
 */
export function decisionReviewFor(
  store: KnowledgeStore,
  filters: DecisionReviewFilters = {},
): DecisionReviewResult {
  const echoed: DecisionReviewFilters = { ...filters };
  const decisions: DecisionReviewItem[] = [];
  const byStatus: Record<string, number> = {};
  const byActor: Record<string, number> = {};
  let malformed = 0;
  for (const object of store.list({ type: DECISION_TYPE })) {
    if (!object.provenance.sourcePath.startsWith(DECISION_SOURCE_PREFIX)) continue;
    const parsed = parseDecisionBody(object.body);
    const item = parsed.format === DECISION_RECORD_FORMAT ? projectDecision(object, parsed) : null;
    if (item === null) {
      malformed++;
      continue;
    }
    if (filters.status !== undefined && item.status !== filters.status) continue;
    if (filters.actor !== undefined && item.actor !== filters.actor) continue;
    decisions.push(item);
    byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
    byActor[item.actor] = (byActor[item.actor] ?? 0) + 1;
  }
  decisions.sort((a, b) => {
    const byObserved = compareUtf8(a.observedAt, b.observedAt);
    return byObserved !== 0 ? byObserved : compareUtf8(a.objectId, b.objectId);
  });
  return {
    filters: echoed,
    decisions,
    counts: { byStatus, byActor },
    malformed,
    total: decisions.length,
  };
}

// ---- review (transition) ---------------------------------------------------------

export interface ReviewDecisionInput {
  koId: string;
  to: ObjectStatus;
  actor: string;
  rationale: string;
  /** required by governance when `to === 'superseded'` */
  successorId?: string;
  /** injected record timestamp (tests/CLI passthrough); default now */
  capturedAt?: string;
}

export interface ReviewDecisionResult {
  object: KnowledgeObject;
  record: TransitionRecord;
  recordCreated: boolean;
}

/**
 * Human review of one decision: a governed status transition. `from` is read from the
 * store (a caller cannot declare a stale status), the transition must exist in
 * `ALLOWED_TRANSITIONS`, and the appended governance record carries
 * `<actor>: <rationale>`. The reviewed object's body, links and consumed classes are
 * never touched by this path.
 */
export function reviewDecision(
  store: KnowledgeStore,
  input: ReviewDecisionInput,
): ReviewDecisionResult {
  const actor = requireText(input.actor, 'actor');
  const rationale = requireText(input.rationale, 'rationale');
  const object = store.get(input.koId);
  if (!object) throw new Error(`review rejected: knowledge object not found: ${input.koId}`);
  const result = transitionObject(store, {
    koId: input.koId,
    from: object.status,
    to: input.to,
    reason: `${actor}: ${rationale}`,
    successorId: input.successorId,
    capturedAt: input.capturedAt,
  });
  return { object: result.object, record: result.record, recordCreated: result.recordCreated };
}
