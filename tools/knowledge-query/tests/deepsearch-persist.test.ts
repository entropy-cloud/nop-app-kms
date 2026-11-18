// tests/deepsearch-persist.test.ts — WI-DS5: the job DB journal, clarify interrupt/resume,
// and the restart-replay path. Completion conditions: kill -> restart -> resume adds ZERO
// new LLM calls; the journal distinguishes "never ran" from "in-flight-unknown"; a changed
// index snapshot refuses the replay.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JobManager } from '../src/deepsearch/jobs.ts';
import { JobGate } from '../src/deepsearch/concurrency.ts';
import { startLanggraphRun, preloadLanggraph } from '../src/deepsearch/graph.ts';
import { runDeepsearch } from '../src/deepsearch/engine.ts';
import { LlmError } from '../src/deepsearch/llm.ts';
import { JobDb, deriveIndexBuildId } from '../src/deepsearch/jobdb.ts';
import type { LlmError } from '../src/deepsearch/llm.ts';
import { fixtureStore, fixtureConfig, PLAN_JSON, GOOD_SYNTHESIS } from './deepsearch-helpers.ts';

function tmpDbPath(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-ds-persist-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return path.join(dir, 'deepsearch-jobs.sqlite');
}

const SCRIPT = {
  plan: JSON.stringify(PLAN_JSON),
  assess: JSON.stringify({
    action: 'more',
    covered: ['a1'],
    missing: ['a2'],
    next_queries: [{ aspect: 'a2', q: 'settlement clearing cycle' }],
  }),
  refine: JSON.stringify({ queries: [{ aspect: 'a2', q: 'settlement clearing cycle' }] }),
  synthesize: JSON.stringify(GOOD_SYNTHESIS),
};

// A counting LLM keyed off system prompts, honoring abort signals (cancellation-safe).
function countingLlm(
  telemetry: { calls: number },
  script: Partial<Record<string, string | ((n: number) => string)>>,
  fail?: (n: number, node: string) => Error | null,
) {
  const counts: Record<string, number> = {};
  const MARKERS: [string, string][] = [
    ['plan', 'decompose a research question'],
    ['assess', 'assess retrieval progress'],
    ['refine', 'rewrite retrieval queries'],
    ['synthesize', 'answer questions strictly from numbered evidence'],
  ];
  return {
    model: 'counting-mock',
    complete: (messages: { role: string; content: string }[], opts?: { signal?: AbortSignal }) => {
      const system = messages.find((m) => m.role === 'system')?.content || '';
      let node = 'synthesize';
      for (const [name, marker] of MARKERS) if (system.includes(marker)) node = name;
      const n = (counts[node] = (counts[node] || 0) + 1);
      telemetry.calls += 1;
      const failErr = fail?.(n, node);
      if (failErr) return Promise.reject(failErr);
      const spec = script[node];
      const text = typeof spec === 'function' ? spec(n) : (spec ?? '');
      if (opts?.signal?.aborted) {
        const e = new LlmError('aborted', 'aborted');
        return Promise.reject(e);
      }
      return Promise.resolve({ text, ms: 1, promptChars: 10, outputChars: text.length });
    },
  };
}

async function waitDone(manager: JobManager, id: string, { maxMs = 5000 } = {}): Promise<string> {
  const deadline = Date.now() + maxMs;
  for (;;) {
    const job = manager.get(id);
    if (job && ['done', 'error', 'cancelled', 'clarify'].includes(job.status)) return job.status;
    if (Date.now() > deadline) return job?.status ?? 'unknown';
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

await preloadLanggraph();

void test('journal: record then replay returns the logged response without calling', (t) => {
  const db = JobDb.open(tmpDbPath(t));
  db.appendLlmCall({
    jobId: 'j1',
    node: 'plan',
    round: 0,
    callIndex: 1,
    promptSha256: 'abc',
    model: null,
    status: 'ok',
    response: JSON.stringify(PLAN_JSON),
    error: null,
    startedAt: 1,
    endedAt: 2,
  });
  const hit = db.lookupLlmCall('j1', 'plan', 0, 1);
  assert.equal(hit?.status, 'ok');
  assert.deepEqual(JSON.parse(hit.response!), PLAN_JSON);
  assert.equal(db.lookupLlmCall('j1', 'plan', 0, 2), null, 'never-ran slots are absent');
  assert.equal(db.llmCallCount('j1'), 1);
  db.close();
});

void test('kill -> restart -> resume: the replay adds ZERO new LLM calls', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const dbPath = tmpDbPath(t);
  const telemetry = { calls: 0 };

  // run 1: a full run records its journal
  const db1 = JobDb.open(dbPath);
  const manager1 = new JobManager(
    new JobGate({ maxJobs: 2, onOverflow: 'reject', queueDepth: 8, retryAfterSeconds: 5 }),
    {
      runEngine: async (input, kernelDeps) => (await runDeepsearch(input, kernelDeps)).state,
      startLanggraphRun,
      buildDeps: () => ({ store, embedder: null, config, llm: countingLlm(telemetry, SCRIPT) }),
    },
    () => {},
    db1,
  );
  const admitted = await manager1.admit({ q: 'interchange fee' });
  if (!('job' in admitted)) throw new Error('expected admission, got 429');
  const { job } = admitted;
  assert.equal(await waitDone(manager1, job.id), 'done');
  const callsAfterRun1 = telemetry.calls;
  assert.ok(callsAfterRun1 >= 2, 'plan+synthesize ran');
  // simulate a kill mid-run: the row says running when the process died
  db1.saveJob({
    id: job.id,
    status: 'running',
    q: job.q,
    filter: job.filter,
    options: job.options,
    round: 1,
    indexBuildId: job.indexBuildId,
    events: [],
    result: null,
  });
  db1.close();

  // restart: a fresh manager over the same DB marks the dead run interrupted
  const db2 = JobDb.open(dbPath);
  const manager2 = new JobManager(
    new JobGate({ maxJobs: 2, onOverflow: 'reject', queueDepth: 8, retryAfterSeconds: 5 }),
    {
      runEngine: async (input, kernelDeps) => (await runDeepsearch(input, kernelDeps)).state,
      startLanggraphRun,
      buildDeps: () => ({ store, embedder: null, config, llm: countingLlm(telemetry, SCRIPT) }),
    },
    () => {},
    db2,
  );
  const interrupted = manager2.recoverFromDb();
  assert.equal(interrupted, 1);
  const out = manager2.resumeInterrupted(job.id);
  assert.equal(out.ok, true);
  assert.equal(await waitDone(manager2, job.id), 'done');
  assert.equal(
    telemetry.calls,
    callsAfterRun1,
    'the replay answers from the journal — zero new LLM calls',
  );
  const replayed = manager2.get(job.id)!;
  assert.equal(replayed.result?.answer, GOOD_SYNTHESIS.answer);
  db2.close();
});

void test('resume against a changed index snapshot is refused with an error state', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  const dbPath = tmpDbPath(t);
  const telemetry = { calls: 0 };
  const db1 = JobDb.open(dbPath);
  const gate = new JobGate({
    maxJobs: 2,
    onOverflow: 'reject',
    queueDepth: 8,
    retryAfterSeconds: 5,
  });
  const manager1 = new JobManager(
    gate,
    {
      runEngine: async (input, kernelDeps) => (await runDeepsearch(input, kernelDeps)).state,
      startLanggraphRun,
      buildDeps: () => ({ store, embedder: null, config, llm: countingLlm(telemetry, SCRIPT) }),
    },
    () => {},
    db1,
  );
  const admitted = await manager1.admit({ q: 'interchange fee' });
  if (!('job' in admitted)) throw new Error('expected admission, got 429');
  const { job } = admitted;
  await waitDone(manager1, job.id);
  const callsAfterRun1 = telemetry.calls;
  assert.ok(callsAfterRun1 >= 1);
  const buildId = job.indexBuildId;
  assert.ok(buildId);
  // the index is rebuilt (--force): last_build_ms moves, the snapshot id changes
  store.setMeta('last_build_ms', String(Date.now() + 5000));
  assert.notEqual(deriveIndexBuildId(store), buildId);
  db1.saveJob({
    id: job.id,
    status: 'running',
    q: job.q,
    filter: job.filter,
    options: job.options,
    round: 1,
    indexBuildId: buildId,
    events: [],
    result: null,
  });
  db1.close();

  const db2 = JobDb.open(dbPath);
  const manager2 = new JobManager(
    gate,
    {
      runEngine: async (input, kernelDeps) => (await runDeepsearch(input, kernelDeps)).state,
      startLanggraphRun,
      buildDeps: () => ({ store, embedder: null, config, llm: countingLlm(telemetry, SCRIPT) }),
    },
    () => {},
    db2,
  );
  manager2.recoverFromDb();
  const out = manager2.resumeInterrupted(job.id);
  assert.equal(out.ok, true);
  const status = await waitDone(manager2, job.id);
  assert.equal(status, 'error');
  assert.match(manager2.get(job.id)!.error ?? '', /index changed/);
  assert.equal(telemetry.calls, callsAfterRun1, 'the refused replay never called the model');
  db2.close();
});

void test('clarify: interrupt parks the job, resume continues the thread to done', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  config.deepsearch.engine = 'langgraph';
  const telemetry = { calls: 0 };
  const db = JobDb.open(tmpDbPath(t));
  const gate = new JobGate({
    maxJobs: 2,
    onOverflow: 'reject',
    queueDepth: 8,
    retryAfterSeconds: 5,
  });
  // the FIRST assess proposes clarify; after resume the SECOND assess proposes queries
  // that hit, so the run converges to enough instead of re-interrupting
  const CLARIFY_SCRIPT = {
    plan: JSON.stringify({
      aspects: [
        { id: 'a1', text: 'interchange fee assessment' },
        { id: 'a2', text: 'wallet lifecycle' },
      ],
      queries: [
        { aspect: 'a1', q: 'interchange fee assessment' },
        { aspect: 'a2', q: 'zzqqxx yywvvv' },
      ],
    }),
    assess: (n: number) =>
      JSON.stringify(
        n === 1
          ? {
              action: 'clarify',
              covered: ['a1'],
              missing: ['a2'],
              next_queries: [],
              clarify: { question: 'Which card organization do you mean?' },
            }
          : {
              action: 'more',
              covered: ['a1'],
              missing: ['a2'],
              next_queries: [{ aspect: 'a2', q: 'settlement clearing cycle' }],
            },
      ),
    refine: JSON.stringify({ queries: [{ aspect: 'a2', q: 'settlement clearing cycle' }] }),
    synthesize: JSON.stringify(GOOD_SYNTHESIS),
  };
  const manager = new JobManager(
    gate,
    {
      runEngine: async (input, kernelDeps) => (await runDeepsearch(input, kernelDeps)).state,
      startLanggraphRun,
      buildDeps: () => ({
        store,
        embedder: null,
        config,
        llm: countingLlm(telemetry, CLARIFY_SCRIPT),
      }),
    },
    () => {},
    db,
  );
  const admitted = await manager.admit({ q: 'interchange fee', options: { clarify: true } });
  if (!('job' in admitted)) throw new Error('expected admission, got 429');
  const { job } = admitted;
  const status = await waitDone(manager, job.id);
  assert.equal(status, 'clarify', 'the graph suspended inside clarify()');
  assert.ok(manager.get(job.id)!.events.some((e) => e.event === 'started'));
  const out = manager.resumeClarify(job.id, 'Globex interchange');
  assert.equal(out.ok, true);
  assert.equal(await waitDone(manager, job.id), 'done');
  const done = manager.get(job.id)!;
  const stats = done.result?.stats as { stopReason: string } | null;
  assert.equal(stats?.stopReason, 'enough');
  assert.ok(done.result?.answer);
  // resume on a finished job is refused
  const again = manager.resumeClarify(job.id, 'again');
  assert.equal(again.ok, false);
  db.close();
});

void test('in-flight-unknown: a remote timeout is journaled and never resent on replay', async (t) => {
  const store = fixtureStore(t);
  const config = await fixtureConfig();
  config.deepsearch.provider['allow-remote-endpoint'] = true;
  const dbPath = tmpDbPath(t);
  const telemetry = { calls: 0 };
  const timeoutError = new LlmError('timeout', 'llm call timed out after 5 ms');
  const db1 = JobDb.open(dbPath);
  const gate = new JobGate({
    maxJobs: 2,
    onOverflow: 'reject',
    queueDepth: 8,
    retryAfterSeconds: 5,
  });
  const manager1 = new JobManager(
    gate,
    {
      runEngine: async (input, kernelDeps) => (await runDeepsearch(input, kernelDeps)).state,
      startLanggraphRun,
      buildDeps: () => ({
        store,
        embedder: null,
        config,
        llm: countingLlm(telemetry, SCRIPT, () => timeoutError),
      }),
    },
    () => {},
    db1,
  );
  const admitted = await manager1.admit({ q: 'interchange fee' });
  if (!('job' in admitted)) throw new Error('expected admission, got 429');
  const { job } = admitted;
  assert.equal(await waitDone(manager1, job.id), 'error', 'the run fails on the timeout');
  const callsAfterFailure = telemetry.calls;
  assert.ok(db1.llmCallCount(job.id) >= 1, 'every attempt is journaled');
  assert.equal(db1.lookupLlmCall(job.id, 'plan', 0, 1)?.status, 'in-flight-unknown');
  db1.saveJob({
    id: job.id,
    status: 'running',
    q: job.q,
    filter: job.filter,
    options: job.options,
    round: 0,
    indexBuildId: job.indexBuildId,
    events: [],
    result: null,
  });
  db1.close();

  const db2 = JobDb.open(dbPath);
  const manager2 = new JobManager(
    gate,
    {
      runEngine: async (input, kernelDeps) => (await runDeepsearch(input, kernelDeps)).state,
      startLanggraphRun,
      buildDeps: () => ({ store, embedder: null, config, llm: countingLlm(telemetry, SCRIPT) }),
    },
    () => {},
    db2,
  );
  manager2.recoverFromDb();
  const out = manager2.resumeInterrupted(job.id);
  assert.equal(out.ok, true);
  assert.equal(await waitDone(manager2, job.id), 'done');
  // the ambiguous plan call is NOT resent (journal-unknown -> plan degrades); the only
  // new call is the synthesis, which the original run never reached
  assert.equal(telemetry.calls, callsAfterFailure + 1, 'only the synthesis is a new call');
  const stats2 = manager2.get(job.id)!.result?.stats as { stopReason: string } | null;
  assert.equal(stats2?.stopReason, 'enough', 'plan degrades, the run still answers');
  db2.close();
});
