// tests/rerank-llm.test.ts — WI-R1 `llm` rerank adapter: listwise reorder, silent
// fallback, and the deterministic-by-construction deepsearch path.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { llmListwiseRerank } from '../src/rerank-llm.ts';
import { search } from '../src/search.ts';
import { loadConfig } from '../src/config.ts';
import { openStore } from '../src/store.ts';
import { main as indexMain } from '../index.ts';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

function items(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    fusion: 1 - i / 10,
    title: `item ${i + 1}`,
    text: `body ${i + 1}`,
    summary: '',
    keywords: [],
    rerank: 0,
  }));
}

void test('llmListwiseRerank applies the parsed order to the top pool', async () => {
  const its = items(5);
  const llm = {
    complete: () =>
      Promise.resolve({ text: '{"order":[4,2,0,1,3]}', ms: 1, promptChars: 1, outputChars: 20 }),
  };
  const ok = await llmListwiseRerank('q', its, llm, () => {});
  assert.equal(ok, true);
  assert.deepEqual(
    its.slice(0, 5).map((x) => x.id),
    [5, 3, 1, 2, 4],
  );
});

void test('invalid LLM output leaves the order untouched and reports failure', async () => {
  const its = items(4);
  const llm = {
    complete: () =>
      Promise.resolve({ text: '{"order":[0,0,9]}', ms: 1, promptChars: 1, outputChars: 18 }),
  };
  const ok = await llmListwiseRerank('q', its, llm, () => {});
  assert.equal(ok, false);
  assert.deepEqual(
    its.map((x) => x.id),
    [1, 2, 3, 4],
  );
});

void test('a hung LLM call falls back within the 2s budget', async () => {
  const its = items(3);
  const llm = { complete: () => new Promise(() => {}) };
  const t0 = Date.now();
  const ok = await llmListwiseRerank('q', its, llm, () => {});
  assert.equal(ok, false);
  assert.ok(Date.now() - t0 < 3000, 'fallback must respect the 2s budget');
});

void test('success path clears the 2s budget timer (no leaked handle)', async () => {
  let active = 0;
  let budgetMs = 0;
  const setTimeoutImpl = (_fn: () => void, ms: number) => {
    active += 1;
    budgetMs = ms;
    return 'timer-handle';
  };
  const clearTimeoutImpl = (handle: any) => {
    assert.equal(handle, 'timer-handle');
    active -= 1;
  };
  const its = items(5);
  const llm = {
    complete: () =>
      Promise.resolve({ text: '{"order":[4,2,0,1,3]}', ms: 1, promptChars: 1, outputChars: 20 }),
  };
  const ok = await llmListwiseRerank('q', its, llm, () => {}, {
    setTimeoutImpl,
    clearTimeoutImpl,
  });
  assert.equal(ok, true);
  assert.equal(budgetMs, 2000, 'the race budget is unchanged');
  assert.equal(active, 0, 'success clears the timer');
  assert.deepEqual(
    its.slice(0, 5).map((x) => x.id),
    [5, 3, 1, 2, 4],
  );
});

void test('timeout path aborts the underlying call and clears the budget timer', async () => {
  let active = 0;
  let fire: () => void = () => {};
  let budgetMs = 0;
  const setTimeoutImpl = (fn: () => void, ms: number) => {
    active += 1;
    budgetMs = ms;
    fire = fn;
    return 'timer-handle';
  };
  const clearTimeoutImpl = (handle: any) => {
    assert.equal(handle, 'timer-handle');
    active -= 1;
  };
  let observedSignal: AbortSignal | null = null;
  const llm = {
    complete: (_messages: unknown, opts: { signal?: AbortSignal }) => {
      observedSignal = opts.signal ?? null;
      return new Promise(() => {}); // never settles by itself
    },
  };
  const logs: string[] = [];
  const pending = llmListwiseRerank('q', items(3), llm, (m: string) => logs.push(m), {
    setTimeoutImpl,
    clearTimeoutImpl,
  });
  assert.equal(budgetMs, 2000, 'the race budget is unchanged');
  fire(); // budget expiry
  assert.equal(await pending, false);
  assert.equal(active, 0, 'timeout clears the timer');
  assert.ok(observedSignal, 'the call received the abort signal');
  const sig = observedSignal as AbortSignal | null;
  assert.ok(sig, 'the call received the abort signal');
  assert.equal(sig!.aborted, true, 'the underlying call was aborted promptly');
  assert.ok(logs.some((m) => m.includes('rerank budget')));
});

void test('adapter llm end to end: rerankMode surfaces llm / llm-fallback, default stays composite', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-rerank-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-a', 'core-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-a/core-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(
    path.join(ch, '001-sync.md'),
    'The sync window table lists escalation rates per program tier and region for the consumer and the provider side.',
  );
  writeFileSync(
    path.join(ch, '001-sync.yaml'),
    'seq: 1\nfile: 001-sync.md\ntitle: Sync Window Table\nsummary: fee rates per program\nkeywords: [sync, fee]\nsource: { pages: [4] }\n',
  );
  writeFileSync(
    path.join(ch, '002-fallback.md'),
    'Sync fallback processing applies when the primary sync session-a route is unavailable for the consumer response.',
  );
  writeFileSync(
    path.join(ch, '002-fallback.yaml'),
    'seq: 2\nfile: 002-fallback.md\ntitle: Fallback Processing\nsummary: stand-in rules\nkeywords: [fallback]\nsource: { pages: [9] }\n',
  );
  const idxRoot = path.join(root, 'index-data');
  const cfgFor = async (adapter: string) => {
    const cfgPath = path.join(root, `config-${adapter}.yaml`);
    writeFileSync(
      cfgPath,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${idxRoot}`,
        'embedding:',
        '  adapter: none',
        'search:',
        '  rerank:',
        `    adapter: ${adapter}`,
      ].join('\n'),
    );
    return loadConfig({ userConfig: cfgPath });
  };
  const base = await cfgFor('none');
  assert.equal(
    await indexMain(['--root', root, '--config', path.join(root, 'config-none.yaml'), '--json']),
    0,
  );
  const store = openStore(path.join(idxRoot, 'kb.sqlite'));
  t.after(() => {
    store.close();
  });

  const q = 'sync window table';
  const rOff = (await search(store, null, base, { q })) as any;
  assert.equal(rOff.rerankMode, 'composite');

  const cfgLlm = await cfgFor('llm');
  const ordered = {
    complete: () =>
      Promise.resolve({ text: '{"order":[1,0]}', ms: 1, promptChars: 1, outputChars: 14 }),
  };
  const rLlm = (await search(store, null, cfgLlm, { q }, { llm: ordered })) as any;
  assert.equal(rLlm.rerankMode, 'llm');

  const hung = { complete: () => new Promise(() => {}) };
  const rFb = (await search(store, null, cfgLlm, { q }, { llm: hung })) as any;
  assert.equal(rFb.rerankMode, 'llm-fallback');
  // fallback order identical to the deterministic composite
  assert.deepEqual(
    rFb.results.map((r: any) => r.id),
    rOff.results.map((r: any) => r.id),
  );
});
