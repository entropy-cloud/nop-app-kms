// tests/mcp.test.ts — MCP stdio server driven as a real subprocess: full handshake
// (initialize -> tools/list -> tools/call) over stdin/stdout newline-delimited JSON-RPC.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as indexMain } from '../index.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');

class McpClient {
  declare proc: any;
  declare buffer: string;
  declare pending: any[];
  constructor(proc: any) {
    this.proc = proc;
    this.buffer = '';
    this.pending = [];
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: any) => {
      this.buffer += chunk;
      let at;
      while ((at = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, at).trim();
        this.buffer = this.buffer.slice(at + 1);
        if (!line) continue;
        this.pending.push(JSON.parse(line));
      }
    });
    proc.stderr.on('data', () => {
      /* server logs */
    });
  }

  send(message: any) {
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async next(timeoutMs = 5000) {
    const start = Date.now();
    while (!this.pending.length) {
      if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for MCP reply');
      await new Promise((r) => setTimeout(r, 25));
    }
    return this.pending.shift();
  }

  async request(id: any, method: any, params?: any) {
    this.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    for (;;) {
      const msg = await this.next();
      if (msg.id === id) return msg;
      // skip notifications
    }
  }
}

async function startServer(t: any, withIndex: boolean) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-mcp-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const cfgPath = path.join(root, 'config.yaml');
  if (withIndex) {
    const doc = path.join(root, 'org-b', 'fee-doc');
    const ch = path.join(doc, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(
      path.join(doc, 'state.yaml'),
      'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
    );
    writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
    writeFileSync(
      path.join(ch, '001-fee.md'),
      'The sync window table lists rates per program tier.',
    );
    writeFileSync(
      path.join(ch, '001-fee.yaml'),
      'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nsummary: fee rates\nkeywords: [fee]\nsource: { pages: [4] }\n',
    );
    await indexMain(['--root', root, '--config', writeCfg(root, cfgPath), '--json']);
  } else {
    writeCfg(root, cfgPath);
  }
  const proc = spawn(process.execPath, [
    path.join(PKG, 'server.ts'),
    'mcp',
    '--root',
    root,
    '--config',
    cfgPath,
  ]);
  t.after(() => {
    proc.kill('SIGTERM');
  });
  return new McpClient(proc);
}

function writeCfg(root: string, cfgPath: string) {
  // adapter: none keeps the test hermetic — otherwise it inherits the default
  // openai-compat endpoint and depends on whether a model happens to be running.
  writeFileSync(
    cfgPath,
    `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\n`,
  );
  return cfgPath;
}

void test('MCP handshake: initialize -> tools/list -> tools/call runs a real search', async (t) => {
  const client = await startServer(t, true);
  const init = await client.request(1, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
  });
  assert.equal(init.result.protocolVersion, '2024-11-05');
  assert.equal(init.result.serverInfo.name, 'knowledge-query');
  client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });

  const tools = await client.request(2, 'tools/list', {});
  assert.deepEqual(
    tools.result.tools.map((x: any) => x.name),
    [
      'search',
      'deepsearch',
      'domain',
      'chapter',
      'stats',
      'wiki_page',
      'wiki_claims',
      'wiki_status',
      'traceability_requirement',
      'traceability_gaps',
      'symbol_trace',
      'impact_analysis',
      'model_checks',
      'derived_knowledge',
    ],
  );
  assert.equal(tools.result.tools[0].inputSchema.required[0], 'q');
  // tool descriptions are written for the agent: they say when to dig deeper
  assert.match(tools.result.tools[0].description, /dig_deeper/);
  // WI12: the traceability tool schemas are derived, not hand-copied — the required
  // args and the frozen kind union come from the openapi document (asserted in detail
  // against the generator in the in-process test below)
  const gaps = tools.result.tools.find((x: any) => x.name === 'traceability_gaps');
  // kind and @selection are optional, so the derived schema carries no required array
  assert.equal(gaps.inputSchema.required, undefined);
  assert.deepEqual(gaps.inputSchema.properties.kind.enum, [
    'unimplemented',
    'untested',
    'unresolved-link',
    'degraded-anchor',
  ]);

  const call = await client.request(3, 'tools/call', {
    name: 'search',
    arguments: { q: 'sync window table', limit: 3 },
  });
  assert.equal(call.result.content[0].type, 'text');
  const payload = JSON.parse(call.result.content[0].text);
  assert.ok(payload.results.length >= 1);
  assert.equal(payload.results[0].doc, 'org-b/fee-doc');
  assert.ok(payload.results[0].source.text_hash, 'provenance travels through MCP');
  assert.ok(payload.guidance, 'agentic search carries the guidance block');
  assert.equal(payload.guidance.dig_deeper[0].doc, 'org-b/fee-doc');

  const stats = await client.request(4, 'tools/call', { name: 'stats', arguments: {} });
  const statsPayload = JSON.parse(stats.result.content[0].text);
  assert.ok(statsPayload.coverage.chunks >= 1);

  const chapter = await client.request(5, 'tools/call', {
    name: 'chapter',
    arguments: { doc: 'org-b/fee-doc', file: '001-fee.md' },
  });
  const chapterPayload = JSON.parse(chapter.result.content[0].text);
  assert.match(chapterPayload.text, /sync window table/i);
  assert.deepEqual(chapterPayload.pages, [4]);

  const domain = await client.request(6, 'tools/call', {
    name: 'domain',
    arguments: { table: 'concepts' },
  });
  const domainPayload = JSON.parse(domain.result.content[0].text);
  assert.equal(domainPayload.table, 'concepts');

  const badDomain = await client.request(7, 'tools/call', {
    name: 'domain',
    arguments: { table: 'nope' },
  });
  assert.equal(badDomain.error.code, -32602);
});

void test('MCP: unknown tool and missing index produce JSON-RPC errors', async (t) => {
  const client = await startServer(t, false);
  await client.request(1, 'initialize', { protocolVersion: '2024-11-05' });
  const unknown = await client.request(2, 'tools/call', { name: 'nope', arguments: {} });
  assert.match(unknown.error.message, /unknown tool/);
  const noIndex = await client.request(3, 'tools/call', { name: 'search', arguments: { q: 'x' } });
  assert.equal(noIndex.error.code, -32002);
  assert.match(noIndex.error.message, /index\.ts/);
  const badMethod = await client.request(4, 'wat/method', {});
  assert.equal(badMethod.error.code, -32601);
});

// ---- WI-A2: scripted agent loop across 5 seed domains (roadmap completion check) ----
// The loop is the cookbook contract: search -> read guidance.dig_deeper -> chapter ->
// cite. No LLM: the agent follows the deterministic guidance mechanically, which is
// exactly how the 3-hop suite (WI-A3) validates the REST surface.

import { ServiceState } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { createMcpHandler } from '../src/mcp.ts';

async function buildRichFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-mcp-agent-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-b', 'ops-manual');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/ops-manual\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  const chapters: [string, string, string, string][] = [
    [
      '001-fees.md',
      'Sync Window Rates',
      'The sync window applies to consumer accounts in europe.',
      'The sync window section lists rates per program tier and region for europe.',
    ],
    [
      '002-msg-0200.md',
      '0200 Financial Transaction Request',
      'The 0200 message carries the financial transaction request fields.',
      '0200 financial transaction request fields include REF, amount, and processing code.',
    ],
    [
      '003-code-05.md',
      'Response Code 05',
      'Response code 05 means do not honor by the consumer.',
      'Authorization response code 05 tells the provider the consumer declined: do not honor.',
    ],
    [
      '004-session-b-tcr.md',
      'TCR Session-B Records',
      'TCR records carry session-b data in the settlement file.',
      'The transaction session-b record TCR groups fee and sync data for settlement.',
    ],
    [
      '005-token-par.md',
      'PAR and Token Provisioning',
      'The payload account reference PAR links token provisioned credentials.',
      'Token provisioning returns a PAR payload account reference and a token unique reference.',
    ],
  ];
  for (const [file, title, summary, body] of chapters) {
    writeFileSync(path.join(ch, file), body);
    writeFileSync(
      path.join(ch, file.replace(/\.md$/, '.yaml')),
      `seq: 1\nfile: ${file}\ntitle: ${title}\nsummary: ${summary}\nkeywords: []\nsource: { pages: [1] }\n`,
    );
  }
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\n`,
  );
  await indexMain(['--root', root, '--config', cfgPath, '--json']);
  const config = await loadConfig({ userConfig: cfgPath });
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  t.after(() => {
    state.close();
  });
  const handle = createMcpHandler({ getState: () => state, log: () => {} });
  return {
    async call(name: string, args: any) {
      const reply: any = await handle({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      if (reply.error) throw new Error(`tool error: ${reply.error.message}`);
      return JSON.parse(reply.result.content[0].text);
    },
  };
}

void test('scripted agent loop completes one seed scenario per domain over MCP', async (t) => {
  const mcp = await buildRichFixture(t);
  const domains: [string, string, string][] = [
    ['fees', 'sync window rates europe', '001-fees.md'],
    ['messages', '0200 financial transaction request fields', '002-msg-0200.md'],
    ['codes', 'response code 05 do not honor', '003-code-05.md'],
    ['session-b', 'TCR session-b record settlement', '004-session-b-tcr.md'],
    ['tokenization', 'PAR payload account reference token provisioning', '005-token-par.md'],
  ];
  for (const [domain, q, expectedChapter] of domains) {
    const search = await mcp.call('search', { q, limit: 5 });
    assert.ok(search.results.length >= 1, `${domain}: search found hits`);
    assert.ok(search.results[0].source?.text_hash, `${domain}: provenance present`);
    // the agent reads guidance.dig_deeper mechanically and opens the top chapter
    const target =
      search.guidance?.dig_deeper?.find((d: any) => d.chapter === expectedChapter) ??
      search.guidance?.dig_deeper?.[0];
    assert.ok(target, `${domain}: guidance.dig_deeper offers a chapter`);
    const chapter = await mcp.call('chapter', { doc: target.doc, file: target.chapter });
    assert.ok(
      chapter.text.length > 0 && chapter.chapter_file === target.chapter,
      `${domain}: chapter deep-read lands (${chapter.chapter_file})`,
    );
    assert.equal(chapter.pages.length, 1, `${domain}: pages travel for citation`);
  }
});

// ---- WI12: MCP traceability tools (mirror parity with the canonical face) ----
//
// The subprocess test above pins tools/list; everything behavioral here runs in-process
// over createMcpHandler against the seeded WI8 ko-store fixture pattern (R1 covered /
// R2 untested / R3 broken link, absent-fingerprint mode). MCP output must deep-equal the
// canonical operation's data envelope — the mechanical form of "MCP mirrors REST".

import {
  KnowledgeObjectStore,
  type KnowledgeObject,
  type ObjectAnchor,
} from '../src/knowledge-objects.ts';
import { TRACEABILITY_GAP_KINDS } from '../src/traceability.ts';
import { buildOpenApiDocument, traceabilityToolSchemas } from '../src/openapi.ts';
import {
  traceabilityRequirementData,
  traceabilityRequirementQueryData,
  traceabilityGapsData,
  symbolTraceData,
  impactAnalysisData,
  derivedKnowledgeData,
  parseSelection,
  applySelection,
} from '../src/http.ts';
import { knowledgeEntryInput } from '../src/knowledge-report.ts';

const WI12_CAPTURED_AT = '2026-12-18T00:00:00.000Z';

function wi12Seed(
  store: KnowledgeObjectStore,
  input: {
    type: KnowledgeObject['type'];
    title: string;
    anchors?: ObjectAnchor[];
    links?: { type: any; to: string; evidence?: string }[];
  },
): KnowledgeObject {
  return store.put({
    type: input.type,
    title: input.title,
    status: 'draft',
    provenance: {
      sourcePath: `fixture://${input.type}/${input.title}`,
      contentHash: `hash-${input.type}-${input.title}`,
      capturedAt: WI12_CAPTURED_AT,
      producer: 'wi12-mcp-test-fixture',
    },
    body: `body of ${input.title}`,
    anchors: input.anchors,
    links: input.links,
  }).object;
}

/** WI8 seeded shape: R1 covered (anchor + implements + verifies test-result),
 *  R2 untested (implements link, no test-result), R3 broken implements link. */
function wi12SeedStore(root: string): KnowledgeObjectStore {
  const store = new KnowledgeObjectStore(path.join(root, 'ko.sqlite'), path.join(root, 'ko-blobs'));
  const r1 = wi12Seed(store, {
    type: 'requirement',
    title: 'R1 order flow',
    anchors: [{ kind: 'code-symbol', ref: 'nop-code:svc:order', confidence: 'heuristic' }],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  wi12Seed(store, {
    type: 'test-result',
    title: 'TR1 order tests',
    links: [{ type: 'verifies', to: r1.id }],
  });
  wi12Seed(store, {
    type: 'requirement',
    title: 'R2 no tests yet',
    links: [{ type: 'implements', to: 'nop-code:svc:billing' }],
  });
  wi12Seed(store, {
    type: 'requirement',
    title: 'R3 broken link',
    links: [{ type: 'implements', to: 'ko_' + 'a'.repeat(32) }],
  });
  return store;
}

/** In-process MCP handler over a ServiceState with (or without) the seeded ko store.
 *  No FTS index is built on purpose: the traceability tools read the ko store, not the
 *  index, so absent-store honesty is the default state of this fixture. */
async function buildTraceabilityFixture(t: any, seeded: boolean) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-mcp-wi12-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const koDb = path.join(root, 'ko.sqlite');
  if (seeded) {
    const ko = wi12SeedStore(root);
    ko.close(); // the service opens its own handle lazily (koStoreFor)
  }
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      `index:\n  root: ${path.join(root, 'index-data')}`,
      'embedding:\n  adapter: none',
    ].join('\n'),
  );
  const config = await loadConfig({ userConfig: cfgPath });
  // ko-store wiring follows the WI8 fixture pattern (traceability-api.test.ts): the
  // config object carries the store location directly, or `db: null` for absent-store.
  if (koDb) config['knowledge-objects'] = { db: koDb, 'blob-root': path.join(root, 'ko-blobs') };
  else config['knowledge-objects'] = { db: null };
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  t.after(() => {
    state.close();
  });
  const handle = createMcpHandler({ getState: () => state, log: () => {} });
  return {
    state,
    async call(name: string, args: any) {
      const reply: any = await handle({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      return reply;
    },
    async ok(name: string, args: any) {
      const reply = await this.call(name, args);
      if (reply.error) throw new Error(`tool error: ${reply.error.message}`);
      return JSON.parse(reply.result.content[0].text);
    },
    requirementId(title: string) {
      const ko = state.koStoreFor();
      if (!ko) throw new Error('ko store expected');
      return ko.list({ type: 'requirement' }).find((o) => o.title === title)!.id;
    },
  };
}

void test('WI12 traceability tool schemas are derived from the openapi document', () => {
  const doc: any = buildOpenApiDocument();
  const schemas = traceabilityToolSchemas();
  // outputSchema IS the response component schema — not a copy of it
  assert.deepEqual(
    schemas.traceability_requirement.outputSchema,
    doc.components.schemas.TraceabilityResponse,
  );
  assert.deepEqual(
    schemas.traceability_gaps.outputSchema,
    doc.components.schemas.TraceabilityGapsResponse,
  );
  assert.deepEqual(schemas.symbol_trace.outputSchema, doc.components.schemas.SymbolTraceResponse);
  // inputSchema: openapi path/query parameters become MCP arguments. T1: the
  // requirement tool derives from the NEW /v1/traceability/requirement query path —
  // requirementId and requirementKey are both OPTIONAL (exactly-one enforced at call
  // time), so no required array exists and both descriptions match the document.
  const reqParams = doc.paths['/v1/traceability/requirement'].get.parameters;
  assert.deepEqual(
    schemas.traceability_requirement.inputSchema.properties.requirementId.description,
    reqParams[0].description,
  );
  assert.deepEqual(
    schemas.traceability_requirement.inputSchema.properties.requirementKey.description,
    reqParams[1].description,
  );
  assert.equal(schemas.traceability_requirement.inputSchema.required, undefined);
  assert.deepEqual(Object.keys(schemas.traceability_requirement.inputSchema.properties).sort(), [
    '@selection',
    'requirementId',
    'requirementKey',
  ]);
  const gapsParam = doc.paths['/v1/traceability/gaps'].get.parameters[0];
  assert.deepEqual(
    schemas.traceability_gaps.inputSchema.properties.kind.enum,
    gapsParam.schema.enum,
  );
  assert.deepEqual(schemas.traceability_gaps.inputSchema.properties.kind.enum, [
    ...TRACEABILITY_GAP_KINDS,
  ]);
  assert.deepEqual(schemas.symbol_trace.inputSchema.required, ['ref']);
  // T7: the derived output schema carries evidenceRefs on every chain leg — single
  // source, no hand-written parallel schema
  const legSchema = doc.components.schemas.TraceabilityResponse.properties.chain.items;
  assert.ok(legSchema.required.includes('evidenceRefs'));
  assert.equal(legSchema.properties.evidenceRefs.type, 'array');
  assert.deepEqual(
    schemas.traceability_requirement.outputSchema.properties.chain.items,
    legSchema,
  );
  // T2: the verification field is registered on the same single source — the derived
  // output schema mirrors the TraceabilityResponse component additively
  const verificationSchema =
    doc.components.schemas.TraceabilityResponse.properties.verification;
  assert.ok(
    doc.components.schemas.TraceabilityResponse.required.includes('verification'),
  );
  assert.deepEqual(
    schemas.traceability_requirement.outputSchema.properties.verification,
    verificationSchema,
  );
  assert.deepEqual(verificationSchema.properties.outcomes.required, [
    'passed',
    'failed',
    'skipped',
    'unknown',
  ]);
  // T6: the acceptanceRefs denominator field is registered on the same single source —
  // additive, OPTIONAL (absent sidecar = absent field), verification is a closed union
  const acceptanceSchema =
    doc.components.schemas.TraceabilityResponse.properties.acceptanceRefs;
  assert.equal(
    doc.components.schemas.TraceabilityResponse.required.includes('acceptanceRefs'),
    false,
  );
  assert.deepEqual(acceptanceSchema.items.required, ['ref', 'verification']);
  assert.deepEqual(acceptanceSchema.items.properties.verification.enum, [
    'automated',
    'manual',
  ]);
  assert.deepEqual(
    schemas.traceability_requirement.outputSchema.properties.acceptanceRefs,
    acceptanceSchema,
  );
  // every tool accepts the optional @selection projection argument
  for (const name of ['traceability_requirement', 'traceability_gaps', 'symbol_trace']) {
    assert.equal(schemas[name].inputSchema.properties['@selection'].type, 'string');
    assert.ok(schemas[name].inputSchema.properties['@selection'].description.length > 0);
  }
  // T5: derived_knowledge joins the single-source derivation — input schema from the
  // /v1/knowledge/derived query path, output schema IS the DerivedKnowledgeResponse
  // component, and the component registers items[].unresolvedRefs additively.
  assert.deepEqual(schemas.derived_knowledge.outputSchema, doc.components.schemas.DerivedKnowledgeResponse);
  const derivedParams = doc.paths['/v1/knowledge/derived'].get.parameters.map((p: any) => p.name);
  assert.deepEqual(derivedParams, ['epistemic', 'channel', 'kind', 'subject', 'scope']);
  assert.deepEqual(Object.keys(schemas.derived_knowledge.inputSchema.properties).sort(), [
    '@selection',
    'channel',
    'epistemic',
    'kind',
    'scope',
    'subject',
  ]);
  assert.equal(schemas.derived_knowledge.inputSchema.required, undefined);
  const itemSchema = doc.components.schemas.DerivedKnowledgeResponse.properties.items.items;
  assert.equal(itemSchema.required.includes('unresolvedRefs'), false);
  assert.deepEqual(itemSchema.properties.unresolvedRefs.items.required, ['field', 'token', 'reason']);
  assert.deepEqual(itemSchema.properties.unresolvedRefs.items.properties.field.enum, [
    'subject',
    'derivedFrom',
    'inputs',
    'suggests',
  ]);
  assert.deepEqual(itemSchema.properties.unresolvedRefs.items.properties.reason.enum, [
    'not-found',
    'no-accepted-version',
    'logical-key-conflict',
    'wrong-target-type',
  ]);
});

void test('WI12 traceability_requirement returns the honest envelope and mirrors the canonical face', async (t) => {
  const fx = await buildTraceabilityFixture(t, true);
  const r1 = fx.requirementId('R1 order flow');

  // mirror parity: MCP output deep-equals the canonical operation's data envelope.
  // Both sides are compared post-JSON-round-trip: the MCP wire IS JSON (content[0].text),
  // so undefined-valued keys that stringify drops are not observable differences.
  const canonical = JSON.parse(JSON.stringify(await traceabilityRequirementData(fx.state, r1)));
  const mcp = await fx.ok('traceability_requirement', { requirementId: r1 });
  assert.deepEqual(mcp, canonical);
  // honest envelope contents through result.content[0].text
  assert.equal(mcp.requirementId, r1);
  assert.equal(mcp.fingerprintState, 'absent');
  assert.deepEqual(mcp.coverage, { implemented: true, verified: true });
  // absent-mode anchors are degraded, not dropped: typed gaps, never errors
  assert.deepEqual(
    mcp.gaps.map((g: any) => g.kind),
    ['degraded-anchor', 'degraded-anchor'],
  );
  assert.ok(mcp.chain.length > 0, 'covered requirement has chain legs');

  // @selection projects the MCP output exactly as the canonical face does
  const projected = await fx.ok('traceability_requirement', {
    requirementId: r1,
    '@selection': 'requirementId,coverage{implemented,verified}',
  });
  assert.deepEqual(projected, {
    requirementId: r1,
    coverage: { implemented: true, verified: true },
  });
  assert.deepEqual(
    applySelection(canonical, parseSelection('requirementId,coverage{implemented,verified}')),
    projected,
    'MCP projection equals the canonical-face projection',
  );

  // unknown selection field: hard -32602 naming the field (invalid-selection semantics)
  const badSelection = await fx.call('traceability_requirement', {
    requirementId: r1,
    '@selection': 'requirementId,nope',
  });
  assert.equal(badSelection.error.code, -32602);
  assert.match(badSelection.error.message, /nope/);

  // unknown id is the single tool-error case (mirrors the canonical 404, isError surface)
  const unknownId = await fx.call('traceability_requirement', {
    requirementId: 'ko_' + 'b'.repeat(32),
  });
  assert.equal(unknownId.result.isError, true);
  assert.match(unknownId.result.content[0].text, /requirement not found/);

  // missing required argument: schema-gate protocol error
  const missing = await fx.call('traceability_requirement', {});
  assert.equal(missing.error.code, -32602);
  assert.match(missing.error.message, /requirementId/);
});

void test('WI12 traceability_gaps full and kind-filtered runs, unknown kind is -32602', async (t) => {
  const fx = await buildTraceabilityFixture(t, true);

  // mirror parity for the full report (all three requirements carry at least one gap:
  // R1's absent-mode anchors are degraded, R2 is untested, R3's link target is missing)
  const canonical = JSON.parse(JSON.stringify(await traceabilityGapsData(fx.state, null)));
  const full = await fx.ok('traceability_gaps', {});
  assert.deepEqual(full, canonical);
  assert.equal(full.total, 3);
  const kindsOf = (rows: any[]) => rows.flatMap((r: any) => r.gaps.map((g: any) => g.kind));
  assert.ok(kindsOf(full.requirements).includes('untested'));
  assert.ok(kindsOf(full.requirements).includes('unresolved-link'));

  // kind-filtered run mirrors the canonical filtered report
  const canonicalUntested = JSON.parse(
    JSON.stringify(await traceabilityGapsData(fx.state, 'untested')),
  );
  const untested = await fx.ok('traceability_gaps', { kind: 'untested' });
  assert.deepEqual(untested, canonicalUntested);
  assert.equal(untested.total, 2); // R2 + R3 lack test results
  assert.deepEqual(kindsOf(untested.requirements), ['untested', 'untested']);

  // unknown kind: -32602 carrying the frozen WI7 union (canonical invalid-parameter mirror)
  const badKind = await fx.call('traceability_gaps', { kind: 'stale-anchor' });
  assert.equal(badKind.error.code, -32602);
  assert.match(badKind.error.message, /unimplemented\|untested\|unresolved-link\|degraded-anchor/);

  // @selection works on the report envelope too
  const projected = await fx.ok('traceability_gaps', {
    kind: 'untested',
    '@selection': 'total,kinds',
  });
  assert.deepEqual(projected, { total: 2, kinds: [...TRACEABILITY_GAP_KINDS] });
});

void test('WI12 symbol_trace: hits, honest empty, and missing ref', async (t) => {
  const fx = await buildTraceabilityFixture(t, true);

  // anchored ref: incoming implements link + stored code-symbol anchor
  const canonicalHit = JSON.parse(
    JSON.stringify(await symbolTraceData(fx.state, 'nop-code:svc:order')),
  );
  const hit = await fx.ok('symbol_trace', { ref: 'nop-code:svc:order' });
  assert.deepEqual(hit, canonicalHit);
  assert.equal(hit.total, 2);
  assert.deepEqual(hit.objects.map((o: any) => [o.leg, o.direction]).sort(), [
    ['code-symbol-anchor', 'stored-anchor'],
    ['implements', 'incoming'],
  ]);

  // honest empty: a ref nothing references is total: 0, never an error
  const canonicalEmpty = JSON.parse(
    JSON.stringify(await symbolTraceData(fx.state, 'nop-code:svc:nothing')),
  );
  const empty = await fx.ok('symbol_trace', { ref: 'nop-code:svc:nothing' });
  assert.deepEqual(empty, canonicalEmpty);
  assert.deepEqual(empty, {
    ref: 'nop-code:svc:nothing',
    objects: [],
    total: 0,
    fingerprintState: 'absent',
    gaps: [],
  });

  // missing required argument: schema-gate protocol error
  const missing = await fx.call('symbol_trace', {});
  assert.equal(missing.error.code, -32602);
  assert.match(missing.error.message, /ref/);
});

void test('T4 impact_analysis: mirror parity, honest gaps, parameter errors', async (t) => {
  const fx = await buildTraceabilityFixture(t, true);

  // mirror parity with the canonical face
  const canonical = JSON.parse(
    JSON.stringify(await impactAnalysisData(fx.state, { refs: ['nop-code:svc:order'] })),
  );
  const hit = await fx.ok('impact_analysis', { refs: ['nop-code:svc:order'] });
  assert.deepEqual(hit, canonical);
  assert.equal(hit.affectedRequirements.length >= 1, true);
  assert.deepEqual(hit.warnings, ['code-graph-edges-may-be-incomplete']);

  // depth rides through the derived schema as a flat integer argument
  const depth2 = await fx.ok('impact_analysis', {
    refs: ['nop-code:svc:order'],
    depth: 2,
  });
  assert.deepEqual(depth2, await impactAnalysisData(fx.state, { refs: ['nop-code:svc:order'], depth: 2 }));

  // @selection projects the envelope like every canonical face
  const projected = await fx.ok('impact_analysis', {
    refs: ['nop-code:svc:order'],
    '@selection': 'refs,truncated,warnings',
  });
  assert.deepEqual(projected, {
    refs: ['nop-code:svc:order'],
    truncated: false,
    warnings: ['code-graph-edges-may-be-incomplete'],
  });

  // parameter errors: non-array refs and foreign schemes are -32602
  const notArray = await fx.call('impact_analysis', { refs: 'nop-code:svc:order' });
  assert.equal(notArray.error.code, -32602);
  const badScheme = await fx.call('impact_analysis', { refs: ['ko_' + 'a'.repeat(32)] });
  assert.equal(badScheme.error.code, -32602);
  assert.match(badScheme.error.message, /nop-code:<symbolId> or vfs:<path>/);
});

void test('WI12 absent-store honesty: empty envelopes, never errors', async (t) => {
  const fx = await buildTraceabilityFixture(t, false);

  const gaps = await fx.ok('traceability_gaps', {});
  assert.deepEqual(gaps, {
    requirements: [],
    total: 0,
    kinds: [...TRACEABILITY_GAP_KINDS],
    conflicts: [],
    unresolvedKeys: [],
  });
  const trace = await fx.ok('symbol_trace', { ref: 'nop-code:svc:order' });
  assert.deepEqual(trace, {
    ref: 'nop-code:svc:order',
    objects: [],
    total: 0,
    fingerprintState: 'absent',
    gaps: [], // T8: gaps is ALWAYS present, [] when none
  });
  // the ONE error case: unknown id over an absent store
  const unknownId = await fx.call('traceability_requirement', {
    requirementId: 'ko_' + 'c'.repeat(32),
  });
  assert.equal(unknownId.result.isError, true);
  assert.match(unknownId.result.content[0].text, /requirement not found/);
});

// ---- M3-WI9: derived_knowledge tool (hermetic temp store, mirror parity) ----

const WI9_CAPTURED_AT = '2026-12-21T00:00:00.000Z';

/** In-process handler over an explicitly configured TEMP knowledge-object store:
 *  never the developer's default index-data/knowledge-objects.sqlite. */
async function buildDerivedKnowledgeFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-mcp-wi9-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const koDb = path.join(root, 'ko.sqlite');
  const koBlobs = path.join(root, 'ko-blobs');
  const seed = new KnowledgeObjectStore(koDb, koBlobs);
  const entries: ['checks' | 'facts' | 'signals' | 'judgments', Record<string, unknown>][] = [
    [
      'checks',
      {
        id: 'C1',
        subject: 'svc/order',
        scope: 'module-order',
        verdict: 'FAIL',
        message: 'terminal unreachable',
        epistemic: 'proved',
        approx: 'exact',
        assumptions: [],
      },
    ],
    [
      'facts',
      {
        id: 'F1',
        kind: 'coverage',
        subject: 'svc/order',
        scope: 'module-order',
        epistemic: 'measured',
        value: 6,
        provenance: 'fsm-check P1 census',
        derivedFrom: ['C1'],
      },
    ],
    [
      'signals',
      {
        id: 'S1',
        kind: 'risk-rank',
        subject: 'svc/order',
        epistemic: 'heuristic',
        score: 0.8,
        confidence: 0.6,
        reason: 'C1 ranks above average risk',
        provenance: 'fsm-check P1',
        suggests: ['review:C1'],
      },
    ],
    [
      'judgments',
      {
        id: 'J1',
        question: 'Is the C1 failure a real defect?',
        verdict: 'accept',
        epistemic: 'judged',
        actor: 'human:maintainer',
        rationale: 'the witness replays',
        inputs: ['F1'],
        observedAt: '2026-12-21T04:02:00Z',
      },
    ],
  ];
  for (const [channel, entry] of entries)
    seed.put(
      knowledgeEntryInput(entry, channel, { capturedAt: WI9_CAPTURED_AT, domain: 'wi9-mcp' }),
    );
  seed.close();

  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      `index:\n  root: ${path.join(root, 'index-data')}`,
      'embedding:\n  adapter: none',
    ].join('\n'),
  );
  const config = await loadConfig({ userConfig: cfgPath });
  // explicit store wiring (the plan forbids reading the default database)
  config['knowledge-objects'] = { db: koDb, 'blob-root': koBlobs };
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  t.after(() => {
    state.close();
  });
  const handle = createMcpHandler({ getState: () => state, log: () => {} });
  return {
    state,
    call(name: string, args: any) {
      return handle({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }) as any;
    },
    async ok(name: string, args: any) {
      const reply = await this.call(name, args);
      if (reply.error) throw new Error(`tool error: ${reply.error.message}`);
      return JSON.parse(reply.result.content[0].text);
    },
  };
}

void test('M3-WI9 derived_knowledge: registered read-only, mirrors canonical, projects', async (t) => {
  const fx = await buildDerivedKnowledgeFixture(t);
  const handle = createMcpHandler({ getState: () => fx.state, log: () => {} });
  const list: any = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const names = list.result.tools.map((tool: any) => tool.name);
  assert.ok(names.includes('derived_knowledge'));
  // exactly one derived-knowledge tool, and no mutation verb anywhere on the surface
  assert.deepEqual(
    names.filter((name: string) => name.startsWith('derived')),
    ['derived_knowledge'],
  );
  assert.equal(
    names.filter((name: string) =>
      /(^|_)(put|write|delete|update|set|add|remove|mint|revoke)($|_)/.test(name),
    ).length,
    0,
  );
  const tool = list.result.tools.find((x: any) => x.name === 'derived_knowledge');
  assert.match(tool.description, /READ-ONLY/);
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), [
    '@selection',
    'channel',
    'epistemic',
    'kind',
    'scope',
    'subject',
  ]);
  assert.equal(tool.inputSchema.required, undefined);

  // mirror parity with the canonical operation's data envelope (JSON round-trip: the
  // MCP wire is JSON, so undefined-valued keys are not observable differences)
  const canonical = JSON.parse(
    JSON.stringify(derivedKnowledgeData(fx.state, { subject: 'svc/order' })),
  );
  const viaMcp = await fx.ok('derived_knowledge', { subject: 'svc/order' });
  assert.deepEqual(viaMcp, canonical);
  assert.equal(viaMcp.total, 3);
  // judgment actor/rationale stay readable and unrewritten
  const judgment = await fx.ok('derived_knowledge', { epistemic: 'judged' });
  assert.equal(judgment.items[0].actor, 'human:maintainer');
  assert.equal(judgment.items[0].rationale, 'the witness replays');

  // @selection projects the envelope exactly like the canonical face
  const projected = await fx.ok('derived_knowledge', {
    '@selection': 'total,counts{byEpistemic,byChannel}',
  });
  assert.deepEqual(projected, {
    total: 4,
    counts: {
      byEpistemic: { proved: 1, measured: 1, heuristic: 1, judged: 1 },
      byChannel: { checks: 1, facts: 1, signals: 1, judgments: 1 },
    },
  });
  const badSelection = await fx.call('derived_knowledge', { '@selection': 'total,nope' });
  assert.equal(badSelection.error.code, -32602);
  assert.match(badSelection.error.message, /nope/);
});

void test('WI12 traceability_requirement accepts requirementKey (T1) and mirrors the canonical face', async (t) => {
  const fx = await buildTraceabilityFixture(t, true);
  const ko = fx.state.koStoreFor();
  const r1 = fx.requirementId('R1 order flow');
  ko!.attachLogicalKey(r1, 'acme:r1');
  ko!.setStatus(r1, 'accepted');
  const viaKey = await fx.ok('traceability_requirement', { requirementKey: 'acme:r1' });
  assert.equal(viaKey.requirementId, r1);
  assert.equal(viaKey.requirementKey, 'acme:r1');
  assert.equal(viaKey.versionState, 'current');
  // mirror parity with the canonical operation on the same store
  const canonical = JSON.parse(
    JSON.stringify(await traceabilityRequirementQueryData(fx.state, { requirementKey: 'acme:r1' })),
  );
  assert.deepEqual(viaKey, canonical);
  // both/neither is the protocol error
  const both = await fx.call('traceability_requirement', {
    requirementId: r1,
    requirementKey: 'acme:r1',
  });
  assert.equal(both.error.code, -32602);
  const neither = await fx.call('traceability_requirement', {});
  assert.equal(neither.error.code, -32602);
  // unknown key → the canonical error surface, translated to the -32602 protocol error
  const unknown = await fx.call('traceability_requirement', { requirementKey: 'acme:never' });
  assert.equal(unknown.error.code, -32602);
  assert.match(unknown.error.message, /requirementKey not found/);
});
