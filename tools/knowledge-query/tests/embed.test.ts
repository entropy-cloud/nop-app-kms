// tests/embed.test.ts — embed adapters: hash determinism, openai-compat batching/
// retry/poison isolation, content-level cache, token usage logging.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embedTextFor, createEmbedder, hashVector, EmbedError } from '../src/embed.ts';
import { openStore } from '../src/store.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

void test('hashVector: deterministic, normalized, non-degenerate', () => {
  const a = hashVector('sync window table', 256);
  const b = hashVector('sync window table', 256);
  assert.deepEqual([...a], [...b]);
  const norm = Math.sqrt(a.reduce((s, v) => s + v * v, 0));
  assert.ok(Math.abs(norm - 1) < 1e-6, 'unit norm');
  const c = hashVector('completely different terms here', 256);
  let dot = 0;
  for (let i = 0; i < 256; i++) dot += a[i] * c[i];
  assert.ok(Math.abs(dot) < 0.9, 'different texts are not identical vectors');
});

void test('embedTextFor: title + breadcrumb + summary + full default-sized body', () => {
  const tail = 'END-OF-CHUNK';
  const t = embedTextFor(
    'Title',
    ['Title', 'image 3 (html-table)'],
    'the summary',
    'x'.repeat(5000) + tail,
  );
  assert.ok(t.startsWith('Title\nTitle > image 3 (html-table)\nthe summary\n'));
  assert.ok(t.includes(tail), 'body past the old 2000-char cut is embedded');
  assert.ok(t.length < 6200, 'body capped at the default chunk-size budget');
});

void test('openai-compat: batches requests, probes dimension, reports usage', async () => {
  const calls: any[] = [];
  const fetchImpl = (url: any, init: any) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const input = JSON.parse(init.body).input;
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          data: input.map((t: any, i: number) => ({ index: i, embedding: [t.length, 1, 2] })),
          usage: { total_tokens: 42 },
        }),
      text: () => Promise.resolve(''),
    });
  };
  const logs: string[] = [];
  const emb = createEmbedder(
    {
      embedding: { adapter: 'openai-compat', endpoint: 'http://mock:1', model: 'm' },
      index: { 'embed-batch': 2 },
    },
    { log: (m: string) => logs.push(m), fetchImpl },
  )!;
  const out = await emb.embed(['aaa', 'bbbb', 'ccccc']);
  assert.equal(out.length, 3);
  assert.deepEqual([...out[0]], [3, 1, 2]);
  assert.equal(calls.length, 2, 'batch of 2 -> 2 calls');
  assert.equal(calls[0].body.model, 'm');
  assert.ok(logs.some((l) => l.includes('dimension probed = 3')));
  assert.ok(logs.some((l) => l.includes('total_tokens=84')));
});

void test('openai-compat: Bearer token = config api-key > env > local-only token file', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-embed-token-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'token');
  writeFileSync(file, 'embed-token\nsecond-line-ignored\n');

  const saved: Record<string, string | undefined> = {};
  for (const name of ['NOP_LLM_TOKEN', 'OMLX_API_KEY', 'DS_LLM_API_KEY', 'NOP_LLM_TOKEN_FILE']) {
    saved[name] = process.env[name];
    Reflect.deleteProperty(process.env, name);
  }
  t.after(() => {
    for (const [name, v] of Object.entries(saved)) {
      if (v === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = v;
    }
  });
  process.env.NOP_LLM_TOKEN_FILE = file;

  const seen: { headers: Record<string, string | undefined> }[] = [];
  const fetchImpl = (
    url: string,
    init: { headers: Record<string, string | undefined>; body: string },
  ) => {
    seen.push({ headers: init.headers });
    const input = (JSON.parse(init.body) as { input: string[] }).input;
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          data: input.map((s: string, i: number) => ({ index: i, embedding: [s.length] })),
        }),
      text: () => Promise.resolve(''),
    });
  };
  const make = (embedding: Record<string, unknown>) =>
    createEmbedder(
      { embedding: { adapter: 'openai-compat', model: 'm', ...embedding }, index: {} },
      { log: () => {}, fetchImpl },
    )!;

  const lastHeaders = () => {
    const entry = seen.at(-1);
    assert.ok(entry, 'expected at least one embed call');
    return entry.headers;
  };

  await make({ endpoint: 'http://127.0.0.1:8091' }).embed(['aaa']);
  assert.equal(lastHeaders().authorization, 'Bearer embed-token', 'file fallback');

  await make({ endpoint: 'http://127.0.0.1:8091', 'api-key': 'cfg-key' }).embed(['bbb']);
  assert.equal(lastHeaders().authorization, 'Bearer cfg-key', 'config wins');

  await make({ endpoint: 'https://api.openai.com/v1' }).embed(['ccc']);
  assert.equal(
    lastHeaders().authorization,
    undefined,
    'the shared machine token never rides to a remote endpoint',
  );
  assert.equal(lastHeaders()['content-type'], 'application/json');
});

void test('openai-compat: endpoint errors retry then surface; poison item isolated per-item', async () => {
  let batchCalls = 0;
  const fetchImpl = (url: any, init: any) => {
    const input = JSON.parse(init.body).input;
    if (input.length > 1) {
      batchCalls += 1;
      return Promise.resolve({
        ok: false,
        status: 500,
        text: () => Promise.resolve('boom'),
        json: () => Promise.resolve({}),
      });
    }
    if (input[0] === 'POISON') {
      return Promise.resolve({
        ok: false,
        status: 500,
        text: () => Promise.resolve('bad item'),
        json: () => Promise.resolve({}),
      });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ data: [{ index: 0, embedding: [1, 2, 3] }], usage: null }),
      text: () => Promise.resolve(''),
    });
  };
  const logs: string[] = [];
  const emb = createEmbedder(
    {
      embedding: { adapter: 'openai-compat', endpoint: 'http://mock:1', model: 'm' },
      index: { 'embed-batch': 4 },
    },
    { log: (m: string) => logs.push(m), fetchImpl },
  )!;
  const out = await emb.embed(['good one', 'POISON', 'good two']);
  assert.equal(batchCalls, 3, 'batch retried MAX_RETRIES+1 times');
  assert.deepEqual([...out[0]], [1, 2, 3]);
  assert.equal(out[1], null, 'poison item isolated');
  assert.deepEqual([...out[2]], [1, 2, 3]);
  assert.ok(logs.some((l) => l.includes('isolating per item')));
  assert.ok(logs.some((l) => l.includes('poison item isolated at input 1')));
});

void test('openai-compat: content-level cache in store prevents repeat calls', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-embed-'));
  try {
    const store = openStore(path.join(dir, 'kb.sqlite'));
    let calls = 0;
    const fetchImpl = (url: any, init: any) => {
      calls += 1;
      const input = JSON.parse(init.body).input;
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            data: input.map((t: any, i: number) => ({ index: i, embedding: [t.length, 0] })),
            usage: null,
          }),
        text: () => Promise.resolve(''),
      });
    };
    const emb = createEmbedder(
      {
        embedding: { adapter: 'openai-compat', endpoint: 'http://mock:1', model: 'm' },
        index: { 'embed-batch': 8 },
      },
      { store, log: () => {}, fetchImpl },
    )!;
    const first = await emb.embed(['same text', 'other text']);
    assert.equal(calls, 1);
    // new embedder instance over the same store: full cache hit, zero calls
    const emb2 = createEmbedder(
      {
        embedding: { adapter: 'openai-compat', endpoint: 'http://mock:1', model: 'm' },
        index: { 'embed-batch': 8 },
      },
      { store, log: () => {}, fetchImpl },
    )!;
    const second = await emb2.embed(['same text', 'other text']);
    assert.equal(calls, 1, 'cache absorbed the re-run');
    assert.deepEqual([...second[0]], [...first[0]]);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('adapter none returns null (channel degrades); unknown adapter throws', () => {
  assert.equal(createEmbedder({ embedding: { adapter: 'none' } }), null);
  assert.throws(() => createEmbedder({ embedding: { adapter: 'wat' } }), EmbedError);
});
