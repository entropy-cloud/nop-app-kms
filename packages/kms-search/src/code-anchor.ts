// src/code-anchor.ts — WI6 cross-anchor resolution (design
// docs/design/nop-platform-knowledge-governance-design.md §2.3 + §3): input ko_id ->
// the object's stored anchor refs -> resolution result through the nop-code GraphQL seam.
//
// Honest-envelope rules (plan Phase 2):
//   - The nop-code GraphQL surface (symbol lookup, `getGraphFingerprint`) is EXTERNAL
//     (nop-entropy deep-analysis roadmap WI8/WI10) and absent in this checkout. The
//     shipped default is therefore degraded `absent` fingerprint mode:
//     `fingerprintState: 'absent'`, `confidence: 'heuristic'`. There is NO fake resolver
//     and no stubbed success anywhere in the shipped path — a stub may be injected ONLY
//     at the named `NopCodeResolver` seam boundary by tests (and, later, by the real
//     WI10 client).
//   - The fingerprint three-state enum `absent | matched | stale` is defined here in
//     full; only `absent` is reachable while the external resolver is absent. When WI10
//     lands, the seam gains a live implementation and `matched`/`stale` activate without
//     re-shaping this module.
//   - Anchors that cannot resolve surface through the existing `UnresolvedEvidence`
//     channel (unresolved-anchors path) with truthful reasons — never a fabricated hit.

import type { KnowledgeObject, ObjectAnchor } from './knowledge-objects.ts';
import type { UnresolvedEvidence } from './evidence.ts';

// ---- three-state fingerprint model (design §2.3) -------------------------------

export const FINGERPRINT_STATES = ['absent', 'matched', 'stale'] as const;
export type GraphFingerprintState = (typeof FINGERPRINT_STATES)[number];

/** Truthful reason naming the absent external surface; reused by every absent-mode path. */
export const ABSENT_RESOLVER_REASON =
  'nop-code resolver absent: external nop-code GraphQL (symbol lookup / getGraphFingerprint, ' +
  'nop-entropy deep-analysis roadmap WI8/WI10) is not configured; anchor resolution runs in ' +
  'degraded absent fingerprint mode';

// ---- the named seam -------------------------------------------------------------

export interface NopCodeSymbolHit {
  found: true;
  symbolId: string;
  /** authoritative code-graph path the symbol resolved to */
  path: string;
  /** the code graph fingerprint at lookup time (design §2.3 comparison input) */
  graphFingerprint: string;
}

export interface NopCodeSymbolMiss {
  found: false;
}

export type NopCodeLookup = NopCodeSymbolHit | NopCodeSymbolMiss;

/**
 * The ONLY seam through which nop-code GraphQL is ever called. The shipped default is
 * `null` (absent mode). Tests inject a stub at THIS boundary and nowhere else; a stub
 * behind this interface can never masquerade as the shipped default path.
 */
export interface NopCodeRelation {
  direction: 'caller' | 'callee' | 'subtype';
  symbolId: string;
  qualifiedName: string;
  /** `exact` = graph-edge row; `upper` = declared/name-based resolution (WI4/WI5 convention) */
  approx: 'exact' | 'upper';
}

export interface NopCodeRelations {
  found: boolean;
  ref: string;
  relations: NopCodeRelation[];
}

/**
 * The ONLY seam through which nop-code GraphQL is ever called. The shipped default is
 * `null` (absent mode). Tests inject a stub at THIS boundary and nowhere else; a stub
 * behind this interface can never masquerade as the shipped default path.
 *
 * M2-WI9 (additive, audit E-9d): the interface may also carry `callers` / `callees` /
 * `subtypes`. The methods are OPTIONAL — the shipped absent mode stays `null`, every
 * existing consumer keeps `lookupSymbol`-only semantics, and an absent method means the
 * relation surface is absent (callers must treat it as `{ found: false }` semantics, never
 * a fabricated answer). The local default implementation lives in
 * `src/local-code-graph.ts` (`createLocalCodeGraphResolver`) and is opt-in, never
 * auto-wired into the shipped path.
 */
export interface NopCodeResolver {
  lookupSymbol(ref: string): Promise<NopCodeLookup>;
  callers?(ref: string, limit?: number): Promise<NopCodeRelations>;
  callees?(ref: string, limit?: number): Promise<NopCodeRelations>;
  subtypes?(ref: string, limit?: number): Promise<NopCodeRelations>;
}

/**
 * T8 (requirements-traceability-design §4.2): the resource-path seam for `vfs:` refs.
 * Same seam shape as {@link NopCodeResolver}: option-injected, shipped default `null`,
 * tests inject a stub ONLY at this boundary — no fake default success.
 */
export interface ResourcePathHit {
  found: true;
  path: string;
  /** the resource content hash at lookup time (the fingerprint comparison input) */
  resourceHash?: string;
}

export interface ResourcePathMiss {
  found: false;
}

export type ResourcePathLookup = ResourcePathHit | ResourcePathMiss;

export interface ResourcePathResolver {
  lookupResource(ref: string): Promise<ResourcePathLookup>;
}

/** Truthful reason naming the absent resource-path surface; T8 unresolved mode. */
export const ABSENT_RESOURCE_PATH_RESOLVER_REASON =
  'resource-path resolver absent: no ResourcePathResolver is configured for vfs: refs; ' +
  'anchor resolution runs in unresolved mode (never claimed as matched)';

// ---- resolution surface ---------------------------------------------------------

export type AnchorResolutionStatus = 'matched' | 'stale' | 'degraded' | 'unresolved';

export interface AnchorResolution {
  ref: string;
  kind: ObjectAnchor['kind'];
  status: AnchorResolutionStatus;
  fingerprintState: GraphFingerprintState;
  confidence: 'exact' | 'heuristic';
  /** present only when a live seam resolved the symbol */
  symbolPath?: string;
  /**
   * present ONLY when the live seam lookup returned a hit — the observed code-graph
   * fingerprint value at query time (WI15 provenance passthrough, design §7 risk 4).
   * Never set in absent mode: no live resolver, no value.
   */
  graphFingerprint?: string;
  /** truthful reason; required for 'unresolved', explains 'stale'/'degraded' */
  /** truthful reason; names the absent surface for 'unresolved'/'stale'/'degraded' */
  reason: string;
}

export interface CodeAnchorResult {
  koId: string;
  /** aggregate over the object's nop-code anchors (stale beats matched beats absent) */
  fingerprintState: GraphFingerprintState;
  resolutions: AnchorResolution[];
  /** honest-envelope channel: anchors that did NOT resolve (unresolved-anchors path) */
  unresolved: UnresolvedEvidence[];
}

export interface CodeAnchorDeps {
  /** minimal read surface over stored knowledge objects (KnowledgeObjectStore fits) */
  objectStore?: { get(id: string): KnowledgeObject | null } | null;
  /** injected ONLY at the seam boundary; null/absent = degraded absent mode */
  resolver?: NopCodeResolver | null;
  /** injected ONLY at the seam boundary; null/absent = unresolved mode for `vfs:` refs */
  resourcePathResolver?: ResourcePathResolver | null;
}

function isNopCodeRef(ref: string): boolean {
  return typeof ref === 'string' && ref.startsWith('nop-code:');
}

function isVfsRef(ref: string): boolean {
  return typeof ref === 'string' && ref.startsWith('vfs:');
}

async function resolveNopCodeAnchor(
  anchor: ObjectAnchor,
  resolver: NopCodeResolver | null,
): Promise<AnchorResolution> {
  const base = { ref: anchor.ref, kind: anchor.kind };
  if (!resolver) {
    // degraded absent mode (design §2.3): the anchor keeps working as a weak reference,
    // marked heuristic — never claimed as matched.
    return {
      ...base,
      status: 'degraded',
      fingerprintState: 'absent',
      confidence: 'heuristic',
      reason: ABSENT_RESOLVER_REASON,
    };
  }
  let hit: NopCodeLookup;
  try {
    hit = await resolver.lookupSymbol(anchor.ref);
  } catch (error) {
    const reason = `nop-code resolver failed for ${anchor.ref}: ${String((error as Error).message || error).slice(0, 200)}`;
    return {
      ...base,
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: anchor.confidence,
      reason,
    };
  }
  if (!hit.found) {
    return {
      ...base,
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: anchor.confidence,
      reason: `nop-code symbol not found in the external graph: ${anchor.ref}`,
    };
  }
  if (anchor.graphFingerprint === undefined) {
    // nothing to compare against: absent comparison, heuristic confidence (never matched)
    return {
      ...base,
      status: 'degraded',
      fingerprintState: 'absent',
      confidence: 'heuristic',
      symbolPath: hit.path,
      graphFingerprint: hit.graphFingerprint,
      reason: 'anchor carries no stored graphFingerprint to compare against the live graph',
    };
  }
  if (anchor.graphFingerprint !== hit.graphFingerprint) {
    return {
      ...base,
      status: 'stale',
      fingerprintState: 'stale',
      confidence: 'exact',
      symbolPath: hit.path,
      graphFingerprint: hit.graphFingerprint,
      reason: `graphFingerprint mismatch: anchor ${anchor.graphFingerprint.slice(0, 12)}… vs live ${hit.graphFingerprint.slice(0, 12)}… (stale anchor, design §2.3)`,
    };
  }
  return {
    ...base,
    status: 'matched',
    fingerprintState: 'matched',
    confidence: 'exact',
    symbolPath: hit.path,
    graphFingerprint: hit.graphFingerprint,
    reason: `graphFingerprint matched: ${hit.graphFingerprint.slice(0, 12)}…`,
  };
}

async function resolveResourcePathAnchor(
  anchor: ObjectAnchor,
  resourcePathResolver: ResourcePathResolver | null,
): Promise<AnchorResolution> {
  const base = { ref: anchor.ref, kind: anchor.kind };
  if (!resourcePathResolver) {
    // T8 unresolved mode: a missing resource-path resolver is reported honestly —
    // never silently skipped, never claimed as matched.
    return {
      ...base,
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: anchor.confidence,
      reason: ABSENT_RESOURCE_PATH_RESOLVER_REASON,
    };
  }
  let hit: ResourcePathLookup;
  try {
    hit = await resourcePathResolver.lookupResource(anchor.ref);
  } catch (error) {
    const reason = `resource-path resolver failed for ${anchor.ref}: ${String((error as Error).message || error).slice(0, 200)}`;
    return {
      ...base,
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: anchor.confidence,
      reason,
    };
  }
  if (!hit.found) {
    return {
      ...base,
      status: 'unresolved',
      fingerprintState: 'absent',
      confidence: anchor.confidence,
      reason: `resource path not found by the injected resolver: ${anchor.ref}`,
    };
  }
  if (anchor.graphFingerprint === undefined || hit.resourceHash === undefined) {
    // nothing comparable on one side: degraded absent comparison, heuristic confidence
    // (never matched) — same rule as fingerprint-less nop-code anchors.
    const reason =
      anchor.graphFingerprint === undefined
        ? 'anchor carries no stored resource fingerprint to compare against the resolved resource'
        : 'resolved resource carries no resourceHash to compare against the stored fingerprint';
    return {
      ...base,
      status: 'degraded',
      fingerprintState: 'absent',
      confidence: 'heuristic',
      symbolPath: hit.path,
      reason,
    };
  }
  if (anchor.graphFingerprint !== hit.resourceHash) {
    return {
      ...base,
      status: 'stale',
      fingerprintState: 'stale',
      confidence: 'exact',
      symbolPath: hit.path,
      reason: `resourceHash mismatch: anchor ${anchor.graphFingerprint.slice(0, 12)}… vs live ${hit.resourceHash.slice(0, 12)}… (stale anchor, T8)`,
    };
  }
  return {
    ...base,
    status: 'matched',
    fingerprintState: 'matched',
    confidence: 'exact',
    symbolPath: hit.path,
    reason: `resourceHash matched: ${hit.resourceHash.slice(0, 12)}…`,
  };
}

async function resolveNonNopCodeAnchor(
  anchor: ObjectAnchor,
  resourcePathResolver: ResourcePathResolver | null,
): Promise<AnchorResolution> {
  if (isVfsRef(anchor.ref)) {
    // T8: `vfs:` anchors resolve through the injected ResourcePathResolver seam.
    return resolveResourcePathAnchor(anchor, resourcePathResolver);
  }
  // Any other scheme has no seam in this checkout and stays an honest unresolved fact.
  return {
    ref: anchor.ref,
    kind: anchor.kind,
    status: 'unresolved',
    fingerprintState: 'absent',
    confidence: anchor.confidence,
    reason: `vfs anchors are outside the nop-code GraphQL seam (resource-path lookup is external WI8 scope); ref kept unresolved: ${anchor.ref}`,
  };
}

/** Aggregate per-anchor fingerprint states: `stale > matched > absent`. */
export function aggregateFingerprintState(
  states: GraphFingerprintState[],
): GraphFingerprintState {
  if (states.includes('stale')) return 'stale';
  if (states.length > 0 && states.every((s) => s === 'matched')) return 'matched';
  return 'absent';
}

/**
 * The design §3 contract: input ko_id -> the object's stored anchor refs -> resolution
 * result. Unknown ko ids and unresolvable anchors surface through the unresolved
 * channel with truthful reasons; the module never fabricates a resolved symbol.
 */
export async function resolveObjectAnchors(
  koId: string,
  deps: CodeAnchorDeps = {},
): Promise<CodeAnchorResult> {
  const objectStore = deps.objectStore ?? null;
  const resolver = deps.resolver ?? null;
  const resourcePathResolver = deps.resourcePathResolver ?? null;
  const obj = objectStore ? objectStore.get(koId) : null;
  if (!obj) {
    return {
      koId,
      fingerprintState: 'absent',
      resolutions: [],
      unresolved: [
        {
          status: 'unresolved',
          reason: objectStore
            ? `knowledge object not found: ${koId}`
            : 'no knowledge-object store configured for anchor resolution',
        },
      ],
    };
  }
  const resolutions: AnchorResolution[] = [];
  const unresolved: UnresolvedEvidence[] = [];
  for (const anchor of obj.anchors) {
    const resolution = isNopCodeRef(anchor.ref)
      ? await resolveNopCodeAnchor(anchor, resolver)
      : await resolveNonNopCodeAnchor(anchor, resourcePathResolver);
    if (resolution.status === 'unresolved') {
      unresolved.push({ status: 'unresolved', reason: resolution.reason });
    }
    resolutions.push(resolution);
  }
  return {
    koId,
    fingerprintState: aggregateFingerprintState(resolutions.map((r) => r.fingerprintState)),
    resolutions,
    unresolved,
  };
}

/**
 * Evidence-side entry point for a bare `nop-code:<symbolId>` URI (design §2.3 URI
 * scheme). With the external resolver absent this returns the honest
 * `UnresolvedEvidence`; a caller holding a live seam should route through
 * {@link resolveObjectAnchors} / its own seam call instead — there is no fake success.
 */
export function unresolvedNopCodeEvidence(symbolId: string): UnresolvedEvidence {
  return {
    status: 'unresolved',
    reason: `${ABSENT_RESOLVER_REASON} (symbol: ${symbolId})`,
  };
}
