// tests/derived-knowledge-cli.test.ts — M3-WI9 Phase 2: the transport-facing pieces of
// the derived-knowledge query face: flat argument parsing, function-level filtering over
// data ingested by the REAL M3-WI8 CLI, and the `search`-scope gate on both the canonical
// `/r/KnowledgeQueryApi__derivedKnowledge` face and the `GET /v1/knowledge/derived`
// adapter (same gate precedent as `__modelChecks` / `/v1/model/`).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openKnowledgeStore } from '../src/knowledge-store.ts';
import {
  ServiceState,
  startHttpServer,
  parseDerivedKnowledgeArgs,
  derivedKnowledgeData,
} from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { main as ingestMain } from '../src/ingest-knowledge-report.ts';

const CAPTURED_AT = '2026-12-21T00:00:00.000Z';

const CHECK = {
  id: 'C1',
  subject: 'svc/order',
  scope: 'module-order',
  verdict: 'FAIL',
  message: 'terminal unreachable',
  epistemic: 'proved',
  approx: 'exact',
  polarity: 'reach',
  assumptions: [],
};
const FACT = {
  id: 'F1',
  kind: 'coverage',
  subject: 'svc/order',
  scope: 'module-order',
  epistemic: 'measured',
  value: 6,
  provenance: 'fsm-check P1 census',
  derivedFrom: ['C1'],
};
const SIGNAL = {
  id: 'S1',
  kind: 'risk-rank',
  subject: 'svc/order',
  epistemic: 'heuristic',
  score: 0.8,
  confidence: 0.6,
  reason: 'C1 ranks above average risk',
  provenance: 'fsm-check P1',
  suggests: ['review:C1'],
};
const JUDGMENT = {
  id: 'J1',
  question: 'Is the C1 failure a real defect?',
  verdict: 'accept',
  epistemic: 'judged',
  actor: 'human:maintainer',
  rationale: 'the witness replays',
  inputs: ['F1'],
  observedAt: '2026-12-21T04:02:00Z',
};

function reportDoc(): Record<string, unknown> {
  return {
    schema: 'knowledge-report-v1',
    domain: 'wi9-cli',
    checks: [CHECK],
    facts: [FACT],
    signals: [SIGNAL],
    judgments: [JUDGMENT],
    summary: {
      checks: { applicable: 1, pass: 0, fail: 1, notApplicable: 0, vacuous: 0 },
      facts: 1,
      signals: 1,
      judgments: 1,
    },
  };
}

/** Temp workspace: the report file plus the ko store the WI8 CLI ingests into. */
function workspace(): { root: string; db: string; blobs: string; close: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), 'wi9-cli-'));
  return {
    root,
    db: path.join(root, 'ko.sqlite'),
    blobs: path.join(root, 'blobs'),
    close: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Run the real WI8 ingest CLI over the four-channel report; returns the store path. */
function ingest(ws: { root: string; db: string; blobs: string }): void {
  const file = path.join(ws.root, 'report.json');
  writeFileSync(file, `${JSON.stringify(reportDoc())}\n`);
  const logs: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: any) => {
    logs.push(String(chunk));
    return true;
  }) as any;
  try {
    assert.equal(
      ingestMain([
        '--report',
        file,
        '--db',
        ws.db,
        '--blob-root',
        ws.blobs,
        '--repo-root',
        ws.root,
        '--captured-at',
        CAPTURED_AT,
      ]),
      0,
    );
  } finally {
    process.stdout.write = orig;
  }
  const envelope = JSON.parse(logs.join(''));
  assert.equal(envelope.totals.accepted, 4);
  assert.equal(envelope.totals.minted, 4);
}

void test('parseDerivedKnowledgeArgs: every key parsed and trimmed, empty values dropped', () => {
  assert.deepEqual(parseDerivedKnowledgeArgs({}, null), {});
  assert.deepEqual(
    parseDerivedKnowledgeArgs(
      { epistemic: ' proved ', channel: 'facts', kind: '', subject: null, scope: 'module-order' },
      null,
    ),
    { epistemic: 'proved', channel: 'facts', scope: 'module-order' },
  );
  // body wins over query for the same key (flat-args convention of the canonical face)
  assert.deepEqual(parseDerivedKnowledgeArgs({ epistemic: 'proved' }, { epistemic: 'judged' }), {
    epistemic: 'judged',
  });
  // numbers are coerced like every other flat string arg
  assert.deepEqual(parseDerivedKnowledgeArgs({ kind: 42 }, null), { kind: '42' });
});

void test('derivedKnowledgeData filters over data ingested by the real WI8 CLI', () => {
  const ws = workspace();
  try {
    ingest(ws);
    const store = openKnowledgeStore(ws.db, ws.blobs);
    const state = { koStoreFor: () => store };

    const all = derivedKnowledgeData(state);
    assert.equal(all.total, 4);
    assert.deepEqual(all.counts.byEpistemic, {
      proved: 1,
      measured: 1,
      heuristic: 1,
      judged: 1,
    });
    assert.deepEqual(all.counts.byChannel, {
      checks: 1,
      facts: 1,
      signals: 1,
      judgments: 1,
    });

    assert.equal(derivedKnowledgeData(state, { epistemic: 'proved' }).total, 1);
    assert.equal(derivedKnowledgeData(state, { kind: 'coverage' }).total, 1);
    assert.equal(derivedKnowledgeData(state, { subject: 'svc/order' }).total, 3);
    assert.equal(derivedKnowledgeData(state, { scope: 'module-order' }).total, 2);
    const judged = derivedKnowledgeData(state, { channel: 'judgments' }).items[0];
    assert.equal(judged.actor, 'human:maintainer');
    assert.equal(judged.rationale, 'the witness replays');
    assert.equal(judged.question, 'Is the C1 failure a real defect?');

    // honest empty: unknown value and absent store
    assert.equal(derivedKnowledgeData(state, { epistemic: 'certain' }).total, 0);
    const absent = derivedKnowledgeData({ koStoreFor: () => null });
    assert.equal(absent.total, 0);
    assert.deepEqual(absent.items, []);
    assert.deepEqual(absent.counts, { byEpistemic: {}, byChannel: {} });
    store.close();
  } finally {
    ws.close();
  }
});

void test('missing search scope: canonical and /v1 adapter both deny (403), search scope passes', async (t) => {
  const ws = workspace();
  t.after(() => {
    ws.close();
  });
  ingest(ws);
  const cfgPath = path.join(ws.root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${ws.root}`,
      'index:',
      `  root: ${path.join(ws.root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'server:',
      '  auth-tokens:',
      '    - token: wi9-search-tok',
      '      scopes: [search]',
      '    - token: wi9-graph-tok',
      '      scopes: [graph]',
    ].join('\n'),
  );
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  // Explicit store location: never the developer's default index-data database.
  config['knowledge-objects'] = { db: ws.db, 'blob-root': ws.blobs };
  const state = await ServiceState.open({
    config,
    root: ws.root,
    indexRoot: path.join(ws.root, 'index-data'),
    log: () => {},
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const auth = (tok: string) => ({ authorization: `Bearer ${tok}` });

  // canonical /r/ face: nop-auth no-permission envelope
  const canonicalDenied = await fetch(`${base}/r/KnowledgeQueryApi__derivedKnowledge`, {
    headers: auth('wi9-graph-tok'),
  });
  assert.equal(canonicalDenied.status, 403);
  const canonicalBody = await canonicalDenied.json();
  assert.equal(canonicalBody.status, -1);
  assert.equal(canonicalBody.code, 'nop.err.auth.no-permission');
  assert.deepEqual(canonicalBody.errors, { scope: 'search' });

  // /v1 adapter face: the /v1 taxonomy envelope
  const adapterDenied = await fetch(`${base}/v1/knowledge/derived`, {
    headers: auth('wi9-graph-tok'),
  });
  assert.equal(adapterDenied.status, 403);
  const adapterBody = await adapterDenied.json();
  assert.equal(adapterBody.error.code, 'permission-denied');
  assert.equal(adapterBody.error.detail?.scope, 'search');

  // a search-scoped token passes both faces with the same data
  const canonicalOk = await fetch(
    `${base}/r/KnowledgeQueryApi__derivedKnowledge?epistemic=proved`,
    { headers: auth('wi9-search-tok') },
  );
  assert.equal(canonicalOk.status, 200);
  const canonicalData = (await canonicalOk.json()).data;
  assert.equal(canonicalData.total, 1);
  const adapterOk = await fetch(`${base}/v1/knowledge/derived?epistemic=proved`, {
    headers: auth('wi9-search-tok'),
  });
  assert.equal(adapterOk.status, 200);
  const adapterData = await adapterOk.json();
  assert.deepEqual(adapterData.items, canonicalData.items);
  assert.match(adapterData.usage, /READ-ONLY/);
});
