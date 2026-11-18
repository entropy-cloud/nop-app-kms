// tests/deepsearch-stream.test.ts — POST /v1/deepsearch/stream (improvement design §4,
// WI-S1): SSE event order, terminal done carries the full projection, disconnect cancels.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { JobManager } from '../src/deepsearch/jobs.ts';
import { runDeepsearch } from '../src/deepsearch/engine.ts';
import { startLanggraphRun } from '../src/deepsearch/graph.ts';
import { fixtureStore, fixtureConfig, PLAN_JSON, GOOD_SYNTHESIS } from './deepsearch-helpers.ts';

async function startStreamService(t: any) {
  const decisionsDir = mkdtempSync(path.join(tmpdir(), 'kqs-ds-stream-'));
  t.after(() => {
    rmSync(decisionsDir, { recursive: true, force: true });
  });
  const config = await fixtureConfig();
  const store = fixtureStore(t);
  const llm = {
    model: 'mock',
    timeoutMs: 60000,
    complete: (messages: { role: string; content: string }[]) => {
      const system = messages.find((m) => m.role === 'system')?.content || '';
      const text = system.includes('decompose a research question')
        ? JSON.stringify(PLAN_JSON)
        : JSON.stringify(GOOD_SYNTHESIS);
      return Promise.resolve({ text, ms: 1, promptChars: 10, outputChars: text.length });
    },
  };
  const state = new ServiceState({ config, root: '/tmp', log: () => {} });
  state.store = store;
  state.deepsearch.enabled = true;
  state.deepsearch.available = true;
  state.deepsearch.llm = llm;
  state.jobManager = new JobManager(state.deepsearchGate, {
    runEngine: async (input, kernelDeps) => (await runDeepsearch(input, kernelDeps)).state,
    startLanggraphRun,
    buildDeps: () => ({ store, embedder: null, config, llm }),
    decisionsDir,
    secrets: [],
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  const addr = server.address() as { port: number } | null;
  return { state, url: `http://127.0.0.1:${addr!.port}` };
}

// collect the raw SSE body of a stream request (resolves when the server closes)
async function sseBody(url: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = await fetch(`${url}/v1/deepsearch/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text };
}

void test('SSE stream: ordered events ending in done with the full projection', async (t) => {
  const { url } = await startStreamService(t);
  const { status, text } = await sseBody(url, { q: 'interchange fee' });
  assert.equal(status, 200);
  assert.match(text, /^event: status\ndata: /);
  const events = text
    .split('\n\n')
    .filter((b) => b.startsWith('event: '))
    .map((b) => b.split('\n')[0].slice('event: '.length));
  assert.equal(events[0], 'status');
  assert.equal(events[events.length - 1], 'done');
  assert.ok(events.includes('synthesis'), `expected synthesis event, got ${events.join(',')}`);
  // in-order protocol: no event repeats the terminal
  assert.equal(events.filter((e) => e === 'done').length, 1);
  // done data carries the projection (answer + citations)
  const doneBlock = text.split('event: done\ndata: ')[1]?.split('\n\n')[0] ?? '';
  const done = JSON.parse(doneBlock);
  assert.equal(done.status, 'done');
  assert.equal(typeof done.answer, 'string');
  assert.ok(Array.isArray(done.citations));
  // keep-alive comments may appear but never as events
  assert.ok(!text.includes('event: keep-alive'));
});

void test('SSE stream: rejected before stream start answers the unified error envelope', async (t) => {
  const { url, state } = await startStreamService(t);
  state.deepsearch.available = false;
  const res = await fetch(`${url}/v1/deepsearch/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'interchange fee' }),
  });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error.code, 'llm-unavailable');
});

void test('SSE stream: disconnect cancels the underlying job', async (t) => {
  const { url, state } = await startStreamService(t);
  // an engine that only ever notices the abort signal keeps the job running until the
  // disconnect cancels it (the real kernel honours the signal between nodes)
  state.jobManager = new JobManager(state.deepsearchGate, {
    runEngine: (_input: unknown, kernelDeps: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        kernelDeps.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { kind: 'aborted' }));
        });
      }),
    startLanggraphRun,
    buildDeps: () => ({
      store: state.store,
      embedder: null,
      config: state.config,
      llm: state.deepsearch.llm,
    }),
    decisionsDir: path.join(tmpdir(), 'kqs-ds-stream-cancel'),
    secrets: [],
  });
  const controller = new AbortController();
  const res = await fetch(`${url}/v1/deepsearch/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'interchange fee' }),
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const first = await reader.read();
  const head = first.value ? new TextDecoder().decode(first.value) : '';
  const jobId = /"id":\s*"([^"]+)"/.exec(head)?.[1] ?? '';
  assert.ok(jobId, 'status event carries the job id');
  // give the runner a beat to pick the job up, then hang up
  await new Promise((r) => setTimeout(r, 100));
  controller.abort();
  // the job must reach a terminal state (cancelled), not run forever
  let job: any = null;
  for (let i = 0; i < 100 && !job; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const j = state.jobManager.get(jobId);
    if (j && ['cancelled', 'done', 'error'].includes(j.status)) job = j;
  }
  assert.ok(job, 'job never reached a terminal state after disconnect');
  assert.equal(job.status, 'cancelled');
});
