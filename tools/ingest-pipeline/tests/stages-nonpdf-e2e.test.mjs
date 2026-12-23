// tests/stages-nonpdf-e2e.test.mjs — one converted source through the real CLI to S5.
//
// The whole non-PDF chain runs over the legacy .doc fixture with a local dual-route
// fake server: /v1/systemone answers the classifier and /v1/chat/completions answers
// the summarizer (naming is disabled, so the namer is never reached). No real model
// endpoint is touched. A MinerU sentinel and an indexer sentinel prove that neither
// the PDF converter nor the retrieval handoff is spawned.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

test('a legacy document runs to S5 with recorded reasons and no MinerU/PDF/index access', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nonpdf-e2e-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'out');
  const fake = await startFakeServer(t);
  const mineru = await sentinel(dir, 'mineru');
  const indexer = await sentinel(dir, 'indexer');

  const config = path.join(dir, 'config.yaml');
  await writeFile(config, [
    'pipeline:',
    '  naming:',
    '    enabled: false',
    '  summaries:',
    '    first-pages: 1',
    'retrieval:',
    '  index: false',
    `  command: node ${indexer.cli}`,
    '',
  ].join('\n'));

  const result = await runCli(
    ['--input', path.join(FIXTURES, 'doc', '47304.doc'), '--output', output, '--config', config],
    { env: { OMLX_URL: fake.url, MINERU_CLI: mineru.cli } },
  );

  assert.equal(result.code, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  assert.match(result.stdout, /non-PDF source: capping at S5 until S6 acceptance is adapted/);
  assert.match(result.stdout, /non-PDF source: already converted by the source adapter; MinerU not called/);
  assert.match(result.stdout, /retrieval handoff skipped: .*retrieval\.index: false/);
  assert.equal(existsSync(mineru.marker), false, 'MinerU was never spawned');
  assert.equal(existsSync(indexer.marker), false, 'the indexer was never spawned');

  const workdir = path.join(output, '47304');
  const state = parseYaml(await readFile(path.join(workdir, 'state.yaml'), 'utf8'));
  assert.equal(state['source-format'], 'doc');
  assert.equal(state.stages['S1-classify'].status, 'done');
  assert.equal(state.stages['S2-convert'].status, 'done');
  assert.equal(state.stages['S3-split'].status, 'done');
  assert.equal(state.stages['S4-images'].status, 'skipped');
  assert.equal(state.stages['S4-images'].reason, 'no image assets');
  assert.equal(state.stages['S5-fidelity-review'].status, 'done');
  assert.equal(state.stages['S6-acceptance'].status, 'pending', 'capped before S6');
  assert.equal(state.stages['S7-extract'].status, 'pending', 'S7 is pending, not skipped');

  const classify = parseYaml(await readFile(path.join(workdir, 'classify.yaml'), 'utf8'));
  assert.equal(classify['doc-class'], 'A');
  assert.equal(classify['request-variables'].total_pages, 0, 'a page-less outline has zero pages');
  assert.match(classify['request-variables'].content_signals, /^c\d+: /, 'S1 sampled the markdown');

  const registry = parseYaml(await readFile(path.join(workdir, 'images', 'image-registry.yaml'), 'utf8'));
  assert.equal(registry['tool-version'], REGISTRY_TOOL_VERSION);
  assert.deepEqual(registry.images, []);
  assert.equal(registry.stats.total, 0);
  assert.deepEqual(registry.stats['by-format'], {});
  assert.deepEqual(registry.stats.disposition, { converted: 0, textified: 0, kept: 0, removed: 0, review: 0, unclassified: 0, unsupported: 0, byClass: {}, discarded: 0 });

  const summary = await readFile(path.join(workdir, 'summary.md'), 'utf8');
  assert.match(summary, /# Document Summary - Legacy Doc/);
  assert.match(summary, /## Chapter Summaries/);

  // S5 fed the document summary markdown sections, never PDF page markers.
  const docSummaryCall = fake.requests.find((r) => r.route === '/v1/chat/completions'
    && !JSON.stringify(r.body).includes('Chapter title:'));
  assert.ok(docSummaryCall, 'the document summary called the chat route');
  const docText = JSON.stringify(docSummaryCall.body);
  assert.match(docText, /--- section 1 ---/);
  assert.doesNotMatch(docText, /--- page 1 ---/);

  // Both routes were reached: the classifier once, the summarizer for the doc summary.
  assert.equal(fake.requests.filter((r) => r.route === '/v1/systemone').length, 1);
  assert.ok(fake.requests.some((r) => r.route === '/v1/chat/completions'));
});
