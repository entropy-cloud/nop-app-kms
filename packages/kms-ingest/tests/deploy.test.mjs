// tests/deploy.test.mjs — the deployment assets: both platform templates render
// from the real checkout with every machine-specific value substituted, the
// launchd plist lints, the unit carries its required structure, the env template
// cannot be mistaken for a working secret, and the supervised wrapper starts,
// serves, fails closed and stops cleanly.

import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RenderError, renderTemplate } from '../deploy/render.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..');
const DEPLOY_DIR = path.join(PACKAGE_ROOT, 'deploy');
const RENDER = path.join(DEPLOY_DIR, 'render.mjs');
const WRAPPER = path.join(DEPLOY_DIR, 'run-pdf-pipeline.sh');

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pdf-pipeline-deploy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function renderPlatform(t, platform, extra = []) {
  const dir = tempDir(t);
  const out = path.join(dir, 'out');
  const envFile = path.join(dir, 'env');
  writeFileSync(envFile, 'PDF_PIPELINE_TOKEN=\n');
  const logDir = path.join(dir, 'logs');
  const args = [RENDER, '--platform', platform, '--out', out, '--env-file', envFile];
  if (platform === 'launchd') args.push('--log-dir', logDir);
  const result = spawnSync(process.execPath, [...args, ...extra], { encoding: 'utf8' });
  return { dir, out, envFile, logDir, result };
}

test('launchd plist renders from the real checkout and lints', (t) => {
  const { out, envFile, logDir, result } = renderPlatform(t, 'launchd');
  assert.equal(result.status, 0, result.stderr);

  const plistPath = path.join(out, 'com.nop.kms.pdf-pipeline.plist');
  const plist = readFileSync(plistPath, 'utf8');
  assert.ok(!plist.includes('{{'), 'no template token remains');
  assert.match(plist, /<key>Label<\/key>\s*<string>com\.nop\.kms\.pdf-pipeline<\/string>/);
  assert.match(plist, /<key>ProgramArguments<\/key>\s*<array>\s*<string>\/bin\/bash<\/string>/);
  assert.ok(
    plist.includes(`<string>${REPO_ROOT}/packages/kms-ingest/deploy/run-pdf-pipeline.sh</string>`),
  );
  assert.match(plist, /<key>WorkingDirectory<\/key>\s*<string>[^<]+<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(
    plist,
    /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/,
  );
  assert.ok(plist.includes(`<key>PDF_PIPELINE_ENV_FILE</key>\n    <string>${envFile}</string>`));
  const nodeValue = /<key>PDF_PIPELINE_NODE<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  assert.ok(nodeValue, 'PDF_PIPELINE_NODE is present');
  assert.ok(path.isAbsolute(nodeValue), `PDF_PIPELINE_NODE is absolute: ${nodeValue}`);
  assert.ok(plist.includes(`<string>${logDir}/pdf-pipeline.out.log</string>`));
  assert.ok(plist.includes(`<string>${logDir}/pdf-pipeline.err.log</string>`));

  // The renderer creates the log dir the plist points at.
  assert.ok(existsSync(logDir));

  const lint = spawnSync('plutil', ['-lint', plistPath], { encoding: 'utf8' });
  if (lint.error?.code === 'ENOENT') {
    t.skip('plutil is not available');
    return;
  }
  assert.equal(lint.status, 0, lint.stderr);
  assert.match(lint.stdout, /OK$/m);
});

test('launchd plist escapes XML in substituted values', (t) => {
  const { dir } = renderPlatform(t, 'launchd', ['--repo-root', '/tmp/a&b<c']);
  const plistPath = path.join(dir, 'out', 'com.nop.kms.pdf-pipeline.plist');
  const plist = readFileSync(plistPath, 'utf8');
  assert.ok(plist.includes('/tmp/a&amp;b&lt;c'));
  assert.ok(!plist.includes('/tmp/a&b<c'));
});

test('systemd unit renders with the required sections and directives', (t) => {
  const { out, envFile, result } = renderPlatform(t, 'systemd');
  assert.equal(result.status, 0, result.stderr);

  const unit = readFileSync(path.join(out, 'pdf-pipeline.service'), 'utf8');
  assert.ok(!unit.includes('{{'), 'no template token remains');
  for (const section of ['[Unit]', '[Service]', '[Install]']) {
    assert.ok(unit.includes(section), `unit has ${section}`);
  }
  assert.match(unit, /^Description=\S.*$/m);
  assert.match(unit, /^After=network-online\.target$/m);
  assert.match(unit, /^Wants=network-online\.target$/m);
  for (const directive of [
    'Type=simple',
    'Restart=on-failure',
    'RestartSec=5',
    'TimeoutStopSec=60',
    'KillSignal=SIGTERM',
    'NoNewPrivileges=true',
    'PrivateTmp=true',
    'WantedBy=multi-user.target',
  ]) {
    assert.ok(unit.includes(`${directive}\n`), `unit has ${directive}`);
  }
  assert.match(unit, /^User=\S+$/m);
  assert.ok(unit.includes(`WorkingDirectory=${REPO_ROOT}\n`));
  assert.ok(unit.includes(`EnvironmentFile=${envFile}\n`));
  const execStart = /^ExecStart=(.+)$/m.exec(unit)?.[1];
  assert.ok(execStart, 'unit has ExecStart');
  assert.ok(path.isAbsolute(execStart.split(' ')[0]), 'ExecStart node is absolute');
  assert.ok(execStart.endsWith(` ${REPO_ROOT}/packages/kms-ingest/server.mjs serve`));
});

test('a render with no log dir creation leaves it absent', (t) => {
  const { logDir } = renderPlatform(t, 'launchd', ['--no-create-log-dir']);
  assert.equal(existsSync(logDir), false);
});

test('unknown platform, missing arguments and missing values exit 2', (t) => {
  const dir = tempDir(t);
  const cases = [
    ['--platform', 'windows', '--out', path.join(dir, 'a')],
    ['--out', path.join(dir, 'b')],
    ['--platform', 'launchd'],
    ['--platform', 'systemd', '--out', path.join(dir, 'c'), '--node', ''],
  ];
  for (const args of cases) {
    const result = spawnSync(process.execPath, [RENDER, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2, `exit 2 for ${args.join(' ')}: ${result.stderr}`);
  }
});

test('renderTemplate refuses an unknown token or a missing value', () => {
  assert.throws(
    () => renderTemplate('{{UNKNOWN}}', {}),
    (error) => error instanceof RenderError && error.exitCode === 2,
  );
  assert.throws(
    () => renderTemplate('{{NODE}}', { NODE: '' }),
    (error) => error instanceof RenderError && error.exitCode === 2,
  );
  assert.throws(() => renderTemplate('{{lowercase}}', { lowercase: 'x' }), RenderError);
  assert.equal(renderTemplate('{{A}}-{{B}}', { A: 'one', B: 'two' }), 'one-two');
});

test('an unknown template token exits 2 from the CLI', (t) => {
  // The renderer resolves templates beside itself, so a copied renderer plus a
  // deliberately broken template is a real CLI refusal without touching the checkout.
  const dir = tempDir(t);
  const deployCopy = path.join(dir, 'deploy');
  mkdirSync(deployCopy, { recursive: true });
  copyFileSync(RENDER, path.join(deployCopy, 'render.mjs'));
  const template = `${readFileSync(path.join(DEPLOY_DIR, 'launchd.plist.tpl'), 'utf8')}\n{{UNKNOWN}}\n`;
  writeFileSync(path.join(deployCopy, 'launchd.plist.tpl'), template);
  const envFile = path.join(dir, 'env');
  writeFileSync(envFile, '');
  const result = spawnSync(
    process.execPath,
    [
      path.join(deployCopy, 'render.mjs'),
      '--platform',
      'launchd',
      '--out',
      path.join(dir, 'out'),
      '--env-file',
      envFile,
      '--log-dir',
      path.join(dir, 'logs'),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /unknown template token/);
});

test('the env template cannot be mistaken for a working secret', () => {
  const template = readFileSync(path.join(DEPLOY_DIR, 'env.example'), 'utf8');
  // token keys are present but empty, and the generation command is documented
  assert.match(template, /^PDF_PIPELINE_TOKEN=$/m);
  assert.match(template, /^PDF_PIPELINE_TOKEN_PREVIOUS=$/m);
  assert.match(template, /openssl rand -hex 32/);
  assert.equal(/^PDF_PIPELINE_TOKEN(?:_PREVIOUS)?=\S+/m.test(template), false);
  // loopback default plus a commented LAN block
  assert.match(template, /^PDF_PIPELINE_HOST=127\.0\.0\.1$/m);
  assert.match(template, /^# PDF_PIPELINE_HOST=0\.0\.0\.0$/m);
  assert.match(template, /^# PDF_PIPELINE_AUTH_REQUIRED=true$/m);
  assert.match(template, /chmod 600/);
  // optional keys the deployment can set
  for (const key of [
    'PDF_PIPELINE_CONFIG',
    'PDF_PIPELINE_LOG_DIR',
    'PDF_PIPELINE_LOG_LEVEL',
    'PDF_PIPELINE_INGEST_CLI',
    'PDF_PIPELINE_WORKERS',
    'PDF_PIPELINE_DATA_ROOT',
    'PDF_PIPELINE_PORT',
  ]) {
    assert.ok(template.includes(key), `env template documents ${key}`);
  }
});

// --- Phase 2: supervised wrapper proof ---------------------------------------

function writeEnvFile(dir, lines) {
  const file = path.join(dir, 'env');
  writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

function writeIngestStub(dir) {
  const file = path.join(dir, 'ingest-stub.mjs');
  writeFileSync(file, 'process.exit(0);\n');
  return file;
}

// The wrapper execs the service, so the wrapper PID becomes the node PID and
// child.kill(SIGTERM) reaches the service directly.
function spawnWrapper(t, envFile, extraEnv = {}) {
  const child = spawn('bash', [WRAPPER], {
    env: {
      PATH: '/usr/bin:/bin',
      PDF_PIPELINE_ENV_FILE: envFile,
      PDF_PIPELINE_NODE: process.execPath,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { child, stdout: '', stderr: '', exited: null };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    state.stdout += chunk;
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    state.stderr += chunk;
  });
  const done = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      state.exited = { code, signal };
      resolve(state.exited);
    });
  });
  t.after(() => {
    if (state.exited === null) child.kill('SIGKILL');
  });
  return { state, done };
}

async function waitForStarted(state, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const line of state.stderr.split('\n')) {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (parsed.event === 'server.started') return parsed;
    }
    if (state.exited !== null) {
      throw new Error(`wrapper exited (code=${state.exited.code}) before server.started:\n${state.stderr}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`server.started not seen within ${timeoutMs}ms:\n${state.stderr}`);
}

test('the wrapper loads its env file, serves and stops cleanly on SIGTERM', { timeout: 30000 }, async (t) => {
  const dir = tempDir(t);
  const dataRoot = path.join(dir, 'data');
  const ingest = writeIngestStub(dir);
  const envFile = writeEnvFile(dir, [
    'PDF_PIPELINE_HOST=127.0.0.1',
    'PDF_PIPELINE_PORT=0',
    `PDF_PIPELINE_DATA_ROOT=${dataRoot}`,
    `PDF_PIPELINE_INGEST_CLI=${ingest}`,
  ]);
  const { state, done } = spawnWrapper(t, envFile);
  const started = await waitForStarted(state);
  assert.ok(Number.isInteger(started.port) && started.port > 0, 'ephemeral port parsed');

  const base = `http://127.0.0.1:${started.port}`;
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).data.ok, true);
  const capabilities = await fetch(`${base}/r/NopKmsIngestApi__capabilities`);
  assert.equal(capabilities.status, 200);
  assert.equal((await capabilities.json()).data.service, 'pdf-pipeline');

  state.child.kill('SIGTERM');
  const exit = await done;
  assert.deepEqual(exit, { code: 0, signal: null });
  assert.match(state.stderr, /"event":"server\.stopped"/);
  assert.equal(existsSync(path.join(dataRoot, 'server.lock')), false, 'data-root lock is gone');
});

test('a non-loopback bind without auth.required exits 2 through the wrapper', { timeout: 30000 }, async (t) => {
  const dir = tempDir(t);
  const ingest = writeIngestStub(dir);
  const envFile = writeEnvFile(dir, [
    'PDF_PIPELINE_HOST=0.0.0.0',
    'PDF_PIPELINE_PORT=0',
    `PDF_PIPELINE_DATA_ROOT=${path.join(dir, 'data')}`,
    `PDF_PIPELINE_INGEST_CLI=${ingest}`,
  ]);
  const { state, done } = spawnWrapper(t, envFile);
  const exit = await done;
  assert.equal(exit.code, 2);
  assert.match(state.stderr, /auth\.required/);
  assert.equal(state.stderr.includes('server.started'), false, 'never binds');
});

test('a LAN bind with a token and auth.required serves 200/401', { timeout: 30000 }, async (t) => {
  const dir = tempDir(t);
  const ingest = writeIngestStub(dir);
  const token = 'deploy-test-token-0123456789abcdef';
  const envFile = writeEnvFile(dir, [
    'PDF_PIPELINE_HOST=0.0.0.0',
    'PDF_PIPELINE_PORT=0',
    `PDF_PIPELINE_DATA_ROOT=${path.join(dir, 'data')}`,
    `PDF_PIPELINE_INGEST_CLI=${ingest}`,
    `PDF_PIPELINE_TOKEN=${token}`,
    'PDF_PIPELINE_AUTH_REQUIRED=true',
  ]);
  const { state, done } = spawnWrapper(t, envFile);
  const started = await waitForStarted(state);
  const base = `http://127.0.0.1:${started.port}`;

  const authorized = await fetch(`${base}/r/NopKmsIngestApi__queue`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(authorized.status, 200);
  const anonymous = await fetch(`${base}/r/NopKmsIngestApi__queue`);
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get('www-authenticate') ?? '', /Bearer realm="pdf-pipeline"/);

  state.child.kill('SIGTERM');
  assert.deepEqual(await done, { code: 0, signal: null });
});

test('a missing env file is a refusal, never a silent default start', { timeout: 30000 }, async (t) => {
  const dir = tempDir(t);
  const { state, done } = spawnWrapper(t, path.join(dir, 'missing-env'));
  const exit = await done;
  assert.equal(exit.code, 2);
  assert.match(state.stderr, /env file not found/);
  assert.equal(state.stderr.includes('server.started'), false);
});
