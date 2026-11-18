// tests/deepsearch-http.test.ts — deepsearch endpoint surface (WI-DS1): the availability
// gate (404 while disabled / boot-unreachable), request validation (400), job-mode 501,
// and a live sequential run against a fixture index with a mocked LLM client.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { scriptedLlm, PLAN_JSON, GOOD_SYNTHESIS } from './deepsearch-helpers.ts';
import { preloadLanggraph } from '../src/deepsearch/graph.ts';

function buildFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-ds-http-'));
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
    'The interchange fee is assessed per transaction on the acquirer side.',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Interchange Fee Assessment\nsummary: per transaction\nkeywords: [interchange]\nsource: { pages: [4] }\n',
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
  return { root, cfgPath };
}

async function startService(
  t: any,
  root: string,
  cfgPath: string,
  { buildIndex = true }: { buildIndex?: boolean } = {},
) {
  if (buildIndex) await indexMain(['--root', root, '--config', cfgPath, '--json']);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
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
  return { state, url: `http://127.0.0.1:${addr!.port}` };
}

const postJson = async (url: string, payload: any) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const call = async (url: string, method: string) => {
  const r = await fetch(url, { method });
  return { status: r.status, body: await r.json().catch(() => null) };
};

// A mock LLM whose synthesis always cites the first evidence entry with a verbatim quote.
const MOCK_LLM_ANSWER = {
  answer: 'The interchange fee is assessed per transaction [1].',
  citations: [
    {
      n: 1,
      claim: 'assessed per transaction',
      quote: 'assessed per transaction on the acquirer side',
    },
  ],
};

await preloadLanggraph(); // WI-E2: the engine is a lazily-loaded optional dep

void test('deepsearch disabled (default): every deepsearch route is a 404 with reason', async (t) => {
  const { root, cfgPath } = buildFixture(t);
  const { url, state } = await startService(t, root, cfgPath);
  assert.equal(state.deepsearch.enabled, false);
  const synced = await postJson(`${url}/deepsearch`, { q: 'interchange fee' });
  assert.equal(synced.status, 404);
  assert.equal(synced.body.reason, 'disabled');
  for (const [method, p] of [
    ['GET', '/deepsearch/jobs/job-1'],
    ['DELETE', '/deepsearch/jobs/job-1'],
    ['POST', '/deepsearch/jobs'],
  ] as const) {
    const r = await call(`${url}${p}`, method);
    assert.equal(r.status, 404, `${method} ${p} must be 404 while disabled`);
  }
});

void test('deepsearch health block: enabled/engine/model/key_present/remote_allowed/reason', async (t) => {
  const { root, cfgPath } = buildFixture(t);
  const { url } = await startService(t, root, cfgPath);
  const r = await fetch(`${url}/health`);
  const body = await r.json();
  assert.equal(body.deepsearch.enabled, false);
  assert.equal(body.deepsearch.key_present, false);
  assert.equal(body.deepsearch.remote_allowed, false);
  assert.equal(body.deepsearch.reason, 'disabled');
  assert.ok(!JSON.stringify(body).includes('sekret'), 'no key material ever');
});

void test('enabled but boot probe fails -> 404 with llm-unavailable@boot reason', async (t) => {
  const { root } = buildFixture(t);
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'deepsearch:',
      '  enabled: true',
      '  provider:',
      '    base-url: http://127.0.0.1:9', // discard port: connection refused, offline-safe
      '    model: mock-model',
      '    timeout-ms: 2000',
    ].join('\n'),
  );
  const { url, state } = await startService(t, root, cfgPath);
  assert.equal(state.deepsearch.enabled, true);
  assert.equal(state.deepsearch.available, false);
  assert.match(state.deepsearch.reason!, /llm-unavailable@boot/);
  const r = await postJson(`${url}/deepsearch`, { q: 'interchange fee' });
  assert.equal(r.status, 404);
  assert.match(r.body.reason, /llm-unavailable@boot/);
});

void test('enabled + available: POST /deepsearch runs the configured engine end to end', async (t) => {
  const { root, cfgPath } = buildFixture(t);
  const { url, state } = await startService(t, root, cfgPath);
  state.deepsearch.available = true;
  state.deepsearch.reason = null;
  state.deepsearch.llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    assess: JSON.stringify({
      action: 'more',
      covered: ['a1'],
      missing: ['a2'],
      next_queries: [{ aspect: 'a2', q: 'interchange fee transaction' }],
    }),
    refine: JSON.stringify({ queries: [{ aspect: 'a2', q: 'interchange fee transaction' }] }),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const r = await postJson(`${url}/deepsearch`, { q: 'interchange fee' });
  assert.equal(r.status, 200);
  assert.equal(
    r.body.deepsearch.engine,
    state.config.deepsearch.engine,
    'the configured engine is the one that ran',
  );
  assert.equal(r.body.answer, GOOD_SYNTHESIS.answer);
  assert.equal(r.body.stats.stopReason, 'enough');
  assert.equal(r.body.unsupported.length, 0);
  assert.ok(Array.isArray(r.body.evidence) && r.body.evidence.length >= 1);
  assert.equal(r.body.evidence[0].doc, 'mc/fee-doc');
});

void test('request validation: empty q / bad filter / clarify on sync / unknown option', async (t) => {
  const { root, cfgPath } = buildFixture(t);
  const { url, state } = await startService(t, root, cfgPath);
  state.deepsearch.available = true;
  state.deepsearch.reason = null;
  state.deepsearch.llm = {
    model: 'mock',
    timeoutMs: 60000,
    complete: () =>
      Promise.resolve({
        text: JSON.stringify(MOCK_LLM_ANSWER),
        ms: 1,
        promptChars: 1,
        outputChars: 1,
      }),
  };
  assert.equal((await postJson(`${url}/deepsearch`, {})).status, 400);
  assert.equal((await postJson(`${url}/deepsearch`, { q: 'x', filter: 'org=mc' })).status, 400);
  const clarify = await postJson(`${url}/deepsearch`, { q: 'x', options: { clarify: true } });
  assert.equal(clarify.status, 400);
  assert.match(clarify.body.error, /job mode/);
  assert.equal((await postJson(`${url}/deepsearch`, { q: 'x', options: { vibe: 1 } })).status, 400);
});

void test('job mode admits through the gate (202 queued); done-job resume is a 409', async (t) => {
  const { root, cfgPath } = buildFixture(t);
  const { url, state } = await startService(t, root, cfgPath);
  state.deepsearch.available = true;
  state.deepsearch.reason = null;
  state.deepsearch.llm = scriptedLlm({
    plan: JSON.stringify(PLAN_JSON),
    assess: JSON.stringify({
      action: 'more',
      covered: ['a1'],
      missing: ['a2'],
      next_queries: [{ aspect: 'a2', q: 'interchange fee transaction' }],
    }),
    refine: JSON.stringify({ queries: [{ aspect: 'a2', q: 'interchange fee transaction' }] }),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  });
  const r = await postJson(`${url}/deepsearch/jobs`, { q: 'interchange fee' });
  assert.equal(r.status, 202);
  assert.equal(r.body.status, 'queued');
  // a done job's resume is a 409 (only clarify-parked or interrupted jobs accept it)
  for (let i = 0; i < 200; i++) {
    const poll = await (await fetch(`${url}/deepsearch/jobs/${r.body.id}`)).json();
    if (poll.status === 'done' || poll.status === 'error') break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const resume = await fetch(`${url}/deepsearch/jobs/${r.body.id}/resume`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clarification: 'x' }),
  });
  assert.equal(resume.status, 409);
});

void test('available but index missing -> 503', async (t) => {
  const { root, cfgPath } = buildFixture(t);
  const { url, state } = await startService(t, root, cfgPath, { buildIndex: false });
  state.deepsearch.available = true;
  state.deepsearch.reason = null;
  const r = await postJson(`${url}/deepsearch`, { q: 'x' });
  assert.equal(r.status, 503);
});
