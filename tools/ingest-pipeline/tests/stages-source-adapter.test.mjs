// tests/stages-source-adapter.test.mjs — end-to-end source dispatch through the CLI.
//
// Every run spawns the real cli.mjs with the sequential orchestrator and a
// MinerU sentinel: the sentinel writes a marker and exits 1, so a marker after
// the run would prove that S2 had tried to call MinerU. The default runs use
// committed corpus fixtures and JS libraries only (no nop-cli, Java or network);
// the docx/xlsx/pptx rows are gated by OFFICE_REAL_STACK=1.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

import { load as parseYaml } from 'js-yaml';

import { buildPdf } from './helpers/build-pdf.mjs';
import { nativeSplitArgs, parseChapterFrontmatter } from '../src/core/stages/s3-split.mjs';
import { maybeRunRetrievalHandoff } from '../cli.mjs';

const PKG_ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(PKG_ROOT, 'cli.mjs');
const FIXTURES = path.join(PKG_ROOT, 'tests', 'corpus', 'office', 'fixtures');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const NOP_CLI = process.env.NOP_CLI || 'nop-cli';
const HAS_NOP_CLI = !spawnSync(NOP_CLI, ['--version'], { encoding: 'utf8' }).error;

/**
 * Local provider stub for the non-PDF rows: S1 now runs in the orchestrator, so
 * the classifier route must answer. The chat route is a benign generic reply
 * (naming is disabled and the rows stop before S5). OMLX_URL points the shipped
 * default config at it, exactly like a real local model service.
 */
async function startProviderStub() {
  const calls = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      calls.push({ url: req.url, body: body ? JSON.parse(body) : null });
      let payload;
      if (req.url === '/v1/systemone') {
        payload = { answers: { q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95 } } } };
      } else if (req.url === '/v1/chat/completions') {
        payload = { choices: [{ message: { content: 'title: T\nsummary: stub summary.\nkeywords: []' } }] };
      } else {
        res.writeHead(404);
        res.end('no route');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

let stub;
before(async () => { stub = await startProviderStub(); });
after(async () => { await stub.close(); });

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

function assertStagePlan(state, format, s3Status = 'pending') {
  assert.equal(state['source-format'], format);
  assert.equal(state.stages['S0-structure-source'].status, 'done');
  assert.equal(state.stages['S1-classify'].status, 'done', 'S1 classified the converted source');
  assert.equal(state.stages['S2-convert'].status, 'done', 'S2 is the non-PDF no-op');
  assert.equal(state.stages['S3-split'].status, s3Status, `S3 is ${s3Status}`);
  if (s3Status === 'done') assert.equal(state.stages['S4-images'].status, 'pending', 'the run stops before S4');
}

/** A config that keeps S3 mechanical: the namer must never be reached. */
async function namingOffConfig(dir) {
  const config = path.join(dir, 'config.yaml');
  await writeFile(config, 'pipeline:\n  naming:\n    enabled: false\n');
  return config;
}

/**
 * Native S3 artifacts: chapters + index, no stripped copy, no naming table, and
 * every sidecar page-less.
 */
async function assertNativeSplit(workdir) {
  const splitDir = path.join(workdir, 'split');
  const chaptersDir = path.join(splitDir, 'chapters');
  assert.ok(existsSync(chaptersDir), 'split/chapters exists');
  assert.ok(existsSync(path.join(splitDir, 'index.md')), 'split/index.md exists');
  assert.equal(existsSync(path.join(splitDir, 'full-stripped.md')), false, 'native mode never writes full-stripped.md');
  assert.equal(existsSync(path.join(workdir, 'chapter-names.yaml')), false, 'the namer wrote no naming table');
  const files = (await readdir(chaptersDir)).filter((f) => f.endsWith('.md')).sort();
  assert.ok(files.length > 0, 'at least one chapter');
  const titles = [];
  for (const file of files) {
    const sidecar = parseYaml(await readFile(path.join(chaptersDir, file.replace(/\.md$/, '.yaml')), 'utf8'));
    assert.equal(sidecar.source.pages, null, `${file}: sidecar pages are null`);
    titles.push(sidecar.title);
  }
  return { files, titles };
}

test('a legacy .doc source converts offline, reaches S3 natively and never spawns MinerU', async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');
  const sentinel = await mineruSentinel(dir);
  const config = await namingOffConfig(dir);

  const result = await runCli(
    ['--input', path.join(FIXTURES, 'doc', '47304.doc'), '--output', output, '--until', 'S3', '--config', config],
    { env: { MINERU_CLI: sentinel.cli, OMLX_URL: stub.url } },
  );

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  const workdir = path.join(output, '47304');
  const state = await readState(output, '47304');
  assertStagePlan(state, 'doc', 'done');
  assert.ok(existsSync(path.join(workdir, 'outline.yaml')), 'outline.yaml exists');
  assert.ok((await readFile(path.join(workdir, 'conversion', 'full.md'), 'utf8')).trim().length > 0, 'full.md has text');
  assert.equal(existsSync(path.join(workdir, 'out.md')), false, 'out.md was moved into conversion/full.md');
  const classify = parseYaml(await readFile(path.join(workdir, 'classify.yaml'), 'utf8'));
  assert.equal(classify['doc-class'], 'A', 'S1 classified the converted markdown');
  // The .doc converter extracts body text without heading styles: a flat prose source,
  // so S0's reconstruction calls the summarizer role and the stub answer degrades.
  const reconstruct = parseYaml(await readFile(path.join(workdir, 'decisions', 'structure-reconstruct.yaml'), 'utf8'));
  assert.equal(reconstruct.detail.flat, true, 'no headings is flat');
  assert.equal(reconstruct.detail.reason, 'malformed-answer', 'the stub chat reply is not an outline');
  assert.equal(existsSync(path.join(workdir, 'outline.ai.yaml')), false, 'a degraded reconstruction writes no AI outline');
  const { files } = await assertNativeSplit(workdir);
  assert.ok(files.length >= 1, 'a heading-less but non-empty source still splits into line chunks');
  assert.doesNotMatch(result.stdout, /naming:/, 'naming is disabled, so the namer is never reached');
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');
});

test('a markdown source is identity text and splits natively to S3', async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');
  const sentinel = await mineruSentinel(dir);
  const input = path.join(FIXTURES, 'md', 'custom-dsl.md');
  const config = await namingOffConfig(dir);

  // --until S3 keeps this row out of the S4/S5 stages: the classifier still runs
  // (S1) and no S4/S5 stage provider (vision/summary) is reached. It is not a
  // "no summarizer at all" claim: S0's flat-source structure reconstruction also
  // uses the summarizer role (this fixture has many headings, so it is not flat).
  const result = await runCli(
    ['--input', input, '--output', output, '--until', 'S3', '--config', config],
    { env: { MINERU_CLI: sentinel.cli, OMLX_URL: stub.url } },
  );

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  const workdir = path.join(output, 'custom-dsl');
  assert.deepEqual(await readFile(path.join(workdir, 'conversion', 'full.md')), await readFile(input), 'identity keeps the input bytes');
  assertStagePlan(await readState(output, 'custom-dsl'), 'md', 'done');
  assert.ok(existsSync(path.join(workdir, 'classify.yaml')), 'S1 wrote classify.yaml');
  assert.equal(existsSync(path.join(workdir, 'media')), false);
  const { files, titles } = await assertNativeSplit(workdir);
  // prose cuts at the shallowest heading <= max-level: the fixture has one H1, so one chapter.
  assert.deepEqual(files.length, 1);
  assert.equal(titles[0], '自定义DSL模型开发指南');
  const reconstruct = parseYaml(await readFile(path.join(workdir, 'decisions', 'structure-reconstruct.yaml'), 'utf8'));
  assert.equal(reconstruct.detail.flat, false, 'the fixture carries a full heading outline');
  assert.equal(reconstruct.detail.reason, 'not-flat');
  assert.equal(existsSync(path.join(workdir, 'outline.ai.yaml')), false);
  assert.doesNotMatch(result.stdout, /naming:/);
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
  const env = { MINERU_CLI: sentinel.cli, OMLX_URL: stub.url };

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
    { env: { MINERU_CLI: sentinel.cli, OMLX_URL: stub.url } },
  );

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  const workdir = path.join(output, 'requirements');
  assertStagePlan(await readState(output, 'requirements'), 'docx');
  const outline = parseYaml(await readFile(path.join(workdir, 'outline.yaml'), 'utf8'));
  assert.ok(outline.entries.length > 0, 'the converted headings produced an outline');
  assert.ok(existsSync(path.join(workdir, 'conversion', 'full.md')));
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');
});

test('an xlsx source reaches S3 with one level-1 chapter per sheet', {
  skip: process.env.OFFICE_REAL_STACK
    ? (HAS_NOP_CLI ? false : `nop-cli not installed (${NOP_CLI})`)
    : 'needs-nop-cli (OFFICE_REAL_STACK=1)',
}, async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');
  const sentinel = await mineruSentinel(dir);
  const config = await namingOffConfig(dir);

  const result = await runCli(
    ['--input', path.join(FIXTURES, 'xlsx', 'nop-file-orm.xlsx'), '--output', output, '--until', 'S3', '--config', config],
    { env: { MINERU_CLI: sentinel.cli, OMLX_URL: stub.url } },
  );

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  const workdir = path.join(output, 'nop-file-orm');
  assertStagePlan(await readState(output, 'nop-file-orm'), 'xlsx', 'done');
  const { titles } = await assertNativeSplit(workdir);
  const outline = parseYaml(await readFile(path.join(workdir, 'outline.yaml'), 'utf8'));
  assert.ok(outline.entries.length >= 2, 'the converted sheets produced an outline');
  for (const entry of outline.entries) assert.ok(titles.includes(entry.title), `${entry.title} is its own level-1 chapter`);
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');
});

test('a pptx source reaches S3 with one level-2 chapter per slide', {
  skip: process.env.OFFICE_REAL_STACK
    ? (HAS_NOP_CLI ? false : `nop-cli not installed (${NOP_CLI})`)
    : 'needs-nop-cli (OFFICE_REAL_STACK=1)',
}, async (t) => {
  const dir = await makeRunDir(t);
  const output = path.join(dir, 'out');
  const sentinel = await mineruSentinel(dir);
  const config = await namingOffConfig(dir);

  const result = await runCli(
    ['--input', path.join(FIXTURES, 'pptx', 'crop-to-0.pptx'), '--output', output, '--until', 'S3', '--config', config],
    { env: { MINERU_CLI: sentinel.cli, OMLX_URL: stub.url } },
  );

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  const workdir = path.join(output, 'crop-to-0');
  assertStagePlan(await readState(output, 'crop-to-0'), 'pptx', 'done');
  const { titles } = await assertNativeSplit(workdir);
  const outline = parseYaml(await readFile(path.join(workdir, 'outline.yaml'), 'utf8'));
  assert.ok(outline.entries.length >= 2, 'the converted slides produced an outline');
  for (const entry of outline.entries) assert.ok(titles.includes(entry.title), `${entry.title} is its own level-2 chapter`);
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');
});

test('native split policy per family', () => {
  assert.deepEqual(nativeSplitArgs({ format: 'xlsx' }), ['--level', '1']);
  assert.deepEqual(nativeSplitArgs({ format: 'pptx' }), ['--level', '2']);
  assert.deepEqual(nativeSplitArgs({ format: 'docx', split: { 'max-level': 5 } }), ['--max-level', '5']);
});

test('retrieval handoff: a non-PDF source is not indexed even with retrieval.index true', async () => {
  const calls = [];
  const fakeSpawn = (bin, args) => {
    calls.push([bin, ...args]);
    const handlers = {};
    const child = {
      on(event, cb) { handlers[event] = cb; return child; },
      kill() {},
    };
    setImmediate(() => handlers.close?.(0));
    return child;
  };
  const config = { retrieval: { index: true, command: 'node index.ts', args: ['--target', '{target}', '--root', '{repo-root}'] } };
  const s5State = (extra = {}) => ({
    pipeline: 'analyzed-pipeline-v1',
    stages: { 'S5-fidelity-review': { status: 'done' } },
    ...extra,
  });
  const logs = [];
  const result = await maybeRunRetrievalHandoff(
    s5State({ 'source-format': 'docx' }), config, 'doc', (m) => logs.push(m), fakeSpawn,
  );
  assert.equal(result.spawned, false, 'the indexer is not spawned for a non-PDF source');
  assert.equal(calls.length, 0);
  assert.ok(logs.some((l) => /non-PDF source \(docx\).*WI19/.test(l)), `expected the non-PDF reason, got ${logs.join(' | ')}`);

  // retrieval.index: false keeps the config reason (the format guard is about enabling it)
  const disabled = await maybeRunRetrievalHandoff(
    s5State({ 'source-format': 'docx' }), { retrieval: { index: false } }, 'doc', (m) => logs.push(m), fakeSpawn,
  );
  assert.equal(disabled.spawned, false);
  assert.ok(logs.some((l) => /retrieval\.index: false/.test(l)));

  // control: the same state as a PDF does spawn, so the assertion above is not vacuous
  const pdf = await maybeRunRetrievalHandoff(s5State(), config, 'doc', () => {}, fakeSpawn);
  assert.equal(pdf.spawned, true);
  assert.equal(calls.length, 1);
});
