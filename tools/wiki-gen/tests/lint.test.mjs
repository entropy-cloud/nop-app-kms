// tests/lint.test.mjs — WI4 advisory lint. No gate severity, no writes, no
// model or network call. All fixtures are synthetic and local.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LINT_CODES } from '../lib/lint.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/generate/corpus', import.meta.url));

async function tempCorpus(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'wg-lint-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const corpus = path.join(base, 'corpus');
  await cp(fixture, corpus, { recursive: true });
  return { base, corpus, wiki: path.join(corpus, 'wiki', 'target-a') };
}

async function snapshot(dir) {
  const out = {};
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out[path.relative(dir, full)] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  await walk(dir);
  return out;
}

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

async function generate(wiki, corpus) {
  const result = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus,
    '--run-id', 'run-lint', '--completed-by', 'tester',
  ]);
  assert.equal(result.status, 0, result.stderr);
}

test('lint codes are stable and warnings only', () => {
  assert.deepEqual(Object.values(LINT_CODES), ['LINT001', 'LINT002', 'LINT003', 'LINT004']);
});

test('lint on a clean published wiki never escalates to gate errors or writes', async () => {
  const clean = fileURLToPath(new URL('./fixtures/clean', import.meta.url));
  const before = await snapshot(clean);

  const gate = run(['check', '--wiki', clean, '--json']);
  assert.equal(gate.status, 0, gate.stderr);
  const gateEnvelope = JSON.parse(gate.stdout);
  assert.equal(gateEnvelope.exitCode, 0);
  assert.equal(gateEnvelope.codes.some((code) => code.startsWith('LINT')), false);

  const linted = run(['lint', '--wiki', clean, '--json']);
  assert.equal(linted.status, 0, linted.stderr);
  const envelope = JSON.parse(linted.stdout);
  assert.equal(envelope.verb, 'lint');
  assert.equal(envelope.ok, true);
  assert.equal(envelope.exitCode, 0);
  assert.ok(envelope.warnings > 0, 'advisory warnings are expected, not fatal');
  assert.ok(envelope.findings.every((finding) => finding.severity === 'warning'));
  assert.deepEqual(envelope.codes, [...new Set(envelope.codes)].sort());
  assert.deepEqual(await snapshot(clean), before, 'lint is read-only');
  assert.match(run(['lint', '--wiki', clean]).stdout, /lint: \d+ warning\(s\)/);
});

test('lint flags orphan pages, missing cross-references and contradictory claims', async (t) => {
  const { corpus, wiki } = await tempCorpus(t);
  await generate(wiki, corpus);

  // An extra page with no inbound link is an orphan.
  await mkdir(path.join(wiki, 'pages'), { recursive: true });
  await writeFile(
    path.join(wiki, 'pages', 'orphan-extra.md'),
    '# Orphan Extra\n\nThis page is not linked from the index or any other page.\n',
    'utf8',
  );
  // A relatedPages entry that resolves to no page file is a missing xref.
  const planPath = path.join(wiki, 'PLAN.yaml');
  const planText = await readFile(planPath, 'utf8');
  await writeFile(
    planPath,
    planText.replace('    role: chapter', '    role: chapter\n    relatedPages: [pages/missing.md]'),
    'utf8',
  );
  // Two claims with opposite polarity on the same topic are contradictory.
  await writeFile(path.join(wiki, 'claims.yaml'), [
    'claims:',
    '  - claimKey: claim-aaa',
    '    statement: The gateway supports PDF corpus.',
    '    page: pages/alpha.md',
    '    status: draft',
    '    evidence: []',
    '  - claimKey: claim-bbb',
    '    statement: The gateway does not support PDF corpus.',
    '    page: pages/beta.md',
    '    status: draft',
    '    evidence: []',
    '',
  ].join('\n'), 'utf8');

  const linted = run(['lint', '--wiki', wiki, '--json']);
  assert.equal(linted.status, 0, linted.stderr);
  const envelope = JSON.parse(linted.stdout);
  assert.equal(envelope.exitCode, 0);
  for (const code of [LINT_CODES.orphan, LINT_CODES.xref, LINT_CODES.contradiction]) {
    assert.ok(envelope.codes.includes(code), `lint must emit ${code}`);
  }
  assert.ok(envelope.findings.some((f) => f.code === LINT_CODES.orphan && f.page === 'pages/orphan-extra.md'));
  assert.ok(envelope.findings.some((f) => f.code === LINT_CODES.xref && f.key.includes('pages/missing.md')));
  assert.ok(envelope.findings.some((f) => f.code === LINT_CODES.contradiction));
  assert.ok(envelope.findings.every((finding) => finding.severity === 'warning'));
});
