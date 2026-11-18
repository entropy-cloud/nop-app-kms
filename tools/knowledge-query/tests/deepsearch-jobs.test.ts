// tests/deepsearch-jobs.test.ts — WI-DS4: the three completion assertions from the
// roadmap (5 concurrent on max-jobs:2 -> 2 pass + 3x429 with Retry-After; a cancelled job
// makes no further LLM calls; peak in-flight LLM <= max-llm-calls), plus queue mode,
// the event ring, idempotent cancel and the sync-endpoint slot gate.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ServiceState, startHttpServer, parseDeepsearchRequest } from '../src/http.ts';
import { JobManager } from '../src/deepsearch/jobs.ts';
import { runDeepsearch } from '../src/deepsearch/engine.ts';
import { startLanggraphRun } from '../src/deepsearch/graph.ts';
import type { LlmClient } from '../src/deepsearch/llm.ts';
import { PLAN_JSON, GOOD_SYNTHESIS, fixtureStore, fixtureConfig } from './deepsearch-helpers.ts';

function buildFixtureDir(t: any) {
  return fixtureStore(t); // store only; the HTTP layer never reads analyzed/ for deepsearch
}

// A slow node-aware LLM that counts calls and tracks the concurrency peak.
function slowLlm(
  delayMs: number,
  telemetry: { calls: number; inFlight: number; peak: number },
): LlmClient {
  return {
    model: 'slow-mock',
    timeoutMs: 60000,
    complete: (messages, opts) => {
      telemetry.calls += 1;
      telemetry.inFlight += 1;
      telemetry.peak = Math.max(telemetry.peak, telemetry.inFlight);
      const system = messages.find((m) => m.role === 'system')?.content || '';
      const text = system.includes('decompose a research question')
        ? JSON.stringify(PLAN_JSON)
        : JSON.stringify(GOOD_SYNTHESIS);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          telemetry.inFlight -= 1;
          resolve({ text, ms: delayMs, promptChars: 10, outputChars: text.length });
        }, delayMs);
        // the real client rejects on abort; a mock that sleeps through cancellation
        // makes cancel semantics untestable
        opts?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            telemetry.inFlight -= 1;
            reject(Object.assign(new Error('llm call aborted'), { kind: 'aborted' }));
          },
          { once: true },
        );
      });
    },
  };
}

async function startService(
  t: any,
  { concurrency = {}, llm }: { concurrency?: Record<string, unknown>; llm: LlmClient },
) {
  const config = await fixtureConfig();
  Object.assign(config.deepsearch.concurrency, concurrency);
  const store = buildFixtureDir(t);
  const state = new ServiceState({ config, root: '/tmp', log: () => {} });
  state.store = store;
  state.deepsearch.available = true;
  state.deepsearch.reason = null;
  state.deepsearch.llm = llm;
  // the test bypasses ServiceState.open (no probe), so wire the manager directly
  state.jobManager = new JobManager(state.deepsearchGate, {
    runEngine: async (input, kernelDeps) => (await runDeepsearch(input, kernelDeps)).state,
    startLanggraphRun,
    buildDeps: () => ({
      store,
      embedder: null,
      config,
      llm,
      llmGate: {
        acquire: (opts) => state.llmSemaphore.acquire(opts),
        release: () => {
          state.llmSemaphore.release();
        },
      },
    }),
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  const addr = server.address() as { port: number } | null;
  return { state, url: `http://127.0.0.1:${addr!.port}` };
}

const post = async (url: string, payload: any) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
};

void test('parseDeepsearchRequest: whitelist keeps the surface tight', () => {
  assert.equal(parseDeepsearchRequest({ q: 'x' }).question, 'x');
  assert.throws(() => parseDeepsearchRequest({}));
  assert.throws(() => parseDeepsearchRequest({ q: 'x', options: { nope: 1 } }));
});

void test('5 concurrent jobs on max-jobs:2 (reject) -> 2 accepted + 3x429 with Retry-After', async (t) => {
  const telemetry = { calls: 0, inFlight: 0, peak: 0 };
  const { url } = await startService(t, {
    concurrency: { 'max-jobs': 2, 'on-overflow': 'reject', 'max-llm-calls': 4 },
    llm: slowLlm(120, telemetry),
  });
  const results = await Promise.all(
    Array.from({ length: 5 }, () => post(`${url}/deepsearch/jobs`, { q: 'interchange fee' })),
  );
  const accepted = results.filter((r) => r.status === 202);
  const rejected = results.filter((r) => r.status === 429);
  assert.equal(accepted.length, 2, 'two slots, two acceptances');
  assert.equal(rejected.length, 3, 'the rest are rejected, never queued');
  for (const r of rejected) {
    assert.equal(r.headers.get('retry-after'), '5', '429 carries Retry-After');
    assert.equal(r.body.error, 'deepsearch slot overflow');
  }
  // let the two accepted jobs finish
  const ids = accepted.map((r) => r.body.id as string);
  for (const id of ids) {
    for (let i = 0; i < 100; i++) {
      const r = await fetch(`${url}/deepsearch/jobs/${id}`);
      const body = await r.json();
      if (body.status === 'done' || body.status === 'error') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  assert.ok(telemetry.calls >= 2, 'accepted jobs actually ran');
});

void test('queue mode parks overflow up to queue-depth, then 429s', async (t) => {
  const telemetry = { calls: 0, inFlight: 0, peak: 0 };
  const { url } = await startService(t, {
    concurrency: { 'max-jobs': 1, 'on-overflow': 'queue', 'queue-depth': 2, 'max-llm-calls': 4 },
    llm: slowLlm(60, telemetry),
  });
  const results = await Promise.all(
    Array.from({ length: 4 }, () => post(`${url}/deepsearch/jobs`, { q: 'interchange fee' })),
  );
  const accepted = results.filter((r) => r.status === 202);
  const rejected = results.filter((r) => r.status === 429);
  assert.equal(accepted.length, 3, '1 running + 2 queued');
  assert.equal(rejected.length, 1, 'the queue-depth overflow is a 429');
  const ids = accepted.map((r) => r.body.id as string);
  for (const id of ids) {
    for (let i = 0; i < 200; i++) {
      const r = await fetch(`${url}/deepsearch/jobs/${id}`);
      const body = await r.json();
      if (body.status === 'done' || body.status === 'error') break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }
  assert.ok(telemetry.calls >= 3);
});

void test('DELETE cancels a running job and the LLM call count stops growing', async (t) => {
  const telemetry = { calls: 0, inFlight: 0, peak: 0 };
  const { url } = await startService(t, {
    concurrency: { 'max-jobs': 2, 'max-llm-calls': 4 },
    llm: slowLlm(500, telemetry),
  });
  const created = await post(`${url}/deepsearch/jobs`, { q: 'interchange fee' });
  assert.equal(created.status, 202);
  const id = created.body.id as string;
  // wait until the first LLM call is in flight, then cancel
  await new Promise((resolve) => setTimeout(resolve, 120));
  const cancelled = await fetch(`${url}/deepsearch/jobs/${id}`, { method: 'DELETE' });
  assert.equal(cancelled.status, 200);
  const callsAtCancel = telemetry.calls;
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.ok(
    telemetry.calls <= callsAtCancel + 1,
    `calls stop after cancel (${callsAtCancel} -> ${telemetry.calls})`,
  );
  const final = await (await fetch(`${url}/deepsearch/jobs/${id}`)).json();
  assert.equal(final.status, 'cancelled');
  const events = final.events.map((e: any) => e.event);
  assert.ok(events.includes('cancelled'), 'cancelled event emitted');
  // idempotent: cancelling again is a 200 with the terminal status
  const again = await fetch(`${url}/deepsearch/jobs/${id}`, { method: 'DELETE' });
  assert.equal(again.status, 200);
});

void test('global LLM semaphore keeps peak in-flight <= max-llm-calls across jobs', async (t) => {
  const telemetry = { calls: 0, inFlight: 0, peak: 0 };
  const { url, state } = await startService(t, {
    concurrency: { 'max-jobs': 4, 'max-llm-calls': 2 },
    llm: slowLlm(80, telemetry),
  });
  const created = await Promise.all(
    Array.from({ length: 4 }, () => post(`${url}/deepsearch/jobs`, { q: 'interchange fee' })),
  );
  assert.ok(created.every((r) => r.status === 202));
  for (let i = 0; i < 200; i++) {
    const stats = state.jobManager!.stats;
    if (stats.jobsRunning === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.ok(telemetry.peak <= 2, `peak in-flight LLM ${telemetry.peak} must be <= max-llm-calls 2`);
  assert.ok(state.llmSemaphore.pending === 0, 'no stranded waiters after completion');
});

void test('job lifecycle: queued -> running -> done with the design event vocabulary', async (t) => {
  const telemetry = { calls: 0, inFlight: 0, peak: 0 };
  const { url } = await startService(t, {
    concurrency: { 'max-jobs': 2, 'max-llm-calls': 4 },
    llm: slowLlm(20, telemetry),
  });
  const created = await post(`${url}/deepsearch/jobs`, { q: 'interchange fee' });
  const id = created.body.id as string;
  assert.equal(created.body.status, 'queued');
  let final: any = null;
  for (let i = 0; i < 200; i++) {
    final = await (await fetch(`${url}/deepsearch/jobs/${id}`)).json();
    if (final.status === 'done') break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(final.status, 'done');
  assert.equal(final.result.stats.stopReason, 'enough');
  assert.ok(final.result.answer);
  const names = final.events.map((e: any) => e.event);
  assert.equal(names[0], 'started');
  // G2/SSE contract: the authoritative terminal is `settled` (fired after the result
  // projection lands); the kernel's own `done` remains a progress event in the ring
  assert.equal(names.at(-1), 'settled');
  assert.ok(names.includes('done'));
  assert.ok(names.includes('queries'));
  assert.ok(names.includes('evidence'));
  assert.ok(names.includes('answer'));
  // the dedicated events endpoint mirrors the ring
  const events = await (await fetch(`${url}/deepsearch/jobs/${id}/events`)).json();
  assert.equal(events.count, final.events.length);
  assert.deepEqual(events.events.at(-1).event, 'settled');
});

void test('resume: unknown job 404, non-clarify job 409 (WI-DS5 owns the real resume)', async (t) => {
  const telemetry = { calls: 0, inFlight: 0, peak: 0 };
  const { url } = await startService(t, { llm: slowLlm(5, telemetry) });
  const resume = await fetch(`${url}/deepsearch/jobs/nope/resume`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(resume.status, 404);
  const missing = await fetch(`${url}/deepsearch/jobs/nope`);
  assert.equal(missing.status, 404);
  const created = await post(`${url}/deepsearch/jobs`, { q: 'interchange fee' });
  const id = created.body.id as string;
  // let the job reach a terminal status first: a non-clarify resume is a 409
  for (let i = 0; i < 200; i++) {
    const r = await (await fetch(`${url}/deepsearch/jobs/${id}`)).json();
    if (r.status === 'done' || r.status === 'error') break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const resume2 = await fetch(`${url}/deepsearch/jobs/${id}/resume`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clarification: 'x' }),
  });
  assert.equal(resume2.status, 409);
});

void test('sync POST /deepsearch also passes the slot gate (429 when full)', async (t) => {
  const telemetry = { calls: 0, inFlight: 0, peak: 0 };
  const { url } = await startService(t, {
    concurrency: { 'max-jobs': 1, 'on-overflow': 'reject', 'max-llm-calls': 4 },
    llm: slowLlm(300, telemetry),
  });
  const job = await post(`${url}/deepsearch/jobs`, { q: 'interchange fee' });
  assert.equal(job.status, 202, 'the job occupies the single slot');
  await new Promise((resolve) => setTimeout(resolve, 60));
  const sync = await post(`${url}/deepsearch`, { q: 'interchange fee' });
  assert.equal(sync.status, 429);
  assert.equal(sync.headers.get('retry-after'), '5');
});
