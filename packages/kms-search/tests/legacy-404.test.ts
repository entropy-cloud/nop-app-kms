// tests/legacy-404.test.ts — M2-WI2 Phase 4 zero-compat proof: every legacy
// search-surface route answers 404 with no alias (mirror of the ingest
// canonical-contract enumeration). The canonical /r/ face is the only surface;
// /health, /metrics, /openapi.json, /mcp (opt-in) and the console assets are the
// non-/r/ survivors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { OPERATIONS } from '../src/api-catalog.ts';

function tempRoot(t: any, label: string): string {
  const root = mkdtempSync(path.join(tmpdir(), `kqs-legacy404-${label}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const LEGACY_PATHS = [
  // legacy unversioned tree
  '/search',
  '/stats',
  '/chapter',
  '/doc-structure',
  '/docs',
  '/docs/org-b/fee-doc',
  '/domain/terms',
  '/domain/concepts',
  '/domain/glossary',
  '/baseline',
  '/admin/reindex',
  '/deepsearch',
  '/deepsearch/jobs',
  '/deepsearch/jobs/job_1',
  '/deepsearch/jobs/job_1/stream',
  // versioned tree
  '/v1/search',
  '/v1/deepsearch',
  '/v1/deepsearch/stream',
  '/v1/deepsearch/jobs',
  '/v1/stats',
  '/v1/chapter',
  '/v1/graph/neighbors',
  '/v1/graph/path',
  '/v1/traceability/requirement',
  '/v1/traceability/gaps',
  '/v1/traceability/symbol/nop-code%3Asvc%3Aorder',
  '/v1/traceability/impact',
  '/v1/model/checks',
  '/v1/knowledge/derived',
  '/v1/domain/glossary',
  '/v1/capabilities',
];

test('the served legacy surface is gone: every deleted route answers 404 (GET and POST)', async (t) => {
  const root = tempRoot(t, 'serve');
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(cfgPath, `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\n`);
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
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  for (const p of LEGACY_PATHS) {
    const getRes = await fetch(`${base}${p}`);
    assert.equal(getRes.status, 404, `GET ${p} is gone`);
    const postRes = await fetch(`${base}${p}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: 'x' }),
    });
    assert.equal(postRes.status, 404, `POST ${p} is gone`);
  }
});

test('the api-catalog registry is canonical-only: no legacy path survives projection', (t) => {
  const root = tempRoot(t, 'registry');
  void root;
  // the single registry: every entry is /r/ canonical, /health or /openapi.json
  for (const op of OPERATIONS) {
    assert.ok(
      op.path.startsWith('/r/') || op.path === '/health' || op.path === '/openapi.json',
      `registry path must be canonical: ${op.id} -> ${op.path}`,
    );
  }
  // and the deleted legacy paths appear nowhere
  const paths = OPERATIONS.map((op) => op.path);
  for (const p of LEGACY_PATHS) assert.equal(paths.includes(p), false, `registry dropped ${p}`);
});

test('the canonical face still answers after the removal (sanity)', async (t) => {
  const root = tempRoot(t, 'sanity');
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(cfgPath, `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\n`);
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
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.ok, true);
  const openapi = await (await fetch(`${base}/openapi.json`)).json();
  assert.equal(openapi.openapi, '3.1.0');
});
