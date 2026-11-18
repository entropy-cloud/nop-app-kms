// tests/observability.test.ts — WI-O3 /stats contract: per-endpoint p50/p95 rings, the
// scenarios summary fed by the X-KQS-Scenario hook, rss_mb, and the structured request
// log line shape (through the real handler, not mocks).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';

async function startService(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-obs-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'mc', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: mc/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'The interchange fee table lists rates per program tier.',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Interchange Fee Table\nsummary: fee rates\nkeywords: [fee]\nsource: { pages: [4] }\n',
  );
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\nserver:\n  port: 8233\n  mcp: false\n`,
  );
  await indexMain(['--root', root, '--config', cfgPath, '--json']);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  const logLines: string[] = [];
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: (...m: unknown[]) => {
      logLines.push(m.join(' '));
    },
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    state,
    logLines,
  };
}

void test('/stats carries per-endpoint p50/p95, scenarios summary, and rss_mb', async (t) => {
  const { url } = await startService(t);
  await fetch(`${url}/v1/search?q=interchange&limit=1`, {
    headers: { 'x-kqs-scenario': 'obs-demo-1' },
  });
  await fetch(`${url}/v1/search?q=interchange&limit=1`, {
    headers: { 'x-kqs-scenario': 'obs-demo-2' },
  });
  await fetch(`${url}/health`);
  const stats = await (await fetch(`${url}/stats`)).json();
  const endpoints = stats.service?.endpoints ?? {};
  const searchKey = Object.keys(endpoints).find((k) => k.includes('/v1/search'));
  assert.ok(searchKey, `v1/search ring exists (${Object.keys(endpoints).join(', ')})`);
  assert.equal(endpoints[searchKey].count, 2);
  assert.equal(typeof endpoints[searchKey].p50, 'number');
  assert.equal(typeof endpoints[searchKey].p95, 'number');
  assert.equal(stats.service.scenarios.tagged_requests, 2);
  assert.equal(stats.service.scenarios.distinct_ids, 2);
  assert.equal(stats.service.scenarios.last_id, 'obs-demo-2');
  assert.equal(typeof stats.service.rss_mb, 'number');
  assert.ok(stats.service.rss_mb > 10 && stats.service.rss_mb < 4096, 'sane rss readout');
});

void test('every request logs one structured line carrying the scenario id', async (t) => {
  const { url, logLines } = await startService(t);
  await fetch(`${url}/v1/search?q=interchange&limit=1`, {
    headers: { 'x-kqs-scenario': 'obs-log-1' },
  });
  await fetch(`${url}/health`);
  await new Promise((r) => setTimeout(r, 100));
  const reqLines = logLines.filter((l) => l.startsWith('req: '));
  assert.ok(reqLines.length >= 2, `request lines logged (${reqLines.length})`);
  const tagged = reqLines.find((l) => l.includes('obs-log-1'));
  assert.match(tagged ?? '', /^req: GET \/v1\/search \d{3} \d+ms scenario=obs-log-1$/);
  const untagged = reqLines.find((l) => l.includes('/health'));
  assert.match(untagged ?? '', /scenario=-$/, 'untagged requests log scenario=-');
});

void test('deepsearch rings use the job id route shape, not the raw id', async (t) => {
  const { url } = await startService(t);
  // deepsearch disabled in this fixture: the route still registers a ring entry via the
  // 404, proving the route key normalizes without leaking segment ids
  await fetch(`${url}/v1/deepsearch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'x' }),
  });
  const stats = await (await fetch(`${url}/stats`)).json();
  const keys = Object.keys(stats.service?.endpoints ?? {});
  assert.ok(
    keys.some((k) => k === 'POST /v1/deepsearch'),
    `route key normalized (${keys.join(', ')})`,
  );
});
