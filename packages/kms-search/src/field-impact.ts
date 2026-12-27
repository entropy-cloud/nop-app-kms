// src/field-impact.ts — M3-WI8 field-level impact + exact-contract write semantics.
//
// Read-only unified artifact graph (`erp-artifact-graph-v1`) BFS projection from one
// `orm-field` node to the five graph-native target kinds
// (`view-col|dict|java-method|state-transition|test`; roadmap `rule|testcase` maps to
// `state-transition`/`xbiz-action` native declared edges and `test:` nodes respectively).
// Every candidate inherits stored edge `direction` (`out` = stored from→to traversal;
// `in` = reversed), `via` (path edge kinds), `provenance` and `epistemic ∈ measured|
// heuristic`. `name-match` is always heuristic and filterable via `includeHeuristic`.
// Write candidates exist ONLY for an exact operation contract hit; page/view-col/dict
// targets are always read-only. No timestamps: `runId` hashes the canonical input.

import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const FIELD_IMPACT_SCHEMA = 'field-impact-v1';
export const FIELD_IMPACT_CONTRACT_SCHEMA = 'field-write-contract-v1';

export const REPORT_TOP_KEYS = Object.freeze([
  'schema',
  'runId',
  'field',
  'candidates',
  'writeContract',
  'summary',
]);
export const CANDIDATE_KEYS = Object.freeze([
  'targetId',
  'targetKind',
  'hops',
  'direction',
  'via',
  'provenance',
  'epistemic',
]);
export const WRITE_CONTRACT_KEYS = Object.freeze([
  'mode',
  'writeCandidates',
  'readOnlyTargets',
  'reason',
]);
export const WRITE_CANDIDATE_KEYS = Object.freeze(['targetId', 'operation', 'action', 'actors']);
export const READ_ONLY_TARGET_KEYS = Object.freeze(['targetId', 'targetKind', 'write']);
export const CONTRACT_INPUT_KEYS = Object.freeze([
  'schema',
  'operation',
  'targetField',
  'match',
  'domain',
  'actors',
]);
export const SUMMARY_KEYS = Object.freeze([
  'denominatorNodes',
  'denominatorEdges',
  'reachableNodes',
  'candidateCount',
  'heuristicCount',
  'writeCandidateCount',
  'none',
  'channelEvidence',
]);
export const CHANNEL_EVIDENCE_KEYS = Object.freeze([
  'surface',
  'pattern',
  'scope',
  'hitCount',
  'sweepEvidence',
]);

export const TARGET_KINDS = Object.freeze([
  'view-col',
  'dict',
  'java-method',
  'state-transition',
  'test',
]);
export const TARGET_KIND_SET = new Set<string>(TARGET_KINDS);
export const READ_ONLY_KINDS = new Set<string>(['view-col', 'dict']);
export const DEFAULT_MAX_HOPS = 6;

export class FieldImpactError extends Error {
  readonly exit: number;
  readonly code: string;
  constructor(message: string, code = 'E_FIELD_IMPACT', exit = 2) {
    super(message);
    this.name = 'FieldImpactError';
    this.code = code;
    this.exit = exit;
  }
}

export function compareUtf8(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** UTF-8 byte-order sorted keys JSON — the canonicalJson of the pinned contract. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(compareUtf8);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Refuse any --out path under the protected `analyzed/` data plane. */
export function assertOutPath(out: string | null | undefined): void {
  if (!out) return;
  const segments = out.split(/[\\/]+/).filter(Boolean);
  if (segments.includes('analyzed')) {
    throw new FieldImpactError(`--out refuses protected data plane analyzed/: ${out}`, 'E_OUT_PROTECTED', 2);
  }
}

export interface ImpactNode {
  id: string;
  kind: string;
  label?: string;
}

export interface ImpactEdge {
  /** stored from_id */
  fromId: string;
  /** stored to_id */
  toId: string;
  kind: string;
  via: string;
  provenance: string;
  epistemic: string;
}

export interface DirectedIncidence extends ImpactEdge {
  /** traversal source */
  from: string;
  /** traversal target */
  to: string;
  /** direction relative to stored from_id -> to_id */
  direction: 'in' | 'out';
}

export interface ImpactGraph {
  surface: string;
  nodes: Map<string, ImpactNode>;
  /** stored directed edge rows */
  edges: ImpactEdge[];
  /** undirected incidence: node id -> edges with `direction` relative to stored direction */
  adj: Map<string, DirectedIncidence[]>;
}

/** Load the artifact graph from a SQLite db (artifact_nodes / artifact_edges) or a
 *  read-only JSON fixture `{nodes:[{id,type|kind,label}], edges:[{from_id|from,
 *  to_id|to, edge_kind|kind, via, provenance, epistemic, unresolved?}]}`. */
export function loadImpactGraph(file: string): ImpactGraph {
  if (!file || !existsSync(file)) {
    throw new FieldImpactError(`graph not found: ${file}`, 'E_GRAPH_MISSING', 2);
  }
  const nodes = new Map<string, ImpactNode>();
  const edges: ImpactEdge[] = [];
  let surface: string;
  if (file.endsWith('.json')) {
    surface = 'graph-mini.json';
    let doc: any;
    try {
      doc = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new FieldImpactError(`unreadable graph JSON: ${file}`, 'E_GRAPH_IO', 2);
    }
    for (const n of doc?.nodes ?? []) {
      if (typeof n?.id !== 'string') continue;
      const kind = typeof n.type === 'string' ? n.type : typeof n.kind === 'string' ? n.kind : '';
      if (!nodes.has(n.id)) nodes.set(n.id, { id: n.id, kind, label: n.label });
    }
    for (const e of doc?.edges ?? []) {
      const fromId = typeof e?.from_id === 'string' ? e.from_id : e?.from;
      const toId = typeof e?.to_id === 'string' ? e.to_id : e?.to;
      const kind = typeof e?.edge_kind === 'string' ? e.edge_kind : e?.kind;
      if (typeof fromId !== 'string' || typeof toId !== 'string' || typeof kind !== 'string') continue;
      edges.push({
        fromId,
        toId,
        kind,
        via: typeof e.via === 'string' ? e.via : '',
        provenance: typeof e.provenance === 'string' ? e.provenance : '',
        epistemic: typeof e.epistemic === 'string' ? e.epistemic : '',
      });
    }
  } else {
    surface = 'artifact-graph.sqlite';
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN (?,?)")
        .all('artifact_nodes', 'artifact_edges') as unknown as { name: string }[];
      if (tables.length < 2) {
        throw new FieldImpactError(`no artifact graph tables in ${file}`, 'E_GRAPH_MISSING', 2);
      }
      const nodeRows = db
        .prepare('SELECT id, type FROM artifact_nodes ORDER BY id')
        .all() as unknown as Array<{ id: string; type: string }>;
      for (const row of nodeRows) {
        if (!nodes.has(row.id)) nodes.set(row.id, { id: row.id, kind: row.type });
      }
      const edgeRows = db
        .prepare(
          `SELECT from_id, to_id, edge_kind, via, provenance, epistemic
           FROM artifact_edges ORDER BY from_id, to_id, edge_kind, id`,
        )
        .all() as unknown as Array<{
        from_id: string;
        to_id: string;
        edge_kind: string;
        via: string;
        provenance: string;
        epistemic: string;
      }>;
      for (const row of edgeRows) {
        edges.push({
          fromId: row.from_id,
          toId: row.to_id,
          kind: row.edge_kind,
          via: row.via,
          provenance: row.provenance,
          epistemic: row.epistemic,
        });
      }
    } catch (e) {
      if (e instanceof FieldImpactError) throw e;
      throw new FieldImpactError(`unreadable graph db ${file}: ${(e as Error).message}`, 'E_GRAPH_IO', 2);
    } finally {
      try {
        db?.close();
      } catch {
        /* ignore */
      }
    }
  }
  const adj = new Map<string, DirectedIncidence[]>();
  const add = (id: string, e: DirectedIncidence) => {
    const list = adj.get(id) ?? [];
    list.push(e);
    adj.set(id, list);
  };
  for (const e of edges) {
    if (e.fromId === e.toId) continue;
    if (!nodes.has(e.fromId) || !nodes.has(e.toId)) continue;
    // keep epistemic closed to measured|heuristic; name-match is always heuristic
    if (!['measured', 'heuristic'].includes(e.epistemic)) {
      throw new FieldImpactError(`illegal edge epistemic '${e.epistemic}' in ${file}`, 'E_GRAPH_EPISTEMIC', 2);
    }
    if (e.provenance === 'name-match' && e.epistemic !== 'heuristic') {
      throw new FieldImpactError(`name-match edge must be heuristic in ${file}`, 'E_GRAPH_EPISTEMIC', 2);
    }
    add(e.fromId, { ...e, from: e.fromId, to: e.toId, direction: 'out' });
    add(e.toId, { ...e, from: e.toId, to: e.fromId, direction: 'in' });
  }
  for (const list of adj.values()) {
    list.sort(
      (a, b) =>
        compareUtf8(a.direction, b.direction) ||
        compareUtf8(a.kind, b.kind) ||
        compareUtf8(a.fromId, b.fromId) ||
        compareUtf8(a.toId, b.toId) ||
        compareUtf8(a.via, b.via),
    );
  }
  return { surface, nodes, edges, adj };
}

/** Validate the closed contract input `{schema, operation, targetField, match:'exact',
 *  domain, actors}`; returns null when the argument is absent. */
export function parseContractInput(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return null;
  let contract: any = raw;
  if (typeof raw === 'string') {
    try {
      contract = JSON.parse(raw);
    } catch {
      throw new FieldImpactError('contract must be a JSON object', 'E_CONTRACT_KEYS', 2);
    }
  }
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) {
    throw new FieldImpactError('contract must be a JSON object', 'E_CONTRACT_KEYS', 2);
  }
  const keys = Object.keys(contract).sort(compareUtf8);
  const expected = [...CONTRACT_INPUT_KEYS].sort(compareUtf8);
  if (keys.length !== expected.length || keys.some((k, i) => k !== expected[i])) {
    throw new FieldImpactError(
      `contract closed key violation: expected ${expected.join(',')}, got ${keys.join(',')}`,
      'E_CONTRACT_KEYS',
      2,
    );
  }
  if (typeof contract.schema !== 'string' || !contract.schema) {
    throw new FieldImpactError('contract.schema must be a non-empty string', 'E_CONTRACT_KEYS', 2);
  }
  if (typeof contract.operation !== 'string' || !contract.operation) {
    throw new FieldImpactError('contract.operation must be a non-empty string', 'E_CONTRACT_KEYS', 2);
  }
  if (typeof contract.targetField !== 'string' || !contract.targetField) {
    throw new FieldImpactError('contract.targetField must be a non-empty string', 'E_CONTRACT_KEYS', 2);
  }
  if (contract.match !== 'exact') {
    throw new FieldImpactError("contract.match must be 'exact'", 'E_CONTRACT_KEYS', 2);
  }
  if (typeof contract.domain !== 'string') {
    throw new FieldImpactError('contract.domain must be a string', 'E_CONTRACT_KEYS', 2);
  }
  if (
    !Array.isArray(contract.actors) ||
    contract.actors.some((a: unknown) => typeof a !== 'string')
  ) {
    throw new FieldImpactError('contract.actors must be an array of strings', 'E_CONTRACT_KEYS', 2);
  }
  return contract as Record<string, unknown>;
}

/** Exact operation → create|update mapping. The final exact segment after '.' or '__'
 *  must be `create` or `update`; no substring or heuristic inference from java-method. */
function exactAction(operation: string): 'create' | 'update' | null {
  const segment = operation.split(/[.__]/).pop() ?? '';
  if (segment === 'create' || segment === 'update') return segment;
  return null;
}

export interface FieldImpactOptions {
  graph: string;
  field: string;
  contract?: unknown;
  includeHeuristic?: boolean;
  maxHops?: number;
  strict?: boolean;
}

export interface FieldImpactReport {
  schema: string;
  runId: string;
  field: string;
  candidates: Array<{
    targetId: string;
    targetKind: string;
    hops: number;
    direction: 'in' | 'out';
    via: string[];
    provenance: string;
    epistemic: 'measured' | 'heuristic';
  }>;
  writeContract: {
    mode: 'exact-contract' | 'none';
    writeCandidates: Array<{
      targetId: string;
      operation: string;
      action: 'create' | 'update';
      actors: string[];
    }>;
    readOnlyTargets: Array<{ targetId: string; targetKind: string; write: false }>;
    reason: 'exact-contract-matched' | 'no-exact-operation-contract';
  };
  summary: {
    denominatorNodes: number;
    denominatorEdges: number;
    reachableNodes: number;
    candidateCount: number;
    heuristicCount: number;
    writeCandidateCount: number;
    none: boolean;
    channelEvidence: {
      surface: string;
      pattern: string;
      scope: string;
      hitCount: number;
      sweepEvidence: Record<string, unknown>;
    };
  };
}

/** Compute the deterministic `field-impact-v1` report over one graph file. */
export function computeFieldImpact(opts: FieldImpactOptions): FieldImpactReport {
  const field = opts.field.trim();
  if (!field.startsWith('orm-field:') || field.length <= 'orm-field:'.length) {
    throw new FieldImpactError('field must be an orm-field:<Entity>.<prop> node id', 'E_FIELD', 2);
  }
  const contract = parseContractInput(opts.contract);
  const includeHeuristic = Boolean(opts.includeHeuristic);
  const maxHops = opts.maxHops ?? DEFAULT_MAX_HOPS;
  const runId = 'fi-' + sha256(canonicalJson({ field, includeHeuristic, contract })).slice(0, 16);

  let graph: ImpactGraph;
  try {
    graph = loadImpactGraph(opts.graph);
  } catch (e) {
    if (e instanceof FieldImpactError && opts.strict && e.code === 'E_GRAPH_MISSING') {
      throw new FieldImpactError(e.message, e.code, 1);
    }
    throw e;
  }
  const fieldNode = graph.nodes.get(field);
  if (!fieldNode || fieldNode.kind !== 'orm-field') {
    throw new FieldImpactError(
      `field not found in graph: ${field}`,
      'E_FIELD_NOT_FOUND',
      opts.strict ? 1 : 2,
    );
  }

  // BFS over undirected incidence with per-edge direction from stored from→to.
  type Hit = Omit<DirectedIncidence, 'via'> & {
    hops: number;
    via: string[];
    targetKind: string;
  };
  const hits = new Map<string, Hit>();
  const pathVia = new Map<string, string[]>([[field, []]]);
  const pathHeuristic = new Map<string, boolean>([[field, false]]);
  const seen = new Set<string>([field]);
  let frontier = [field];
  for (let depth = 1; depth <= maxHops && frontier.length; depth++) {
    const next: string[] = [];
    for (const cur of frontier) {
      for (const e of graph.adj.get(cur) ?? []) {
        if (!includeHeuristic && e.epistemic === 'heuristic') continue;
        if (seen.has(e.to)) continue;
        seen.add(e.to);
        const via = [...(pathVia.get(cur) ?? []), e.kind];
        pathVia.set(e.to, via);
        // a heuristic edge anywhere on the path downgrades the whole path honestly
        pathHeuristic.set(e.to, Boolean(pathHeuristic.get(cur)) || e.epistemic === 'heuristic');
        // direction is the stored direction of the edge that reaches this node
        const node = graph.nodes.get(e.to);
        if (node && TARGET_KIND_SET.has(node.kind)) {
          const current: Hit = { ...e, hops: depth, via, targetKind: node.kind };
          hits.set(e.to, current);
        }
        next.push(e.to);
      }
    }
    frontier = next;
  }

  const candidates = [...hits.entries()]
    .map(([targetId, h]) => ({
      targetId,
      targetKind: h.targetKind,
      hops: h.hops,
      direction: h.direction,
      via: h.via,
      provenance: h.provenance,
      epistemic: pathHeuristic.get(targetId) ? ('heuristic' as const) : ('measured' as const),
    }))
    .sort((a, b) => compareUtf8(a.targetKind, b.targetKind) || compareUtf8(a.targetId, b.targetId));

  const readOnlyTargets = candidates
    .filter((c) => READ_ONLY_KINDS.has(c.targetKind))
    .map((c) => ({ targetId: c.targetId, targetKind: c.targetKind, write: false as const }));

  const candidateAction = contract ? exactAction(String(contract.operation)) : null;
  const exactContract =
    contract && candidateAction !== null && contract.targetField === field && contract.match === 'exact'
      ? contract
      : null;
  const action = exactContract ? candidateAction : null;
  const writeCandidates = exactContract && action
    ? [
        {
          targetId: field,
          operation: String(exactContract.operation),
          action,
          actors: [...(exactContract.actors as string[])].sort(compareUtf8),
        },
      ]
    : [];
  const writeContract = {
    mode: exactContract ? ('exact-contract' as const) : ('none' as const),
    writeCandidates,
    readOnlyTargets,
    reason: exactContract ? ('exact-contract-matched' as const) : ('no-exact-operation-contract' as const),
  };

  const denominatorEdges = graph.edges.filter(
    (e) => includeHeuristic || e.epistemic !== 'heuristic',
  ).length;
  const edgeKinds = [...new Set(graph.edges.map((e) => e.kind))].sort(compareUtf8);
  const targetKinds = [...new Set(candidates.map((c) => c.targetKind))].sort(compareUtf8);
  const none = candidates.length === 0;
  const summary = {
    denominatorNodes: graph.nodes.size,
    denominatorEdges,
    reachableNodes: seen.size,
    candidateCount: candidates.length,
    heuristicCount: candidates.filter((c) => c.epistemic === 'heuristic').length,
    writeCandidateCount: writeCandidates.length,
    none,
    channelEvidence: {
      surface: graph.surface,
      pattern: 'orm-field multi-hop BFS -> view-col|dict|java-method|state-transition|test',
      scope: `field=${field}; includeHeuristic=${includeHeuristic}; maxHops=${maxHops}; contract=${exactContract ? 'exact-contract' : 'none'}`,
      hitCount: candidates.length,
      sweepEvidence: {
        denominatorNodes: graph.nodes.size,
        denominatorEdges,
        reachableNodes: seen.size,
        edgeKinds,
        targetKinds,
        noneIsValidEmptySet: true,
        noHitToAbsentOrUnused: false,
      },
    },
  };
  return { schema: FIELD_IMPACT_SCHEMA, runId, field, candidates, writeContract, summary };
}
