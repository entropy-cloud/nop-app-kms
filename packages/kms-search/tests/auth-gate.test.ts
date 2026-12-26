// tests/auth-gate.test.ts — bearer gate over NopAuthSession: the Nop public set,
// session identity/scopes, admin-only operations, disabled users and token lifecycle
// (design: docs/design/library-registry-and-access-design.md).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig, PACKAGE_ROOT, resolvePath } from '../src/config.ts';
import { hashToken, RegistryDb, type NopAuthUserRow } from '../src/registry-db.ts';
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
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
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
  for (const id of ['admin-user', 'normal-user', 'disabled-user', 'later-disabled'])
    await registry.insertUser(userRow(id, id, passwordHash));
  await registry.saveUserRole('admin-user', 'admin');
  // NopKms fixtures: the YAML default library has a registry row, and machine tokens
  // cover the active / expired / revoked / owner-disabled gate paths.
  const now = Date.now();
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
  const tokenRow = (
    tokenId: string,
    userId: string | null,
    plaintext: string,
    extra: any = {},
  ) => ({
    tokenId,
    userId,
    tokenHash: hashToken(plaintext),
    label: tokenId,
    roleIds: '[]',
    expireAt: null,
    revokedAt: null,
    createTime: now,
    lastAccessTime: null,
    ...extra,
  });
  await registry.insertApiToken(tokenRow('machine-token', 'normal-user', 'machine-token-1'));
  await registry.insertApiToken(
    tokenRow('machine-expired', 'normal-user', 'machine-token-expired', { expireAt: 1 }),
  );
  await registry.insertApiToken(
    tokenRow('machine-revoked', 'normal-user', 'machine-token-revoked', { revokedAt: 1 }),
  );
  await registry.insertApiToken(
    tokenRow('machine-disabled-owner', 'disabled-user', 'machine-token-disabled'),
  );
  registry.close();

  // YAML registry: the default entry mirrors the synthesized one; yaml-gated exercises
  // the retained YAML allow rules (readers, departments) for libraries without a row.
  const librariesFile = path.join(root, 'libraries.yaml');
  writeFileSync(
    librariesFile,
    [
      'version: 1',
      'defaultLibrary: default',
      'libraries:',
      '  - id: default',
      '    name: Default',
      `    storage: { provider: filesystem, location: ${root} }`,
      `    index: { path: ${path.join(root, 'index-data', 'kb.sqlite')} }`,
      '    access: { default: true }',
      '  - id: yaml-gated',
      '    name: YAML Gated',
      `    storage: { provider: filesystem, location: ${root} }`,
      `    index: { path: ${path.join(root, 'index-data', 'yaml-gated', 'kb.sqlite')} }`,
      '    access: { default: deny, readers: [normal-user], departments: [dept-x] }',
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
      `libraries: ${librariesFile}`,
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
  return { status: r.status, body: await r.json() };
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
  assert.deepEqual(me.body.data.roleInfos, [{ roleId: 'admin', roleName: 'admin', primary: true }]);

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

// ---- NopKms machine tokens and library membership ----

void test('machine tokens authenticate /r/; expired, revoked and disabled owners are 401', async (t) => {
  const { base, registryFile } = await fixture(t);
  const search = (token: string) => rpc(base, 'KnowledgeQueryApi__search', { q: 'sync' }, token);
  const ok = await search('machine-token-1');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  for (const token of ['machine-token-expired', 'machine-token-revoked']) {
    const res = await search(token);
    assert.equal(res.status, 401, token);
    assert.equal(res.body.code, 'nop.err.auth.session-expired');
  }
  const registry = new RegistryDb(registryFile);
  await registry.updateUser('disabled-user', { status: 0 });
  registry.close();
  const disabled = await search('machine-token-disabled');
  assert.equal(disabled.status, 401);
  assert.equal(disabled.body.code, 'nop.err.auth.session-expired');
});

void test('library membership decides access; __libraries reports the effective access', async (t) => {
  const { base, registryFile, root } = await fixture(t);
  const admin = await login(base, 'admin-user');
  const normal = await login(base, 'normal-user');
  const search = (token: string) => rpc(base, 'KnowledgeQueryApi__search', { q: 'sync' }, token);
  assert.equal((await search(normal.accessToken)).status, 200);
  const registry = new RegistryDb(registryFile);
  const setMember = (level: string) =>
    registry.upsertLibraryMember({
      libraryId: 'default',
      userId: 'normal-user',
      accessLevel: level,
      createTime: Date.now(),
      updatedBy: 'test',
      updateTime: Date.now(),
    });
  try {
    await setMember('deny');
    const denied = await search(normal.accessToken);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'nop.err.auth.no-permission');
    // Graph operations enforce the same library verdict before loading any graph.
    for (const [op, payload] of [
      ['KnowledgeQueryApi__graphNeighbors', { library: 'default', id: 'A' }],
      ['KnowledgeQueryApi__graphPath', { library: 'default', from: 'A', to: 'B' }],
    ] as const) {
      const graphDenied = await rpc(base, op, payload, normal.accessToken);
      assert.equal(graphDenied.status, 403, op);
      assert.equal(graphDenied.body.code, 'nop.err.auth.no-permission', op);
    }

    await setMember('require-approval');
    const approval = await search(normal.accessToken);
    assert.equal(approval.status, 403);
    assert.equal(approval.body.code, 'nop.err.auth.no-permission');
    const workitemKey = approval.body.errors?.workitemKey;
    assert.ok(workitemKey, 'approval reports the stable workitem key');
    assert.ok(existsSync(path.join(root, 'workitems', `${workitemKey}.yaml`)));
    await search(normal.accessToken);
    assert.equal(readdirSync(path.join(root, 'workitems')).length, 1, 'retries reuse the key');

    // The pure verdict used by __libraries writes nothing and hides the library.
    const normalLibs = await rpc(base, 'KnowledgeQueryApi__libraries', {}, normal.accessToken);
    assert.equal(normalLibs.status, 200);
    assert.ok(!normalLibs.body.data.libraries.some((l: any) => l.id === 'default'));
    const adminLibs = await rpc(base, 'KnowledgeQueryApi__libraries', {}, admin.accessToken);
    assert.equal(
      adminLibs.body.data.libraries.find((l: any) => l.id === 'default').access.default,
      'allow',
      'effective access comes from the NopKmsLibrary row',
    );

    await registry.updateLibrary('default', { accessDefault: 'deny' });
    const adminLibsDeny = await rpc(base, 'KnowledgeQueryApi__libraries', {}, admin.accessToken);
    assert.equal(
      adminLibsDeny.body.data.libraries.find((l: any) => l.id === 'default').access.default,
      'deny',
    );

    // status=0 denies before any admin allow (owner doc §Library Access Resolution).
    await registry.updateLibrary('default', { status: 0 });
    const adminDenied = await search(admin.accessToken);
    assert.equal(adminDenied.status, 403);
    assert.equal(adminDenied.body.code, 'nop.err.auth.no-permission');
    const adminLibsDisabled = await rpc(
      base,
      'KnowledgeQueryApi__libraries',
      {},
      admin.accessToken,
    );
    assert.ok(!adminLibsDisabled.body.data.libraries.some((l: any) => l.id === 'default'));
  } finally {
    await registry.deleteLibraryMember('default', 'normal-user');
    registry.close();
  }
});

void test('YAML access policy still applies to libraries without a NopKms row', async (t) => {
  const { base, registryFile } = await fixture(t);
  const normal = await login(base, 'normal-user');
  const other = await login(base, 'disabled-user');
  const dept = await login(base, 'later-disabled');
  const registry = new RegistryDb(registryFile);
  await registry.updateUser('later-disabled', { deptId: 'dept-x' });
  registry.close();
  const ids = async (token: string): Promise<string[]> => {
    const res = await rpc(base, 'KnowledgeQueryApi__libraries', {}, token);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data.libraries.map((l: any) => l.id);
  };
  assert.ok((await ids(normal.accessToken)).includes('yaml-gated'), 'YAML readers allow');
  assert.ok(!(await ids(other.accessToken)).includes('yaml-gated'), 'unlisted user is hidden');
  assert.ok((await ids(dept.accessToken)).includes('yaml-gated'), 'YAML departments allow');
  assert.ok(
    (await ids('machine-token-1')).includes('yaml-gated'),
    'a machine token carries its owner userName',
  );
});
