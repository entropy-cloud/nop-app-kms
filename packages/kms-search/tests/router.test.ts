// tests/router.test.ts — WI7 front-door routing: deterministic one-winner / no-winner /
// comparable-winner decisions, injectable provider fallback, and a falsifiable zero-index-call
// proof (spy on state.storeFor: `__route` never calls it, a real `__search` does).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { decide, deterministicDecision, type RouterLibrary } from '../src/router.ts';

const LIBRARIES: RouterLibrary[] = [
  {
    id: 'finance',
    name: 'Finance Rules',
    description: 'refund policy and expense reimbursement',
  },
  {
    id: 'hr',
    name: 'HR Policy',
    description: 'employee leave and holiday entitlement',
  },
];

function eventLines(root: string, library: string): any[] {
  const file = path.join(root, 'telemetry', library, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

async function fixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-router-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const corpus = path.join(root, 'corpus');
  const doc = path.join(corpus, 'org-a', 'finance-doc');
  const chapters = path.join(doc, 'split', 'chapters');
  mkdirSync(chapters, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-a/finance-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(chapters, '001-refund.md'),
    'The refund policy covers expense reimbursement for employees.\n',
  );
  writeFileSync(
    path.join(chapters, '001-refund.yaml'),
    'seq: 1\nfile: 001-refund.md\ntitle: Refund\npages: [3, 3]\nsummary: refund policy\nkeywords: [refund]\nsource: { pages: [3, 3] }\n',
  );
  const indexRoot = path.join(root, 'index-data');
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${corpus}`,
      'index:',
      `  root: ${indexRoot}`,
      'embedding:',
      '  adapter: none',
      'telemetry:',
      `  root: ${path.join(root, 'telemetry')}`,
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  const registryPath = path.join(root, 'libraries.yaml');
  const indexFile = path.join(indexRoot, 'kb.sqlite');
  writeFileSync(
    registryPath,
    [
      'version: 1',
      'defaultLibrary: finance',
      'libraries:',
      '  - id: finance',
      '    name: Finance Rules',
      '    description: "refund policy and expense reimbursement"',
      `    storage: { provider: filesystem, location: ${corpus} }`,
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      `    index: { path: ${indexFile} }`,
      '  - id: hr',
      '    name: HR Policy',
      '    description: "employee leave and holiday entitlement"',
      `    storage: { provider: filesystem, location: ${corpus} }`,
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      `    index: { path: ${indexFile} }`,
      '',
    ].join('\n'),
  );
  const serviceCfg = path.join(root, 'service.yaml');
  writeFileSync(
    serviceCfg,
    [
      `corpus: ${corpus}`,
      'libraries: ' + registryPath,
      'index:',
      `  root: ${indexRoot}`,
      'embedding:',
      '  adapter: none',
      'telemetry:',
      `  root: ${path.join(root, 'telemetry')}`,
    ].join('\n'),
  );
  const config = await loadConfig({ userConfig: serviceCfg });
  config.server.port = 0;
  const state = await ServiceState.open({
    config,
    root,
    indexRoot,
    log: () => {},
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  const addr = server.address() as { port: number } | null;
  // Count every store binding. A route must make zero; a real search must make >= 1.
  const calls: { storeFor: number } = { storeFor: 0 };
  const rawStoreFor = state.storeFor.bind(state);
  state.storeFor = (id: string) => {
    calls.storeFor += 1;
    return rawStoreFor(id);
  };
  return { base: `http://127.0.0.1:${addr!.port}`, root, state, calls };
}

async function rpc(base: string, op: string, payload: any) {
  const r = await fetch(`${base}/r/${op}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
}

void test('deterministic router picks one winner with a clear token lead', () => {
  const d = deterministicDecision('What is the refund policy for expenses?', LIBRARIES);
  assert.equal(d.library, 'finance');
  assert.equal(d.scope, 'needs-retrieval');
  assert.match(d.reason, /^winner:finance:/);
});

void test('deterministic router rejects an ordinary one-subdomain question only when no library matches', () => {
  const normal = decide('What is the refund policy for expenses?', LIBRARIES);
  assert.notEqual(normal.scope, 'unsupported', 'an ordinary question is not refused');
  assert.equal(normal.library, 'finance');
  assert.equal(normal.method, 'fallback');
  assert.equal(normal.indexCallsSaved, 0);

  const none = decide('What is the weather in Paris tomorrow?', LIBRARIES);
  assert.equal(none.scope, 'out-of-scope');
  assert.equal(none.library, null);
  assert.equal(none.indexCallsSaved, 1);
});

void test('two comparable winners are unsupported', () => {
  const d = decide('Compare the refund policy and the employee leave rules', LIBRARIES);
  assert.equal(d.scope, 'unsupported');
  assert.equal(d.library, null);
  assert.equal(d.indexCallsSaved, 1);
});

void test('a throwing injected decision falls back deterministically with method=fallback', () => {
  const boom = () => {
    throw new Error('provider down');
  };
  const fallback = decide('What is the refund policy for expenses?', LIBRARIES, boom);
  assert.equal(fallback.method, 'fallback');
  assert.equal(fallback.library, 'finance');
  assert.equal(fallback.scope, 'needs-retrieval');

  const good = decide('What is the refund policy for expenses?', LIBRARIES, () => ({
    library: 'finance',
    scope: 'in-scope',
    reason: 'provider',
  }));
  assert.equal(good.method, 'decision');
  assert.equal(good.scope, 'in-scope');
});

void test('__route makes zero storeFor calls while a real __search makes at least one', async (t) => {
  const { base, calls } = await fixture(t);

  const route = await rpc(base, 'KnowledgeQueryApi__route', {
    q: 'What is the refund policy for expenses?',
    '@selection': 'library,scope,method,reason,latencyMs,indexCallsSaved',
  });
  assert.equal(route.status, 200);
  assert.equal(route.body.status, 0);
  assert.equal(route.body.data.library, 'finance');
  assert.equal(route.body.data.scope, 'needs-retrieval');
  assert.equal(typeof route.body.data.latencyMs, 'number');
  assert.equal(route.body.data.indexCallsSaved, 0);
  assert.equal(calls.storeFor, 0, 'routing touched no index');

  const withLibraryArg = await rpc(base, 'KnowledgeQueryApi__route', {
    q: 'What is the refund policy for expenses?',
    library: 'hr', // must be ignored: this operation is library-exempt
  });
  assert.equal(withLibraryArg.status, 200);
  assert.equal(withLibraryArg.body.data.library, 'finance');
  assert.equal(calls.storeFor, 0);

  const out = await rpc(base, 'KnowledgeQueryApi__route', {
    q: 'What is the weather in Paris tomorrow?',
  });
  assert.equal(out.status, 200);
  assert.equal(out.body.data.scope, 'out-of-scope');
  assert.equal(out.body.data.library, null);
  assert.equal(out.body.data.indexCallsSaved, 1);
  assert.equal(calls.storeFor, 0, 'out-of-scope routing touched no index');

  const multi = await rpc(base, 'KnowledgeQueryApi__route', {
    q: 'Compare the refund policy and the employee leave rules',
  });
  assert.equal(multi.status, 400);
  assert.equal(multi.body.code, 'nop.err.kq.route.multi-library');
  assert.equal(calls.storeFor, 0, 'a multi-library refusal touched no index');

  const search = await rpc(base, 'KnowledgeQueryApi__search', {
    q: 'refund',
    library: 'finance',
    '@selection': 'total,results{doc}',
  });
  assert.equal(search.status, 200);
  assert.notEqual(calls.storeFor, 0, 'a real search bound the index at least once');
});

void test('__route emits exactly one stage=route event and never records query text', async (t) => {
  const { base, root } = await fixture(t);
  await rpc(base, 'KnowledgeQueryApi__route', {
    q: 'What is the refund policy for expenses?',
  });
  const events = eventLines(root, 'finance').filter((row) => row.operation.endsWith('__route'));
  assert.equal(events.length, 1, 'one route event, no duplicate dispatch completion');
  assert.equal(events[0].stage, 'route');
  assert.equal(events[0].event, 'decision');
  assert.equal(events[0].library, 'finance');
  assert.equal(events[0].detail.scope, 'needs-retrieval');
  assert.equal(typeof events[0].detail.latencyMs, 'number');
  assert.equal(events[0].detail.indexCallsSaved, 0);
  assert.ok(!JSON.stringify(events[0]).includes('refund'), 'no question text in telemetry');

  await rpc(base, 'KnowledgeQueryApi__route', { q: 'What is the weather in Paris tomorrow?' });
  const all = eventLines(root, 'finance').filter((row) => row.operation.endsWith('__route'));
  assert.equal(all.length, 2);
  const outEvent = all[1];
  assert.equal(outEvent.stage, 'route');
  assert.equal(outEvent.scope, undefined);
  assert.equal(outEvent.library, 'finance', 'registry default for out-of-scope');
  assert.equal(outEvent.detail.scope, 'out-of-scope');
  assert.equal(outEvent.detail.indexCallsSaved, 1);
});
