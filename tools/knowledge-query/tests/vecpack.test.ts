// tests/vecpack.test.ts — the portable vector pack: quantization fidelity, header/block
// round-trip, and the import contract (embed-input key only, model pin enforced).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  closeSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { main as indexMain } from '../index.ts';
import { main as vecpackMain } from '../vecpack.ts';
import { openStore, sweepStaleRebuildFiles } from '../src/store.ts';
import { embedCacheKey, embedCacheKeyForChunk, embedTextFor } from '../src/embed.ts';
import {
  PACK_MAGIC,
  quantizeBlock,
  dequantizeBlock,
  readBlock,
  readPackHeader,
  writePackFile,
  type ChunkRow,
} from '../src/vecpack.ts';

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0,
    na = 0,
    nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function pseudoVector(seed: number, dim: number): Float32Array {
  const v = new Float32Array(dim);
  let s = (seed * 2654435761) % 2147483647;
  for (let i = 0; i < dim; i++) {
    s = (s * 48271) % 2147483647;
    v[i] = (s / 2147483647) * 2 - 1;
  }
  return v;
}

const chunkRowOf = (id: number, hash: string, overrides: Partial<ChunkRow> = {}): ChunkRow => ({
  id,
  doc: 'org/a',
  chapter_file: `00${id}-x.md`,
  kind: 'text',
  ord: 0,
  title: null,
  breadcrumb: null,
  summary: null,
  text: `body ${id}`,
  ...overrides,
});

void test('int8 quantization: ~4x smaller, direction preserved (cosine > 0.999)', () => {
  const dim = 1024;
  const vec = pseudoVector(7, dim);
  const q8 = quantizeBlock(vec, 'int8');
  const f32 = quantizeBlock(vec, 'float32');
  assert.equal(q8.length, dim + 4, 'int8 block = dim bytes + float32 scale');
  assert.equal(f32.length, dim * 4);
  assert.ok(f32.length / q8.length > 3.9, '~4x size reduction');
  const back = dequantizeBlock(q8, dim, 'int8');
  assert.equal(back.length, dim);
  assert.ok(cosine(vec, back) > 0.999, `cosine preserved (got ${cosine(vec, back)})`);
  assert.deepEqual(Array.from(dequantizeBlock(f32, dim, 'float32')), Array.from(vec));
});

void test('int8 block survives an offset slice (unsigned-byte reinterpretation)', () => {
  // regression guard: Buffer indexing is unsigned, so -11 reads as 245. Copying a block
  // into a larger buffer shifts its byteOffset; the reinterpretation must not depend on it.
  const dim = 4;
  const vec = new Float32Array([0.1, -0.2, 0.3, -0.4]);
  const block = quantizeBlock(vec, 'int8');
  const moved = Buffer.alloc(block.length + 7);
  block.copy(moved, 7);
  const back = dequantizeBlock(moved.subarray(7), dim, 'int8');
  for (let i = 0; i < dim; i++)
    assert.ok(Math.abs(back[i] - vec[i]) < 0.01, `dim ${i}: ${back[i]} vs ${vec[i]}`);
});

void test('pack round-trip: header, entry offsets, and block payloads survive a write/read', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-pack-'));
  try {
    const dim = 16;
    const rows = [chunkRowOf(1, 'h1'), chunkRowOf(2, 'h2')];
    const vectors = new Map<number, Float32Array>([
      [1, pseudoVector(1, dim)],
      [2, pseudoVector(2, dim)],
    ]);
    const keys = new Map<number, string>([
      [1, embedCacheKeyForChunk({ text: 'body 1' })],
      [2, embedCacheKeyForChunk({ text: 'body 2' })],
    ]);
    const out = path.join(dir, 'v.kqvpack');
    const res = writePackFile(out, rows, vectors, keys, {
      quant: 'int8',
      model: 'mock-embed',
      dim,
      corpus: {
        tokenizer: 'trigram',
        'max-chunk-chars': 4000,
        'chunk-overlap': 400,
        'embed-text': 'x',
        'embed-text-recipe-version': 1,
      },
    });
    assert.equal(res.manifest.count, 2);
    assert.equal(
      res.manifest.entries[1].off,
      res.manifest.entries[0].len,
      'offsets are contiguous',
    );

    const fd = openSync(out, 'r');
    try {
      const head = readPackHeader(fd);
      assert.equal(head.manifest.model, 'mock-embed');
      assert.equal(head.manifest.dim, dim);
      assert.equal(head.manifest.key, 'embed-input-sha256');
      for (const e of head.manifest.entries) {
        const original = vectors.get(rows.find((r) => r.chapter_file === e.chapter_file)!.id)!;
        assert.ok(
          cosine(readBlock(fd, head.payloadOffset, e, dim, 'int8'), original) > 0.999,
          `vector ${e.embed_key.slice(0, 8)} direction preserved`,
        );
      }
    } finally {
      closeSync(fd);
    }
    assert.equal(readFileSync(out).subarray(0, 8).toString('ascii'), PACK_MAGIC);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('pack reader rejects a foreign file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-pack-bad-'));
  try {
    const junk = path.join(dir, 'junk.bin');
    writeFileSync(junk, Buffer.alloc(4096, 7));
    const fd = openSync(junk, 'r');
    try {
      assert.throws(() => readPackHeader(fd), /not a vector pack/);
    } finally {
      closeSync(fd);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('the embed key covers title/summary, not just the body', () => {
  const a = embedCacheKeyForChunk({ title: 'A', summary: 's', text: 'same body' });
  const b = embedCacheKeyForChunk({ title: 'B', summary: 's', text: 'same body' });
  assert.notEqual(a, b, 'same body + different title = different embedding');
  assert.equal(a, embedCacheKey(embedTextFor('A', [], 's', 'same body')));
  assert.notEqual(a, 'deadbeef', 'and it is not the short body hash');
});

function makeCorpus(root: string, docCount: number) {
  for (let i = 1; i <= docCount; i++) {
    const doc = path.join(root, 'org', `doc-${i}`);
    const ch = path.join(doc, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(
      path.join(doc, 'state.yaml'),
      `pipeline: analyzed-pipeline-v1\ntarget: org/doc-${i}\nstages:\n  S5-fidelity-review:\n    status: done\n`,
    );
    writeFileSync(
      path.join(ch, '001-ch.md'),
      `document ${i} interchange fee content ${'x'.repeat(60 * i)}`,
    );
    writeFileSync(
      path.join(ch, '001-ch.yaml'),
      `seq: 1\nfile: 001-ch.md\ntitle: Chapter ${i}\nsummary: summary ${i}\nkeywords: []\nsource: { pages: [${i}] }\n`,
    );
  }
}

async function mockEmbeddings() {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      const input = JSON.parse(body).input;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          data: input.map((t: any, i: number) => ({
            index: i,
            embedding: Array.from(pseudoVector(t.length + i, 8)),
          })),
          usage: { total_tokens: 1 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${addr.port}` };
}

void test('deploy path: index built without a model + pack import restores the vector channel', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-deploy-'));
  const mock = await mockEmbeddings();
  try {
    makeCorpus(root, 2);
    const withModel = path.join(root, 'with-model.yaml');
    writeFileSync(
      withModel,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${path.join(root, 'index-data')}`,
        'embedding:',
        '  adapter: openai-compat',
        `  endpoint: ${mock.url}`,
        '  model: mock-embed',
      ].join('\n'),
    );
    assert.equal(await indexMain(['--root', root, '--config', withModel, '--json']), 0);
    const dbPath = path.join(root, 'index-data', 'kb.sqlite');
    const packPath = path.join(root, 'vectors.kqvpack');
    assert.equal(
      await vecpackMain([
        'export',
        '--out',
        packPath,
        '--root',
        root,
        '--config',
        withModel,
        '--json',
      ]),
      0,
    );
    assert.ok(readFileSync(packPath).length > 0);

    // the deployment machine: no model, fresh index from the corpus alone
    const noModel = path.join(root, 'no-model.yaml');
    writeFileSync(
      noModel,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${path.join(root, 'deploy-data')}`,
        'embedding:',
        '  adapter: none',
      ].join('\n'),
    );
    assert.equal(await indexMain(['--root', root, '--config', noModel, '--json']), 0);
    const deployDb = path.join(root, 'deploy-data', 'kb.sqlite');
    let store = openStore(deployDb);
    assert.equal(store.vectorCount(), 0, 'no-model build has no vectors');
    assert.equal(store.pendingEmbedCount(), 2, 'chunks are there and pending');
    store.close();

    assert.equal(
      await vecpackMain([
        'verify',
        '--pack',
        packPath,
        '--root',
        root,
        '--config',
        noModel,
        '--json',
      ]),
      0,
    );
    assert.equal(
      await vecpackMain([
        'import',
        '--pack',
        packPath,
        '--root',
        root,
        '--config',
        noModel,
        '--json',
      ]),
      0,
    );
    store = openStore(deployDb);
    assert.equal(store.vectorCount(), 2, 'vectors came back without a model');
    assert.equal(store.pendingEmbedCount(), 0);
    assert.equal(store.danglingVectorCount(), 0, 'no mapping row without a payload');
    assert.deepEqual(store.distinctDims(), [8]);
    const src = openStore(dbPath);
    const before = src.loadVectors();
    const after = store.loadVectors();
    for (const [i, id] of [...before.keys()].entries()) {
      assert.ok(cosine(before.get(id)!, after.get(id)!) > 0.999, `vector ${i} direction preserved`);
    }
    src.close();
    store.close();
  } finally {
    mock.server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('import applies only on an identical embed key; an edited chapter stays pending', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-deploy-stale-'));
  const deployRoot = mkdtempSync(path.join(tmpdir(), 'kqs-deploy-copy-'));
  const mock = await mockEmbeddings();
  try {
    makeCorpus(root, 1);
    const withModel = path.join(root, 'with-model.yaml');
    writeFileSync(
      withModel,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${path.join(root, 'index-data')}`,
        'embedding:',
        '  adapter: openai-compat',
        `  endpoint: ${mock.url}`,
        '  model: mock-embed',
      ].join('\n'),
    );
    assert.equal(await indexMain(['--root', root, '--config', withModel, '--json']), 0);
    const packPath = path.join(root, 'vectors.kqvpack');
    assert.equal(
      await vecpackMain(['export', '--out', packPath, '--root', root, '--config', withModel]),
      0,
    );

    // the deployment copy edited the chapter -> its embed input moved
    makeCorpus(deployRoot, 1);
    writeFileSync(
      path.join(deployRoot, 'org', 'doc-1', 'split', 'chapters', '001-ch.md'),
      'edited body, different hash',
    );
    const noModel = path.join(root, 'no-model.yaml');
    writeFileSync(
      noModel,
      [
        `corpus: ${deployRoot}`,
        'index:',
        `  root: ${path.join(root, 'deploy-data')}`,
        'embedding:',
        '  adapter: none',
      ].join('\n'),
    );
    assert.equal(await indexMain(['--root', root, '--config', noModel, '--json']), 0);
    assert.equal(
      await vecpackMain(['import', '--pack', packPath, '--root', root, '--config', noModel]),
      0,
    );
    const store = openStore(path.join(root, 'deploy-data', 'kb.sqlite'));
    assert.equal(store.vectorCount(), 0, 'stale vector NOT applied to edited text');
    assert.equal(store.pendingEmbedCount(), 1, 'stays honestly pending (needs a model)');
    store.close();
  } finally {
    mock.server.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(deployRoot, { recursive: true, force: true });
  }
});

void test('import refuses a pack from another model unless --force', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-pack-model-'));
  try {
    makeCorpus(root, 1);
    const dim = 8;
    const row = chunkRowOf(1, 'unused');
    const out = path.join(root, 'v.kqvpack');
    writePackFile(out, [row], new Map([[1, pseudoVector(3, dim)]]), new Map([[1, 'k1']]), {
      quant: 'int8',
      model: 'other-model',
      dim,
      corpus: null,
    });

    const noModel = path.join(root, 'no-model.yaml');
    writeFileSync(
      noModel,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${path.join(root, 'index-data')}`,
        'embedding:',
        '  adapter: none',
      ].join('\n'),
    );
    assert.equal(await indexMain(['--root', root, '--config', noModel, '--json']), 0);
    const store0 = openStore(path.join(root, 'index-data', 'kb.sqlite'));
    store0.setEmbeddingPins('mock-embed', dim);
    store0.close();

    const cfg = ['--root', root, '--config', noModel, '--pack', out];
    assert.equal(await vecpackMain(['verify', ...cfg]), 3, 'verify refuses the mismatch');
    assert.equal(await vecpackMain(['import', ...cfg]), 3, 'import refuses the mismatch');
    const after = openStore(path.join(root, 'index-data', 'kb.sqlite'));
    assert.equal(after.vectorCount(), 0, 'refused import wrote nothing');
    assert.equal(after.embeddingPins().model, 'mock-embed', 'pins untouched');
    after.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('sweepStaleRebuildFiles removes orphans of dead pids and keeps live ones', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-sweep-'));
  try {
    const db = path.join(dir, 'kb.sqlite');
    writeFileSync(db, '');
    writeFileSync(`${db}.rebuild-4194304`, 'x'); // pid above any real pid_max
    writeFileSync(`${db}.rebuild-${process.pid}-wal`, 'x'); // our own in-flight rebuild
    writeFileSync(`${db}.rebuild-${process.pid}`, 'x');
    writeFileSync(`${db}.rebuild-4194304-wal`, 'x');
    const removed = sweepStaleRebuildFiles(db);
    assert.deepEqual(removed.sort(), [
      'kb.sqlite.rebuild-4194304',
      'kb.sqlite.rebuild-4194304-wal',
    ]);
    assert.equal(
      readFileSync(`${db}.rebuild-${process.pid}`, 'utf8'),
      'x',
      'own rebuild file kept',
    );
    assert.equal(readFileSync(`${db}.rebuild-${process.pid}-wal`, 'utf8'), 'x');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('store: identical embed input shares one payload (no duplicate blob)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-dedup-'));
  try {
    const store = openStore(path.join(dir, 'kb.sqlite'));
    const r = store.upsertDoc({
      target: 'org/a',
      docClass: 'A',
      s5At: 's5',
      chunks: [
        {
          chapterFile: '001-a.md',
          kind: 'text',
          ord: 0,
          title: 'Same',
          text: 'identical body',
          pages: [1],
        },
        {
          chapterFile: '002-b.md',
          kind: 'text',
          ord: 0,
          title: 'Same',
          text: 'identical body',
          pages: [2],
        },
      ],
    });
    const vec = new Float32Array([0.5, -0.5, 0.5, 0.5]);
    store.setVector(r.insertedIds[0], vec);
    store.setVector(r.insertedIds[1], vec);
    assert.equal(store.vectorCount(), 2, 'two mapping rows');
    const blobs = store.db
      .prepare('SELECT COUNT(*) AS n, SUM(LENGTH(vec)) AS bytes FROM embed_cache')
      .get() as { n: number; bytes: number };
    assert.equal(blobs.n, 1, 'identical embed input -> one payload row');
    assert.equal(blobs.bytes, 16, 'float32[4] stored once');
    assert.equal(store.loadVectors().size, 2, 'both chunks still resolve to a vector');
    assert.equal(store.danglingVectorCount(), 0);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('store: a legacy vectors table migrates in place, payload carried over', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-migrate-'));
  try {
    const dbPath = path.join(dir, 'kb.sqlite');
    const store = openStore(dbPath);
    const r = store.upsertDoc({
      target: 'org/a',
      docClass: 'A',
      s5At: 's5',
      chunks: [
        {
          chapterFile: '001-a.md',
          kind: 'text',
          ord: 0,
          title: 'T',
          text: 'legacy body',
          pages: [1],
        },
      ],
    });
    const vec = new Float32Array([1, 2, 3, 4]);
    store.setVector(r.insertedIds[0], vec);
    store.close();

    // the pre-split legacy shape: payload in vectors.vec, nothing in embed_cache
    const raw = new DatabaseSync(dbPath);
    raw.exec('DROP TABLE vectors');
    raw.exec(
      'CREATE TABLE vectors (chunk_id INTEGER PRIMARY KEY, dim INTEGER NOT NULL, vec BLOB NOT NULL)',
    );
    raw.exec('DELETE FROM embed_cache');
    raw
      .prepare('INSERT INTO vectors(chunk_id, dim, vec) SELECT id, 4, ? FROM chunks')
      .run(Buffer.from(vec.buffer));
    raw.close();

    const migrated = openStore(dbPath);
    assert.equal(migrated.vectorCount(), 1, 'mapping row survived the migration');
    assert.equal(migrated.danglingVectorCount(), 0, 'payload was carried over, not dropped');
    assert.deepEqual(
      Array.from(migrated.loadVectors().get(r.insertedIds[0])!),
      [1, 2, 3, 4],
      'payload intact',
    );
    const cols = (
      migrated.db.prepare('PRAGMA table_info(vectors)').all() as Array<{ name: string }>
    ).map((c) => c.name);
    assert.deepEqual(cols.sort(), ['chunk_id', 'dim', 'text_hash'], 'blob column reclaimed');
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('store: mapping rows keyed by the wrong domain are repaired on open', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-repair-'));
  try {
    const dbPath = path.join(dir, 'kb.sqlite');
    const store = openStore(dbPath);
    const r = store.upsertDoc({
      target: 'org/a',
      docClass: 'A',
      s5At: 's5',
      chunks: [
        { chapterFile: '001-a.md', kind: 'text', ord: 0, title: 'T', text: 'body', pages: [1] },
      ],
    });
    store.setVector(r.insertedIds[0], new Float32Array([1, 2, 3, 4]));
    store.close();

    // corrupt the mapping the way an early version of the split did: point it at chunks.text_hash
    const raw = new DatabaseSync(dbPath);
    raw
      .prepare(
        'UPDATE vectors SET text_hash = (SELECT text_hash FROM chunks WHERE id = vectors.chunk_id)',
      )
      .run();
    raw.close();

    const repaired = openStore(dbPath);
    assert.equal(repaired.danglingVectorCount(), 0, 'key recomputed from the chunk row on open');
    assert.deepEqual(Array.from(repaired.loadVectors().get(r.insertedIds[0])!), [1, 2, 3, 4]);
    repaired.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
