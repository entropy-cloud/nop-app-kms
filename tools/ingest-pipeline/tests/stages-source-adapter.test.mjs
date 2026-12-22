// tests/stages-source-adapter.test.mjs — end-to-end source dispatch through the CLI.
//
// Every run spawns the real cli.mjs with the sequential orchestrator and a
// MinerU sentinel: the sentinel writes a marker and exits 1, so a marker after
// the run would prove that S2 had tried to call MinerU. The default runs use
// committed corpus fixtures and JS libraries only (no nop-cli, Java or network);
// the docx row is gated by OFFICE_REAL_STACK=1.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { load as parseYaml } from 'js-yaml';

import { buildPdf } from './helpers/build-pdf.mjs';

const PKG_ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(PKG_ROOT, 'cli.mjs');
const FIXTURES = path.join(PKG_ROOT, 'tests', 'corpus', 'office', 'fixtures');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const NOP_CLI = process.env.NOP_CLI || 'nop-cli';
const HAS_NOP_CLI = !spawnSync(NOP_CLI, ['--version'], { encoding: 'utf8' }).error;

async function makeRunDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'source-adapter-e2e-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Run the real CLI; resolves {code, stdout, stderr}. */
function runCli(args, { env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args, '--orchestrator', 'sequential'], {
      cwd: PKG_ROOT,
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** A MinerU CLI stand-in: records the call and fails, so a marker means "was called". */
async function mineruSentinel(dir) {
  const marker = path.join(dir, 'mineru-was-called');
  const cli = path.join(dir, 'sentinel-mineru.sh');
  await writeFile(cli, `#!/bin/sh\necho called > "${marker}"\nexit 1\n`);
  await chmod(cli, 0o755);
  return { cli, marker };
}

async function readState(output, stem) {
  const file = path.join(output, stem, 'state.yaml');
  return parseYaml(await readFile(file, 'utf8'));
}

async function canonicalHashes(workdir) {
  const hashes = {};
  for (const relative of ['conversion/full.md', 'conversion/meta.yaml', 'outline.yaml', 'assets/manifest.yaml']) {
    hashes[relative] = sha256(await readFile(path.join(workdir, relative)));
  }
  return hashes;
}

function assertStagePlan(state, format) {
  assert.equal(state['source-format'], format);
  assert.equal(state.stages['S0-structure-source'].status, 'done');
  assert.equal(state.stages['S1-classify'].status, 'skipped');
  assert.equal(state.stages['S1-classify'].reason, 'non-PDF source: structure comes from converted headings');
  assert.equal(state.stages['S2-convert'].status, 'done');
  assert.equal(state.stages['S3-split'].status, 'pending', 'the run stops at S2');
}

test('a legacy .doc source converts offline, reaches S2 and never spawns MinerU', async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');
  const sentinel = await mineruSentinel(dir);

  const result = await runCli(
    ['--input', path.join(FIXTURES, 'doc', '47304.doc'), '--output', output, '--until', 'S2'],
    { env: { MINERU_CLI: sentinel.cli } },
  );

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  const workdir = path.join(output, '47304');
  const state = await readState(output, '47304');
  assertStagePlan(state, 'doc');
  assert.ok(existsSync(path.join(workdir, 'outline.yaml')), 'outline.yaml exists');
  assert.ok((await readFile(path.join(workdir, 'conversion', 'full.md'), 'utf8')).trim().length > 0, 'full.md has text');
  assert.equal(existsSync(path.join(workdir, 'out.md')), false, 'out.md was moved into conversion/full.md');
  assert.equal(existsSync(path.join(workdir, 'classify.yaml')), false, 'no classify.yaml is fabricated');
  assert.equal(existsSync(path.join(workdir, 'split')), false, 'S3 never ran');
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');
});

test('a markdown source is identity text and an unqualified run is capped at S2', async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');
  const sentinel = await mineruSentinel(dir);
  const input = path.join(FIXTURES, 'md', 'custom-dsl.md');

  const result = await runCli(['--input', input, '--output', output], { env: { MINERU_CLI: sentinel.cli } });

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, /non-PDF source: capping at S2 until WI8/);
  const workdir = path.join(output, 'custom-dsl');
  assert.deepEqual(await readFile(path.join(workdir, 'conversion', 'full.md')), await readFile(input), 'identity keeps the input bytes');
  assertStagePlan(await readState(output, 'custom-dsl'), 'md');
  assert.equal(existsSync(path.join(workdir, 'media')), false);
  assert.equal(existsSync(path.join(workdir, 'split')), false);
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');
});

test('an html source exits 3 with unsupported-format and marks no stage', async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');

  const result = await runCli(['--input', path.join(FIXTURES, 'html', 'flex-layout.html'), '--output', output]);

  assert.equal(result.code, 3);
  assert.match(result.stderr, /unsupported-format/);
  const state = await readState(output, 'flex-layout');
  for (const [stage, entry] of Object.entries(state.stages)) {
    assert.equal(entry.status, 'pending', `${stage} stays pending`);
  }
  assert.equal(state['source-format'], undefined);
});

test('a second --resume run leaves the canonical artifacts byte-identical', async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');
  const sentinel = await mineruSentinel(dir);
  const args = ['--input', path.join(FIXTURES, 'doc', '47304.doc'), '--output', output, '--until', 'S2'];
  const env = { MINERU_CLI: sentinel.cli };

  const first = await runCli(args, { env });
  assert.equal(first.code, 0, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`);
  const workdir = path.join(output, '47304');
  const before = await canonicalHashes(workdir);

  const second = await runCli([...args, '--resume'], { env });
  assert.equal(second.code, 0, `stdout:\n${second.stdout}\nstderr:\n${second.stderr}`);
  assert.deepEqual(await canonicalHashes(workdir), before, 'no artifact changed');
  assertStagePlan(await readState(output, '47304'), 'doc');
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');
});

test('a PDF source keeps the existing S0 path (no conversion, no adapter stage plan)', async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');
  const input = path.join(dir, 'report.pdf');
  await writeFile(input, buildPdf({
    pages: [
      { text: 'Title Page' },
      { text: '1. Introduction ....... 3\n2. Usage ............ 4' },
      { text: '1. Introduction body text here' },
      { text: '2. Usage body text here' },
    ],
    outline: [
      { title: 'Doc Title', page: 1 },
      { title: 'Contents', page: 2 },
      { title: '1. Introduction', page: 3 },
      { title: '2. Usage', page: 4 },
    ],
  }));
  const config = path.join(dir, 'config.yaml');
  await writeFile(config, 'pipeline:\n  structure:\n    source: outline\nretrieval:\n  index: false\n');

  const result = await runCli(['--input', input, '--output', output, '--until', 'S0', '--config', config]);

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  const state = await readState(output, 'report');
  assert.equal(state['source-format'], undefined, 'no source-format on the PDF branch');
  assert.equal(state.stages['S0-structure-source'].status, 'done');
  assert.equal(state.stages['S1-classify'].status, 'pending');
  assert.equal(state.stages['S2-convert'].status, 'pending');
  assert.equal(existsSync(path.join(output, 'report', 'conversion')), false, 'no conversion artifacts');
  assert.ok(existsSync(path.join(output, 'report', 'outline.yaml')));
});

test('a docx source converts through the real Office engine', {
  skip: process.env.OFFICE_REAL_STACK
    ? (HAS_NOP_CLI ? false : `nop-cli not installed (${NOP_CLI})`)
    : 'needs-nop-cli (OFFICE_REAL_STACK=1)',
}, async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');
  const sentinel = await mineruSentinel(dir);

  const result = await runCli(
    ['--input', path.join(FIXTURES, 'docx', 'requirements.docx'), '--output', output, '--until', 'S2'],
    { env: { MINERU_CLI: sentinel.cli } },
  );

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  const workdir = path.join(output, 'requirements');
  assertStagePlan(await readState(output, 'requirements'), 'docx');
  const outline = parseYaml(await readFile(path.join(workdir, 'outline.yaml'), 'utf8'));
  assert.ok(outline.entries.length > 0, 'the converted headings produced an outline');
  assert.ok(existsSync(path.join(workdir, 'conversion', 'full.md')));
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');
});
