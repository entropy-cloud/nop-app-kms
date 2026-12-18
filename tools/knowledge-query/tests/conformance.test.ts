// tests/conformance.test.ts — language-neutral wire-contract conformance.
//
// Drives every implemented /r/{BizObj}__{method} branch of serveRpc through the
// cases in tests/fixtures/conformance-cases.yaml: ApiResponse envelope, nop
// error codes, @selection projection, hard failure on unknown fields, per-case
// method/headers and the NopAuth session gate. The default target is an in-test
// TypeScript reference server; KQS_CONFORMANCE_BASE points the same cases at any
// other server exposing the contract (a future Java one), which must be seeded
// with the same fixture registry (see the YAML header). No Java source exists in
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
import { hashToken, RegistryDb, type NopAuthUserRow } from '../src/registry-db.ts';
import { hashPassword } from '../src/password.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load(text: string): unknown };

/** Password of every seeded conformance user. */
const FIXTURE_PASSWORD = 'conformance-pass-1';

/** Verified against the `if (operation === ...)` branches of serveRpc in src/http.ts.
 *  Keep this constant in sync with the source. */
const IMPLEMENTED_OPERATIONS: readonly string[] = [
  'KnowledgeQueryApi__search',
  'KnowledgeQueryApi__readChapter',
  'KnowledgeQueryApi__stats',
  'KnowledgeQueryApi__graphNeighbors',
  'KnowledgeQueryApi__graphPath',
  'KnowledgeQueryApi__domain',
  'KnowledgeQueryApi__synthesize',
  'KnowledgeQueryApi__evaluate',
  'KnowledgeQueryApi__deepsearch',
  'KnowledgeQueryApi__reindex',
  'KnowledgeQueryApi__libraries',
  'KnowledgeQueryApi__compileStatus',
  'KnowledgeQueryApi__claims',
  'KnowledgeQueryApi__lineage',
  'KnowledgeQueryApi__events',
  'KnowledgeQueryApi__cost',
  'KnowledgeQueryApi__route',
  'KnowledgeQueryApi__traceability',
  'KnowledgeQueryApi__traceabilityGaps',
  'KnowledgeQueryApi__symbolTrace',
  'KnowledgeWikiApi__pages',
  'KnowledgeWikiApi__page',
  'KnowledgeWikiApi__wikiStatus',
  'LoginApi__login',
  'LoginApi__logout',
  'LoginApi__refreshToken',
  'LoginApi__getLoginUserInfo',
  'NopAuthUser__findPage',
  'NopAuthUser__get',
  'NopAuthUser__save',
  'NopAuthUser__update',
  'NopAuthUser__delete',
  'NopAuthUser__changeSelfPassword',
  'NopAuthUser__resetUserPassword',
  'NopAuthUserRole__save',
  'NopAuthUserRole__delete',
  'NopKmsLibrary__findPage',
  'NopKmsLibrary__get',
  'NopKmsLibrary__save',
  'NopKmsLibrary__update',
  'NopKmsLibrary__delete',
  'NopKmsLibrary__importFromYaml',
  'NopKmsLibraryMember__save',
  'NopKmsLibraryMember__delete',
  'NopKmsApiToken__findPage',
  'NopKmsApiToken__mint',
  'NopKmsApiToken__revoke',
];

interface ShapeExpectation {
  path: string;
  keys: string[];
}

type CaseAuth = 'none' | 'admin' | 'user' | 'self';

interface ConformanceCase {
  name: string;
  operation: string;
  status: 'implemented' | 'planned';
  method?: 'GET' | 'POST';
  params?: Record<string, unknown>;
  headers?: Record<string, string>;
  auth?: CaseAuth;
  selection?: string | null;
  expectStatus?: 0 | -1;
  expectCode?: string | null;
  expectHttpStatus?: number;
  expectKeys?: string[];
  expectData?: unknown;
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

function userRow(userId: string, userName: string, passwordHash: string): NopAuthUserRow {
  const now = Date.now();
  return {
    userId,
    userName,
    password: passwordHash,
    salt: null,
    nickName: userName,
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

/** Seed the NopAuth fixture: users with one shared password, admin role for conf-admin.
 *  The NopKms rows mirror the YAML default library exactly (so importFromYaml skips
 *  them), plus a member and machine tokens for the gate cases. */
async function seedRegistry(file: string): Promise<void> {
  const registry = new RegistryDb(file);
  const hash = hashPassword(FIXTURE_PASSWORD);
  for (const id of [
    'conf-admin',
    'conf-user',
    'conf-victim',
    'conf-deletable',
    'conf-refresh',
    'conf-logout',
    'conf-self',
  ]) {
    await registry.insertUser(userRow(id, id, hash));
  }
  await registry.saveUserRole('conf-admin', 'admin');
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
  await registry.upsertLibraryMember({
    libraryId: 'default',
    userId: 'conf-user',
    accessLevel: 'allow',
    createTime: now,
    updatedBy: 'system',
    updateTime: now,
  });
  const tokenRow = (tokenId: string, plaintext: string, userId: string | null) => ({
    tokenId,
    userId,
    tokenHash: hashToken(plaintext),
    label: tokenId,
    roleIds: '[]',
    expireAt: null,
    revokedAt: null,
    createTime: now,
    lastAccessTime: null,
  });
  await registry.insertApiToken(tokenRow('conf-machine-token', 'conf-machine-token', 'conf-user'));
  await registry.insertApiToken(tokenRow('conf-revoke-token', 'conf-revoke-plaintext', null));
  registry.close();
}

/** Same temp-corpus / index.ts / ServiceState.open / startHttpServer pattern as rpc.test.ts. */
async function referenceServer(t: any): Promise<{ base: string; root: string }> {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-conformance-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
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
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  state.registryDb = new RegistryDb(registryFile);
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => server.close());
  t.after(() => {
    state.close();
  });
  const address = server.address() as any;
  return { base: `http://127.0.0.1:${address.port}`, root };
}

async function login(base: string, principalId: string): Promise<any> {
  const r = await fetch(`${base}/r/LoginApi__login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ principalId, principalSecret: FIXTURE_PASSWORD }),
  });
  const body: any = await r.json();
  assert.equal(body.status, 0, `fixture login failed for ${principalId}: ${JSON.stringify(body)}`);
  return body.data;
}

/** Sessions used by `${...}` substitution and `auth:` in the cases. */
async function sessionVars(base: string, conformanceRoot: string): Promise<Record<string, string>> {
  const vars: Record<string, string> = { conformanceRoot };
  vars.adminAccessToken = (await login(base, 'conf-admin')).accessToken;
  vars.userAccessToken = (await login(base, 'conf-user')).accessToken;
  vars.refreshToken = (await login(base, 'conf-refresh')).refreshToken;
  vars.logoutAccessToken = (await login(base, 'conf-logout')).accessToken;
  vars.selfAccessToken = (await login(base, 'conf-self')).accessToken;
  return vars;
}

const TOKEN_VAR: Record<Exclude<CaseAuth, 'none'>, string> = {
  admin: 'adminAccessToken',
  user: 'userAccessToken',
  self: 'selfAccessToken',
};

function substitute(value: any, vars: Record<string, string>): any {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_raw, name: string) => {
      if (!(name in vars)) throw new Error(`unknown conformance substitution: \${${name}}`);
      return vars[name];
    });
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, vars));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)]));
  }
  return value;
}

void test('coverage gate: every serveRpc operation has an implemented case', (t) => {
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
    assert.ok(
      c.expectKeys?.length || c.expectData !== undefined,
      `${c.name}: implemented case must declare expectKeys or expectData`,
    );
    assert.notEqual(
      c.expectStatus,
      undefined,
      `${c.name}: implemented case must declare expectStatus`,
    );
  }

  const pending = cases.filter((c) => c.status === 'planned').map((c) => c.operation);
  t.diagnostic(`pending (planned, not failures): ${pending.join(', ') || '(none)'}`);
  t.diagnostic(
    `covered (implemented): ${IMPLEMENTED_OPERATIONS.length}/${IMPLEMENTED_OPERATIONS.length} operations, ${implemented.length} cases`,
  );
});

void test('wire conformance cases pass against the canonical /r contract', async (t) => {
  const cases = loadCases().filter((c) => c.status === 'implemented');
  const external = process.env.KQS_CONFORMANCE_BASE;
  const fixture = external ? null : await referenceServer(t);
  const base = external ?? fixture!.base;
  const conformanceRoot =
    fixture?.root ??
    process.env.KQS_CONFORMANCE_ROOT ??
    path.join(tmpdir(), 'kqs-conformance-root');
  mkdirSync(conformanceRoot, { recursive: true });
  const vars = await sessionVars(base, conformanceRoot);
  t.diagnostic(
    `conformance target: ${external ? 'KQS_CONFORMANCE_BASE' : 'in-test TypeScript reference server'}`,
  );

  for (const c of cases) {
    await t.test(c.name, async () => {
      const payload = substitute({ ...(c.params ?? {}) }, vars);
      if (c.selection) payload['@selection'] = c.selection;
      const headers: Record<string, string> = { ...(c.headers ?? {}) };
      const auth = c.auth ?? 'admin';
      if (auth !== 'none') headers.authorization = `Bearer ${vars[TOKEN_VAR[auth]]}`;
      const method = c.method ?? 'POST';
      let r: Response;
      if (method === 'GET') {
        const qs = new URLSearchParams();
        for (const [key, value] of Object.entries(payload)) {
          qs.set(key, typeof value === 'string' ? value : JSON.stringify(value));
        }
        r = await fetch(`${base}/r/${c.operation}?${qs}`, { headers });
      } else {
        r = await fetch(`${base}/r/${c.operation}`, {
          method,
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(payload),
        });
      }
      const body = await r.json();

      assert.equal(
        r.status,
        c.expectHttpStatus ?? 200,
        `${c.name}: HTTP status: ${JSON.stringify(body)}`,
      );
      assert.equal(
        body.status,
        c.expectStatus,
        `${c.name}: envelope status: ${JSON.stringify(body)}`,
      );
      if (c.expectCode == null) {
        assert.equal(body.code, undefined, `${c.name}: code must be absent on success`);
      } else {
        assert.equal(body.code, c.expectCode, `${c.name}: nop code: ${JSON.stringify(body)}`);
      }

      // Failures pin the envelope; successes pin the projected data bean.
      const target = c.expectStatus === -1 ? body : body.data;
      if (c.expectData !== undefined) {
        assert.deepEqual(target, c.expectData, `${c.name}: data: ${JSON.stringify(body)}`);
      }
      if (c.expectKeys) {
        assert.ok(target && typeof target === 'object', `${c.name}: missing response object`);
        assert.deepEqual(
          sorted(Object.keys(target)),
          sorted(c.expectKeys),
          `${c.name}: key set: ${JSON.stringify(body)}`,
        );
      }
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
