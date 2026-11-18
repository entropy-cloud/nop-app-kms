// tests/cli.test.ts — CLI entrypoints exercised as real subprocesses: --help works,
// index --json walks a corpus fixture (WI-2 fills the pipeline), bad config fails fast.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const pexec = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');

const run = (script: string, args: string[], opts: any = {}) =>
  pexec(process.execPath, [path.join(PKG, script), ...args], opts) as Promise<any>;

void test('index.ts --help prints usage and exits 0', async () => {
  const { stdout, code } = await captureStatus(() => run('index.ts', ['--help']));
  assert.equal(code, 0);
  assert.match(stdout, /Usage:/);
  assert.match(stdout, /--corpus/);
});

void test('server.ts --help prints usage and exits 0', async () => {
  const { stdout, code } = await captureStatus(() => run('server.ts', ['--help']));
  assert.equal(code, 0);
  assert.match(stdout, /serve/);
});

void test('server.ts without subcommand prints usage and exits 1', async () => {
  const { stdout, code } = await captureStatus(() => run('server.ts', []));
  assert.equal(code, 1);
  assert.match(stdout, /serve/);
});

void test('index.ts --json indexes a corpus fixture end to end', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-cli-'));
  try {
    const doc = path.join(root, 'org', 'doc-a');
    const ch = path.join(doc, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(
      path.join(doc, 'state.yaml'),
      "pipeline: analyzed-pipeline-v1\ntarget: org/doc-a\nstages:\n  S5-fidelity-review:\n    status: done\n    at: '2026-10-15T00:00:00Z'\n",
    );
    writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: C\n');
    writeFileSync(
      path.join(ch, '001-intro.md'),
      'interchange fee table follows\n\nsecond paragraph with response codes\n',
    );
    writeFileSync(
      path.join(ch, '001-intro.yaml'),
      'seq: 1\nfile: 001-intro.md\ntitle: Introduction\nsummary: intro summary\nkeywords: [intro]\nsource: { pages: [1, 1] }\n',
    );
    const cfg = path.join(root, 'config.yaml');
    // hermetic: text-only index (adapter none) so the fixture never depends on a live
    // embeddings endpoint; the embedding path is covered by embed/backfill tests.
    writeFileSync(
      cfg,
      `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\n`,
    );
    const { stdout } = await run('index.ts', ['--root', root, '--config', cfg, '--json']);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.docsWalked, 1);
    assert.equal(parsed.docsIndexed, 1);
    assert.equal(parsed.docsUnchanged, 0);
    assert.equal(parsed.indexComplete, true);
    assert.ok(parsed.chunks.inserted >= 1);
    // rerun: doc-level fingerprint unchanged -> skipped, zero cost (idempotence evidence)
    const { stdout: out2 } = await run('index.ts', ['--root', root, '--config', cfg, '--json']);
    const p2 = JSON.parse(out2);
    assert.equal(p2.docsUnchanged, 1, 'second run skips the unchanged doc');
    assert.equal(p2.chunks.inserted, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('index.ts fails fast on a config missing required fields', async () => {
  const bad = path.join(HERE, 'fixtures', 'config-broken.yaml');
  await assert.rejects(() => run('index.ts', ['--root', PKG, '--config', bad]), /missing|must be/);
});

// execFile rejects on nonzero exit; wrap to also hand back the status code and streams.
async function captureStatus(runner: () => Promise<any>) {
  try {
    const r = await runner();
    return { ...r, code: 0 };
  } catch (e) {
    return {
      stdout: (e as any).stdout || '',
      stderr: (e as any).stderr || '',
      code: (e as any).code,
    };
  }
}
