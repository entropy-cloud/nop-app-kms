// src/graph.ts — full structure-graph loader + deterministic queries
// (improvement design §2; roadmap knowledge-query-improvement-loop WI-G1).
//
// Unlike loadConceptMap() (glossary.ts), which keeps only term-term 1-hop adjacency
// for understandQuery, this loader keeps EVERY node (term:* + structure targets) and
// every typed edge (co-occurs/field-of/enumerates/relates-to/uses-message/parent-of/
// key-field-of). All queries are zero-LLM and deterministic; a missing or broken file
// is a silent null (domain-layer degradation), never a throw.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadGlossary, normalizeKey, resolveGlossaryPath, understandQuery } from './glossary.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

export interface GraphNode {
  id: string;
  label: string;
  kind: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: string;
  weight?: number;
  evidence?: string;
  confidence?: string;
}

export interface LoadedGraph {
  file: string;
  nodes: Map<string, GraphNode>;
  /** node id -> incident edges (both directions; traversal is undirected) */
  adj: Map<string, GraphEdge[]>;
}

export const EDGE_KINDS = [
  'co-occurs',
  'field-of',
  'enumerates',
  'relates-to',
  'uses-message',
  'parent-of',
  'key-field-of',
] as const;

export interface GraphQuery {
  depth: number;
  kinds: Set<string> | null;
  limit: number;
}

export interface NeighborResult {
  node: GraphNode;
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
}

export interface PathResult {
  found: boolean;
  hops: number;
  paths: { path: string[]; edges: GraphEdge[] }[];
}

const cache = new Map<string, { key: string; graph: LoadedGraph | null }>();

export function loadFullGraph(file: string): LoadedGraph | null {
  if (!file || !existsSync(file)) return null;
  let st: { mtimeMs: number; size: number };
  try {
    st = statSync(file);
  } catch {
    return null;
  }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = cache.get(file);
  if (hit && hit.key === key) return hit.graph;
  let graph: LoadedGraph | null = null;
  try {
    const doc = yaml.load(readFileSync(file, 'utf8')) as { nodes?: unknown[]; edges?: unknown[] };
    const nodes = new Map<string, GraphNode>();
    for (const item of doc.nodes ?? []) {
      const n = item as { id?: unknown; label?: unknown; kind?: unknown } | null;
      if (!n || typeof n.id !== 'string') continue;
      nodes.set(n.id, {
        id: n.id,
        label: typeof n.label === 'string' ? n.label : '',
        kind: typeof n.kind === 'string' ? n.kind : 'unknown',
      });
    }
    const adj = new Map<string, GraphEdge[]>();
    const add = (a: string, e: GraphEdge) => {
      const list = adj.get(a) ?? [];
      list.push(e);
      adj.set(a, list);
    };
    for (const item of doc.edges ?? []) {
      const e = item as {
        from?: unknown;
        to?: unknown;
        kind?: unknown;
        weight?: unknown;
        evidence?: unknown;
        confidence?: unknown;
      } | null;
      if (!e || typeof e.from !== 'string' || typeof e.to !== 'string') continue;
      if (!nodes.has(e.from) || !nodes.has(e.to) || e.from === e.to) continue;
      const edge: GraphEdge = {
        from: e.from,
        to: e.to,
        kind: typeof e.kind === 'string' ? e.kind : 'relates-to',
        ...(typeof e.weight === 'number' ? { weight: e.weight } : {}),
        ...(typeof e.evidence === 'string' ? { evidence: e.evidence } : {}),
        ...(typeof e.confidence === 'string' ? { confidence: e.confidence } : {}),
      };
      add(e.from, edge);
      add(e.to, { ...edge, from: e.to, to: e.from });
    }
    graph = { file, nodes, adj };
  } catch {
    graph = null;
  }
  cache.set(file, { key, graph });
  return graph;
}

// test hook: reset the mtime-keyed cache
export function resetGraphCache(): void {
  cache.clear();
}

const byWeightThenId = (a: GraphEdge, b: GraphEdge) =>
  (b.weight ?? 0) - (a.weight ?? 0) || a.to.localeCompare(b.to) || a.kind.localeCompare(b.kind);

// BFS neighbors: per level, candidate edges sorted by (weight desc, target id asc),
// capped at `limit` per level; `truncated` reports any level that hit the cap.
export function graphNeighbors(g: LoadedGraph, id: string, q: GraphQuery): NeighborResult | null {
  const node = g.nodes.get(id);
  if (!node) return null;
  const seen = new Set<string>([id]);
  let frontier = [id];
  const outNodes: GraphNode[] = [];
  const outEdges: GraphEdge[] = [];
  let truncated = false;
  for (let d = 0; d < q.depth && frontier.length; d++) {
    const next: string[] = [];
    const levelEdges: GraphEdge[] = [];
    for (const cur of frontier) {
      for (const e of g.adj.get(cur) ?? []) {
        if (q.kinds && !q.kinds.has(e.kind)) continue;
        levelEdges.push(e);
      }
    }
    levelEdges.sort(byWeightThenId);
    let taken = 0;
    for (const e of levelEdges) {
      if (seen.has(e.to)) continue;
      if (taken >= q.limit) {
        truncated = true;
        break;
      }
      const target = g.nodes.get(e.to);
      if (!target) continue;
      seen.add(e.to);
      outEdges.push(e);
      outNodes.push(target);
      next.push(e.to);
      taken++;
    }
    frontier = next;
  }
  return { node, nodes: outNodes, edges: outEdges, truncated };
}

// BFS shortest paths between two nodes; ties are resolved deterministically by
// lexicographic node-id sequence. `limit` caps how many equal-length paths return.
export function graphPath(
  g: LoadedGraph,
  from: string,
  to: string,
  maxHops: number,
  limit: number,
): PathResult {
  if (!g.nodes.has(from) || !g.nodes.has(to)) return { found: false, hops: -1, paths: [] };
  if (from === to) return { found: true, hops: 0, paths: [{ path: [from], edges: [] }] };
  // BFS levels
  const levels: string[][] = [[from]];
  const dist = new Map<string, number>([[from, 0]]);
  for (let d = 1; d <= maxHops; d++) {
    const prev = levels[d - 1];
    const cur: string[] = [];
    for (const u of prev) {
      for (const e of g.adj.get(u) ?? []) {
        if (dist.has(e.to)) continue;
        dist.set(e.to, d);
        cur.push(e.to);
      }
    }
    levels.push(cur);
    if (dist.has(to)) break;
  }
  const hops = dist.get(to);
  if (hops === undefined) return { found: false, hops: -1, paths: [] };
  // backtrack all shortest paths, then order by node-id sequence for determinism
  const paths: string[][] = [];
  const walk = (node: string, acc: string[]) => {
    if (paths.length >= 200) return; // combinatorial guard; sorting keeps it deterministic
    if (node === from) {
      paths.push([from, ...acc.slice().reverse()]);
      return;
    }
    for (const e of g.adj.get(node) ?? []) {
      if (dist.get(e.to) === (dist.get(node) ?? 0) - 1) walk(e.to, [...acc, node]);
    }
  };
  walk(to, []);
  paths.sort((a, b) => a.join('\u0000').localeCompare(b.join('\u0000')));
  const out = paths.slice(0, Math.max(1, limit)).map((seq) => {
    const edges: GraphEdge[] = [];
    for (let i = 0; i + 1 < seq.length; i++) {
      const e = (g.adj.get(seq[i]) ?? []).find((x) => x.to === seq[i + 1]);
      if (e) edges.push(e);
    }
    return { path: seq, edges };
  });
  return { found: true, hops, paths: out };
}

// node id lookup for the graph endpoints: exact id first, then a unique
// normalized-suffix match (e.g. "0100" -> "term:0100"), else null
export function resolveNodeId(g: LoadedGraph, raw: string): string | null {
  if (g.nodes.has(raw)) return raw;
  const key = normalizeKey(raw);
  if (!key) return null;
  let found: string | null = null;
  for (const id of g.nodes.keys()) {
    const norm = normalizeKey(id.replace(/^term:/, ''));
    if (norm === key) {
      if (found !== null) return null; // ambiguous: refuse rather than guess
      found = id;
    }
  }
  return found;
}

// ---- guidance / retrieval enrichment (improvement design §3; WI-G2) ----
// Query-side: glossary hits map onto graph term nodes, typed edges widen navigation.
// Deliberately independent of whether structure chunks are in the search candidate set —
// that dial (domain.structure.enabled) belongs to the retrieval-quality ablation.
// co-occurs edges never participate: chapter co-occurrence is too weak to steer.

const GUIDANCE_EDGE_KINDS = [
  'field-of',
  'key-field-of',
  'enumerates',
  'uses-message',
  'relates-to',
];
const SEED_EDGE_KINDS = ['uses-message', 'field-of', 'key-field-of', 'enumerates'];

export function loadConfigGraph(config: any): LoadedGraph | null {
  const cfg = config?.domain?.conceptMap;
  if (!cfg?.enabled) return null;
  return loadFullGraph(resolveGlossaryPath(String(cfg.path || '')));
}

// shared query-side context: match the query against structure-node LABELS (label grip:
// a node qualifies when its normalized label contains >=2 query words, or one query word
// plus a 3-4 digit number that also appears in the query — message-type/advice numbers). Glossary
// term nodes with typed edges join as a secondary source. Deterministic: rank by match
// count desc then id asc, cap 3.
const QUERY_NODE_CAP = 3;

function queryGraphContext(
  config: any,
  q: string,
): {
  graph: LoadedGraph;
  nodeIds: string[];
  norm: string;
} | null {
  const graph = loadConfigGraph(config);
  if (!graph) return null;
  const norm = normalizeKey(q);
  if (!norm) return null;
  const words = norm.split(' ').filter((w) => w.length >= 2);
  const numbers = words.filter((w) => /^\d{3,4}$/.test(w));
  const scored: { id: string; score: number }[] = [];
  for (const [id, node] of graph.nodes) {
    if (node.kind === 'term') continue;
    const label = normalizeKey(`${node.label} ${id.split('/').pop() ?? ''}`);
    if (!label) continue;
    let hits = 0;
    let numberHit = false;
    for (const w of words) {
      if (!label.includes(w)) continue;
      hits++;
      if (numbers.includes(w)) numberHit = true;
    }
    const qualifies =
      hits >= 2 || (hits >= 1 && numberHit) || numbers.some((n) => label.includes(n));
    if (qualifies) scored.push({ id, score: hits + (numberHit ? 1 : 0) });
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const nodeIds = scored.slice(0, QUERY_NODE_CAP).map((s) => s.id);
  // secondary: glossary term nodes that themselves carry typed edges
  const glCfg = config?.domain?.glossary;
  const glossary = glCfg?.enabled
    ? loadGlossary(resolveGlossaryPath(String(glCfg.path || '')))
    : null;
  if (glossary) {
    for (const hit of understandQuery(glossary, q, 3).terms) {
      const id = hit.canonical.startsWith('term:') ? hit.canonical : `term:${hit.canonical}`;
      const adj = graph.adj.get(id) ?? [];
      if (adj.some((e) => GUIDANCE_EDGE_KINDS.includes(e.kind)) && !nodeIds.includes(id)) {
        nodeIds.push(id);
      }
    }
  }
  if (!nodeIds.length) return null;
  return { graph, nodeIds, norm };
}

// related_terms enrichment: typed-edge neighbour labels of the query's term nodes
export function graphRelatedForQuery(
  config: any,
  q: string,
  existing: string[],
  cap = 5,
): string[] {
  const ctx = queryGraphContext(config, q);
  if (!ctx) return existing;
  const out = existing.slice();
  const seen = new Set(out.map((s) => normalizeKey(s)));
  for (const nodeId of ctx.nodeIds) {
    for (const e of ctx.graph.adj.get(nodeId) ?? []) {
      if (!GUIDANCE_EDGE_KINDS.includes(e.kind)) continue;
      const label = ctx.graph.nodes.get(e.to)?.label ?? '';
      const surface = label.length > 60 ? `${label.slice(0, 57).trimEnd()}...` : label;
      if (!surface) continue;
      const key = normalizeKey(surface);
      if (!key || ctx.norm.includes(key) || seen.has(key)) continue;
      seen.add(key);
      out.push(surface);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

// dig_deeper enrichment: typed structure neighbours of the query's term nodes, strongest
// edge first. chapter:null tells the agent the doc is a structure synthetic doc —
// navigate with /v1/search?doc=<target>, not /chapter.
export function graphDigForQuery(
  config: any,
  q: string,
  cap: number,
): { doc: string; chapter: null; pages: null }[] {
  const ctx = queryGraphContext(config, q);
  if (!ctx) return [];
  const best = new Map<string, number>();
  for (const nodeId of ctx.nodeIds) {
    for (const e of ctx.graph.adj.get(nodeId) ?? []) {
      if (!GUIDANCE_EDGE_KINDS.includes(e.kind)) continue;
      const target = ctx.graph.nodes.get(e.to);
      if (!target || target.kind === 'term') continue;
      const w = e.weight ?? 0;
      if ((best.get(e.to) ?? -1) < w) best.set(e.to, w);
    }
  }
  return [...best.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, Math.max(0, cap))
    .map(([doc]) => ({ doc, chapter: null, pages: null }));
}

// deepsearch graph seeds: the query's term nodes -> 1-hop structure neighbours (typed
// edges) -> synthetic doc targets. The caller doc-filters the SAME query text against
// each target; the min-evidence-score gate still applies.
export function graphSeedDocs(config: any, q: string, cap = 2): string[] {
  if (config?.deepsearch?.['graph-seeds'] === false) return [];
  if (!config?.domain?.structure?.enabled) return [];
  const ctx = queryGraphContext(config, q);
  if (!ctx) return [];
  const out: string[] = [];
  for (const nodeId of ctx.nodeIds) {
    for (const e of ctx.graph.adj.get(nodeId) ?? []) {
      if (!SEED_EDGE_KINDS.includes(e.kind)) continue;
      if (ctx.graph.nodes.get(e.to)?.kind === 'term') continue;
      if (!out.includes(e.to)) out.push(e.to);
      if (out.length >= cap) return out;
    }
  }
  return out;
}
