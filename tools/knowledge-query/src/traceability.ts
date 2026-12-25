// src/traceability.ts — WI7 traceability chain derivation and validation over the WI1
// knowledge-object store (contract: docs/design/nop-platform-knowledge-governance-design.md
// §2.3 anchor protocol + §2.4 typed links; §3 assigns the /v1 + canonical query surface to WI8).
//
// PUBLIC INTERNAL API (frozen per plan Phase 3 — the only surface a successor may rely on):
//   - `TRACEABILITY_GAP_KINDS` / `TraceabilityGapKind` — the closed gap taxonomy
//     `unimplemented | untested | unresolved-link | degraded-anchor`.
//   - `TraceabilityGap`, `TraceabilityChainLeg`, `TraceabilityChainResult` — the honest
//     chain envelope types.
//   - `traceabilityChain(store, requirementId, opts?)` — the chain query helper
//     (async; a requirement id that does not exist is the ONE error case, caller
//     mistake; a chain with missing legs is never an error).
//   - `writeEvidenceBackedLink(store, fromId, link, evidenceText)` — stores the evidence
//     text as a blob (`src/blobs.ts` content hash) and writes the typed link with
//     `evidence: <blobRef>` through the WI3 `addLink` write path (consumed, not modified).
//
// BOUNDARY: internal traceability API only. No HTTP/router/MCP/openapi/v1 wiring exists
// here or may be added here. WI8 PROMOTION TRIGGER: when the WI8 plan activates, its
// endpoint modules WRAP these exports (`/v1/traceability/*` adapters over canonical
// operations); no logic moves and no transport seam is added to this module.
//
// Gap-taxonomy Decision (plan Phase 1): missing chain legs are QUERY RESULTS, not errors
// (design §2.4 "缺失本身是查询结果而非错误"), so every degenerate leg becomes a typed
// `TraceabilityGap` entry carrying the missing leg, its expected target class, and a
// truthful reason. Rejected alternative: status-code-style error returns for missing legs
// — rejected because it would make partial chains indistinguishable from caller mistakes
// and force every consumer to catch instead of read; the taxonomy may be extended
// additively for WI9 report kinds. The taxonomy intentionally diverges from design §3's
// WI8 query kinds (`stale-anchor`): WI8 may map `degraded-anchor` → its own surface
// kinds without logic moves (review finding, accepted).
//
// Absent fingerprint mode (design §2.3, shipped state): anchor legs compose through the
// WI6 `code-anchor.ts` surface with the injected `NopCodeResolver` seam (tests only;
// shipped default `null`). A leg whose anchor resolves only in degraded absent mode is
// marked `degraded-anchor` WITHOUT dropping the chain, and NO code path here can ever
// report fingerprint state `matched` while the external resolver is absent — `matched`
// becomes reachable only through the live WI10 seam client, exactly as in `code-anchor.ts`.

import {
  isKoId,
  isWellFormedAnchorRef,
  type AcceptanceRef,
  type AnchorKind,
  type KnowledgeObject,
  type ResolvedLink,
  type TypedLinkType,
} from './knowledge-objects.ts';
import { parseTestResultV1, type TestResultOutcome } from './producers.ts';
import type { KnowledgeStore } from './knowledge-store.ts';
import {
  ABSENT_RESOLVER_REASON,
  ABSENT_RESOURCE_PATH_RESOLVER_REASON,
  type AnchorResolution,
  type GraphFingerprintState,
  type NopCodeResolver,
  type ResourcePathResolver,
} from './code-anchor.ts';
import type { BlobPutResult } from './blobs.ts';
import { deriveConfirmation, reviewStateFor, type ConfirmationSummary, type ReviewState } from './confirmations.ts';

// ---- closed gap taxonomy -------------------------------------------------------

export const TRACEABILITY_GAP_KINDS = [
  'unimplemented',
  'untested',
  'unresolved-link',
  'degraded-anchor',
] as const;

export type TraceabilityGapKind = (typeof TRACEABILITY_GAP_KINDS)[number];

/** Expected target class of a chain leg (what the missing/degraded leg should point at).
 *  T8: anchor legs are named `<anchorKind>-anchor` (additive extension beyond
 *  `code-symbol-anchor`, including `resource-path-anchor`). */
export type TraceabilityLegTarget =
  | `${AnchorKind}-anchor`
  | 'ko-id'
  | 'test-result-object'
  | 'source-object';

export interface TraceabilityGap {
  kind: TraceabilityGapKind;
  /** the missing/degraded leg: the typed link type, or the anchor leg itself */
  leg: TypedLinkType | `${AnchorKind}-anchor`;
  expectedTarget: TraceabilityLegTarget;
  /** truthful reason; never a fabricated resolution */
  reason: string;
  /** the link target / anchor ref the gap is about, when one exists */
  ref?: string;
}

// ---- chain envelope ------------------------------------------------------------

/** T8: stored-anchor legs are `<anchorKind>-anchor` — generic over every anchor kind. */
export type AnchorLegName = `${AnchorKind}-anchor`;

export type ChainLegName = 'implements' | 'verifies' | 'derived-from' | AnchorLegName;

export interface TraceabilityChainLeg {
  leg: ChainLegName;
  direction: 'outgoing' | 'incoming' | 'stored-anchor';
  /** the ko id at the leg's source (incoming legs) */
  fromId?: string;
  /** the ko id / anchor ref at the leg's target */
  to: string;
  /** true only when the link target existed at write time (anchor legs: see `anchor`) */
  resolved: boolean;
  /** present when the leg composes an anchor through the WI6 resolution surface */
  anchor?: AnchorResolution;
  /** ALL distinct evidence blobRefs of the leg's matching links — always present,
   *  UTF-8 sorted and deduped (T7: requirements-traceability-design §4.1) */
  evidenceRefs: string[];
  /** evidence blobRef carried by the typed link, when present (design §2.4);
   *  the `evidenceRefs[0]` projection, absent when the leg carries no evidence */
  evidence?: string;
}

export interface TraceabilityChainResult {
  requirementId: string;
  /** the requirement's logical key, echoed when the object carries one (T1 §2.2(5)) */
  requirementKey?: string;
  /** exhaustive per-object version state over the shared resolver (T1 §2.2(5)) */
  versionState: RequirementVersionState;
  chain: TraceabilityChainLeg[];
  gaps: TraceabilityGap[];
  /** derived from REAL legs only — a degraded anchor still counts as implemented
   *  (the reference exists); only a missing or unresolvable leg flips the boolean */
  coverage: { implemented: boolean; verified: boolean };
  /** aggregate over resolved anchor legs per `code-anchor.ts` semantics:
   *  `stale` beats `matched` beats `absent`; `absent` is the shipped state */
  fingerprintState: GraphFingerprintState;
  /** T2 normalized test facts (requirements-traceability design §5.2(2)): the resolved
   *  `test-result` verifiers of this requirement. `coverage.verified` semantics are
   *  UNCHANGED — consumers must read `verification` for outcomes, never equate
   *  `verified=true` with tests passing. */
  verification: VerificationSummary;
  /** T6 (requirements-traceability design §2.3): the requirement's declared acceptance
   *  denominator echoed verbatim from its object metadata, so callers can check the AC
   *  denominator. Absent when the requirement declares no sidecar — absence stays
   *  absence, no denominator is ever faked. */
  acceptanceRefs?: AcceptanceRef[];
  /** T3 (requirements-traceability design §5.3(5)): human-confirmation summary derived
   *  at query time from the stored `confirmation-v1` objects — never a second status
   *  surface. `coverage.verified` is NEVER interpreted as confirmation. */
  confirmation: ConfirmationSummary;
  /** T3: `current | pending-review | unconfirmed | conflict`, derived per §5.3(4). */
  reviewState: ReviewState;
}

/** One deduped test fact in `verification.tests[]` (T2 §5.2(2)): v1 objects carry their
 *  normalized body fields; legacy (non-v1) objects map honestly to
 *  `{outcome: 'unknown', acs: [], rawEvidence: bodyHash}` — the body blob hash. */
export interface VerificationTestEntry {
  objectId: string;
  outcome: TestResultOutcome;
  acs: string[];
  rawEvidence: string;
}

export interface VerificationSummary {
  tests: VerificationTestEntry[];
  /** counts over `tests[]` — the closed four-key outcome histogram */
  outcomes: { passed: number; failed: number; skipped: number; unknown: number };
}

const CHAIN_LINK_TYPES: ReadonlySet<TypedLinkType> = new Set([
  'implements',
  'verifies',
  'derived-from',
]);

// ---- anchor-ref composition ----------------------------------------------------

function isNopCodeRef(ref: string): boolean {
  return typeof ref === 'string' && ref.startsWith('nop-code:');
}

function isVfsRef(ref: string): boolean {
  return typeof ref === 'string' && ref.startsWith('vfs:');
}

async function resolveNopCodeRef(
  ref: string,
  resolver: NopCodeResolver | null,
): Promise<AnchorResolution> {
  if (!resolver) {
    return {
      ref,
      kind: 'code-symbol',
      status: 'degraded',
      fingerprintState: 'absent',
      confidence: 'heuristic',
      reason: ABSENT_RESOLVER_REASON,
    };
  }
  let found: Awaited<ReturnType<NopCodeResolver['lookupSymbol']>>;
  try {
    found = await resolver.lookupSymbol(ref);
  } catch (error) {
    return {
      ref,
      kind: 'code-symbol',
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: 'heuristic',
      reason: `nop-code resolver failed for ${ref}: ${String((error as Error).message || error).slice(0, 200)}`,
    };
  }
  if (!found.found) {
    return {
      ref,
      kind: 'code-symbol',
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: 'heuristic',
      reason: `nop-code symbol not found in the external graph: ${ref}`,
    };
  }
  // a link-level ref carries no stored graphFingerprint to compare — degraded heuristic,
  // never matched (same rule as `code-anchor.ts` for fingerprint-less anchors).
  return {
    ref,
    kind: 'code-symbol',
    status: 'degraded',
    fingerprintState: 'absent',
    confidence: 'heuristic',
    symbolPath: found.path,
  reason:
    'link-level anchor ref carries no stored graphFingerprint to compare against the live graph',
  };
}

async function resolveVfsRef(
  ref: string,
  resourcePathResolver: ResourcePathResolver | null,
): Promise<AnchorResolution> {
  const base = { ref, kind: 'resource-path' as AnchorKind };
  if (!resourcePathResolver) {
    // T8 unresolved mode: a missing resource-path resolver is reported honestly —
    // the ref is never claimed resolved and never silently skipped.
    return {
      ...base,
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: 'heuristic',
      reason: ABSENT_RESOURCE_PATH_RESOLVER_REASON,
    };
  }
  let found: Awaited<ReturnType<ResourcePathResolver['lookupResource']>>;
  try {
    found = await resourcePathResolver.lookupResource(ref);
  } catch (error) {
    return {
      ...base,
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: 'heuristic',
      reason: `resource-path resolver failed for ${ref}: ${String((error as Error).message || error).slice(0, 200)}`,
    };
  }
  if (!found.found) {
    return {
      ...base,
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: 'heuristic',
      reason: `resource path not found by the injected resolver: ${ref}`,
    };
  }
  // a link-level vfs ref carries no stored fingerprint to compare, and a hit without
  // a resourceHash is equally incomparable — degraded heuristic, never matched.
  return {
    ...base,
    status: 'degraded',
    fingerprintState: 'absent',
    confidence: 'heuristic',
    symbolPath: found.path,
    reason:
      found.resourceHash === undefined
        ? 'resolved resource carries no resourceHash to compare against the stored fingerprint'
        : 'link-level anchor ref carries no stored resource fingerprint to compare against the resolved resource',
  };
}

/**
 * T8 scheme dispatch for link-level (and reverse-lookup) anchor refs: `nop-code:` goes
 * through {@link NopCodeResolver}, `vfs:` through {@link ResourcePathResolver}; any
 * other scheme stays an honest unresolved fact.
 * T4: exported for `impact.ts` (the impact traversal reuses the same resolution seam;
 * no logic duplicated).
 */
export async function resolveAnchorRef(
  ref: string,
  resolvers: {
    resolver: NopCodeResolver | null;
    resourcePathResolver: ResourcePathResolver | null;
  },
): Promise<AnchorResolution> {
  if (isVfsRef(ref)) return resolveVfsRef(ref, resolvers.resourcePathResolver);
  if (isNopCodeRef(ref)) return resolveNopCodeRef(ref, resolvers.resolver);
  return {
    ref,
    kind: 'code-symbol',
    status: 'unresolved',
    fingerprintState: 'absent',
    confidence: 'heuristic',
    reason: `anchor ref scheme has no resolver seam in this checkout; kept unresolved: ${ref}`,
  };
}

function unresolvedReasonFor(obj: KnowledgeObject, link: ResolvedLink): string {
  const entry = obj.unresolvedLinks.find((u) => u.type === link.type && u.to === link.to);
  if (!entry) return `link did not resolve at write time: ${link.type} → ${link.to}`;
  return entry.reason === 'self-link'
    ? `self-link rejected as resolved: ${link.type} → ${link.to}`
    : `link target not found in the store: ${link.type} → ${link.to}`;
}

// ---- leg aggregation (T7: requirements-traceability-design §4.1) ---------------
//
// All directions merge into ONE leg per logical key `(direction, source.id?, type, to)`:
// `evidenceRefs` unions every matching link's evidence (UTF-8 sorted, deduped),
// `resolved` is true when ANY matching link resolved, and unresolved links still reach
// the gap channel link by link (aggregation never hides an unresolved write).

interface LegAccumulator {
  leg: ChainLegName;
  direction: TraceabilityChainLeg['direction'];
  fromId?: string;
  to: string;
  resolved: boolean;
  anchor?: AnchorResolution;
  evidence: Set<string>;
}

function legKey(
  direction: TraceabilityChainLeg['direction'],
  leg: ChainLegName,
  fromId: string | undefined,
  to: string,
): string {
  return `${direction}|${fromId ?? ''}|${leg}|${to}`;
}

// ---- chain derivation ----------------------------------------------------------

/**
 * Chain query helper (design §2.4): requirement —implements→ anchor(code-symbol)
 * ←verifies— test-result, plus derived-from legs, over stored objects. Missing legs are
 * typed gaps, never errors; the ONLY error is a requirement id that does not exist.
 */
export async function traceabilityChain(
  store: KnowledgeStore,
  requirementId: string,
  opts: {
    resolver?: NopCodeResolver | null;
    resourcePathResolver?: ResourcePathResolver | null;
  } = {},
): Promise<TraceabilityChainResult> {
  const requirement = store.get(requirementId);
  if (!requirement)
    throw new Error(`traceabilityChain: requirement object not found: ${requirementId}`);
  const resolver = opts.resolver ?? null;
  const resourcePathResolver = opts.resourcePathResolver ?? null;
  const legs = new Map<string, LegAccumulator>();
  const pushLeg = (
    leg: ChainLegName,
    direction: TraceabilityChainLeg['direction'],
    to: string,
    legOpts: { fromId?: string; resolved: boolean; anchor?: AnchorResolution; evidence?: string },
  ): void => {
    const key = legKey(direction, leg, legOpts.fromId, to);
    const existing = legs.get(key);
    if (!existing) {
      legs.set(key, {
        leg,
        direction,
        ...(legOpts.fromId ? { fromId: legOpts.fromId } : {}),
        to,
        resolved: legOpts.resolved,
        ...(legOpts.anchor ? { anchor: legOpts.anchor } : {}),
        evidence: new Set(legOpts.evidence ? [legOpts.evidence] : []),
      });
      return;
    }
    // merge into the same logical leg: any resolved link wins, evidence unions
    if (legOpts.resolved) existing.resolved = true;
    if (legOpts.evidence) existing.evidence.add(legOpts.evidence);
  };
  const chainOf = (): TraceabilityChainLeg[] =>
    [...legs.values()].map((a) => {
      const evidenceRefs = [...a.evidence].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
      return {
        leg: a.leg,
        direction: a.direction,
        ...(a.fromId ? { fromId: a.fromId } : {}),
        to: a.to,
        resolved: a.resolved,
        ...(a.anchor ? { anchor: a.anchor } : {}),
        evidenceRefs,
        ...(evidenceRefs.length ? { evidence: evidenceRefs[0] } : {}),
      };
    });
  const gaps: TraceabilityGap[] = [];

  // Stored anchors of every kind (T8: `resource-path` no longer silently skipped),
  // resolved through the WI6 surface + the T8 resource-path seam (absent-mode default).
  const anchorResult = await store.resolveAnchors(requirementId, {
    resolver,
    resourcePathResolver,
  });
  const resolutionByRef = new Map<string, AnchorResolution>();
  for (const resolution of anchorResult.resolutions) {
    // generic `<anchorKind>-anchor` leg mapping (review decision: not hardcoded to two
    // kinds — biz-method/orm-field have no resolver and present as unresolved)
    const anchorLeg = `${resolution.kind}-anchor` as AnchorLegName;
    resolutionByRef.set(resolution.ref, resolution);
    pushLeg(anchorLeg, 'stored-anchor', resolution.ref, {
      resolved: resolution.status !== 'unresolved',
      anchor: resolution,
    });
    if (resolution.status === 'unresolved') {
      gaps.push({
        kind: 'unresolved-link',
        leg: anchorLeg,
        expectedTarget: anchorLeg,
        reason: resolution.reason,
        ref: resolution.ref,
      });
    } else if (resolution.status === 'degraded' || resolution.fingerprintState === 'absent') {
      gaps.push({
        kind: 'degraded-anchor',
        leg: anchorLeg,
        expectedTarget: anchorLeg,
        reason: resolution.reason,
        ref: resolution.ref,
      });
    }
  }

  let implemented = false;

  // Outgoing chain links of the requirement (implements / derived-from). Everything
  // else (supersedes | affects | cites) is NOT part of the chain and is ignored, not
  // misclassified.
  for (const link of requirement.links) {
    if (!CHAIN_LINK_TYPES.has(link.type)) continue;
    if (link.type === 'implements') {
      if (isKoId(link.to)) {
        pushLeg('implements', 'outgoing', link.to, {
          resolved: link.resolved,
          evidence: link.evidence,
        });
        if (link.resolved) implemented = true;
        else {
          gaps.push({
            kind: 'unresolved-link',
            leg: 'implements',
            expectedTarget: 'ko-id',
            reason: unresolvedReasonFor(requirement, link),
            ref: link.to,
          });
        }
      } else if (isWellFormedAnchorRef(link.to)) {
        const resolution =
          resolutionByRef.get(link.to) ??
          (await resolveAnchorRef(link.to, { resolver, resourcePathResolver }));
        pushLeg('implements', 'outgoing', link.to, {
          resolved: resolution.status !== 'unresolved',
          anchor: resolution,
          evidence: link.evidence,
        });
        if (resolution.status === 'unresolved') {
          gaps.push({
            kind: 'unresolved-link',
            leg: 'implements',
            expectedTarget: `${resolution.kind}-anchor`,
            reason: resolution.reason,
            ref: link.to,
          });
        } else {
          // the anchor reference exists; a degraded fingerprint does not drop the leg
          implemented = true;
          if (resolution.status === 'degraded' || resolution.fingerprintState === 'absent') {
            gaps.push({
              kind: 'degraded-anchor',
              leg: 'implements',
              expectedTarget: `${resolution.kind}-anchor`,
              reason: resolution.reason,
              ref: link.to,
            });
          }
        }
      } else {
        gaps.push({
          kind: 'unresolved-link',
          leg: 'implements',
          expectedTarget: 'code-symbol-anchor',
          reason: `implements target is neither a ko id nor a well-formed anchor ref: ${link.to}`,
          ref: link.to,
        });
      }
      continue;
    }
    // outgoing derived-from
    pushLeg('derived-from', 'outgoing', link.to, {
      resolved: link.resolved,
      evidence: link.evidence,
    });
    if (!link.resolved) {
      gaps.push({
        kind: 'unresolved-link',
        leg: 'derived-from',
        expectedTarget: 'ko-id',
        reason: unresolvedReasonFor(requirement, link),
        ref: link.to,
      });
    }
  }

  // Incoming verifies / derived-from legs (test-result —verifies→ requirement;
  // design/plan —derived-from→ requirement). T7: incoming legs merge by
  // `(direction, source.id, type, to)` — the baseline `(source.id, link.type, link.to)`
  // dedupe that silently dropped later evidence is replaced by an evidence union.
  //
  // T2 source consistency (design §5.2(3)): `verified` counts ONLY resolved `verifies`
  // links whose source object is `type=test-result`. Any other source type produces an
  // `unresolved-link` gap and NEVER contributes to coverage — and because the verdict is
  // computed from the verifier SET after the full traversal (not a running boolean), a
  // later non-test-result link can no longer reset an earlier verified=true (the
  // baseline order-dependence defect is eliminated).
  const verifierIds = new Set<string>();
  for (const source of store.list({ linkTarget: requirementId })) {
    for (const link of source.links) {
      if (link.to !== requirementId || !CHAIN_LINK_TYPES.has(link.type)) continue;
      pushLeg(link.type as ChainLegName, 'incoming', requirementId, {
        fromId: source.id,
        resolved: link.resolved,
        evidence: link.evidence,
      });
      if (link.type === 'verifies') {
        if (link.resolved) {
          if (source.type === 'test-result') verifierIds.add(source.id);
          else
            gaps.push({
              kind: 'unresolved-link',
              leg: 'verifies',
              expectedTarget: 'test-result-object',
              reason: `verifies link originates from a ${source.type} object, not a test-result: ${source.id}`,
              ref: source.id,
            });
        } else {
          gaps.push({
            kind: 'unresolved-link',
            leg: 'verifies',
            expectedTarget: 'test-result-object',
            reason: `incoming verifies link stored unresolved at write time (source ${source.id})`,
            ref: source.id,
          });
        }
      } else if (!link.resolved) {
        gaps.push({
          kind: 'unresolved-link',
          leg: link.type,
          expectedTarget: 'source-object',
          reason: `incoming ${link.type} link stored unresolved at write time (source ${source.id})`,
          ref: source.id,
        });
      }
    }
  }
  const verified = verifierIds.size > 0;

  if (!implemented)
    gaps.push({
      kind: 'unimplemented',
      leg: 'implements',
      expectedTarget: 'code-symbol-anchor',
      reason: `requirement ${requirementId} has no resolved implements leg (no implements link targeting an existing ko id or a resolvable anchor ref)`,
    });
  if (!verified)
    gaps.push({
      kind: 'untested',
      leg: 'verifies',
      expectedTarget: 'test-result-object',
      reason: `requirement ${requirementId} has no resolved verifies leg from a test-result object`,
    });

  // T2 verification assembly (design §5.2(2)): deduped by objectId (multiple verifies
  // links from one object appear once — link evidence lives in T7 evidenceRefs), UTF-8
  // sorted for deterministic output. v1 objects project their normalized body fields;
  // legacy objects map to {outcome:'unknown', acs:[], rawEvidence: bodyHash}.
  const tests: VerificationTestEntry[] = [...verifierIds].sort().map((id) => {
    const obj = store.get(id)!;
    const v1 = parseTestResultV1(obj.body);
    return v1
      ? { objectId: id, outcome: v1.outcome, acs: v1.acs, rawEvidence: v1.rawEvidence }
      : { objectId: id, outcome: 'unknown' as const, acs: [] as string[], rawEvidence: obj.bodyHash };
  });
  const outcomes = { passed: 0, failed: 0, skipped: 0, unknown: 0 };
  for (const t of tests) outcomes[t.outcome] += 1;

  const confirmation = deriveConfirmation(store, requirementId);
  return {
    requirementId,
    ...(requirement.logicalKey ? { requirementKey: requirement.logicalKey } : {}),
    versionState: requirementVersionState(requirement, store),
    chain: chainOf(),
    gaps,
    coverage: { implemented, verified },
    fingerprintState: anchorResult.fingerprintState,
    verification: { tests, outcomes },
    confirmation,
    reviewState: reviewStateFor(store, requirement, confirmation),
    ...(requirement.acceptanceRefs !== undefined
      ? { acceptanceRefs: requirement.acceptanceRefs }
      : {}),
  };
}

// ---- evidence-backed link writer ----------------------------------------------

// ---- T1 version resolution (requirements-traceability design §2.2(4)/(5)) ------
//
// The ONE resolver shared by the query faces and the gaps/report rowsets. Candidates =
// type=requirement ∧ status=accepted ∧ same logicalKey; the partial order is the
// resolved `supersedes` transitive closure over the candidate set (only links whose
// target also belongs to the candidate set count). No cycle + exactly one vertex →
// selected; any cycle or ≠1 vertices → logical-key-conflict over ALL candidates (never
// a capture-time tiebreak). Empty candidate set → no-accepted-version when the key has
// any non-accepted object, else not-found. `vfs:...` refs are syntactically valid keys
// with no candidates — they resolve as not-found and are never stored as logicalKey.

export type RequirementVersionState =
  | 'current'
  | 'historical'
  | 'unaccepted'
  | 'conflict'
  | 'unversioned';

export type VersionConflictReason = 'multiple-accepted-vertices' | 'supersedes-cycle';

export interface RequirementVersionResolution {
  state: 'resolved' | 'logical-key-conflict' | 'no-accepted-version' | 'not-found';
  /** the selected accepted vertex (state = resolved) */
  requirementId?: string;
  /** conflict reason (state = logical-key-conflict) */
  reason?: VersionConflictReason;
  /** the accepted candidate ids, UTF-8 sorted (state = logical-key-conflict) */
  candidates?: string[];
}

/** Resolve the accepted version for one logical key — the shared query/report resolver. */
export function resolveRequirementVersion(
  store: KnowledgeStore,
  logicalKey: string,
): RequirementVersionResolution {
  const candidates = store
    .list({ type: 'requirement', status: 'accepted' })
    .filter((o) => o.logicalKey === logicalKey)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (candidates.length === 0) {
    const anyWithKey = store
      .list({ type: 'requirement' })
      .some((o) => o.logicalKey === logicalKey);
    return { state: anyWithKey ? 'no-accepted-version' : 'not-found' };
  }
  const ids = new Set(candidates.map((c) => c.id));
  // adjacency: A → B means "A supersedes B" (A reachable-to B ⇒ A supersedes B),
  // counting only resolved supersedes links whose target is itself a candidate
  const edges = new Map<string, string[]>();
  for (const c of candidates) {
    const outs = c.links
      .filter((l) => l.type === 'supersedes' && l.resolved && ids.has(l.to))
      .map((l) => l.to);
    edges.set(c.id, outs);
  }
  // transitive closure via DFS per node + cycle detection (gray-node back edge)
  const reaches = new Map<string, Set<string>>();
  let cycle = false;
  const visit = (start: string): Set<string> => {
    const cached = reaches.get(start);
    if (cached) return cached;
    const acc = new Set<string>();
    const stack: { node: string; seen: Set<string> }[] = [];
    for (const first of edges.get(start) ?? []) stack.push({ node: first, seen: new Set([start]) });
    while (stack.length) {
      const { node, seen } = stack.pop()!;
      if (seen.has(node)) {
        cycle = true; // back edge within the candidate subgraph
        continue;
      }
      if (acc.has(node)) continue;
      acc.add(node);
      const nextSeen = new Set(seen).add(node);
      for (const next of edges.get(node) ?? []) stack.push({ node: next, seen: nextSeen });
    }
    reaches.set(start, acc);
    return acc;
  };
  for (const c of candidates) visit(c.id);
  const vertices = candidates.filter((c) => !candidates.some((o) => o.id !== c.id && reaches.get(o.id)!.has(c.id)));
  if (cycle || vertices.length !== 1)
    return {
      state: 'logical-key-conflict',
      reason: cycle ? 'supersedes-cycle' : 'multiple-accepted-vertices',
      candidates: candidates.map((c) => c.id),
    };
  return { state: 'resolved', requirementId: vertices[0]!.id };
}

/** Exhaustive per-object versionState mapping (design §2.2(5)): unversioned (no key) →
 *  conflict (in a conflicted candidate set) → current (unique acyclic vertex) →
 *  historical (accepted/superseded under a key) → unaccepted (everything else). */
export function requirementVersionState(
  obj: Pick<KnowledgeObject, 'id' | 'status' | 'logicalKey'>,
  store: KnowledgeStore,
): RequirementVersionState {
  if (!obj.logicalKey) return 'unversioned';
  const resolution = resolveRequirementVersion(store, obj.logicalKey);
  if (resolution.state === 'logical-key-conflict' && resolution.candidates!.includes(obj.id))
    return 'conflict';
  if (resolution.state === 'resolved' && resolution.requirementId === obj.id) return 'current';
  if (obj.status === 'accepted' || obj.status === 'superseded') return 'historical';
  return 'unaccepted';
}


export interface EvidenceBackedLinkResult {
  link: ResolvedLink;
  /** false when the identical (type, to, evidence) link already existed (addLink no-op) */
  created: boolean;
  /** blob-store result for the evidence text (content-hash dedup comes free) */
  evidence: BlobPutResult;
}

/**
 * Design §2.4: typed links carry evidence URIs — the evidence text is stored as a
 * content-addressed blob and the typed link is written with `evidence: <blobRef>`
 * through the WI3 `addLink` write path. Idempotence inherits from both layers: an
 * identical blob is not rewritten and an identical (type, to, evidence) link is a
 * no-op (`created=false`).
 */
export function writeEvidenceBackedLink(
  store: KnowledgeStore,
  fromId: string,
  link: { type: TypedLinkType; to: string },
  evidenceText: string,
): EvidenceBackedLinkResult {
  const evidence = store.blobs.put(evidenceText);
  const written = store.addLink(fromId, { ...link, evidence: evidence.hash });
  return { link: written.link, created: written.created, evidence };
}
