// tests/login-api.test.ts — LoginApi login/logout/refreshToken/getLoginUserInfo,
// NopAuthSession lifecycle and NopAuthLoginAttempt lockout
// (design: docs/design/library-registry-and-access-design.md).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hashToken, RegistryDb, type NopAuthUserRow } from '../src/registry-db.ts';
import { hashPassword } from '../src/password.ts';
import { LOGIN_ATTEMPT_WINDOW_MS, RegistryOps, sessionTtlSeconds } from '../src/registry-ops.ts';

const PASSWORD = 'password-123';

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

function setup(t: TestContext, { ttl = 3600 }: { ttl?: number } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kms-login-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const db = new RegistryDb(path.join(dir, 'registry.sqlite'));
  t.after(() => {
    db.close();
  });
  let clock = 1_700_000_000_000;
  const ops = new RegistryOps(db, { server: { 'session-ttl-seconds': ttl } }, { now: () => clock });
  return {
    db,
    ops,
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const login = (ops: RegistryOps, principalId: string, principalSecret: string, extra: any = {}) =>
  ops.login({ principalId, principalSecret, ...extra });

const rejects = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (e: any) => {
    assert.equal(e.code, code);
    return true;
  });

void test('login returns the Nop LoginResult shape with second units', async (t) => {
  const { db, ops } = await setup(t);
  await db.insertUser(userRow());
  const result: any = await login(ops, 'alice', PASSWORD, {
    deviceType: 'cli',
    deviceOs: 'darwin',
    appName: 'kq',
    locale: 'en-US',
    timeZone: 'UTC',
  });
  assert.equal(result.tokenType, 'bearer');
  assert.equal(result.expiresIn, 3600);
  assert.equal(result.refreshExpiresIn, 7200);
  assert.match(result.accessToken, /^[A-Za-z0-9_-]{40,}$/);
  assert.match(result.refreshToken, /^[A-Za-z0-9_-]{40,}$/);
  assert.notEqual(result.accessToken, result.refreshToken);
  assert.equal(result.scope, 'search deepsearch graph domain');
  assert.equal(result.sessionState, 'active');
  assert.deepEqual(
    Object.keys(result.userInfo).sort(),
    [
      'avatar',
      'deptId',
      'deptName',
      'homePath',
      'locale',
      'nickName',
      'openId',
      'roleInfos',
      'tenantId',
      'timeZone',
      'userId',
      'userName',
    ].sort(),
  );
  assert.equal(result.userInfo.userId, 'u1');
  assert.equal(result.userInfo.locale, 'en-US');

  // Tokens are stored hashed; device fields map onto the Nop session columns.
  const session = await db.findSessionByAccessToken(hashToken(result.accessToken));
  assert.ok(session);
  assert.notEqual(session.accessToken, result.accessToken);
  assert.equal(session.loginDevice, 'cli');
  assert.equal(session.loginOs, 'darwin');
  assert.equal(session.loginApp, 'kq');
  assert.match(String(session.cacheData), /"nopKms"/);
});

void test('login error codes: unknown user, bad password, locked, not-allowed', async (t) => {
  const { db, ops, advance } = await setup(t);
  await db.insertUser(userRow());
  await rejects(login(ops, 'nobody', PASSWORD), 'nop.err.auth.login-with-unknown-user');

  // Five failures lock the account; the window is fixed and does not slide.
  for (let i = 0; i < 4; i++)
    await rejects(login(ops, 'alice', 'wrong-password'), 'nop.err.auth.login-check-fail');
  await rejects(
    login(ops, 'alice', 'wrong-password'),
    'nop.err.auth.login-check-fail-too-many-times',
  );
  await rejects(login(ops, 'alice', PASSWORD), 'nop.err.auth.login-check-fail-too-many-times');
  advance(LOGIN_ATTEMPT_WINDOW_MS + 1);
  // Post-expiry: a fresh window starts from one, so a correct login succeeds.
  const ok = await login(ops, 'alice', PASSWORD);
  assert.ok(ok.accessToken);

  const unusable = [
    userRow({ userId: 'u-disabled', userName: 'disabled', openId: 'o2', status: 0 }),
    userRow({ userId: 'u-deleted', userName: 'deleted', openId: 'o3', delFlag: 1 }),
    userRow({ userId: 'u-expired', userName: 'expired', openId: 'o4', expireAt: 1 }),
  ];
  for (const row of unusable) {
    await db.insertUser(row);
    await rejects(login(ops, row.userName, PASSWORD), 'nop.err.auth.user-not-allow-login');
  }
  await rejects(
    login(ops, 'alice', PASSWORD, { loginType: 5 }),
    'nop.err.auth.invalid-login-request',
  );
  await rejects(login(ops, '', PASSWORD), 'nop.err.auth.invalid-login-request');
});

void test('sessions expire by cacheData and refresh rotates both tokens', async (t) => {
  const { db, ops, advance } = await setup(t, { ttl: 60 });
  await db.insertUser(userRow());
  const first: any = await login(ops, 'alice', PASSWORD);
  advance(61_000);
  await rejects(ops.getLoginUserInfo(first.accessToken), 'nop.err.auth.session-expired');
  // The refresh token lives twice as long, so it still works after the access token died.
  const second: any = await ops.refreshToken(first.refreshToken);
  assert.notEqual(second.accessToken, first.accessToken);
  assert.notEqual(second.refreshToken, first.refreshToken);
  await rejects(ops.refreshToken(first.refreshToken), 'nop.err.auth.session-expired');
  await rejects(ops.getLoginUserInfo(first.accessToken), 'nop.err.auth.session-expired');
  const info: any = await ops.getLoginUserInfo(second.accessToken);
  assert.equal(info.userName, 'alice');
  assert.equal('password' in info, false);
  assert.equal('salt' in info, false);
});

void test('logout marks the Nop session row and invalidates the access token', async (t) => {
  const { db, ops, now } = await setup(t);
  await db.insertUser(userRow());
  const result: any = await login(ops, 'alice', PASSWORD);
  assert.equal(await ops.logout(result.accessToken), null);
  await rejects(ops.getLoginUserInfo(result.accessToken), 'nop.err.auth.session-expired');
  const session = await db.findSessionByAccessToken(hashToken(result.accessToken));
  assert.ok(session);
  assert.equal(session.logoutTime, now());
  assert.equal(session.logoutType, 1);
  // Logout is idempotent and an unknown token is a session failure.
  assert.equal(await ops.logout(result.accessToken), null);
  await rejects(ops.logout('nope'), 'nop.err.auth.session-expired');
});

void test('session-ttl-seconds defaults to 43200 and must be positive', () => {
  assert.equal(sessionTtlSeconds({ server: {} }), 43_200);
  assert.equal(sessionTtlSeconds({ server: { 'session-ttl-seconds': 60 } }), 60);
  assert.throws(
    () => sessionTtlSeconds({ server: { 'session-ttl-seconds': 0 } }),
    (e: any) => e.code === 'nop.err.kq.search.invalid-parameter',
  );
});

void test('stored rows and returned beans never carry plaintext credentials', async (t) => {
  const { db, ops } = await setup(t);
  await db.insertUser(userRow());
  const result: any = await login(ops, 'alice', PASSWORD);

  const userDump = JSON.stringify(db.handle.prepare('SELECT * FROM nop_auth_user').all());
  assert.ok(!userDump.includes(PASSWORD), 'plaintext password never persisted');
  assert.match(userDump, /\$2a\$/);
  const sessionDump = JSON.stringify(db.handle.prepare('SELECT * FROM nop_auth_session').all());
  assert.ok(!sessionDump.includes(result.accessToken), 'access token stored hashed only');
  assert.ok(!sessionDump.includes(result.refreshToken), 'refresh token stored hashed only');

  const info: any = await ops.getLoginUserInfo(result.accessToken);
  const infoText = JSON.stringify(info);
  assert.ok(!infoText.includes(PASSWORD));
  assert.ok(!infoText.includes('$2a$'));
  assert.ok(!/"(password|salt)"/.test(infoText));
});
