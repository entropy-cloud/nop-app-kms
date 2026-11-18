// tests/index-runner.test.ts — runner-level guarantees: resume of a poisoned run via a
// live mock embeddings endpoint, and atomic rebuild observed by a concurrent read-only
// connection (roadmap 2c acceptance).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { openStore } from '../src/store.ts';

function makeCorpus(root: string, docCount: number) {
  const targets: string[] = [];
  for (let i = 1; i <= docCount; i++) {
    const doc = path.join(root, 'org', `doc-${i}`);
    const ch = path.join(doc, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(
      path.join(doc, 'state.yaml'),
      `pipeline: analyzed-pipeline-v1\ntarget: org/doc-${i}\nstages:\n  S5-fidelity-review:\n    status: done\n`,
    );
    writeFileSync(
      path.join(ch, `001-ch.md`),
      `document ${i} interchange fee content ${'x'.repeat(50 * i)}`,
    );
    writeFileSync(
      path.join(ch, `001-ch.yaml`),
      `seq: 1\nfile: 001-ch.md\ntitle: Chapter ${i}\nsummary: summary ${i}\nkeywords: []\nsource: { pages: [${i}] }\n`,
    );
    targets.push(`org/doc-${i}`);
  }
  return targets;
}

function writeConfig(root: string, endpoint: string) {
  const cfg = path.join(root, 'config.yaml');
  writeFileSync(
    cfg,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: openai-compat',
      `  endpoint: ${endpoint}`,
      '  model: mock-embed',
    ].join('\n'),
  );
  return cfg;
}

// mock /v1/embeddings: deterministic vectors keyed by input length
async function startMockEmbeddings() {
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
            embedding: [t.length / 100, t.length % 7, 1],
          })),
          usage: { total_tokens: input.join(' ').length },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number } | null;
  return { server, url: `http://127.0.0.1:${addr!.port}` };
}

void test('index: poisoned embeddings resume — second run with a live endpoint only fills pending', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-runner-'));
  const mock = await startMockEmbeddings();
  try {
    makeCorpus(root, 2);
    // run 1: embeddings endpoint unreachable -> docs indexed but chunks stay pending
    const cfg1 = writeConfig(root, 'http://127.0.0.1:9'); // port 9: discard, refused
    const code1 = await indexMain(['--root', root, '--config', cfg1, '--json']);
    assert.equal(code1, 1, 'incomplete index exits nonzero');
    const dbPath = path.join(root, 'index-data', 'kb.sqlite');
    let store = openStore(dbPath);
    assert.equal(store.pendingEmbedCount(), 2, 'both chunks pending after outage');
    store.close();

    // run 2: live endpoint; docs unchanged -> skipped, pending embeddings filled
    const cfg2 = writeConfig(root, mock.url);
    const code2 = await indexMain(['--root', root, '--config', cfg2, '--json']);
    assert.equal(code2, 0);
    store = openStore(dbPath);
    assert.equal(store.pendingEmbedCount(), 0);
    assert.equal(store.vectorCount(), 2);
    assert.equal(store.distinctDims()[0], 3);
    store.close();
  } finally {
    mock.server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('index --force rebuild is atomic: concurrent reader sees a consistent snapshot', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-atomic-'));
  try {
    const [target] = makeCorpus(root, 1);
    writeConfig(root, 'http://127.0.0.1:9');
    // base index with embedding off (hash-free; we only assert store contents here).
    // adapter: none is explicit on purpose: without it the config inherits the default
    // openai-compat + live oMLX endpoint and this test only passes when that server happens
    // to be running.
    writeFileSync(
      path.join(root, 'config.yaml'),
      `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\n`,
    );
    assert.equal(
      await indexMain(['--root', root, '--config', path.join(root, 'config.yaml'), '--json']),
      0,
    );
    const dbPath = path.join(root, 'index-data', 'kb.sqlite');

    // reader opens BEFORE the rebuild and keeps its handle
    const reader = openStore(dbPath);
    assert.equal(reader.getDoc(target)!.chunk_count, 1);

    // change the chapter, then rebuild atomically
    const ch = path.join(root, 'org', 'doc-1', 'split', 'chapters', '001-ch.md');
    writeFileSync(ch, 'brand new body text for the rebuilt index');
    assert.equal(
      await indexMain([
        '--root',
        root,
        '--config',
        path.join(root, 'config.yaml'),
        '--json',
        '--force',
      ]),
      0,
    );

    // the old reader still sees its original consistent snapshot (no half-written state)
    const readerRow = reader.db.prepare('SELECT text FROM chunks LIMIT 1').get() as unknown as {
      text: string;
    };
    assert.equal(readerRow.text.includes('interchange fee'), true);
    reader.close();

    // a fresh reader sees the rebuilt data only
    const fresh = openStore(dbPath);
    const freshRow = fresh.db.prepare('SELECT text FROM chunks LIMIT 1').get() as unknown as {
      text: string;
    };
    const text: string = freshRow.text;
    assert.ok(text.includes('brand new body'));
    assert.equal(text.includes('interchange fee'), false);
    fresh.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A targeted refresh is judged on the document it was asked about, not on the whole
// corpus. Before scoping, a successful single-doc handoff exited 1 whenever any OTHER
// document was still unembedded, so the analyzed-pipeline logged "analyzed but not
// indexed" for a document that was in fact searchable.
void test('index --target: completeness is scoped to the requested document', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-target-'));
  const mock = await startMockEmbeddings();
  try {
    const [t1] = makeCorpus(root, 2);
    const dbPath = path.join(root, 'index-data', 'kb.sqlite');

    // corpus-wide build with no vectors: both docs present, nothing embedded
    const cfgNone = path.join(root, 'config-none.yaml');
    writeFileSync(
      cfgNone,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${path.join(root, 'index-data')}`,
        'embedding:',
        '  adapter: none',
      ].join('\n'),
    );
    assert.equal(
      await indexMain(['--root', root, '--config', cfgNone]),
      0,
      'vector-off build is complete',
    );
    let store = openStore(dbPath);
    assert.equal(store.vectorCount(), 0);
    store.close();

    // refresh ONLY the first document with the vector channel on
    const cfgOn = writeConfig(root, mock.url);
    const code = await indexMain(['--root', root, '--config', cfgOn, '--target', t1, '--json']);
    assert.equal(code, 0, 'a successful targeted refresh must not be failed by other docs');

    store = openStore(dbPath);
    assert.equal(store.vectorCount(), 1, 'only the requested document gained a vector');
    assert.equal(store.pendingEmbedCount(), 1, 'the other document is still catch-up work');
    store.close();

    // and an unknown target is reported, not silently "complete" on an empty scope
    const missing = await indexMain([
      '--root',
      root,
      '--config',
      cfgOn,
      '--target',
      'org/nope',
      '--json',
    ]);
    assert.equal(missing, 1, 'a target that indexed nothing must fail the run');
  } finally {
    mock.server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
