// tests/check.test.mjs — deterministic gate: injected defects, stable codes,
// ordered rework queue, warning-only case and CLI exit codes.

import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkWiki, exitCodeFor, FINDING_CODES } from '../lib/check.mjs';

const fixtures = fileURLToPath(new URL('./fixtures', import.meta.url));
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const defective = path.join(fixtures, 'defective');
const clean = path.join(fixtures, 'clean');

const EXPECTED = [
  FINDING_CODES.link,
  FINDING_CODES.fence,
  FINDING_CODES.anchor,
  FINDING_CODES.ghost,
  FINDING_CODES.sources,
  FINDING_CODES.compileKey,
  FINDING_CODES.deleted,
];

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

test('checkWiki detects every injected defect with a stable code and exits 2', async () => {
  const result = await checkWiki(defective);
  assert.equal(result.exitCode, 2);
  const codes = result.findings.map((finding) => finding.code);
  for (const code of EXPECTED) assert.ok(codes.includes(code), `missing ${code}`);
  assert.deepEqual([...new Set(codes)].sort(cmp), [...EXPECTED].sort(cmp));
  assert.ok(result.findings.every((finding) => finding.severity === 'error'));
});

test('checkWiki orders the rework queue by page then stable key', async () => {
  const { reworkQueue } = await checkWiki(defective);
  const keys = reworkQueue.map((item) => `${item.page}|${item.key}`);
  assert.deepEqual(keys, [...keys].sort());
  assert.equal(reworkQueue.length, EXPECTED.length);
  assert.ok(reworkQueue.every((item) => typeof item.code === 'string' && item.code.length > 0));
});

test('checkWiki reports no findings for the clean control and exits 0', async () => {
  const result = await checkWiki(clean);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.reworkQueue, []);
  assert.equal(result.exitCode, 0);
});

test('warnings never escalate to exit 2', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wg-warning-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(clean, dir, { recursive: true });
  await writeFile(path.join(dir, 'pages', 'unplanned.md'), '# Unplanned\n\n## Sources\n\n- analyzed://t/p#chars=0-1\n', 'utf8');
  const result = await checkWiki(dir);
  assert.equal(result.exitCode, 0);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].code, FINDING_CODES.unplanned);
  assert.equal(result.findings[0].severity, 'warning');
  assert.equal(exitCodeFor(result.findings), 0);
});

test('cli: check --wiki <dir> prints codes and mirrors exit codes', () => {
  const bad = spawnSync(process.execPath, [cli, 'check', '--wiki', defective], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  for (const code of EXPECTED) assert.ok(bad.stdout.includes(code), `stdout missing ${code}`);
  assert.ok(bad.stdout.includes('"key":"compile-key"'));

  const good = spawnSync(process.execPath, [cli, 'check', '--wiki', clean], { encoding: 'utf8' });
  assert.equal(good.status, 0);
  assert.equal(good.stdout.trim(), 'rework-queue: []');
});

test('cli: update verb remains absent; publish requires --library', () => {
  const update = spawnSync(process.execPath, [cli, 'update', '--wiki', clean], { encoding: 'utf8' });
  assert.equal(update.status, 2);
  assert.match(update.stderr, /unknown verb/);
  const publish = spawnSync(process.execPath, [cli, 'publish', '--wiki', clean], { encoding: 'utf8' });
  assert.equal(publish.status, 2);
  assert.match(publish.stderr, /missing --library/);
});
