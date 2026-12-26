// tests/serve.control.test.mjs — M2-WI2 Phase 6: `bin/kms serve` control face.
// start → status → stop → PROOF of stop (ISS-0001): the process exited, the
// port is freed, and the ingest data-root lock is released (re-acquired by a
// fresh JobStore.open). Runs the real launcher against temp roots on random
// high ports; never touches prod data or services.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const KMS = path.join(WORKSPACE_ROOT, 'bin', 'kms');

function portOpen(port, timeoutMs = 1000) {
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

test('bin/kms serve: start → status ready → stop frees the port and the data-root lock', { timeout: 240_000 }, async (t) => {
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'kms-ctl-data-'));
  const port = 21000 + Math.floor(Math.random() * 20000);
  const env = {
    ...process.env,
    KMS_PORT: String(port),
    KMS_TOKEN: 'ctl-test-token',
    KMS_INGEST_DATA_ROOT: dataRoot,
    KMS_SEARCH_INDEX_ROOT: mkdtempSync(path.join(tmpdir(), 'kms-ctl-index-')),
  };
  t.after(() => {
    // Safety net: if the test body failed before stop, stop now.
    spawnSync(process.execPath, [KMS, 'serve', 'stop'], { env, timeout: 60_000 });
    rmSync(dataRoot, { recursive: true, force: true });
    rmSync(env.KMS_SEARCH_INDEX_ROOT, { recursive: true, force: true });
  });

  const run = (args) => spawnSync(process.execPath, [KMS, ...args], { env, encoding: 'utf8', timeout: 120_000 });

  const start = run(['serve', 'start', '--confirm']);
  assert.equal(start.status, 0, `serve start: ${start.stderr}`);

  const status = run(['serve', 'status', '--confirm']);
  assert.equal(status.status, 0, `serve status: ${status.stdout} ${status.stderr}`);
  assert.match(status.stdout, /running and ready/);

  const stop = run(['serve', 'stop', '--confirm']);
  assert.equal(stop.status, 0, `serve stop: ${stop.stderr}`);

  // The stop output itself names all three proofs.
  assert.match(stop.stdout, /pid \d+ exited/);
  assert.match(stop.stdout, new RegExp(`port ${port} freed`));
  assert.match(stop.stdout, /data-root lock released/);

  // Independent re-verification: the port stays closed...
  assert.equal(await portOpen(port), false, 'the port is freed after stop');
  // ...and the ingest data-root lock is acquirable again by a fresh store.
  const { JobStore } = await import('../../kms-ingest/src/store.mjs');
  const store = await JobStore.open({ dataRoot, now: Date.now, log: null });
  await store.close();

  // status now reports not-running (exit 3)
  const after = run(['serve', 'status', '--confirm']);
  assert.equal(after.status, 3, `post-stop status: ${after.stdout}`);
});
