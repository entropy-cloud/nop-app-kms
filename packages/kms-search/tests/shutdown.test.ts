// tests/shutdown.test.ts — WI-O1 graceful shutdown + rotating file log: SIGTERM stops
// the serve process with exit 0 (drain cap bounded), and KQS_LOG_DIR produces the daily
// server.log-<date> file with mirrored, redacted lines.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
  readFileSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';

async function startServe(t: any, env: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-shutdown-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-b', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(path.join(ch, '001-fee.md'), 'The sync window table lists rates per program tier.');
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nsummary: fee rates\nkeywords: [fee]\nsource: { pages: [4] }\n',
  );
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\nserver:\n  port: 8231\n`,
  );
  await indexMain(['--root', root, '--config', cfgPath, '--json']);
  // --port 0 binds an ephemeral port (bypasses config validation AFTER load)
  const proc = spawn(
    process.execPath,
    ['server.ts', 'serve', '--root', root, '--config', cfgPath, '--port', '0'],
    {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const stderr: string[] = [];
  let port = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d: any) => {
    stderr.push(String(d));
    const m = String(d).match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
    if (m) port = m[1];
  });
  // wait for readiness
  for (let i = 0; i < 100 && !port; i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(port, `server became ready (stderr: ${stderr.join('').slice(0, 200)})`);
  return { proc, url: `http://127.0.0.1:${port}`, root };
}

void test('SIGTERM drains and exits 0; KQS_LOG_DIR gets the daily rotating file', async (t) => {
  const logDir = path.join(tmpdir(), `kqs-logdir-${Date.now()}`);
  t.after(() => {
    rmSync(logDir, { recursive: true, force: true });
  });
  const { proc, url } = await startServe(t, { KQS_LOG_DIR: logDir });
  const health = await fetch(`${url}/health`);
  assert.equal(health.status, 200);
  await new Promise((r) => setTimeout(r, 100)); // let the log line flush
  const done = new Promise<number>((resolve) =>
    proc.on('exit', (code) => {
      resolve(code ?? -1);
    }),
  );
  proc.kill('SIGTERM');
  const code = await Promise.race([
    done,
    new Promise<number>((resolve) =>
      setTimeout(() => {
        resolve(-99);
      }, 8000),
    ),
  ]);
  assert.equal(code, 0, 'graceful SIGTERM exits 0 within the drain cap');
  // rotating file: server.log-<UTC day> exists and mirrors the serve lines
  assert.ok(existsSync(logDir), 'log dir created');
  const files = readdirSync(logDir).filter((f) => f.startsWith('server.log-'));
  assert.equal(files.length, 1, `one day file: ${files.join(', ')}`);
  assert.match(files[0], /^server\.log-\d{4}-\d{2}-\d{2}$/);
  const content = readFileSync(path.join(logDir, files[0]), 'utf8');
  assert.match(content, /serve: listening on http:\/\/127\.0\.0\.1:\d+/);
});

void test('drain: an in-flight request finishes before the process exits', async (t) => {
  const { proc, url } = await startServe(t);
  // fire a search and IMMEDIATELY signal: the drain cap must let the response land
  const response = fetch(
    `${url}/r/NopKmsSearchApi__search?q=${encodeURIComponent('sync window')}&limit=1`,
  );
  await new Promise((r) => setTimeout(r, 50));
  const done = new Promise<number>((resolve) =>
    proc.on('exit', (code) => {
      resolve(code ?? -1);
    }),
  );
  proc.kill('SIGTERM');
  const [reply, code] = await Promise.all([
    response.then((r) => r.status).catch(() => 0),
    Promise.race([
      done,
      new Promise<number>((resolve) =>
        setTimeout(() => {
          resolve(-99);
        }, 12000),
      ),
    ]),
  ]);
  assert.equal(code, 0);
  assert.equal(reply, 200, 'the in-flight search completed before exit');
});
