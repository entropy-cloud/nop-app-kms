// tests/stages-nonpdf-e2e.test.mjs — one converted source through the real CLI to S5.
//
// The whole non-PDF chain runs over the legacy .doc fixture with a local dual-route
// fake server: /v1/systemone answers the classifier and /v1/chat/completions answers
// the summarizer (naming is disabled, so the namer is never reached). No real model
// endpoint is touched. A MinerU sentinel and an indexer sentinel prove that neither
// the PDF converter nor the retrieval handoff is spawned.
//
// Two runs: the default full profile (Office metadata + exact chat counts) and the
// mechanical profile in a fresh output directory against a fresh server (extractive
// rollup, zero chat-completion requests). The one-way upgrade is a unit test, not a
// third CLI run: S5 would be skipped as done.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { load as parseYaml } from 'js-yaml';

import { REGISTRY_TOOL_VERSION } from '../src/core/asset-registry.mjs';

const PKG_ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(PKG_ROOT, 'cli.mjs');
const FIXTURES = path.join(PKG_ROOT, 'tests', 'corpus', 'office', 'fixtures');

// Pinned: the .doc fixture splits into this many chapters (S3 native mode).
const FIXTURE_CHAPTERS = 1;

const DOC_SUMMARY = '# Document Summary - Legacy Doc\n\n## Overview\nFake English overview.\n\n## Key Content\n- point a\n\n## Reading Notes\n- note b';

/**
 * Local dual-route provider stub:
 *   POST /v1/systemone        -> classifier decision (class A)
 *   POST /v1/chat/completions -> chapter summary or document summary by prompt shape
 * Every request is recorded so the test can assert which stages called what.
 */
async function startFakeServer(t) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ route: req.url, body });
      let payload;
      if (req.url === '/v1/systemone') {
        payload = {
          answers: {
            q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95 } },
            q_genre: { choice: 'ops-manual', confidence: 0.9, probabilities: {} },
          },
        };
      } else if (req.url === '/v1/chat/completions') {
        const content = body?.messages?.find((m) => m.role === 'user')?.content;
        const text = typeof content === 'string' ? content : JSON.stringify(content);
        const summary = text.includes('Chapter title:')
          ? 'title: Chapter\nsummary: A fake English chapter summary.\nkeywords: [legacy]'
          : DOC_SUMMARY;
        payload = { choices: [{ message: { content: summary } }] };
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
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

/** A CLI stand-in that records the call and fails; a marker means "was spawned". */
async function sentinel(dir, name) {
  const marker = path.join(dir, `${name}-was-called`);
  const cli = path.join(dir, `sentinel-${name}.sh`);
  await writeFile(cli, `#!/bin/sh\necho called > "${marker}"\nexit 1\n`);
  await chmod(cli, 0o755);
  return { cli, marker };
}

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

/**
 * One fresh CLI run: fresh temp dir, fresh output dir, fresh fake server and fresh
 * sentinels. `extraConfig` lines are appended to the config file.
 */
async function runPipeline(t, { extraConfig = [] } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'nonpdf-e2e-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'out');
  const fake = await startFakeServer(t);
  const mineru = await sentinel(dir, 'mineru');
  const indexer = await sentinel(dir, 'indexer');

  const config = path.join(dir, 'config.yaml');
  await writeFile(config, [
    'pipeline:',
    '  structure:',
    '    source: outline        # no AI outline reconstruction: the chat count is exactly S5\'s',
    '  naming:',
    '    enabled: false',
    '  summaries:',
    '    first-pages: 1',
    '    trivial-max-chars: 0',
    'retrieval:',
    '  index: false',
    `  command: node ${indexer.cli}`,
    ...extraConfig,
    '',
  ].join('\n'));

  const result = await runCli(
    ['--input', path.join(FIXTURES, 'doc', '47304.doc'), '--output', output, '--config', config],
    { env: { OMLX_URL: fake.url, MINERU_CLI: mineru.cli } },
  );
  const workdir = path.join(output, '47304');
  return { dir, output, workdir, fake, mineru, indexer, result };
}

async function chapterFiles(workdir) {
  return (await readdir(path.join(workdir, 'split', 'chapters'))).filter((file) => file.endsWith('.md')).sort();
}

async function readYaml(file) {
  return parseYaml(await readFile(file, 'utf8'));
}

test('a legacy document runs to S5 in full mode with Office metadata and exact chat counts', async (t) => {
  const { workdir, fake, mineru, indexer, result } = await runPipeline(t);

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, /non-PDF source: capping at S5 until S6 acceptance is adapted/);
  assert.match(result.stdout, /non-PDF source: already converted by the source adapter; MinerU not called/);
  assert.match(result.stdout, /retrieval handoff skipped: .*retrieval\.index: false/);
  assert.equal(existsSync(mineru.marker), false, 'MinerU was never spawned');
  assert.equal(existsSync(indexer.marker), false, 'the indexer was never spawned');

  const state = await readYaml(path.join(workdir, 'state.yaml'));
  assert.equal(state['source-format'], 'doc');
  assert.equal(state.stages['S1-classify'].status, 'done');
  assert.equal(state.stages['S2-convert'].status, 'done');
  assert.equal(state.stages['S3-split'].status, 'done');
  assert.equal(state.stages['S4-images'].status, 'skipped');
  assert.equal(state.stages['S4-images'].reason, 'no image assets');
  assert.equal(state.stages['S5-fidelity-review'].status, 'done');
  assert.equal(state.stages['S6-acceptance'].status, 'pending', 'capped before S6');
  assert.equal(state.stages['S7-extract'].status, 'pending', 'S7 is pending, not skipped');

  const classify = await readYaml(path.join(workdir, 'classify.yaml'));
  assert.equal(classify['doc-class'], 'A');
  assert.equal(classify['request-variables'].total_pages, 0, 'a page-less outline has zero pages');
  assert.match(classify['request-variables'].content_signals, /^c\d+: /, 'S1 sampled the markdown');

  const registry = await readYaml(path.join(workdir, 'images', 'image-registry.yaml'));
  assert.equal(registry['tool-version'], REGISTRY_TOOL_VERSION);
  assert.deepEqual(registry.images, []);
  assert.equal(registry.stats.total, 0);
  assert.deepEqual(registry.stats['by-format'], {});
  assert.deepEqual(registry.stats.disposition, { converted: 0, textified: 0, kept: 0, removed: 0, review: 0, unclassified: 0, unsupported: 0, byClass: {}, discarded: 0 });

  // S5 rollup: the Office metadata is read from the canonical workdir and recorded in
  // document.yaml, summary.md and every chapter sidecar.
  const meta = await readYaml(path.join(workdir, 'conversion', 'meta.yaml'));
  const document = await readYaml(path.join(workdir, 'document.yaml'));
  assert.equal(document['source-format'], 'doc');
  assert.deepEqual(document.converter, { engine: meta.converter.engine, version: meta.converter.version });
  assert.deepEqual(document.assets, { count: 0 });
  assert.equal(document['ai-status'], 'summarized');
  assert.equal(document.reason, null);

  const summary = await readFile(path.join(workdir, 'summary.md'), 'utf8');
  assert.match(summary, /# Document Summary - Legacy Doc/);
  assert.match(summary, /^## Overview$/m);
  assert.match(summary, /^## Source Document$/m);
  assert.match(summary, /^- Format: doc$/m);
  assert.match(summary, new RegExp(`^- Converter: ${meta.converter.engine} ${meta.converter.version.replace(/\./g, '\\.')}$`, 'm'));
  assert.match(summary, /^- Assets: 0$/m);
  assert.ok(summary.indexOf('## Source Document') < summary.indexOf('## Chapter Summaries'));

  const chapters = await chapterFiles(workdir);
  assert.equal(chapters.length, FIXTURE_CHAPTERS, 'the fixture chapter count is pinned');
  const sidecar = await readYaml(path.join(workdir, 'split', 'chapters', chapters[0].replace(/\.md$/, '.yaml')));
  assert.equal(sidecar['ai-status'], 'summarized');
  assert.equal(sidecar.reason, null);
  assert.equal(sidecar.source.format, 'doc');
  assert.deepEqual(sidecar.source.converter, document.converter);
  assert.equal(sidecar.source.assets, 0);
  assert.equal(sidecar.source.pages, null, 'the native split sidecar stays page-less');

  // S5 fed the document summary markdown sections, never PDF page markers, and the
  // Office metadata reached the prompt.
  const docSummaryCall = fake.requests.find((r) => r.route === '/v1/chat/completions'
    && JSON.stringify(r.body).includes('Per-chapter summaries'));
  assert.ok(docSummaryCall, 'the document summary called the chat route');
  const docText = JSON.stringify(docSummaryCall.body);
  assert.match(docText, /--- section 1 ---/);
  assert.doesNotMatch(docText, /--- page 1 ---/);
  assert.match(docText, /Source format: doc/);
  assert.match(docText, /Converter engine: /);
  assert.match(docText, /Asset count: 0/);

  // Exact chat-completion count: one document-summary call plus one per chapter.
  const chatRequests = fake.requests.filter((r) => r.route === '/v1/chat/completions');
  assert.equal(chatRequests.length, 1 + chapters.length);
  // The classifier route is counted separately, never folded into the chat count.
  assert.equal(fake.requests.filter((r) => r.route === '/v1/systemone').length, 1);
});

test('a legacy document runs to S5 in mechanical mode with an extractive rollup and zero chat calls', async (t) => {
  // Fresh output dir and fresh fake server: this is not a resume of the full run.
  const { workdir, fake, mineru, indexer, result } = await runPipeline(t, {
    extraConfig: ['run:', '  intelligence: mechanical'],
  });

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.equal(existsSync(mineru.marker), false, 'MinerU was never spawned');
  assert.equal(existsSync(indexer.marker), false, 'the indexer was never spawned');

  const state = await readYaml(path.join(workdir, 'state.yaml'));
  assert.equal(state.stages['S5-fidelity-review'].status, 'done');

  const chapters = await chapterFiles(workdir);
  assert.equal(chapters.length, FIXTURE_CHAPTERS);
  const chapterMd = await readFile(path.join(workdir, 'split', 'chapters', chapters[0]), 'utf8');
  const sidecar = await readYaml(path.join(workdir, 'split', 'chapters', chapters[0].replace(/\.md$/, '.yaml')));
  assert.equal(sidecar['ai-status'], 'mechanical');
  assert.equal(sidecar.reason, 'intelligence-profile-mechanical');
  assert.equal(sidecar.source.format, 'doc');
  assert.equal(sidecar.source.assets, 0);
  assert.ok(sidecar.summary.length > 0 && sidecar.summary.length <= 1200, 'bounded extractive summary');
  // Extractive, not generated: the summary sentences are slices of the chapter body.
  const body = chapterMd
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replace(/<a id="[^"]*"><\/a>/g, ' ')
    .split(/\r?\n/)
    .filter((line) => !/^\s{0,3}#{1,6}\s/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ');
  for (const sentence of sidecar.summary.split(/(?<=[.!?。！？])\s+/)) {
    assert.ok(body.includes(sentence.replace(/…$/, '')), `extractive sentence missing from the body: ${sentence.slice(0, 80)}`);
  }

  const document = await readYaml(path.join(workdir, 'document.yaml'));
  assert.equal(document['ai-status'], 'mechanical');
  assert.equal(document.reason, 'intelligence-profile-mechanical');
  assert.equal(document['source-format'], 'doc');
  assert.deepEqual(document.assets, { count: 0 });
  assert.equal(document.converter.engine, sidecar.source.converter.engine);

  const summary = await readFile(path.join(workdir, 'summary.md'), 'utf8');
  assert.match(summary, /^# Document Summary - 47304$/m);
  assert.match(summary, /^## Overview$/m);
  assert.match(summary, /^## Source Document$/m);
  assert.match(summary, /^## Chapter Summaries$/m);
  assert.ok(summary.indexOf('## Overview') < summary.indexOf('## Source Document'));
  assert.ok(summary.indexOf('## Source Document') < summary.indexOf('## Chapter Summaries'));
  // The overview is extracted from the joined chapter summaries.
  const firstSentence = sidecar.summary.split(/(?<=[.!?。！？])\s+/)[0];
  assert.ok(document['summary-md'].includes(firstSentence.slice(0, 50)), 'overview derives from the chapter summaries');

  // Zero chat-completion requests; the classifier route is counted separately and still ran.
  assert.equal(fake.requests.filter((r) => r.route === '/v1/chat/completions').length, 0);
  assert.equal(fake.requests.filter((r) => r.route === '/v1/systemone').length, 1);
});
