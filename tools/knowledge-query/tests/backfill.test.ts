// tests/backfill.test.ts — the supplementary vector-coverage tool.
//
// The behaviours worth locking down are the ones that fail SILENTLY in production:
// a stored vector set that no longer matches the configured model or dimension, and a
// pre-index built with `embedding.adapter: none` that reports itself complete.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import path from 'node:path';
import { openStore } from '../src/store.ts';
import { main as backfillMain } from '../backfill-embeddings.ts';

// ---------- store primitives ----------

// The store must live exactly where the tool will look for it: `index.root` from the
// generated config is <tmp>/index-data, so the db goes to <tmp>/index-data/kb.sqlite.
function storeWithChunks(t: any) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'kqs-backfill-'));
  t.after(() => {
    rmSync(tmp, { recursive: true, force: true });
  });
  const dbPath = path.join(tmp, 'index-data', 'kb.sqlite');
  const store = openStore(dbPath);
  store.upsertDoc({
    target: 'org-b/fee-doc',
    docClass: 'B',
    s5At: 's5',
    contentVersion: 'v1',
    chunks: [
      {
        chapterFile: '001.md',
        kind: 'text',
        ord: 0,
        title: 'Fee',
        summary: 's',
        keywords: ['fee'],
        pages: [1],
        breadcrumb: ['Fee'],
        text: 'sync window assessed per transaction',
      },
      {
        chapterFile: '002.md',
        kind: 'text',
        ord: 0,
        title: 'Codes',
        summary: 's',
        keywords: ['codes'],
        pages: [2],
        breadcrumb: ['Codes'],
        text: 'response code 05 do not honor',
      },
    ],
  });
  return { store, tmp, dbPath };
}

void test('embeddingPins: default to unset, round-trip a model/dimension pair', (t) => {
  const { store } = storeWithChunks(t);
  assert.deepEqual(store.embeddingPins(), { model: null, dim: null });
  store.setEmbeddingPins('model-a', 1024);
  assert.deepEqual(store.embeddingPins(), { model: 'model-a', dim: 1024 });
  store.close();
});

void test('resetEmbeddings: drops vectors and the cache, re-opens every chunk', (t) => {
  const { store } = storeWithChunks(t);
  const rows = store.db.prepare('SELECT id FROM chunks').all() as unknown as Array<{ id: number }>;
  store.setVector(rows[0].id, new Float32Array([1, 2, 3, 4]));
  store.putEmbedCache('hash1', new Float32Array([1, 2, 3, 4]), 'model-a');
  store.markEmbedded(rows.map((r) => r.id));
  assert.equal(store.vectorCount(), 1);
  assert.equal(store.pendingEmbedCount(), 0, 'both chunks embedded up front');

  store.resetEmbeddings();
  assert.equal(store.vectorCount(), 0, 'vectors dropped');
  assert.equal(store.pendingEmbedCount(), 2, 'every chunk re-queued');
  assert.equal(store.getEmbedCache('hash1', 'model-a'), null, 'content cache dropped');
  store.close();
});

void test('mismatchedVectorCount: reports vectors left over from another dimension', (t) => {
  const { store } = storeWithChunks(t);
  const rows = store.db.prepare('SELECT id FROM chunks').all() as unknown as Array<{ id: number }>;
  store.setVector(rows[0].id, new Float32Array(8));
  store.setVector(rows[1].id, new Float32Array(4));
  assert.equal(store.mismatchedVectorCount(8), 1, 'the foreign-dimension row is counted');
  assert.equal(store.mismatchedVectorCount(16), 2, 'every row is foreign at a new dimension');
  store.close();
});

void test('embed_cache: an entry is not reused across models even at an equal dimension', (t) => {
  const { store } = storeWithChunks(t);
  store.putEmbedCache('same-text', new Float32Array([1, 0, 0]), 'model-a');
  assert.ok(store.getEmbedCache('same-text', 'model-a'), 'hit for the producing model');
  assert.equal(
    store.getEmbedCache('same-text', 'model-b'),
    null,
    'a different model must not reuse the vector — same dimension is not same space',
  );
  store.close();
});

void test('embeddingCoverage: per-doc chunk/embedded/vector counts', (t) => {
  const { store } = storeWithChunks(t);
  const rows = store.db.prepare('SELECT id FROM chunks').all() as unknown as Array<{ id: number }>;
  store.setVector(rows[0].id, new Float32Array([1]));
  store.markEmbedded([rows[0].id]);
  const cov = store.embeddingCoverage();
  assert.equal(cov.length, 1);
  assert.deepEqual(
    { doc: cov[0].doc, chunks: cov[0].chunks, embedded: cov[0].embedded, vectors: cov[0].vectors },
    { doc: 'org-b/fee-doc', chunks: 2, embedded: 1, vectors: 1 },
  );
  store.close();
});

// ---------- the tool itself ----------

// A stand-in for a live endpoint: same openai-compat contract, served from memory, so the
// tool can be exercised end to end without a model process.
async function withStubEndpoint(t: any, { dims = 8 }: { dims?: number } = {}) {
  // node:http tolerates an async request handler; the stub never awaits it.
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/embeddings' && req.method === 'POST') {
      let body = '';
      for await (const c of req) body += c;
      const { input, model } = JSON.parse(body || '{}');
      const texts = Array.isArray(input) ? input : [input];
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          object: 'list',
          model: model || 'stub',
          data: texts.map((t2, i) => ({
            object: 'embedding',
            index: i,
            embedding: Array.from(
              { length: dims },
              (_, k) => ((t2.length * (k + 7)) % 17) / 17 - 0.5,
            ),
          })),
          usage: { prompt_tokens: texts.join(' ').length, total_tokens: texts.join(' ').length },
        }),
      );
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const addr = server.address() as { port: number } | null;
  return `http://127.0.0.1:${addr!.port}`;
}

function writeConfig(tmp: string, endpoint: string, model: string) {
  const cfgPath = path.join(tmp, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      'corpus: analyzed',
      'index:',
      `  root: ${path.join(tmp, 'index-data')}`,
      'embedding:',
      '  adapter: openai-compat',
      `  endpoint: ${endpoint}`,
      `  model: ${model}`,
    ].join('\n'),
  );
  return cfgPath;
}

void test('backfill: --check reports the gap and exits 1 without embedding anything', async (t) => {
  const { store, tmp, dbPath } = storeWithChunks(t);
  store.close();
  const endpoint = await withStubEndpoint(t, { dims: 8 });
  const cfgPath = writeConfig(tmp, endpoint, 'stub-model');

  assert.equal(
    await backfillMain(['--config', cfgPath, '--check']),
    1,
    'incomplete coverage exits 1',
  );
  const after = openStore(dbPath);
  assert.equal(after.vectorCount(), 0, '--check embedded nothing');
  assert.equal(after.pendingEmbedCount(), 2, '--check re-opened nothing');
  after.close();
});

void test('backfill: fills every pending chunk and exits 0', async (t) => {
  const { store, tmp, dbPath } = storeWithChunks(t);
  store.close();
  const endpoint = await withStubEndpoint(t, { dims: 8 });
  const cfgPath = writeConfig(tmp, endpoint, 'stub-model');

  assert.equal(await backfillMain(['--config', cfgPath]), 0, 'backfill exits clean');
  const after = openStore(dbPath);
  assert.equal(after.pendingEmbedCount(), 0, 'nothing left pending');
  assert.equal(after.vectorCount(), 2, 'every chunk vectorized');
  assert.deepEqual(
    after.embeddingPins(),
    { model: 'stub-model', dim: 8 },
    'model/dimension pinned',
  );
  after.close();
});

void test('backfill: a model switch invalidates the stored vectors instead of leaving them stale', async (t) => {
  const { store, tmp, dbPath } = storeWithChunks(t);
  store.close();
  const endpoint = await withStubEndpoint(t, { dims: 8 });
  const cfgA = writeConfig(tmp, endpoint, 'model-a');
  assert.equal(await backfillMain(['--config', cfgA]), 0);

  const pinned = openStore(dbPath);
  assert.equal(pinned.vectorCount(), 2, 'first model embedded both chunks');
  pinned.close();

  // same endpoint, different dimension + different model id — exactly the case where the
  // vector channel would silently match nothing
  const endpoint16 = await withStubEndpoint(t, { dims: 16 });
  const cfgB = writeConfig(tmp, endpoint16, 'model-b');
  assert.equal(await backfillMain(['--config', cfgB]), 0, 'backfill repairs rather than failing');

  const after = openStore(dbPath);
  assert.deepEqual(
    after.embeddingPins(),
    { model: 'model-b', dim: 16 },
    'pins moved to the new model',
  );
  assert.equal(after.mismatchedVectorCount(16), 0, 'no vector survives at a foreign dimension');
  assert.equal(after.pendingEmbedCount(), 0);
  after.close();
});

void test('backfill: --limit embeds at most n chunks and stays resumable', async (t) => {
  const { store, tmp, dbPath } = storeWithChunks(t);
  store.close();
  const endpoint = await withStubEndpoint(t, { dims: 8 });
  const cfgPath = writeConfig(tmp, endpoint, 'stub-model');

  assert.equal(await backfillMain(['--config', cfgPath, '--limit', '1']), 1, 'still incomplete');
  const mid = openStore(dbPath);
  assert.equal(mid.vectorCount(), 1, 'exactly one chunk embedded');
  assert.equal(mid.pendingEmbedCount(), 1, 'one chunk left for the next run');
  mid.close();

  assert.equal(await backfillMain(['--config', cfgPath]), 0, 'resumed run completes');
  const done = openStore(dbPath);
  assert.equal(
    done.vectorCount(),
    2,
    'resumed run embedded the remaining chunk without redoing the first',
  );
  done.close();
});

void test('backfill: adapter none is a configuration error, not a silent no-op', async (t) => {
  const { store, tmp } = storeWithChunks(t);
  store.close();
  const cfgPath = path.join(tmp, 'config-none.yaml');
  writeFileSync(
    cfgPath,
    [
      'corpus: analyzed',
      'index:',
      `  root: ${path.join(tmp, 'index-data')}`,
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );
  assert.equal(
    await backfillMain(['--config', cfgPath]),
    2,
    'exits 2 so a caller cannot mistake it for success',
  );
});

void test('backfill: an unreachable endpoint fails loudly instead of reporting success', async (t) => {
  const { store, tmp, dbPath } = storeWithChunks(t);
  store.close();
  const cfgPath = writeConfig(tmp, 'http://127.0.0.1:1', 'stub-model');
  assert.equal(await backfillMain(['--config', cfgPath]), 1, 'probe failure is an error');
  const after = openStore(dbPath);
  assert.equal(after.pendingEmbedCount(), 2, 'nothing was marked embedded');
  after.close();
});
