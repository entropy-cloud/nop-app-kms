// tests/docnav.test.ts — breadcrumb/doc-structure navigation increment: /doc-structure
// (sidecar listing + index coverage + S5 gate) and the `chapter` filter field.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { search } from '../src/search.ts';
import { loadConfig } from '../src/config.ts';

async function startService(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-docnav-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'mc', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: mc/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'The interchange fee table lists rates per program tier.',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    [
      'seq: 1',
      'file: 001-fee.md',
      'title: Interchange Fee Table',
      'summary: fee rates per program',
      'keywords: [interchange, fee]',
      'source: { pages: [4, 5] }',
      'images:',
      '  - { ref: images/assets/img-001.png, action: converted, converted: { kind: html-table, target: x } }',
    ].join('\n'),
  );
  writeFileSync(path.join(ch, '002-codes.md'), 'Response code 05 means Do Not Honor.');
  writeFileSync(
    path.join(ch, '002-codes.yaml'),
    'seq: 2\nfile: 002-codes.md\ntitle: Response Codes\nsummary: decline codes\nkeywords: [codes]\nsource: { pages: [9] }\n',
  );
  // a half-built doc for the S5 gate
  const half = path.join(root, 'mc', 'half');
  mkdirSync(path.join(half, 'split', 'chapters'), { recursive: true });
  writeFileSync(
    path.join(half, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: mc/half\nstages:\n  S5-fidelity-review:\n    status: pending\n',
  );
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  const config = await loadConfig({ userConfig: cfgPath });
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  const addr = server.address() as { port: number } | null;
  return { state, url: `http://127.0.0.1:${addr!.port}`, config, root };
}

const get = async (url: string) => {
  const r = await fetch(url);
  return { status: r.status, body: await r.json().catch(() => null) };
};

void test('/doc-structure: sidecar listing with index coverage and converted-image counts', async (t) => {
  const { url } = await startService(t);
  const r = await get(`${url}/doc-structure?doc=${encodeURIComponent('mc/fee-doc')}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.doc, 'mc/fee-doc');
  assert.equal(r.body.class, 'B');
  assert.equal(r.body.indexed, true);
  assert.equal(r.body.chapter_count, 2);
  const fee = r.body.chapters.find((c: any) => c.file === '001-fee.md');
  assert.equal(fee.title, 'Interchange Fee Table');
  assert.deepEqual(fee.pages, [4, 5]);
  assert.deepEqual(fee.keywords, ['interchange', 'fee']);
  assert.equal(fee.converted_images, 1);
  assert.ok(fee.chunks >= 1, 'per-chapter chunk count from the store');
  const codes = r.body.chapters.find((c: any) => c.file === '002-codes.md');
  assert.equal(codes.converted_images, 0);
});

void test('/doc-structure: S5 gate 404 and missing-param 400', async (t) => {
  const { url } = await startService(t);
  assert.equal((await get(`${url}/doc-structure?doc=mc/half`)).status, 404, 'pending doc gated');
  assert.equal((await get(`${url}/doc-structure?doc=mc/absent`)).status, 404);
  assert.equal((await get(`${url}/doc-structure`)).status, 400);
});

void test('chapter filter field: exact scoping in both directions', async (t) => {
  const { url, config, state } = await startService(t);
  const hit = await get(`${url}/search?q=interchange&chapter=001-fee.md`);
  assert.equal(hit.status, 200);
  assert.ok(hit.body.results.length >= 1);
  for (const h of hit.body.results) assert.equal(h.chapter_file, '001-fee.md');
  const miss = await get(`${url}/search?q=interchange&chapter=002-codes.md`);
  assert.equal(miss.body.total, 0, 'chapter filter excludes other chapters');
  const r = await search(state.store, null, config, {
    q: 'response code',
    filter: {
      operator: 'AND',
      conditions: [
        { field: 'doc', operator: '=', value: 'mc/fee-doc' },
        { field: 'chapter', operator: '=', value: '002-codes.md' },
      ],
    },
  });
  assert.ok(r.results.length >= 1);
  assert.equal(r.results[0].chapter_file, '002-codes.md');
  // a traversal-looking value is just a parameterized comparison: no rows, no error
  const evil = await search(state.store, null, config, {
    q: 'interchange',
    filter: { field: 'chapter', operator: '=', value: '../../etc/passwd' },
  });
  assert.equal(evil.total, 0);
});

void test('an unindexed S5-done doc reports indexed=false with null coverage', async (t) => {
  const { root, state } = await startService(t);
  // add a second S5-done doc AFTER indexing; /doc-structure reads the corpus live
  const doc2 = path.join(root, 'mc', 'late-doc');
  const ch2 = path.join(doc2, 'split', 'chapters');
  mkdirSync(ch2, { recursive: true });
  writeFileSync(
    path.join(doc2, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: mc/late-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(ch2, '001-a.md'), 'late body');
  writeFileSync(
    path.join(ch2, '001-a.yaml'),
    'seq: 1\nfile: 001-a.md\ntitle: Late\nsummary: late summary\nkeywords: []\nsource: { pages: [1] }\n',
  );
  const { createRequestHandler } = await import('../src/http.ts');
  const { createServer } = await import('node:http');
  const requestHandler = createRequestHandler(state);
  const server = createServer((req, res) => {
    void requestHandler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const addr = server.address() as { port: number } | null;
  const port = addr!.port;
  const r = await fetch(`http://127.0.0.1:${port}/doc-structure?doc=mc/late-doc`).then((x) =>
    x.json(),
  );
  assert.equal(r.indexed, false, 'doc not in the index');
  assert.equal(r.chapter_count, 1);
  assert.equal(r.chapters[0].chunks, null, 'coverage null when unindexed');
  assert.equal(r.chapters[0].summary, 'late summary');
});
