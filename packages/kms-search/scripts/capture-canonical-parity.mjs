#!/usr/bin/env node
// scripts/capture-canonical-parity.mjs — one-shot fixture capture for the
// M2-WI2 Phase 4 field-by-field parity lock (docs/analysis/2026-12-26-unified-canonical-map.md §3).
//
// Boots the SAME in-process reference server the conformance suite uses (temp
// corpus + index.ts + ServiceState.open + startHttpServer) against the CURRENT
// canonical surface, fires one deterministic request per canonical operation
// that carries the NopKmsSearchApi/NopKmsWikiApi rename, and writes the raw
// ApiResponse bodies to tests/fixtures/canonical-parity.json. Run BEFORE the
// rename; the parity test replays the same requests post-rename and compares
// field-by-field after stripping volatile keys.
//
// Usage: node scripts/capture-canonical-parity.mjs [--out tests/fixtures/canonical-parity.json]

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { RegistryDb } from '../src/registry-db.ts';
import { hashPassword } from '../src/password.ts';

const PASSWORD = 'parity-pass-1';

function userRow(userId) {
  const now = Date.now();
  return {
    userId,
    userName: userId,
    password: hashPassword(PASSWORD),
    salt: null,
    nickName: userId,
    deptId: null,
    tenantId: '0',
    openId: `open-${userId}`,
    userType: 0,
    gender: 0,
    status: 1,
    email: null,
    phone: null,
    expireAt: null,
    pwdUpdateTime: null,
    delFlag: 0,
    version: 0,
    createdBy: 'system',
    createTime: now,
    updatedBy: 'system',
    updateTime: now,
  };
}

async function seedRegistry(file) {
  const registry = new RegistryDb(file);
  for (const id of ['parity-admin', 'parity-user']) {
    await registry.insertUser(userRow(id));
  }
  await registry.saveUserRole('parity-admin', 'admin');
  const now = Date.now();
  const root = path.dirname(file);
  await registry.insertLibrary({
    libraryId: 'default',
    name: 'Default',
    rootPath: path.dirname(root),
    corpusPath: root,
    indexPath: path.join(root, 'index-data', 'kb.sqlite'),
    telemetryPath: path.join(path.dirname(root), 'telemetry'),
    profile: 'default',
    accessDefault: 'allow',
    status: 1,
    version: 0,
    createdBy: 'system',
    createTime: now,
    updatedBy: 'system',
    updateTime: now,
  });
  registry.close();
}

const VOLATILE = (key) =>
  [
    'timings',
    'latencyMs',
    'uptime_s',
    'uptimeMs',
    'traceId',
    'spanId',
    'traceparent',
    'durationMs',
    'expiresAt',
    'accessToken',
    'refreshToken',
    'logoutTime',
    'sessionId',
    'buildId',
    'lastAccessTime',
    'createTime',
    'updateTime',
    'indexReady',
    'startedAt',
    'requestsServed',
    'reindex',
    'walkedAt',
  ].includes(key);

function stripVolatile(value) {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !VOLATILE(key))
        .map(([key, v]) => [key, stripVolatile(v)]),
    );
  }
  return value;
}

const root = mkdtempSync(path.join(tmpdir(), 'kqs-parity-'));
try {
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
  const registryFile = path.join(root, 'registry.sqlite');
  await seedRegistry(registryFile);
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
      'server:',
      `  registry-db: ${registryFile}`,
    ].join('\n'),
  );
  process.stdout.write('indexing fixture corpus...\n');
  assertEqual(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  state.registryDb = new RegistryDb(registryFile);
  const server = await startHttpServer(state, { port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;

  const loginBody = await (
    await fetch(`${base}/r/LoginApi__login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ principalId: 'parity-admin', principalSecret: PASSWORD }),
    })
  ).json();
  const token = loginBody?.data?.accessToken;
  if (!token) throw new Error(`parity login failed: ${JSON.stringify(loginBody)}`);
  const auth = { authorization: `Bearer ${token}` };

  // One deterministic request per renamed canonical operation.
  const cases = [
    ['NopKmsSearchApi__libraries', { method: 'GET', path: '/r/NopKmsSearchApi__libraries' }],
    ['NopKmsSearchApi__route', { method: 'POST', path: '/r/NopKmsSearchApi__route', body: { q: 'JSON-CODE register' } }],
    ['NopKmsSearchApi__search', { method: 'POST', path: '/r/NopKmsSearchApi__search', body: { q: 'JSON-CODE', limit: 5 } }],
    ['NopKmsSearchApi__readChapter', { method: 'POST', path: '/r/NopKmsSearchApi__readChapter', body: { doc: 'org-b/fee-doc', chapter: '001-fee' } }],
    ['NopKmsSearchApi__stats', { method: 'GET', path: '/r/NopKmsSearchApi__stats' }],
    ['NopKmsSearchApi__compileStatus', { method: 'GET', path: '/r/NopKmsSearchApi__compileStatus' }],
    ['NopKmsSearchApi__claims', { method: 'GET', path: '/r/NopKmsSearchApi__claims' }],
    ['NopKmsSearchApi__lineage', { method: 'POST', path: '/r/NopKmsSearchApi__lineage', body: { claimKey: 'missing-claim' } }],
    ['NopKmsSearchApi__events', { method: 'GET', path: '/r/NopKmsSearchApi__events' }],
    ['NopKmsSearchApi__cost', { method: 'GET', path: '/r/NopKmsSearchApi__cost' }],
    ['NopKmsSearchApi__graphNeighbors', { method: 'GET', path: '/r/NopKmsSearchApi__graphNeighbors?id=term:A&depth=1' }],
    ['NopKmsSearchApi__graphPath', { method: 'GET', path: '/r/NopKmsSearchApi__graphPath?from=term:A&to=term:B' }],
    ['NopKmsSearchApi__domain', { method: 'GET', path: '/r/NopKmsSearchApi__domain?view=glossary' }],
    ['NopKmsSearchApi__traceability', { method: 'POST', path: '/r/NopKmsSearchApi__traceability', body: { requirementId: 'REQ-1' } }],
    ['NopKmsSearchApi__traceabilityGaps', { method: 'GET', path: '/r/NopKmsSearchApi__traceabilityGaps' }],
    ['NopKmsSearchApi__symbolTrace', { method: 'GET', path: '/r/NopKmsSearchApi__symbolTrace?ref=nop-code:JSON-CODE' }],
    ['NopKmsSearchApi__impactAnalysis', { method: 'POST', path: '/r/NopKmsSearchApi__impactAnalysis', body: { refs: ['nop-code:JSON-CODE'] } }],
    ['NopKmsSearchApi__modelChecks', { method: 'GET', path: '/r/NopKmsSearchApi__modelChecks' }],
    ['NopKmsSearchApi__derivedKnowledge', { method: 'GET', path: '/r/NopKmsSearchApi__derivedKnowledge' }],
    ['NopKmsSearchApi__deepsearch', { method: 'POST', path: '/r/NopKmsSearchApi__deepsearch', body: { q: 'JSON-CODE' } }],
    ['NopKmsWikiApi__pages', { method: 'GET', path: '/r/NopKmsWikiApi__pages' }],
    ['NopKmsWikiApi__page', { method: 'POST', path: '/r/NopKmsWikiApi__page', body: { key: 'missing-page' } }],
    ['NopKmsWikiApi__wikiStatus', { method: 'GET', path: '/r/NopKmsWikiApi__wikiStatus' }],
    // error-shape pins (envelope + codes are part of the contract)
    ['NopKmsSearchApi__search.invalid-selection', { method: 'POST', path: '/r/NopKmsSearchApi__search', body: { q: 'JSON-CODE', '@selection': 'bogus' } }],
    ['NopKmsSearchApi__search.invalid-parameter', { method: 'POST', path: '/r/NopKmsSearchApi__search', body: {} }],
    ['NopKmsSearchApi__readChapter.not-found', { method: 'POST', path: '/r/NopKmsSearchApi__readChapter', body: { doc: 'org-b/absent', chapter: '001' } }],
  ];

  const out = [];
  for (const [name, request] of cases) {
    const init = {
      method: request.method,
      headers: { 'content-type': 'application/json', ...auth },
    };
    if (request.body !== undefined) init.body = JSON.stringify(request.body);
    const response = await fetch(`${base}${request.path}`, init);
    let body;
    try {
      body = await response.json();
    } catch {
      body = { unparsable: true, status: response.status };
    }
    out.push({ name, request: { method: request.method, path: request.path, body: request.body ?? null }, httpStatus: response.status, body: stripVolatile(body) });
  }

  const outPath = process.argv.includes('--out')
    ? process.argv[process.argv.indexOf('--out') + 1]
    : new URL('../tests/fixtures/canonical-parity.json', import.meta.url).pathname;
  writeFileSync(outPath, `${JSON.stringify({ capturedFrom: 'pre-rename canonical surface (NopKmsSearchApi__*/NopKmsWikiApi__*)', password: PASSWORD, cases: out }, null, 2)}\n`);
  process.stdout.write(`captured ${out.length} canonical responses -> ${outPath}\n`);
  server.close();
  state.close();
} finally {
  rmSync(root, { recursive: true, force: true });
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}
