// tests/check.test.mjs — deterministic gate: injected defects, stable codes,
// ordered rework queue, warning-only case and CLI exit codes.

import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkWiki, exitCodeFor, isBlockingFinding, FINDING_CODES,
} from '../lib/check.mjs';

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
  // proved 类别保持 error；measured（WG006/WG007）降为 warning：可见性保留，不再阻塞。
  for (const finding of result.findings) {
    const measured = [FINDING_CODES.compileKey, FINDING_CODES.deleted].includes(finding.code);
    assert.equal(finding.severity, measured ? 'warning' : 'error', finding.code);
  }
});

test('checkWiki orders the rework queue by page then stable key', async () => {
  const { reworkQueue } = await checkWiki(defective);
  const keys = reworkQueue.map((item) => `${item.page}|${item.key}`);
  assert.deepEqual(keys, [...keys].sort());
  // rework queue 是全部 finding 的排序快照（measured 降级不改长度）；阻塞面由 exitCodeFor 决定。
  assert.equal(reworkQueue.length, EXPECTED.length);
  assert.ok(reworkQueue.every((item) => typeof item.code === 'string' && item.code.length > 0));
});

test('isBlockingFinding: proved blocks, measured/heuristic do not, unregistered fails closed', () => {
  assert.equal(isBlockingFinding({ code: FINDING_CODES.link, severity: 'error' }), true);
  assert.equal(isBlockingFinding({ code: FINDING_CODES.compileKey, severity: 'error' }), false);
  assert.equal(isBlockingFinding({ code: FINDING_CODES.deleted, severity: 'error' }), false);
  assert.equal(isBlockingFinding({ code: 'WG009', severity: 'error' }), false);
  // judged 合法例外（owner doc §5.1）：EV004 仍阻塞
  assert.equal(isBlockingFinding({ code: 'EV004', severity: 'error' }), true);
  // FAIL-CLOSED：未登记类别的新 code 不得因缺登记而静默放行
  assert.equal(isBlockingFinding({ code: 'WG999', severity: 'error' }), true);
  assert.equal(isBlockingFinding({ code: FINDING_CODES.link, severity: 'warning' }), false);
});

test('exitCodeFor: synthetic measured error next to a proved error keeps only proved blocking', () => {
  const measured = { code: FINDING_CODES.compileKey, severity: 'error', page: 'p', key: 'k1' };
  const proved = { code: FINDING_CODES.link, severity: 'error', page: 'p', key: 'k2' };
  assert.deepEqual([measured, proved].filter(isBlockingFinding).map((f) => f.code), [FINDING_CODES.link]);
  assert.equal(exitCodeFor([measured, proved]), 2);
  assert.equal(exitCodeFor([measured]), 0);
});

test('checkWiki: measured findings stay visible and never block', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wg-measured-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(clean, dir, { recursive: true });
  const statePath = path.join(dir, 'wiki-state.yaml');
  await writeFile(
    statePath,
    (await readFile(statePath, 'utf8')).replace(/compileKey: .*/, `compileKey: ${'0'.repeat(64)}`),
    'utf8',
  );
  await rm(path.join(dir, 'pages', 'clean.md'));
  const result = await checkWiki(dir);
  assert.deepEqual(
    result.findings.map((finding) => finding.code).sort(cmp),
    [FINDING_CODES.compileKey, FINDING_CODES.deleted].sort(cmp),
  );
  assert.ok(result.findings.every((finding) => finding.severity === 'warning'));
  assert.equal(result.exitCode, 0);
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
