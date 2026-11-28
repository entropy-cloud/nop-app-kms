// tests/cli-evidence.test.mjs — verify-evidence CLI exit codes, output shape,
// read-only behavior and unchanged `check` verb.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const evidenceRoot = fileURLToPath(new URL('./fixtures/evidence', import.meta.url));
const corpusRoot = `${evidenceRoot}/corpus`;
const repoRoot = `${evidenceRoot}/repo`;
const targetWiki = `${corpusRoot}/wiki/target-a`;
const cleanWiki = `${corpusRoot}/wiki/clean`;
const pdfOnlyWiki = `${corpusRoot}/wiki/pdf-only`;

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

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

test('cli: verify-evidence exits 2 and reports findings plus ordered rework on a stale fixture', () => {
  const result = run(['verify-evidence', '--wiki', targetWiki, '--repo', repoRoot]);
  assert.equal(result.status, 2);
  for (const token of ['[verified]', '[stale-unruled]', '[ruled-accepted]', 'EV002', 'EV004', 'rework-queue:']) {
    assert.ok(result.stdout.includes(token), `stdout missing ${token}`);
  }
  assert.match(result.stdout, /relocations=intact/);
  assert.match(result.stdout, /relocations=moved/);
  assert.match(result.stdout, /relocations=changed/);
  assert.match(result.stdout, /relocations=unverified/);
});

test('cli: verify-evidence exits 0 for the clean fixture, with --repo', () => {
  const result = run(['verify-evidence', '--wiki', cleanWiki, '--repo', repoRoot]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '[verified] claim-intact pages/gateway.md confirmed relocations=intact\n'
    + '[verified] claim-unverified pages/gateway.md confirmed relocations=unverified\n'
    + '[verified] claim-moved pages/gateway.md confirmed relocations=moved\n'
    + '[verified] claim-repo src/config.ts confirmed relocations=intact\n'
    + 'rework-queue: []');
});

test('cli: --repo is optional for PDF-only wikis', () => {
  const result = run(['verify-evidence', '--wiki', pdfOnlyWiki]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /relocations=intact/);
  assert.match(result.stdout, /rework-queue: \[\]/);
});

test('cli: verify-evidence is read-only and never mutates wiki artifacts', async () => {
  for (const wiki of [targetWiki, cleanWiki]) {
    const before = await snapshot(wiki);
    const result = run(['verify-evidence', '--wiki', wiki, '--repo', repoRoot]);
    assert.deepEqual(await snapshot(wiki), before, `wiki mutated: ${wiki}`);
    assert.equal(result.status, wiki === targetWiki ? 2 : 0);
  }
});

test('cli: verify-evidence validates its options', () => {
  const noWiki = run(['verify-evidence']);
  assert.equal(noWiki.status, 2);
  assert.match(noWiki.stderr, /missing --wiki/);

  const badOption = run(['verify-evidence', '--wiki', cleanWiki, '--bogus', 'x']);
  assert.equal(badOption.status, 2);
  assert.match(badOption.stderr, /unknown option/);
});

test('cli: check --wiki behavior remains unchanged after adding verify-evidence', () => {
  const clean = run(['check', '--wiki', fileURLToPath(new URL('./fixtures/clean', import.meta.url))]);
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout.trim(), 'rework-queue: []');
  const defective = run(['check', '--wiki', fileURLToPath(new URL('./fixtures/defective', import.meta.url))]);
  assert.equal(defective.status, 2);
  assert.match(defective.stdout, /"key":"compile-key"/);
});
