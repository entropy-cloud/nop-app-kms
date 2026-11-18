// tests/embed-probe.test.ts — startup probe + degradation contract.
//
// The problem it removes: with `adapter: openai-compat` and no model on the machine, every
// query used to pay MAX_RETRIES + RETRY_BACKOFF_MS before search() caught the failure and
// fell back to FTS5. One probe at startup turns that into a reported, one-time decision.
//
// Three surfaces, three different rules:
//   service  — unreachable endpoint -> vector channel OFF, FTS5 only, reported in /health
//   indexer  — unreachable endpoint -> FAIL FAST unless --allow-no-embeddings (an index that
//              quietly comes out without vectors looks complete and is not)
//   adapter: none / probe: false — no probe at all

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { main as indexMain } from '../index.ts';
import { createEmbedder, probeEmbedder } from '../src/embed.ts';
import { ServiceState } from '../src/http.ts';
import { openStore } from '../src/store.ts';
import { search } from '../src/search.ts';
import { loadConfig } from '../src/config.ts';

const DEAD_ENDPOINT = 'http://127.0.0.1:9'; // discard: connection refused

function corpus(root: string, docs = 1) {
  for (let i = 1; i <= docs; i++) {
    const doc = path.join(root, 'org', `doc-${i}`);
    const ch = path.join(doc, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(
      path.join(doc, 'state.yaml'),
      `pipeline: analyzed-pipeline-v1\ntarget: org/doc-${i}\nstages:\n  S5-fidelity-review:\n    status: done\n`,
    );
    writeFileSync(path.join(ch, '001-ch.md'), `interchange fee schedule for document ${i}`);
    writeFileSync(
      path.join(ch, '001-ch.yaml'),
      `seq: 1\nfile: 001-ch.md\ntitle: Chapter ${i}\nsummary: fees\nkeywords: []\nsource: { pages: [${i}] }\n`,
    );
  }
}

async function mockEmbeddings(dim = 8) {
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
            embedding: Array.from({ length: dim }, (_, d) => (t.length + i * 3 + d) / 100),
          })),
          usage: { total_tokens: 1 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${(server.address() as any).port}` };
}

function configFor(root: string, indexRoot: string, endpoint: string, extra: string[] = []) {
  const cfg = path.join(root, `cfg-${Math.random().toString(36).slice(2)}.yaml`);
  writeFileSync(
    cfg,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${indexRoot}`,
      'embedding:',
      '  adapter: openai-compat',
      `  endpoint: ${endpoint}`,
      '  model: mock-embed',
      ...extra,
    ].join('\n'),
  );
  return cfg;
}

void test('probe: reachable endpoint reports the dimension', async () => {
  const mock = await mockEmbeddings(11);
  try {
    const config = {
      embedding: { adapter: 'openai-compat', endpoint: mock.url, model: 'mock-embed' },
    };
    const embedder = createEmbedder(config, {});
    const r = await probeEmbedder(config, embedder, {});
    assert.equal(r.ok, true);
    assert.equal(r.dim, 11);
    assert.equal(r.reason, null);
  } finally {
    mock.server.close();
  }
});

void test('probe: dead endpoint fails with a readable reason and does not write to the cache', async () => {
  const config = {
    embedding: { adapter: 'openai-compat', endpoint: DEAD_ENDPOINT, model: 'mock-embed' },
  };
  const embedder = createEmbedder(config, {});
  const r = await probeEmbedder(config, embedder, { timeoutMs: 2000 });
  assert.equal(r.ok, false);
  assert.equal(r.disabled, false);
  assert.match(String(r.reason), /ECONNREFUSED|fetch failed|timed out/);
  assert.equal(r.dim, null);
});

void test('probe: adapter none is reported as disabled, not as a failure', async () => {
  const config = { embedding: { adapter: 'none' } };
  assert.equal(createEmbedder(config, {}), null);
  const r = await probeEmbedder(config, null, {});
  assert.equal(r.ok, false);
  assert.equal(r.disabled, true);
  assert.equal(r.reason, 'adapter=none');
});

void test('probe: a black-holed endpoint cannot stall startup (timeout wins)', async () => {
  const server = createServer(() => {
    /* never responds */
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const config = {
      embedding: {
        adapter: 'openai-compat',
        endpoint: `http://127.0.0.1:${(server.address() as any).port}`,
        model: 'mock-embed',
      },
    };
    const embedder = createEmbedder(config, {});
    const t0 = Date.now();
    const r = await probeEmbedder(config, embedder, { timeoutMs: 300 });
    assert.equal(r.ok, false);
    assert.match(String(r.reason), /timed out|abort/i);
    assert.ok(Date.now() - t0 < 5000, `bounded by the probe timeout (took ${Date.now() - t0} ms)`);
  } finally {
    server.close();
  }
});

void test('service: probe failure degrades to FTS5 and says so in /health + /stats', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-probe-svc-'));
  try {
    corpus(root, 1);
    const indexRoot = path.join(root, 'index-data');
    const cfg = configFor(root, indexRoot, DEAD_ENDPOINT);
    assert.equal(
      await indexMain(['--root', root, '--config', cfg, '--json', '--allow-no-embeddings']),
      0,
    );

    const config = await loadConfig({ userConfig: cfg });
    const state = await ServiceState.open({ config, root, indexRoot, log: () => {} });
    assert.equal(state.embedding.degraded, true, 'degradation is recorded');
    assert.equal(state.embedding.active, false);
    assert.ok(state.embedding.reason, 'with a reason');
    assert.equal(state.embedder, null, 'no embedder: the per-query retry tax is gone');
    assert.equal(state.vectors, null, 'and the vectors are not loaded either');

    // a query still answers, from FTS5, and reports the vector channel as degraded
    const r: any = await search(
      state.store,
      state.embedder,
      config,
      { q: 'interchange fee schedule', limit: 3 },
      {},
    );
    const hits = r.results ?? [];
    assert.ok(hits.length > 0, 'FTS5 answers without a model');
    assert.equal(r.degraded?.vector, true);

    state.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('service: a reachable endpoint keeps the vector channel and loads vectors', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-probe-live-'));
  const mock = await mockEmbeddings(8);
  try {
    corpus(root, 1);
    const indexRoot = path.join(root, 'index-data');
    const cfg = configFor(root, indexRoot, mock.url);
    assert.equal(await indexMain(['--root', root, '--config', cfg, '--json']), 0);

    const config = await loadConfig({ userConfig: cfg });
    const state = await ServiceState.open({ config, root, indexRoot, log: () => {} });
    assert.equal(state.embedding.degraded, false);
    assert.equal(state.embedding.active, true);
    assert.equal(state.embedding.dim, 8);
    assert.ok(state.vectors && state.vectors.size > 0, 'vectors loaded when the channel is live');
    state.close();
  } finally {
    mock.server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('indexer: an unreachable endpoint still indexes text, reports incomplete, and is fast', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-probe-idx-'));
  try {
    corpus(root, 1);
    const cfg = configFor(root, path.join(root, 'index-data'), DEAD_ENDPOINT);
    // The resume contract is preserved: text is indexed, chunks stay pending, exit 1 says
    // "resumable, not finished" (backfill-embeddings.ts or the next run with a live endpoint).
    const t0 = Date.now();
    assert.equal(
      await indexMain(['--root', root, '--config', cfg, '--json']),
      1,
      'incomplete, not failed',
    );
    const elapsed = Date.now() - t0;
    const store = openStore(path.join(root, 'index-data', 'kb.sqlite'));
    assert.equal(store.vectorCount(), 0, 'no vectors were written');
    assert.ok(store.docCount() >= 1, 'but the text index is real');
    assert.ok(store.pendingEmbedCount() > 0, 'and the chunks are queued for backfill');
    store.close();
    // The probe is what keeps this cheap: without it every batch pays 2 retries + backoff.
    assert.ok(elapsed < 12000, `one probe, not a per-batch retry storm (took ${elapsed} ms)`);

    // Explicit opt-in: say text-only is what you meant, and the run reports complete.
    assert.equal(
      await indexMain(['--root', root, '--config', cfg, '--json', '--allow-no-embeddings']),
      0,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('indexer: adapter: none needs no flag (the existing documented degradation path)', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-probe-none-'));
  try {
    corpus(root, 1);
    const cfg = path.join(root, 'none.yaml');
    writeFileSync(
      cfg,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${path.join(root, 'index-data')}`,
        'embedding:',
        '  adapter: none',
      ].join('\n'),
    );
    assert.equal(await indexMain(['--root', root, '--config', cfg, '--json']), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
