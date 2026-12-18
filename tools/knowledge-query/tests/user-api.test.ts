// tests/user-api.test.ts — NopAuthUser CRUD/self-service and NopAuthUserRole grants with
// Nop signatures (design: docs/design/library-registry-and-access-design.md).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hashToken, RegistryDb, type NopAuthUserRow } from '../src/registry-db.ts';
import { hashPassword } from '../src/password.ts';
import {
  BASE_SCOPES,
  RegistryOps,
  scopesForRoles,
  type CallerContext,
} from '../src/registry-ops.ts';

const PASSWORD = 'password-123';
const ADMIN: CallerContext = {
  userId: 'admin',
  sessionId: 'session-admin',
  scopes: [...BASE_SCOPES, 'admin'],
};
const READER: CallerContext = {
  userId: 'u1',
  sessionId: 'session-reader',
  scopes: [...BASE_SCOPES],
};

function userRow(overrides: Partial<NopAuthUserRow> = {}): NopAuthUserRow {
  const now = Date.now();
  return {
    userId: 'u1',
    userName: 'alice',
    password: hashPassword(PASSWORD),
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

function setup(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kms-user-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const db = new RegistryDb(path.join(dir, 'registry.sqlite'));
  t.after(() => {
    db.close();
  });
  let clock = 1_700_000_000_000;
  const ops = new RegistryOps(
    db,
    { server: { 'session-ttl-seconds': 3600 } },
    { now: () => clock },
  );
  return {
    db,
    ops,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const rejects = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (e: any) => {
    assert.equal(e.code, code);
    return true;
  });

void test('save/get/update/delete round-trip with the Nop bean shape', async (t) => {
  const { ops } = await setup(t);
  const saved: any = await ops.save(
    { userName: 'alice', nickName: 'Alice', password: PASSWORD },
    ADMIN,
  );
  assert.match(saved.userId, /^[0-9a-f]{32}$/);
  assert.match(saved.openId, /^[0-9a-f]{32}$/);
  assert.equal(saved.status, 1);
  assert.equal(saved.delFlag, 0);
  assert.equal(saved.version, 0);
  assert.equal(saved.createdBy, 'admin');
  assert.equal('password' in saved, false);
  assert.equal('salt' in saved, false);

  const got: any = await ops.get(saved.userId, ADMIN);
  assert.equal(got.userName, 'alice');
  const updated: any = await ops.update(saved.userId, { nickName: 'Alice B', status: 0 }, ADMIN);
  assert.equal(updated.nickName, 'Alice B');
  assert.equal(updated.status, 0);
  assert.equal(updated.version, 1);

  assert.equal(await ops.delete(saved.userId, ADMIN), true);
  await rejects(ops.get(saved.userId, ADMIN), 'nop.err.kq.user-not-found');
  const page: any = await ops.findPage({}, ADMIN);
  assert.equal(page.total, 0);
});

void test('create-then-login works and no plaintext is persisted', async (t) => {
  const { db, ops } = await setup(t);
  const saved: any = await ops.save(
    { userName: 'bob', nickName: 'Bob', password: 'bob-password-1' },
    ADMIN,
  );
  const login: any = await ops.login({
    principalId: 'bob',
    principalSecret: 'bob-password-1',
  });
  assert.equal(login.userInfo.userId, saved.userId);
  const dump = JSON.stringify(db.handle.prepare('SELECT * FROM nop_auth_user').all());
  assert.ok(!dump.includes('bob-password-1'));
  assert.match(dump, /\$2a\$/);
});

void test('save validates duplicates and the password policy', async (t) => {
  const { ops } = await setup(t);
  await ops.save({ userName: 'alice', password: PASSWORD }, ADMIN);
  await rejects(
    ops.save({ userName: 'alice', password: PASSWORD }, ADMIN),
    'nop.err.kq.search.invalid-parameter',
  );
  await rejects(
    ops.save({ userName: 'short', password: 'short' }, ADMIN),
    'nop.err.auth.password-length-too-short',
  );
  await rejects(ops.save({ password: PASSWORD }, ADMIN), 'nop.err.kq.search.invalid-parameter');
});

void test('update rejects password/salt; missing users are explicit', async (t) => {
  const { ops } = await setup(t);
  const saved: any = await ops.save({ userName: 'alice', password: PASSWORD }, ADMIN);
  await rejects(
    ops.update(saved.userId, { password: 'another-password' }, ADMIN),
    'nop.err.kq.search.invalid-parameter',
  );
  await rejects(
    ops.update(saved.userId, { salt: 'x' }, ADMIN),
    'nop.err.kq.search.invalid-parameter',
  );
  await rejects(ops.update('missing', { nickName: 'x' }, ADMIN), 'nop.err.kq.user-not-found');
  await rejects(ops.get('missing', ADMIN), 'nop.err.kq.user-not-found');
  await rejects(ops.delete('missing', ADMIN), 'nop.err.kq.user-not-found');
  await rejects(ops.resetUserPassword('missing', PASSWORD, ADMIN), 'nop.err.kq.user-not-found');
});

void test('non-admin authenticated users cannot use management operations', async (t) => {
  const { ops } = await setup(t);
  const saved: any = await ops.save({ userName: 'alice', password: PASSWORD }, ADMIN);
  await rejects(ops.findPage({}, READER), 'nop.err.auth.no-permission');
  await rejects(
    ops.save({ userName: 'x', password: PASSWORD }, READER),
    'nop.err.auth.no-permission',
  );
  await rejects(ops.update(saved.userId, { nickName: 'x' }, READER), 'nop.err.auth.no-permission');
  await rejects(ops.delete(saved.userId, READER), 'nop.err.auth.no-permission');
  await rejects(
    ops.resetUserPassword(saved.userId, PASSWORD, READER),
    'nop.err.auth.no-permission',
  );
  await rejects(ops.saveUserRole(saved.userId, 'admin', READER), 'nop.err.auth.no-permission');
  await rejects(ops.deleteUserRole(saved.userId, 'admin', READER), 'nop.err.auth.no-permission');
  // `get` allows self but not another user.
  const self: any = await ops.get(saved.userId, { ...READER, userId: saved.userId });
  assert.equal(self.userName, 'alice');
  await rejects(ops.get(saved.userId, READER), 'nop.err.auth.no-permission');
  await rejects(ops.get('someone-else', READER), 'nop.err.kq.user-not-found');
});

void test('get allows self or admin, never another user', async (t) => {
  const { db, ops } = await setup(t);
  await db.insertUser(userRow({ userId: 'u1', userName: 'alice', openId: 'o1' }));
  await db.insertUser(userRow({ userId: 'u2', userName: 'bob', openId: 'o2' }));
  assert.equal(((await ops.get('u1', READER)) as any).userName, 'alice');
  await rejects(ops.get('u2', READER), 'nop.err.auth.no-permission');
  assert.equal(((await ops.get('u2', ADMIN)) as any).userName, 'bob');
});

void test('changeSelfPassword keeps the current session and clears the others', async (t) => {
  const { db, ops } = await setup(t);
  await db.insertUser(userRow());
  const first: any = await ops.login({ principalId: 'alice', principalSecret: PASSWORD });
  const second: any = await ops.login({ principalId: 'alice', principalSecret: PASSWORD });
  const firstSession = await db.findSessionByAccessToken(hashToken(first.accessToken));
  const secondSession = await db.findSessionByAccessToken(hashToken(second.accessToken));

  await rejects(
    ops.changeSelfPassword('wrong-old', 'new-password-1', {
      userId: 'u1',
      sessionId: firstSession!.sessionId,
      scopes: [...BASE_SCOPES],
    }),
    'nop.err.auth.password-not-match',
  );
  await ops.changeSelfPassword(PASSWORD, 'new-password-1', {
    userId: 'u1',
    sessionId: firstSession!.sessionId,
    scopes: [...BASE_SCOPES],
  });
  assert.equal((await db.getSession(firstSession!.sessionId))?.logoutTime, null);
  assert.notEqual((await db.getSession(secondSession!.sessionId))?.logoutTime, null);
  await ops.getLoginUserInfo(first.accessToken);
  await rejects(ops.getLoginUserInfo(second.accessToken), 'nop.err.auth.session-expired');
  // The old password no longer logs in; the new one does.
  await rejects(
    ops.login({ principalId: 'alice', principalSecret: PASSWORD }),
    'nop.err.auth.login-check-fail',
  );
  assert.ok(
    (await ops.login({ principalId: 'alice', principalSecret: 'new-password-1' })).accessToken,
  );
});

void test('admin reset clears every session and applies the policy', async (t) => {
  const { db, ops } = await setup(t);
  await db.insertUser(userRow());
  const first: any = await ops.login({ principalId: 'alice', principalSecret: PASSWORD });
  const second: any = await ops.login({ principalId: 'alice', principalSecret: PASSWORD });
  await rejects(
    ops.resetUserPassword('u1', 'short', ADMIN),
    'nop.err.auth.password-length-too-short',
  );
  await ops.resetUserPassword('u1', 'admin-reset-1', ADMIN);
  await rejects(ops.getLoginUserInfo(first.accessToken), 'nop.err.auth.session-expired');
  await rejects(ops.getLoginUserInfo(second.accessToken), 'nop.err.auth.session-expired');
  assert.ok(
    (await ops.login({ principalId: 'alice', principalSecret: 'admin-reset-1' })).accessToken,
  );
});

void test('role grants drive scopes: admin role adds admin, base scopes otherwise', async (t) => {
  const { db, ops } = await setup(t);
  assert.deepEqual(scopesForRoles([]), [...BASE_SCOPES]);
  assert.deepEqual(scopesForRoles(['admin']), [...BASE_SCOPES, 'admin']);
  await db.insertUser(userRow());
  await ops.saveUserRole('u1', 'admin', ADMIN);
  const adminLogin: any = await ops.login({ principalId: 'alice', principalSecret: PASSWORD });
  assert.equal(adminLogin.scope, `${BASE_SCOPES.join(' ')} admin`);
  assert.deepEqual(adminLogin.userInfo.roleInfos, [
    { roleId: 'admin', roleName: 'admin', primary: true },
  ]);
  await rejects(
    ops.saveUserRole('u1', 'missing-role', ADMIN),
    'nop.err.kq.search.invalid-parameter',
  );
  await rejects(ops.saveUserRole('missing', 'admin', ADMIN), 'nop.err.kq.user-not-found');
  assert.equal(await ops.deleteUserRole('u1', 'admin', ADMIN), null);
  const readerLogin: any = await ops.login({ principalId: 'alice', principalSecret: PASSWORD });
  assert.equal(readerLogin.scope, BASE_SCOPES.join(' '));
});

void test('findPage sanitizes items and supports the QueryBean subset', async (t) => {
  const { db, ops } = await setup(t);
  await db.insertUser(userRow({ userId: 'u1', userName: 'alice', openId: 'o1' }));
  await db.insertUser(userRow({ userId: 'u2', userName: 'bob', openId: 'o2', status: 0 }));
  const page: any = await ops.findPage({ limit: 1, offset: 1, orderBy: 'userName asc' }, ADMIN);
  assert.equal(page.total, 2);
  assert.equal(page.limit, 1);
  assert.equal(page.offset, 1);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].userName, 'bob');
  assert.equal('password' in page.items[0], false);
  assert.equal('salt' in page.items[0], false);
});
