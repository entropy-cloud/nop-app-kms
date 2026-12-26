// tests/deploy.drill.test.mjs — M2-WI3 Phase 2: the FULL deployment drill
// against a real pack:dist artifact, installed into a temp dir:
//   install → bin/kms serve start --confirm (random high port, temp data roots,
//   test token) → /health + 401/200 boundary → one canonical query + one
//   canonical ingest (fake-ingest fixture: no MinerU / model deps) → local CLI
//   → stop → port/lock release re-verified.
// Never touches production ports (8120/8130) or production data.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PACK = path.join(WS_ROOT, 'packages', 'kms-app', 'scripts', 'pack-dist.mjs');

function portOpen(port, timeoutMs = 1500) {
  return new Promise((resolvePromise) => {
    const socket = connect({ port, host: '127.0.0.1' });
    const settle = (result) => {
      socket.destroy();
      resolvePromise(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => settle(true));
    socket.once('timeout', () => settle(false));
    socket.once('error', () => settle(false));
  });
}

function corpusFixture(root) {
  // Same analyzed-corpus shape the conformance/parity rigs use.
  const doc = path.join(root, 'org-b', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'JSON-CODE is a special register.\n\n<a id="pdf-page-47"></a>\n\n01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0.\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: JSON-CODE\npages: [47, 47]\nsummary: JSON-CODE definition\nkeywords: [json, register]\nsource: { pages: [47, 47] }\n',
  );
  const docFile = path.join(root, 'drill.md');
  writeFileSync(docFile, '# drill doc\n\nJSON-CODE is a special register.\n');
  return docFile;
}

test('deploy.drill: install artifact → serve → canonical query + ingest → CLI → stop', { timeout: 900_000 }, async (t) => {
  // --- 0. pack + "install" (copy into a separate clean dir, like a deploy step) ---
  const packed = mkdtempSync(path.join(tmpdir(), 'kms-deploy-pack-'));
  const install = mkdtempSync(path.join(tmpdir(), 'kms-deploy-install-'));
  const corpusRoot = mkdtempSync(path.join(tmpdir(), 'kms-deploy-corpus-'));
  const indexRoot = mkdtempSync(path.join(tmpdir(), 'kms-deploy-index-'));
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'kms-deploy-data-'));
  t.after(() => {
    // Safety net: if the body failed after start, stop and clean.
    spawnSync(process.execPath, [path.join(install, 'bin', 'kms'), 'serve', 'stop', '--confirm'], {
      env, timeout: 60_000,
    });
    for (const dir of [packed, install, corpusRoot, indexRoot, dataRoot]) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const pack = spawnSync('node', [PACK, '--out', packed], { cwd: WS_ROOT, encoding: 'utf8', timeout: 840_000 });
  assert.equal(pack.status, 0, `pack-dist failed:\n${pack.stdout}\n${pack.stderr}`);
  cpSync(packed, install, { recursive: true });
  const KMS = path.join(install, 'bin', 'kms');

  const docFile = corpusFixture(corpusRoot);
  // Build a temp index with the artifact's own indexer (same one `kq index` runs).
  const cfgPath = path.join(corpusRoot, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${corpusRoot}`,
      'index:',
      `  root: ${indexRoot}`,
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );
  const indexRun = spawnSync(
    process.execPath,
    [path.join(install, 'kms-app', 'packages', 'kms-search', 'index.ts'), '--root', corpusRoot, '--config', cfgPath, '--json'],
    { cwd: install, encoding: 'utf8', timeout: 300_000 },
  );
  assert.equal(indexRun.status, 0, `artifact index build failed:\n${indexRun.stdout}\n${indexRun.stderr}`);

  // --- 1. serve start on a random high port with temp roots + test token ---
  const port = 25000 + Math.floor(Math.random() * 20000);
  const TOKEN = 'deploy-drill-token';
  const FAKE_INGEST = path.join(install, 'kms-app', 'packages', 'kms-ingest', 'tests', 'fixtures', 'fake-ingest.mjs');
  const env = {
    ...process.env,
    KMS_PORT: String(port),
    KMS_TOKEN: TOKEN,
    KMS_INGEST_DATA_ROOT: dataRoot,
    KMS_SEARCH_INDEX_ROOT: indexRoot,
    KMS_SEARCH_ROOT: corpusRoot,
    PDF_PIPELINE_INGEST_CLI: FAKE_INGEST,
  };
  const run = (args) => spawnSync(process.execPath, [KMS, ...args], { cwd: install, env, encoding: 'utf8', timeout: 120_000 });

  const start = run(['serve', 'start', '--confirm']);
  assert.equal(start.status, 0, `serve start failed: ${start.stdout} ${start.stderr}`);

  const base = `http://127.0.0.1:${port}`;
  const authed = { Authorization: `Bearer ${TOKEN}` };

  // --- 2. /health 200 + 401 boundary ---
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);

  const noToken = await fetch(`${base}/r/NopKmsSearchApi__search?q=x`);
  assert.equal(noToken.status, 401, 'canonical search without a token must 401');
  const wrongToken = await fetch(`${base}/r/NopKmsSearchApi__search?q=x`, {
    headers: { Authorization: 'Bearer not-the-token' },
  });
  assert.equal(wrongToken.status, 401, 'canonical search with a wrong token must 401');

  // --- 3. one canonical query against the temp index ---
  const search = await fetch(`${base}/r/NopKmsSearchApi__search?q=${encodeURIComponent('JSON-CODE')}&limit=5`, {
    headers: authed,
  });
  if (search.status !== 200) assert.fail(`canonical search failed: ${await search.text()}`);
  const searchBody = await search.json();
  assert.equal(searchBody.status, 0, JSON.stringify(searchBody).slice(0, 400));
  assert.ok(searchBody.data.total > 0, 'canonical search hits the built index');

  // --- 4. one canonical ingest (fake pipeline, no MinerU/model deps) ---
  const form = new FormData();
  form.append('file', new File([await import('node:fs').then((m) => m.readFileSync(docFile))], 'drill.md'));
  const upload = await fetch(`${base}/f/upload?until=S6`, { method: 'POST', headers: authed, body: form });
  if (upload.status !== 200) assert.fail(`canonical upload failed: ${await upload.text()}`);
  const uploadBody = await upload.json();
  assert.equal(uploadBody.status, 0, JSON.stringify(uploadBody).slice(0, 400));
  const jobId = uploadBody.data.jobId ?? uploadBody.data.job?.id;
  assert.ok(jobId, 'upload returns a job id');
  const wait = await fetch(`${base}/r/NopKmsIngestApi__waitJob?jobId=${encodeURIComponent(jobId)}&timeout=90`, {
    headers: authed,
  });
  if (wait.status !== 200) assert.fail(`waitJob failed: ${await wait.text()}`);
  const waitBody = await wait.json();
  assert.equal(waitBody.status, 0, JSON.stringify(waitBody).slice(0, 400));
  assert.equal(waitBody.data.job.status, 'succeeded', JSON.stringify(waitBody.data.job).slice(0, 400));

  // findJobs sees the job (same core the migrated-task proof uses).
  const findJobs = await fetch(`${base}/r/NopKmsIngestApi__findJobs?limit=10`, { headers: authed });
  assert.equal(findJobs.status, 200);
  const jobsBody = await findJobs.json();
  assert.equal(jobsBody.status, 0);
  const listedJobs = jobsBody.data.jobs ?? jobsBody.data.items ?? [];
  assert.ok(listedJobs.some((j) => j.id === jobId), 'findJobs lists the ingested job');

  // --- 5. local CLI from the installed artifact (no server dependency) ---
  const cli = spawnSync(
    process.execPath,
    [KMS, 'search', 'JSON-CODE', '--index-root', indexRoot, '--corpus', corpusRoot, '--limit', '5'],
    { cwd: install, env: { ...process.env, KMS_TOKEN: TOKEN }, encoding: 'utf8', timeout: 120_000 },
  );
  assert.equal(cli.status, 0, `local CLI search failed: ${cli.stdout} ${cli.stderr}`);
  const cliResult = JSON.parse(cli.stdout);
  assert.ok(cliResult.total > 0, 'local CLI search hits the index');

  // --- 6. stop: REAL stop with port + lock release re-verified ---
  const stop = run(['serve', 'stop', '--confirm']);
  assert.equal(stop.status, 0, `serve stop failed: ${stop.stdout} ${stop.stderr}`);
  assert.match(stop.stdout, /port \d+ freed/);
  assert.match(stop.stdout, /data-root lock released/);
  assert.equal(!(await portOpen(port)), true, 'the port is closed after stop');
  const status = run(['serve', 'status', '--confirm']);
  assert.equal(status.status, 3, 'serve status reports not-running after stop');
});
