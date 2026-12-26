// tests/ctl.test.ts — scripts/kqs-ctl.mjs lifecycle: the usage text must state the
// built-ins (0.0.0.0 + token nop123 + port 8120, zero flags to pass), status exits 3
// when nothing runs, and start -> status -> ?token query -> logs -> stop round-trips
// against a fixture index (the LAN profile's token is enforced on every data route).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as indexMain } from '../index.ts';
// @ts-expect-error kqs-ctl.mjs is a plain ESM script without type declarations
import { kqsCommand } from '../scripts/kqs-ctl.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const CTL = path.join(PKG, 'scripts', 'kqs-ctl.mjs');

function ctl(args: string[], extraEnv: Record<string, string> = {}) {
  const run = spawnSync(process.execPath, [CTL, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
  return { code: run.status ?? -1, out: `${run.stdout}${run.stderr}` };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

type TestCtx = { after: (fn: () => void) => void };

async function fixture(t: TestCtx) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-ctl-'));
  const doc = path.join(root, 'org-b', 'fee-doc');
  const chapters = path.join(doc, 'split', 'chapters');
  mkdirSync(chapters, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(
    path.join(chapters, '001-fee.md'),
    'The sync window table lists rates per program tier.',
  );
  writeFileSync(
    path.join(chapters, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nsummary: fee rates\nkeywords: [fee]\nsource: { pages: [4] }\n',
  );
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\n`,
  );
  await indexMain(['--root', root, '--config', cfgPath, '--json']);

  const port = await freePort();
  const env = {
    KQS_CTL_STATE: path.join(root, 'run'),
    KQS_CTL_PORT: String(port),
    KQS_CTL_BIND: '127.0.0.1',
    KQS_CTL_CONFIG: cfgPath,
    KQS_CTL_ROOT: root,
    KQS_CTL_WAIT_MS: '45000',
  };
  t.after(() => {
    ctl(['stop'], env);
    rmSync(root, { recursive: true, force: true });
  });
  return { env, url: `http://127.0.0.1:${port}` };
}

void test('usage states the built-in defaults (no flags to pass)', () => {
  const { code, out } = ctl(['--help']);
  assert.equal(code, 0, out);
  assert.match(out, /bind 0\.0\.0\.0/);
  assert.match(out, /port 8120/);
  assert.match(out, /token nop123/);
  assert.match(out, /KQS_CTL_PORT/);
});

void test('status exits 3 while nothing is running', async () => {
  const port = await freePort();
  const env = {
    KQS_CTL_STATE: mkdtempSync(path.join(tmpdir(), 'kqs-ctl-idle-')),
    KQS_CTL_PORT: String(port),
  };
  const { code, out } = ctl(['status'], env);
  rmSync(env.KQS_CTL_STATE, { recursive: true, force: true });
  assert.equal(code, 3, out);
  assert.match(out, /not running/);
});

void test('start -> status -> ?token query -> logs -> stop', async (t) => {
  const { env, url } = await fixture(t);

  const started = ctl(['start'], env);
  assert.equal(started.code, 0, started.out);
  assert.match(started.out, /started pid=\d+/);
  assert.match(started.out, /token\s+nop123/);

  const status = ctl(['status'], env);
  assert.equal(status.code, 0, status.out);
  assert.match(status.out, /ready pid=\d+/);

  const health = await (await fetch(`${url}/health`)).json();
  assert.equal(health.ok, true, 'health answers');
  assert.equal(health.index.present, true, 'the fixture index is open');

  const bare = await fetch(`${url}/v1/search?q=fee`);
  assert.equal(bare.status, 401, 'the LAN profile token is enforced without a credential');

  const viaQuery = await fetch(`${url}/v1/search?q=sync%20window&token=nop123`);
  assert.equal(viaQuery.status, 200, '?token= authenticates');

  const viaHeader = await fetch(`${url}/v1/search?q=sync%20window`, {
    headers: { authorization: 'Bearer nop123' },
  });
  assert.equal(viaHeader.status, 200, 'the header still authenticates');

  const wrong = await fetch(`${url}/v1/search?q=fee&token=nope`);
  assert.equal(wrong.status, 401, 'a wrong query token is rejected');

  const barePage = await fetch(`${url}/`);
  assert.equal(barePage.status, 401, 'the console page is gated too');
  const built = existsSync(path.join(PKG, 'public', '_assets', 'index.html'));
  const page = await fetch(`${url}/?token=nop123`);
  assert.equal(page.status, built ? 200 : 503, 'the page opens with the token in the URL');

  const again = ctl(['start'], env);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /already running/);

  const tail = ctl(['logs'], env);
  assert.equal(tail.code, 0, tail.out);
  assert.match(tail.out, /serve: listening on http:\/\/127\.0\.0\.1/);

  const stopped = ctl(['stop'], env);
  assert.equal(stopped.code, 0, stopped.out);
  assert.match(stopped.out, /stopped 1 instance/);

  const after = ctl(['status'], env);
  assert.equal(after.code, 3, after.out);
  assert.match(after.out, /not running/);
});

void test('kqsCommand falls back to pgrep when ps is unavailable and never accepts another pid', () => {
  const pid = process.pid;
  const serveCmd = `/usr/bin/node server.ts serve --port 8120`;
  const runner = (cmd: string, args: string[]) => {
    if (cmd === 'ps') return '';
    if (cmd === 'pgrep' && args.includes('-fl')) {
      return `${pid + 1} /usr/bin/node server.ts serve --port 9999\n${pid} ${serveCmd}\n`;
    }
    return '';
  };
  assert.equal(kqsCommand(pid, runner), serveCmd);
  assert.equal(kqsCommand(pid + 1, () => ''), '');
  assert.equal(kqsCommand(pid, () => 'node other.ts run'), '');
});
