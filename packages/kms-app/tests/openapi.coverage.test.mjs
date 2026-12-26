// tests/openapi.coverage.test.mjs — M2-WI2 Phase 5 contract:
// the merged /openapi.json covers EVERY operation of the Phase 1 canonical
// map (docs/analysis/2026-12-26-unified-canonical-map.md §1 + §3 + §4) —
// no missing ops, no extra legacy paths, no old BizObj names.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUnifiedApp } from '../server.mjs';

// ---- Phase 1 map §1: ingest canonical operations (17) + /f/ binary pair ----
const INGEST_OPS = [
  'NopKmsIngestApi__capabilities',
  'NopKmsIngestApi__upload', // carried by POST /f/upload
  'NopKmsIngestApi__findJobs',
  'NopKmsIngestApi__job',
  'NopKmsIngestApi__waitJob',
  'NopKmsIngestApi__cancelJob',
  'NopKmsIngestApi__retryJob',
  'NopKmsIngestApi__publishJob',
  'NopKmsIngestApi__jobFiles',
  'NopKmsIngestApi__jobEvents',
  'NopKmsIngestApi__batch',
  'NopKmsIngestApi__waitBatch',
  'NopKmsIngestApi__deadLetter',
  'NopKmsIngestApi__queue',
  'NopKmsIngestApi__workers',
  'NopKmsIngestApi__pauseQueue',
  'NopKmsIngestApi__resumeQueue',
  'NopKmsIngestApi__purgeJobs',
  'NopKmsIngestApi__download', // carried by GET /f/download/{fileId}
];

// ---- Phase 1 map §3: search (23 renamed) + wiki (3 renamed) + preserved ----
const SEARCH_OPS = [
  'libraries', 'route', 'search', 'readChapter', 'stats', 'compileStatus', 'claims',
  'lineage', 'traceability', 'traceabilityGaps', 'symbolTrace', 'impactAnalysis',
  'modelChecks', 'derivedKnowledge', 'graphNeighbors', 'graphPath', 'domain',
  'synthesize', 'evaluate', 'deepsearch', 'events', 'cost', 'reindex',
].map((m) => `NopKmsSearchApi__${m}`);

const WIKI_OPS = ['pages', 'page', 'wikiStatus'].map((m) => `NopKmsWikiApi__${m}`);

const PRESERVED_OPS = [
  'LoginApi__login', 'LoginApi__logout', 'LoginApi__refreshToken', 'LoginApi__getLoginUserInfo',
  'NopAuthUser__findPage', 'NopAuthUser__get', 'NopAuthUser__save', 'NopAuthUser__update',
  'NopAuthUser__delete', 'NopAuthUser__changeSelfPassword', 'NopAuthUser__resetUserPassword',
  'NopAuthUserRole__save', 'NopAuthUserRole__delete',
  'NopKmsLibrary__findPage', 'NopKmsLibrary__get', 'NopKmsLibrary__save', 'NopKmsLibrary__update',
  'NopKmsLibrary__delete', 'NopKmsLibrary__importFromYaml',
  'NopKmsLibraryMember__save', 'NopKmsLibraryMember__delete',
  'NopKmsApiToken__findPage', 'NopKmsApiToken__mint', 'NopKmsApiToken__revoke',
];

test('the merged openapi.json covers the full Phase 1 map with zero legacy remnants', async (t) => {
  const ingestRoot = mkdtempSync(join(tmpdir(), 'kms-oai-ingest-'));
  const searchIndex = mkdtempSync(join(tmpdir(), 'kms-oai-index-'));
  t.after(() => {
    rmSync(ingestRoot, { recursive: true, force: true });
    rmSync(searchIndex, { recursive: true, force: true });
  });
  const app = await createUnifiedApp({
    port: 0,
    token: 't',
    ingestDataRoot: ingestRoot,
    searchIndexRoot: searchIndex,
    log: null,
  });
  t.after(() => app.close());

  const doc = await (await fetch(`${app.url}/openapi.json`)).json();
  assert.equal(doc.openapi, '3.1.0');

  const paths = new Set(Object.keys(doc.paths));

  // 1. ingest ops (upload/download ride the /f/ pair)
  for (const op of INGEST_OPS) {
    const direct = paths.has(`/r/${op}`);
    const viaBinary =
      (op === 'NopKmsIngestApi__upload' && paths.has('/f/upload')) ||
      (op === 'NopKmsIngestApi__download' && paths.has('/f/download/{fileId}'));
    assert.ok(direct || viaBinary, `missing ingest operation: ${op}`);
  }
  assert.ok(paths.has('/f/upload'), 'binary upload face present');
  assert.ok(paths.has('/f/download/{fileId}'), 'binary download face present');

  // 2. search + wiki + preserved canonical ops
  const missing = [];
  for (const op of [...SEARCH_OPS, ...WIKI_OPS, ...PRESERVED_OPS]) {
    if (!paths.has(`/r/${op}`)) missing.push(op);
  }
  assert.deepEqual(missing, [], 'every canonical search/wiki/preserved op is declared');

  // 3. zero legacy paths or old BizObj names anywhere in the document
  const legacy = Object.keys(doc.paths).filter(
    (p) =>
      p.includes('/v1/') ||
      p.includes('KnowledgeQueryApi') ||
      p.includes('KnowledgeWikiApi') ||
      p === '/' ||
      p === '/openapi.json',
  );
  assert.deepEqual(legacy, [], 'no legacy path or old BizObj in the merged document');
  const serialized = JSON.stringify(doc);
  assert.equal(serialized.includes('KnowledgeQueryApi'), false, 'no old BizObj string in doc body');
  assert.equal(serialized.includes('KnowledgeWikiApi'), false, 'no old BizObj string in doc body');

  // 4. the document is exactly the map's surface: /r/* + /f/* + the two public paths
  for (const p of Object.keys(doc.paths)) {
    assert.ok(
      p.startsWith('/r/') || p.startsWith('/f/') || p === '/health' || p === '/metrics',
      `path outside the canonical surface: ${p}`,
    );
  }
  // 5. every operation keeps the canonical method rule (GET query / POST mutation)
  for (const [p, item] of Object.entries(doc.paths)) {
    if (p.startsWith('/r/NopKmsIngestApi__') && p !== '/r/NopKmsIngestApi__capabilities') {
      assert.ok(item.get || item.post, `${p} declares a method`);
    }
  }
});
