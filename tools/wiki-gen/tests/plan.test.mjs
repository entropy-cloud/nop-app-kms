// tests/plan.test.mjs — PLAN/state generation, explicit shape confirmation,
// schema validity, byte-stable writes and coverage-gap propagation.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { scanCorpus, scanRepo } from '../lib/scan.mjs';
import { buildInitialState, buildPlan, writePlan } from '../lib/plan.mjs';
import { expectedCompileKey, readPlan, readWikiState, writeWikiState } from '../lib/state.mjs';
import { validatePlan, validateWikiState } from '../lib/schema.mjs';
import { parseYaml } from '../lib/yaml.mjs';

const corpusRoot = fileURLToPath(new URL('./fixtures/plan/corpus', import.meta.url));
const repoRoot = fileURLToPath(new URL('./fixtures/plan/repo', import.meta.url));

async function tempDir(t, prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('buildPlan refuses unless confirmation is literally true', async () => {
  const scan = await scanCorpus(corpusRoot);
  for (const confirmed of [undefined, false, 0, 'yes', null]) {
    assert.throws(() => buildPlan(scan, 'corpus', confirmed), /confirmed explicitly/);
  }
  assert.throws(() => buildPlan(scan, 'repo', true), /does not match requested shape/);
});

test('buildPlan produces a schema-valid PLAN with unique locked paths and gaps', async () => {
  const scan = await scanCorpus(corpusRoot);
  const plan = buildPlan(scan, 'corpus', true);
  assert.equal(validatePlan(plan).valid, true, JSON.stringify(validatePlan(plan).errors));

  assert.deepEqual(plan.pages.map((page) => page.path), ['pages/01-intro.md', 'pages/02-methods.md']);
  assert.equal(new Set(plan.pages.map((page) => page.path)).size, plan.pages.length);
  assert.equal(plan.pages[0].role, 'chapter');
  assert.equal(plan.pages[1].role, 'mechanism');
  assert.ok(plan.pages.every((page) => page.evidenceSurface === 'pdf-corpus'));
  assert.equal(plan.pageBudget, plan.pages.length);
  assert.match(plan.sourceKernel, /^[0-9a-f]{64}$/);
  assert.deepEqual(plan.coverageGaps.map((gap) => gap.path), ['chapters/03-appendix.md']);
  assert.equal(plan.coverageGaps[0].kind, 'skipped');

  const repoScan = await scanRepo(repoRoot);
  const repoPlan = buildPlan(repoScan, 'repo', true);
  assert.equal(validatePlan(repoPlan).valid, true);
  assert.ok(repoPlan.pages.every((page) => page.evidenceSurface === 'git-repo'));
  assert.ok(repoPlan.pages.every((page) => ['module', 'topic'].includes(page.role)));
});

test('writePlan is byte-stable and round-trips through the WI1 reader', async (t) => {
  const scan = await scanCorpus(corpusRoot);
  const plan = buildPlan(scan, 'corpus', true);
  const left = await tempDir(t, 'wg-plan-left-');
  const right = await tempDir(t, 'wg-plan-right-');
  await writePlan(left, plan);
  await writePlan(right, plan);
  const rawLeft = await readFile(path.join(left, 'PLAN.yaml'), 'utf8');
  const rawRight = await readFile(path.join(right, 'PLAN.yaml'), 'utf8');
  assert.equal(rawLeft, rawRight);
  assert.deepEqual(parseYaml(rawLeft), plan);
  assert.deepEqual(await readPlan(left), plan);
});

test('buildInitialState uses the derived compileKey and draft page records', async (t) => {
  const scan = await scanCorpus(corpusRoot);
  const plan = buildPlan(scan, 'corpus', true);
  const state = buildInitialState(scan, plan);
  assert.equal(validateWikiState(state).valid, true, JSON.stringify(validateWikiState(state).errors));
  assert.equal(state.sourceKernel, plan.sourceKernel);
  assert.equal(state.compileKey, expectedCompileKey(state.sourceKernel));
  assert.deepEqual(state.pages.map((page) => page.path), plan.pages.map((page) => page.path));
  assert.equal(state.pages[0].inputs[0], 'chapters/01-intro.md');
  assert.match(state.pages[0].fingerprints['chapters/01-intro.md'], /^[0-9a-f]{64}$/);
  assert.equal(state.pages[0].trust, 'draft');

  const dir = await tempDir(t, 'wg-plan-state-');
  await writeWikiState(dir, state);
  assert.deepEqual(await readWikiState(dir), state);
});
