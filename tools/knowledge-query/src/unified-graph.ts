// src/unified-graph.ts — WI15 unified graph query surface (design
// docs/design/nop-platform-knowledge-governance-design.md §6 图统一 + §7 risk 4;
// plan docs/plans/nop-platform-knowledge-governance/2026-12-18-wi15-unified-graph-plan.md).
//
// One typed envelope joining the two authorities through anchor refs ONLY:
//   - KMS object graph  (knowledge authority) — the existing `graph.ts` loaders +
//     `graphNeighbors`, consumed UNCHANGED; never re-walked or reshaped here.
//   - nop-code graph    (code authority, external nop-entropy deep-analysis WI8/WI10)
//     — reachable ONLY through the named `NopCodeResolver` seam in `code-anchor.ts`
//     via `resolveObjectAnchors`; this module composes, it duplicates no resolution
//     or graph-walk logic.
// The two graphs are never physically merged into one table/store; each keeps its
// own authority and its own fingerprint (design §6).
//
// Fingerprint provenance (design §7 risk 4): every anchor-side result entry carries
// `fingerprintState` always and, ONLY when a live resolver produced the value, the
// observed `graphFingerprint` at query time. Invariant enforced in code: provenance
// is derived solely from live-resolver outputs — a stored anchor fingerprint alone
// can never mint `matched` or a fingerprint value; with `resolver: null` only
// `absent` + the truthful `ABSENT_RESOLVER_REASON` are reachable. For a stale
// mismatch BOTH values stay visible (stored vs live, design §2.3).
//
// Shipped default stays degraded absent mode (`resolver: null`/unset): the envelope
// reports `fingerprintState: 'absent'`, carries no fingerprint values and no
// code-graph segment, and routes everything through the honest `gaps` channel —
// `degraded-anchor` is a typed gap, never an error (mapping doc §8). There is no
// stub, fake, or auto-configured resolver anywhere in the shipped path.

import {
  ABSENT_RESOLVER_REASON,
  resolveObjectAnchors,
  type AnchorResolution,
  type CodeAnchorDeps,
  type GraphFingerprintState,
  type NopCodeResolver,
} from './code-anchor.ts';
import {
  graphNeighbors,
  type GraphEdge,
  type GraphNode,
  type GraphQuery,
  type LoadedGraph,
} from './graph.ts';
import type { UnresolvedEvidence } from './evidence.ts';

/** degradation tag mirroring the deepsearch `cross-code-graph` node's absent mode. */
export const UNIFIED_GRAPH_ABSENT_TAG = 'code-graph-absent';

// ---- unified envelope contract ---------------------------------------------------

/** typed gap kinds — the honest channel; a gap is a query result, never an error. */
export type UnifiedGapKind =
  'unresolved-anchor' | 'degraded-anchor' | 'absent-resolver' | 'graph-node-miss';

export interface UnifiedGap {
  kind: UnifiedGapKind;
  reason: string;
}

/**
 * Per-result fingerprint provenance (design §7 risk 4): `fingerprintState` is always
 * present; `graphFingerprint` is present ONLY when a live resolver produced the value
 * at query time. `source` names where the provenance came from.
 */
export interface FingerprintProvenance {
  fingerprintState: GraphFingerprintState;
  /** observed at query time by a live resolver; NEVER present without one */
  graphFingerprint?: string;
  source: 'live-resolver' | 'absent-mode';
  reason: string;
}

/**
 * Code-graph-side results — present ONLY when a live resolver produced them.
 * For a stale mismatch both values stay visible (design §2.3).
 */
export interface CodeGraphSide {
  symbolPath: string;
  /** live value from the resolver lookup */
  graphFingerprint: string;
  /** stored value the anchor carried; present only for the stale comparison */
  storedGraphFingerprint?: string;
}

export interface UnifiedAnchorResolution extends AnchorResolution {
  /** always present provenance (state; value only when live-resolver produced) */
  provenance: FingerprintProvenance;
  /** present ONLY when a live resolver resolved the symbol */
  codeGraph?: CodeGraphSide;
}

export interface UnifiedGraphEnvelope {
  koId: string;
  /**
   * KMS-side graph result, exactly as the existing `graph.ts` neighbor surface
   * produces it (node + traversed nodes/edges + truncation flag); null when no
   * graph was supplied or the target node is missing (then a `graph-node-miss`
   * gap explains why — never a fabricated subgraph).
   */
  kmsGraph: {
    node: GraphNode;
    nodes: GraphNode[];
    edges: GraphEdge[];
    truncated: boolean;
  } | null;
  /** anchor side: per-resolution status/fingerprintState from `code-anchor.ts` */
  anchors: {
    koId: string;
    /** aggregate over the object's nop-code anchors (stale beats matched beats absent) */
    fingerprintState: GraphFingerprintState;
    resolutions: UnifiedAnchorResolution[];
    unresolved: UnresolvedEvidence[];
  };
  /** envelope-level provenance over the anchor side (state always; value only live) */
  fingerprintProvenance: FingerprintProvenance;
  /** honest gaps channel: unresolved anchors, degraded anchors, absent resolver, KMS misses */
  gaps: UnifiedGap[];
  /** machine-readable degradation tags; `code-graph-absent` in the shipped default */
  degraded: string[];
}

export interface UnifiedGraphQueryInput {
  /** the knowledge-object id the query anchors on */
  koId: string;
  /** target node id in the KMS graph (defaults to `koId`) */
  nodeId?: string;
  /** KMS-side graph, already loaded through the existing `graph.ts` loaders */
  graph?: LoadedGraph | null;
  objectStore?: CodeAnchorDeps['objectStore'];
  /** injected ONLY at the named seam; null/absent = shipped degraded absent mode */
  resolver?: NopCodeResolver | null;
  depth?: number;
  kinds?: string[] | null;
  limit?: number;
}

// ---- provenance derivation (invariant enforcement) -------------------------------

/**
 * Derive provenance from a resolution. `code-anchor.ts` can only emit
 * `matched`/`stale` (and a `graphFingerprint` value) from a live resolver hit, so a
 * state/value without `resolver` behind it is a contract violation — clamped to the
 * truthful absent form with an enforcement gap rather than passed through.
 */
function provenanceFor(
  r: AnchorResolution,
  resolver: NopCodeResolver | null,
): { provenance: FingerprintProvenance; enforced?: string } {
  const liveEligible = resolver !== null && r.graphFingerprint !== undefined;
  if (!liveEligible) {
    const provenance: FingerprintProvenance = {
      fingerprintState: 'absent',
      source: 'absent-mode',
      reason: r.reason,
    };
    const enforced =
      r.fingerprintState !== 'absent'
        ? `provenance invariant enforced: resolution claimed ${r.fingerprintState} without a live resolver value; clamped to absent`
        : undefined;
    return { provenance, enforced };
  }
  return {
    provenance: {
      fingerprintState: r.fingerprintState,
      graphFingerprint: r.graphFingerprint,
      source: 'live-resolver',
      reason: r.reason,
    },
  };
}

function codeGraphSideFor(
  r: AnchorResolution,
  storedGraphFingerprint?: string,
): CodeGraphSide | undefined {
  if (r.symbolPath === undefined || r.graphFingerprint === undefined) return undefined;
  return {
    symbolPath: r.symbolPath,
    graphFingerprint: r.graphFingerprint,
    ...(storedGraphFingerprint !== undefined ? { storedGraphFingerprint } : {}),
  };
}

// ---- the unified query -----------------------------------------------------------

export async function unifiedGraphQuery(
  input: UnifiedGraphQueryInput,
): Promise<UnifiedGraphEnvelope> {
  const resolver = input.resolver ?? null;
  const objectStore = input.objectStore ?? null;
  const gaps: UnifiedGap[] = [];
  const degraded: string[] = [];

  // KMS side — existing `graph.ts` surface, consumed unchanged.
  let kmsGraph: UnifiedGraphEnvelope['kmsGraph'] = null;
  if (input.graph) {
    const q: GraphQuery = {
      depth: input.depth ?? 1,
      kinds: input.kinds ? new Set(input.kinds) : null,
      limit: input.limit ?? 10,
    };
    const res = graphNeighbors(input.graph, input.nodeId ?? input.koId, q);
    if (res) {
      kmsGraph = { node: res.node, nodes: res.nodes, edges: res.edges, truncated: res.truncated };
    } else {
      gaps.push({
        kind: 'graph-node-miss',
        reason: `kms graph node not found: ${input.nodeId ?? input.koId}`,
      });
    }
  }

  // Anchor side — through the existing seam; unknown ids and unresolvable anchors
  // surface in `unresolved`, never as fabricated hits and never as throws.
  const anchorResult = await resolveObjectAnchors(input.koId, { objectStore, resolver });

  // stored fingerprint values, for the stale both-values-visible provenance
  const obj = objectStore ? objectStore.get(input.koId) : null;
  const storedByRef = new Map<string, string>();
  for (const a of obj?.anchors ?? []) {
    if (a.graphFingerprint !== undefined) storedByRef.set(a.ref, a.graphFingerprint);
  }

  const resolutions: UnifiedAnchorResolution[] = [];
  for (const r of anchorResult.resolutions) {
    const { provenance, enforced } = provenanceFor(r, resolver);
    if (enforced) gaps.push({ kind: 'degraded-anchor', reason: enforced });
    resolutions.push({
      ...r,
      provenance,
      ...(r.fingerprintState === 'stale' && storedByRef.get(r.ref) !== undefined
        ? { codeGraph: codeGraphSideFor(r, storedByRef.get(r.ref)) }
        : { codeGraph: codeGraphSideFor(r) }),
    });
    if (r.status === 'degraded') {
      gaps.push({ kind: 'degraded-anchor', reason: r.reason });
    }
  }

  for (const u of anchorResult.unresolved) {
    gaps.push({ kind: 'unresolved-anchor', reason: u.reason });
  }
  if (!resolver) {
    gaps.push({ kind: 'absent-resolver', reason: ABSENT_RESOLVER_REASON });
    degraded.push(UNIFIED_GRAPH_ABSENT_TAG);
  }

  // envelope-level provenance: a single value only when live matched resolutions
  // observed one identical fingerprint; stale keeps BOTH values per-resolution above.
  const matchedValues = new Set(
    resolutions
      .filter(
        (r) => r.fingerprintState === 'matched' && r.provenance.graphFingerprint !== undefined,
      )
      .map((r) => r.provenance.graphFingerprint as string),
  );
  let envelopeProvenance: FingerprintProvenance;
  if (anchorResult.fingerprintState === 'matched' && matchedValues.size === 1) {
    const value = [...matchedValues][0];
    envelopeProvenance = {
      fingerprintState: 'matched',
      graphFingerprint: value,
      source: 'live-resolver',
      reason: `live nop-code resolver observed the code-graph fingerprint at query time: ${value.slice(0, 12)}…`,
    };
  } else if (anchorResult.fingerprintState === 'stale') {
    envelopeProvenance = {
      fingerprintState: 'stale',
      source: 'live-resolver',
      reason:
        'graphFingerprint mismatch between the stored anchor value and the live resolver value; both values are visible on the stale resolutions',
    };
  } else {
    envelopeProvenance = {
      fingerprintState: 'absent',
      source: 'absent-mode',
      reason: resolver
        ? 'no live fingerprint value observed (unresolved/degraded anchors only)'
        : ABSENT_RESOLVER_REASON,
    };
  }

  return {
    koId: input.koId,
    kmsGraph,
    anchors: {
      koId: anchorResult.koId,
      fingerprintState: anchorResult.fingerprintState,
      resolutions,
      unresolved: anchorResult.unresolved,
    },
    fingerprintProvenance: envelopeProvenance,
    gaps,
    degraded,
  };
}
