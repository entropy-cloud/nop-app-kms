// tests/store.test.ts — schema, FTS5 trigram binding (WI-1d selection evidence),
// incremental upsert hash dedup, FTS trigger sync, vectors, atomic rebuild.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  openStore,
  rebuildAtomically,
  sha256Short,
  type Store,
  type StorePort,
} from '../src/store.ts';
import { KnowledgeObjectStore } from '../src/knowledge-objects.ts';
import { DatabaseSync } from 'node:sqlite';

// Typecheck-only proof: the concrete SQLite adapter satisfies the language-neutral seam.
// The arrow is never called; it exists so any drift in StorePort becomes a compile error.
const _storeSatisfiesStorePort = (store: Store): StorePort => store;

function tmpStore(t: any) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-store-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return openStore(path.join(dir, 'kb.sqlite'), { tokenizer: 'trigram' });
}

const chunk = (over = {}) => ({
  chapterFile: '001-intro.md',
  kind: 'text',
  ord: 0,
  title: 'Introduction',
  summary: 'intro summary',
  keywords: ['intro'],
  pages: [1, 2],
  breadcrumb: ['Introduction'],
  text: 'sync window table follows',
  ...over,
});

void test('FTS5 trigram binding works: CJK substring + english phrase match', (t) => {
  const store = tmpStore(t);
  store.upsertDoc({
    target: 'org/doc-a',
    docClass: 'C',
    s5At: '2026-10-15',
    chunks: [
      chunk({ text: 'Response code 05 means Do Not Honor' }),
      chunk({ chapterFile: '002-fee.md', text: '同步窗口费率表 sync window schedule' }),
    ],
  });
  const hits = store.db
    .prepare('SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ?')
    .all('"同步窗口"');
  assert.equal(hits.length, 1, 'CJK substring via trigram');
  const en = store.db
    .prepare('SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ?')
    .all('"response code 05"');
  assert.equal(en.length, 1, 'english phrase with embedded short code');
});

void test('upsertDoc: insert -> unchanged skip -> update rewrites and clears embedded_at', (t) => {
  const store = tmpStore(t);
  const doc = { target: 'org/doc-a', docClass: 'D', s5At: 's5' };
  let r = store.upsertDoc({ ...doc, chunks: [chunk()], contentVersion: 'v1' });
  assert.deepEqual(
    { ...r, insertedIds: [] },
    { inserted: 1, updated: 0, unchanged: 0, deleted: 0, insertedIds: [] },
  );
  const id = r.insertedIds[0];
  store.markEmbedded([id]);

  r = store.upsertDoc({ ...doc, chunks: [chunk()], contentVersion: 'v1' });
  assert.deepEqual(
    { ...r, insertedIds: [] },
    { inserted: 0, updated: 0, unchanged: 1, deleted: 0, insertedIds: [] },
  );
  assert.equal(
    (
      store.db.prepare('SELECT embedded_at FROM chunks WHERE id=?').get(id) as unknown as {
        embedded_at: number | null;
      }
    ).embedded_at !== null,
    true,
    'unchanged chunk keeps embedded_at',
  );

  r = store.upsertDoc({
    ...doc,
    chunks: [chunk({ text: 'changed body text here' })],
    contentVersion: 'v2',
  });
  assert.deepEqual(
    { ...r, insertedIds: [] },
    { inserted: 0, updated: 1, unchanged: 0, deleted: 0, insertedIds: [] },
  );
  assert.equal(store.pendingEmbedCount(), 1, 'changed chunk is pending re-embed');
});

void test('upsertDoc: vanished chunks are deleted and FTS stays in sync', (t) => {
  const store = tmpStore(t);
  const doc = { target: 'org/doc-a', docClass: 'D', s5At: 's5' };
  store.upsertDoc({ ...doc, chunks: [chunk(), chunk({ ord: 1, text: 'second part text' })] });
  assert.equal(store.docChunkCount('org/doc-a'), 2);
  store.upsertDoc({ ...doc, chunks: [chunk()] });
  assert.equal(store.docChunkCount('org/doc-a'), 1);
  const hits = store.db
    .prepare('SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ?')
    .all('"second part"');
  assert.equal(hits.length, 0, 'deleted chunk left the FTS index via trigger');
});

void test('FTS mirrors text updates (external-content trigger sync)', (t) => {
  const store = tmpStore(t);
  const doc = { target: 'org/doc-a', docClass: 'D', s5At: 's5' };
  store.upsertDoc({ ...doc, chunks: [chunk({ text: 'original operator pricing' })] });
  store.upsertDoc({ ...doc, chunks: [chunk({ text: 'replaced dispute workflow' })] });
  assert.equal(
    (
      store.db
        .prepare('SELECT COUNT(*) n FROM chunks_fts WHERE chunks_fts MATCH ?')
        .get('"operator pricing"') as unknown as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      store.db
        .prepare('SELECT COUNT(*) n FROM chunks_fts WHERE chunks_fts MATCH ?')
        .get('"dispute workflow"') as unknown as { n: number }
    ).n,
    1,
  );
});

void test('vectors: set/load roundtrip Float32 arrays, dims tracked', (t) => {
  const store = tmpStore(t);
  const r = store.upsertDoc({ target: 'org/a', docClass: 'A', s5At: 's5', chunks: [chunk()] });
  const vec = new Float32Array([0.1, 0.2, 0.3]);
  store.setVector(r.insertedIds[0], vec);
  const loaded = store.loadVectors();
  assert.equal(loaded.size, 1);
  const got = loaded.get(r.insertedIds[0])!;
  assert.equal(got.length, 3);
  assert.ok(Math.abs(got[1] - 0.2) < 1e-6);
  assert.deepEqual(store.distinctDims(), [3]);
});

void test('embed_cache: put/get roundtrip', (t) => {
  const store = tmpStore(t);
  const vec = new Float32Array([1, -2, 3.5]);
  store.putEmbedCache(sha256Short('hello'), vec, 'bge-m3');
  const got = store.getEmbedCache(sha256Short('hello'))!;
  assert.equal(got.dim, 3);
  assert.ok(Math.abs(got.vec[2] - 3.5) < 1e-6);
  assert.equal(got.model, 'bge-m3');
  assert.equal(store.getEmbedCache(sha256Short('other')), null);
});

void test('dropDoc removes chunks and freshness row', (t) => {
  const store = tmpStore(t);
  store.upsertDoc({ target: 'org/a', docClass: 'A', s5At: 's5', chunks: [chunk()] });
  store.dropDoc('org/a');
  assert.equal(store.docCount(), 0);
  assert.equal(store.docChunkCount('org/a'), 0);
});

void test('rebuildAtomically: swaps in the built db, cleans temp files', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-rebuild-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const dbPath = path.join(dir, 'kb.sqlite');
  // pre-existing (stale) index
  const old = openStore(dbPath, { tokenizer: 'trigram' });
  old.upsertDoc({
    target: 'old/doc',
    docClass: 'A',
    s5At: 's5',
    chunks: [chunk({ text: 'stale content' })],
  });
  old.close();

  await rebuildAtomically(
    dbPath,
    (store) => {
      store.upsertDoc({
        target: 'new/doc',
        docClass: 'B',
        s5At: 's5',
        chunks: [chunk({ text: 'fresh content' })],
      });
      return Promise.resolve();
    },
    { tokenizer: 'trigram' },
  );

  const fresh = openStore(dbPath, { tokenizer: 'trigram' });
  assert.deepEqual(
    fresh.listDocs().map((d) => d.target),
    ['new/doc'],
  );
  assert.equal(
    (
      fresh.db
        .prepare('SELECT COUNT(*) n FROM chunks_fts WHERE chunks_fts MATCH ?')
        .get('"stale content"') as unknown as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      fresh.db
        .prepare('SELECT COUNT(*) n FROM chunks_fts WHERE chunks_fts MATCH ?')
        .get('"fresh content"') as unknown as { n: number }
    ).n,
    1,
  );
  fresh.close();
  assert.equal(existsSync(`${dbPath}.rebuild-${process.pid}`), false, 'no temp file left behind');
});

void test('rebuildAtomically: failed build leaves the original index intact', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-rebuild2-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const dbPath = path.join(dir, 'kb.sqlite');
  const old = openStore(dbPath, { tokenizer: 'trigram' });
  old.upsertDoc({ target: 'old/doc', docClass: 'A', s5At: 's5', chunks: [chunk()] });
  old.close();

  await assert.rejects(() =>
    rebuildAtomically(dbPath, () => Promise.reject(new Error('boom')), { tokenizer: 'trigram' }),
  );

  const check = openStore(dbPath, { tokenizer: 'trigram' });
  assert.equal(check.docCount(), 1, 'original untouched');
  check.close();
});

// ---- T1 logical-key column: idempotent DDL over a pre-T1 knowledge-object database
void test('ensureKnowledgeObjectTables adds logical_key in place to a pre-T1 database', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-ko-migrate-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const dbPath = path.join(dir, 'ko.sqlite');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`CREATE TABLE IF NOT EXISTS knowledge_objects (
    id TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL,
    provenance TEXT NOT NULL, body_hash TEXT NOT NULL, anchors TEXT NOT NULL,
    links TEXT NOT NULL, unresolved_links TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  legacy.close();
  const ko = new KnowledgeObjectStore(dbPath, path.join(dir, 'blobs'));
  const put = ko.put({
    type: 'requirement',
    title: '迁移库中的需求',
    status: 'draft',
    provenance: {
      sourcePath: 'fixture://legacy/r1',
      contentHash: 'hash-legacy-r1',
      capturedAt: '2026-12-25T00:00:00Z',
      producer: 't1-test-fixture',
    },
    body: 'legacy row body',
  });
  assert.ok(put.created);
  assert.equal(put.object.logicalKey, undefined);
  const attach = ko.attachLogicalKey(put.object.id, 'acme:legacy-r1');
  assert.deepEqual(attach, { logicalKey: 'acme:legacy-r1', created: true });
  ko.close();
});
