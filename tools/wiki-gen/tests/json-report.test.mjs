// tests/json-report.test.mjs — stable JSON envelope, code arrays, status shape,
// and byte-identical default text output for check / verify-evidence /
// generate / publish plus the new review / status verbs.

import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { codesFor, jsonEnvelope } from '../lib/json-report.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures', import.meta.url));
const clean = path.join(fixtures, 'clean');
const defective = path.join(fixtures, 'defective');
const evidenceRoot = path.join(fixtures, 'evidence');
const evidenceWiki = path.join(evidenceRoot, 'corpus', 'wiki', 'target-a');
const reviewFixture = path.join(fixtures, 'review', 'corpus');

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

function parse(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

async function tempCorpus(t, fixture) {
  const base = await mkdtemp(path.join(tmpdir(), 'wg-json-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const corpus = path.join(base, 'corpus');
  await cp(fixture, corpus, { recursive: true });
  return corpus;
}

test('jsonEnvelope leads with verb/ok/exitCode and cannot be overridden', () => {
  const envelope = jsonEnvelope('check', { ok: false, exitCode: 2, verb: 'x', codes: ['WG001'] });
  assert.deepEqual(Object.keys(envelope).slice(0, 3), ['verb', 'ok', 'exitCode']);
  assert.deepEqual(envelope, { verb: 'check', ok: false, exitCode: 2, codes: ['WG001'] });
  assert.deepEqual(jsonEnvelope('status', {}), { verb: 'status', ok: true, exitCode: 0 });
  assert.deepEqual(jsonEnvelope('review', { ok: false }), { verb: 'review', ok: false, exitCode: 2 });
});

test('codesFor returns unique, sorted, string codes', () => {
  assert.deepEqual(codesFor([{ code: 'WG007' }, { code: 'WG001' }, { code: 'WG007' }, {}]), ['WG001', 'WG007']);
  assert.deepEqual(codesFor(null), []);
});

test('cli: check --json preserves stable WG code arrays and exit codes', () => {
  const good = parse(run(['check', '--wiki', clean, '--json']));
  assert.deepEqual(Object.keys(good).slice(0, 3), ['verb', 'ok', 'exitCode']);
  assert.equal(good.verb, 'check');
  assert.equal(good.ok, true);
  assert.equal(good.exitCode, 0);
  assert.deepEqual(good.codes, []);

  const bad = run(['check', '--wiki', defective, '--json']);
  assert.equal(bad.status, 2);
  const payload = JSON.parse(bad.stdout);
  assert.equal(payload.verb, 'check');
  assert.equal(payload.ok, false);
  assert.equal(payload.exitCode, 2);
  assert.deepEqual(payload.codes, ['WG001', 'WG002', 'WG003', 'WG004', 'WG005', 'WG006', 'WG007']);
  assert.ok(payload.findings.length > 0);
  assert.ok(payload.reworkQueue.length > 0);
});

test('cli: verify-evidence --json preserves EV codes and exit code', () => {
  const result = run(['verify-evidence', '--wiki', evidenceWiki, '--repo', path.join(evidenceRoot, 'repo'), '--json']);
  assert.equal(result.status, 2);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.verb, 'verify-evidence');
  assert.equal(payload.ok, false);
  assert.equal(payload.exitCode, 2);
  assert.ok(payload.codes.includes('EV002'));
  assert.ok(payload.codes.includes('EV004'));
  assert.deepEqual(payload.codes, [...payload.codes].sort());
  assert.ok(payload.results.length > 0);
});

test('cli: generate --json reports drafts, cache state and gate codes', async (t) => {
  const corpus = await tempCorpus(t, path.join(fixtures, 'generate', 'corpus'));
  const payload = parse(run(['generate', '--wiki', path.join(corpus, 'wiki', 'target-a'), '--json']));
  assert.equal(payload.verb, 'generate');
  assert.equal(payload.ok, true);
  assert.equal(payload.exitCode, 0);
  assert.equal(payload.drafts, 2);
  assert.equal(payload.cacheHit, false);
  assert.deepEqual(payload.codes, []);
  assert.deepEqual(payload.reworkQueue, []);
});

test('cli: publish --json reports reasons, published pages and merge deltas', async (t) => {
  const corpus = await tempCorpus(t, path.join(fixtures, 'publish', 'corpus'));
  const payload = parse(run(['publish', '--wiki', path.join(corpus, 'wiki', 'target-a'), '--library', 'target-a', '--json']));
  assert.equal(payload.verb, 'publish');
  assert.equal(payload.ok, true);
  assert.equal(payload.exitCode, 0);
  assert.deepEqual(payload.codes, []);
  assert.deepEqual(payload.published, ['pages/alpha.md']);
  assert.deepEqual(payload.merged, [{ page: 'pages/alpha.md', override: 'overrides/pages/alpha.md' }]);
});

test('cli: review --json reports ruling verdict, review codes and diff projection', async (t) => {
  const corpus = await tempCorpus(t, reviewFixture);
  const wiki = path.join(corpus, 'wiki', 'target-a');
  const payload = parse(run(['review', '--wiki', wiki, '--page', 'pages/alpha.md', '--json']));
  assert.equal(payload.verb, 'review');
  assert.equal(payload.ok, true);
  assert.equal(payload.exitCode, 0);
  assert.equal(payload.verdict, 'approved');
  assert.equal(payload.ruling.reviewer, 'human-reviewer');
  assert.deepEqual(payload.codes, []);
  assert.equal(payload.diff.ok, true);
  assert.equal(payload.diff.rel, 'decisions/pages-alpha-review.md');
  assert.equal(payload.diff.needsRuling.length, 1);

  const rejectedCorpus = await tempCorpus(t, reviewFixture);
  const rejected = run([
    'review', '--wiki', path.join(rejectedCorpus, 'wiki', 'target-a'), '--page', 'pages/alpha.md', '--json',
    '--ruling', path.join(fixtures, 'review', 'rulings', 'page-ruling-pages-alpha.yaml'),
  ]);
  assert.equal(rejected.status, 2);
  const refusal = JSON.parse(rejected.stdout);
  assert.equal(refusal.ok, false);
  assert.deepEqual(refusal.codes, ['RV004']);
});

test('cli: status --json projects version, trust, run and affected count', () => {
  const payload = parse(run(['status', '--wiki', path.join(reviewFixture, 'wiki', 'target-a'), '--json']));
  assert.equal(payload.verb, 'status');
  assert.equal(payload.ok, true);
  assert.equal(payload.exitCode, 0);
  assert.equal(payload.version, 1);
  assert.match(payload.sourceKernel, /^[0-9a-f]{64}$/);
  assert.match(payload.compileKey, /^[0-9a-f]{64}$/);
  assert.equal(payload.pages.length, 2);
  assert.deepEqual(Object.keys(payload.pages[0]), ['path', 'trust', 'version', 'run', 'completedBy']);
  assert.equal(payload.trust.draft, 2);
  assert.equal(payload.affectedCount, 0);
  assert.deepEqual(payload.affectedPages, []);
  assert.deepEqual(payload.run.completedRunIds, ['run-1']);
  assert.deepEqual(payload.run.publishRunIds, []);
});

test('cli: --json failures use the envelope instead of text usage', () => {
  const result = run(['status', '--wiki', '/definitely/missing/wiki', '--json']);
  assert.equal(result.status, 2);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.verb, 'status');
  assert.equal(payload.ok, false);
  assert.equal(payload.exitCode, 2);
  assert.ok(payload.error);
});

test('cli: default text output stays byte-identical when --json is absent', async (t) => {
  assert.equal(run(['check', '--wiki', clean]).stdout, 'rework-queue: []\n');
  assert.equal(run(['check', '--wiki', defective]).status, 2);

  const evidence = run(['verify-evidence', '--wiki', evidenceWiki, '--repo', path.join(evidenceRoot, 'repo')]);
  assert.equal(evidence.status, 2);
  assert.match(evidence.stdout, /^\[verified\]/m);
  assert.doesNotMatch(evidence.stdout, /^\{/);

  const genCorpus = await tempCorpus(t, path.join(fixtures, 'generate', 'corpus'));
  const generated = run(['generate', '--wiki', path.join(genCorpus, 'wiki', 'target-a')]);
  assert.equal(generated.status, 0);
  const generatedLines = generated.stdout.split('\n');
  assert.equal(generatedLines[0], 'generate: 2 drafts in under_review/; cache=miss');
  assert.match(generatedLines[1], /^\[evidence\] claim-[0-9a-f]{16} pages\/alpha\.md verified$/);
  assert.match(generatedLines[2], /^\[evidence\] claim-[0-9a-f]{16} pages\/beta\.md verified$/);
  assert.equal(generatedLines[3], 'rework-queue: []');

  const pubCorpus = await tempCorpus(t, path.join(fixtures, 'publish', 'corpus'));
  const published = run(['publish', '--wiki', path.join(pubCorpus, 'wiki', 'target-a'), '--library', 'target-a']);
  assert.equal(published.status, 0);
  assert.equal(published.stdout, 'published: ["pages/alpha.md"]\n'
    + 'merged: [{"page":"pages/alpha.md","override":"overrides/pages/alpha.md"}]\n'
    + 'publish: 1 page(s) for library target-a\n');

  const statusText = run(['status', '--wiki', path.join(reviewFixture, 'wiki', 'target-a')]);
  assert.match(statusText.stdout, /^status: version=1 compileKey=/);
  assert.doesNotMatch(statusText.stdout, /^\{/);
});
