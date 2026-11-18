// tests/scenarios.test.ts — scenario runner contract (roadmap WI-S1). The runner is a
// child process against a mock deployed service: the acceptance engine must exercise the
// real CLI surface (arg parsing, snapshot writing, exit codes), not an in-process import.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { ServiceState } from '../src/http.ts';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(HERE, 'scenarios', 'run.mjs');

const SEARCH_GOOD = `id: t-search-green
domain: codes
persona: core-developer
q: good query
mode: search
expect:
  must_hit_docs: ["org-a/*/the-doc"]
  max_p95_ms: 20000
`;

const SEARCH_HONEST = `id: t-search-honest
domain: cross-org
persona: ops
q: honest query
mode: search
expect:
  honest_empty: true
`;

const SEARCH_LATENCY = `id: t-search-latency
domain: fields
persona: ops
q: slow query
mode: search
expect:
  must_hit_docs: ["org-a/*/the-doc"]
  max_p95_ms: 1
`;

const DS_GREEN = `id: t-ds-green
domain: tokenization
persona: integration-engineer
q: answerable question
mode: deepsearch
preset: standard
expect:
  must_mention: ["token"]
  citation_gate: true
`;

const DS_HONEST = `id: t-ds-honest
domain: cross-org
persona: ops
q: corpus-external question
mode: deepsearch
preset: standard
expect:
  honest_empty: true
`;

async function startMock(t: any, seen: { scenario?: string[] }) {
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const sid = String(req.headers['x-kqs-scenario'] || '');
    if (sid) seen.scenario!.push(sid);
    const reply = (payload: any) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (url.pathname === '/search' || url.pathname === '/v1/search') {
      const q = url.searchParams.get('q') || '';
      if (q.includes('slow')) {
        // deterministic latency-envelope red: Date.now() granularity makes a 1ms
        // envelope racy against an instantaneous mock, so this path really delays
        setTimeout(() => {
          reply({ results: [{ doc: 'org-a/system-x/the-doc', score: 0.9 }], total: 1 });
        }, 30);
        return;
      }
      if (q.includes('good'))
        reply({ results: [{ doc: 'org-a/system-x/the-doc', score: 0.9 }], total: 1 });
      else reply({ results: [], total: 0 });
      return;
    }
    if (url.pathname === '/deepsearch' || url.pathname === '/v1/deepsearch') {
      let body = '';
      req.on('data', (c: any) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        if (parsed.q.includes('answerable'))
          reply({
            answer: 'The token lifecycle includes provisioning and suspension.',
            evidence: [{ doc: 'acme/vts/Lifecycle-Management-User-Guide' }],
            unsupported: [],
            stats: { stopReason: 'complete' },
          });
        else
          reply({
            answer: null,
            evidence: [],
            unsupported: [],
            stats: { stopReason: 'unanswerable' },
          });
      });
      return;
    }
    if (url.pathname === '/stats') {
      reply({ build: { last_index_at: 1699999999 } });
      return;
    }
    res.writeHead(404).end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve as () => void));
  t.after(() => server.close());
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

function writeScenarios(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-scen-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
  return dir;
}

const run = (args: string[]) =>
  execFileAsync(process.execPath, [RUNNER, ...args], { encoding: 'utf8' });

void test('runner: green + honest scenarios pass, snapshot written, scenario header sent', async (t) => {
  const seen: { scenario?: string[] } = { scenario: [] };
  const base = await startMock(t, seen);
  const dir = writeScenarios({
    'a.yaml': SEARCH_GOOD,
    'b.yaml': SEARCH_HONEST,
    'c.yaml': DS_GREEN,
    'd.yaml': DS_HONEST,
  });
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const out = path.join(dir, 'report.json');
  await run(['--dir', dir, '--base', base, '--out', out, '--concurrency', '2']);
  const report = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(report.summary.total, 4);
  assert.equal(report.summary.fail, 0);
  assert.equal(report.index_snapshot, 1699999999);
  assert.ok(seen.scenario!.length >= 4);
  assert.ok(seen.scenario!.includes('t-search-green'));
  assert.ok(seen.scenario!.includes('t-ds-green'));
});

void test('runner: red scenarios produce failures with check names and exit code 1', async (t) => {
  const seen: { scenario?: string[] } = { scenario: [] };
  const base = await startMock(t, seen);
  const dir = writeScenarios({
    'lat.yaml': SEARCH_LATENCY,
    'honest.yaml': SEARCH_HONEST.replace('honest query', 'good query'),
    'ds.yaml': DS_GREEN.replace('answerable question', 'answerable question').replace(
      'must_mention: ["token"]',
      'must_mention: ["quantum"]',
    ),
  });
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const out = path.join(dir, 'report.json');
  await assert.rejects(run(['--dir', dir, '--base', base, '--out', out]), (e: any) => e.code === 1);
  const report = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(report.summary.total, 3);
  assert.equal(report.summary.fail, 3);
  const byId = Object.fromEntries(report.scenarios.map((r: any) => [r.id, r]));
  assert.equal(byId['t-search-latency'].failures[0].check, 'max_p95_ms');
  assert.equal(byId['t-search-honest'].failures[0].check, 'honest_empty');
  assert.equal(byId['t-ds-green'].failures[0].check, 'must_mention');
});

void test('runner: invalid scenario yaml exits 2 without calling the service', async (t) => {
  const seen: { scenario?: string[] } = { scenario: [] };
  const base = await startMock(t, seen);
  const dir = writeScenarios({
    'bad.yaml': SEARCH_GOOD.replace('max_p95_ms: 20000', 'unknown_field: 1'),
  });
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(run(['--dir', dir, '--base', base]), (e: any) => e.code === 2);
  assert.equal(seen.scenario!.length, 0);
});

void test('runner: duplicate ids are rejected', async (t) => {
  const seen: { scenario?: string[] } = { scenario: [] };
  const base = await startMock(t, seen);
  const dir = writeScenarios({ 'a.yaml': SEARCH_GOOD, 'b.yaml': SEARCH_GOOD });
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(run(['--dir', dir, '--base', base]), (e: any) => e.code === 2);
});

void test('X-KQS-Scenario header is tracked server-side without changing response bytes', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-scen-srv-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(cfgPath, `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\n`);
  const config = await (await import('../src/config.ts')).loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const { startHttpServer } = await import('../src/http.ts');
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const bare = await fetch(`${url}/search?q=x`);
  const bareBody = await bare.text();
  const tagged = await fetch(`${url}/search?q=x`, { headers: { 'x-kqs-scenario': 'fields-demo' } });
  const taggedBody = await tagged.text();
  assert.equal(bareBody, taggedBody); // observability hook must not alter the contract
  assert.deepEqual([...state.scenarioHits.keys()], ['fields-demo']);
  assert.equal(state.scenarioHits.get('fields-demo'), 1);
});
