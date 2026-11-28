// tests/scan.test.mjs — deterministic corpus/repo scanning, shape declaration,
// escaping-path refusal and coverage-gap capture.

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  detectShape,
  scanCorpus,
  scanRepo,
  serializeScan,
} from '../lib/scan.mjs';

const corpusRoot = fileURLToPath(new URL('./fixtures/plan/corpus', import.meta.url));
const repoRoot = fileURLToPath(new URL('./fixtures/plan/repo', import.meta.url));

async function tempRoot(t, prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('detectShape returns the declared shape and refuses unknown declarations', async (t) => {
  const corpus = await detectShape(corpusRoot);
  assert.equal(corpus.shape, 'corpus');
  assert.equal(corpus.declaredShape, 'corpus');
  assert.equal(corpus.sourceKind, 'pdf-corpus');

  const repo = await detectShape(repoRoot);
  assert.equal(repo.shape, 'repo');
  assert.equal(repo.declaredShape, 'repo');
  assert.equal(repo.sourceKind, 'git-repo');

  const bad = await tempRoot(t, 'wg-shape-bad-');
  await writeFile(path.join(bad, 'wiki-shape.yaml'), 'shape: mystery\n');
  await assert.rejects(() => detectShape(bad), /unsupported declared shape/);
});

test('scanCorpus is byte-stable, sorted and carries the declared coverage gap', async () => {
  const first = await scanCorpus(corpusRoot);
  const second = await scanCorpus(corpusRoot);
  assert.equal(serializeScan(first), serializeScan(second));
  assert.equal(first.shape, 'corpus');
  assert.deepEqual(first.evidenceSurfaces, ['pdf-corpus']);

  const paths = first.entries.map((entry) => entry.path);
  assert.deepEqual(paths, ['chapters/01-intro.md', 'chapters/02-methods.md']);
  assert.deepEqual(paths, paths.slice().sort());

  assert.equal(first.entries[0].role, 'chapter');
  assert.equal(first.entries[1].role, 'mechanism');
  assert.equal(first.entries[0].evidenceSurface, 'pdf-corpus');
  assert.match(first.entries[0].fingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(first.gaps, [{
    kind: 'skipped',
    path: 'chapters/03-appendix.md',
    reason: 'appendix excluded from the synthetic plan fixture',
  }]);
});

test('scanRepo inventories files with deterministic textual fan-in counts', async () => {
  const first = await scanRepo(repoRoot);
  const second = await scanRepo(repoRoot);
  assert.equal(serializeScan(first), serializeScan(second));
  assert.equal(first.shape, 'repo');
  assert.deepEqual(first.evidenceSurfaces, ['git-repo']);

  const paths = first.entries.map((entry) => entry.path);
  assert.deepEqual(paths, ['docs/guide.md', 'src/config.ts', 'src/engine.mjs']);
  const byPath = new Map(first.entries.map((entry) => [entry.path, entry]));
  assert.equal(byPath.get('docs/guide.md').role, 'topic');
  assert.equal(byPath.get('src/config.ts').role, 'module');
  assert.equal(byPath.get('src/config.ts').fanIn, 1);
  assert.equal(byPath.get('src/engine.mjs').fanIn, 1);
  assert.equal(byPath.get('docs/guide.md').fanIn, 0);
  assert.equal(first.gaps.length, 0);
});

test('scanCorpus refuses escaping chapter paths and unsupported roots', async (t) => {
  const escaping = await tempRoot(t, 'wg-scan-escape-');
  await writeFile(path.join(escaping, 'wiki-shape.yaml'), 'shape: corpus\n');
  await writeFile(path.join(escaping, 'chapter-list.yaml'), '- path: ../secret.md\n');
  await assert.rejects(() => scanCorpus(escaping), /escapes root|traversal/);

  await assert.rejects(() => scanCorpus(path.join(escaping, 'missing')), /unsupported root/);
  await assert.rejects(() => scanCorpus(path.join(escaping, 'wiki-shape.yaml')), /not a directory/);
  await assert.rejects(() => scanCorpus('/abs/../outside'), /'\.\.' segment/);
});

test('scanCorpus records truncated inputs as coverage gaps', async (t) => {
  const dir = await tempRoot(t, 'wg-scan-truncate-');
  await mkdir(path.join(dir, 'chapters'));
  await writeFile(path.join(dir, 'wiki-shape.yaml'), 'shape: corpus\n');
  await writeFile(path.join(dir, 'chapter-list.yaml'), '- path: chapters/big.md\n');
  await writeFile(path.join(dir, 'chapters', 'big.md'), `x\n`.repeat(40000));
  const scan = await scanCorpus(dir);
  assert.equal(scan.entries.length, 1);
  assert.equal(scan.gaps.length, 1);
  assert.equal(scan.gaps[0].kind, 'truncated');
  assert.equal(scan.gaps[0].path, 'chapters/big.md');
});
