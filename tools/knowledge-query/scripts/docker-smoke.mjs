#!/usr/bin/env node
// scripts/docker-smoke.mjs — WI-E2 container smoke: build the image, serve a tiny
// host-built index inside the container, assert /health + /v1/search + /mcp dark-by-default.
// Usage: node scripts/docker-smoke.mjs [--keep]   (report -> test-results/docker-smoke.json)

import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const KEEP = process.argv.includes('--keep');
const results = { started_at: new Date().toISOString(), steps: [], ok: false };
const containerName = 'kqs-smoke';
const smokePort = 18123;
const step = (name, ok, detail = '') => {
  results.steps.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
};

const docker = (args, opts = {}) =>
  spawnSync('docker', args, { encoding: 'utf8', timeout: opts.timeout ?? 300_000, ...opts });

// 1. tiny fixture corpus + host-built index (embedder none; smoke needs no models)
const tmp = mkdtempSync(path.join(tmpdir(), 'kqs-docker-smoke-'));
const doc = path.join(tmp, 'corpus', 'visa', 'core-doc');
const ch = path.join(doc, 'split', 'chapters');
mkdirSync(ch, { recursive: true });
writeFileSync(
  path.join(doc, 'state.yaml'),
  'pipeline: analyzed-pipeline-v1\ntarget: visa/core-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
);
writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
writeFileSync(
  path.join(ch, '001-interchange.md'),
  'The interchange fee table lists chargeback rates per program tier and region for issuers and acquirers.',
);
writeFileSync(
  path.join(ch, '001-interchange.yaml'),
  'seq: 1\nfile: 001-interchange.md\ntitle: Interchange Fee Table\nsummary: fee rates per program\nkeywords: [interchange, fee]\nsource: { pages: [4] }\n',
);
const cfgPath = path.join(tmp, 'config.yaml');
writeFileSync(
  cfgPath,
  [
    'corpus: /data/corpus',
    'index:',
    '  root: /data/index-data',
    'embedding:',
    '  adapter: none',
  ].join('\n'),
);
const hostCfg = path.join(tmp, 'config-host.yaml');
writeFileSync(
  hostCfg,
  [
    `corpus: ${path.join(tmp, 'corpus')}`,
    'index:',
    `  root: ${path.join(tmp, 'index-data')}`,
    'embedding:',
    '  adapter: none',
  ].join('\n'),
);
const built = spawnSync('node', [path.join(PKG, 'index.ts'), '--config', hostCfg, '--json'], {
  encoding: 'utf8',
  cwd: PKG,
  timeout: 120_000,
});
if (!step('host index build', built.status === 0, (built.stderr || '').slice(-200))) {
  finish();
}

// 2. image build; registry-restricted hosts fall back to a locally cached node base
const image = 'kqs:smoke';
let buildR = docker([
  'build',
  '-q',
  '-t',
  image,
  '-f',
  path.join(PKG, 'deploy', 'Dockerfile'),
  PKG,
]);
let baseNote = 'node:25-alpine (default)';
if (buildR.status !== 0) {
  const local = spawnSync('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], {
    encoding: 'utf8',
  });
  const cached = (local.stdout || '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /^node:(2[3-9]|\d{2})-/.test(l));
  if (cached) {
    baseNote = `${cached} (local fallback)`;
    buildR = docker([
      'build',
      '-q',
      '-t',
      image,
      '--build-arg',
      `NODE_IMAGE=${cached}`,
      '-f',
      path.join(PKG, 'deploy', 'Dockerfile'),
      PKG,
    ]);
  }
}
if (
  !step(
    'docker build',
    buildR.status === 0,
    `${baseNote} — ${(buildR.stderr || buildR.stdout || '').slice(-240)}`,
  )
) {
  finish();
}
results.image = image;
results.base = baseNote;

// 3. run + poll health
docker(['rm', '-f', containerName]);
const runR = docker([
  'run',
  '-d',
  '--name',
  containerName,
  '-p',
  `${smokePort}:8120`,
  '-v',
  `${path.join(tmp, 'corpus')}:/data/corpus:ro`,
  '-v',
  `${path.join(tmp, 'index-data')}:/data/index-data:ro`,
  '-v',
  `${cfgPath}:/etc/kqs/config.yaml:ro`,
  image,
]);
if (!step('docker run', runR.status === 0, (runR.stderr || '').slice(-200))) finish();

let healthy = false;
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${smokePort}/health`);
    if (r.ok) {
      const body = await r.json();
      healthy = body?.ok === true && body?.index?.present === true;
      if (healthy) break;
    }
  } catch {
    /* not up yet */
  }
  await new Promise((r) => setTimeout(r, 1000));
}
if (!step('container /health ok + index mounted', healthy)) finish();

// 4. search inside the container
try {
  const r = await fetch(`http://127.0.0.1:${smokePort}/v1/search?q=interchange%20fee&limit=3`);
  const body = await r.json();
  const hit = r.status === 200 && (body.results || []).some((x) => x.doc === 'visa/core-doc');
  step('container /v1/search returns the fixture hit', hit, JSON.stringify(body.results?.[0]?.doc));
} catch (e) {
  step('container /v1/search returns the fixture hit', false, String(e));
}

// 5. /mcp dark by default
try {
  const r = await fetch(`http://127.0.0.1:${smokePort}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  step('container /mcp dark by default (404)', r.status === 404, `status=${r.status}`);
} catch (e) {
  step('container /mcp dark by default (404)', false, String(e));
}

finish();

function finish() {
  results.ok = results.steps.length > 0 && results.steps.every((s) => s.ok);
  results.finished_at = new Date().toISOString();
  const outDir = path.join(PKG, '..', '..', 'test-results');
  mkdirSync(outDir, { recursive: true });
  const out = path.join(
    outDir,
    `docker-smoke-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15)}.json`,
  );
  writeFileSync(out, JSON.stringify(results, null, 1));
  console.log(`\nsmoke ${results.ok ? 'PASS' : 'FAIL'} — report: ${out}`);
  docker(['rm', '-f', containerName]);
  if (!KEEP) rmSync(tmp, { recursive: true, force: true });
  process.exit(results.ok ? 0 : 1);
}
