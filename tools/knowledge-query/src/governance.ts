// src/governance.ts — WI3 object lifecycle governance + drift detection over the WI1
// knowledge-object store (contract: docs/design/nop-platform-knowledge-governance-design.md
// §2.3 degraded mode, §2.4 typed links, §4 governance loop).
//
// Module contract (documented here per repo convention; architecture surface documented
// with the CLI in docs/architecture/knowledge-query.md):
//
// - Append-record-as-objects Decision (plan prereqs): the transition log IS a set of
//   `decision`-type knowledge objects (`producer=wi3-governance`,
//   `sourcePath=ko:<id>`), not a parallel ledger — "one fact, one surface". Records are
//   never rewritten or deleted; there is no update or delete path. Rollback = delete
//   `wi3-governance`-producer objects. Because identity is content-addressed and
//   `capturedAt` is excluded from `canonicalIdentity`, a re-appended record with the
//   same body (same reason, same body `capturedAt`) dedups to the same id — record
//   bodies are immutable by construction.
//
// - Explicit-transition-reason Decision: `transitionObject` requires a non-empty
//   `reason` on every call; drift findings never flip statuses automatically (design §4
//   assigns the decision to humans/WI9). Illegal transitions and `from` mismatches are
//   rejected before any write happens.
//
// - transitionHistory ordering: the store's `list()` orders rows by content-hash id,
//   not capture time, so history reads the record bodies and sorts on the `capturedAt`
//   each record carries in its body.
//
// - Drift-findings-as-objects Decision: every drift finding is minted as a
//   `type=analysis-finding` object through the WI1 write path (`producer=wi3-drift`,
//   `sourcePath=ko-scan:<snapshotMarker>`), so findings enter the same retrieval/graph
//   system. Finding bodies carry no timestamps and no run-local state — only kind,
//   affected ko ids and observed-vs-expected values — so a re-run over an unchanged
//   store dedups to identical finding ids (content-addressed idempotence, like the
//   re-runnable check-doc-* scripts). The `absent` fingerprint mode (design §2.3) is
//   the expected degraded operating mode until the nop-entropy deep-analysis WI10
//   fingerprint source lands: `absent-fingerprint` findings are degraded-mode
//   visibility (minted as objects, exit 0 at the CLI), while `stale-anchor` /
//   `broken-link` are actionable violations.

import { sha256Hex } from './blobs.ts';
import type { KnowledgeStore } from './knowledge-store.ts';
import {
  isKoId,
  KNOWLEDGE_OBJECT_STATUSES,
  type KnowledgeObject,
  type ObjectStatus,
} from './knowledge-objects.ts';

// ---- Phase 1: status transitions -------------------------------------------------

/** Explicit allowed-transition table (plan Goals): `superseded` and `deprecated` are
 *  terminal except the one listed drift (`superseded→deprecated`). Anything not listed
 *  here is rejected — no implicit default transition. */
export const ALLOWED_TRANSITIONS: Record<ObjectStatus, readonly ObjectStatus[]> = {
  draft: ['accepted', 'superseded', 'deprecated'],
  accepted: ['superseded', 'deprecated'],
  superseded: ['deprecated'],
  deprecated: [],
};

export const GOVERNANCE_PRODUCER = 'wi3-governance';
export const DRIFT_PRODUCER = 'wi3-drift';

export interface TransitionInput {
  /** ko id of the object being transitioned */
  koId: string;
  /** the caller's believed current status — rejected on mismatch with the store */
  from: ObjectStatus;
  to: ObjectStatus;
  /** required human-entered justification; never defaulted */
  reason: string;
  /** required when `to === 'superseded'`: the successor object that supersedes `koId` */
  successorId?: string;
  /** fixed record timestamp (tests / CLI passthrough); default now */
  capturedAt?: string;
}

export interface TransitionRecord {
  /** the transition-record decision object's id */
  recordId: string;
  koId: string;
  from: ObjectStatus;
  to: ObjectStatus;
  reason: string;
  /** the record body's capturedAt (the sort key for history) */
  capturedAt: string;
}

export interface TransitionResult {
  /** the transitioned object with its new status */
  object: KnowledgeObject;
  /** the appended decision-type record (recordCreated=false = content-addressed dedup) */
  record: TransitionRecord;
  recordCreated: boolean;
  /** present only on `→ superseded`: the supersedes link written on the successor */
  backLink?: { to: string; resolved: boolean; created: boolean };
}

function parseTransitionBody(obj: KnowledgeObject): TransitionRecord {
  let body: unknown;
  try {
    body = JSON.parse(obj.body);
  } catch {
    throw new Error(`governance record ${obj.id} has a non-JSON body`);
  }
  const rec = body as {
    koId?: unknown;
    from?: unknown;
    to?: unknown;
    reason?: unknown;
    capturedAt?: unknown;
  };
  for (const key of ['koId', 'from', 'to', 'reason', 'capturedAt'] as const) {
    if (typeof rec[key] !== 'string')
      throw new Error(`governance record ${obj.id} body is missing string field '${key}'`);
  }
  return {
    recordId: obj.id,
    koId: rec.koId as string,
    from: rec.from as ObjectStatus,
    to: rec.to as ObjectStatus,
    reason: rec.reason as string,
    capturedAt: rec.capturedAt as string,
  };
}

/** Validate against the allowed-transition table and the object's current status, then
 *  flip the status (row retained apart from `status`), append exactly one
 *  `decision`-type record (`producer=wi3-governance`, `sourcePath=ko:<id>`), and on
 *  `→ superseded` write the `supersedes` typed link on the successor (new→old). The old
 *  object is retained, never deleted. All validation happens before any write. */
export function transitionObject(store: KnowledgeStore, input: TransitionInput): TransitionResult {
  if (typeof input.reason !== 'string' || input.reason.trim() === '')
    throw new Error('transition rejected: a non-empty reason is required on every call');
  if (
    !KNOWLEDGE_OBJECT_STATUSES.includes(input.from) ||
    !KNOWLEDGE_OBJECT_STATUSES.includes(input.to)
  )
    throw new Error(
      `transition rejected: unknown status (expected one of ${KNOWLEDGE_OBJECT_STATUSES.join(', ')})`,
    );
  const allowed = ALLOWED_TRANSITIONS[input.from];
  if (!allowed.includes(input.to))
    throw new Error(
      `transition rejected: ${input.from}→${input.to} is not an allowed transition (allowed: ${allowed.length ? allowed.join(', ') : 'none — terminal status'})`,
    );
  const object = store.get(input.koId);
  if (!object) throw new Error(`transition rejected: knowledge object not found: ${input.koId}`);
  if (object.status !== input.from)
    throw new Error(
      `transition rejected: ${input.koId} is currently '${object.status}', caller declared '${input.from}'`,
    );
  if (input.to === 'superseded') {
    if (!input.successorId)
      throw new Error(
        'transition rejected: → superseded requires a successorId (the successor object)',
      );
    if (!isKoId(input.successorId))
      throw new Error(`transition rejected: successorId '${input.successorId}' is not a ko_ id`);
    if (!store.has(input.successorId))
      throw new Error(`transition rejected: successor object not found: ${input.successorId}`);
  }

  store.setStatus(input.koId, input.to);

  const capturedAt = input.capturedAt ?? new Date().toISOString();
  const recordBody = JSON.stringify(
    {
      koId: input.koId,
      from: input.from,
      to: input.to,
      reason: input.reason,
      capturedAt,
    },
    null,
    2,
  );
  const put = store.put({
    type: 'decision',
    title: `transition ${input.koId} ${input.from}→${input.to}`,
    status: 'accepted',
    provenance: {
      sourcePath: `ko:${input.koId}`,
      contentHash: sha256Hex(recordBody),
      capturedAt,
      producer: GOVERNANCE_PRODUCER,
    },
    body: recordBody,
  });
  const record = parseTransitionBody(put.object);

  let backLink: TransitionResult['backLink'];
  if (input.to === 'superseded' && input.successorId) {
    const link = store.addLink(input.successorId, { type: 'supersedes', to: input.koId });
    backLink = { to: input.koId, resolved: link.link.resolved, created: link.created };
  }
  const updated = store.get(input.koId);
  if (!updated) throw new Error(`knowledge object vanished during transition: ${input.koId}`);
  return {
    object: updated,
    record,
    recordCreated: put.created,
    backLink,
  };
}

/** The object's transition records (decision objects from `wi3-governance` with
 *  `sourcePath=ko:<id>`), sorted by the `capturedAt` each record carries in its body —
 *  the store's `list()` orders by content-hash id, so the body timestamp is the only
 *  honest capture order. */
export function transitionHistory(store: KnowledgeStore, koId: string): TransitionRecord[] {
  const records = store
    .list({ type: 'decision' })
    .filter((o) => o.provenance.producer === GOVERNANCE_PRODUCER)
    .filter((o) => o.provenance.sourcePath === `ko:${koId}`)
    .map(parseTransitionBody);
  return records.sort((a, b) =>
    a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : 0,
  );
}

// ---- Phase 2: drift detection ----------------------------------------------------

export type DriftFindingKind = 'stale-anchor' | 'absent-fingerprint' | 'broken-link';

export interface DriftFinding {
  kind: DriftFindingKind;
  /** ko ids of the objects the finding is about (the checked object, not the target) */
  objectIds: string[];
  detail: Record<string, string>;
}

export interface DriftCheckInput {
  /** current graph fingerprint to compare anchored `graphFingerprint`s against; when
   *  omitted only absent-fingerprint findings are produced (no comparison basis) */
  currentFingerprint?: string;
  /** override the snapshot marker (default: deterministic hash over the store's object
   *  ids, so a re-run over an unchanged store mints identical finding ids) */
  snapshotMarker?: string;
  /** fixed finding timestamp (tests); default now — excluded from finding identity */
  capturedAt?: string;
}

export interface DriftFindingRef {
  id: string;
  kind: DriftFindingKind;
  /** true when this run minted the finding object; false = content-addressed dedup */
  created: boolean;
}

export interface DriftEnvelope {
  snapshotMarker: string;
  checkedAt: string;
  findings: DriftFindingRef[];
  minted: number;
  deduped: number;
  byKind: Record<DriftFindingKind, number>;
  /** kinds that drive a nonzero CLI exit (absent-fingerprint is degraded-mode visibility) */
  actionable: DriftFindingRef[];
}

/** Default snapshot marker: deterministic hash over the store's object ids, so the same
 *  store state always scans under the same marker and finding ids stay stable. Drift
 *  findings minted by previous runs (`wi3-drift` analysis-finding objects) are excluded
 *  from the hash — otherwise the first run's own output would change the second run's
 *  marker and break content-addressed idempotence. */
function defaultSnapshotMarker(store: KnowledgeStore): string {
  const ids = store
    .list()
    .filter((o) => !(o.type === 'analysis-finding' && o.provenance.producer === DRIFT_PRODUCER))
    .map((o) => o.id)
    .sort();
  return `scan-${sha256Hex(ids.join('\n')).slice(0, 12)}`;
}

function mintFinding(
  store: KnowledgeStore,
  snapshotMarker: string,
  capturedAt: string,
  finding: DriftFinding,
): DriftFindingRef {
  const body = JSON.stringify(
    { kind: finding.kind, ...finding.detail, objectIds: finding.objectIds },
    null,
    2,
  );
  const put = store.put({
    type: 'analysis-finding',
    title: `drift: ${finding.kind} ${finding.objectIds.join(',')}`,
    status: 'draft',
    provenance: {
      sourcePath: `ko-scan:${snapshotMarker}`,
      contentHash: sha256Hex(body),
      capturedAt,
      producer: DRIFT_PRODUCER,
    },
    body,
  });
  return { id: put.object.id, kind: finding.kind, created: put.created };
}

/** Both drift check families (design §4, check-doc-* pattern as a library module):
 *
 *  - Anchor-fingerprint staleness: every anchor with no `graphFingerprint` is an
 *    `absent-fingerprint` finding (the degraded design §2.3 mode — reported visibility,
 *    not an exception); with a supplied `currentFingerprint`, a mismatch is a
 *    `stale-anchor` finding carrying observed-vs-expected values.
 *  - Link-target validity: every `resolved=false` link (self-link or target missing at
 *    write time) and every link whose ko target no longer exists becomes a
 *    `broken-link` finding — self-links included.
 *
 *  Findings are minted as `analysis-finding` objects; the envelope reports
 *  minted/deduped counts and the actionable subset (`stale-anchor` / `broken-link`). */
export function checkDrift(store: KnowledgeStore, input: DriftCheckInput = {}): DriftEnvelope {
  const snapshotMarker = input.snapshotMarker ?? defaultSnapshotMarker(store);
  const checkedAt = input.capturedAt ?? new Date().toISOString();
  const findings: DriftFinding[] = [];

  for (const obj of store.list()) {
    for (const anchor of obj.anchors) {
      if (anchor.graphFingerprint === undefined) {
        findings.push({
          kind: 'absent-fingerprint',
          objectIds: [obj.id],
          detail: { anchorRef: anchor.ref, anchorKind: anchor.kind },
        });
      } else if (
        input.currentFingerprint !== undefined &&
        anchor.graphFingerprint !== input.currentFingerprint
      ) {
        findings.push({
          kind: 'stale-anchor',
          objectIds: [obj.id],
          detail: {
            anchorRef: anchor.ref,
            anchorKind: anchor.kind,
            observed: anchor.graphFingerprint,
            expected: input.currentFingerprint,
          },
        });
      }
    }
    for (const link of obj.links) {
      const vanished = isKoId(link.to) && !store.has(link.to);
      if (link.resolved && !vanished) continue;
      const unresolvedReason = obj.unresolvedLinks.find(
        (u) => u.type === link.type && u.to === link.to,
      )?.reason;
      findings.push({
        kind: 'broken-link',
        objectIds: [obj.id],
        detail: {
          linkType: link.type,
          linkTarget: link.to,
          reason: vanished ? 'target-no-longer-exists' : (unresolvedReason ?? 'unknown'),
        },
      });
    }
  }

  const refs = findings.map((f) => mintFinding(store, snapshotMarker, checkedAt, f));
  const byKind: Record<DriftFindingKind, number> = {
    'stale-anchor': 0,
    'absent-fingerprint': 0,
    'broken-link': 0,
  };
  for (const ref of refs) byKind[ref.kind] += 1;
  const actionable = refs.filter((r) => r.kind === 'stale-anchor' || r.kind === 'broken-link');
  return {
    snapshotMarker,
    checkedAt,
    findings: refs,
    minted: refs.filter((r) => r.created).length,
    deduped: refs.filter((r) => !r.created).length,
    byKind,
    actionable,
  };
}
