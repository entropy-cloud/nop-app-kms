// tests/registry.test.ts — NopAuth tables, migration backup, sanitized projections and
// repository methods (design: docs/design/library-registry-and-access-design.md).
// Uses a temporary SQLite file per test; no network and no real socket.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  hashToken,
  RegistryDb,
  toApiTokenBean,
  toUserBean,
  type NopAuthSessionRow,
  type NopAuthUserRow,
  type NopKmsApiTokenRow,
  type NopKmsLibraryRow,
} from '../src/registry-db.ts';
import { hashPassword } from '../src/password.ts';

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kms-registry-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function tempRegistry(t: TestContext): RegistryDb {
  return new RegistryDb(path.join(tempDir(t), 'registry.sqlite'));
}

function userRow(overrides: Partial<NopAuthUserRow> = {}): NopAuthUserRow {
  const now = Date.now();
  return {
    userId: 'u1',
    userName: 'alice',
    password: hashPassword('password-123'),
    salt: null,
    nickName: 'Alice',
    deptId: null,
    tenantId: '0',
    openId: 'open-1',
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

function sessionRow(overrides: Partial<NopAuthSessionRow> = {}): NopAuthSessionRow {
  const now = Date.now();
  return {
    sessionId: 's1',
    userId: 'u1',
    userName: 'alice',
    tenantId: '0',
    loginAddr: '127.0.0.1',
    loginDevice: 'cli',
    loginApp: 'kq',
    loginOs: 'darwin',
    loginTime: now,
    loginType: 1,
    logoutTime: null,
    logoutType: 0,
    logoutBy: null,
    lastAccessTime: now,
    accessToken: hashToken('plain-access'),
    refreshToken: hashToken('plain-refresh'),
    cacheData: JSON.stringify({
      nopKms: { expireAt: now + 60_000, refreshExpireAt: now + 120_000 },
    }),
    remark: null,
    createdBy: 'alice',
    createTime: now,
    ...overrides,
  };
}

const USER_COLUMNS = [
  'user_id',
  'user_name',
  'password',
  'salt',
  'nick_name',
  'dept_id',
  'tenant_id',
  'open_id',
  'user_type',
  'gender',
  'status',
  'email',
  'phone',
  'expire_at',
  'pwd_update_time',
  'del_flag',
  'version',
  'created_by',
  'create_time',
  'updated_by',
  'update_time',
];

void test('NopAuth tables carry Nop physical names/columns; admin role seeds once', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'registry.sqlite');
  let registry = new RegistryDb(file);
  for (const table of [
    'nop_auth_user',
    'nop_auth_role',
    'nop_auth_user_role',
    'nop_auth_dept',
    'nop_auth_session',
    'nop_auth_login_attempt',
  ]) {
    const row = registry.handle
      .prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name=?`)
      .get(table) as { n: number };
    assert.equal(row.n, 1, `table ${table} exists`);
  }
  const columns = (registry.handle.prepare('PRAGMA table_info(nop_auth_user)').all() as any[]).map(
    (c) => c.name,
  );
  for (const column of USER_COLUMNS) assert.ok(columns.includes(column), `nop_auth_user.${column}`);
  const deptColumns = (
    registry.handle.prepare('PRAGMA table_info(nop_auth_dept)').all() as any[]
  ).map((c) => c.name);
  assert.deepEqual(deptColumns.sort(), ['dept_id', 'dept_name']);
  assert.deepEqual(
    (registry.handle.prepare('SELECT role_id, role_name FROM nop_auth_role').all() as any[]).map(
      (r) => ({ ...r }),
    ),
    [{ role_id: 'admin', role_name: 'admin' }],
  );
  // Idempotent re-open: no duplicate admin row, data survives.
  await registry.insertUser(userRow());
  registry.close();
  registry = new RegistryDb(file);
  t.after(() => {
    registry.close();
  });
  assert.equal(
    (registry.handle.prepare('SELECT count(*) AS n FROM nop_auth_role').get() as any).n,
    1,
  );
  assert.equal((await registry.getUser('u1'))?.userName, 'alice');
});

void test('legacy registry tables are exported to <db>.pre-nop-backup.json before drop', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'registry.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE api_tokens (id TEXT PRIMARY KEY, token_hash TEXT);
    CREATE TABLE token_projects (token_id TEXT, project_id TEXT);
  `);
  legacy.prepare('INSERT INTO projects VALUES (?,?)').run('p1', 'Project One');
  legacy.prepare('INSERT INTO users VALUES (?,?)').run('u1', 'Alice');
  legacy.close();

  const registry = new RegistryDb(file);
  t.after(() => {
    registry.close();
  });
  const backupFile = `${file}.pre-nop-backup.json`;
  assert.ok(existsSync(backupFile), 'backup written');
  const backup = JSON.parse(readFileSync(backupFile, 'utf8'));
  assert.equal(backup.tables.projects[0].id, 'p1');
  assert.equal(backup.tables.users[0].name, 'Alice');
  for (const table of ['projects', 'users', 'api_tokens', 'token_projects']) {
    const row = registry.handle
      .prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name=?`)
      .get(table) as { n: number };
    assert.equal(row.n, 0, `${table} dropped after the export`);
  }
  // The Nop tables exist in the same file.
  assert.equal(
    (registry.handle.prepare('SELECT count(*) AS n FROM nop_auth_role').get() as any).n,
    1,
  );
});

void test('user CRUD: unique userName, logical delete, sanitized projection', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => {
    registry.close();
  });
  await registry.insertUser(userRow());
  assert.equal((await registry.getUserByUserName('alice'))?.userId, 'u1');
  assert.equal(await registry.getUser('missing'), null);

  await assert.rejects(
    () => registry.insertUser(userRow({ userId: 'u2', openId: 'open-2' })),
    (e: any) => e.code === 'nop.err.kq.search.invalid-parameter' && e.detail?.param === 'userName',
  );

  const bean = toUserBean(await registry.getUser('u1'))!;
  assert.equal('password' in bean, false, 'password never projected');
  assert.equal('salt' in bean, false, 'salt never projected');
  assert.equal(bean.userName, 'alice');

  const updated = await registry.updateUser('u1', { nickName: 'Alice B', version: 1 });
  assert.equal(updated, true);
  assert.equal((await registry.getUser('u1'))?.nickName, 'Alice B');
  assert.equal(await registry.updateUser('missing', { nickName: 'x' }), false);

  assert.equal(await registry.deleteUser('u1'), true);
  assert.equal((await registry.getUser('u1'))?.delFlag, 1, 'logical delete keeps the row');
  assert.equal((await registry.findUserPage()).total, 0, 'logical delete hides the row');
  assert.equal(await registry.deleteUser('missing'), false);
});

void test('findPage supports the QueryBean subset and rejects unknown fields', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => {
    registry.close();
  });
  for (const [id, name, status] of [
    ['u1', 'alice', 1],
    ['u2', 'bob', 0],
    ['u3', 'carol', 1],
  ] as const) {
    await registry.insertUser(
      userRow({ userId: id, userName: name, openId: `open-${id}`, status }),
    );
  }
  const page = await registry.findUserPage({ limit: 2, offset: 0, orderBy: 'userName desc' });
  assert.deepEqual(
    page.items.map((u) => u.userName),
    ['carol', 'bob'],
  );
  assert.equal(page.total, 3);
  assert.equal(page.limit, 2);
  assert.equal(page.offset, 0);

  const filtered = await registry.findUserPage({
    filter: { operator: 'AND', conditions: [{ field: 'status', operator: '=', value: 1 }] },
  });
  assert.deepEqual(
    filtered.items.map((u) => u.userName),
    ['alice', 'carol'],
  );

  // Nop QueryBean shape {op,name,value} compiles to the same condition.
  const nopShape = await registry.findUserPage({
    filter: { op: 'eq', name: 'userName', value: 'bob' },
  });
  assert.equal(nopShape.total, 1);

  await assert.rejects(
    () => registry.findUserPage({ filter: { field: 'password', operator: 'like', value: '%' } }),
    (e: any) => e.code === 'nop.err.kq.search.invalid-parameter',
  );
  await assert.rejects(
    () => registry.findUserPage({ orderBy: 'password desc' }),
    (e: any) => e.code === 'nop.err.kq.search.invalid-parameter',
  );
});

void test('role grants and dept lookup', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => {
    registry.close();
  });
  await registry.insertUser(userRow());
  assert.deepEqual(await registry.listRoleIdsForUser('u1'), []);
  await registry.saveUserRole('u1', 'admin');
  await registry.saveUserRole('u1', 'admin'); // idempotent
  assert.deepEqual(await registry.listRoleIdsForUser('u1'), ['admin']);
  assert.deepEqual(
    (await registry.listRolesForUser('u1')).map((r) => r.roleName),
    ['admin'],
  );
  assert.equal(await registry.deleteUserRole('u1', 'admin'), true);
  assert.equal(await registry.deleteUserRole('u1', 'admin'), false);
  assert.equal(await registry.getDept('missing'), null);
});

void test('sessions: tokens stored hashed, lookup by hash, rotation and logout marking', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => {
    registry.close();
  });
  await registry.insertUser(userRow());
  await registry.insertSession(sessionRow());

  assert.equal(
    await registry.findSessionByAccessToken('plain-access'),
    null,
    'raw token never matches',
  );
  const found = await registry.findSessionByAccessToken(hashToken('plain-access'));
  assert.ok(found);
  assert.equal(found.sessionId, 's1');
  assert.equal(found.accessToken, hashToken('plain-access'));
  assert.equal(
    (await registry.findSessionByRefreshToken(hashToken('plain-refresh')))?.sessionId,
    's1',
  );

  await registry.updateSession('s1', {
    accessToken: hashToken('rotated-access'),
    refreshToken: hashToken('rotated-refresh'),
  });
  assert.equal(await registry.findSessionByAccessToken(hashToken('plain-access')), null);
  assert.equal(
    (await registry.findSessionByAccessToken(hashToken('rotated-access')))?.sessionId,
    's1',
  );

  await registry.insertSession(
    sessionRow({ sessionId: 's2', accessToken: hashToken('a2'), refreshToken: hashToken('r2') }),
  );
  assert.equal(
    await registry.markUserSessionsLogout('u1', {
      logoutTime: Date.now(),
      logoutType: 3,
      logoutBy: 'admin',
      exceptSessionId: 's1',
    }),
    1,
  );
  assert.equal((await registry.getSession('s1'))?.logoutTime, null, 'current session survives');
  assert.notEqual((await registry.getSession('s2'))?.logoutTime, null);
  assert.equal(
    await registry.markUserSessionsLogout('u1', {
      logoutTime: Date.now(),
      logoutType: 3,
      logoutBy: 'admin',
    }),
    1,
    'only the still-open session is counted',
  );
});

void test('login attempts: atomic increment, fixed window, post-expiry reset', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => {
    registry.close();
  });
  const now = 1_000_000;
  const window = 300_000;
  assert.equal(await registry.recordLoginFailure('un:alice', now, window), 1);
  assert.equal(await registry.recordLoginFailure('un:alice', now + 1000, window), 2);
  const attempt = await registry.getLoginAttempt('un:alice');
  assert.equal(attempt?.expireAt, now + window, 'expireAt does not slide');
  assert.equal(
    await registry.recordLoginFailure('un:alice', now + window + 1, window),
    1,
    'expired window restarts at one',
  );
  assert.equal((await registry.getLoginAttempt('un:alice'))?.expireAt, now + window + 1 + window);
  await registry.clearLoginAttempt('un:alice');
  assert.equal(await registry.getLoginAttempt('un:alice'), null);
});

// ---- NopKms entities (design §NopKms Library Entities) ----

function libraryRow(overrides: Partial<NopKmsLibraryRow> = {}): NopKmsLibraryRow {
  const now = Date.now();
  return {
    libraryId: 'lib-1',
    name: 'Library One',
    rootPath: '/data/lib-1',
    corpusPath: '/data/lib-1/corpus',
    indexPath: '/data/lib-1/index/kb.sqlite',
    telemetryPath: '/data/lib-1/telemetry',
    profile: 'default',
    accessDefault: 'allow',
    status: 1,
    version: 0,
    createdBy: 'system',
    createTime: now,
    updatedBy: 'system',
    updateTime: now,
    ...overrides,
  };
}

function apiTokenRow(overrides: Partial<NopKmsApiTokenRow> = {}): NopKmsApiTokenRow {
  return {
    tokenId: 'tok-1',
    userId: 'u1',
    tokenHash: hashToken('machine-secret'),
    label: 'ci',
    roleIds: JSON.stringify(['admin']),
    expireAt: null,
    revokedAt: null,
    createTime: Date.now(),
    lastAccessTime: null,
    ...overrides,
  };
}

void test('NopKms tables carry the Nop physical names, PK pairs and unique token hash', (t) => {
  const registry = tempRegistry(t);
  t.after(() => {
    registry.close();
  });
  for (const table of ['nop_kms_library', 'nop_kms_library_member', 'nop_kms_api_token']) {
    const row = registry.handle
      .prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name=?`)
      .get(table) as { n: number };
    assert.equal(row.n, 1, `table ${table} exists`);
  }
  const libraryColumns = (
    registry.handle.prepare('PRAGMA table_info(nop_kms_library)').all() as any[]
  ).map((c) => c.name);
  assert.deepEqual(libraryColumns.sort(), [
    'access_default',
    'corpus_path',
    'create_time',
    'created_by',
    'index_path',
    'library_id',
    'name',
    'profile',
    'root_path',
    'status',
    'telemetry_path',
    'update_time',
    'updated_by',
    'version',
  ]);
  const memberPk = (
    registry.handle.prepare('PRAGMA table_info(nop_kms_library_member)').all() as any[]
  )
    .filter((c) => c.pk > 0)
    .map((c) => c.name)
    .sort();
  assert.deepEqual(memberPk, ['library_id', 'user_id']);
  const tokenIndexes = (
    registry.handle.prepare('PRAGMA index_list(nop_kms_api_token)').all() as any[]
  ).map((i) => ({ name: i.name, unique: i.unique }));
  assert.ok(
    tokenIndexes.some((i) => i.unique === 1 && i.name === 'uk_nop_kms_api_token_hash'),
    'token_hash is uniquely indexed',
  );
  const memberIndexes = (
    registry.handle.prepare('PRAGMA index_list(nop_kms_library_member)').all() as any[]
  ).map((i) => i.name);
  assert.ok(memberIndexes.includes('ix_nop_kms_library_member_user'));
});

void test('NopKms library/member/token CRUD: upsert, cascade delete, paging whitelist', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => {
    registry.close();
  });
  await registry.insertLibrary(libraryRow());
  assert.equal((await registry.getLibrary('lib-1'))?.name, 'Library One');
  assert.equal(registry.getLibrarySync('lib-1')?.accessDefault, 'allow');
  assert.equal(registry.getLibrarySync('missing'), null);

  await assert.rejects(
    () => registry.insertLibrary(libraryRow({ name: 'duplicate' })),
    (e: any) => e.code === 'nop.err.kq.search.invalid-parameter' && e.detail?.param === 'libraryId',
  );

  const member = {
    libraryId: 'lib-1',
    userId: 'u1',
    accessLevel: 'deny',
    createTime: 1,
    updatedBy: 'system',
    updateTime: 1,
  };
  await registry.upsertLibraryMember(member);
  await registry.upsertLibraryMember({ ...member, accessLevel: 'allow', updateTime: 2 });
  assert.equal((await registry.getLibraryMember('lib-1', 'u1'))?.accessLevel, 'allow');
  assert.equal(registry.getMemberSync('lib-1', 'u1')?.accessLevel, 'allow');
  assert.equal(registry.getMemberSync('lib-1', ''), null);

  await registry.insertApiToken(apiTokenRow());
  assert.equal((await registry.resolveApiToken(hashToken('machine-secret')))?.tokenId, 'tok-1');
  assert.equal(await registry.resolveApiToken(hashToken('wrong')), null);
  await registry.insertApiToken(
    apiTokenRow({ tokenId: 'tok-expired', tokenHash: hashToken('expired'), expireAt: 1 }),
  );
  assert.equal(
    await registry.resolveApiToken(hashToken('expired'), 2),
    null,
    'expired never resolves',
  );
  await registry.insertApiToken(
    apiTokenRow({ tokenId: 'tok-revoked', tokenHash: hashToken('revoked') }),
  );
  assert.equal(await registry.revokeApiToken('tok-revoked', 5), true);
  assert.equal(await registry.revokeApiToken('tok-revoked', 6), true, 'revoke is idempotent');
  assert.equal((await registry.getApiToken('tok-revoked'))?.revokedAt, 5, 'first revocation kept');
  assert.equal(await registry.resolveApiToken(hashToken('revoked')), null);
  assert.equal(await registry.revokeApiToken('missing'), false);

  const page = await registry.findApiTokenPage({ limit: 10, orderBy: 'createTime desc' });
  assert.equal(page.total, 3);
  for (const item of page.items) {
    const bean = toApiTokenBean(item)!;
    assert.equal('tokenHash' in bean, false, 'tokenHash never projected');
  }
  await assert.rejects(
    () => registry.findApiTokenPage({ filter: { field: 'tokenHash', operator: '=', value: 'x' } }),
    (e: any) => e.code === 'nop.err.kq.search.invalid-parameter',
  );
  await assert.rejects(
    () => registry.findLibraryPage({ orderBy: 'corpusPath asc' }),
    (e: any) => e.code === 'nop.err.kq.search.invalid-parameter',
  );
  const filtered = await registry.findLibraryPage({
    filter: { operator: 'AND', conditions: [{ field: 'status', operator: '=', value: 1 }] },
  });
  assert.equal(filtered.total, 1);

  assert.equal(await registry.deleteLibrary('lib-1'), true);
  assert.equal(await registry.getLibrary('lib-1'), null);
  assert.equal(await registry.getLibraryMember('lib-1', 'u1'), null, 'members cascade on delete');
  assert.equal(await registry.deleteLibrary('lib-1'), false);
});
