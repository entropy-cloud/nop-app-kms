// tests/auth-gate.test.ts — bearer gate over NopAuthSession: the Nop public set,
// session identity/scopes, admin-only operations, disabled users and token lifecycle
// (design: docs/design/project-registry-and-access-design.md).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig, PACKAGE_ROOT, resolvePath } from '../src/config.ts';
import { RegistryDb, type NopAuthUserRow } from '../src/registry-db.ts';
import { hashPassword } from '../src/password.ts';

const PASSWORD = 'conformance-pass-1';

function userRow(
  userId: string,
  userName: string,
  passwordHash: string,
  overrides: Partial<NopAuthUserRow> = {},
): NopAuthUserRow {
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
    ...overrides,
  };
}

async function startService(
  t: TestContext,
  root: string,
  cfgPath: string,
  logs: string[],
): Promise<string> {
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: (...m: string[]) => logs.push(m.join(' ')),
  });
  // server.ts wires the registry; tests opening ServiceState directly do the same.
  if (config.server['registry-db'])
    state.registryDb = new RegistryDb(resolvePath(config.server['registry-db'], PACKAGE_ROOT));
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  return `http://127.0.0.1:${(server.address() as any).port}`;
}

async function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-auth-gate-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); });
  const doc = path.join(root, 'org-a', 'core-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-a/core-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(ch, '001-sync.md'),
    'The sync window table lists escalation rates per program tier and region.',
  );
  writeFileSync(
    path.join(ch, '001-sync.yaml'),
    'seq: 1\nfile: 001-sync.md\ntitle: Sync Window Table\nsummary: fee rates per program\nkeywords: [sync, fee]\nsource: { pages: [4] }\n',
  );

  const registryFile = path.join(root, 'registry.sqlite');
  const registry = new RegistryDb(registryFile);
  const passwordHash = hashPassword(PASSWORD);
  await registry.insertUser(userRow('admin-user', 'admin-user', passwordHash));
  await registry.insertUser(userRow('normal-user', 'normal-user', passwordHash));
  await registry.insertUser(userRow('disabled-user', 'disabled-user', passwordHash));
  await registry.insertUser(userRow('later-disabled', 'later-disabled', passwordHash));
  await registry.saveUserRole('admin-user', 'admin');
  registry.close();

  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'server:',
      `  registry-db: ${registryFile}`,
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);

  const logs: string[] = [];
  const base = await startService(t, root, cfgPath, logs);

  const noRegistryCfg = path.join(root, 'config-no-registry.yaml');
  writeFileSync(
    noRegistryCfg,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );
  const baseWithoutRegistry = await startService(t, root, noRegistryCfg, logs);
  return { root, registryFile, base, baseWithoutRegistry, logs };
}

async function rpc(base: string, op: string, payload: any, token?: string) {
  const r = await fetch(`${base}/r/${op}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: (await r.json()) };
}

async function login(base: string, principalId: string, principalSecret = PASSWORD) {
  const res = await rpc(base, 'LoginApi__login', { principalId, principalSecret });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, 0, JSON.stringify(res.body));
  return res.body.data;
}

void test('public LoginApi operations run without a bearer; protected ones are 401', async (t) => {
  const { base } = await fixture(t);
  const session = await login(base, 'normal-user');
  assert.ok(session.accessToken);

  const missing = await rpc(base, 'NopAuthUser__findPage', {});
  assert.equal(missing.status, 401);
  assert.equal(missing.body.code, 'nop.err.auth.session-expired');
  const garbage = await rpc(base, 'NopAuthUser__findPage', {}, 'not-a-token');
  assert.equal(garbage.status, 401);
  assert.equal(garbage.body.code, 'nop.err.auth.session-expired');
});

void test('admin session reaches me and management; non-admin cannot grant itself admin', async (t) => {
  const { base } = await fixture(t);
  const admin = await login(base, 'admin-user');
  const normal = await login(base, 'normal-user');

  // `me` = getLoginUserInfo, a public operation that validates its own token argument.
  const me = await rpc(base, 'LoginApi__getLoginUserInfo', { accessToken: admin.accessToken });
  assert.equal(me.status, 200);
  assert.equal(me.body.data.userId, 'admin-user');
  assert.deepEqual(me.body.data.roleInfos, [
    { roleId: 'admin', roleName: 'admin', primary: true },
  ]);

  const page = await rpc(base, 'NopAuthUser__findPage', { query: { limit: 2 } }, admin.accessToken);
  assert.equal(page.status, 200, JSON.stringify(page.body));
  assert.equal(page.body.data.total, 4);

  // Base scopes work for every authenticated principal...
  const search = await rpc(base, 'KnowledgeQueryApi__search', { q: 'sync' }, normal.accessToken);
  assert.equal(search.status, 200, JSON.stringify(search.body));
  // ...but management and role grants are admin-only.
  const deniedPage = await rpc(base, 'NopAuthUser__findPage', {}, normal.accessToken);
  assert.equal(deniedPage.status, 403);
  assert.equal(deniedPage.body.code, 'nop.err.auth.no-permission');
  const selfGrant = await rpc(
    base,
    'NopAuthUserRole__save',
    { userId: 'normal-user', roleId: 'admin' },
    normal.accessToken,
  );
  assert.equal(selfGrant.status, 403);
  assert.equal(selfGrant.body.code, 'nop.err.auth.no-permission');
});

void test('a session whose user is disabled is rejected with 401', async (t) => {
  const { base, registryFile } = await fixture(t);
  const session = await login(base, 'later-disabled');
  const check = await rpc(base, 'LoginApi__getLoginUserInfo', {
    accessToken: session.accessToken,
  });
  assert.equal(check.status, 200);
  const registry = new RegistryDb(registryFile);
  await registry.updateUser('later-disabled', { status: 0 });
  registry.close();
  const rejected = await rpc(base, 'LoginApi__getLoginUserInfo', {
    accessToken: session.accessToken,
  });
  assert.equal(rejected.status, 401);
  assert.equal(rejected.body.code, 'nop.err.auth.session-expired');
});

void test('refresh rotates tokens; logout invalidates the session', async (t) => {
  const { base } = await fixture(t);
  const session = await login(base, 'normal-user');
  const rotated = await rpc(base, 'LoginApi__refreshToken', {
    refreshToken: session.refreshToken,
  });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.body.data.accessToken, session.accessToken);
  const replay = await rpc(base, 'LoginApi__refreshToken', {
    refreshToken: session.refreshToken,
  });
  assert.equal(replay.status, 401);
  assert.equal(replay.body.code, 'nop.err.auth.session-expired');

  assert.equal(
    (await rpc(base, 'LoginApi__logout', { accessToken: rotated.body.data.accessToken })).status,
    200,
  );
  const after = await rpc(base, 'LoginApi__getLoginUserInfo', {
    accessToken: rotated.body.data.accessToken,
  });
  assert.equal(after.status, 401);
  assert.equal(after.body.code, 'nop.err.auth.session-expired');

  // The public operations still validate their arguments internally.
  for (const [op, payload] of [
    ['LoginApi__getLoginUserInfo', {}],
    ['LoginApi__logout', {}],
    ['LoginApi__refreshToken', {}],
  ] as const) {
    const res = await rpc(base, op, payload);
    expectSessionExpired(res);
  }
});

function expectSessionExpired(res: { status: number; body: any }) {
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'nop.err.auth.session-expired');
}

void test('accounts operations report registry-not-configured without server.registry-db', async (t) => {
  const { baseWithoutRegistry } = await fixture(t);
  const res = await rpc(baseWithoutRegistry, 'LoginApi__login', {
    principalId: 'x',
    principalSecret: 'y',
  });
  assert.equal(res.status, 503);
  assert.equal(res.body.code, 'nop.err.kq.registry.not-configured');
});

void test('login logs never carry the password or the issued tokens', async (t) => {
  const { base, logs } = await fixture(t);
  logs.length = 0;
  const session = await login(base, 'normal-user');
  const text = logs.join('\n');
  assert.ok(text.includes('LoginApi__login'), 'the request itself is logged');
  assert.ok(!text.includes(PASSWORD));
  assert.ok(!text.includes(session.accessToken));
  assert.ok(!text.includes(session.refreshToken));
  assert.ok(!/principalSecret/.test(text));
});
