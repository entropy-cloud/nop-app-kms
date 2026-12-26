// src/confirmations.ts — T3 (requirements-traceability design §5.3): the
// `confirmation-v1` contract for human confirmations of requirements / acceptance
// criteria. A confirmation is a `decision`-typed knowledge object in its own provenance
// namespace (`confirmation:<authority>`), encoded with the shared `<key>: <JSON>` line
// body and linked `derived-from → targetObjectId` — the record/encoding pattern follows
// src/decision-records.ts (consumed, not modified).
//
// Module contract (decisions recorded here per repo convention):
//
// 1. Closed field set. A confirmation record carries EXACTLY the §5.3(1) fields
//    (`record-format` is written, never read from input): logicalKey, targetObjectId,
//    targetContentHash, acRefs, verdict, actor, rationale, observedAt, evidence,
//    attestation (+ the write-path-only `supersedes`). Any unknown input key is a
//    rejection (`unknown-field`), never silently dropped.
// 2. Honest rejection reasons. Every violated clause surfaces as a
//    {@link ConfirmationError} with a machine-readable `reason` from the closed
//    {@link CONFIRMATION_REJECT_REASONS} set; the CLI reports the reason per record and
//    mints NOTHING for that record. Validation never partially writes.
// 3. Trust boundary (§5.3(6), recorded verbatim in the CLI usage text): KMS does NOT
//    authenticate humans. `actor`/`attestation` authenticity is guaranteed upstream by
//    the source review process / CI credentials; an agent with local shell access that
//    forges a trusted producer identity can still write — a documented residual risk
//    and process violation, surfaced through provenance/attestation, never claimed
//    cryptographically unbreakable. The module enforces only what is mechanical:
//    `actor: human:` prefix, attestation syntax + blob presence, manual-evidence,
//    producer allowlist (operator config; default empty = reject everything).
// 4. Query-side derivation ({@link deriveConfirmation}, {@link reviewStateFor}) is
//    read-only and stateless: every confirmation state is computed from the stored
//    objects at query time — there is no second status table, no verified.lock, and no
//    write path on this module beyond {@link recordConfirmation}. `coverage.verified`
//    is never interpreted as confirmation; the two summaries live on separate fields.
//
// Owner docs: docs/design/nop-platform-knowledge-governance-design.md,
// docs/design/knowledge-surface-epistemics.md, docs/architecture/knowledge-query.md,
// docs/architecture/api-response-conventions.md.

import { sha256Hex } from './blobs.ts';
import { parseDecisionBody } from './decision-records.ts';
import { compareUtf8 } from './knowledge-report.ts';
import {
  isKoId,
  type AcceptanceRef,
  type KnowledgeObject,
} from './knowledge-objects.ts';
import type { KnowledgeStore } from './knowledge-store.ts';
import { resolveRequirementVersion } from './traceability.ts';

/** Object type carrier of a confirmation (shared `decision` type, own namespace). */
export const CONFIRMATION_TYPE = 'decision' as const;

/** Body marker; also the CLI stdout envelope `schema` value. */
export const CONFIRMATION_FORMAT = 'confirmation-v1';

/** Provenance namespace claimed by this module's writer. */
export const CONFIRMATION_SOURCE_PREFIX = 'confirmation:';

export const CONFIRMATION_VERDICTS = ['confirm', 'reject', 'revoke'] as const;
export type ConfirmationVerdict = (typeof CONFIRMATION_VERDICTS)[number];

export const CONFIRMATION_STATES = ['confirmed', 'partial', 'unconfirmed', 'conflict'] as const;
export type ConfirmationState = (typeof CONFIRMATION_STATES)[number];

export const REVIEW_STATES = ['current', 'pending-review', 'unconfirmed', 'conflict'] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

/** The closed rejection-reason set (§5.3(1)/(4)/(6); registered in
 *  docs/architecture/api-response-conventions.md). */
export const CONFIRMATION_REJECT_REASONS = [
  'unknown-field',
  'producer-not-allowed',
  'target-not-found',
  'invalid-target-object-id',
  'target-content-hash-mismatch',
  'logical-key-mismatch',
  'logical-key-not-allowed',
  'empty-ac-refs',
  'ac-ref-star-mixed',
  'invalid-ac-ref',
  'unknown-acceptance-ref',
  'invalid-verdict',
  'actor-not-human',
  'invalid-rationale',
  'invalid-observed-at',
  'invalid-evidence',
  'evidence-required',
  'attestation-syntax',
  'attestation-blob-missing',
  'invalid-supersedes',
  'invalid-record',
] as const;
export type ConfirmationRejectReason = (typeof CONFIRMATION_REJECT_REASONS)[number];

/** The closed input field set (body lines are written from this set, `record-format`
 *  included; `supersedes` is a write-path input that becomes a typed link, not a body
 *  line). */
export const CONFIRMATION_INPUT_FIELDS: readonly string[] = [
  'logicalKey',
  'targetObjectId',
  'targetContentHash',
  'acRefs',
  'verdict',
  'actor',
  'rationale',
  'observedAt',
  'evidence',
  'attestation',
  'supersedes',
];

/** Rejection carrying a closed-set machine reason (§5.3: 拒绝该条并报告原因). */
export class ConfirmationError extends Error {
  readonly reason: ConfirmationRejectReason;
  constructor(reason: ConfirmationRejectReason, message: string) {
    super(message);
    this.name = 'ConfirmationError';
    this.reason = reason;
  }
}

// ---- canonical JSON ------------------------------------------------------------

function sortedJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJsonValue);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort(compareUtf8))
      out[key] = sortedJsonValue((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/** Object keys UTF-8 sorted, no whitespace (§5.3(1) contentHash input encoding). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortedJsonValue(value));
}

function sortRefs(refs: string[]): string[] {
  return [...new Set(refs)].sort(compareUtf8);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ATTESTATION_RE = /^[A-Za-z0-9._-]+:[A-Za-z0-9._:-]+:[0-9a-f]{64}$/;
const ACTOR_RE = /^human:\S+$/;

// ---- normalization -------------------------------------------------------------

/** The normalized, validated confirmation payload (closed field set, all rules applied). */
export interface NormalizedConfirmation {
  /** null when the target has no logicalKey (the body always writes null) */
  logicalKey: string | null;
  targetObjectId: string;
  targetContentHash: string;
  /** normalized: `["*"]` or deduped UTF-8-sorted concrete refs */
  acRefs: string[];
  verdict: ConfirmationVerdict;
  actor: string;
  rationale: string;
  observedAt: string;
  /** deduped UTF-8-sorted blobRefs / evidence URIs */
  evidence: string[];
  attestation: string;
  /** authority of the TARGET logicalKey, else `unversioned` (provenance.sourcePath) */
  authority: string;
}

/**
 * Validate one confirmation input against the target object in the store (§5.3(1)/(4)):
 * closed fields, target existence + content hash, logicalKey three-state rule, acRefs
 * normalization + acceptanceRefs subset rule, verdict/actor/rationale/observedAt
 * syntax, evidence manual-coverage rule, attestation syntax + blob presence. Pure
 * validation + normalization: mints nothing.
 */
export function normalizeConfirmation(
  store: KnowledgeStore,
  input: Record<string, unknown>,
): NormalizedConfirmation {
  for (const key of Object.keys(input))
    if (!(CONFIRMATION_INPUT_FIELDS as readonly string[]).includes(key))
      throw new ConfirmationError('unknown-field', `unknown confirmation field: ${key}`);
  const targetObjectId = input.targetObjectId;
  if (typeof targetObjectId !== 'string' || !isKoId(targetObjectId))
    throw new ConfirmationError(
      'invalid-target-object-id',
      `targetObjectId must be a ko_<32hex> id (got '${String(targetObjectId)}')`,
    );
  const target = store.get(targetObjectId);
  if (!target)
    throw new ConfirmationError('target-not-found', `target object not found: ${targetObjectId}`);
  const targetContentHash = input.targetContentHash;
  if (
    typeof targetContentHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(targetContentHash) ||
    targetContentHash !== target.provenance.contentHash
  )
    throw new ConfirmationError(
      'target-content-hash-mismatch',
      `targetContentHash must equal the target object's provenance.contentHash (${target.provenance.contentHash})`,
    );
  // logicalKey three-state rule: keyed target → required AND equal; key-less target →
  // omitted or null (the body uniformly writes null).
  let logicalKey: string | null;
  if (target.logicalKey) {
    if (input.logicalKey !== target.logicalKey)
      throw new ConfirmationError(
        'logical-key-mismatch',
        `logicalKey must equal the target's logicalKey '${target.logicalKey}' (got '${String(input.logicalKey)}')`,
      );
    logicalKey = target.logicalKey;
  } else {
    if (input.logicalKey !== undefined && input.logicalKey !== null)
      throw new ConfirmationError(
        'logical-key-not-allowed',
        `target has no logicalKey — logicalKey must be omitted or null (got '${String(input.logicalKey)}')`,
      );
    logicalKey = null;
  }
  const acRefs = normalizeAcRefs(input.acRefs, target);
  if (!(CONFIRMATION_VERDICTS as readonly string[]).includes(input.verdict as string))
    throw new ConfirmationError(
      'invalid-verdict',
      `verdict must be one of ${CONFIRMATION_VERDICTS.join('|')} (got '${String(input.verdict)}')`,
    );
  const actor = input.actor;
  if (typeof actor !== 'string' || !ACTOR_RE.test(actor))
    throw new ConfirmationError(
      'actor-not-human',
      `actor must carry the human: prefix with a non-empty id (got '${String(actor)}')`,
    );
  const rationale = input.rationale;
  if (typeof rationale !== 'string' || rationale.trim() === '')
    throw new ConfirmationError('invalid-rationale', 'rationale must be a non-empty string');
  const observedAt = input.observedAt;
  if (
    typeof observedAt !== 'string' ||
    !observedAt.includes('T') ||
    Number.isNaN(Date.parse(observedAt))
  )
    throw new ConfirmationError(
      'invalid-observed-at',
      'observedAt must be an ISO 8601 timestamp string (e.g. 2026-12-25T09:00:00Z)',
    );
  const evidence = normalizeEvidence(input.evidence);
  if (requiresManualEvidence(target, acRefs) && evidence.length === 0)
    throw new ConfirmationError(
      'evidence-required',
      'evidence must carry at least one entry when the confirmation covers a manual acceptanceRef (["*"] covers manual items too)',
    );
  const attestation = input.attestation;
  if (typeof attestation !== 'string' || !ATTESTATION_RE.test(attestation))
    throw new ConfirmationError(
      'attestation-syntax',
      'attestation must match <pipeline>:<runId>:<sha256> (^[A-Za-z0-9._-]+:[A-Za-z0-9._:-]+:[0-9a-f]{64}$)',
    );
  const attestationHash = attestation.split(':').pop()!;
  if (!store.blobs.has(attestationHash))
    throw new ConfirmationError(
      'attestation-blob-missing',
      `attestation product bytes are not in the blob store: ${attestationHash}`,
    );
  const authority = target.logicalKey ? target.logicalKey.slice(0, target.logicalKey.indexOf(':')) : 'unversioned';
  return {
    logicalKey,
    targetObjectId,
    targetContentHash,
    acRefs,
    verdict: input.verdict as ConfirmationVerdict,
    actor,
    rationale,
    observedAt,
    evidence,
    attestation,
    authority,
  };
}

function normalizeAcRefs(raw: unknown, target: KnowledgeObject): string[] {
  let refs: string[];
  if (raw === undefined) refs = ['*'];
  else if (Array.isArray(raw)) {
    if (raw.length === 0)
      throw new ConfirmationError('empty-ac-refs', 'acRefs must not be an empty array');
    if (raw.includes('*') && raw.length > 1)
      throw new ConfirmationError(
        'ac-ref-star-mixed',
        'the "*" ref must not be mixed with concrete refs',
      );
    for (const ref of raw)
      if (typeof ref !== 'string' || ref.trim() === '')
        throw new ConfirmationError(
          'invalid-ac-ref',
          `acRefs entries must be non-empty strings (got '${String(ref)}')`,
        );
    refs = sortRefs(raw as string[]);
  } else
    throw new ConfirmationError('invalid-ac-ref', 'acRefs must be an array of ref strings');
  // §5.3(4): a target that declares acceptanceRefs accepts only `*` or a subset.
  if (target.acceptanceRefs !== undefined && !refs.includes('*')) {
    const declared = new Set(target.acceptanceRefs.map((a: AcceptanceRef) => a.ref));
    for (const ref of refs)
      if (!declared.has(ref))
        throw new ConfirmationError(
          'unknown-acceptance-ref',
          `acRefs ref '${ref}' is not declared by the target's acceptanceRefs`,
        );
  }
  return refs;
}

function normalizeEvidence(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw))
    throw new ConfirmationError('invalid-evidence', 'evidence must be an array of blobRefs or evidence URIs');
  for (const item of raw)
    if (typeof item !== 'string' || item.trim() === '')
      throw new ConfirmationError(
        'invalid-evidence',
        `evidence entries must be non-empty strings (got '${String(item)}')`,
      );
  return sortRefs(raw as string[]);
}

/** True when the confirmation's scope covers at least one `manual` acceptanceRef of the
 *  target (["*"] covers manual items too) — then evidence must be non-empty. */
function requiresManualEvidence(target: KnowledgeObject, acRefs: string[]): boolean {
  if (target.acceptanceRefs === undefined) return false;
  const covered = (ref: AcceptanceRef): boolean =>
    acRefs.includes('*') || acRefs.includes(ref.ref);
  return target.acceptanceRefs.some((ref: AcceptanceRef) => ref.verification === 'manual' && covered(ref));
}

// ---- write path ----------------------------------------------------------------

export interface RecordConfirmationInput extends Record<string, unknown> {
  targetObjectId: string;
  targetContentHash: string;
  verdict: string;
  actor: string;
  rationale: string;
  observedAt: string;
  attestation: string;
  /** ko id of the superseded confirmation record (write-path-only; becomes a link) */
  supersedes?: string;
}

export interface RecordConfirmationResult {
  object: KnowledgeObject;
  /** false when identical content already existed (dedupe no-op) */
  created: boolean;
}

function jsonLine(key: string, value: unknown): string {
  return `${key}: ${JSON.stringify(value)}`;
}

/**
 * Write one `confirmation-v1` object (§5.3(1)/(2)): deterministic title/status/
 * provenance/body, `contentHash = sha256(canonicalJson(payload))` over the contract
 * field set, one `derived-from → targetObjectId` link, and — when `supersedes` names an
 * existing confirmation record — one resolved `supersedes` link to it. Identical
 * content is a dedupe no-op through `put()` (`created:false`); different
 * rationale/observedAt mint a NEW object (history is never overwritten). Re-confirming
 * the same target/scope appends a new record — pass `supersedes` to retire the old one.
 *
 * The producer allowlist check is the CALLER's (CLI/operator config) — this function
 * requires a non-empty producer string only; the trusted-producer gate lives in
 * `ingestConfirmations`.
 */
export function recordConfirmation(
  store: KnowledgeStore,
  input: RecordConfirmationInput,
  opts: { producer: string },
): RecordConfirmationResult {
  if (typeof opts.producer !== 'string' || opts.producer.trim() === '')
    throw new ConfirmationError('invalid-record', 'producer must be a non-empty string');
  const normalized = normalizeConfirmation(store, input);
  let supersededId: string | undefined;
  if (input.supersedes !== undefined) {
    const raw = input.supersedes;
    if (typeof raw !== 'string' || !isKoId(raw) || raw === normalized.targetObjectId)
      throw new ConfirmationError('invalid-supersedes', `supersedes must be a ko id (got '${String(raw)}')`);
    const prior = store.get(raw);
    if (!prior || !prior.provenance.sourcePath.startsWith(CONFIRMATION_SOURCE_PREFIX))
      throw new ConfirmationError(
        'invalid-supersedes',
        `supersedes target is not an existing confirmation record: ${String(raw)}`,
      );
    supersededId = raw;
  }
  const body = [
    jsonLine('record-format', CONFIRMATION_FORMAT),
    jsonLine('logicalKey', normalized.logicalKey),
    jsonLine('targetObjectId', normalized.targetObjectId),
    jsonLine('targetContentHash', normalized.targetContentHash),
    jsonLine('acRefs', normalized.acRefs),
    jsonLine('verdict', normalized.verdict),
    jsonLine('actor', normalized.actor),
    jsonLine('rationale', normalized.rationale),
    jsonLine('observedAt', normalized.observedAt),
    jsonLine('evidence', normalized.evidence),
    jsonLine('attestation', normalized.attestation),
  ].join('\n');
  const contentHash = sha256Hex(
    canonicalJson({
      logicalKey: normalized.logicalKey,
      targetObjectId: normalized.targetObjectId,
      targetContentHash: normalized.targetContentHash,
      acRefs: normalized.acRefs,
      verdict: normalized.verdict,
      actor: normalized.actor,
      rationale: normalized.rationale,
      observedAt: normalized.observedAt,
      evidence: normalized.evidence,
      attestation: normalized.attestation,
    }),
  );
  const { object, created } = store.put({
    type: CONFIRMATION_TYPE,
    title: `confirmation :: ${normalized.targetObjectId} :: ${normalized.acRefs.join(',')}`,
    status: 'accepted',
    provenance: {
      sourcePath: `${CONFIRMATION_SOURCE_PREFIX}${normalized.authority}`,
      contentHash,
      capturedAt: normalized.observedAt,
      producer: opts.producer,
    },
    body,
    links: [
      { type: 'derived-from', to: normalized.targetObjectId },
      ...(supersededId ? [{ type: 'supersedes' as const, to: supersededId }] : []),
    ],
  });
  return { object, created };
}

// ---- ingest orchestrator (the restricted write channel, §5.3(6)) ---------------

export interface IngestRecordResult {
  index: number;
  ok: boolean;
  /** closed-set rejection reason; present only when ok=false */
  reason?: ConfirmationRejectReason;
  /** error detail message; present only when ok=false */
  message?: string;
  objectId?: string;
  created?: boolean;
}

export interface IngestConfirmationsResult {
  producer: string;
  accepted: number;
  rejected: number;
  results: IngestRecordResult[];
}

/**
 * The restricted ingestion channel (§5.3(6)): validate the producer against the
 * operator-configured trusted allowlist (an empty allowlist rejects EVERY record — the
 * honest default), then validate + write each record independently; one bad record is
 * rejected with its reason and never blocks the others. Write-only: this module offers
 * no query/derivation output — the query faces read the stored objects directly.
 */
export function ingestConfirmations(
  store: KnowledgeStore,
  opts: {
    producer: string;
    allowlist: readonly string[];
    records: unknown;
  },
): IngestConfirmationsResult {
  const producer = opts.producer;
  if (typeof producer !== 'string' || producer.trim() === '')
    throw new ConfirmationError('invalid-record', 'producer must be a non-empty string');
  if (!Array.isArray(opts.records))
    throw new ConfirmationError('invalid-record', 'records must be an array of confirmation records');
  const allowlist = new Set(opts.allowlist);
  const results: IngestRecordResult[] = [];
  let accepted = 0;
  let rejected = 0;
  for (let i = 0; i < opts.records.length; i++) {
    const record = opts.records[i];
    if (!allowlist.has(producer)) {
      rejected += 1;
      results.push({
        index: i,
        ok: false,
        reason: 'producer-not-allowed',
        message: `producer '${producer}' is not in the operator-configured trusted allowlist (an empty allowlist rejects every record)`,
      });
      continue;
    }
    if (!isPlainObject(record)) {
      rejected += 1;
      results.push({
        index: i,
        ok: false,
        reason: 'invalid-record',
        message: 'record must be a JSON object',
      });
      continue;
    }
    try {
      const { object, created } = recordConfirmation(
        store,
        record as RecordConfirmationInput,
        { producer },
      );
      accepted += 1;
      results.push({ index: i, ok: true, objectId: object.id, created });
    } catch (e) {
      rejected += 1;
      if (e instanceof ConfirmationError)
        results.push({ index: i, ok: false, reason: e.reason, message: e.message });
      else
        results.push({ index: i, ok: false, reason: 'invalid-record', message: String((e as Error).message || e) });
    }
  }
  return { producer, accepted, rejected, results };
}

// ---- read side -----------------------------------------------------------------

export interface ParsedConfirmation {
  objectId: string;
  status: string;
  logicalKey: string | null;
  targetObjectId: string;
  targetContentHash: string;
  acRefs: string[];
  verdict: string;
  actor: string;
  rationale: string;
  observedAt: string;
  evidence: string[];
  attestation: string;
  /** resolved supersedes link targets (ko ids), UTF-8 sorted */
  supersedes: string[];
}

/**
 * Read every well-formed `confirmation-v1` object (provenance namespace
 * `confirmation:*`), sorted `(observedAt, objectId)` ascending — the shared candidate
 * feed for the query-side derivations. Namespace objects with a missing marker,
 * malformed body line, or missing required field are dropped as malformed damage
 * (honest visibility rule of the decision-records pattern is preserved by the CLI
 * report channel; the derivation simply reads the well-formed feed).
 */
export function listConfirmations(store: KnowledgeStore): ParsedConfirmation[] {
  const records: ParsedConfirmation[] = [];
  for (const object of store.list({ type: CONFIRMATION_TYPE })) {
    if (!object.provenance.sourcePath.startsWith(CONFIRMATION_SOURCE_PREFIX)) continue;
    const parsed = parseDecisionBody(object.body);
    if (parsed.format !== CONFIRMATION_FORMAT || parsed.malformed > 0) continue;
    const f = parsed.fields;
    const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
    const targetObjectId = str(f.targetObjectId);
    const targetContentHash = str(f.targetContentHash);
    const verdict = str(f.verdict);
    const actor = str(f.actor);
    const rationale = str(f.rationale);
    const observedAt = str(f.observedAt);
    const attestation = str(f.attestation);
    if (!targetObjectId || !targetContentHash || !verdict || !actor || rationale === null)
      continue;
    if (!observedAt || !attestation) continue;
    if (!Array.isArray(f.acRefs) || !f.acRefs.every((r) => typeof r === 'string')) continue;
    if (!Array.isArray(f.evidence) || !f.evidence.every((r) => typeof r === 'string')) continue;
    if (!(f.logicalKey === null || typeof f.logicalKey === 'string')) continue;
    records.push({
      objectId: object.id,
      status: object.status,
      logicalKey: f.logicalKey as string | null,
      targetObjectId,
      targetContentHash,
      acRefs: f.acRefs as string[],
      verdict,
      actor,
      rationale,
      observedAt,
      evidence: f.evidence as string[],
      attestation,
      supersedes: object.links
        .filter((l) => l.type === 'supersedes' && l.resolved)
        .map((l) => l.to)
        .sort(compareUtf8),
    });
  }
  records.sort((a, b) => {
    const byObserved = compareUtf8(a.observedAt, b.observedAt);
    return byObserved !== 0 ? byObserved : compareUtf8(a.objectId, b.objectId);
  });
  return records;
}

// ---- effective-verdict / scope derivation (§5.3(3)/(4)) ------------------------

export interface ConfirmationConflict {
  scope: string;
  confirmations: { objectId: string; verdict: string; observedAt: string }[];
}

export interface ConfirmationLatestEntry {
  objectId: string;
  actor: string;
  verdict: string;
  acRefs: string[];
  observedAt: string;
  rationale: string;
  evidence: string[];
}

/** §5.3(5) response shape (traceability.confirmation). */
export interface ConfirmationSummary {
  targetRequirementId: string;
  requirementKey?: string;
  state: ConfirmationState;
  confirmedRefs: string[];
  unconfirmedRefs: string[];
  conflicts: ConfirmationConflict[];
  latest: ConfirmationLatestEntry[];
}

/** Candidates for one target version: accepted namespace confirmations whose
 *  derived-from resolves to the target and whose pinned content hash matches. */
function candidatesFor(store: KnowledgeStore, target: KnowledgeObject): ParsedConfirmation[] {
  return listConfirmations(store).filter(
    (c) =>
      c.status === 'accepted' &&
      c.targetObjectId === target.id &&
      c.targetContentHash === target.provenance.contentHash,
  );
}

function covers(record: ParsedConfirmation, scope: string): boolean {
  return record.acRefs.includes('*') || record.acRefs.includes(scope);
}

/** Transitive in-candidate supersedes closure: the candidate ids reachable FROM `start`
 *  over resolved supersedes links (start → … → target) within the candidate set. */
function supersedesReachMap(candidates: ParsedConfirmation[]): Map<string, Set<string>> {
  const byId = new Map(candidates.map((c) => [c.objectId, c]));
  const reach = new Map<string, Set<string>>();
  const reaches = (start: ParsedConfirmation): Set<string> => {
    const cached = reach.get(start.objectId);
    if (cached) return cached;
    const acc = new Set<string>();
    const stack = [...start.supersedes];
    while (stack.length) {
      const node = stack.pop()!;
      if (acc.has(node) || !byId.has(node)) continue;
      acc.add(node);
      for (const next of byId.get(node)!.supersedes) stack.push(next);
    }
    reach.set(start.objectId, acc);
    return acc;
  };
  for (const c of candidates) reaches(c);
  return reach;
}

// §5.3(3) supersedes exclusion is PER SCOPE: a covering record A is excluded for scope S
// only when a candidate B that ALSO covers S reaches A over the supersedes chain — a
// superseding record that does not cover S retires nothing on S.
function liveRecordsForScope(
  covering: ParsedConfirmation[],
  reach: Map<string, Set<string>>,
): ParsedConfirmation[] {
  return covering.filter(
    (c) => !covering.some((b) => b.objectId !== c.objectId && reach.get(b.objectId)!.has(c.objectId)),
  );
}

function sortForVerdict(records: ParsedConfirmation[]): ParsedConfirmation[] {
  return [...records].sort((a, b) => {
    const byObserved = compareUtf8(a.observedAt, b.observedAt);
    return byObserved !== 0 ? byObserved : compareUtf8(a.objectId, b.objectId);
  });
}

/** §5.3(3) conflict window is ANY observedAt: every tie group of live records at equal
 *  `observedAt` carrying ≥ 2 distinct verdicts makes the scope a conflict — the merged
 *  tie records are reported; `effective` is still the (observedAt, objectId) last record
 *  for callers that need the ordering verdict alongside the conflict flag. */
function scopeVerdictFor(
  scope: string,
  covering: ParsedConfirmation[],
  reach: Map<string, Set<string>>,
): { effective: ParsedConfirmation | null; conflict: ConfirmationConflict | null } {
  if (covering.length === 0) return { effective: null, conflict: null };
  const live = sortForVerdict(liveRecordsForScope(covering, reach));
  const effective = live.length > 0 ? live[live.length - 1]! : null;
  const tieGroups = new Map<string, ParsedConfirmation[]>();
  for (const c of live) {
    const group = tieGroups.get(c.observedAt) ?? [];
    group.push(c);
    tieGroups.set(c.observedAt, group);
  }
  const conflicted = [...tieGroups.values()]
    .filter((group) => new Set(group.map((c) => c.verdict)).size > 1)
    .flat();
  const conflict: ConfirmationConflict | null =
    conflicted.length > 0
      ? {
          scope,
          confirmations: sortForVerdict(conflicted).map((c) => ({
            objectId: c.objectId,
            verdict: c.verdict,
            observedAt: c.observedAt,
          })),
        }
      : null;
  return { effective, conflict };
}

/**
 * Derive the `confirmation` summary of one requirement object at query time
 * (§5.3(3)/(4)/(5)) — read-only, no second status surface. Scope denominator = the
 * target's declared `acceptanceRefs` refs, else the requirement-level `*`.
 */
export function deriveConfirmation(store: KnowledgeStore, requirementId: string): ConfirmationSummary {
  const target = store.get(requirementId);
  if (!target) throw new Error(`deriveConfirmation: requirement object not found: ${requirementId}`);
  const declared = target.acceptanceRefs?.map((a: AcceptanceRef) => a.ref) ?? null;
  const denominator = declared ? sortRefs(declared) : ['*'];
  const candidates = candidatesFor(store, target);
  const reach = supersedesReachMap(candidates);
  // §5.3(3) `latest` is also per-scope honest: a record survives in `latest` when it is
  // NOT superseded-excluded for at least one scope it covers (a record retired only on
  // one scope stays visible for the scopes it still answers).
  const latest: ConfirmationLatestEntry[] = candidates
    .filter((c) =>
      c.acRefs.some(
        (ref) =>
          (ref === '*' || denominator.includes(ref)) &&
          !liveRecordsForScope(
            candidates.filter((o) => covers(o, ref)),
            reach,
          ).every((l) => l.objectId !== c.objectId),
      ),
    )
    .map((c) => ({
      objectId: c.objectId,
      actor: c.actor,
      verdict: c.verdict,
      acRefs: c.acRefs,
      observedAt: c.observedAt,
      rationale: c.rationale,
      evidence: c.evidence,
    }));
  const conflicts: ConfirmationConflict[] = [];
  const confirmedScopes = new Set<string>();
  const conflictScopes = new Set<string>();
  for (const scope of denominator) {
    const covering = candidates.filter((c) => covers(c, scope));
    const { effective, conflict } = scopeVerdictFor(scope, covering, reach);
    if (conflict) {
      conflictScopes.add(scope);
      conflicts.push({ ...conflict, scope });
    } else if (effective && effective.verdict === 'confirm') confirmedScopes.add(scope);
  }
  const state: ConfirmationState = conflicts.length > 0
    ? 'conflict'
    : confirmedScopes.size === denominator.length
      ? 'confirmed'
      : confirmedScopes.size > 0
        ? 'partial'
        : 'unconfirmed';
  // confirmedRefs: requirement-level `*` confirmed without a declared denominator →
  // ["*"]; with a denominator → the confirmed concrete refs, UTF-8 sorted.
  const confirmedRefs = declared
    ? sortRefs([...confirmedScopes])
    : confirmedScopes.size === denominator.length
      ? ['*']
      : [];
  // unconfirmedRefs: denominator scopes not confirmed; conflict scopes also land here.
  const unconfirmedRefs = declared
    ? sortRefs(denominator.filter((s) => !confirmedScopes.has(s)))
    : confirmedRefs.length === 1 && confirmedRefs[0] === '*'
      ? []
      : ['*'];
  return {
    targetRequirementId: target.id,
    ...(target.logicalKey ? { requirementKey: target.logicalKey } : {}),
    state,
    confirmedRefs,
    unconfirmedRefs,
    conflicts: conflicts.sort((a, b) => compareUtf8(a.scope, b.scope)),
    latest,
  };
}

// ---- reviewState (§5.3(4)) -----------------------------------------------------

/**
 * Derive `reviewState` for the queried requirement object: `conflict` when the key
 * resolution is a conflict or any scope conflicts; `current` when the queried object is
 * the key's unique current accepted vertex and every scope is confirmed;
 * `pending-review` when the object is the current vertex, not confirmed/conflict, and
 * some earlier accepted version (reachable over the supersedes chain) once held a valid
 * confirmation for at least one currently-missing scope; everything else (non-current
 * object, key-less object without confirmation, partial with no confirming history,
 * no confirmations at all) is `unconfirmed`. A key-less object is its own single
 * version — it can be `current`, never `pending-review` (no supersedes chain to walk).
 */
export function reviewStateFor(
  store: KnowledgeStore,
  requirement: Pick<KnowledgeObject, 'id' | 'logicalKey'>,
  summary: ConfirmationSummary,
): ReviewState {
  if (summary.state === 'conflict') return 'conflict';
  let isCurrent: boolean;
  let earlierIds: string[] = [];
  if (requirement.logicalKey) {
    const resolution = resolveRequirementVersion(store, requirement.logicalKey);
    if (resolution.state === 'logical-key-conflict') return 'conflict';
    isCurrent = resolution.state === 'resolved' && resolution.requirementId === requirement.id;
    if (isCurrent) earlierIds = earlierAcceptedVersions(store, requirement.logicalKey, requirement.id);
  } else {
    isCurrent = true; // a key-less object is its own single version
  }
  if (isCurrent && summary.state === 'confirmed') return 'current';
  if (isCurrent && summary.state !== 'confirmed' && summary.unconfirmedRefs.length > 0) {
    const missing = new Set(summary.unconfirmedRefs);
    for (const earlierId of earlierIds) {
      const earlier = store.get(earlierId);
      if (!earlier) continue;
      if (hadValidConfirmationFor(store, earlier, missing)) return 'pending-review';
    }
  }
  return 'unconfirmed';
}

/** Accepted versions of the same key reachable from `currentId` over resolved supersedes
 *  links (the "earlier accepted versions" of §5.3(4) pending-review). */
function earlierAcceptedVersions(
  store: KnowledgeStore,
  logicalKey: string,
  currentId: string,
): string[] {
  const candidates = store
    .list({ type: 'requirement', status: 'accepted' })
    .filter((o) => o.logicalKey === logicalKey && o.id !== currentId);
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const acc = new Set<string>();
  const stack = (store.get(currentId)?.links ?? [])
    .filter((l) => l.type === 'supersedes' && l.resolved && byId.has(l.to))
    .map((l) => l.to);
  while (stack.length) {
    const node = stack.pop()!;
    if (acc.has(node)) continue;
    acc.add(node);
    for (const link of byId.get(node)!.links)
      if (link.type === 'supersedes' && link.resolved && byId.has(link.to)) stack.push(link.to);
  }
  return [...acc].sort(compareUtf8);
}

/** True when some per-scope-live `confirm` confirmation of the earlier version covers a
 *  currently-missing scope ("曾对至少一个当前缺失 scope 有有效确认") — the same per-scope
 *  supersedes-exclusion rule as {@link deriveConfirmation}. */
function hadValidConfirmationFor(
  store: KnowledgeStore,
  earlier: KnowledgeObject,
  missing: Set<string>,
): boolean {
  const candidates = candidatesFor(store, earlier);
  const reach = supersedesReachMap(candidates);
  const scopes = [...missing].sort(compareUtf8);
  return scopes.some((scope) => {
    const live = liveRecordsForScope(
      candidates.filter((c) => covers(c, scope)),
      reach,
    );
    return live.some((c) => c.verdict === 'confirm');
  });
}
