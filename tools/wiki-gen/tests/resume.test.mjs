// tests/resume.test.mjs — per-page cache decisions and crash recovery for the
// durable queue: an interrupted run resumes only unfinished pages and converges
// byte-for-byte with a clean run. The four host-loop CLI verbs are exercised
// here too. All evidence is synthetic; no network and no live endpoint.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createRunQueue,
  finishRun,
  nextPage,
  readRunQueue,
  submitPage,
} from '../lib/queue.mjs';
import { readPlan, readWikiState } from '../lib/state.mjs';
import { runFinish } from '../lib/finish.mjs';
import { createDeterministicProvider } from '../lib/provider.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/generate/corpus', import.meta.url));

async function tempWiki(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'wg-resume-'));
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
  };
}

async function snapshot(dir) {
  const out = {};
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out[path.relative(dir, full)] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  await walk(dir);
  return out;
}

function countingProvider() {
  const inner = createDeterministicProvider();
  const calls = [];
  return {
    calls,
    provider: {
      id: 'counting',
      async provide(args) {
        calls.push(args?.page?.path ?? '(unknown)');
        return inner.provide(args);
      },
    },
  };
}

async function generatePage(wiki, corpus, provider, pagePath) {
  return runFinish({
    wikiDir: wiki,
    corpusRoot: corpus,
    provider,
    runId: 'run-1',
    completedBy: 'tester',
    pages: [pagePath],
  });
}

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

test('per-page cache skips an intact page and regenerates only the deleted one', async (t) => {
  const { wiki, corpus } = await tempWiki(t);
  const first = countingProvider();
  await runFinish({ wikiDir: wiki, corpusRoot: corpus, provider: first.provider, runId: 'run-1', completedBy: 'tester' });
  assert.deepEqual(first.calls, ['pages/alpha.md', 'pages/beta.md']);

  const alpha = path.join(wiki, 'under_review', 'pages', 'alpha.md');
  const alphaBefore = await readFile(alpha, 'utf8');
  await rm(path.join(wiki, 'under_review', 'pages', 'beta.md'));

  const second = countingProvider();
  const again = await runFinish({
    wikiDir: wiki,
    corpusRoot: corpus,
    provider: second.provider,
    runId: 'run-1',
    completedBy: 'tester',
  });
  assert.deepEqual(second.calls, ['pages/beta.md'], 'only the unfinished page reaches the provider');
  assert.deepEqual(again.cachedPages, ['pages/alpha.md']);
  assert.deepEqual(again.regeneratedPages, ['pages/beta.md']);
  assert.equal(again.cacheHit, false, 'a mixed run is not reported as a whole-set cache hit');
  assert.equal(await readFile(alpha, 'utf8'), alphaBefore, 'the intact draft was not rewritten');
});

test('crash after page 1 resumes only remaining pages and matches a clean run byte-for-byte', async (t) => {
  const clean = await tempWiki(t);
  const crash = await tempWiki(t);

  // Clean run: one page at a time through the same queue loop.
  const cleanProvider = countingProvider();
  await createRunQueue(clean.wiki, clean.plan, clean.state, 'run-1');
  for (;;) {
    const next = await nextPage(clean.wiki);
    if (!next.job) break;
    await generatePage(clean.wiki, clean.corpus, cleanProvider.provider, next.job.path);
    const submitted = await submitPage(clean.wiki, next.job.path, { ok: true });
    assert.equal(submitted.ok, true);
  }
  const cleanFinish = await finishRun(clean.wiki);
  assert.equal(cleanFinish.ok, true);
  assert.deepEqual(cleanProvider.calls, ['pages/alpha.md', 'pages/beta.md']);

  // Crash: complete page 1, activate page 2, then interrupt before submit.
  const crashProvider = countingProvider();
  await createRunQueue(crash.wiki, crash.plan, crash.state, 'run-1');
  const first = await nextPage(crash.wiki);
  assert.equal(first.job.path, 'pages/alpha.md');
  await generatePage(crash.wiki, crash.corpus, crashProvider.provider, first.job.path);
  await submitPage(crash.wiki, first.job.path, { ok: true });
  const inFlight = await nextPage(crash.wiki);
  assert.equal(inFlight.job.path, 'pages/beta.md');
  assert.equal((await readRunQueue(crash.wiki)).jobs[1].status, 'active');
  assert.deepEqual(crashProvider.calls, ['pages/alpha.md'], 'no page generated after the interruption');
  const callsAtCrash = crashProvider.calls.length;

  // Resume: re-drive the active job, generate only what is unfinished, finish.
  const resumed = [];
  for (;;) {
    const next = await nextPage(crash.wiki);
    if (!next.job) break;
    resumed.push(next.job.path);
    await generatePage(crash.wiki, crash.corpus, crashProvider.provider, next.job.path);
    await submitPage(crash.wiki, next.job.path, { ok: true });
  }
  const crashFinish = await finishRun(crash.wiki);
  assert.equal(crashFinish.ok, true);
  assert.deepEqual(resumed, ['pages/beta.md']);
  assert.deepEqual(crashProvider.calls, ['pages/alpha.md', 'pages/beta.md']);
  assert.equal(crashProvider.calls.length - callsAtCrash, 1, 'resume regenerated exactly one page');
  assert.deepEqual(await snapshot(crash.wiki), await snapshot(clean.wiki), 'final state equals a clean run');
});

test('cli: next-page, submit-page, resume and finish drive the queue loop', async (t) => {
  const { corpus, wiki } = await tempWiki(t);
  const next = run(['next-page', '--wiki', wiki, '--json']);
  assert.equal(next.status, 0, next.stderr);
  const nextEnvelope = JSON.parse(next.stdout);
  assert.equal(nextEnvelope.verb, 'next-page');
  assert.equal(nextEnvelope.job.path, 'pages/alpha.md');

  const generated = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus,
    '--page', 'pages/alpha.md', '--run-id', 'run-cli', '--json',
  ]);
  assert.equal(generated.status, 0, generated.stderr);
  assert.deepEqual(JSON.parse(generated.stdout).regenerated, ['pages/alpha.md']);

  const submitted = run(['submit-page', '--wiki', wiki, '--page', 'pages/alpha.md', '--ok', '--json']);
  assert.equal(submitted.status, 0, submitted.stderr);
  assert.equal(JSON.parse(submitted.stdout).status, 'done');

  const duplicate = run(['submit-page', '--wiki', wiki, '--page', 'pages/alpha.md', '--ok', '--json']);
  assert.equal(duplicate.status, 2);
  assert.equal(JSON.parse(duplicate.stdout).code, 'QT003');

  const resumed = run(['resume', '--wiki', wiki, '--corpus-root', corpus, '--json']);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(JSON.parse(resumed.stdout).regenerated, ['pages/beta.md']);

  const finished = run(['finish', '--wiki', wiki, '--json']);
  assert.equal(finished.status, 0, finished.stderr);
  assert.equal(JSON.parse(finished.stdout).phase, 'complete');
});

test('cli: an unfinished queue refuses finish and a failed page routes to workitems', async (t) => {
  const { corpus, wiki } = await tempWiki(t);
  const pending = run(['finish', '--wiki', wiki, '--json']);
  assert.equal(pending.status, 2);
  assert.equal(JSON.parse(pending.stdout).code, 'QT006');

  assert.equal(run(['next-page', '--wiki', wiki]).status, 0);
  assert.equal(run(['generate', '--wiki', wiki, '--corpus-root', corpus, '--page', 'pages/alpha.md']).status, 0);
  const failed = run([
    'submit-page', '--wiki', wiki, '--page', 'pages/alpha.md',
    '--fail', '--reason', 'injected interruption', '--json',
  ]);
  assert.equal(failed.status, 0, failed.stderr);
  assert.equal(JSON.parse(failed.stdout).status, 'failed');

  const queue = await readRunQueue(wiki);
  assert.equal(queue.jobs[0].status, 'failed');
  assert.deepEqual(queue.jobs[0].attempts[0], {
    runId: 'run-local', ok: false, code: 'submit-failed', reason: 'injected interruption',
  });
  const stillUnfinished = run(['finish', '--wiki', wiki, '--json']);
  assert.equal(stillUnfinished.status, 2);
  assert.equal(JSON.parse(stillUnfinished.stdout).code, 'QT006');
});
