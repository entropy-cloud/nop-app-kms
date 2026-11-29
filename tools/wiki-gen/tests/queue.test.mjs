// tests/queue.test.mjs — durable per-page run queue: ordering, duplicate submit,
// unsafe-key refusal, snapshot/restore, byte-stable writes and finish validation.
// All artifacts are synthetic; no network and no model call.

import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  QUEUE_CODES,
  createRunQueue,
  finishRun,
  nextPage,
  readRunQueue,
  runQueuePath,
  submitPage,
  writeRunQueue,
} from '../lib/queue.mjs';
import { readPlan, readWikiState } from '../lib/state.mjs';
import { runFinish } from '../lib/finish.mjs';

const fixture = fileURLToPath(new URL('./fixtures/generate/corpus', import.meta.url));

async function tempWiki(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'wg-queue-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const corpus = path.join(base, 'corpus');
  await cp(fixture, corpus, { recursive: true });
  const wiki = path.join(corpus, 'wiki', 'target-a');
  return {
    base,
    corpus,
    wiki,
    plan: await readPlan(wiki),
    state: await readWikiState(wiki),
    queueFile: runQueuePath(wiki),
  };
}

const queueBytes = (wiki) => readFile(runQueuePath(wiki), 'utf8');

test('createRunQueue writes ordered jobs with a baseline from wiki-state', async (t) => {
  const { wiki, plan, state, queueFile } = await tempWiki(t);
  const queue = await createRunQueue(wiki, plan, state, 'run-1');

  assert.deepEqual(queue.jobs.map((job) => job.path), plan.pages.map((page) => page.path));
  for (const job of queue.jobs) assert.deepEqual(job.attempts, []);
  assert.equal(queue.runId, 'run-1');
  assert.equal(queue.phase, 'generating');
  const alpha = queue.jobs[0];
  assert.equal(alpha.status, 'pending');
  assert.deepEqual(Object.keys(alpha), ['path', 'status', 'baseline', 'attempts']);
  assert.deepEqual(Object.keys(alpha.baseline), ['inputHash', 'pageVersion', 'completedRunId']);
  assert.equal(alpha.baseline.inputHash, plan.pages[0].fingerprint);
  assert.equal(alpha.baseline.pageVersion, 1);
  assert.equal(alpha.baseline.completedRunId, 'unknown');
  assert.deepEqual(await readRunQueue(wiki), queue);
  assert.ok((await queueBytes(wiki)).endsWith('\n'));
  assert.equal((await readdir(path.dirname(queueFile))).includes('.run.json.tmp'), false, 'no temp file survives an atomic write');
});

test('nextPage marks jobs active in plan order and reports completion once drained', async (t) => {
  const { wiki, plan, state } = await tempWiki(t);
  await createRunQueue(wiki, plan, state, 'run-1');

  const seen = [];
  for (const page of plan.pages) {
    const next = await nextPage(wiki);
    assert.equal(next.ok, true);
    assert.equal(next.status, 'active');
    assert.equal(next.job.path, page.path);
    seen.push(next.job.path);
    await submitPage(wiki, page.path, { ok: true });
  }
  assert.deepEqual(seen, plan.pages.map((page) => page.path));
  const done = await nextPage(wiki);
  assert.equal(done.status, 'complete');
  assert.equal(done.job, null);
});

test('duplicate submit is refused and leaves queue bytes unchanged', async (t) => {
  const { wiki, plan, state } = await tempWiki(t);
  await createRunQueue(wiki, plan, state, 'run-1');
  const next = await nextPage(wiki);
  const first = await submitPage(wiki, next.job.path, { ok: true });
  assert.equal(first.status, 'done');
  assert.equal(first.job.attempts.length, 1);

  const before = await queueBytes(wiki);
  const duplicate = await submitPage(wiki, next.job.path, { ok: true });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, QUEUE_CODES.duplicateSubmit);
  assert.equal(await queueBytes(wiki), before, 'duplicate submit is a read-only refusal');
});

test('submitPage and createRunQueue refuse unsafe keys without path escape', async (t) => {
  const { wiki, plan, state } = await tempWiki(t);
  await createRunQueue(wiki, plan, state, 'run-1');
  await nextPage(wiki);
  const before = await queueBytes(wiki);

  for (const unsafe of ['../evil.md', '/etc/passwd', 'pages/..\\evil.md', 'pages/', '', 'pages/alpha.md/../../evil.md']) {
    const refused = await submitPage(wiki, unsafe, { ok: true });
    assert.equal(refused.ok, false, `unsafe path accepted: ${unsafe}`);
    assert.equal(refused.code, QUEUE_CODES.unsafePath);
    assert.equal(await queueBytes(wiki), before, `unsafe path changed queue bytes: ${unsafe}`);
  }
  const unknown = await submitPage(wiki, 'pages/ghost.md', { ok: true });
  assert.equal(unknown.code, QUEUE_CODES.unknownPage);

  await assert.rejects(
    createRunQueue(wiki, { pages: [{ path: '../evil.md' }] }, { pages: [] }, 'run-x'),
    (error) => error.code === QUEUE_CODES.unsafePath,
  );
  assert.equal(await queueBytes(wiki), before, 'an unsafe create refusal cannot overwrite live progress');
});

test('queue state is byte-stable across rewrites and crash re-drives', async (t) => {
  const { wiki, plan, state } = await tempWiki(t);
  const queue = await createRunQueue(wiki, plan, state, 'run-1');

  const before = await queueBytes(wiki);
  await writeRunQueue(wiki, queue);
  assert.equal(await queueBytes(wiki), before, 'rewrite of the same state is byte-identical');

  const first = await nextPage(wiki);
  const active = await queueBytes(wiki);
  const reDrive = await nextPage(wiki);
  assert.equal(reDrive.job.path, first.job.path);
  assert.equal(await queueBytes(wiki), active, 're-driving an active job does not rewrite the queue');
  const reDriven = await readRunQueue(wiki);
  assert.equal(reDriven.jobs[0].status, 'active');
  assert.deepEqual(reDriven.jobs[0].attempts, [], 'no attempt is fabricated by a crash re-drive');
});

test('failed submit records an attempt and restores the draft and state record', async (t) => {
  const { wiki, corpus, plan, state } = await tempWiki(t);
  await createRunQueue(wiki, plan, state, 'run-1');
  await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });
  const draft = path.join(wiki, 'under_review', 'pages', 'alpha.md');
  const originalDraft = await readFile(draft, 'utf8');
  const originalState = await readFile(path.join(wiki, 'wiki-state.yaml'), 'utf8');

  const next = await nextPage(wiki);
  assert.equal(next.job.path, 'pages/alpha.md');
  await writeFile(draft, `${originalDraft}\nPARTIAL\n`, 'utf8');
  await writeFile(path.join(wiki, 'wiki-state.yaml'), `${originalState.replace('completedBy: tester', 'completedBy: partial')}\n`, 'utf8');

  const failed = await submitPage(wiki, 'pages/alpha.md', { ok: false, code: 'QT-TEST', reason: 'interrupt' });
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.job.attempts, [{ runId: 'run-1', ok: false, code: 'QT-TEST', reason: 'interrupt' }]);
  assert.equal(await readFile(draft, 'utf8'), originalDraft, 'draft restored from snapshot');
  assert.equal(await readFile(path.join(wiki, 'wiki-state.yaml'), 'utf8'), originalState, 'state restored from snapshot');
  assert.deepEqual(await readdir(path.join(wiki, 'meta', 'snapshots')), [], 'snapshot consumed on failure');
});

test('finishRun refuses pending/active/failed jobs and accepts a drained queue', async (t) => {
  const { wiki, plan, state } = await tempWiki(t);
  await createRunQueue(wiki, plan, state, 'run-1');

  const pending = await finishRun(wiki);
  assert.equal(pending.ok, false);
  assert.equal(pending.code, QUEUE_CODES.unfinished);
  assert.deepEqual(pending.unfinished.map((item) => item.status), ['pending', 'pending']);

  const active = await nextPage(wiki);
  const inFlight = await finishRun(wiki);
  assert.equal(inFlight.ok, false);
  assert.deepEqual(inFlight.unfinished, [
    { path: active.job.path, status: 'active' },
    { path: 'pages/beta.md', status: 'pending' },
  ]);

  await submitPage(wiki, active.job.path, { ok: true });
  const second = await nextPage(wiki);
  await submitPage(wiki, second.job.path, { ok: true });
  const finished = await finishRun(wiki);
  assert.equal(finished.ok, true);
  assert.equal(finished.queue.phase, 'complete');
  const before = await queueBytes(wiki);
  const again = await finishRun(wiki);
  assert.equal(again.ok, true);
  assert.equal(await queueBytes(wiki), before, 'finish is byte-stable and idempotent');
});

test('successful submit consumes its snapshot and records one deterministic attempt', async (t) => {
  const { wiki, plan, state } = await tempWiki(t);
  await createRunQueue(wiki, plan, state, 'run-1');
  const next = await nextPage(wiki);
  const snapshotDir = path.join(wiki, 'meta', 'snapshots');
  assert.equal((await readdir(snapshotDir)).length, 1);
  const done = await submitPage(wiki, next.job.path, { ok: true });
  assert.deepEqual(done.job.attempts, [{ runId: 'run-1', ok: true }]);
  assert.deepEqual(await readdir(snapshotDir), []);
});
