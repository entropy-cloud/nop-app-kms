// tests/telemetry.test.ts — per-library telemetry (WI5) and cost ledger (WI6):
// closed-map redaction, replay idempotency, rotation/retention, concurrent appends,
// ceil(chars/4) reconciliation, pre-dispatch auth events and @selection projection.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { redactJson } from '../src/log.ts';
import { TelemetryWriter, tokensFromChars } from '../src/telemetry.ts';

const EVENT_FILES = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => n.startsWith('events.jsonl'))
        .sort()
        .map((n) => ({ name: n, text: readFileSync(path.join(dir, n), 'utf8') }))
    : [];

const eventLines = (dir: string): any[] =>
  EVENT_FILES(dir).flatMap((f) =>
    f.text
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line)),
  );

async function fixture(t: any, extraServer: string[] = []) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-telemetry-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-b', 'fee-doc');
  const chapters = path.join(doc, 'split', 'chapters');
  mkdirSync(chapters, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(chapters, '001-fee.md'),
    'JSON-CODE is a special register.\n\n<a id="pdf-page-47"></a>\n\n01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0.\n',
  );
  writeFileSync(
    path.join(chapters, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: JSON-CODE\npages: [47, 47]\nsummary: JSON-CODE definition\nkeywords: [json, register]\nsource: { pages: [47, 47] }\n',
  );
  const telemetryRoot = path.join(root, 'telemetry');
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'telemetry:',
      `  root: ${telemetryRoot}`,
      ...(extraServer.length ? ['server:', ...extraServer] : []),
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  const address = server.address() as { port: number };
  return { root, base: `http://127.0.0.1:${address.port}`, telemetryRoot, state };
}

async function rpc(base: string, op: string, payload: any, token?: string) {
  const r = await fetch(`${base}/r/${op}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
}

const baseEvent = {
  operation: 'KnowledgeQueryApi__search',
  stage: 'dispatch',
  event: 'completion',
  outcome: 'ok' as const,
  detail: { count: 1 },
};

void test('redactJson drops secret-like keys at any depth and closes detail to allowlisted enums', () => {
  const out: any = redactJson({
    traceId: 'trace-1',
    q: 'query text must never be stored',
    nested: {
      token: 'Bearer abcdef',
      authorization: 'secret',
      apiKey: 'xyz',
      count: 3,
      keep: 'ok',
    },
    message: 'a free-form message that is not in either durable schema',
    detail: {
      code: 'nop.err.kq.auth.required',
      count: 2,
      verdict: 'unchanged',
      mode: 'bogus',
      quote: 'The 1997 master agreement requires a 30-day escalation window.',
      token: 's3cr3t',
      nested: { password: 'p' },
    },
  });
  assert.equal(out.q, undefined);
  assert.equal(out.message, undefined);
  // Neither `nested` nor `message` is one of the two durable schemas' fields.
  assert.equal(out.nested, undefined);
  assert.deepEqual(out.detail, {
    code: 'nop.err.kq.auth.required',
    count: 2,
    verdict: 'unchanged',
  });
});

void test('event replay is idempotent across two writer instances and after rotation', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-idem-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const w1 = new TelemetryWriter('default', { root, maxFileBytes: 50 });
  const sample = { ...baseEvent, traceId: 'trace-a', spanId: 'span-a' };
  const id = w1.appendEvent(sample);

  const w2 = new TelemetryWriter('default', { root, maxFileBytes: 50 });
  assert.equal(w2.appendEvent(sample), id);
  // A distinct event forces a size rotation; the rotated file carries the original id.
  w2.appendEvent({ ...sample, traceId: 'trace-b' });
  const dir = path.join(root, 'default');
  assert.ok(EVENT_FILES(dir).some((f) => f.name.startsWith('events.jsonl-')));

  const w3 = new TelemetryWriter('default', { root, maxFileBytes: 50 });
  w3.appendEvent(sample);
  const rows = eventLines(dir).filter((row) => row.id === id);
  assert.equal(rows.length, 1);
});

void test('day rotation uses the first record day as a deterministic suffix', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-rotate-day-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const day1 = new TelemetryWriter('default', {
    root,
    now: () => new Date('2026-11-26T12:00:00.000Z'),
  });
  day1.appendEvent({ ...baseEvent, traceId: 'day1-a', spanId: 's1' });
  const day2 = new TelemetryWriter('default', {
    root,
    now: () => new Date('2026-11-27T12:00:00.000Z'),
  });
  day2.appendEvent({ ...baseEvent, traceId: 'day2-a', spanId: 's2' });

  const dir = path.join(root, 'default');
  const rotated = EVENT_FILES(dir)
    .filter((f) => f.name.startsWith('events.jsonl-'))
    .map((f) => f.name);
  assert.deepEqual(rotated, ['events.jsonl-2026-11-26-0001']);
  assert.equal(writerSchemaIsExact(dir), true);
});

void test('size rotation is deterministic and the retention cap keeps the newest files', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-rotate-size-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const writer = new TelemetryWriter('default', {
    root,
    maxFileBytes: 260,
    retentionFiles: 2,
    now: () => new Date('2026-11-27T12:00:00.000Z'),
  });
  for (let i = 0; i < 6; i += 1)
    writer.appendEvent({ ...baseEvent, traceId: `size-${i}`, spanId: `s${i}` });

  const dir = path.join(root, 'default');
  const files = EVENT_FILES(dir);
  const rotated = files.filter((f) => f.name.startsWith('events.jsonl-')).map((f) => f.name);
  assert.ok(rotated.length > 0);
  assert.ok(rotated.length <= 2, `retention cap exceeded: ${rotated.join(',')}`);
  assert.deepEqual(rotated, [...rotated].sort());
  assert.ok(files.some((f) => f.name === 'events.jsonl'));
  assert.equal(writerSchemaIsExact(dir), true);
});

function writerSchemaIsExact(dir: string): boolean {
  const rows = eventLines(dir);
  return rows.every(
    (row) =>
      JSON.stringify(Object.keys(row).sort()) ===
      JSON.stringify(
        [
          'id',
          'ts',
          'traceId',
          'spanId',
          'operation',
          'library',
          'stage',
          'event',
          'outcome',
          'detail',
        ].sort(),
      ),
  );
}

void test('concurrent appends keep one atomic line per event', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-append-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const a = new TelemetryWriter('default', { root });
  const b = new TelemetryWriter('default', { root });
  const jobs = Array.from({ length: 30 }, (_, i) => {
    const input = { ...baseEvent, traceId: `t-${i}`, spanId: `s-${i}` };
    return Promise.resolve().then(() =>
      i % 2 === 0 ? a.appendEvent(input) : b.appendEvent(input),
    );
  });
  await Promise.all(jobs);
  const dir = path.join(root, 'default');
  const rows = eventLines(dir);
  assert.equal(rows.length, 30);
  assert.equal(new Set(rows.map((r) => r.id)).size, 30);
  assert.equal(writerSchemaIsExact(dir), true);
});

void test('__cost reconciles ceil(chars/4) with injected LlmCompletion and emits zero-cost rows', async (t) => {
  const { base, state } = await fixture(t);
  const injected = [
    { promptChars: 101, outputChars: 43, ms: 12 },
    { promptChars: 7, outputChars: 1, ms: 3 },
  ];
  let next = 0;
  state.deepsearch.llm = {
    model: 'fake-model',
    timeoutMs: 1000,
    complete: () => {
      const c = injected[next % injected.length];
      next += 1;
      // No answer marker / JSON envelope: the strict corrective retry makes TWO calls.
      return Promise.resolve({ text: `JSON-CODE register [1] ${next}`, ...c });
    },
  };

  const withEvidence = await rpc(base, 'KnowledgeQueryApi__synthesize', {
    q: 'JSON-CODE',
    mode: 'compact',
  });
  assert.equal(withEvidence.status, 200);
  const noEvidence = await rpc(base, 'KnowledgeQueryApi__synthesize', {
    q: 'zzzz-nonexistent-token-xyz',
    mode: 'compact',
  });
  assert.equal(noEvidence.status, 200);

  const ledger = await rpc(base, 'KnowledgeQueryApi__cost', { limit: 1000 });
  assert.equal(ledger.status, 200);
  const rows = ledger.body.data.records as any[];
  const charged = rows.filter((r) => r.model === 'fake-model');
  assert.equal(charged.length, injected.length);
  const expectedInput = injected.reduce((s, c) => s + Math.ceil(c.promptChars / 4), 0);
  const expectedOutput = injected.reduce((s, c) => s + Math.ceil(c.outputChars / 4), 0);
  const actualInput = charged.reduce((s, r) => s + r.inputTokens, 0);
  const actualOutput = charged.reduce((s, r) => s + r.outputTokens, 0);
  assert.ok(Math.abs(actualInput - expectedInput) <= 1, `${actualInput} vs ${expectedInput}`);
  assert.ok(Math.abs(actualOutput - expectedOutput) <= 1, `${actualOutput} vs ${expectedOutput}`);
  assert.equal(tokensFromChars(101), 26);
  assert.ok(
    rows.some((r) => r.model === 'deterministic' && r.inputTokens === 0 && r.outputTokens === 0),
  );
  assert.deepEqual(
    Object.keys(rows[0]).sort(),
    ['inputTokens', 'library', 'model', 'ms', 'outcome', 'outputTokens', 'stage', 'traceId'].sort(),
  );
});

void test('seeded document quote and secret-like detail key never reach disk or __events', async (t) => {
  const { base, telemetryRoot } = await fixture(t);
  const quote = 'The 1997 master agreement requires a 30-day escalation window.';
  const writer = new TelemetryWriter('default', { root: telemetryRoot });
  writer.appendEvent({
    ...baseEvent,
    traceId: 'seed-trace',
    spanId: 'seed-span',
    detail: { quote, token: 'super-secret-token', code: 'ok', count: 7 },
  });
  const dir = path.join(telemetryRoot, 'default');
  const disk = EVENT_FILES(dir)
    .map((f) => f.text)
    .join('\n');
  assert.ok(!disk.includes(quote));
  assert.ok(!disk.includes('super-secret-token'));

  const res = await rpc(base, 'KnowledgeQueryApi__events', { limit: 1000 });
  assert.equal(res.status, 200);
  const wire = JSON.stringify(res.body);
  assert.ok(!wire.includes(quote));
  assert.ok(!wire.includes('super-secret-token'));
  const seeded = (res.body.data.records as any[]).find((r) => r.traceId === 'seed-trace');
  assert.deepEqual(seeded.detail, { code: 'ok', count: 7 });
});

void test('pre-dispatch 401 emits exactly one event with the auth error code', async (t) => {
  const { base, telemetryRoot } = await fixture(t, ['  auth-token: master-tok']);
  const denied = await fetch(`${base}/r/KnowledgeQueryApi__search?q=x`);
  assert.equal(denied.status, 401);
  // Canonical /r/ auth failures use the nop-auth session error in the ApiResponse envelope.
  const deniedBody: any = await denied.json();
  assert.equal(deniedBody.status, -1);
  assert.equal(deniedBody.code, 'nop.err.auth.session-expired');
  assert.match(deniedBody.msg, /bearer token/);

  const dir = path.join(telemetryRoot, 'default');
  const onDisk = eventLines(dir).filter((r) => r.detail?.code === 'nop.err.auth.session-expired');
  assert.equal(onDisk.length, 1);
  assert.equal(onDisk[0].stage, 'auth');
  assert.equal(onDisk[0].operation, 'KnowledgeQueryApi__search');

  const ledger = await rpc(base, 'KnowledgeQueryApi__events', { limit: 1000 }, 'master-tok');
  assert.equal(ledger.status, 200);
  const viaApi = (ledger.body.data.records as any[]).filter(
    (r) => r.detail?.code === 'nop.err.auth.session-expired',
  );
  assert.equal(viaApi.length, 1);
});

void test('pre-dispatch 403 emits exactly one permission-denied event', async (t) => {
  const { base, telemetryRoot } = await fixture(t, [
    '  auth-tokens:',
    '    - token: domain-only',
    '      scopes: [domain]',
    '    - token: search-ok',
    '      scopes: [search]',
  ]);
  const denied = await fetch(`${base}/r/KnowledgeQueryApi__search?q=x`, {
    headers: { authorization: 'Bearer domain-only' },
  });
  assert.equal(denied.status, 403);
  const onDisk = eventLines(path.join(telemetryRoot, 'default')).filter(
    (r) => r.detail?.code === 'nop.err.auth.no-permission',
  );
  assert.equal(onDisk.length, 1);
  assert.equal(onDisk[0].stage, 'auth');
  const ledger = await rpc(base, 'KnowledgeQueryApi__events', { limit: 1000 }, 'search-ok');
  assert.equal(ledger.status, 200);
  assert.equal(
    (ledger.body.data.records as any[]).filter(
      (r) => r.detail?.code === 'nop.err.auth.no-permission',
    ).length,
    1,
  );
});

void test('__events @selection projects records and unknown fields hard-fail', async (t) => {
  const { base } = await fixture(t);
  // The __events request emits its own completion only after it has read the ledger.
  assert.equal((await rpc(base, 'KnowledgeQueryApi__stats', {})).status, 200);
  const ok = await rpc(base, 'KnowledgeQueryApi__events', {
    '@selection': 'library,total,records{id,outcome,detail}',
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.body.data).sort(), ['library', 'records', 'total']);
  assert.ok(ok.body.data.records.length >= 1);
  assert.deepEqual(Object.keys(ok.body.data.records[0]).sort(), ['detail', 'id', 'outcome']);

  const bad = await rpc(base, 'KnowledgeQueryApi__events', {
    '@selection': 'records{bogus}',
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'nop.err.kq.search.invalid-selection');
});

void test('missing telemetry directory returns an empty ledger, and config validates telemetry.root', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-empty-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const writer = new TelemetryWriter('default', { root: path.join(root, 'absent') });
  assert.deepEqual(writer.read('events'), { records: [], total: 0 });
  assert.deepEqual(writer.read('cost'), { records: [], total: 0 });

  const bad = await loadConfig({ userConfig: { telemetry: { root: 42 } } }).then(
    () => null,
    (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
  );
  assert.match(String(bad?.message), /config\.telemetry\.root/);
});
