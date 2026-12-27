// tests/field-impact.test.ts — M3-WI8 service additive projection:
// canonical NopKmsSearchApi__fieldImpact (api-catalog + openapi-canonical + http),
// MCP 17th read-only tool field_impact after graph_path (first 16 positions frozen),
// three frozen fixtures byte-identical to HEAD, per-edge direction/epistemic,
// and exact-contract write semantics shared with tools/field-impact.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { OPERATIONS } from '../src/api-catalog.ts';
import { ALL_CANONICAL_OPERATIONS, buildCanonicalOpenApi } from '../src/openapi-canonical.ts';
import { createMcpHandler } from '../src/mcp.ts';
import { traceabilityToolSchemas } from '../src/traceability-schemas.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { main as indexMain } from '../index.ts';
import { openStore } from '../src/store.ts';
import {
  computeFieldImpact,
  FIELD_IMPACT_SCHEMA,
  REPORT_TOP_KEYS,
  CANDIDATE_KEYS,
  WRITE_CONTRACT_KEYS,
  SUMMARY_KEYS,
  CHANNEL_EVIDENCE_KEYS,
} from '../src/field-impact.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const REPO = path.resolve(PKG, '..');
const FIXTURES = path.join(HERE, 'fixtures');
const FROZEN = [
  'packages/kms-search/tests/fixtures/conformance-cases.yaml',
  'packages/kms-search/tests/fixtures/canonical-parity.json',
  'packages/kms-search/tests/fixtures/traceability-tool-schemas.json',
];
const FROZEN_SHA_PREFIX = ['201a0b01', 'b9982371', '7bdac50b'];
const EXPECTED_FIRST_16 = [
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
  'graph_neighbors',
  'graph_path',
];
const FIELD = 'orm-field:app.erp.sal.dao.entity.ErpSalOrder.docStatus';
const EXACT_CONTRACT = {
  schema: 'field-write-contract-v1',
  operation: 'ErpSalOrder.update',
  targetField: FIELD,
  match: 'exact',
  domain: 'erp.sal',
  actors: ['ErpSalOrderApproveProcessor', 'ErpSalOrderBizModel'],
};

function sha256Bytes(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

void test('canonical operation is declared once in api-catalog and openapi-canonical', () => {
  const ops = OPERATIONS.filter((o) => o.rpc === 'NopKmsSearchApi__fieldImpact');
  assert.equal(ops.length, 1);
  assert.equal(ops[0].path, '/r/NopKmsSearchApi__fieldImpact');
  assert.equal(ops[0].scope, 'search');
  assert.deepEqual(ops[0].methods, ['GET', 'POST']);
  const canon = ALL_CANONICAL_OPERATIONS.filter((o) => o.name === 'NopKmsSearchApi__fieldImpact');
  assert.equal(canon.length, 1);
  assert.equal(canon[0].method, 'GET');
  assert.equal(canon[0].scope, 'search');
  const openapi = buildCanonicalOpenApi() as any;
  assert.equal(
    openapi.paths['/r/NopKmsSearchApi__fieldImpact'].get.operationId,
    'NopKmsSearchApi__fieldImpact',
  );
});

void test('frozen fixtures stay byte-identical to HEAD and traceabilityToolSchemas() untouched', () => {
  const golden = readFileSync(path.join(FIXTURES, 'traceability-tool-schemas.json'), 'utf8');
  assert.deepEqual(traceabilityToolSchemas(), JSON.parse(golden));
  const diff = spawnSync('git', ['diff', '--exit-code', 'HEAD', '--', ...FROZEN], {
    cwd: REPO,
    encoding: 'utf8',
  });
  assert.equal(diff.status, 0, `frozen fixtures changed: ${diff.stdout}${diff.stderr}`);
  for (let i = 0; i < FROZEN.length; i++) {
    const bytes = readFileSync(path.join(PKG, FROZEN[i].replace(/^packages\/kms-search\//, '')));
    assert.equal(sha256Bytes(bytes).slice(0, 8), FROZEN_SHA_PREFIX[i]);
    const head = spawnSync('git', ['show', `HEAD:${FROZEN[i]}`], {
      cwd: REPO,
      maxBuffer: 32 * 1024 * 1024,
    });
    assert.equal(head.status, 0);
    assert.equal(bytes.equals(head.stdout), true, `${FROZEN[i]} byte-identity`);
  }
});

void test('MCP exposes 29 tools: first 17 positions frozen, 12 capability projections appended', async () => {
  const handler = createMcpHandler({ getState: () => ({}) });
  const list: any = await handler({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const names = list.result.tools.map((t: any) => t.name);
  assert.equal(names.length, 29);
  assert.deepEqual(names.slice(0, 16), EXPECTED_FIRST_16);
  assert.equal(names[16], 'field_impact');
  const tool = list.result.tools[16];
  assert.deepEqual(tool.inputSchema.required, ['field']);
  assert.ok(tool.description.includes('field-impact-v1'));
  assert.ok(tool.description.includes('NONE'));
  assert.deepEqual(names.slice(17), [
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
  ]);
});

function seedArtifactGraph(dbPath: string) {
  const store = openStore(dbPath);
  store.replaceArtifactGraph(
    [
      { id: FIELD, type: 'orm-field', label: 'docStatus', sourceRef: null },
      { id: 'view-col:erp/sal/ErpSalOrder.view.xml#list/docStatus', type: 'view-col', label: 'col', sourceRef: null },
      { id: 'dict:erp/doc-status', type: 'dict', label: 'dict', sourceRef: null },
      { id: 'page:erp/sal/ErpSalOrder.view.xml', type: 'page', label: 'page', sourceRef: null },
      { id: 'xbiz-action:app.erp.sal.ErpSalOrder#approve', type: 'xbiz-action', label: 'approve', sourceRef: null },
      { id: 'bean:erpSalOrderApproveProcessor', type: 'bean', label: 'bean', sourceRef: null },
      { id: 'java-method:app.erp.sal.service.ErpSalOrderApproveProcessor.handle', type: 'java-method', label: 'handle', sourceRef: null },
      { id: 'java-method:app.erp.sal.service.HeuristicAccessor.read', type: 'java-method', label: 'read', sourceRef: null },
      { id: 'state-transition:app.erp.sal.ErpSalOrder#approve', type: 'state-transition', label: 'approve', sourceRef: null },
      { id: 'test:SAL-ORDER-001', type: 'test', label: 'SAL-ORDER-001', sourceRef: null },
    ],
    [
      { id: 'ag-1', fromId: 'view-col:erp/sal/ErpSalOrder.view.xml#list/docStatus', toId: FIELD, edgeKind: 'displays', via: 'col-source', provenance: 'structural', epistemic: 'measured', unresolved: 0 },
      { id: 'ag-2', fromId: 'dict:erp/doc-status', toId: FIELD, edgeKind: 'validates-by-dict', via: 'orm-ref', provenance: 'structural', epistemic: 'measured', unresolved: 0 },
      { id: 'ag-3', fromId: 'page:erp/sal/ErpSalOrder.view.xml', toId: FIELD, edgeKind: 'displays', via: 'grid-col', provenance: 'structural', epistemic: 'measured', unresolved: 0 },
      { id: 'ag-4', fromId: 'page:erp/sal/ErpSalOrder.view.xml', toId: 'xbiz-action:app.erp.sal.ErpSalOrder#approve', edgeKind: 'binds-by-name', via: 'mutation-ref', provenance: 'structural', epistemic: 'measured', unresolved: 0 },
      { id: 'ag-5', fromId: 'xbiz-action:app.erp.sal.ErpSalOrder#approve', toId: 'bean:erpSalOrderApproveProcessor', edgeKind: 'injects', via: 'inject-ref', provenance: 'structural', epistemic: 'measured', unresolved: 0 },
      { id: 'ag-6', fromId: 'bean:erpSalOrderApproveProcessor', toId: 'java-method:app.erp.sal.service.ErpSalOrderApproveProcessor.handle', edgeKind: 'calls', via: 'bean-method', provenance: 'structural', epistemic: 'measured', unresolved: 0 },
      { id: 'ag-7', fromId: 'java-method:app.erp.sal.service.ErpSalOrderApproveProcessor.handle', toId: 'state-transition:app.erp.sal.ErpSalOrder#approve', edgeKind: 'derives-from', via: 'state-guard', provenance: 'structural', epistemic: 'measured', unresolved: 0 },
      { id: 'ag-8', fromId: 'state-transition:app.erp.sal.ErpSalOrder#approve', toId: 'test:SAL-ORDER-001', edgeKind: 'covers', via: 'tc-binding', provenance: 'structural', epistemic: 'measured', unresolved: 0 },
      { id: 'ag-9', fromId: FIELD, toId: 'java-method:app.erp.sal.service.HeuristicAccessor.read', edgeKind: 'derives-from', via: 'name-join', provenance: 'name-match', epistemic: 'heuristic', unresolved: 0 },
    ],
  );
  store.close();
}

void test('canonical + MCP fieldImpact: direction/epistemic per-edge and exact-contract write semantics', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-fi-svc-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-b', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(path.join(doc, 'state.yaml'), 'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n');
  writeFileSync(path.join(ch, '001-fee.md'), 'Field impact fixture.\n');
  writeFileSync(path.join(ch, '001-fee.yaml'), 'seq: 1\nfile: 001-fee.md\ntitle: Field Impact\npages: [1]\nsummary: s\nkeywords: []\nsource: { pages: [1] }\n');
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(cfgPath, [`corpus: ${root}`, 'index:', `  root: ${path.join(root, 'index-data')}`, 'embedding:', '  adapter: none'].join('\n'));
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  seedArtifactGraph(path.join(root, 'index-data', 'artifact-graph.sqlite'));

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
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const rpc = async (payload: any) =>
    (
      await fetch(`${base}/r/NopKmsSearchApi__fieldImpact`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
    ).json();

  const exact = await rpc({ field: FIELD, contract: EXACT_CONTRACT });
  assert.equal(exact.status, 0);
  const data = exact.data;
  assert.equal(data.schema, FIELD_IMPACT_SCHEMA);
  assert.deepEqual(Object.keys(data).sort(), [...REPORT_TOP_KEYS].sort());
  assert.deepEqual(Object.keys(data.summary).sort(), [...SUMMARY_KEYS].sort());
  assert.deepEqual(Object.keys(data.summary.channelEvidence).sort(), [...CHANNEL_EVIDENCE_KEYS].sort());
  assert.deepEqual(Object.keys(data.writeContract).sort(), [...WRITE_CONTRACT_KEYS].sort());
  for (const c of data.candidates) assert.deepEqual(Object.keys(c).sort(), [...CANDIDATE_KEYS].sort());
  // shared engine byte-identity with the CLI
  assert.deepEqual(
    data,
    computeFieldImpact({ graph: path.join(root, 'index-data', 'artifact-graph.sqlite'), field: FIELD, contract: EXACT_CONTRACT }),
  );
  assert.equal(data.writeContract.mode, 'exact-contract');
  assert.equal(data.writeContract.reason, 'exact-contract-matched');
  assert.equal(data.writeContract.writeCandidates.length, 1);
  assert.equal(data.writeContract.writeCandidates[0].action, 'update');
  assert.equal(data.writeContract.writeCandidates[0].targetId, FIELD);
  assert.ok(data.writeContract.readOnlyTargets.every((r: any) => r.write === false));
  assert.deepEqual(
    [...new Set(data.candidates.map((c: any) => c.targetKind))].sort(),
    ['dict', 'state-transition', 'test', 'view-col', 'java-method'].sort(),
  );
  const byId = new Map(data.candidates.map((c: any) => [c.targetId, c]));
  assert.equal(byId.get('view-col:erp/sal/ErpSalOrder.view.xml#list/docStatus').direction, 'in');
  assert.equal(byId.get('dict:erp/doc-status').direction, 'in');
  assert.equal(byId.get('java-method:app.erp.sal.service.ErpSalOrderApproveProcessor.handle').direction, 'out');
  assert.equal(byId.get('test:SAL-ORDER-001').hops, 6);

  // per-edge direction and epistemic from the graph navigation face (same loader)
  const neighbors: any = await (
    await fetch(`${base}/r/NopKmsSearchApi__graphNeighbors?id=${encodeURIComponent(FIELD)}&depth=1`, {
      headers: { authorization: '' },
    })
  ).json();
  const viewEdge = neighbors.data.edges.find((e: any) => e.to.startsWith('view-col:'));
  assert.equal(viewEdge.direction, 'in');
  assert.equal(viewEdge.confidence, 'measured');
  assert.equal(viewEdge.evidence, 'structural');

  // contract miss: no exact write candidate, no heuristic write inference
  const miss = await rpc({ field: FIELD, contract: { ...EXACT_CONTRACT, operation: 'ErpSalOrder.approve' } });
  assert.equal(miss.data.writeContract.mode, 'none');
  assert.deepEqual(miss.data.writeContract.writeCandidates, []);
  assert.equal(miss.data.summary.writeCandidateCount, 0);

  // heuristic filtering: name-match always heuristic & excluded by default
  const heuristicMethod = 'java-method:app.erp.sal.service.HeuristicAccessor.read';
  assert.equal(byId.has(heuristicMethod), false);
  const withHeur = await rpc({ field: FIELD, includeHeuristic: true });
  const heurHit = withHeur.data.candidates.find((c: any) => c.targetId === heuristicMethod);
  assert.equal(heurHit.epistemic, 'heuristic');
  assert.equal(heurHit.provenance, 'name-match');

  // NONE is a legal empty set with denominator and channelEvidence
  const none = await rpc({ field: 'orm-field:app.erp.sal.dao.entity.ErpSalOrder.absent' });
  assert.equal(none.status, -1);
  assert.equal(none.code, 'nop.err.kq.doc.not-found', 'absent field is an honest error, not fabricated hits');

  // MCP 17th tool calls the exact shared engine and returns the same envelope
  if (!existsSync(path.join(root, 'index-data', 'artifact-graph.sqlite')))
    throw new Error('seeded graph missing');
  const handler = createMcpHandler({ getState: () => state });
  const called: any = await handler({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name: 'field_impact', arguments: { field: FIELD, contract: EXACT_CONTRACT } },
  });
  assert.equal(called.error, undefined, JSON.stringify(called.error));
  assert.deepEqual(JSON.parse(called.result.content[0].text), data);
});
