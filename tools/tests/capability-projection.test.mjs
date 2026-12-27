// tools/tests/capability-projection.test.mjs — M6-WI19 CLI + single-catalog gate.
// Covers the 12-item closed catalog order/keys, --list / --check positive and
// negative paths, MCP 29-tool first-17 invariance, and three frozen fixtures.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CAPABILITY_ORDER,
  CATALOG_CLOSED_KEYS,
  FIRST_17_TOOLS,
  FROZEN_FIXTURES,
  UsageError,
  assertOutPath,
  loadCatalog,
  parseArgs,
  validateCatalog,
  validateFrozenFixtures,
  validateMcpPositions,
} from '../capability-projection.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(REPO, 'tools', 'capability-projection.mjs');
const CATALOG = 'packages/kms-search/src/api-catalog.ts';

function cli(argv) {
  return spawnSync(process.execPath, [CLI, ...argv], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

void test('capability catalog: 12 rows fixed order and closed nine keys', async () => {
  const catalog = await loadCatalog(CATALOG);
  assert.equal(catalog.length, 12);
  assert.ok(Object.isFrozen(catalog));
  assert.deepEqual(catalog.map((r) => r.id), [...CAPABILITY_ORDER]);
  assert.deepEqual(validateCatalog(catalog), []);
  for (const row of catalog) {
    assert.deepEqual(Object.keys(row), [...CATALOG_CLOSED_KEYS]);
    assert.equal(row.mcpTool, row.id);
    assert.equal(row.scope, 'search');
    assert.ok(['in', 'out', 'both'].includes(row.direction));
    assert.ok(['proved', 'measured', 'heuristic', 'judged'].includes(row.epistemic));
    assert.ok(Object.isFrozen(row) && Object.isFrozen(row.args));
  }
});

void test('MCP 29 read-only tools: first 17 positions frozen, 12 appended in catalog order', async () => {
  const catalog = await loadCatalog(CATALOG);
  const { problems, count, first17, appended } = await validateMcpPositions(catalog);
  assert.deepEqual(problems, []);
  assert.equal(count, 29);
  assert.deepEqual(first17, [...FIRST_17_TOOLS]);
  assert.deepEqual(appended, catalog.map((r) => r.mcpTool));
});

void test('three frozen fixtures stay byte-identical to HEAD with pinned sha256 prefixes', () => {
  const { problems, fixtures } = validateFrozenFixtures();
  assert.deepEqual(problems, []);
  assert.equal(fixtures.length, 3);
  assert.deepEqual(fixtures.map((f) => f.prefix), ['201a0b01', 'b9982371', '7bdac50b']);
  assert.ok(fixtures.every((f) => f.headIdentical));
});

void test('CLI --list and --check positive paths exit 0', () => {
  const list = cli(['--list']);
  assert.equal(list.status, 0, list.stderr);
  const lines = list.stdout.trim().split('\n');
  assert.equal(lines.length, 12);
  for (let i = 0; i < 12; i++) assert.ok(lines[i].startsWith(`${CAPABILITY_ORDER[i]} `));

  const out = path.join(REPO, '_tmp', 'wi19', `check-${process.pid}.json`);
  try {
    const check = cli(['--check', '--catalog', CATALOG, '--out', out]);
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /rows=12 mcpTools=29 fixtures=3 sha256=201a0b01,b9982371,7bdac50b/);
    const doc = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(doc.ok, true);
    assert.equal(doc.rows, 12);
    assert.equal(doc.mcpTools, 29);
    assert.equal(doc.first17Unchanged, true);
  } finally {
    rmSync(out, { force: true });
  }
});

void test('CLI negative paths: usage / closed-key / out-of-bounds --out exit 2, check failure exit 1', async () => {
  assert.equal(cli([]).status, 2);
  assert.equal(cli(['--list', '--check']).status, 2);
  assert.equal(cli(['--check']).status, 2);
  assert.equal(cli(['--check', '--catalog', CATALOG, '--unknown']).status, 2);
  assert.equal(cli(['--check', '--catalog', CATALOG, '--out', 'analyzed/erp-model/check.json']).status, 2);
  assert.equal(cli(['--check', '--catalog', CATALOG, '--out', '../outside.json']).status, 2);
  assert.throws(() => assertOutPath('analyzed/check.json'), UsageError);
  assert.throws(() => parseArgs(['--check', '--catalog', CATALOG, '--out']), UsageError);

  // closed-key violation in a catalog copy -> --list exit 2 (usage / closed-key error)
  const dir = path.join(REPO, '_tmp', 'wi19', `badcat-${process.pid}`);
  try {
    mkdirSync(dir, { recursive: true });
    const catalog = await loadCatalog(CATALOG);
    const broken = catalog.map((r) => ({ ...r, extra: 'not-a-closed-key' }));
    const file = path.join(dir, 'bad-catalog.mjs');
    writeFileSync(file, `export const CAPABILITY_CATALOG_MCP_V1 = ${JSON.stringify(broken)};\n`, 'utf8');
    assert.equal(validateCatalog(broken).some((p) => p.includes('closed keys mismatch')), true);
    const checked = cli(['--check', '--catalog', file]);
    assert.equal(checked.status, 1, checked.stderr);
    assert.match(checked.stderr, /closed keys mismatch/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // swapped order -> --check exit 1 (catalog order failure)
  const dir2 = path.join(REPO, '_tmp', 'wi19', `order-${process.pid}`);
  try {
    mkdirSync(dir2, { recursive: true });
    const catalog = await loadCatalog(CATALOG);
    const swapped = [catalog[1], catalog[0], ...catalog.slice(2)];
    const file = path.join(dir2, 'order-catalog.mjs');
    writeFileSync(file, `export const CAPABILITY_CATALOG_MCP_V1 = ${JSON.stringify(swapped)};\n`, 'utf8');
    const checked = cli(['--check', '--catalog', file]);
    assert.equal(checked.status, 1, checked.stderr);
    assert.match(checked.stderr, /expected capability_denominator/);
  } finally {
    rmSync(dir2, { recursive: true, force: true });
  }
});
