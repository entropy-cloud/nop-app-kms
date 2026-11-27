// tests/conformance.test.ts — language-neutral wire-contract conformance.
//
// Drives every implemented /r/{BizObj}__{method} branch of serveRpc through the
// cases in tests/fixtures/conformance-cases.yaml: ApiResponse envelope, nop
// error codes, @selection projection, hard failure on unknown fields, and
// debug-only trace context. The default target is an in-test TypeScript
// reference server; KQS_CONFORMANCE_BASE points the same cases at any other
// server exposing the contract (a future Java one). No Java source exists in
// this repository and no Java verification is claimed here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load(text: string): unknown };

const PREFIX = 'KnowledgeQueryApi';

/** Verified against the `if (operation === ...)` branches of serveRpc in src/http.ts.
 *  `__compileStatus` has a branch too; it is implemented even though some earlier
 *  notes listed only eleven operations. Keep this constant in sync with the source. */
const IMPLEMENTED_OPERATIONS: readonly string[] = [
  '__search',
  '__readChapter',
  '__stats',
  '__graphNeighbors',
  '__graphPath',
  '__domain',
  '__synthesize',
  '__evaluate',
  '__deepsearch',
  '__reindex',
  '__libraries',
  '__compileStatus',
].map((op) => `${PREFIX}${op}`);

/** Owner-doc-only operations (api-response-conventions.md §3): no serveRpc branch. */
const PLANNED_OPERATIONS: readonly string[] = [
  '__claims',
  '__lineage',
  '__events',
  '__cost',
  '__route',
].map((op) => `${PREFIX}${op}`);

interface ShapeExpectation {
  path: string;
  keys: string[];
}

interface ConformanceCase {
  name: string;
  operation: string;
  status: 'implemented' | 'planned';
  params?: Record<string, unknown>;
  selection?: string | null;
  expectStatus?: 0 | -1;
  expectCode?: string | null;
  expectHttpStatus?: number;
  expectKeys?: string[];
  expectShape?: ShapeExpectation[];
  note?: string;
}

function loadCases(): ConformanceCase[] {
  const file = new URL('./fixtures/conformance-cases.yaml', import.meta.url);
  const doc = yaml.load(readFileSync(file, 'utf8')) as { cases?: ConformanceCase[] } | null;
  assert.ok(doc && Array.isArray(doc.cases), 'conformance-cases.yaml must define cases[]');
  return doc.cases;
}

function at(obj: any, dottedPath: string): any {
  return dottedPath.split('.').reduce((o: any, key: string) => (o == null ? o : o[key]), obj);
}

function sorted(keys: string[]): string[] {
  return [...keys].sort();
}

/** Same temp-corpus / index.ts / ServiceState.open / startHttpServer pattern as rpc.test.ts. */
async function referenceServer(t: any): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-conformance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'org-b', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'JSON-CODE is a special register.\n\n<a id="pdf-page-47"></a>\n\n01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0.\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: JSON-CODE\npages: [47, 47]\nsummary: JSON-CODE definition\nkeywords: [json, register]\nsource: { pages: [47, 47] }\n',
  );
  // Tiny in-test graph artifact: graph cases project only keys, never corpus content.
  const graphPath = path.join(root, 'concept-map.yaml');
  writeFileSync(
    graphPath,
    [
      'nodes:',
      '  - {id: A, label: Alpha, kind: term}',
      '  - {id: B, label: Beta, kind: term}',
      'edges:',
      '  - {from: A, to: B, kind: relates-to, weight: 1}',
    ].join('\n'),
  );
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'domain:',
      '  conceptMap:',
      '    enabled: true',
      `    path: ${graphPath}`,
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
  t.after(() => server.close());
  const address = server.address() as any;
  return `http://127.0.0.1:${address.port}`;
}

test('coverage gate: every serveRpc operation has an implemented case', (t) => {
  const cases = loadCases();
  const implemented = cases.filter((c) => c.status === 'implemented');
  const covered = new Set(implemented.map((c) => c.operation));

  assert.ok(
    implemented.length >= 10,
    `conformance suite needs >= 10 implemented cases, found ${implemented.length}`,
  );
  const missing = IMPLEMENTED_OPERATIONS.filter((op) => !covered.has(op));
  assert.deepEqual(
    missing,
    [],
    `implemented operations with no case marked implemented in conformance-cases.yaml: ${missing.join(', ')}`,
  );
  const stale = [...covered].filter((op) => !IMPLEMENTED_OPERATIONS.includes(op));
  assert.deepEqual(
    stale,
    [],
    `cases marked implemented for operations without a serveRpc branch: ${stale.join(', ')}`,
  );
  for (const c of implemented) {
    assert.ok(c.expectKeys?.length, `${c.name}: implemented case must declare expectKeys`);
    assert.notEqual(c.expectStatus, undefined, `${c.name}: implemented case must declare expectStatus`);
  }

  const pending = cases.filter((c) => c.status === 'planned').map((c) => c.operation);
  const knownPending = pending.filter((op) => PLANNED_OPERATIONS.includes(op));
  t.diagnostic(`pending (planned, not failures): ${knownPending.join(', ')}`);
  t.diagnostic(
    `covered (implemented): ${IMPLEMENTED_OPERATIONS.length}/${IMPLEMENTED_OPERATIONS.length} operations, ${implemented.length} cases`,
  );
});

test('wire conformance cases pass against the canonical /r contract', async (t) => {
  const cases = loadCases().filter((c) => c.status === 'implemented');
  const external = process.env.KQS_CONFORMANCE_BASE;
  const base = external ?? (await referenceServer(t));
  t.diagnostic(`conformance target: ${external ? 'KQS_CONFORMANCE_BASE' : 'in-test TypeScript reference server'}`);

  for (const c of cases) {
    await t.test(c.name, async () => {
      const payload: Record<string, unknown> = { ...(c.params ?? {}) };
      if (c.selection) payload['@selection'] = c.selection;
      const r = await fetch(`${base}/r/${c.operation}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await r.json()) as any;

      assert.equal(r.status, c.expectHttpStatus ?? 200, `${c.name}: HTTP status: ${JSON.stringify(body)}`);
      assert.equal(body.status, c.expectStatus, `${c.name}: envelope status: ${JSON.stringify(body)}`);
      if (c.expectCode == null) {
        assert.equal(body.code, undefined, `${c.name}: code must be absent on success`);
      } else {
        assert.equal(body.code, c.expectCode, `${c.name}: nop code: ${JSON.stringify(body)}`);
      }

      // Failures pin the envelope; successes pin the projected data bean.
      const target = c.expectStatus === -1 ? body : body.data;
      assert.ok(target && typeof target === 'object', `${c.name}: missing response object`);
      assert.deepEqual(
        sorted(Object.keys(target)),
        sorted(c.expectKeys ?? []),
        `${c.name}: key set: ${JSON.stringify(body)}`,
      );
      for (const shape of c.expectShape ?? []) {
        const node = at(body, shape.path);
        assert.ok(node && typeof node === 'object', `${c.name}: missing node at ${shape.path}`);
        assert.deepEqual(
          sorted(Object.keys(node)),
          sorted(shape.keys),
          `${c.name}: keys at ${shape.path}: ${JSON.stringify(node)}`,
        );
      }
    });
  }
});
