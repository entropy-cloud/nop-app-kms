// tests/lifecycle.test.mjs — the real entry point on a live port: clean stop on
// SIGTERM/SIGINT, loud pre-bind failures, and in-flight drain of close().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  for (const route of ['/', '/health', '/v1/capabilities', '/openapi.json']) {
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
  const created = await fetch(`${base}/v1/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf', 'x-filename': 'lifecycle.pdf' },
    body: pdf,
  });
  assert.equal(created.status, 202);
  const job = (await created.json()).data.job;

  const deadline = Date.now() + 20000;
  let current = job;
  while (!['succeeded', 'failed', 'cancelled'].includes(current.status) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    current = (await (await fetch(`${base}/v1/jobs/${job.id}`)).json()).data.job;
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
