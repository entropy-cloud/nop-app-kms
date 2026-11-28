// tests/cli-plan.test.mjs — plan verb gating, byte-stable artifacts, schema
// validity and read-only behavior against the source root.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readPlan, readWikiState } from '../lib/state.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const corpusRoot = fileURLToPath(new URL('./fixtures/plan/corpus', import.meta.url));
const repoRoot = fileURLToPath(new URL('./fixtures/plan/repo', import.meta.url));

async function snapshot(dir) {
  const out = {};
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = `${current}/${entry.name}`;
      if (entry.isDirectory()) await walk(full);
      else out[full] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  await walk(dir);
  return out;
}

async function tempWiki(t, prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

test('cli: plan emits scan.json, PLAN.yaml and wiki-state.yaml for a corpus', async (t) => {
  const wiki = await tempWiki(t, 'wg-cli-plan-corpus-');
  const result = run(['plan', '--source', 'corpus', '--root', corpusRoot, '--wiki', wiki, '--confirm-shape']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^plan: corpus 2 pages; sourceKernel=[0-9a-f]{64}$/m);

  const plan = await readPlan(wiki);
  const state = await readWikiState(wiki);
  assert.deepEqual(plan.pages.map((page) => page.path), ['pages/01-intro.md', 'pages/02-methods.md']);
  assert.equal(plan.coverageGaps[0].path, 'chapters/03-appendix.md');
  assert.equal(state.compileKey.length, 64);
  assert.deepEqual(state.pages.map((page) => page.path), plan.pages.map((page) => page.path));
  const scanText = await readFile(path.join(wiki, 'scan.json'), 'utf8');
  assert.doesNotThrow(() => JSON.parse(scanText));
});

test('cli: plan artifacts are byte-stable across runs and roots', async (t) => {
  const left = await tempWiki(t, 'wg-cli-plan-left-');
  const right = await tempWiki(t, 'wg-cli-plan-right-');
  const common = ['plan', '--source', 'repo', '--root', repoRoot];
  assert.equal(run([...common, '--wiki', left, '--confirm-shape']).status, 0);
  assert.equal(run([...common, '--wiki', right, '--confirm-shape']).status, 0);
  for (const name of ['scan.json', 'PLAN.yaml', 'wiki-state.yaml']) {
    assert.equal(
      await readFile(path.join(left, name), 'utf8'),
      await readFile(path.join(right, name), 'utf8'),
      `${name} differs between runs`,
    );
  }
});

test('cli: plan refuses without confirmation or with a mismatched source', async (t) => {
  const wiki = await tempWiki(t, 'wg-cli-plan-refuse-');
  const noConfirm = run(['plan', '--source', 'corpus', '--root', corpusRoot, '--wiki', wiki]);
  assert.equal(noConfirm.status, 2);
  assert.match(noConfirm.stderr, /requires --confirm-shape/);

  const mismatch = run(['plan', '--source', 'repo', '--root', corpusRoot, '--wiki', wiki, '--confirm-shape']);
  assert.equal(mismatch.status, 2);
  assert.match(mismatch.stderr, /does not match detected shape/);

  const missingSource = run(['plan', '--root', corpusRoot, '--wiki', wiki, '--confirm-shape']);
  assert.equal(missingSource.status, 2);
  assert.match(missingSource.stderr, /missing --source/);
});

test('cli: plan never mutates the source root', async (t) => {
  const wiki = await tempWiki(t, 'wg-cli-plan-readonly-');
  for (const [source, root] of [['corpus', corpusRoot], ['repo', repoRoot]]) {
    const before = await snapshot(root);
    const result = run(['plan', '--source', source, '--root', root, '--wiki', wiki, '--confirm-shape']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(await snapshot(root), before, `source root mutated: ${root}`);
  }
});

test('cli: check and verify-evidence remain unchanged after adding plan', () => {
  const clean = run(['check', '--wiki', fileURLToPath(new URL('./fixtures/clean', import.meta.url))]);
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout.trim(), 'rework-queue: []');

  const evidence = run([
    'verify-evidence',
    '--wiki', fileURLToPath(new URL('./fixtures/evidence/corpus/wiki/clean', import.meta.url)),
    '--repo', fileURLToPath(new URL('./fixtures/evidence/repo', import.meta.url)),
  ]);
  assert.equal(evidence.status, 0);
  assert.match(evidence.stdout, /claim-intact pages\/gateway.md confirmed relocations=intact/);
});
