// src/store.ts — SQLite persistence for the pre-index (node:sqlite built-in binding).
//
// Binding selection (roadmap WI-1d deliverable, see plans/2026-10-15-2112-kqs-wi1):
// node:sqlite wins over better-sqlite3 — FTS5 + trigram verified working on node >=25
// (engines parity with analyzed-pipeline), zero native dependency (design S0 red line).
// The experimental warning is accepted; swapping bindings would touch only this file.
//
// Schema (design S3): chunks (fact table, business key (doc, chapter_file, kind, ord)),
// chunks_fts (FTS5 external-content table kept in sync by triggers, BM25 text channel),
// vectors (per-chunk Float32 BLOB, append-only), docs (freshness), embed_cache
// (content-hash embedding cache, WI-2), index_meta (checkpoint/attempt state, WI-2).
//
// Incremental semantics: upsertDoc compares text_hash per chunk — unchanged chunks are
// left untouched (zero cost), changed ones are rewritten with embedded_at=NULL (re-embed
// pending), vanished ones deleted. Full rebuilds go through rebuildAtomically (tmp file +
// rename; query processes open read-only and never see a half-written index).

import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { ChunkInput, DocRow } from './types.ts';
import { embedCacheKeyForChunk } from './embed.ts';
import { ensureArtifactGraphTables, ensureNopResourceTables } from './tables.ts';
import type { NopResource, NopResourceEdge } from './nop-resources.ts';
import type { ArtifactEdgeRow, ArtifactNodeRow } from './tables.ts';
import { stderrLine } from './log.ts';

export const TOKENIZER_SQL: Record<string, string> = {
  trigram: "tokenize='trigram'",
  unicode61: "tokenize='unicode61 remove_diacritics 2'",
};

// Journal mode stays the default (DELETE): a WAL db keeps -wal/-shm sidecar files alive,
// which would replay stale frames over the fresh file after a rename-based atomic rebuild.
// busy_timeout lets incremental writers wait out concurrent read transactions instead of
// throwing SQLITE_BUSY.
const SCHEMA = (tokenizer: string): string => `
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY,
  doc TEXT NOT NULL,
  class TEXT,
  region TEXT,
  effective TEXT,
  chapter_file TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',
  ord INTEGER NOT NULL DEFAULT 0,
  title TEXT,
  summary TEXT,
  keywords TEXT,
  pages TEXT,
  breadcrumb TEXT,
  image_ref TEXT,
  text TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  embedded_at INTEGER,
  UNIQUE(doc, chapter_file, kind, ord)
);
CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text, title, summary,
  content='chunks', content_rowid='id',
  ${TOKENIZER_SQL[tokenizer] || TOKENIZER_SQL.trigram}
);
CREATE TRIGGER IF NOT EXISTS chunks_fts_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, text, title, summary) VALUES (new.id, new.text, new.title, new.summary);
END;
CREATE TRIGGER IF NOT EXISTS chunks_fts_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text, title, summary)
  VALUES ('delete', old.id, old.text, old.title, old.summary);
END;
CREATE TRIGGER IF NOT EXISTS chunks_fts_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text, title, summary)
  VALUES ('delete', old.id, old.text, old.title, old.summary);
  INSERT INTO chunks_fts(rowid, text, title, summary) VALUES (new.id, new.text, new.title, new.summary);
END;

-- vectors is a mapping table only: the float32 payload lives once in embed_cache, keyed by
-- text_hash. Before this split the same bytes were stored twice (vectors.vec +
-- embed_cache.vec) — 17k chunks x 1024 dims = 141 MB of duplicated blobs. Two chunks with
-- identical text share one cache row for free (embedding cache dedup by construction).
CREATE TABLE IF NOT EXISTS vectors (
  chunk_id INTEGER PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
  dim INTEGER NOT NULL,
  text_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS docs (
  target TEXT PRIMARY KEY,
  class TEXT,
  s5_at TEXT,
  content_version TEXT,
  indexed_at INTEGER,
  chunk_count INTEGER
);

CREATE TABLE IF NOT EXISTS embed_cache (
  text_hash TEXT PRIMARY KEY,
  dim INTEGER NOT NULL,
  vec BLOB NOT NULL,
  model TEXT,
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS index_meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

export function sha256Short(text: string): string {
  // content hash for change detection only (DocsGPT lesson: never a reference key)
  // — short form keeps the db smaller and is collision-safe for change detection
  // at these corpus sizes.
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

export function openStore(
  dbPath: string,
  {
    tokenizer = 'trigram',
    readOnly = false,
    bulkFts = false,
  }: { tokenizer?: string; readOnly?: boolean; bulkFts?: boolean } = {},
): Store {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath, readOnly ? { readOnly: true } : {});
  if (readOnly) {
    // A read-only handle never runs SCHEMA, so it needs the pragmas SCHEMA would have set
    // (same reasoning as openReadOnly in http.ts) — and it must NOT attempt the migration.
    db.exec('PRAGMA busy_timeout = 5000');
  } else {
    db.exec(SCHEMA(tokenizer));
    // WI4: nop-resource tables are derived index data carried by the same disposable
    // index file; a writable open (including the rebuild tmp db) ensures them so the
    // atomic swap always ships the schema the graph loader expects.
    ensureNopResourceTables(db);
    // WI5: the derived artifact graph rides its own db file (artifact-graph.sqlite
    // next to the index db — the corpus rebuild swaps kb.sqlite wholesale and would
    // wipe artifact tables living inside it). A writable open still ensures the
    // tables so the builder's openStore call always lands on initialized schema.
    ensureArtifactGraphTables(db);
    if (bulkFts) {
      // Bulk-load mode (full rebuild): without the row triggers each chunk insert pays FTS5
      // tokenization plus a pending-list flush per doc commit. The triggers are dropped and
      // the FTS index is produced once at the end via rebuildFts(). The swapped-in db simply
      // carries no triggers; the next writable open re-creates them (IF NOT EXISTS).
      db.exec(
        'DROP TRIGGER IF EXISTS chunks_fts_ai; DROP TRIGGER IF EXISTS chunks_fts_ad;' +
          ' DROP TRIGGER IF EXISTS chunks_fts_au;',
      );
    }
    for (const col of ['region TEXT', 'effective TEXT']) {
      try {
        db.exec(`ALTER TABLE chunks ADD COLUMN ${col}`);
      } catch {
        /* column exists */
      }
    }
    if (migrateVectorsSchema(db) === 'migrated') {
      stderrLine(
        '[store] vectors table migrated to the mapping layout (duplicate payload blobs reclaimed)',
      );
    }
    const repaired = repairVectorKeys(db);
    if (repaired) stderrLine(`[store] recomputed ${repaired} vector key(s) from their chunk rows`);
  }
  return new Store(db);
}

interface ExistingChunkRow {
  id: number;
  chapter_file: string;
  kind: string;
  ord: number;
  text_hash: string;
  embedded_at: number | null;
}

/** One chunk as the /search response hydrates it (chunk-index read surface). */
export interface ChunkHydrationRow {
  id: number;
  chapterFile: string;
  ord: number;
  kind: string;
  text: string;
  title: string | null;
  summary: string | null;
  keywords: string | null;
  pages: string | null;
  breadcrumb: string | null;
  class: string | null;
  textHash: string;
}

/** A neighbouring chunk of one chapter segment, in ord order. */
export interface ChunkNeighbor {
  chapterFile: string;
  ord: number;
  kind: string;
  text: string;
}

/** A pending chunk with the metadata the embedding text is built from. */
export interface PendingEmbedChunk {
  id: number;
  title: string | null;
  summary: string | null;
  breadcrumb: string | null;
  text: string;
  text_hash: string;
}

// Language-neutral seam over the index projection (design §7). Every member of the
// concrete `Store` is mirrored here so a second backend can implement the same surface
// without changing callers. `Store` is the only implementation today; `StorePort` is a
// structural contract, not a runtime abstraction layer — there is no dispatch, no wrapper,
// and no behavior change. Kept in sync by the typecheck-only assertion in
// tests/store.test.ts and inventoried by scripts/check-store-seam.mjs.
export interface StorePort {
  /**
   * Escape hatch to the underlying SQLite handle. Deprecated: a future backend may not
   * have a `DatabaseSync`. Deliberately not `readonly` — that would protect only the
   * reference, not writes through the handle, so it would be a false claim of safety.
   * @deprecated prefer the typed methods; direct SQL is counted by check-store-seam
   */
  db: DatabaseSync;

  close(): void;
  exec(sql: string): void;
  transaction<T>(fn: () => T): T;

  // index_meta (checkpoint / attempt state)
  getMeta(key: string): string | null;
  setMeta(key: string, value: string | number): void;

  // doc freshness
  getDoc(target: string): DocRow | null;
  listDocs(): DocRow[];
  docCount(): number;

  // incremental upsert
  upsertDoc(args: {
    target: string;
    docClass: string | null;
    s5At?: string | null;
    chunks: ChunkInput[];
    contentVersion?: string | null;
    now?: number;
  }): {
    inserted: number;
    updated: number;
    unchanged: number;
    deleted: number;
    insertedIds: number[];
  };
  dropDoc(target: string): void;
  dropDocsByPrefix(prefix: string): number;
  docChunkCount(target: string): number;

  // chunk read surface (search-hit hydration + coverage census)
  chunkCount(): number;
  chunkByTextHash(textHash: string): ChunkHydrationRow | null;
  chunkNeighbors(args: {
    doc: string;
    chapterFile: string;
    kind: string;
    ord: number;
    excludeId: number;
  }): ChunkNeighbor[];

  // embedding bookkeeping
  pendingEmbedChunks(limit: number): PendingEmbedChunk[];
  pendingEmbedCount(): number;
  markEmbedded(ids: number[], now?: number): void;
  getEmbedCache(
    textHash: string,
    model?: string,
  ): { dim: number; vec: Float32Array; model: string | null } | null;
  putEmbedCache(textHash: string, vec: Float32Array, model: string | null, now?: number): void;

  // embedding state pinning / coverage
  embeddingPins(): { model: string | null; dim: number | null };
  setEmbeddingPins(model: string | null | undefined, dim: number | null): void;
  resetEmbeddings(): void;
  purgeEmbedCache(): void;
  mismatchedVectorCount(dim: number): number;
  embeddingCoverage(): Array<{ doc: string; chunks: number; embedded: number; vectors: number }>;

  // vectors (mapping table; payload in embed_cache)
  attachVector(chunkId: number, vec: Float32Array, model?: string | null, now?: number): void;
  embedKeyForChunk(chunkId: number): { key: string; dim: number } | null;
  setVector(chunkId: number, vec: Float32Array, model?: string | null): void;
  linkVector(chunkId: number, textHash: string, dim: number, now?: number): void;
  vectorCount(): number;
  loadVectors(): Map<number, Float32Array>;
  distinctDims(): number[];
  danglingVectorCount(): number;
  unlinkedButCachedCount(): number;
}

export class Store implements StorePort {
  /** The one SQLite handle. Private on purpose: external code goes through the typed
   *  methods (or the deprecated `db` getter below), so a second backend has one seam. */
  readonly #db: DatabaseSync;
  /** Nesting depth: a transaction opened inside another one uses a SAVEPOINT so
   *  composable seam methods (e.g. `markEmbedded` inside a bulk write) never fail. */
  #txDepth = 0;

  constructor(handle: DatabaseSync) {
    this.#db = handle;
  }

  /** @deprecated prefer the typed methods; direct SQL is counted by check-store-seam */
  get db(): DatabaseSync {
    return this.#db;
  }

  close(): void {
    this.#db.close();
  }

  exec(sql: string): void {
    this.#db.exec(sql);
  }

  transaction<T>(fn: () => T): T {
    const savepoint = this.#txDepth > 0 ? `sp_${this.#txDepth}` : null;
    this.#db.exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN');
    this.#txDepth += 1;
    try {
      const out = fn();
      this.#db.exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT');
      return out;
    } catch (e) {
      try {
        if (savepoint) {
          this.#db.exec(`ROLLBACK TO ${savepoint}`);
          this.#db.exec(`RELEASE ${savepoint}`);
        } else {
          this.#db.exec('ROLLBACK');
        }
      } catch {
        /* already rolled back */
      }
      throw e;
    } finally {
      this.#txDepth -= 1;
    }
  }

  // ---- index_meta (checkpoint / attempt state) ----

  getMeta(key: string): string | null {
    const row = this.#db
      .prepare('SELECT value FROM index_meta WHERE key = ?')
      .get(key) as unknown as { value: string } | undefined;
    return row ? row.value : null;
  }

  setMeta(key: string, value: string | number): void {
    this.#db
      .prepare(
        'INSERT INTO index_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, String(value));
  }

  // ---- doc freshness ----

  // WI4: wholesale replacement of the nop-resource projection (derived index data —
  // safe to drop and re-collect, unlike knowledge objects). One transaction keeps the
  // two tables consistent; re-running with the same rows is idempotent by construction.
  replaceNopResources(resources: NopResource[], edges: NopResourceEdge[]): void {
    this.transaction(() => {
      this.#db.exec('DELETE FROM nop_resource_edges');
      this.#db.exec('DELETE FROM nop_resources');
      const resStmt = this.#db.prepare(
        `INSERT INTO nop_resources(id, vfs_path, dsl_kind, module_id, delta_layer, granularity)
         VALUES (?,?,?,?,?,?)`,
      );
      for (const r of resources)
        resStmt.run(r.id, r.vfsPath, r.dslKind, r.moduleId, r.deltaLayer, r.granularity);
      const edgeStmt = this.#db.prepare(
        `INSERT INTO nop_resource_edges(from_id, to_id, edge_kind, granularity)
         VALUES (?,?,?,?)`,
      );
      for (const e of edges) edgeStmt.run(e.fromId, e.toId, e.edgeKind, e.granularity);
    });
  }

  // WI5: wholesale replacement of the derived artifact graph projection
  // (erp-artifact-graph-v1, ruling condition 1/4). Same one-transaction pattern as
  // replaceNopResources; touches ONLY the artifact_* tables — the builder that calls
  // this never writes nop_resources/nop_resource_edges (ruling condition 6, asserted
  // in tools/tests/artifact-graph.test.mjs). Re-running with identical rows is
  // idempotent by construction (content-addressed edge ids).
  replaceArtifactGraph(nodes: ArtifactNodeRow[], edges: ArtifactEdgeRow[]): void {
    this.transaction(() => {
      this.#db.exec('DELETE FROM artifact_edges');
      this.#db.exec('DELETE FROM artifact_nodes');
      const nodeStmt = this.#db.prepare(
        'INSERT INTO artifact_nodes(id, type, label, source_ref) VALUES (?,?,?,?)',
      );
      for (const n of nodes) nodeStmt.run(n.id, n.type, n.label, n.sourceRef);
      const edgeStmt = this.#db.prepare(
        `INSERT INTO artifact_edges(id, from_id, to_id, edge_kind, via, provenance, epistemic, unresolved)
         VALUES (?,?,?,?,?,?,?,?)`,
      );
      for (const e of edges)
        edgeStmt.run(e.id, e.fromId, e.toId, e.edgeKind, e.via, e.provenance, e.epistemic, e.unresolved);
    });
  }

  getDoc(target: string): DocRow | null {
    return (
      (this.#db.prepare('SELECT * FROM docs WHERE target = ?').get(target) as unknown as
        DocRow | undefined) ?? null
    );
  }

  listDocs(): DocRow[] {
    return this.#db.prepare('SELECT * FROM docs ORDER BY target').all() as unknown as DocRow[];
  }

  docCount(): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM docs').get() as { n: number }).n;
  }

  // ---- incremental upsert ----

  // chunks: [{ chapterFile, kind, ord, title, summary, keywords[], pages[], breadcrumb[],
  //            imageRef, text }]  — text_hash computed here.
  // Returns { inserted, updated, unchanged, deleted } for log/freshness reporting.
  upsertDoc({
    target,
    docClass,
    s5At,
    chunks,
    contentVersion,
    now = Date.now(),
  }: {
    target: string;
    docClass: string | null;
    s5At?: string | null;
    chunks: ChunkInput[];
    contentVersion?: string | null;
    now?: number;
  }): {
    inserted: number;
    updated: number;
    unchanged: number;
    deleted: number;
    insertedIds: number[];
  } {
    const existing = new Map<string, ExistingChunkRow>();
    for (const row of this.#db
      .prepare(
        'SELECT id, chapter_file, kind, ord, text_hash, embedded_at FROM chunks WHERE doc = ?',
      )
      .all(target) as unknown as ExistingChunkRow[]) {
      existing.set(`${row.chapter_file}\u0000${row.kind}\u0000${row.ord}`, row);
    }
    const stats = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
    const insertedIds: number[] = [];

    // prepared once per call: re-compiling inside the chunk loop dominated the full-rebuild
    // profile (~thousands of identical statements per doc batch)
    const updStmt = this.#db.prepare(
      `UPDATE chunks SET class=?, title=?, summary=?, keywords=?, pages=?, breadcrumb=?,
             image_ref=?, text=?, text_hash=?, embedded_at=?, region=?, effective=? WHERE id=?`,
    );
    const insStmt = this.#db.prepare(
      `INSERT INTO chunks(doc, class, chapter_file, kind, ord, title, summary, keywords,
             pages, breadcrumb, image_ref, text, text_hash, embedded_at, region, effective)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const delStmt = this.#db.prepare('DELETE FROM chunks WHERE id = ?');
    const docsStmt = this.#db.prepare(
      `INSERT INTO docs(target, class, s5_at, content_version, indexed_at, chunk_count)
         VALUES (?,?,?,?,?,?)
         ON CONFLICT(target) DO UPDATE SET class=excluded.class, s5_at=excluded.s5_at,
           content_version=excluded.content_version, indexed_at=excluded.indexed_at,
           chunk_count=excluded.chunk_count`,
    );

    this.transaction(() => {
      const seen = new Set<string>();
      for (const c of chunks) {
        const key = `${c.chapterFile}\u0000${c.kind || 'text'}\u0000${c.ord || 0}`;
        seen.add(key);
        const hash = sha256Short(c.text);
        const prev = existing.get(key);
        if (prev && prev.text_hash === hash) {
          stats.unchanged += 1;
          continue;
        }
        const keywords = JSON.stringify(c.keywords || []);
        const pages = JSON.stringify(c.pages || []);
        const breadcrumb = JSON.stringify(c.breadcrumb || []);
        const embeddedAt = prev && prev.text_hash === hash ? prev.embedded_at : null;
        if (prev) {
          updStmt.run(
            docClass,
            c.title || null,
            c.summary || null,
            keywords,
            pages,
            breadcrumb,
            c.imageRef || null,
            c.text,
            hash,
            embeddedAt,
            (c as any).region ?? null,
            (c as any).effective ?? null,
            prev.id,
          );
          stats.updated += 1;
        } else {
          const r = insStmt.run(
            target,
            docClass,
            c.chapterFile,
            c.kind || 'text',
            c.ord || 0,
            c.title || null,
            c.summary || null,
            keywords,
            pages,
            breadcrumb,
            c.imageRef || null,
            c.text,
            hash,
            null,
            (c as any).region ?? null,
            (c as any).effective ?? null,
          );
          insertedIds.push(Number(r.lastInsertRowid));
          stats.inserted += 1;
        }
      }
      for (const [key, row] of existing) {
        if (!seen.has(key)) {
          delStmt.run(row.id);
          stats.deleted += 1;
        }
      }
      docsStmt.run(
        target,
        docClass,
        s5At || null,
        contentVersion || null,
        now,
        stats.inserted + stats.updated + stats.unchanged,
      );
    });
    return { ...stats, insertedIds };
  }

  dropDoc(target: string): void {
    this.transaction(() => {
      this.#db.prepare('DELETE FROM chunks WHERE doc = ?').run(target);
      this.#db.prepare('DELETE FROM docs WHERE target = ?').run(target);
    });
  }

  // Structure-entry maintenance (WI-DM2): synthetic structure docs are prefix-scoped
  // (`<org>/<system>/structure/...`), so a system re-sync drops them by prefix. FTS
  // stays in sync via triggers; vector rows cascade (chunks ON DELETE CASCADE).
  dropDocsByPrefix(prefix: string): number {
    const run = this.#db.prepare(
      "DELETE FROM chunks WHERE doc LIKE ? ESCAPE '\\' AND doc NOT IN (SELECT target FROM docs)",
    );
    const escaped = prefix.replace(/[\\%_]/g, (c) => `\\${c}`) + '%';
    let removed = 0;
    this.transaction(() => {
      const info = run.run(escaped);
      removed = Number(info.changes);
    });
    return removed;
  }

  docChunkCount(target: string): number {
    return (
      this.#db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE doc = ?').get(target) as {
        n: number;
      }
    ).n;
  }

  chunkCount(): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n;
  }

  chunkByTextHash(textHash: string): ChunkHydrationRow | null {
    const row = this.#db
      .prepare(
        'SELECT id, chapter_file, ord, kind, text, title, summary, keywords, pages, breadcrumb, class, text_hash FROM chunks WHERE text_hash = ?',
      )
      .get(textHash) as
      | {
          id: number;
          chapter_file: string;
          ord: number;
          kind: string;
          text: string;
          title: string | null;
          summary: string | null;
          keywords: string | null;
          pages: string | null;
          breadcrumb: string | null;
          class: string | null;
          text_hash: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      chapterFile: row.chapter_file,
      ord: row.ord,
      kind: row.kind,
      text: row.text,
      title: row.title,
      summary: row.summary,
      keywords: row.keywords,
      pages: row.pages,
      breadcrumb: row.breadcrumb,
      class: row.class,
      textHash: row.text_hash,
    };
  }

  chunkNeighbors(args: {
    doc: string;
    chapterFile: string;
    kind: string;
    ord: number;
    excludeId: number;
  }): ChunkNeighbor[] {
    const rows = this.#db
      .prepare(
        'SELECT chapter_file, ord, kind, text FROM chunks WHERE doc = ? AND chapter_file = ? AND kind = ? AND ord BETWEEN ? AND ? AND id <> ? ORDER BY ord',
      )
      .all(
        args.doc,
        args.chapterFile,
        args.kind,
        args.ord - 1,
        args.ord + 1,
        args.excludeId,
      ) as Array<{
      chapter_file: string;
      ord: number;
      kind: string;
      text: string;
    }>;
    return rows.map((n) => ({
      chapterFile: n.chapter_file,
      ord: n.ord,
      kind: n.kind,
      text: n.text,
    }));
  }

  // ---- embedding bookkeeping (WI-2 consumes) ----

  pendingEmbedChunks(limit: number): PendingEmbedChunk[] {
    return this.#db
      .prepare(
        'SELECT id, title, summary, breadcrumb, text, text_hash FROM chunks WHERE embedded_at IS NULL ORDER BY id LIMIT ?',
      )
      .all(limit) as unknown as PendingEmbedChunk[];
  }

  pendingEmbedCount(): number {
    return (
      this.#db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE embedded_at IS NULL').get() as {
        n: number;
      }
    ).n;
  }

  markEmbedded(ids: number[], now = Date.now()): void {
    if (!ids.length) return;
    const stmt = this.#db.prepare('UPDATE chunks SET embedded_at = ? WHERE id = ?');
    this.transaction(() => {
      for (const id of ids) stmt.run(now, id);
    });
  }

  getEmbedCache(
    textHash: string,
    model?: string,
  ): { dim: number; vec: Float32Array; model: string | null } | null {
    const row = this.#db
      .prepare('SELECT dim, vec, model FROM embed_cache WHERE text_hash = ?')
      .get(textHash) as { dim: number; vec: Uint8Array; model: string | null } | undefined;
    if (!row) return null;
    // A cache entry is only reusable for the model that produced it: two models can emit
    // the same dimension for the same text (e.g. 1024) yet disagree semantically. The
    // text hash alone is therefore NOT a sufficient cache key across model switches.
    if (model && row.model && row.model !== model) return null;
    return {
      dim: row.dim,
      vec: new Float32Array(row.vec.buffer, row.vec.byteOffset, row.dim),
      model: row.model,
    };
  }

  putEmbedCache(textHash: string, vec: Float32Array, model: string | null, now = Date.now()): void {
    this.#db
      .prepare(
        'INSERT OR REPLACE INTO embed_cache(text_hash, dim, vec, model, created_at) VALUES (?,?,?,?,?)',
      )
      .run(
        textHash,
        vec.length,
        Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength),
        model,
        now,
      );
  }

  // ---- embedding state pinning (open question #1 follow-through) ----

  // The embedding model + dimension in force for the stored vectors. A switch between two
  // models of the same dimension would otherwise leave every vector row in place while
  // chunks stay marked embedded — the vector channel would silently match nothing.
  embeddingPins(): { model: string | null; dim: number | null } {
    return {
      model: this.getMeta('embed_model'),
      dim: this.getMeta('embed_dim') ? Number(this.getMeta('embed_dim')) : null,
    };
  }

  setEmbeddingPins(model: string | null | undefined, dim: number | null): void {
    this.setMeta('embed_model', model == null ? '' : model);
    this.setMeta('embed_dim', dim == null ? '' : String(dim));
  }

  // Drops every vector + cached embedding and re-opens all chunks for embedding. Used when
  // the pinned model/dimension no longer matches the configuration.
  resetEmbeddings(): void {
    this.transaction(() => {
      this.#db.exec('DELETE FROM vectors');
      this.#db.exec('DELETE FROM embed_cache');
      this.#db.exec('UPDATE chunks SET embedded_at = NULL');
    });
    this.vectorCache = null;
  }

  purgeEmbedCache(): void {
    this.#db.exec('DELETE FROM embed_cache');
  }

  // Vector rows whose stored dimension differs from the one in force. These are invisible
  // to the vector channel (it skips length mismatches), so they are reported as stale
  // coverage rather than as a healthy count.
  mismatchedVectorCount(dim: number): number {
    return (
      this.#db
        .prepare(
          'SELECT COUNT(*) AS n FROM vectors v JOIN embed_cache e ON e.text_hash = v.text_hash WHERE e.dim != ?',
        )
        .get(dim) as { n: number }
    ).n;
  }

  // Per-doc coverage used by backfill-embeddings.ts to report what is missing vectors.
  embeddingCoverage(): Array<{ doc: string; chunks: number; embedded: number; vectors: number }> {
    return this.#db
      .prepare(
        `SELECT c.doc AS doc,
              COUNT(*) AS chunks,
              SUM(CASE WHEN c.embedded_at IS NOT NULL THEN 1 ELSE 0 END) AS embedded,
              SUM(CASE WHEN v.chunk_id IS NOT NULL THEN 1 ELSE 0 END) AS vectors
       FROM chunks c LEFT JOIN vectors v ON v.chunk_id = c.id
       GROUP BY c.doc ORDER BY c.doc`,
      )
      .all() as unknown as Array<{
      doc: string;
      chunks: number;
      embedded: number;
      vectors: number;
    }>;
  }

  // ---- vectors (mapping table; payload in embed_cache) ----

  // Attach a vector to a chunk: writes the payload under the chunk's own content hash
  // (shared by any chunk with identical text) and points the mapping row at it. The hash is
  // read from the chunk row rather than passed in, so every existing call site keeps the
  // two-argument setVector(chunkId, vec) form.
  attachVector(
    chunkId: number,
    vec: Float32Array,
    model: string | null = null,
    now = Date.now(),
  ): void {
    const row = this.embedKeyForChunk(chunkId);
    if (!row) return;
    this.putEmbedCache(row.key, vec, model, now);
    this.#db
      .prepare(
        'INSERT INTO vectors(chunk_id, dim, text_hash) VALUES (?,?,?) ON CONFLICT(chunk_id) DO UPDATE SET dim=excluded.dim, text_hash=excluded.text_hash',
      )
      .run(chunkId, vec.length, row.key);
    this.#db.prepare('UPDATE chunks SET embedded_at = ? WHERE id = ?').run(now, chunkId);
    this.vectorCache = null;
  }

  // The embed-cache key of a stored chunk (sha256 of the embed input, not of chunks.text_hash
  // which is the change-detection hash over the raw body). Pack export/import share it.
  embedKeyForChunk(chunkId: number): { key: string; dim: number } | null {
    const row = this.#db
      .prepare('SELECT title, breadcrumb, summary, text FROM chunks WHERE id = ?')
      .get(chunkId) as
      | { title: string | null; breadcrumb: string | null; summary: string | null; text: string }
      | undefined;
    if (!row) return null;
    return {
      key: embedCacheKeyForChunk({
        title: row.title,
        breadcrumb: row.breadcrumb ? JSON.parse(row.breadcrumb) : [],
        summary: row.summary,
        text: row.text,
      }),
      dim: row.text.length,
    };
  }

  setVector(chunkId: number, vec: Float32Array, model: string | null = null): void {
    this.attachVector(chunkId, vec, model);
  }

  // Mapping row without touching the payload (import path: the cache row already exists).
  linkVector(chunkId: number, textHash: string, dim: number, now = Date.now()): void {
    this.#db
      .prepare(
        'INSERT INTO vectors(chunk_id, dim, text_hash) VALUES (?,?,?) ON CONFLICT(chunk_id) DO UPDATE SET dim=excluded.dim, text_hash=excluded.text_hash',
      )
      .run(chunkId, dim, textHash);
    this.#db.prepare('UPDATE chunks SET embedded_at = ? WHERE id = ?').run(now, chunkId);
    this.vectorCache = null;
  }

  vectorCount(): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM vectors').get() as { n: number }).n;
  }

  // All vectors as a Map(chunkId -> Float32Array); called lazily by the vector channel
  // (brute cosine over a small corpus, design S0). Memoized in-process with a freshness
  // probe: embedder-less deployments kept state.vectors null, so the MMR fallback
  // reloaded the whole table (17k BLOB rows, 20-70 MB) on every request (2026-10-19
  // audit P1-1). In-process writes (attachVector/linkVector/resetEmbeddings) invalidate
  // directly; PRAGMA data_version covers the OTHER-connection writer (the out-of-process
  // indexer) — it bumps only on foreign commits, which is exactly the staleness case
  // reloadIndex recovers from.
  private vectorCache: Map<number, Float32Array> | null = null;
  private vectorCacheDataVersion = -1;

  loadVectors(): Map<number, Float32Array> {
    const dv = (
      this.#db.prepare('PRAGMA data_version').get() as unknown as { data_version: number }
    ).data_version;
    if (!this.vectorCache || dv !== this.vectorCacheDataVersion) {
      const map = new Map<number, Float32Array>();
      for (const row of this.#db
        .prepare(
          'SELECT v.chunk_id AS chunk_id, e.dim AS dim, e.vec AS vec FROM vectors v JOIN embed_cache e ON e.text_hash = v.text_hash',
        )
        .all() as unknown as Array<{ chunk_id: number; dim: number; vec: Uint8Array }>) {
        map.set(row.chunk_id, new Float32Array(row.vec.buffer, row.vec.byteOffset, row.dim));
      }
      this.vectorCache = map;
      this.vectorCacheDataVersion = dv;
    }
    return this.vectorCache;
  }

  distinctDims(): number[] {
    return (
      this.#db
        .prepare(
          'SELECT DISTINCT e.dim AS dim FROM vectors v JOIN embed_cache e ON e.text_hash = v.text_hash ORDER BY e.dim',
        )
        .all() as unknown as Array<{ dim: number }>
    ).map((r) => r.dim);
  }

  // Chunk rows with a mapping row but no cache payload (dangling mapping — the payload is
  // garbage-collected when a doc leaves the corpus, so this should always be 0).
  danglingVectorCount(): number {
    return (
      this.#db
        .prepare(
          'SELECT COUNT(*) AS n FROM vectors v LEFT JOIN embed_cache e ON e.text_hash = v.text_hash WHERE e.text_hash IS NULL',
        )
        .get() as { n: number }
    ).n;
  }

  // Chunks whose text_hash still matches a cache row but have no mapping row — exactly the
  // set a vector-pack import can heal without calling the model.
  unlinkedButCachedCount(): number {
    return (
      this.#db
        .prepare(
          `SELECT COUNT(*) AS n FROM chunks c JOIN embed_cache e ON e.text_hash = c.text_hash
       LEFT JOIN vectors v ON v.chunk_id = c.id WHERE v.chunk_id IS NULL`,
        )
        .get() as { n: number }
    ).n;
  }
}

// A rebuild killed by SIGKILL never reaches the catch path below, so its temp db survives
// as <db>.rebuild-<pid> — six orphans totalled 582 MB before this sweep existed. A pid that
// no longer exists (or that is not this process) cannot be writing that file any more.
// Schema migration for indexes built before the vectors/embed_cache split: those databases
// carry vectors(chunk_id, dim, vec) with no key column, and CREATE TABLE IF NOT EXISTS cannot
// add one. The old blobs are carried into embed_cache (keyed by the chunk's embed-input hash)
// before the old table is dropped, so the migration is lossless — and it reclaims the
// duplicated ~70 MB instead of leaving a dead column behind until the next --force.
//
// The key cannot be produced in SQL: it is sha256 over title + breadcrumb + summary +
// text[:6000] joined by newlines, i.e. the exact string the model was asked to embed.
export function migrateVectorsSchema(db: DatabaseSync): 'current' | 'migrated' {
  const cols = (
    db.prepare('PRAGMA table_info(vectors)').all() as unknown as Array<{ name: string }>
  ).map((c) => c.name);
  if (!cols.length || cols.includes('text_hash')) return 'current';
  const modelRow = db.prepare("SELECT value FROM index_meta WHERE key = 'embed_model'").get() as
    { value: string | null } | undefined;
  const model = modelRow?.value || null;
  const now = Date.now();
  const legacy = db
    .prepare(
      `SELECT v.chunk_id AS chunk_id, v.dim AS dim, v.vec AS vec,
            c.title AS title, c.breadcrumb AS breadcrumb, c.summary AS summary, c.text AS text
     FROM vectors v JOIN chunks c ON c.id = v.chunk_id`,
    )
    .all() as unknown as Array<{
    chunk_id: number;
    dim: number;
    vec: Uint8Array;
    title: string | null;
    breadcrumb: string | null;
    summary: string | null;
    text: string;
  }>;
  const putCache = db.prepare(
    'INSERT OR IGNORE INTO embed_cache(text_hash, dim, vec, model, created_at) VALUES (?,?,?,?,?)',
  );
  db.exec('BEGIN IMMEDIATE');
  const keyFor = (row: {
    title: string | null;
    breadcrumb: string | null;
    summary: string | null;
    text: string;
  }) =>
    embedCacheKeyForChunk({
      title: row.title,
      breadcrumb: row.breadcrumb ? JSON.parse(row.breadcrumb) : [],
      summary: row.summary,
      text: row.text,
    });
  try {
    for (const row of legacy) {
      putCache.run(
        keyFor(row),
        row.dim,
        Buffer.from(row.vec.buffer, row.vec.byteOffset, row.vec.byteLength),
        model,
        now,
      );
    }
    db.exec(`CREATE TABLE vectors_migrated (
      chunk_id INTEGER PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
      dim INTEGER NOT NULL,
      text_hash TEXT NOT NULL
    )`);
    const ins = db.prepare('INSERT INTO vectors_migrated(chunk_id, dim, text_hash) VALUES (?,?,?)');
    for (const row of legacy) {
      ins.run(row.chunk_id, row.dim, keyFor(row));
    }
    db.exec('DROP TABLE vectors');
    db.exec('ALTER TABLE vectors_migrated RENAME TO vectors');
    db.exec('COMMIT');
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* keep the original error */
    }
    throw e;
  }
  return 'migrated';
}

// Repair pass for mapping rows whose key does not resolve in embed_cache. Two ways to get
// there: an interrupted migration, or a mapping written with the wrong key domain (the
// change-detection hash of chunks.text_hash instead of the embed-input hash — the exact
// mistake an early version of the split made). Both are fixed the same way: recompute the
// key from the chunk's own columns. Runs only when something is actually unresolvable, so
// the common path stays a single cheap COUNT.
export function repairVectorKeys(db: DatabaseSync): number {
  const broken = db
    .prepare(
      `SELECT v.chunk_id AS chunk_id, c.title AS title, c.breadcrumb AS breadcrumb, c.summary AS summary, c.text AS text
     FROM vectors v JOIN chunks c ON c.id = v.chunk_id
     LEFT JOIN embed_cache e ON e.text_hash = v.text_hash
     WHERE e.text_hash IS NULL`,
    )
    .all() as unknown as Array<{
    chunk_id: number;
    title: string | null;
    breadcrumb: string | null;
    summary: string | null;
    text: string;
  }>;
  if (!broken.length) return 0;
  const upd = db.prepare('UPDATE vectors SET text_hash = ? WHERE chunk_id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of broken) {
      upd.run(
        embedCacheKeyForChunk({
          title: row.title,
          breadcrumb: row.breadcrumb ? JSON.parse(row.breadcrumb) : [],
          summary: row.summary,
          text: row.text,
        }),
        row.chunk_id,
      );
    }
    db.exec('COMMIT');
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* keep the original error */
    }
    throw e;
  }
  return broken.length;
}

export function sweepStaleRebuildFiles(dbPath: string): string[] {
  const dir = path.dirname(dbPath);
  const base = path.basename(dbPath);
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    const m = name.match(
      new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.rebuild-(\\d+)(-wal|-shm)?$`),
    );
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === process.pid) continue;
    try {
      process.kill(pid, 0); // alive: a concurrent rebuild owns it
      continue;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM') continue; // alive but not ours
    }
    try {
      rmSync(path.join(dir, name), { force: true });
      removed.push(name);
    } catch {
      /* best effort */
    }
  }
  return removed;
}

// One-shot FTS index construction for a bulk-loaded db (openStore bulkFts mode): scans the
// content table and writes the whole FTS index in a single streaming pass.
export function rebuildFts(store: Store): void {
  store.exec("INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild')");
}

// Full-rebuild helper: build a fresh index in a temp file next to the real one, then
// atomically rename over it. Query processes keep their open read-only handle on the old
// inode and never observe a half-written file (roadmap 2c acceptance).
export async function rebuildAtomically(
  dbPath: string,
  build: (store: Store) => Promise<unknown>,
  { tokenizer = 'trigram' }: { tokenizer?: string } = {},
): Promise<void> {
  const swept = sweepStaleRebuildFiles(dbPath);
  if (swept.length)
    stderrLine(`[store] swept ${swept.length} stale rebuild file(s): ${swept.join(', ')}`);
  const tmp = `${dbPath}.rebuild-${process.pid}`;
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(tmp + suffix, { force: true });
    } catch {
      /* best effort */
    }
  }
  let store: Store | undefined;
  try {
    store = openStore(tmp, { tokenizer, bulkFts: true });
    // disposable tmp: a crash discards the file wholesale, so neither the rollback journal
    // nor fsync-per-commit buys anything here — bulk insert runs with both off plus a larger
    // page cache for FTS5 segments. Incremental writes to the live db keep default durability.
    store.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA cache_size = -65536;');
    await build(store);
    rebuildFts(store);
    store.close();
    // A hot rollback journal from the OLD live db (e.g. a SIGKILL mid-transaction) must
    // not survive the swap: journals are not bound to a database identity, so a later
    // writable open would replay the old pages into the NEW database
    // (2026-10-19 audit P3-4).
    try {
      rmSync(`${dbPath}-journal`, { force: true });
    } catch {
      /* best effort */
    }
    renameSync(tmp, dbPath);
  } catch (e) {
    try {
      store?.close();
    } catch {
      /* ignore */
    }
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(tmp + suffix, { force: true });
      } catch {
        /* best effort */
      }
    }
    throw e;
  }
}
