// tests/ingest-lifecycle.test.ts — WI2 proof: the ingest CLI produces the honest
// envelope on success and skip paths, is idempotent on re-capture, and maps exit codes
// (0 clean, 1 usage error, 2 all sources skipped).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const pexec = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const ENTRY = path.join(PKG, 'src', 'ingest-lifecycle.ts');

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(args: string[]): Promise<RunResult> {
  try {
    const { stdout } = await pexec(process.execPath, [ENTRY, ...args], { cwd: PKG });
    return { code: 0, stdout, stderr: '' };
  } catch (e: any) {
    return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

function tmpDir(t: any, prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function fixtureRepo(t: any): string {
  const root = tmpDir(t, 'kqs-ingest-');
  const planDir = path.join(root, 'docs', 'plans', 'demo');
  mkdirSync(planDir, { recursive: true });
  writeFileSync(
    path.join(planDir, '2026-01-01-demo-plan.md'),
    '---\nstatus: active\nmission: demo\n---\n\n# Demo Plan\n',
  );
  const roadsDir = path.join(root, 'docs', 'roadmaps');
  mkdirSync(roadsDir, { recursive: true });
  writeFileSync(
    path.join(roadsDir, 'demo-roadmap.md'),
    '# Demo Roadmap\n\n### M1 — First\n\n- [ ] WI1 First item (deps: none)\n',
  );
  return root;
}

void test('--help prints usage and exits 0', async () => {
  const r = await run(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Usage:/);
  assert.match(r.stdout, /--source/);
});

void test('missing or unknown --source is a usage error (exit 1)', async (t) => {
  const missing = await run([]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Usage:/);
  const unknown = await run([
    '--source',
    'bogus',
    '--db',
    path.join(tmpDir(t as any, 'kqs-x-'), 'x.sqlite'),
  ]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /unknown source family/);
});

void test('capture + idempotent re-capture on a fixture repo (exit 0, second run minted 0)', async (t) => {
  const root = fixtureRepo(t);
  const db = path.join(root, 'state', 'ko.sqlite');
  const first = await run(['--source', 'plans', '--repo-root', root, '--db', db]);
  assert.equal(first.code, 0);
  const env1 = JSON.parse(first.stdout);
  assert.equal(env1.minted, 3); // 1 plan + 1 workitem + 1 governance-state
  assert.equal(env1.deduped, 0);
  const second = await run(['--source', 'plans', '--repo-root', root, '--db', db]);
  assert.equal(second.code, 0);
  const env2 = JSON.parse(second.stdout);
  assert.equal(env2.minted, 0);
  assert.equal(env2.deduped, env1.minted);
});

void test('all sources skipped exits 2 with the honest envelope', async (t) => {
  const root = tmpDir(t, 'kqs-ingest-skip-');
  const db = path.join(root, 'state', 'ko.sqlite');
  const r = await run([
    '--source',
    'decisions',
    '--path',
    path.join(root, 'no-such-decisions'),
    '--db',
    db,
  ]);
  assert.equal(r.code, 2);
  const env = JSON.parse(r.stdout);
  assert.equal(env.minted, 0);
  assert.equal(env.deduped, 0);
  assert.equal(env.skipped.length, 1);
  assert.equal(env.skipped[0].reason, 'source-root-absent');
});

void test('plans capture prints the envelope with object ids', async (t) => {
  const root = fixtureRepo(t);
  const db = path.join(root, 'state', 'ko.sqlite');
  const plans = await run(['--source', 'plans', '--repo-root', root, '--db', db]);
  assert.equal(plans.code, 0);
  const env = JSON.parse(plans.stdout);
  assert.ok(env.objects.length >= 2);
  for (const o of env.objects) {
    assert.match(o.id, /^ko_[0-9a-f]{32}$/);
    assert.ok(['plan', 'workitem', 'governance-state'].includes(o.type));
    assert.equal(typeof o.sourcePath, 'string');
  }
});
