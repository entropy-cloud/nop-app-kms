// src/graph.ts — full structure-graph loader + deterministic queries
// (improvement design §2; roadmap knowledge-query-improvement-loop WI-G1).
//
// Unlike loadConceptMap() (glossary.ts), which keeps only term-term 1-hop adjacency
// for understandQuery, this loader keeps EVERY node (term:* + structure targets) and
// every typed edge (co-occurs/field-of/enumerates/relates-to/uses-message/parent-of/
// key-field-of). All queries are zero-LLM and deterministic; a missing or broken file
// is a silent null (domain-layer degradation), never a throw.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PACKAGE_ROOT, resolvePath } from './config.ts';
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
  /** optional library scope (WI15): untagged curated edges stay visible to all libraries */
  library?: string;
  /**
   * M2-WI9: stored edge direction, reported ONLY for artifact-graph-sourced edges
   * (`out` = traversal direction matches the stored from→to; `in` = reversed). The
   * curated/nop/published loaders never set it, so conformance/canonical fixture deepEqual
   * key sets are unchanged (their runs see no artifact store). Traversal stays undirected.
   */
  direction?: 'out' | 'in';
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
  // WI4 (design §2.5): nop-entropy platform structure edges. Corpus-level (never
  // library-tagged — see src/nop-resources.ts header); `nop-resource-of` is the module
  // containment edge added so module nodes are not unreachable islands (decision
  // recorded there).
  'nop-module-dep',
  'nop-delta-override',
  'nop-resource-of',
  // WI5 (erp-artifact-graph-v1): derived artifact graph edge kinds — additive, see
  // the loader comment below for the provenance/epistemic contract.
  'derives-from',
  'binds-by-name',
  'injects',
  'calls',
  'overrides',
  'delta-overrides',
  'displays',
  'validates-by-dict',
  'grants',
  'tested-by',
  'covers',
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

/** Shared YAML -> LoadedGraph parser. The curated loader keeps its strict behavior
 *  (an edge whose endpoints are undeclared is dropped); the published loader synthesizes
 *  section nodes so newly published cross-references are navigable immediately. */
function readGraphFile(file: string, implicitNodes: boolean): LoadedGraph | null {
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
        library?: unknown;
      } | null;
      if (!e || typeof e.from !== 'string' || typeof e.to !== 'string') continue;
      if (e.from === e.to) continue;
      if (!nodes.has(e.from) || !nodes.has(e.to)) {
        if (!implicitNodes) continue;
        for (const id of [e.from, e.to]) {
          if (!nodes.has(id)) nodes.set(id, { id, label: id, kind: 'section' });
        }
      }
      const edge: GraphEdge = {
        from: e.from,
        to: e.to,
        kind: typeof e.kind === 'string' ? e.kind : 'relates-to',
        ...(typeof e.weight === 'number' ? { weight: e.weight } : {}),
        ...(typeof e.evidence === 'string' ? { evidence: e.evidence } : {}),
        ...(typeof e.confidence === 'string' ? { confidence: e.confidence } : {}),
        ...(typeof e.library === 'string' ? { library: e.library } : {}),
      };
      add(e.from, edge);
      add(e.to, { ...edge, from: e.to, to: e.from });
    }
    return { file, nodes, adj };
  } catch {
    return null;
  }
}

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
  const graph = readGraphFile(file, false);
  cache.set(file, { key, graph });
  return graph;
}

/** WI15: additional per-library publication source (never replaces the curated map). */
export function loadPublishedGraph(libraryCorpusRoot: string): LoadedGraph | null {
  if (!libraryCorpusRoot) return null;
  const file = path.join(libraryCorpusRoot, 'graph-published.yaml');
  if (!existsSync(file)) return null;
  return readGraphFile(file, true);
}

// ---- nop-resource graph source (WI4, design §2.5) ------------------------------
//
// KMS-owned `nop-module` / `nop-resource` nodes built from the nop_resources /
// nop_resource_edges tables inside the disposable index db (kb.sqlite). Read-only,
// mtime-keyed cache, silent null on any absence or breakage — the same degradation
// contract as the curated loader. Node ids: `nop-module:<moduleId>`,
// `nop-resource:<vfsPath>`. Edges carry no `library` tag: the nop graph is
// corpus-level platform structure, visible through every library filter.

const nopGraphCache = new Map<string, { key: string; graph: LoadedGraph | null }>();

/** Index db path implied by a config tree (mirrors index.ts: `index.root` + kb.sqlite). */
function nopIndexDbPath(config: any): string {
  const root = config?.index?.root
    ? resolvePath(String(config.index.root), PACKAGE_ROOT)
    : path.join(PACKAGE_ROOT, 'index-data');
  return path.join(root, 'kb.sqlite');
}

export function loadNopResourceGraph(dbPath: string): LoadedGraph | null {
  if (!dbPath || !existsSync(dbPath)) return null;
  let st: { mtimeMs: number; size: number };
  try {
    st = statSync(dbPath);
  } catch {
    return null;
  }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = nopGraphCache.get(dbPath);
  if (hit && hit.key === key) return hit.graph;
  const graph = readNopResourceDb(dbPath);
  nopGraphCache.set(dbPath, { key, graph });
  return graph;
}

function readNopResourceDb(dbPath: string): LoadedGraph | null {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN (?,?)")
      .all('nop_resources', 'nop_resource_edges') as unknown as { name: string }[];
    if (tables.length < 2) return null;
    const nodes = new Map<string, GraphNode>();
    const resourceRows = db
      .prepare(
        'SELECT id, vfs_path, dsl_kind, module_id, delta_layer FROM nop_resources ORDER BY id',
      )
      .all() as unknown as Array<{
      id: string;
      vfs_path: string;
      dsl_kind: string;
      module_id: string | null;
      delta_layer: string | null;
    }>;
    for (const row of resourceRows) {
      if (nodes.has(row.id)) continue;
      const label =
        row.dsl_kind === 'module' ? row.vfs_path : (row.vfs_path.split('/').pop() ?? row.vfs_path);
      nodes.set(row.id, {
        id: row.id,
        label,
        kind: row.dsl_kind === 'module' ? 'nop-module' : 'nop-resource',
      });
    }
    if (!nodes.size) return null;
    const adj = new Map<string, GraphEdge[]>();
    const add = (a: string, e: GraphEdge) => {
      const list = adj.get(a) ?? [];
      list.push(e);
      adj.set(a, list);
    };
    const edgeRows = db
      .prepare(
        'SELECT from_id, to_id, edge_kind FROM nop_resource_edges ORDER BY from_id, to_id, edge_kind',
      )
      .all() as unknown as Array<{ from_id: string; to_id: string; edge_kind: string }>;
    for (const row of edgeRows) {
      if (row.from_id === row.to_id) continue;
      const edge: GraphEdge = { from: row.from_id, to: row.to_id, kind: row.edge_kind };
      add(row.from_id, edge);
      add(row.to_id, { ...edge, from: row.to_id, to: row.from_id });
      // an edge whose module endpoint has no resource row (dependsOn to an absent
      // module dir) still navigates: synthesize the node like the published loader does
      for (const id of [row.from_id, row.to_id]) {
        if (!nodes.has(id)) nodes.set(id, { id, label: id, kind: 'section' });
      }
    }
    return { file: dbPath, nodes, adj };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
}

// ---- derived artifact graph source (WI5, erp-artifact-graph-v1) ------------------
//
// Read-only loader over the ARTIFACT_GRAPH_SCHEMA tables in the builder's own db
// file (default `<index root>/artifact-graph.sqlite` — a sibling of kb.sqlite
// because the corpus rebuild swaps kb.sqlite wholesale). Same mtime-keyed cache and
// silent-null degradation contract as the nop-resource loader. Per ruling 5: every
// edge keeps its `provenance` in `evidence` and its `epistemic` in `confidence`;
// name-match edges are ALWAYS `heuristic` and query-filterable — they carry the
// `library: 'name-match'` tag, so filterEdgesForLibrary scopes them out of any real
// library view while unfiltered navigation still sees them (measured edges stay
// untagged = visible everywhere). Edges with unresolved=1 and a missing endpoint
// are dropped here (the unresolved fact lives in the db row + builder report), like
// the curated loader dropping undeclared endpoints.
const artifactGraphCache = new Map<string, { key: string; graph: LoadedGraph | null }>();

/** Artifact graph db path implied by a config tree: `<index root>/artifact-graph.sqlite`. */
export function artifactGraphDbPath(config: any): string {
  const root = config?.index?.root
    ? resolvePath(String(config.index.root), PACKAGE_ROOT)
    : path.join(PACKAGE_ROOT, 'index-data');
  return path.join(root, 'artifact-graph.sqlite');
}

export function loadArtifactGraph(dbPath: string): LoadedGraph | null {
  if (!dbPath || !existsSync(dbPath)) return null;
  let st: { mtimeMs: number; size: number };
  try {
    st = statSync(dbPath);
  } catch {
    return null;
  }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = artifactGraphCache.get(dbPath);
  if (hit && hit.key === key) return hit.graph;
  const graph = readArtifactGraphDb(dbPath);
  artifactGraphCache.set(dbPath, { key, graph });
  return graph;
}

// test hook: reset the artifact-graph mtime-keyed cache
export function resetArtifactGraphCache(): void {
  artifactGraphCache.clear();
}

function readArtifactGraphDb(dbPath: string): LoadedGraph | null {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN (?,?)")
      .all('artifact_nodes', 'artifact_edges') as unknown as { name: string }[];
    if (tables.length < 2) return null;
    const nodes = new Map<string, GraphNode>();
    const nodeRows = db
      .prepare('SELECT id, type, label FROM artifact_nodes ORDER BY id')
      .all() as unknown as Array<{ id: string; type: string; label: string }>;
    for (const row of nodeRows) {
      if (!nodes.has(row.id))
        nodes.set(row.id, { id: row.id, label: row.label || row.id, kind: row.type });
    }
    const edgeRows = db
      .prepare(
        `SELECT from_id, to_id, edge_kind, via, provenance, epistemic, unresolved
         FROM artifact_edges ORDER BY from_id, to_id, edge_kind, id`,
      )
      .all() as unknown as Array<{
      from_id: string;
      to_id: string;
      edge_kind: string;
      via: string;
      provenance: string;
      epistemic: string;
      unresolved: number;
    }>;
    const adj = new Map<string, GraphEdge[]>();
    const add = (a: string, e: GraphEdge) => {
      const list = adj.get(a) ?? [];
      list.push(e);
      adj.set(a, list);
    };
    for (const row of edgeRows) {
      if (row.from_id === row.to_id) continue;
      if (row.unresolved && (!nodes.has(row.from_id) || !nodes.has(row.to_id))) continue;
      const edge: GraphEdge = {
        from: row.from_id,
        to: row.to_id,
        kind: row.edge_kind,
        evidence: row.provenance,
        confidence: row.epistemic,
        ...(row.epistemic === 'heuristic' ? { library: 'name-match' } : {}),
      };
      // M2-WI9: artifact edges keep their db-layer direction truthfully — the from-side
      // incidence reports `out`, the to-side `in` (mergeGraphs dedups per directed copy,
      // and only this loader sets the field).
      add(row.from_id, { ...edge, direction: 'out' });
      add(row.to_id, { ...edge, from: row.to_id, to: row.from_id, direction: 'in' });
    }
    if (!nodes.size) return null;
    return { file: dbPath, nodes, adj };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
}

// test hook: reset the nop-graph mtime-keyed cache
export function resetNopGraphCache(): void {
  nopGraphCache.clear();
}

/** Merge graphs without mutating the inputs. Edge identity includes the library tag so
 *  the same curated edge is never duplicated by a publication. */
export function mergeGraphs(...graphs: (LoadedGraph | null | undefined)[]): LoadedGraph | null {
  const present = graphs.filter((g): g is LoadedGraph => !!g);
  if (!present.length) return null;
  const nodes = new Map<string, GraphNode>();
  const adj = new Map<string, GraphEdge[]>();
  const seen = new Map<string, GraphEdge>();
  const add = (a: string, e: GraphEdge) => {
    const list = adj.get(a) ?? [];
    list.push(e);
    adj.set(a, list);
  };
  for (const g of present) {
    for (const [id, node] of g.nodes) if (!nodes.has(id)) nodes.set(id, node);
  }
  for (const g of present) {
    for (const [id, edges] of g.adj) {
      for (const e of edges) {
        const key = [e.from, e.to, e.kind, e.library ?? '', e.evidence ?? ''].join('\u0000');
        if (seen.has(key)) continue;
        seen.set(key, e);
        add(id, e);
      }
    }
  }
  return { file: present[0].file, nodes, adj };
}

/** Keep only edges visible to `library`: tagged with that library or untagged. */
export function filterEdgesForLibrary(graph: LoadedGraph, library: string): LoadedGraph {
  const adj = new Map<string, GraphEdge[]>();
  for (const [id, edges] of graph.adj) {
    const kept = edges.filter((e) => e.library === undefined || e.library === library);
    if (kept.length) adj.set(id, kept);
  }
  return { file: graph.file, nodes: graph.nodes, adj };
}

/** Curated map + optional per-library publication, scoped to one library. When
 *  `libraryCorpusRoot` is omitted this is a pure library filter over the curated map. */
export function loadLibraryGraph(
  graph: LoadedGraph | null,
  library: string,
  libraryCorpusRoot?: string | null,
): LoadedGraph | null {
  if (!graph) return null;
  const published = libraryCorpusRoot ? loadPublishedGraph(libraryCorpusRoot) : null;
  const merged = mergeGraphs(graph, published);
  return merged ? filterEdgesForLibrary(merged, library) : null;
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
  // WI4: the KMS-owned nop-resource graph is independent platform structure and is
  // served even when the curated concept map is off (`enabled !== true`, matching the
  // documented boolean semantics). Absent nop data still degrades to null.
  const nopGraph = loadNopResourceGraph(nopIndexDbPath(config));
  // WI5: the derived artifact graph joins the same navigation path — merged so
  // graphNeighbors/graphPath/resolveNodeId traverse it without special-casing.
  // Absent artifact data degrades to null (same contract as the nop graph).
  const artifactGraph = loadArtifactGraph(artifactGraphDbPath(config));
   if (cfg?.enabled !== true) return mergeGraphs(nopGraph, artifactGraph);
   // Enabled: merge so graphNeighbors/graphPath/resolveNodeId navigate both without
   // special-casing; an absent nop table leaves the curated map unchanged.
   return mergeGraphs(
     loadFullGraph(resolveGlossaryPath(String(cfg.path || ''))),
     nopGraph,
    artifactGraph,
   );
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
  graphOverride?: LoadedGraph | null,
): {
  graph: LoadedGraph;
  nodeIds: string[];
  norm: string;
} | null {
  const graph = graphOverride ?? loadConfigGraph(config);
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
export function graphSeedDocs(
  config: any,
  q: string,
  cap = 2,
  graphOverride?: LoadedGraph | null,
): string[] {
  if (config?.deepsearch?.['graph-seeds'] === false) return [];
  if (!config?.domain?.structure?.enabled) return [];
  const ctx = queryGraphContext(config, q, graphOverride);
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
