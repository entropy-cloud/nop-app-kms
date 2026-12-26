// tests/canonical-parity.test.ts — M2-WI2 Phase 4 field-by-field parity lock.
//
// tests/fixtures/canonical-parity.json was captured from the PRE-rename
// canonical surface (KnowledgeQueryApi__* / KnowledgeWikiApi__*) by
// scripts/capture-canonical-parity.mjs — the same temp-corpus reference server
// this test boots. Every captured case is replayed against the renamed
// canonical operation (NopKmsSearchApi__* / NopKmsWikiApi__*) and the response
// must equal the fixture field-by-field after (a) mapping the old operation
// name to the new one and (b) stripping the volatile keys the capture also
// stripped (timings/latency/uptime/trace/session/build fields).
//
// Any drift outside the rename is a contract regression, not a snapshot to
// refresh casually: the fixture is the frozen pre-rename contract.

import { KnowledgeObjectStore } from '../src/knowledge-objects.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { RegistryDb } from '../src/registry-db.ts';
import { hashPassword } from '../src/password.ts';

const PASSWORD = 'parity-pass-1';

const VOLATILE = new Set([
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
]);

// Path/machine-derived hashes: configSubsetHash / splitConfigHash / the
// composite fingerprint fold the ABSOLUTE corpus+config paths (a fresh mkdtemp
// root every run) into their digest, so they cannot match a fixture captured
// in a different temp directory. Their determinism and change semantics are
// owned by fingerprint.test.ts; the parity lock pins every other field.
const MACHINE_DERIVED = new Set(['fingerprint', 'configSubsetHash', 'splitConfigHash']);

function maskMachineDerived(value: any): any {
  if (Array.isArray(value)) return value.map(maskMachineDerived);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [
        key,
        MACHINE_DERIVED.has(key) && typeof v === 'string' ? '<machine-derived>' : maskMachineDerived(v),
      ]),
    );
  }
  return value;
}

const RENAMED_OPS: [RegExp, string][] = [
  [/KnowledgeQueryApi__/g, 'NopKmsSearchApi__'],
  [/KnowledgeWikiApi__/g, 'NopKmsWikiApi__'],
];

// Telemetry-ledger rows carry wall-clock timestamps and the operation name of
// the dispatch that wrote them: timestamps are run-local (masked) and the
// operation names are projected through the rename map.
function normalizeTelemetry(value: any): any {
  if (Array.isArray(value)) return value.map(normalizeTelemetry);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => {
        if (key === 'ts' && typeof v === 'string') return [key, '<ts>'];
        if (key === 'id' && typeof v === 'string') return [key, '<id>'];
        return [key, normalizeTelemetry(v)];
      }),
    );
  }
  if (typeof value === 'string') {
    let out = value;
    for (const [pattern, replacement] of RENAMED_OPS) out = out.replace(pattern, replacement);
    return out;
  }
  return value;
}

function stripVolatile(value: any): any {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !VOLATILE.has(key))
        .map(([key, v]) => [key, stripVolatile(v)]),
    );
  }
  return value;
}

function userRow(userId: string): any {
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

async function seedRegistry(file: string): Promise<void> {
  const registry = new RegistryDb(file);
  for (const id of ['parity-admin', 'parity-user']) await registry.insertUser(userRow(id));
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

async function referenceServer(t: any): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-parity-'));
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
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  // Environment isolation: the parity rig must never read the repo's real
  // knowledge-object store (packages/kms-search/index-data/knowledge-objects.sqlite
  // exists in the main checkout but not in a fresh worktree — koStoreFor defaults to
  // PACKAGE_ROOT-relative paths). Give the rig its own EMPTY configured store so
  // modelChecks/traceability/impact behave identically on every machine (empty store:
  // no check findings, unresolved code refs stay honest gaps — the captured-fixture
  // semantics).
  const koDb = path.join(root, 'index-data', 'knowledge-objects.sqlite');
  new KnowledgeObjectStore(koDb, path.join(root, 'index-data', 'ko-blobs')).close();
  config['knowledge-objects'] = { db: koDb, 'blob-root': path.join(root, 'index-data', 'ko-blobs') };
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  state.registryDb = new RegistryDb(registryFile);
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => server.close());
  t.after(() => state.close());
  return `http://127.0.0.1:${(server.address() as any).port}`;
}

void test('every renamed canonical op matches its pre-rename fixture field-by-field', { timeout: 120_000 }, async (t) => {
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/canonical-parity.json', import.meta.url), 'utf8'),
  );
  const base = await referenceServer(t);
  const login = await (
    await fetch(`${base}/r/LoginApi__login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ principalId: 'parity-admin', principalSecret: PASSWORD }),
    })
  ).json();
  const token = login?.data?.accessToken;
  assert.ok(token, `parity login failed: ${JSON.stringify(login)}`);
  const auth = { authorization: `Bearer ${token}` };

  const renamed = (name: string) =>
    name.replace('KnowledgeQueryApi__', '/r/NopKmsSearchApi__').length > 0
      ? name
          .replace('KnowledgeQueryApi__', 'NopKmsSearchApi__')
          .replace('KnowledgeWikiApi__', 'NopKmsWikiApi__')
      : name;

  for (const record of fixture.cases) {
    const operation = renamed(record.name);
    const path = record.request.path.replace('KnowledgeQueryApi__', 'NopKmsSearchApi__').replace(
      'KnowledgeWikiApi__',
      'NopKmsWikiApi__',
    );
    const init: any = { method: record.request.method, headers: { ...auth } };
    if (record.request.body !== null && record.request.body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(record.request.body);
    }
    const response = await fetch(`${base}${path}`, init);
        let actual: any = stripVolatile(await response.json());
    const isTelemetry = /(^|__)(events|cost)$/.test(record.name);
    if (isTelemetry) actual = normalizeTelemetry(actual);
    actual = maskMachineDerived(actual);
    if (isTelemetry) {
      // The telemetry ledger is run-local state (every earlier request in the
      // process appends rows), so exact row lists cannot be frozen across two
      // runs. The parity lock for events/cost is the envelope shape plus the
      // closed record-row key set — every other case compares full bodies.
      assert.deepEqual(actual.status, record.body.status, `${record.name} status`);
      assert.deepEqual(
        Object.keys(actual.data ?? {}).sort(),
        Object.keys(record.body.data ?? {}).sort(),
        `${record.name} envelope keys`,
      );
      const actualRow = actual.data?.records?.[0] ?? null;
      const fixtureRow = record.body.data?.records?.[0] ?? null;
      // Ledger emptiness itself is run-local (which earlier requests appended
      // is order- and provider-dependent); only a present row pins its shape.
      if (actualRow && fixtureRow) {
        assert.deepEqual(
          Object.keys(actualRow).sort(),
          Object.keys(normalizeTelemetry(fixtureRow)).sort(),
          `${record.name} record keys`,
        );
        // The ledger row content itself is run-local (which earlier request
        // appended first is order- and session-cache-dependent), so only the
        // shape is pinned here: the operation must be a real recorded op name.
        assert.equal(typeof normalizeTelemetry(actualRow.operation), 'string', `${record.name} record operation present`);
        assert.match(String(normalizeTelemetry(actualRow.operation)), /^[A-Za-z]+Api__/, `${record.name} record operation is a biz op name`);
      }
    } else {
      assert.deepEqual(
        actual,
        maskMachineDerived(record.body),
        `${record.name} -> ${operation}: the renamed canonical response drifted from the pre-rename fixture (status ${response.status}, fixture httpStatus ${record.httpStatus})`,
      );
    }
    assert.equal(response.status, record.httpStatus, `${record.name} -> ${operation} httpStatus`);
  }
});
