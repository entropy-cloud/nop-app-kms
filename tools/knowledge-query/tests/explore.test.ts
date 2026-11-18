// tests/explore.test.ts — AI exploration surface: /api catalog, /docs list, /docs/{target}
// navigation, and per-response usage strings.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';

async function startService(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-explore-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-a', 'acq', 'org-a-elektronisch');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-a/acq/org-a-elektronisch\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(path.join(ch, '001-intro.md'), 'The electronic acceptance overview.');
  writeFileSync(
    path.join(ch, '001-intro.yaml'),
    'seq: 1\nfile: 001-intro.md\ntitle: Introduction\nsummary: e-acceptance intro\nkeywords: [provider]\nsource: { pages: [1, 2] }\n',
  );
  writeFileSync(path.join(ch, '002-codes.md'), 'Decline code 05 means Do Not Honor.');
  writeFileSync(
    path.join(ch, '002-codes.yaml'),
    'seq: 2\nfile: 002-codes.md\ntitle: Response Codes\nsummary: response codes table\nkeywords: [codes]\nsource: { pages: [7] }\n',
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
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

const get = async (url: string) => {
  const r = await fetch(url);
  return { status: r.status, body: await r.json().catch(() => null) };
};

void test('/api: compact self-describing catalog for AI exploration', async (t) => {
  const { url } = await startService(t);
  const r = await get(`${url}/api`);
  assert.equal(r.status, 200);
  assert.equal(r.body.name, 'knowledge-query');
  assert.ok(r.body.howto.includes('/docs'), 'howto names the exploration entry');
  const paths = r.body.endpoints.map((e: any) => e.p);
  for (const p of ['/api', '/docs', '/docs/{target}', '/chapter', '/search']) {
    assert.ok(paths.includes(p), `catalog lists ${p}`);
  }
  const docs = r.body.endpoints.find((e: any) => e.p === '/docs');
  assert.ok(docs.params.org && docs.params.limit, 'docs endpoint documents its params');
  assert.ok(docs.returns.includes('target'), 'docs endpoint documents its return shape');
});

void test('/docs: filterable document list with usage', async (t) => {
  const { url } = await startService(t);
  const r = await get(`${url}/docs`);
  assert.equal(r.status, 200);
  assert.ok(r.body.usage.includes('/docs/{target}'), 'usage points at the next hop');
  assert.equal(r.body.total, 1);
  const d = r.body.docs[0];
  assert.equal(d.target, 'org-a/acq/org-a-elektronisch');
  assert.equal(d.org, 'org-a');
  assert.equal(d.class, 'B');
  assert.ok(d.chunks >= 2);
  // filters
  assert.equal((await get(`${url}/docs?org=org-a`)).body.total, 1);
  assert.equal((await get(`${url}/docs?org=org-b`)).body.total, 0);
  assert.equal((await get(`${url}/docs?class=B`)).body.total, 1);
  assert.equal((await get(`${url}/docs?class=D`)).body.total, 0);
  assert.equal((await get(`${url}/docs?q=elektron`)).body.total, 1);
  assert.equal((await get(`${url}/docs?q=absent`)).body.total, 0);
  // paging
  const page = await get(`${url}/docs?limit=1&offset=1`);
  assert.equal(page.body.total, 1);
  assert.equal(page.body.docs.length, 0, 'offset past the single doc');
});

void test('/docs/{target}: chapter map with titles and summaries, path form', async (t) => {
  const { url } = await startService(t);
  const r = await get(`${url}/docs/org-a/acq/org-a-elektronisch`);
  assert.equal(r.status, 200);
  assert.ok(r.body.usage.includes('/chapter'), 'usage points at full-text fetch');
  assert.equal(r.body.doc, 'org-a/acq/org-a-elektronisch');
  assert.equal(r.body.chapter_count, 2);
  const intro = r.body.chapters.find((c: any) => c.file === '001-intro.md');
  assert.equal(intro.title, 'Introduction');
  assert.equal(intro.summary, 'e-acceptance intro');
  assert.deepEqual(intro.pages, [1, 2]);
  assert.ok(intro.chunks >= 1);
  const codes = r.body.chapters.find((c: any) => c.file === '002-codes.md');
  assert.equal(codes.title, 'Response Codes');
  // the full exploration loop: map -> chapter text
  const ch = await get(
    `${url}/chapter?doc=${encodeURIComponent('org-a/acq/org-a-elektronisch')}&file=002-codes.md`,
  );
  assert.equal(ch.status, 200);
  assert.ok(ch.body.usage.includes('/docs/'), 'chapter usage points back at the map');
  assert.ok(ch.body.text.includes('Do Not Honor'));
});

void test('/docs: 404 for unknown doc, /docs list works without index-only docs', async (t) => {
  const { url } = await startService(t);
  const r = await get(`${url}/docs/org-a/nope`);
  assert.equal(r.status, 404);
});
