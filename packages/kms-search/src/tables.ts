// src/tables.ts — data/*.csv sheets as first-class index objects (improvement design §7;
// roadmap knowledge-query-improvement-loop WI-T1). Mirrors structures.ts: one CSV -> one
// synthetic doc `<org>/<system>/table/<doc-slug>/<csv-stem>` with class='table-row' chunks
// (<=50 rows each, `col: value` compacted, empty cells dropped). Not registered in docs;
// deletion maintenance is prefix-based (`<org>/<system>/table/`).

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ChunkInput } from './types.ts';

const ROWS_PER_CHUNK = 50;

// ---- knowledge-object tables (WI1, design §2.1/§2.3/§2.4) -------------------
//
// The typed KnowledgeObject envelope lives in its own tables, separate from the
// disposable chunks FTS projection: a corpus rebuild rebuilds chunks, never objects.
// One envelope table (not per-type tables — type is a value, per design §2.1); links and
// anchors are normalized into their own tables with indexes so WI3/WI8 can query by
// link target and anchor ref without scanning JSON blobs. Lifecycle status is write-time
// data here; transition governance is WI3. Schema versioning follows the store.ts style:
// a meta table + CREATE TABLE IF NOT EXISTS (fresh tables, no data migration — rollback
// is drop-tables + remove the module).
export const KNOWLEDGE_OBJECT_SCHEMA = `
CREATE TABLE IF NOT EXISTS knowledge_objects (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  provenance TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  logical_key TEXT,
  anchors TEXT NOT NULL,
  links TEXT NOT NULL,
  unresolved_links TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_objects_type ON knowledge_objects(type);
CREATE INDEX IF NOT EXISTS idx_knowledge_objects_status ON knowledge_objects(status);

CREATE TABLE IF NOT EXISTS knowledge_object_links (
  from_id TEXT NOT NULL REFERENCES knowledge_objects(id) ON DELETE CASCADE,
  link_type TEXT NOT NULL,
  to_ref TEXT NOT NULL,
  resolved INTEGER NOT NULL,
  evidence_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_knowledge_object_links_to ON knowledge_object_links(to_ref);

CREATE TABLE IF NOT EXISTS knowledge_object_anchors (
  object_id TEXT NOT NULL REFERENCES knowledge_objects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  graph_fingerprint TEXT,
  confidence TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_knowledge_object_anchors_ref ON knowledge_object_anchors(ref);

CREATE TABLE IF NOT EXISTS knowledge_object_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS knowledge_object_unresolved_refs (
  object_id TEXT NOT NULL REFERENCES knowledge_objects(id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  token TEXT NOT NULL,
  reason TEXT NOT NULL,
  candidates TEXT,
  PRIMARY KEY (object_id, field, token)
);
`;

export const KNOWLEDGE_OBJECT_SCHEMA_VERSION = '1';

/** Idempotent: safe to run on every open; never migrates or drops existing rows. */
export function ensureKnowledgeObjectTables(db: DatabaseSync): void {
  db.exec(KNOWLEDGE_OBJECT_SCHEMA);
  // T1 (requirements-traceability design §2.2): `logical_key` rides on the same
  // idempotent-DDL convention — a database created before T1 lacks the column, and
  // CREATE TABLE IF NOT EXISTS never amends an existing table. Add it in place
  // (existing rows keep logical_key = NULL); never drops or rewrites anything.
  const columns = db.prepare('PRAGMA table_info(knowledge_objects)').all() as { name: string }[];
  if (!columns.some((c) => c.name === 'logical_key'))
    db.exec('ALTER TABLE knowledge_objects ADD COLUMN logical_key TEXT');
  // T6 (requirements-traceability design §2.3): `acceptance_refs` is the object-metadata
  // JSON column for the requirement-acceptance sidecar denominator — same idempotent-DDL
  // convention as `logical_key` (storage Decision, plan Phase 1: a dedicated column on
  // knowledge_objects, NOT the scalar knowledge_object_meta table which is keyed by `key`
  // alone and cannot hold per-object rows). Excluded from canonicalIdentity; attach-once
  // rules live in knowledge-objects.ts. Existing rows keep acceptance_refs = NULL.
  if (!columns.some((c) => c.name === 'acceptance_refs'))
    db.exec('ALTER TABLE knowledge_objects ADD COLUMN acceptance_refs TEXT');
  // after the column is guaranteed to exist (fresh or amended alike)
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_knowledge_objects_type_logical_key ' +
      'ON knowledge_objects(type, logical_key)',
  );
  db.prepare(
    'INSERT INTO knowledge_object_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING',
  ).run('schema_version', KNOWLEDGE_OBJECT_SCHEMA_VERSION);
}

// ---- nop-resource tables (WI4, design §2.5) ---------------------------------
//
// KMS-owned navigable nop-entropy VFS resources, physically separate from the
// knowledge_object_* tables above (disjoint owners: WI1 vs WI4) with no cross-table
// foreign keys. These rows are corpus-derived graph data: path-keyed, rebuildable,
// and replaced wholesale by the collector (src/nop-resources.ts) on every index
// build, unlike knowledge objects which survive corpus rebuilds. Resource metadata
// comes from paths and plain `app.module.yaml` manifests only — never from XDSL
// content (hard contract, sentinel-tested in tests/nop-resources.test.ts).
export const NOP_RESOURCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS nop_resources (
  id TEXT PRIMARY KEY,
  vfs_path TEXT NOT NULL UNIQUE,
  dsl_kind TEXT NOT NULL DEFAULT 'other',
  module_id TEXT,
  delta_layer TEXT,
  granularity TEXT NOT NULL DEFAULT 'path-list'
);
CREATE INDEX IF NOT EXISTS idx_nop_resources_module ON nop_resources(module_id);

CREATE TABLE IF NOT EXISTS nop_resource_edges (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  edge_kind TEXT NOT NULL,
  granularity TEXT NOT NULL DEFAULT 'path-list'
);
CREATE INDEX IF NOT EXISTS idx_nop_resource_edges_from ON nop_resource_edges(from_id);
CREATE INDEX IF NOT EXISTS idx_nop_resource_edges_to ON nop_resource_edges(to_id);

CREATE TABLE IF NOT EXISTS nop_resource_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

export const NOP_RESOURCE_SCHEMA_VERSION = '1';

/** Idempotent: safe to run on every open; never migrates or drops existing rows. */
export function ensureNopResourceTables(db: DatabaseSync): void {
  db.exec(NOP_RESOURCE_SCHEMA);
  db.prepare(
    'INSERT INTO nop_resource_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING',
  ).run('schema_version', NOP_RESOURCE_SCHEMA_VERSION);
}

// ---- derived artifact graph tables (erp-change-impact M2-WI5) ------------------
//
// `erp-artifact-graph-v1`: the third derived edge store (ruling 2026-12-27
// docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md 裁决二; owner
// doc knowledge-query.md §Derived Artifact Graph). A deterministic, rebuild-only
// projection joined from the registered analyzed/ data faces by
// tools/build-artifact-graph.mjs — it is NOT an authority: single source of truth
// stays in the source faces, these tables hold no fingerprint and encode no new
// facts. Physically separate from `nop_*` (disjoint lifecycle: the corpus index
// build wholesale-swaps kb.sqlite, which would wipe artifact tables living inside
// it, so the builder targets a sibling artifact-graph.sqlite file) and from
// `knowledge_object_*`; no cross-table foreign keys into either (ruling 6). Every
// edge carries per-edge `provenance` and `epistemic`; `unresolved=1` marks a join
// whose endpoint node was never materialized (recorded explicitly, never guessed).
export const ARTIFACT_GRAPH_SCHEMA = `
CREATE TABLE IF NOT EXISTS artifact_nodes (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  source_ref TEXT
);
CREATE INDEX IF NOT EXISTS idx_artifact_nodes_type ON artifact_nodes(type);

CREATE TABLE IF NOT EXISTS artifact_edges (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  edge_kind TEXT NOT NULL,
  via TEXT NOT NULL DEFAULT '',
  provenance TEXT NOT NULL,
  epistemic TEXT NOT NULL,
  unresolved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_artifact_edges_from ON artifact_edges(from_id);
CREATE INDEX IF NOT EXISTS idx_artifact_edges_to ON artifact_edges(to_id);
CREATE INDEX IF NOT EXISTS idx_artifact_edges_epistemic ON artifact_edges(epistemic);

CREATE TABLE IF NOT EXISTS artifact_graph_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

export const ARTIFACT_GRAPH_SCHEMA_VERSION = '1';

/** One artifact graph node row as the builder emits it. */
export interface ArtifactNodeRow {
  id: string;
  type: string;
  label: string;
  sourceRef: string | null;
}

/** One artifact graph edge row (per-edge provenance/epistemic; unresolved explicit). */
export interface ArtifactEdgeRow {
  id: string;
  fromId: string;
  toId: string;
  edgeKind: string;
  via: string;
  provenance: string;
  epistemic: string;
  unresolved: number;
}

/** Idempotent: safe to run on every open; never migrates or drops existing rows. */
export function ensureArtifactGraphTables(db: DatabaseSync): void {
  db.exec(ARTIFACT_GRAPH_SCHEMA);
  db.prepare(
    'INSERT INTO artifact_graph_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING',
  ).run('schema_version', ARTIFACT_GRAPH_SCHEMA_VERSION);
}

export interface TableDoc {
  target: string;
  chunks: ChunkInput[];
}

// minimal RFC4180: quoted fields with escaped quotes; the office-to-md pipeline emits
// plain doubles-quoted CSV, so this covers the corpus without a CSV dependency
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const push = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    push();
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') push();
    else if (ch === '\n') endRow();
    else if (ch !== '\r') field += ch;
  }
  if (field !== '' || row.length) endRow();
  return rows;
}

// dense row text: keep the row's non-empty cells as `colN: value`, skip all-empty rows.
// Wide office exports pad hundreds of empty columns — those never enter the index text.
function rowText(row: string[]): string {
  const cells: string[] = [];
  row.forEach((c, i) => {
    const v = c.trim();
    if (v) cells.push(`c${i}: ${v}`);
  });
  return cells.join(' | ');
}

function csvChunks(stem: string, rows: string[][]): ChunkInput[] {
  const headerHints = rows
    .slice(0, 8)
    .flatMap((r) => r.map((c) => c.trim()))
    .filter((c) => c && c.length >= 3 && c.length <= 40);
  const chunks: ChunkInput[] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_CHUNK) {
    const part = rows
      .slice(i, i + ROWS_PER_CHUNK)
      .map(rowText)
      .filter(Boolean)
      .join('\n');
    if (!part) continue;
    chunks.push({
      chapterFile: `${stem}.csv`,
      kind: 'table-row',
      ord: chunks.length,
      title: stem,
      summary: `data table ${stem} rows ${i + 1}-${Math.min(i + ROWS_PER_CHUNK, rows.length)}`,
      keywords: [stem, ...headerHints.slice(0, 10)],
      pages: [],
      breadcrumb: [stem],
      text: part,
    });
  }
  return chunks;
}

function parseTablePath(corpus: string, file: string): { target: string; stem: string } | null {
  const rel = path.relative(corpus, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const segs = rel.split(path.sep);
  const dataIdx = segs.indexOf('data');
  // <org>/<system>/data/.. is the shallowest layout (doc-level orgs); anything above that
  // (e.g. a bare root CSV) has no org/system head to hang the synthetic target on
  if (dataIdx < 2) return null;
  const org = segs[0];
  const system = segs[1];
  const docSlug = segs[dataIdx - 1];
  const stem = segs[segs.length - 1].replace(/\.csv$/i, '');
  return { target: `${org}/${system}/table/${docSlug}/${stem}`, stem };
}

export function tableDoc(corpus: string, file: string): TableDoc | null {
  const parsed = parseTablePath(corpus, file);
  if (!parsed) return null;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const rows = parseCsvRows(text);
  const chunks = csvChunks(parsed.stem, rows);
  if (!chunks.length) return null;
  return { target: parsed.target, chunks };
}

export function* walkTables(corpus: string): Generator<string> {
  const stack = [corpus];
  while (stack.length) {
    const dir = stack.pop() as string;
    let dirents;
    try {
      dirents = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of dirents) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.name.toLowerCase().endsWith('.csv')) yield full;
    }
  }
}
