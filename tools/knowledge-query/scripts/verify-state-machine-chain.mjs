#!/usr/bin/env node
// scripts/verify-state-machine-chain.mjs — WI15 chain-e2e acceptance over the
// state-machine proof-surface knowledge objects (plan Phase 2; pinned sequence).
//
// Pinned discipline (plan):
//   ① registration runs OFFLINE first (write-then-verify; the serve process is started
//      only after the store write completes);
//   ② the service is started on a DEDICATED NON-DEFAULT port (default 18912 ≠ 8120) —
//      if the port is already bound the verification FAILS, it never shares;
//   ③ the e2e config overrides `embedding.adapter: none` so no OMLX endpoint is probed;
//   ④ assertion sequence: /health knowledgeObjects.configured=true + present=true →
//      per-requirement chain (implements leg + coverage.verified=true, N/105) → the
//      FULL /v1/traceability/gaps response written VERBATIM into a log JSON file;
//   ⑤ any assertion failure exits non-zero after stopping the service.
//
// Usage:
//   node scripts/verify-state-machine-chain.mjs [--fresh] [--port <n>] [--erp-dir <dir>]
//     [--db <file>] [--gaps-out <file>]
//
// The gaps verbatim file default: <repo>/docs/logs/2026/12-20-wi15-gaps-verbatim.json
// (the dev-log WI15 entry embeds it by reference and carries the human summary as an
// annotation only — the endpoint response原文 is the authority, never replaced).

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const REPO = path.resolve(PKG, '..', '..');
const DEFAULT_ERP_DIR = '/Volumes/data2/app/nop-app-erp';
const DEFAULT_PORT = 18912; // dedicated e2e port — never the 8120 default
const EXPECTED_REQUIREMENTS = 105;

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1]
    : fallback;
};
const FRESH = process.argv.includes('--fresh');
const PORT = Number(arg('port', DEFAULT_PORT));
const ERP_DIR = path.resolve(arg('erp-dir', DEFAULT_ERP_DIR));
const DB_PATH = path.resolve(arg('db', path.join(PKG, 'index-data', 'knowledge-objects.sqlite')));
const GAPS_OUT =
  process.argv.includes('--gaps-out')
    ? path.resolve(arg('gaps-out', ''))
    : path.join(REPO, 'docs', 'logs', '2026', '12-20-wi15-gaps-verbatim.json');

const failures = [];
const fail = (msg) => {
  failures.push(msg);
  console.error(`FAIL: ${msg}`);
};

function portFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const probe = net.connect({ port, host });
    probe.once('connect', () => {
      probe.destroy();
      resolve(false);
    });
    probe.once('error', () => resolve(true));
  });
}

async function waitForHealth(url, { timeoutMs = 120000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) {
        const body = await res.json();
        return body;
      }
      last = `http ${res.status}`;
    } catch (e) {
      last = String(e?.cause?.code ?? e?.message ?? e);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`/health not ready within ${timeoutMs}ms (last: ${last})`);
}

async function main() {
  // ---- ① offline registration ----
  if (FRESH) {
    rmSync(DB_PATH, { force: true });
    rmSync(path.join(path.dirname(DB_PATH), 'blobs'), { recursive: true, force: true });
  }
  console.log('[1/4] offline registration (serve process NOT running)…');
  const { ingestStateMachineChain } = await import('./ingest-state-machine-chain.mjs');
  const { openKnowledgeStore } = await import('../src/knowledge-store.ts');
  const store = openKnowledgeStore(DB_PATH, path.join(path.dirname(DB_PATH), 'blobs'));
  let envelope;
  try {
    envelope = await ingestStateMachineChain({ store, erpRoot: ERP_DIR });
    console.log(
      `registration: minted=${envelope.minted} deduped=${envelope.deduped} ` +
        `counts=${JSON.stringify(envelope.counts)}`,
    );
    const reqCount = store.list({ type: 'requirement' }).length;
    if (reqCount !== EXPECTED_REQUIREMENTS)
      fail(`store requirement count ${reqCount} != ${EXPECTED_REQUIREMENTS}`);
  } finally {
    store.close();
  }

  // ---- ② dedicated port + ③ e2e config (embedding.adapter none) ----
  if (!(await portFree(PORT))) {
    fail(`e2e port ${PORT} is already bound — refusing to share (pinned: dedicated port)`);
    throw new Error('port busy');
  }
  const tmpDir = mkdtempSyncSafe();
  const cfgPath = path.join(tmpDir, 'wi15-e2e-config.yaml');
  writeFileSync(
    cfgPath,
    [
      '# WI15 chain-e2e ephemeral config: no embedding endpoint, no external effects.',
      'embedding:',
      '  adapter: none',
      'knowledge-objects:',
      `  db: ${DB_PATH}`,
    ].join('\n') + '\n',
  );
  const url = `http://127.0.0.1:${PORT}`;
  console.log(`[2/4] starting serve on dedicated port ${PORT} (embedding.adapter: none)…`);
  const child = spawn(
    process.execPath,
    [path.join(PKG, 'server.ts'), 'serve', '--port', String(PORT), '--config', cfgPath],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let serverLog = '';
  child.stdout.on('data', (d) => (serverLog += d));
  child.stderr.on('data', (d) => (serverLog += d));

  try {
    // ---- ④ assertion sequence ----
    console.log('[3/4] /health gate…');
    const health = await waitForHealth(url);
    const ko = health?.knowledgeObjects ?? {};
    if (ko.configured !== true) fail(`/health knowledgeObjects.configured=${ko.configured} != true`);
    if (ko.present !== true) fail(`/health knowledgeObjects.present=${ko.present} != true`);
    if (failures.length) throw new Error('health gate failed');

    // gaps report FIRST: its requirement ids drive the per-requirement chain assertions
    const gapsRes = await fetch(`${url}/v1/traceability/gaps`);
    if (!gapsRes.ok) throw new Error(`/v1/traceability/gaps http ${gapsRes.status}`);
    const gapsText = await gapsRes.text(); // verbatim endpoint response bytes
    const gaps = JSON.parse(gapsText);
    const rows = gaps.requirements ?? [];
    console.log(`[4/4] per-requirement chain assertions over ${rows.length} requirements…`);
    if (rows.length !== EXPECTED_REQUIREMENTS)
      fail(`gaps requirement count ${rows.length} != ${EXPECTED_REQUIREMENTS}`);

    let implementedVerified = 0;
    const kindCounts = {};
    for (const row of rows) {
      const chainRes = await fetch(
        `${url}/v1/traceability/requirement/${encodeURIComponent(row.requirementId)}`,
      );
      if (!chainRes.ok) {
        fail(`chain fetch failed for ${row.requirementId}: http ${chainRes.status}`);
        continue;
      }
      const chain = await chainRes.json(); // /v1 adapter envelope: {usage, ...data}
      const hasImplements = (chain.chain ?? []).some((leg) => leg.leg === 'implements');
      if (!hasImplements) fail(`no implements leg in chain for ${row.requirementId}`);
      if (!chain.coverage?.implemented)
        fail(`coverage.implemented=false for ${row.requirementId}`);
      if (!chain.coverage?.verified) fail(`coverage.verified=false for ${row.requirementId}`);
      if (hasImplements && chain.coverage?.implemented && chain.coverage?.verified)
        implementedVerified += 1;
      for (const gap of row.gaps ?? []) kindCounts[gap.kind] = (kindCounts[gap.kind] ?? 0) + 1;
    }
    console.log(
      `chain assertions: implemented+verified = ${implementedVerified}/${rows.length}`,
    );
    if (implementedVerified !== EXPECTED_REQUIREMENTS)
      fail(`implemented+verified ${implementedVerified} != ${EXPECTED_REQUIREMENTS}`);

    // ---- gaps verbatim into the log file ----
    mkdirSync(path.dirname(GAPS_OUT), { recursive: true });
    writeFileSync(GAPS_OUT, gapsText); // response原文, byte-for-byte
    console.log(`gaps response verbatim (${gapsText.length} bytes) → ${GAPS_OUT}`);

    const summary = {
      requirements: rows.length,
      implementedVerified,
      gapKindCounts: kindCounts,
      registration: {
        minted: envelope.minted,
        deduped: envelope.deduped,
        counts: envelope.counts,
        beans: envelope.beans,
        generatedModels: envelope.generatedModels,
        handwrittenModels: envelope.handwrittenModels,
        beansWithoutModel: envelope.beansWithoutModel,
        failsetEntries: envelope.failsetEntries,
        reconcileFindings: envelope.reconcileFindings,
        dJsonSha256: envelope.dJsonSha256,
      },
      gapsOut: GAPS_OUT,
    };
    console.log('SUMMARY ' + JSON.stringify(summary, null, 2));
    if (failures.length) throw new Error(`${failures.length} assertion failure(s)`);
    return 0;
  } finally {
    // ---- ⑤ stop the service on every path ----
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function mkdtempSyncSafe() {
  const dir = path.join(os.tmpdir(), `wi15-e2e-${createHash('sha1').update(String(Date.now()) + String(Math.random())).digest('hex').slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

main()
  .then(
    (code) => process.exit(code ?? (failures.length ? 1 : 0)),
    (e) => {
      if (failures.length) for (const f of failures) console.error(`FAIL: ${f}`);
      console.error(`verify-state-machine-chain: ${String(e?.message ?? e)}`);
      process.exit(1);
    },
  );
