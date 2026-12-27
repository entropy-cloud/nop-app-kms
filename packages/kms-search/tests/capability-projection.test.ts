// tests/capability-projection.test.ts — M6-WI19 additive service projection:
// 12-item closed catalog, direction/epistemic per edge, canonical three-key
// {schema,runId,data} responses, MCP 29 tools with first 17 unchanged,
// three frozen fixtures byte-invariant, strict controlled CLI seam.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAPABILITY_CATALOG_MCP_V1, OPERATIONS } from '../src/api-catalog.ts';
import { ALL_CANONICAL_OPERATIONS, buildCanonicalOpenApi } from '../src/openapi-canonical.ts';
import {
  CAPABILITY_CATALOG_KEYS,
  CAPABILITY_DIRECTIONS,
  CAPABILITY_EPISTEMIC,
  CAPABILITY_RESPONSE_KEYS,
  CAPABILITY_TIMEOUT_MS,
  CapabilityProjectionError,
  capabilityArgsToCliArgs,
  capabilityRowBy,
  runCapabilityProjection,
} from '../src/capability-projection.ts';
import { createMcpHandler } from '../src/mcp.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const REPO = path.resolve(PKG, '..', '..');
const FIXTURES = path.join(HERE, 'fixtures');
const FROZEN = [
  'packages/kms-search/tests/fixtures/conformance-cases.yaml',
  'packages/kms-search/tests/fixtures/canonical-parity.json',
  'packages/kms-search/tests/fixtures/traceability-tool-schemas.json',
];
const FROZEN_SHA_PREFIX = ['201a0b01', 'b9982371', '7bdac50b'];
const EXPECTED_ORDER = [
  'capability_denominator',
  'capability_coverage',
  'semantic_validate',
  'semantic_prove',
  'semantic_analyze_change',
  'field_certificate',
  'field_channel_negation',
  'runtime_differential',
  'quantity_obligations',
  'derived_family',
  'unified_change_plan',
  'draft_validate',
];
const EXPECTED_DIRECTION: Record<string, string> = {
  capability_denominator: 'in',
  capability_coverage: 'in',
  semantic_validate: 'both',
  semantic_prove: 'both',
  semantic_analyze_change: 'both',
  field_certificate: 'both',
  field_channel_negation: 'in',
  runtime_differential: 'both',
  quantity_obligations: 'both',
  derived_family: 'in',
  unified_change_plan: 'both',
  draft_validate: 'both',
};
const EXPECTED_EPISTEMIC: Record<string, string> = {
  capability_denominator: 'measured',
  capability_coverage: 'measured',
  semantic_validate: 'proved',
  semantic_prove: 'proved',
  semantic_analyze_change: 'proved',
  field_certificate: 'measured',
  field_channel_negation: 'measured',
  runtime_differential: 'proved',
  quantity_obligations: 'proved',
  derived_family: 'heuristic',
  unified_change_plan: 'heuristic',
  draft_validate: 'judged',
};
const EXPECTED_FIRST_17 = [
  'search', 'deepsearch', 'domain', 'chapter', 'stats',
  'wiki_page', 'wiki_claims', 'wiki_status',
  'traceability_requirement', 'traceability_gaps', 'symbol_trace',
  'impact_analysis', 'model_checks', 'derived_knowledge',
  'graph_neighbors', 'graph_path', 'field_impact',
];

function sha256Bytes(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

void test('catalog: 12 closed-key rows in fixed order with per-edge direction/epistemic', () => {
  assert.equal(CAPABILITY_CATALOG_MCP_V1.length, 12);
  assert.ok(Object.isFrozen(CAPABILITY_CATALOG_MCP_V1));
  assert.deepEqual(CAPABILITY_CATALOG_MCP_V1.map((r) => r.id), EXPECTED_ORDER);
  for (const row of CAPABILITY_CATALOG_MCP_V1) {
    assert.deepEqual(Object.keys(row), [...CAPABILITY_CATALOG_KEYS]);
    assert.ok(Object.isFrozen(row) && Object.isFrozen(row.args));
    assert.equal(row.mcpTool, row.id);
    assert.equal(row.rpc, `NopKmsAnalysisApi__${row.id.split('_').map((p) => p[0].toUpperCase() + p.slice(1)).join('')}`);
    assert.equal(row.scope, 'search');
    assert.ok(row.cli.startsWith('node tools/'));
    assert.ok(CAPABILITY_DIRECTIONS.includes(row.direction));
    assert.ok(CAPABILITY_EPISTEMIC.includes(row.epistemic));
    assert.equal(row.direction, EXPECTED_DIRECTION[row.id]);
    assert.equal(row.epistemic, EXPECTED_EPISTEMIC[row.id]);
    assert.equal(capabilityRowBy(row.rpc)?.id, row.id);
    assert.equal(capabilityRowBy(row.mcpTool)?.id, row.id);
  }
  assert.equal(CAPABILITY_TIMEOUT_MS, 30_000);
  assert.deepEqual(CAPABILITY_RESPONSE_KEYS, ['schema', 'runId', 'data']);
});

void test('canonical registry declares all 12 /r/NopKmsAnalysisApi__* operations', () => {
  const openapi = buildCanonicalOpenApi() as any;
  for (const row of CAPABILITY_CATALOG_MCP_V1) {
    const ops = OPERATIONS.filter((o) => o.rpc === row.rpc);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].path, `/r/${row.rpc}`);
    assert.equal(ops[0].scope, 'search');
    assert.deepEqual(ops[0].methods, ['GET', 'POST']);
    const canon = ALL_CANONICAL_OPERATIONS.filter((o) => o.name === row.rpc);
    assert.equal(canon.length, 1);
    assert.equal(canon[0].returns, '{schema,runId,data}');
    assert.equal(openapi.paths[`/r/${row.rpc}`].get.operationId, row.rpc);
    assert.ok(openapi.paths[`/r/${row.rpc}`].get.summary.includes(`direction=${row.direction}`));
    assert.ok(openapi.paths[`/r/${row.rpc}`].get.summary.includes(`epistemic=${row.epistemic}`));
  }
});

void test('frozen fixtures stay byte-identical to HEAD and traceabilityToolSchemas() untouched', async () => {
  const { traceabilityToolSchemas } = await import('../src/traceability-schemas.ts');
  assert.deepEqual(
    traceabilityToolSchemas(),
    JSON.parse(readFileSync(path.join(FIXTURES, 'traceability-tool-schemas.json'), 'utf8')),
  );
  const diff = spawnSync('git', ['diff', '--exit-code', 'HEAD', '--', ...FROZEN], {
    cwd: REPO,
    encoding: 'utf8',
  });
  assert.equal(diff.status, 0, `frozen fixtures changed: ${diff.stdout}${diff.stderr}`);
  for (let i = 0; i < FROZEN.length; i++) {
    const bytes = readFileSync(path.join(REPO, FROZEN[i]));
    assert.equal(sha256Bytes(bytes).slice(0, 8), FROZEN_SHA_PREFIX[i]);
    const head = spawnSync('git', ['show', `HEAD:${FROZEN[i]}`], {
      cwd: REPO,
      maxBuffer: 32 * 1024 * 1024,
    });
    assert.equal(head.status, 0);
    assert.equal(bytes.equals(head.stdout), true, `${FROZEN[i]} byte-identity`);
  }
});

void test('MCP exposes 29 tools: first 17 positions invariant, 12 read-only appended', async () => {
  const handler = createMcpHandler({ getState: () => ({}) });
  const list: any = await handler({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const names = list.result.tools.map((t: any) => t.name);
  assert.equal(names.length, 29);
  assert.deepEqual(names.slice(0, 17), EXPECTED_FIRST_17);
  assert.deepEqual(names.slice(17), EXPECTED_ORDER);
  for (const tool of list.result.tools.slice(17)) {
    assert.match(tool.description, /READ-ONLY/);
    assert.equal(tool.inputSchema.type, 'object');
  }
});

void test('seam rejects unregistered args, out-of-bounds paths and --out override', () => {
  const row = CAPABILITY_CATALOG_MCP_V1[2]; // semantic_validate
  assert.throws(
    () => capabilityArgsToCliArgs(row, { out: '_tmp/evil.json' }),
    (e: unknown) => e instanceof CapabilityProjectionError && e.code === 'nop.err.kq.search.invalid-parameter',
  );
  assert.throws(
    () => capabilityArgsToCliArgs(row, { '--out': '_tmp/evil.json' }),
    CapabilityProjectionError,
  );
  assert.throws(() => capabilityArgsToCliArgs(row, { bogus: 'x' }), CapabilityProjectionError);
  assert.throws(() => capabilityArgsToCliArgs(row, { input: '../../etc/passwd' }), CapabilityProjectionError);
  assert.throws(() => capabilityArgsToCliArgs(row, { input: '-malicious' }), CapabilityProjectionError);
  assert.throws(() => runCapabilityProjection('nope', {}), CapabilityProjectionError);
  // unregistered @selection never enters the flat CLI argument set
  assert.throws(() => capabilityArgsToCliArgs(row, { '@selection': 'schema' }), CapabilityProjectionError);
});

/** Real deterministic fixture arguments for every catalog row. */
const SAMPLE_ARGS: Record<string, Record<string, unknown>> = {
  capability_denominator: {},
  capability_coverage: {},
  semantic_validate: { input: 'tools/tests/fixtures/semantic-core/valid.json' },
  semantic_prove: { input: 'tools/tests/fixtures/semantic-core/solvers.json', engine: 'enum' },
  semantic_analyze_change: { input: 'tools/tests/fixtures/semantic-core/change.json' },
  field_certificate: { input: 'tools/tests/fixtures/field-observability/valid.json' },
  field_channel_negation: { input: 'tools/tests/fixtures/field-observability/sweep-valid.json' },
  runtime_differential: { trace: 'tools/tests/fixtures/fsm-runtime-differential/trace-valid.json' },
  quantity_obligations: { input: 'tools/tests/fixtures/quantity-obligations/valid.json' },
  derived_family: {
    model: 'tools/data/derived-family-report.json',
    shadows: 'tools/data/shadow-entities-report.json',
    layouts: 'tools/data/layout-override-report.json',
    change: 'tools/tests/fixtures/derived-family/add-column.json',
  },
  unified_change_plan: { pattern: 'add-persisted-field', entity: 'ErpSalOrder' },
  draft_validate: { input: 'tools/tests/fixtures/validate-draft/valid.json' },
};

void test('all 12 projections return the exact three-key canonical envelope with truthful CLI data', () => {
  const tmpDir = path.join(REPO, '_tmp', 'wi19', 'denominator-replay');
  try {
    mkdirSync(tmpDir, { recursive: true });
    for (const row of CAPABILITY_CATALOG_MCP_V1) {
      const args = { ...SAMPLE_ARGS[row.id] };
      if (row.id === 'capability_coverage') {
        // reuse the denominator projection as the real input to the coverage gate
        const denom = runCapabilityProjection('capability_denominator', {});
        const denomFile = path.join(tmpDir, 'denominator.json');
        writeFileSync(denomFile, JSON.stringify(denom.data, null, 2), 'utf8');
        args.denominator = path.relative(REPO, denomFile);
      }
      const envelope = runCapabilityProjection(row.id, args);
      assert.deepEqual(Object.keys(envelope), ['schema', 'runId', 'data'], row.id);
      assert.equal(envelope.schema, row.responseSchema, row.id);
      assert.equal(envelope.data.schema, row.responseSchema, row.id);
      assert.equal(envelope.runId, envelope.data.runId, row.id);
      assert.ok(typeof envelope.runId === 'string' && envelope.runId.length > 0, row.id);
      if (row.id === 'capability_coverage') {
        // --gate-status records the live strictGate truthfully (WI11 closure: pass/clean;
        // the never-laundering property itself is enforced by tools/tests/check-coverage.test.mjs)
        assert.equal(envelope.data.strictGate, 'pass');
        assert.equal(envelope.data.gateStatus, 'clean');
      }
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
  // the seam cleans up its private temporary report under _tmp/wi19
  assert.equal(existsSync(path.join(REPO, '_tmp', 'wi19', 'report.json')), false);
});

void test('MCP tools/call and canonical /r/ return the same three-key envelope', async (t) => {
  const config = await loadConfig({});
  const state = new ServiceState({ config, root: REPO, log: () => {} });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const handler = createMcpHandler({ getState: () => state, log: () => {} });
  const args = SAMPLE_ARGS.semantic_validate;

  const mcpReply: any = await handler({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'semantic_validate', arguments: args },
  });
  assert.equal(mcpReply.error, undefined, JSON.stringify(mcpReply.error));
  const mcpEnvelope = JSON.parse(mcpReply.result.content[0].text);
  assert.deepEqual(Object.keys(mcpEnvelope), ['schema', 'runId', 'data']);
  assert.equal(mcpEnvelope.schema, 'semantic-validation-v1');

  const httpEnvelope: any = await (
    await fetch(`${base}/r/NopKmsAnalysisApi__SemanticValidate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(args),
    })
  ).json();
  assert.equal(httpEnvelope.status, 0, JSON.stringify(httpEnvelope));
  assert.deepEqual(Object.keys(httpEnvelope.data), ['schema', 'runId', 'data']);
  assert.deepEqual(httpEnvelope.data, mcpEnvelope);

  // unregistered argument is a hard protocol / RpcError failure, never empty success
  const badMcp: any = await handler({
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: { name: 'semantic_validate', arguments: { input: args.input, out: '_tmp/x.json' } },
  });
  assert.equal(badMcp.error.code, -32602);
  const badHttp: any = await (
    await fetch(`${base}/r/NopKmsAnalysisApi__SemanticValidate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: args.input, out: '_tmp/x.json' }),
    })
  ).json();
  assert.equal(badHttp.status, -1);
  assert.equal(badHttp.code, 'nop.err.kq.search.invalid-parameter');
});
