// src/impact.ts — T4 impact analysis over the knowledge-object store
// (contract authority: requirements-traceability-design §5.5 — refs wire protocol, the
// five affected-requirement traversal rules, reverse depends-on dependent expansion,
// cycle detection, T2 regression mapping, fingerprint aggregation, warnings).
//
// BOUNDARY: derivation only. No HTTP/router/MCP/openapi logic lives here — the transport
// faces (http.ts canonical + /v1 adapter, mcp.ts tool) call `impactAnalysisFor` through
// the thin `impactAnalysisData` wrapper in http.ts, exactly like the WI7/T1 faces wrap
// `traceabilityChain`.
//
// Parameter errors are the ONE error channel: a syntactically invalid `refs` entry or an
// out-of-range `depth` throws `ImpactParameterError`, translated once at each transport
// boundary to the registered `nop.err.kq.search.invalid-parameter` code. Format-legal
// refs that match nothing or resolve unresolved are GAPS in an otherwise HTTP-200 answer,
// never errors.

import { isKoId, type KnowledgeObject } from './knowledge-objects.ts';
import { parseTestResultV1, type TestResultOutcome } from './producers.ts';
import type { KnowledgeStore } from './knowledge-store.ts';
import {
  aggregateFingerprintState,
  type AnchorResolution,
  type GraphFingerprintState,
  type NopCodeResolver,
  type ResourcePathResolver,
} from './code-anchor.ts';
import { resolveAnchorRef, type TraceabilityGap } from './traceability.ts';
import type { LoadedGraph } from './graph.ts';

// ---- wire contract constants ----------------------------------------------------

// M2-WI9: `artifact:` joins the accepted schemes additively — the ref targets a WI5
// artifact-graph node id verbatim (e.g. `artifact:java-method:app.erp.…`), and impact
// traverses the artifact graph edges from that node (same depth budget, same honest-gap
// rule). The old schemes keep their exact behavior.
export const IMPACT_REF_SCHEME = /^(nop-code|vfs|artifact):.+/;

export const IMPACT_DEPTH_MIN = 1;
export const IMPACT_DEPTH_MAX = 3;

export const IMPACT_WARNING_GRAPH_EDGES = 'code-graph-edges-may-be-incomplete';
export const IMPACT_WARNING_DEPTH_TRUNCATED = 'dependency-depth-truncated';

export const IMPACT_VIA_KINDS = ['anchor', 'implements', 'affects'] as const;
export type ImpactViaKind = (typeof IMPACT_VIA_KINDS)[number];

export interface ImpactVia {
  kind: ImpactViaKind;
  ref: string;
  /** rule 3/4 only: the intermediate ko object that carries the anchor / emits the affects link */
  sourceObjectId?: string;
}

export interface ImpactAffectedRequirement {
  requirementId: string;
  requirementKey?: string;
  via: ImpactVia[];
}

export interface ImpactDependentRequirement {
  requirementId: string;
  requirementKey?: string;
  viaRequirementId: string;
  depth: number;
}

export interface ImpactRegressionTest {
  objectId: string;
  requirementId: string;
  outcome: TestResultOutcome;
  acs: string[];
  rawEvidence: string;
}

/** M2-WI9: one artifact-graph node reachable from an `artifact:` start ref. */
export interface ImpactArtifactHit {
  id: string;
  kind: string;
  label: string;
  /** BFS hop distance from the start node (0 = the start node itself) */
  depth: number;
}

export interface ImpactAnalysisResult {
  refs: string[];
  affectedRequirements: ImpactAffectedRequirement[];
  dependentRequirements: ImpactDependentRequirement[];
  regressionTests: ImpactRegressionTest[];
  /**
   * M2-WI9 (additive): artifact-graph traversal result for `artifact:` refs. Present
   * ONLY when non-empty (the `unresolvedRefs` precedent), so responses without artifact
   * refs keep the exact pre-WI9 field set (the canonical-parity fixture pins it).
   */
  affectedArtifacts?: ImpactArtifactHit[];
  gaps: TraceabilityGap[];
  dependencyCycles: string[][];
  fingerprintState: GraphFingerprintState;
  truncated: boolean;
  warnings: string[];
}

export interface ImpactAnalysisParams {
  refs: unknown;
  depth?: unknown;
}

/** Structured parameter rejection; transport faces map this to invalid-parameter. */
export class ImpactParameterError extends Error {
  field: string;
  constructor(message: string, field: string) {
    super(message);
    this.field = field;
  }
}

const utf8 = new TextEncoder();

/** UTF-8 byte-order comparison — the design's canonical string order. */
function compareUtf8(a: string, b: string): number {
  const ab = utf8.encode(a);
  const bb = utf8.encode(b);
  const n = Math.min(ab.length, bb.length);
  for (let i = 0; i < n; i++) if (ab[i] !== bb[i]) return ab[i] - bb[i];
  return ab.length - bb.length;
}

/**
 * refs/depth wire validation (§5.5): every ref must be a non-empty `nop-code:`/`vfs:`
 * string (other schemes — including `ko_`/`requirement:` — and empty arrays are
 * parameter errors); the accepted set is deduped and UTF-8 sorted. `depth` is an
 * integer IMPACT_DEPTH_MIN..IMPACT_DEPTH_MAX, default 1.
 */
export function parseImpactParams(params: ImpactAnalysisParams): { refs: string[]; depth: number } {
  const raw = params.refs;
  if (!Array.isArray(raw) || raw.length === 0)
    throw new ImpactParameterError(
      'refs must be a non-empty array of nop-code:/vfs:/artifact: refs',
      'refs',
    );
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !IMPACT_REF_SCHEME.test(item))
      throw new ImpactParameterError(
        `invalid ref '${String(item)}': must be nop-code:<symbolId>, vfs:<path> or artifact:<nodeId>`,
        'refs',
      );
    seen.add(item);
  }
  let depth = 1;
  if (params.depth !== undefined && params.depth !== null && params.depth !== '') {
    const d = typeof params.depth === 'number' ? params.depth : Number(params.depth);
    if (!Number.isInteger(d) || d < IMPACT_DEPTH_MIN || d > IMPACT_DEPTH_MAX)
      throw new ImpactParameterError(
        `depth must be an integer ${IMPACT_DEPTH_MIN}..${IMPACT_DEPTH_MAX} (got '${String(params.depth)}')`,
        'depth',
      );
    depth = d;
  }
  return { refs: [...seen].sort(compareUtf8), depth };
}

function anchorLegName(resolution: AnchorResolution): `${AnchorResolution['kind']}-anchor` {
  return `${resolution.kind}-anchor` as `${AnchorResolution['kind']}-anchor`;
}

function anchorGap(
  kind: TraceabilityGap['kind'],
  resolution: AnchorResolution,
  leg: `${AnchorResolution['kind']}-anchor`,
): TraceabilityGap {
  return {
    kind,
    leg,
    expectedTarget: leg,
    reason: resolution.reason,
    ref: resolution.ref,
  };
}

/** M2-WI9: BFS over artifact-graph incident edges from every `artifact:` ref (hop budget
 *  = `depth`, deterministic id order, 200-node cap). Hits/gaps are facts of the ref, not of
 *  the ko store, so this runs BEFORE the absent-store early return; the returned refHit
 *  seeds rule 5 so a traversed ref never becomes a false "unmatched" gap. */
function traverseArtifactRefs(
  refs: string[],
  depth: number,
  artifactGraph: LoadedGraph | null,
  pushGap: (gap: TraceabilityGap) => void,
  refHit: Set<string>,
): Map<string, ImpactArtifactHit> {
  const affectedArtifacts = new Map<string, ImpactArtifactHit>();
  const ARTIFACT_NODE_CAP = 200;
  for (const ref of refs) {
    if (!ref.startsWith('artifact:')) continue;
    const startId = ref.slice('artifact:'.length);
    const startNode = artifactGraph?.nodes.get(startId);
    if (!artifactGraph || !startNode) {
      pushGap({
        kind: 'unresolved-link',
        leg: 'code-symbol-anchor',
        expectedTarget: 'code-symbol-anchor',
        reason: artifactGraph
          ? `artifact node not found in the artifact graph: ${ref}`
          : `no artifact graph available to resolve this ref: ${ref}`,
        ref,
      });
      continue;
    }
    refHit.add(ref);
    affectedArtifacts.set(startId, {
      id: startId,
      kind: startNode.kind,
      label: startNode.label,
      depth: 0,
    });
    let frontier = [startId];
    for (let d = 1; d <= depth && frontier.length; d++) {
      const next: string[] = [];
      const levelIds = new Set<string>();
      for (const cur of frontier) {
        for (const e of artifactGraph.adj.get(cur) ?? []) {
          if (affectedArtifacts.has(e.to) || levelIds.has(e.to)) continue;
          levelIds.add(e.to);
        }
      }
      for (const id of [...levelIds].sort(compareUtf8)) {
        if (affectedArtifacts.size >= ARTIFACT_NODE_CAP) break;
        const node = artifactGraph.nodes.get(id);
        if (!node) continue;
        affectedArtifacts.set(id, { id, kind: node.kind, label: node.label, depth: d });
        next.push(id);
      }
      frontier = next;
    }
  }
  return affectedArtifacts;
}

function sortArtifacts(m: Map<string, ImpactArtifactHit>): ImpactArtifactHit[] {
  return [...m.values()].sort((a, b) => a.depth - b.depth || compareUtf8(a.id, b.id));
}

/**
 * T4 impact analysis (§5.5). Absent store → the honest empty envelope (parameter errors
 * still fire first — they are caller mistakes, not store facts).
 */
export async function impactAnalysisFor(
  store: KnowledgeStore,
  params: ImpactAnalysisParams,
  opts: {
    resolver?: NopCodeResolver | null;
    resourcePathResolver?: ResourcePathResolver | null;
    /** M2-WI9: merged-or-plain artifact graph; null/absent = no artifact traversal */
    artifactGraph?: LoadedGraph | null;
  } = {},
): Promise<ImpactAnalysisResult> {
  const { refs, depth } = parseImpactParams(params);
  const warnings = [IMPACT_WARNING_GRAPH_EDGES];
  const artifactGraph = opts.artifactGraph ?? null;
  const preGaps: TraceabilityGap[] = [];
  const preHit = new Set<string>();
  const affectedArtifacts = traverseArtifactRefs(refs, depth, artifactGraph, (gap) => {
    if (!preGaps.some((g) => JSON.stringify(g) === JSON.stringify(gap))) preGaps.push(gap);
  }, preHit);
  if (!store) {
    return {
      refs,
      affectedRequirements: [],
      dependentRequirements: [],
      regressionTests: [],
      ...(affectedArtifacts.size > 0 ? { affectedArtifacts: sortArtifacts(affectedArtifacts) } : {}),
      gaps: preGaps,
      dependencyCycles: [],
      fingerprintState: 'absent',
      truncated: false,
      warnings,
    };
  }
  const resolver = opts.resolver ?? null;
  const resourcePathResolver = opts.resourcePathResolver ?? null;

  const gaps: TraceabilityGap[] = [];
  const gapSeen = new Set<string>();
  for (const gap of preGaps) {
    gapSeen.add(JSON.stringify(gap));
    gaps.push(gap);
  }
  const refHit = new Set<string>(preHit);
  const pushGap = (gap: TraceabilityGap): void => {
    const key = JSON.stringify(gap);
    if (gapSeen.has(key)) return;
    gapSeen.add(key);
    gaps.push(gap);
  };

  // stored-anchor resolution state per (objectId, ref), consulted through the same WI3
  // seams as traceabilityChain; first consultation records the fingerprint state and the
  // honest unresolved/degraded gap (each stored anchor reports once per ref).
  const anchorCache = new Map<string, AnchorResolution | null>();
  const fingerprintStates: GraphFingerprintState[] = [];
  const storedAnchorStatus = async (objId: string, ref: string): Promise<AnchorResolution | null> => {
    const key = `${objId}\u0000${ref}`;
    if (anchorCache.has(key)) return anchorCache.get(key)!;
    const obj = store.get(objId);
    if (!obj || !obj.anchors.some((a) => a.ref === ref)) {
      anchorCache.set(key, null);
      return null;
    }
    const result = await store.resolveAnchors(objId, { resolver, resourcePathResolver });
    const resolution = result.resolutions.find((r) => r.ref === ref) ?? null;
    anchorCache.set(key, resolution);
    if (!resolution) return null;
    fingerprintStates.push(resolution.fingerprintState);
    const leg = anchorLegName(resolution);
    if (resolution.status === 'unresolved')
      pushGap(anchorGap('unresolved-link', resolution, leg));
    else if (resolution.status === 'degraded')
      pushGap(anchorGap('degraded-anchor', resolution, leg));
    return resolution;
  };

  // link-level ref resolution (rule 2): cached per ref — the resolver output is
  // deterministic within one call.
  const linkRefCache = new Map<string, AnchorResolution>();
  const linkRefStatus = async (ref: string): Promise<AnchorResolution> => {
    const cached = linkRefCache.get(ref);
    if (cached) return cached;
    const resolution = await resolveAnchorRef(ref, { resolver, resourcePathResolver });
    linkRefCache.set(ref, resolution);
    fingerprintStates.push(resolution.fingerprintState);
    if (resolution.status === 'unresolved')
      pushGap({
        kind: 'unresolved-link',
        leg: 'implements',
        expectedTarget: anchorLegName(resolution),
        reason: resolution.reason,
        ref,
      });
    return resolution;
  };

  const affected = new Map<string, { obj: KnowledgeObject; via: Map<string, ImpactVia> }>();
  const addVia = (obj: KnowledgeObject, via: ImpactVia): void => {
    const entry = affected.get(obj.id) ?? { obj, via: new Map<string, ImpactVia>() };
    entry.via.set(JSON.stringify([via.kind, via.ref, via.sourceObjectId ?? '']), via);
    affected.set(obj.id, entry);
  };

  const requirements = store.list({ type: 'requirement' });

  for (const ref of refs) {
    // rule 1: a requirement carrying the stored anchor (T8 status non-unresolved).
    for (const obj of store.listByAnchorRef(ref)) {
      const resolution = await storedAnchorStatus(obj.id, ref);
      if (!resolution || resolution.status === 'unresolved') continue;
      refHit.add(ref);
      if (obj.type === 'requirement') addVia(obj, { kind: 'anchor', ref });
    }
    // rule 2: a requirement whose implements link targets exactly this ref (link-level
    // anchor ref, T8 status non-unresolved).
    for (const obj of requirements) {
      if (!obj.links.some((l) => l.type === 'implements' && l.to === ref)) continue;
      const resolution = await linkRefStatus(ref);
      if (resolution.status === 'unresolved') continue;
      refHit.add(ref);
      addVia(obj, { kind: 'implements', ref });
    }
    // rule 3: a requirement whose implements link targets ko X, and X carries the stored
    // anchor (T8 non-unresolved) — via rides with sourceObjectId=X.id.
    for (const obj of requirements) {
      for (const link of obj.links) {
        if (link.type !== 'implements' || !link.resolved || !isKoId(link.to)) continue;
        const target = store.get(link.to);
        if (!target || !target.anchors.some((a) => a.ref === ref)) continue;
        const resolution = await storedAnchorStatus(target.id, ref);
        if (!resolution || resolution.status === 'unresolved') continue;
        refHit.add(ref);
        addVia(obj, { kind: 'implements', ref, sourceObjectId: target.id });
      }
    }
    // rule 4: any object O carrying the stored anchor with an affects link to
    // requirement R.
    for (const obj of store.listByAnchorRef(ref)) {
      const resolution = await storedAnchorStatus(obj.id, ref);
      if (!resolution || resolution.status === 'unresolved') continue;
      for (const link of obj.links) {
        if (link.type !== 'affects' || !link.resolved) continue;
        const req = store.get(link.to);
        if (!req || req.type !== 'requirement') continue;
        refHit.add(ref);
        addVia(req, { kind: 'affects', ref, sourceObjectId: obj.id });
      }
    }
    // rule 5: a format-legal ref nothing anchors, implements or affects is a gap in the
    // 200 answer, never a parameter error.
    if (!refHit.has(ref))
      pushGap({
        kind: 'unresolved-link',
        leg: ref.startsWith('vfs:') ? 'resource-path-anchor' : 'code-symbol-anchor',
        expectedTarget: ref.startsWith('vfs:') ? 'resource-path-anchor' : 'code-symbol-anchor',
        reason: `no stored anchor, implements or affects reference matches this ref: ${ref}`,
        ref,
      });
  }

  const affectedRequirements: ImpactAffectedRequirement[] = [...affected.values()]
    .map(({ obj, via }) => ({
      requirementId: obj.id,
      ...(obj.logicalKey ? { requirementKey: obj.logicalKey } : {}),
      via: [...via.values()].sort(
        (a, b) =>
          compareUtf8(a.kind, b.kind) ||
          compareUtf8(a.ref, b.ref) ||
          compareUtf8(a.sourceObjectId ?? '', b.sourceObjectId ?? ''),
      ),
    }))
    .sort((a, b) => compareUtf8(a.requirementId, b.requirementId));

  // ---- dependent expansion: reverse resolved depends-on, BFS to `depth` ----------
  //
  // A depends-on B (resolved) ⇒ B affected ⇒ A dependent. Affected requirements sit at
  // depth 0 and never re-enter the dependent rowset; every dependent records its minimal
  // reachable depth and the UTF-8-smallest parent id at that depth.

  const dependentsOf = new Map<string, string[]>();
  for (const obj of requirements) {
    for (const link of obj.links) {
      if (link.type !== 'depends-on' || !link.resolved) continue;
      const list = dependentsOf.get(link.to) ?? [];
      list.push(obj.id);
      dependentsOf.set(link.to, list);
    }
  }
  const affectedIds = new Set(affected.keys());
  const depthOf = new Map<string, number>();
  const parentsOf = new Map<string, string[]>();
  for (const id of affectedIds) depthOf.set(id, 0);
  let frontier = [...affectedIds].sort(compareUtf8);
  for (let d = 1; d <= depth; d++) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const dep of dependentsOf.get(node) ?? []) {
        if (affectedIds.has(dep)) continue;
        const seen = depthOf.get(dep);
        if (seen === undefined) {
          depthOf.set(dep, d);
          parentsOf.set(dep, [node]);
          next.push(dep);
        } else if (seen === d) {
          parentsOf.get(dep)!.push(node);
        }
      }
    }
    if (!next.length) break;
    next.sort(compareUtf8);
    frontier = next;
  }
  // truncated: at the depth limit unexpanded dependents remain.
  let truncated = false;
  for (const [node] of depthOf) {
    for (const dep of dependentsOf.get(node) ?? []) {
      if (!depthOf.has(dep)) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }
  if (truncated) warnings.push(IMPACT_WARNING_DEPTH_TRUNCATED);

  const dependentRequirements: ImpactDependentRequirement[] = [...depthOf.entries()]
    .filter(([id]) => !affectedIds.has(id))
    .map(([id, d]) => {
      const obj = store.get(id)!;
      const parents = parentsOf.get(id) ?? [];
      const viaRequirementId = [...parents].sort(compareUtf8)[0]!;
      return {
        requirementId: id,
        ...(obj.logicalKey ? { requirementKey: obj.logicalKey } : {}),
        viaRequirementId,
        depth: d,
      };
    })
    .sort((a, b) => compareUtf8(a.requirementId, b.requirementId));

  // ---- dependency cycles over the visited subgraph --------------------------------
  //
  // Visited = affected ∪ dependents; edges = resolved depends-on between two visited
  // requirements. Each elementary cycle is emitted once, ids UTF-8 sorted (min id first),
  // the cycle list sorted by first element.
  const cycleEdges = new Map<string, string[]>();
  for (const id of depthOf.keys()) {
    const outs = (dependentsOf.get(id) ?? []).filter((dep) => depthOf.has(dep)).sort(compareUtf8);
    cycleEdges.set(id, outs);
  }
  const visitedNodes = [...depthOf.keys()].sort(compareUtf8);
  const cycleSeen = new Set<string>();
  const dependencyCycles: string[][] = [];
  for (const start of visitedNodes) {
    // canonical enumeration: only walk nodes >= start so each cycle is found from its
    // UTF-8-smallest member exactly once.
    const path: string[] = [start];
    const dfs = (node: string): void => {
      for (const next of cycleEdges.get(node) ?? []) {
        if (next < start) continue;
        if (next === start) {
          const key = [...path].sort(compareUtf8).join('\u0000');
          if (!cycleSeen.has(key)) {
            cycleSeen.add(key);
            dependencyCycles.push([...path].sort(compareUtf8));
          }
          continue;
        }
        if (path.includes(next)) continue;
        path.push(next);
        dfs(next);
        path.pop();
      }
    };
    dfs(start);
  }
  dependencyCycles.sort((a, b) => compareUtf8(a[0]!, b[0]!));

  // ---- regression tests: T2 mapping over affected ∪ dependent --------------------
  const tests = new Map<string, ImpactRegressionTest>();
  for (const reqId of depthOf.keys()) {
    for (const src of store.list({ linkTarget: reqId })) {
      if (src.type !== 'test-result') continue;
      if (!src.links.some((l) => l.type === 'verifies' && l.resolved && l.to === reqId)) continue;
      const key = `${src.id}\u0000${reqId}`;
      if (tests.has(key)) continue;
      const v1 = parseTestResultV1(src.body);
      tests.set(key, {
        objectId: src.id,
        requirementId: reqId,
        outcome: v1 ? v1.outcome : 'unknown',
        acs: v1 ? v1.acs : [],
        rawEvidence: v1 ? v1.rawEvidence : src.bodyHash,
      });
    }
  }
  // one row per test-result object (the rowset is the set of test-results, sorted by
  // objectId); a test covering several requirements names the UTF-8-smallest one.
  const byObject = new Map<string, ImpactRegressionTest>();
  for (const test of tests.values()) {
    const existing = byObject.get(test.objectId);
    if (!existing || compareUtf8(test.requirementId, existing.requirementId) < 0)
      byObject.set(test.objectId, test);
  }
  const regressionTests = [...byObject.values()].sort((a, b) =>
    compareUtf8(a.objectId, b.objectId),
  );

  return {
    refs,
    affectedRequirements,
    dependentRequirements,
    regressionTests,
    ...(affectedArtifacts.size > 0 ? { affectedArtifacts: sortArtifacts(affectedArtifacts) } : {}),
    gaps,
    dependencyCycles,
    fingerprintState: aggregateFingerprintState(fingerprintStates),
    truncated,
    warnings,
  };
}
