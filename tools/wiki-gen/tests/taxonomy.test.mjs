// tests/taxonomy.test.mjs — semantic planner: grouped chapters, relatedPages,
// per-page instructions, quickstart routing, stable locked paths, coverage gaps
// and the deterministic fallback.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readPlan } from '../lib/state.mjs';
import { validatePlan } from '../lib/schema.mjs';
import { buildPlan, buildTaxonomyPlan } from '../lib/plan.mjs';
import { loadSubdomains } from '../lib/taxonomy.mjs';
import { scanCorpus } from '../lib/scan.mjs';

const fixtureDir = fileURLToPath(new URL('./fixtures', import.meta.url));
const corpusRoot = path.join(fixtureDir, 'plan', 'corpus');
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));

async function tempDir(t, prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('loadSubdomains validates version, ids, chapters, instructions and relatedPages', async (t) => {
  const taxonomy = await loadSubdomains(path.join(fixtureDir, 'taxonomy', 'subdomains.yaml'));
  assert.equal(taxonomy.version, 1);
  assert.deepEqual(taxonomy.subdomains.map((item) => item.id), ['foundations']);
  const pages = taxonomy.subdomains[0].chapters[0].pages;
  assert.deepEqual(pages.map((item) => item.path), ['chapters/01-intro.md', 'chapters/02-methods.md']);
  assert.deepEqual(pages[0].relatedPages, ['pages/02-methods.md']);
  assert.match(pages[0].instructions, /source shape/);

  const bad = await tempDir(t, 'wg-taxonomy-bad-');
  async function refuses(text, pattern) {
    const file = path.join(bad, 'subdomains.yaml');
    await writeFile(file, text, 'utf8');
    await assert.rejects(() => loadSubdomains(file), pattern);
  }
  await refuses('version: 2\nsubdomains: []\n', /version must be 1/);
  await refuses('version: 1\nsubdomains:\n  - id: Bad_ID\n    title: T\n    chapters: []\n', /safe lowercase id/);
  await refuses('version: 1\nsubdomains:\n  - id: ok\n    title: T\n    chapters:\n      - title: C\n        pages:\n          - path: ../escape.md\n            title: P\n', /unsafe source path/);
  await refuses('version: 1\nsubdomains:\n  - id: ok\n    title: T\n    chapters:\n      - title: C\n        pages:\n          - path: p.md\n            title: P\n            relatedPages: [../escape.md]\n', /locked .md page path/);
});

test('buildTaxonomyPlan locks grouped chapters with titles, roles, surfaces and routing', async () => {
  const scan = await scanCorpus(corpusRoot);
  const taxonomy = await loadSubdomains(path.join(fixtureDir, 'taxonomy', 'subdomains.yaml'));
  const plan = buildTaxonomyPlan(scan, taxonomy, true);
  assert.equal(validatePlan(plan).valid, true, JSON.stringify(validatePlan(plan).errors));
  assert.deepEqual(plan.pages.map((page) => page.path), ['pages/01-intro.md', 'pages/02-methods.md']);
  assert.deepEqual(plan.pages.map((page) => page.title), ['Introduction to the corpus', 'Methods in practice']);
  assert.deepEqual(plan.pages.map((page) => page.role), ['chapter', 'mechanism']);
  assert.ok(plan.pages.every((page) => page.evidenceSurface === 'pdf-corpus'));
  assert.deepEqual(plan.pages[0].relatedPages, ['pages/02-methods.md']);
  assert.deepEqual(plan.pages[1].relatedPages, ['pages/01-intro.md']);
  assert.match(plan.pages[0].instructions, /source shape/);
  assert.deepEqual(plan.quickstart, { foundations: 'pages/01-intro.md' });
  assert.match(plan.taxonomyFingerprint, /^[0-9a-f]{64}$/);
  assert.match(plan.sourceKernel, /^[0-9a-f]{64}$/);
  assert.deepEqual(plan.coverageGaps.map((gap) => gap.path), ['chapters/03-appendix.md']);
});

test('regrouping chapters does not rename unrelated pages', async () => {
  const scan = await scanCorpus(corpusRoot);
  const first = await loadSubdomains(path.join(fixtureDir, 'taxonomy', 'subdomains.yaml'));
  const second = await loadSubdomains(path.join(fixtureDir, 'taxonomy', 'regrouped.yaml'));
  const left = buildTaxonomyPlan(scan, first, true);
  const right = buildTaxonomyPlan(scan, second, true);
  const leftPaths = Object.fromEntries(left.pages.map((page) => [page.input, page.path]));
  const rightPaths = Object.fromEntries(right.pages.map((page) => [page.input, page.path]));
  assert.deepEqual(rightPaths, leftPaths);
  assert.deepEqual([...right.pages.map((page) => page.path)].sort(), [...left.pages.map((page) => page.path)].sort());
  assert.deepEqual(right.quickstart, { 'methods-first': 'pages/02-methods.md' });
  assert.notEqual(right.sourceKernel, left.sourceKernel);
});

test('ungrouped scan entries are recorded as coverage gaps', async (t) => {
  const dir = await tempDir(t, 'wg-taxonomy-gaps-');
  const file = path.join(dir, 'subdomains.yaml');
  await writeFile(file, 'version: 1\nsubdomains:\n  - id: only-intro\n    title: Intro only\n    chapters:\n      - title: Intro\n        pages:\n          - path: chapters/01-intro.md\n            title: Intro\n', 'utf8');
  const taxonomy = await loadSubdomains(file);
  const plan = buildTaxonomyPlan(await scanCorpus(corpusRoot), taxonomy, true);
  assert.deepEqual(plan.pages.map((page) => page.path), ['pages/01-intro.md']);
  assert.deepEqual(plan.coverageGaps.map((gap) => gap.path), [
    'chapters/02-methods.md',
    'chapters/03-appendix.md',
  ]);
  assert.ok(plan.coverageGaps.some((gap) => /ungrouped/.test(gap.reason)));
});

test('buildTaxonomyPlan keeps buildPlan as the deterministic fallback', async () => {
  const scan = await scanCorpus(corpusRoot);
  const fallback = buildPlan(scan, 'corpus', true);
  assert.deepEqual(buildTaxonomyPlan(scan, null, true), fallback);
  assert.deepEqual(buildTaxonomyPlan(scan, { version: 1, subdomains: [] }, true), fallback);
  assert.throws(() => buildTaxonomyPlan(scan, null, false), /confirmed explicitly/);
});

test('cli: plan --taxonomy selects the semantic planner and writes the routing', async (t) => {
  const wiki = await tempDir(t, 'wg-cli-taxonomy-');
  const result = spawnSync(process.execPath, [
    cli, 'plan', '--source', 'corpus', '--root', corpusRoot, '--wiki', wiki,
    '--confirm-shape', '--taxonomy', path.join(fixtureDir, 'taxonomy', 'subdomains.yaml'),
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const plan = await readPlan(wiki);
  assert.deepEqual(plan.quickstart, { foundations: 'pages/01-intro.md' });
  assert.equal(plan.pages[0].title, 'Introduction to the corpus');

  const missing = spawnSync(process.execPath, [
    cli, 'plan', '--source', 'corpus', '--root', corpusRoot, '--wiki', wiki,
    '--confirm-shape', '--taxonomy', path.join(fixtureDir, 'taxonomy', 'nope.yaml'),
  ], { encoding: 'utf8' });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /ENOENT/);
});
