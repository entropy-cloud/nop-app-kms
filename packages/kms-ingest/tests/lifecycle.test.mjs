// tests/lifecycle.test.mjs — the real entry point on a live port: clean stop on
// SIGTERM/SIGINT, loud pre-bind failures, and in-flight drain of close().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadConfig, PACKAGE_ROOT } from '../src/config.mjs';
import { sendJson } from '../src/envelope.mjs';
import { startServer } from '../src/lifecycle.mjs';

const SERVER = path.join(PACKAGE_ROOT, 'server.mjs');

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'pdf-pipeline-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'data');
  const stubCli = path.join(root, 'ingest-stub.mjs');
  writeFileSync(stubCli, '// stub ingest CLI\n');
  const configFile = path.join(root, 'config.json');
  writeFileSync(configFile, JSON.stringify({ limits: { minFreeBytes: 1 } }));
  return { root, dataRoot, stubCli, configFile };
}

function spawnServe(args, { env } = {}) {
  const child = spawn(process.execPath, [SERVER, 'serve', ...args], {
    cwd: PACKAGE_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(env ? { env } : {}),
  });

  const lines = [];
  let buffer = '';
  let resolveStarted;
  let rejectStarted;
  const started = new Promise((resolve, reject) => {
    resolveStarted = resolve;
    rejectStarted = reject;
  });
  started.catch(() => {});

  const timeout = setTimeout(() => {
    rejectStarted(new Error(`server.started not seen; stderr:\n${lines.join('\n')}`));
  }, 15000);
  timeout.unref();

  const onData = (chunk) => {
    buffer += chunk.toString();
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      lines.push(line);
      let parsed = null;
      try {
        parsed = JSON.parse(line);
      } catch {
        parsed = null;
      }
      if (parsed?.event === 'server.started') {
        clearTimeout(timeout);
        resolveStarted(parsed);
      }
    }
  };
  child.stderr.on('data', onData);
  child.stdout.on('data', () => {});

  const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
  return { child, lines, started, exited };
}

function hasStarted(lines) {
  return lines.some((line) => {
    try {
      return JSON.parse(line).event === 'server.started';
    } catch {
      return false;
    }
  });
}

function hasEvent(lines, event) {
  return lines.some((line) => {
    try {
      return JSON.parse(line).event === event;
    } catch {
      return false;
    }
  });
}

async function assertCleanStop(t, signal) {
  const f = fixture(t);
  const proc = spawnServe([
    '--port',
    '0',
    '--data-root',
    f.dataRoot,
    '--ingest-cli',
    f.stubCli,
    '--config',
    f.configFile,
  ]);
  t.after(() => {
    if (proc.child.exitCode === null) proc.child.kill('SIGKILL');
  });

  const info = await proc.started;
  const base = `http://127.0.0.1:${info.port}`;
  for (const route of ['/', '/health', '/r/NopKmsIngestApi__capabilities', '/openapi.json']) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200, route);
  }

  proc.child.kill(signal);
  const { code } = await proc.exited;
  assert.equal(code, 0);
  assert.ok(hasEvent(proc.lines, 'server.stopped'), 'server.stopped is logged');
  assert.equal(
    existsSync(path.join(f.dataRoot, 'server.lock')),
    false,
    'a clean stop releases the data-root lock',
  );

  // the port is released: a fresh bind on it succeeds
  const fresh = createServer();
  await new Promise((resolve, reject) => {
    fresh.once('error', reject);
    fresh.listen(info.port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => fresh.close(resolve));
}

test('serve serves discovery and stops cleanly on SIGTERM', async (t) => {
  await assertCleanStop(t, 'SIGTERM');
});

test('serve serves discovery and stops cleanly on SIGINT', async (t) => {
  await assertCleanStop(t, 'SIGINT');
});

test('a port already in use fails loudly before server.started', async (t) => {
  const f = fixture(t);
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const port = blocker.address().port;

  const proc = spawnServe([
    '--port',
    String(port),
    '--data-root',
    f.dataRoot,
    '--ingest-cli',
    f.stubCli,
    '--config',
    f.configFile,
  ]);
  const { code } = await proc.exited;
  assert.notEqual(code, 0);
  assert.ok(proc.lines.some((line) => line.includes('EADDRINUSE')), 'bind error is named');
  assert.equal(hasStarted(proc.lines), false);
  assert.equal(
    existsSync(path.join(f.dataRoot, 'server.lock')),
    false,
    'a bind failure releases the data-root lock',
  );
});

test('an invalid config exits 2 before binding', async (t) => {
  const f = fixture(t);
  const badConfig = path.join(f.root, 'bad.json');
  writeFileSync(badConfig, JSON.stringify({ server: { port: 70000 } }));

  const proc = spawnServe([
    '--config',
    badConfig,
    '--data-root',
    f.dataRoot,
    '--ingest-cli',
    f.stubCli,
  ]);
  const { code } = await proc.exited;
  assert.equal(code, 2);
  assert.ok(proc.lines.some((line) => line.includes('invalid-config')));
  assert.equal(hasStarted(proc.lines), false);
});

test('a missing ingest CLI exits non-zero with pipeline-unavailable before server.started', async (t) => {
  const f = fixture(t);
  const proc = spawnServe([
    '--port',
    '0',
    '--data-root',
    f.dataRoot,
    '--ingest-cli',
    path.join(f.root, 'missing-cli.mjs'),
    '--config',
    f.configFile,
  ]);
  const { code } = await proc.exited;
  assert.notEqual(code, 0);
  assert.ok(proc.lines.some((line) => line.includes('pipeline-unavailable')));
  assert.equal(hasStarted(proc.lines), false);
});

test('close drains an in-flight request before resolving', async (t) => {
  const f = fixture(t);
  const { config } = loadConfig({ env: {} });
  config.server.host = '127.0.0.1';
  config.server.port = 0;
  config.server.shutdownGraceMs = 2000;
  config.storage.dataRoot = f.dataRoot;
  config.pipeline.ingestCli = f.stubCli;
  config.limits.minFreeBytes = 0;

  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });

  const routes = [
    {
      method: 'GET',
      path: '/slow',
      operationId: 'slow',
      summary: 'Slow route',
      scope: null,
      tags: ['test'],
      requestContentTypes: [],
      responses: { 200: { description: 'ok', contentTypes: ['application/json'] } },
      handler: async ({ res, requestId }) => {
        markStarted();
        await gate;
        sendJson(res, 200, { drained: true }, requestId);
      },
    },
  ];

  const running = await startServer({ config, log: () => {}, now: Date.now, routes });
  t.after(() => running.close());

  const pending = fetch(`${running.url}/slow`).then(async (response) => ({
    status: response.status,
    body: await response.json(),
  }));

  await started;
  const closing = running.close({ graceMs: 2000 });
  release();

  const { status, body } = await pending;
  assert.equal(status, 200);
  assert.deepEqual(body.data, { drained: true });
  await closing;
});

test('serve runs an uploaded job to success, writes worker.log and stops cleanly', { timeout: 30000 }, async (t) => {
  const f = fixture(t);
  // The scripted ingest CLI: no MinerU or model endpoint is needed.
  const fakeCli = path.join(PACKAGE_ROOT, 'tests', 'fixtures', 'fake-ingest.mjs');
  const proc = spawnServe([
    '--port',
    '0',
    '--data-root',
    f.dataRoot,
    '--ingest-cli',
    fakeCli,
    '--config',
    f.configFile,
  ]);
  t.after(() => {
    if (proc.child.exitCode === null) proc.child.kill('SIGKILL');
  });

  const info = await proc.started;
  const base = `http://127.0.0.1:${info.port}`;
  const pdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
    'latin1',
  );
  const created = await fetch(`${base}/f/upload`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf', 'x-filename': 'lifecycle.pdf' },
    body: pdf,
  });
  assert.equal(created.status, 200);
  const job = (await created.json()).data.job;

  const deadline = Date.now() + 20000;
  let current = job;
  while (!['succeeded', 'failed', 'cancelled'].includes(current.status) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    current = (await (await fetch(`${base}/r/NopKmsIngestApi__job?jobId=${job.id}`)).json()).data.job;
  }
  assert.equal(current.status, 'succeeded', JSON.stringify(current.error));

  const logPath = path.join(f.dataRoot, 'jobs', job.id, 'worker.log');
  assert.ok(existsSync(logPath), 'the worker log exists');
  assert.match(await readFile(logPath, 'utf8'), />>> S0-structure-source/);

  proc.child.kill('SIGTERM');
  const { code } = await proc.exited;
  assert.equal(code, 0);
  assert.equal(existsSync(path.join(f.dataRoot, 'server.lock')), false);
});

test('serve runs a docx and a pdf job, and the docx result carries format and converter', { timeout: 60000 }, async (t) => {
  const f = fixture(t);
  const fakeCli = path.join(PACKAGE_ROOT, 'tests', 'fixtures', 'fake-ingest.mjs');
  const proc = spawnServe([
    '--port',
    '0',
    '--data-root',
    f.dataRoot,
    '--ingest-cli',
    fakeCli,
    '--config',
    f.configFile,
  ]);
  t.after(() => {
    if (proc.child.exitCode === null) proc.child.kill('SIGKILL');
  });

  const info = await proc.started;
  const base = `http://127.0.0.1:${info.port}`;
  const DOCX_TYPE =
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const docxBytes = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from('fake docx payload'),
  ]);
  const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1');

  async function upload(name, bytes, contentType) {
    const response = await fetch(`${base}/f/upload`, {
      method: 'POST',
      headers: { 'content-type': contentType, 'x-filename': name },
      body: bytes,
    });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return JSON.parse(text).data.job;
  }

  async function waitForDone(job) {
    const deadline = Date.now() + 30000;
    let current = job;
    while (!['succeeded', 'failed', 'cancelled'].includes(current.status) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      current = (await (await fetch(`${base}/r/NopKmsIngestApi__job?jobId=${job.id}`)).json()).data.job;
    }
    assert.equal(current.status, 'succeeded', JSON.stringify(current.error));
    return current;
  }

  const docxJob = await upload('drill.docx', docxBytes, DOCX_TYPE);
  const pdfJob = await upload('drill.pdf', pdfBytes, 'application/pdf');
  const docxDone = await waitForDone(docxJob);
  const pdfDone = await waitForDone(pdfJob);

  assert.equal(docxDone.input.format, 'docx');
  assert.equal(docxDone.input.contentType, DOCX_TYPE);
  assert.deepEqual(docxDone.result.converter, { engine: 'fake-docx', version: '1.0' });
  assert.equal(pdfDone.input.format, 'pdf');
  assert.equal(pdfDone.result.converter, null);

  async function download(job, name) {
    const manifest = (await (await fetch(`${base}/r/NopKmsIngestApi__jobFiles?jobId=${job.id}`)).json()).data;
    const response = await fetch(`${base}${manifest.result.value}`);
    assert.equal(response.status, 200);
    const zipPath = path.join(f.root, name);
    writeFileSync(zipPath, Buffer.from(await response.arrayBuffer()));
    return zipPath;
  }

  const pdfZip = await download(pdfDone, 'pdf-result.zip');
  const docxZip = await download(docxDone, 'docx-result.zip');
  for (const zipPath of [pdfZip, docxZip]) {
    const checked = spawnSync('unzip', ['-t', zipPath], { encoding: 'utf8' });
    assert.equal(checked.status, 0, String(checked.stderr));
  }

  const listing = String(spawnSync('unzip', ['-Z1', docxZip], { encoding: 'utf8' }).stdout);
  assert.match(listing, /^conversion\/meta\.yaml$/m);
  assert.match(listing, /^conversion\/full\.md$/m);
  const meta = String(
    spawnSync('unzip', ['-p', docxZip, 'conversion/meta.yaml'], { encoding: 'utf8' }).stdout,
  );
  assert.match(meta, /engine: fake-docx/);
  assert.match(meta, /version: '1\.0'/);

  proc.child.kill('SIGTERM');
  assert.equal((await proc.exited).code, 0);
});

test('mixed-format batch drill: the client uploads docx+pdf and every child ZIP carries its manifest', { timeout: 120000 }, async (t) => {
  const f = fixture(t);
  const fakeCli = path.join(PACKAGE_ROOT, 'tests', 'fixtures', 'fake-ingest.mjs');
  const proc = spawnServe([
    '--port',
    '0',
    '--data-root',
    f.dataRoot,
    '--ingest-cli',
    fakeCli,
    '--config',
    f.configFile,
  ]);
  t.after(() => {
    if (proc.child.exitCode === null) proc.child.kill('SIGKILL');
  });

  const info = await proc.started;
  const base = `http://127.0.0.1:${info.port}`;
  const dir = path.join(f.root, 'mixed');
  mkdirSync(dir, { recursive: true });
  const docxPath = path.join(dir, 'mixed-docx.docx');
  writeFileSync(docxPath, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('fake docx payload')]));
  const pdfPath = path.join(dir, 'mixed-pdf.pdf');
  writeFileSync(pdfPath, Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1'));
  const batchZip = path.join(dir, 'batch.zip');

  // The real client against the live server: one mixed multipart batch, wait
  // and download the grouped ZIP.
  const client = spawnSync(
    process.execPath,
    [
      path.join(PACKAGE_ROOT, 'client.mjs'),
      'upload',
      docxPath,
      pdfPath,
      '--url',
      base,
      '--wait',
      '--download',
      batchZip,
      '--json',
    ],
    { cwd: PACKAGE_ROOT, encoding: 'utf8', timeout: 90000 },
  );
  assert.equal(client.status, 0, client.stderr);
  if (process.env.DEBUG_CLIENT) process.stderr.write('CLIENT STDOUT: ' + client.stdout.slice(0, 300) + ' ...TAIL... ' + client.stdout.slice(-400) + '\n');
  const payload = JSON.parse(client.stdout);
  assert.equal(payload.batch.status, 'succeeded');
  assert.equal(payload.batch.counts.total, 2);
  assert.equal(payload.download.path, batchZip);

  const formats = [];
  for (const child of payload.batch.jobs) {
    const job = (await (await fetch(`${base}/r/NopKmsIngestApi__job?jobId=${child.id}`)).json()).data.job;
    assert.equal(job.status, 'succeeded', JSON.stringify(job.error));
    formats.push(job.input.format);

    const childManifest = (await (await fetch(`${base}/r/NopKmsIngestApi__jobFiles?jobId=${child.id}`)).json()).data;
    const response = await fetch(`${base}${childManifest.result.value}`);
    assert.equal(response.status, 200);
    const zipPath = path.join(dir, `${child.id}.zip`);
    writeFileSync(zipPath, Buffer.from(await response.arrayBuffer()));
    const manifestText = String(
      spawnSync('unzip', ['-p', zipPath, '_pipeline/manifest.json'], { encoding: 'utf8' }).stdout,
    );
    const manifest = JSON.parse(manifestText);
    assert.equal(manifest.input.format, job.input.format);
    assert.equal(manifest.jobId, child.id);
    if (job.input.format === 'docx') {
      assert.deepEqual(manifest.converter, { engine: 'fake-docx', version: '1.0' });
      assert.ok(manifest.assets.count >= 0);
    } else {
      assert.equal(manifest.converter, null);
    }
  }
  assert.deepEqual(formats.sort(), ['docx', 'pdf']);

  const names = String(spawnSync('unzip', ['-Z1', batchZip], { encoding: 'utf8' }).stdout)
    .split('\n')
    .filter((name) => name !== '');
  assert.ok(names.includes('_pipeline/batch-manifest.json'));
  // The grouped ZIP has no per-job manifests: each child's manifest lives only
  // in that child's own ZIP.
  assert.equal(names.includes('_pipeline/manifest.json'), false);
  for (const child of payload.batch.jobs) {
    const prefix = `jobs/${child.target}-${child.id.slice(-8)}/`;
    assert.ok(names.some((name) => name.startsWith(prefix)), `${prefix} in ${names.join(',')}`);
  }

  proc.child.kill('SIGTERM');
  assert.equal((await proc.exited).code, 0);
});

test('a second server on the same data root exits 2 without starting', async (t) => {
  const f = fixture(t);
  const args = [
    '--port',
    '0',
    '--data-root',
    f.dataRoot,
    '--ingest-cli',
    f.stubCli,
    '--config',
    f.configFile,
  ];
  const first = spawnServe(args);
  t.after(() => {
    if (first.child.exitCode === null) first.child.kill('SIGKILL');
  });
  await first.started;

  const second = spawnServe(args);
  const { code } = await second.exited;
  assert.equal(code, 2);
  assert.equal(hasStarted(second.lines), false);
  assert.ok(
    second.lines.some((line) => line.includes('server.lock-held')),
    `lock error is logged; stderr:\n${second.lines.join('\n')}`,
  );

  first.child.kill('SIGTERM');
  assert.equal((await first.exited).code, 0);
});

// The token variables are cleared unless a case sets them: a developer shell
// with a token must not change the bind-rule outcome.
function childEnv(tokens = {}) {
  const env = { ...process.env };
  delete env.PDF_PIPELINE_TOKEN;
  delete env.PDF_PIPELINE_TOKEN_PREVIOUS;
  return { ...env, ...tokens };
}

test('a non-loopback bind without a resolved token refuses to start', { timeout: 20000 }, async (t) => {
  const f = fixture(t);
  const proc = spawnServe(
    [
      '--host',
      '0.0.0.0',
      '--port',
      '0',
      '--data-root',
      f.dataRoot,
      '--ingest-cli',
      f.stubCli,
      '--config',
      f.configFile,
    ],
    { env: childEnv() },
  );
  const { code } = await proc.exited;
  assert.equal(code, 2);
  assert.ok(
    proc.lines.some((line) => line.includes('auth.required')),
    `the refusal names auth.required; stderr:\n${proc.lines.join('\n')}`,
  );
  assert.equal(hasStarted(proc.lines), false);
});

test('a loopback bind runs without any token', { timeout: 20000 }, async (t) => {
  const f = fixture(t);
  const proc = spawnServe(
    [
      '--port',
      '0',
      '--data-root',
      f.dataRoot,
      '--ingest-cli',
      f.stubCli,
      '--config',
      f.configFile,
    ],
    { env: childEnv() },
  );
  t.after(() => {
    if (proc.child.exitCode === null) proc.child.kill('SIGKILL');
  });
  const info = await proc.started;
  assert.ok(info.port > 0);
  // One request proves the server is really serving before the stop; it also
  // closes the tiny window between `server.started` and the signal handlers.
  assert.equal((await fetch(`http://127.0.0.1:${info.port}/health`)).status, 200);
  proc.child.kill('SIGTERM');
  assert.equal((await proc.exited).code, 0);
});

test('a non-loopback bind with auth.required and a resolved token starts and stops', { timeout: 20000 }, async (t) => {
  const f = fixture(t);
  const lanConfig = path.join(f.root, 'lan.json');
  writeFileSync(
    lanConfig,
    JSON.stringify({ auth: { required: true }, limits: { minFreeBytes: 1 } }),
  );
  const proc = spawnServe(
    [
      '--host',
      '0.0.0.0',
      '--port',
      '0',
      '--data-root',
      f.dataRoot,
      '--ingest-cli',
      f.stubCli,
      '--config',
      lanConfig,
    ],
    { env: childEnv({ PDF_PIPELINE_TOKEN: 'tok' }) },
  );
  t.after(() => {
    if (proc.child.exitCode === null) proc.child.kill('SIGKILL');
  });
  const info = await proc.started;
  assert.equal((await fetch(`http://127.0.0.1:${info.port}/health`)).status, 200);
  proc.child.kill('SIGTERM');
  assert.equal((await proc.exited).code, 0);
});


test('callbacks enabled without a secret exits 2 before binding', async (t) => {
  const f = fixture(t);
  const callbackConfig = path.join(f.root, 'callbacks.json');
  writeFileSync(
    callbackConfig,
    JSON.stringify({ callbacks: { enabled: true, allowedHosts: ['127.0.0.1'] }, limits: { minFreeBytes: 1 } }),
  );
  const env = { ...process.env };
  delete env.PDF_PIPELINE_CALLBACK_SECRET;

  const proc = spawnServe(
    ['--config', callbackConfig, '--data-root', f.dataRoot, '--ingest-cli', f.stubCli],
    { env },
  );
  const { code } = await proc.exited;
  assert.equal(code, 2);
  assert.ok(proc.lines.some((line) => line.includes('invalid-config')));
  assert.ok(proc.lines.some((line) => line.includes('callbacks.secretEnv')));
  assert.equal(hasStarted(proc.lines), false);
});

test('check-config reports callback resolution without the secret value', async (t) => {
  const f = fixture(t);
  const callbackConfig = path.join(f.root, 'callbacks.json');
  writeFileSync(
    callbackConfig,
    JSON.stringify({ callbacks: { enabled: true, allowedHosts: ['127.0.0.1'] }, limits: { minFreeBytes: 1 } }),
  );
  const args = [
    SERVER,
    'check-config',
    '--config',
    callbackConfig,
    '--data-root',
    f.dataRoot,
    '--ingest-cli',
    f.stubCli,
  ];

  const withSecret = spawnSync(process.execPath, args, {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
    env: { ...process.env, PDF_PIPELINE_CALLBACK_SECRET: 'super-secret-value' },
  });
  assert.equal(withSecret.status, 0, withSecret.stderr);
  assert.match(withSecret.stderr, /callbacks enabled=true secretPresent=true/);
  assert.equal(`${withSecret.stdout}${withSecret.stderr}`.includes('super-secret-value'), false);

  const env = { ...process.env };
  delete env.PDF_PIPELINE_CALLBACK_SECRET;
  const withoutSecret = spawnSync(process.execPath, args, { cwd: PACKAGE_ROOT, encoding: 'utf8', env });
  assert.equal(withoutSecret.status, 2);
  assert.match(withoutSecret.stderr, /callbacks enabled=true secretPresent=false/);
  assert.match(withoutSecret.stderr, /invalid-config at callbacks\.secretEnv/);
});

// --- M3-WI10: restart/resume, running cancel and concurrency drills ---------

const FAKE_CLI = path.join(PACKAGE_ROOT, 'tests', 'fixtures', 'fake-ingest.mjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function drillConfig(t, dir, value) {
  const file = path.join(dir, `drill-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

function fakeEnv(t, markerDir, extra = {}) {
  const env = childEnv();
  env.FAKE_INGEST_MARKER_DIR = markerDir;
  for (const [key, value] of Object.entries(extra)) env[key] = String(value);
  t.after(() => {
    for (const key of Object.keys(extra)) delete env[key];
  });
  return env;
}

function readMarkers(markerDir, kind) {
  if (!existsSync(markerDir)) return [];
  const out = [];
  for (const name of readdirSync(markerDir).filter((entry) => entry.endsWith(`-${kind}.json`))) {
    try {
      out.push(JSON.parse(readFileSync(path.join(markerDir, name), 'utf8')));
    } catch {
      // A marker caught mid-write is simply not ready yet; waitForMarkers retries.
    }
  }
  return out;
}

async function waitForMarkers(markerDir, kind, count, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = readMarkers(markerDir, kind);
    if (found.length >= count) return found;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${count} ${kind} marker(s) in ${markerDir}`);
}

function killMarkerPid(marker) {
  if (!marker?.pid) return;
  try {
    process.kill(marker.pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

async function uploadPdf(base, name = 'drill.pdf', content = null) {
  const pdf = content ?? Buffer.from(`%PDF-1.4\n% ${name}\n%%EOF\n`);
  const created = await fetch(`${base}/f/upload`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf', 'x-filename': name },
    body: pdf,
  });
  const text = await created.text();
  assert.equal(created.status, 200, text);
  return JSON.parse(text).data.job;
}

async function getJob(base, id) {
  const response = await fetch(`${base}/r/NopKmsIngestApi__job?jobId=${encodeURIComponent(id)}`, {
    signal: AbortSignal.timeout(10000),
  });
  return (await response.json()).data.job;
}

// One owner for a drill server: graceful stop first, SIGKILL only when it does
// not exit in time, so no hold child is left behind.
async function stopSpawned(proc, { graceMs = 10000 } = {}) {
  if (!proc || proc.child.exitCode !== null || proc.child.signalCode !== null) return;
  proc.child.kill('SIGTERM');
  const outcome = await Promise.race([proc.exited, sleep(graceMs).then(() => 'timeout')]);
  if (outcome === 'timeout') proc.child.kill('SIGKILL');
}

async function waitForJobState(base, id, predicate, { timeout = 30000, label = 'job state' } = {}) {
  const deadline = Date.now() + timeout;
  let job = null;
  while (Date.now() < deadline) {
    job = await getJob(base, id);
    if (predicate(job)) return job;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify(job)}`);
}

async function waitFor(predicate, { timeout = 15000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('restart recovery marks a running job worker-lost, retry resumes with --resume', { timeout: 120000 }, async (t) => {
  const f = fixture(t);
  const markerDir = path.join(f.root, 'markers');
  const configFile = drillConfig(t, f.root, {
    limits: { minFreeBytes: 1, maxJobDurationMs: 600000 },
    workers: { concurrency: 1, killGraceMs: 500, pollMs: 50, idlePollMs: 50 },
  });
  const env = fakeEnv(t, markerDir, { FAKE_INGEST_MODE: 'hold' });
  const args = ['--port', '0', '--data-root', f.dataRoot, '--ingest-cli', FAKE_CLI, '--config', configFile];
  const statePath = (id) => path.join(f.dataRoot, 'jobs', id, 'work', 'drill-c', 'state.yaml');

  const first = spawnServe(args, { env });
  const info = await first.started;
  const job = await uploadPdf(`http://127.0.0.1:${info.port}`, 'drill-c.pdf');
  // The start marker is written before the workdir: wait for state.yaml too,
  // or recovery would judge the job non-resumable.
  await waitFor(() => existsSync(statePath(job.id)), { label: 'the held workdir state.yaml' });
  const [held] = await waitForMarkers(markerDir, 'start', 1);

  // kill -9 the server: the hold child is orphaned, identified by its marker pid.
  first.child.kill('SIGKILL');
  await first.exited;
  killMarkerPid(held);

  const restarted = spawnServe(args, { env });
  try {
    const info2 = await restarted.started;
  const base = `http://127.0.0.1:${info2.port}`;

  const lost = await waitForJobState(base, job.id, (current) => current.status === 'failed', {
    timeout: 30000,
    label: 'worker-lost recovery',
  });
  assert.equal(lost.error.reason, 'worker-lost');
  assert.equal(lost.error.details.resumable, true);

  const retried = await fetch(`${base}/r/NopKmsIngestApi__retryJob`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jobId: job.id }),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(retried.status, 200);

  // The fake CLI writes its parsed --resume into state.yaml.
  await waitFor(
    async () => {
      try {
        return (await readFile(statePath(job.id), 'utf8')).includes('resume: true');
      } catch {
        return false;
      }
    },
    { timeout: 60000, label: 'the retried child running with --resume' },
  );
  } finally {
    await stopSpawned(restarted);
    for (const marker of readMarkers(markerDir, 'start')) killMarkerPid(marker);
  }
});

test('running cancel: DELETE requests cancellation and the worker completes it', { timeout: 60000 }, async (t) => {
  const f = fixture(t);
  const markerDir = path.join(f.root, 'markers');
  const configFile = drillConfig(t, f.root, {
    limits: { minFreeBytes: 1, maxJobDurationMs: 600000 },
    workers: { concurrency: 1, killGraceMs: 500, pollMs: 50, idlePollMs: 50 },
  });
  const env = fakeEnv(t, markerDir, {
    FAKE_INGEST_MODE: 'hang',
    FAKE_INGEST_IGNORE_TERM: '1',
  });
  const proc = spawnServe(
    ['--port', '0', '--data-root', f.dataRoot, '--ingest-cli', FAKE_CLI, '--config', configFile],
    { env },
  );
  try {
    const info = await proc.started;
    const base = `http://127.0.0.1:${info.port}`;
    const job = await uploadPdf(base, 'drill-d.pdf');
    await waitForMarkers(markerDir, 'start', 1);

    const deleted = await fetch(`${base}/r/NopKmsIngestApi__cancelJob`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId: job.id }),
    });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).data.job.cancelRequested, true);

    const startedAt = Date.now();
    const cancelled = await waitForJobState(
      base,
      job.id,
      (current) => current.status === 'cancelled',
      { timeout: 500 + 10000, label: 'running cancel' },
    );
    assert.ok(Date.now() - startedAt <= 500 + 10000);
    assert.equal(cancelled.error.details.actor, 'api');
    assert.equal(
      existsSync(path.join(f.dataRoot, 'jobs', job.id, 'work', 'drill-d', 'term-received')),
      true,
      'the child received SIGTERM before SIGKILL',
    );
  } finally {
    await stopSpawned(proc);
  }
});

test('concurrency: two hold jobs run in parallel and the third stays queued', { timeout: 90000 }, async (t) => {
  const f = fixture(t);
  const markerDir = path.join(f.root, 'markers');
  const configFile = drillConfig(t, f.root, {
    limits: { minFreeBytes: 1, maxJobDurationMs: 600000 },
    workers: { concurrency: 2, killGraceMs: 500, pollMs: 50, idlePollMs: 50 },
  });
  const env = fakeEnv(t, markerDir, { FAKE_INGEST_MODE: 'hold' });
  const proc = spawnServe(
    ['--port', '0', '--data-root', f.dataRoot, '--ingest-cli', FAKE_CLI, '--config', configFile],
    { env },
  );
  try {
    const info = await proc.started;
    const base = `http://127.0.0.1:${info.port}`;

    const jobs = [];
    for (const name of ['drill-e1.pdf', 'drill-e2.pdf', 'drill-e3.pdf']) {
      jobs.push(await uploadPdf(base, name));
    }

    const starts = (await waitForMarkers(markerDir, 'start', 2, { timeout: 20000 })).sort(
      (a, b) => a.at - b.at,
    );
    // Both children are alive at the same time: the later start happened while
    // the earlier one was still running, and both pids answer signal 0.
    for (const marker of starts) process.kill(marker.pid, 0);
    assert.ok(starts[1].at >= starts[0].at, 'the markers overlap in time');

    const workers = (
      await (
        await fetch(`${base}/r/NopKmsIngestApi__workers`, { signal: AbortSignal.timeout(10000) })
      ).json()
    ).data;
    assert.equal(workers.busy, 2);

    const third = jobs[2];
    const queued = await waitForJobState(
      base,
      third.id,
      (current) => current.status === 'queued',
      { timeout: 10000, label: 'the third job queued' },
    );
    assert.equal(queued.status, 'queued');
  } finally {
    // The body owns its server: a completed or failed drill never leaves a
    // hold child (or its pipes) behind, independently of the hook machinery.
    await stopSpawned(proc);
    for (const marker of readMarkers(markerDir, 'start')) killMarkerPid(marker);
  }
});
