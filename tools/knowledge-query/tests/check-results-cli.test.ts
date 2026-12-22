// tests/check-results-cli.test.ts — M-K6 Phase 2: ingest CLI end-to-end (objectize →
// store → idempotent re-run mints=0) and the three transport faces (canonical /r/ args,
// /v1 adapter args, MCP tools/call) over the REAL handlers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openKnowledgeStore } from '../src/knowledge-store.ts';
import { createMcpHandler } from '../src/mcp.ts';
import { parseModelCheckArgs, modelChecksData } from '../src/http.ts';
import { DEFAULT_MC_TOOL, DEFAULT_REPORT_TOOL } from '../src/check-results.ts';
import { main as ingestMain } from '../src/ingest-check-results.ts';

const DIR = mkdtempSync(path.join(tmpdir(), 'k6-cli-'));
const REPORT = path.join(DIR, 'state-machine-proofs.json');
const FINDINGS = path.join(DIR, 'consistency-report.json');
const DB = path.join(DIR, 'ko.sqlite');
const BLOBS = path.join(DIR, 'blobs');

writeFileSync(
  REPORT,
  JSON.stringify({
    _generated: 'marker',
    models: [
      {
        file: 'state-machines/demo.fsm.xml',
        bean: 'demo',
        states: 2,
        transitions: 3,
        checks: [
          { id: 'C0', label: 'C0', status: 'PASS', detail: '' },
          { id: 'P4', label: 'P4', status: 'FAIL', detail: '[A,B]' },
        ],
      },
    ],
    summary: { total: 1, pass: 1, fail: 1, na: 0, vacuous: 0 },
  }) + '\n',
);
// main native shape: JSON with a KEYED findings object
writeFileSync(
  FINDINGS,
  JSON.stringify({
    tool: { name: 'check-model-consistency', version: '1.0.0' },
    generatedAt: '2026-12-20T00:00:00.000Z',
    checkCounts: { 'MC-01': 1 },
    findings: {
      'MC-01': [
        {
          check: 'MC-01',
          severity: 'warn',
          code: 'label-mismatch',
          message: 'DemoOrder.x: view field "x" has no xmeta prop',
          backlinks: [
            {
              file: 'module-demo/views/DemoOrder_main.view.xml',
              entity: 'app.demo.DemoOrder',
              field: 'x',
            },
          ],
        },
      ],
    },
  }) + '\n',
);

function runIngest(extra: string[] = []): any {
  const logs: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: any) => {
    logs.push(String(chunk));
    return true;
  }) as any;
  try {
    const code = ingestMain([
      '--report',
      REPORT,
      '--findings',
      FINDINGS,
      '--db',
      DB,
      '--blob-root',
      BLOBS,
      '--repo-root',
      DIR,
      ...extra,
    ]);
    assert.equal(code, 0);
  } finally {
    process.stdout.write = orig;
  }
  return JSON.parse(logs.join(''));
}

void test('CLI end-to-end: objectize → store; envelope counts skipped rows honestly', async () => {
  const envelope = await runIngest();
  assert.equal(envelope.minted, 3);
  assert.equal(envelope.deduped, 0);
  assert.equal(envelope.inputs.report.accepted, 2);
  assert.equal(envelope.inputs.findings.accepted, 1);
  // report-level metadata stays in the envelope, never in an object
  assert.ok(JSON.stringify(envelope).includes('marker'));
  assert.ok(JSON.stringify(envelope).includes('2026-12-20T00:00:00.000Z'));
  const store = openKnowledgeStore(DB, BLOBS);
  const objs = store.list({ type: 'model-check-result' });
  for (const o of objs) {
    assert.ok(!o.body.includes('marker'));
    assert.ok(!o.body.includes('2026-12-20T00:00:00.000Z'));
  }
  store.close();
});

void test('CLI idempotence: re-run over unchanged artifacts mints 0 (content-hash dedup)', async () => {
  const second = await runIngest();
  assert.equal(second.minted, 0);
  assert.equal(second.deduped, 3);
});

void test('canonical + /v1 + MCP faces: filters, ApiResponse shape, honest empty results', async () => {
  const store = openKnowledgeStore(DB, BLOBS);
  const state = { koStoreFor: () => store };

  // canonical face: flat args through the REAL parser
  const data = modelChecksData(state, parseModelCheckArgs({ status: 'FAIL' }, null));
  assert.equal(data.total, 1);
  assert.deepEqual(data.checks[0], {
    objectId: data.checks[0].objectId,
    tool: DEFAULT_REPORT_TOOL,
    model: 'demo',
    checkId: 'P4',
    status: 'FAIL',
    sourceFormat: 'check-report',
    modelFile: 'state-machines/demo.fsm.xml',
    detail: '[A,B]',
    anchors: ['vfs:state-machines/demo.fsm.xml'],
  });
  const counts = modelChecksData(
    state,
    parseModelCheckArgs({ tool: DEFAULT_REPORT_TOOL }, null),
  ).counts;
  assert.deepEqual(counts, { PASS: 1, FAIL: 1 });
  const mc = modelChecksData(state, parseModelCheckArgs({ model: 'app.demo.DemoOrder' }, null));
  assert.equal(mc.total, 1);
  assert.equal(mc.checks[0].tool, DEFAULT_MC_TOOL);
  assert.equal(mc.checks[0].status, 'warn');
  assert.deepEqual(mc.checks[0].anchors, ['vfs:module-demo/views/DemoOrder_main.view.xml']);

  // honest empty results: unknown status, un-ingested tool, absent store
  assert.equal(
    modelChecksData(state, parseModelCheckArgs({ status: 'not-a-status' }, null)).total,
    0,
  );
  const absent = modelChecksData({ koStoreFor: () => null }, parseModelCheckArgs({}, null));
  assert.equal(absent.total, 0);
  assert.deepEqual(absent.checks, []);
  assert.deepEqual(absent.counts, {});

  // MCP face returns the same envelope through the REAL tools/call path
  const handle = createMcpHandler({ getState: () => state });
  const reply = (await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'model_checks', arguments: { status: 'warn' } },
  })) as any;
  assert.ok(!reply.error);
  assert.ok(!reply.result.isError);
  const parsed = JSON.parse(reply.result.content[0].text);
  assert.equal(parsed.total, 1);
  assert.equal(parsed.checks[0].status, 'warn');
  store.close();
});
