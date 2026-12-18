// tests/kms-token.test.ts — NopKmsApiToken mint/page/revoke and machine-token
// resolution for the /r/ gate (design: library-registry-and-access-design.md
// §NopKms Library Entities).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hashToken, RegistryDb, type NopAuthUserRow } from '../src/registry-db.ts';
import { hashPassword } from '../src/password.ts';
import {
  BASE_SCOPES,
  KMS_ERRORS,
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
    deptId: 'dept-1',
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
  const dir = mkdtempSync(path.join(tmpdir(), 'kms-token-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const db = new RegistryDb(path.join(dir, 'registry.sqlite'));
  t.after(() => {
    db.close();
  });
  let clock = 1_700_000_000_000;
  const ops = new RegistryOps(db, {}, { now: () => clock });
  return {
    db,
    ops,
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const rejects = (promise: Promise<unknown>, code: string, param?: string) =>
  assert.rejects(promise, (e: any) => {
    assert.equal(e.code, code);
    if (param !== undefined) assert.equal(e.detail?.param, param);
    return true;
  });

void test('mint returns the plaintext once and stores only the hash', async (t) => {
  const { db, ops } = setup(t);
  await db.insertUser(userRow());
  const minted: any = await ops.mintKmsApiToken('ci', 'u1', ['admin'], null, ADMIN);
  assert.match(minted.token, /^[A-Za-z0-9_-]{40,}$/);
  assert.ok(minted.apiToken.tokenId);
  assert.equal(minted.apiToken.userId, 'u1');
  assert.equal(minted.apiToken.label, 'ci');
  assert.deepEqual(minted.apiToken.roleIds, ['admin']);
  assert.equal(minted.apiToken.expireAt, null);
  assert.equal(minted.apiToken.revokedAt, null);
  assert.equal(minted.apiToken.lastAccessTime, null);
  assert.equal('tokenHash' in minted.apiToken, false, 'tokenHash never projected');

  const stored = await db.getApiToken(minted.apiToken.tokenId);
  assert.ok(stored);
  assert.equal(stored.tokenHash, hashToken(minted.token));
  assert.notEqual(stored.tokenHash, minted.token);
  const dump = JSON.stringify(db.handle.prepare('SELECT * FROM nop_kms_api_token').all());
  assert.ok(!dump.includes(minted.token), 'plaintext never persisted');

  const userless: any = await ops.mintKmsApiToken('system', null, [], undefined, ADMIN);
  assert.equal(userless.apiToken.userId, null);
  assert.deepEqual(userless.apiToken.roleIds, []);
});

void test('mint validates label, user, roles and expireAt', async (t) => {
  const { db, ops } = setup(t);
  await db.insertUser(userRow());
  await db.insertUser(userRow({ userId: 'u2', userName: 'bob', openId: 'open-2', status: 0 }));
  await rejects(
    ops.mintKmsApiToken('', 'u1', [], null, ADMIN),
    KMS_ERRORS.invalidParameter,
    'label',
  );
  await rejects(ops.mintKmsApiToken('x', 'missing', [], null, ADMIN), KMS_ERRORS.userNotFound);
  await rejects(
    ops.mintKmsApiToken('x', 'u2', [], null, ADMIN),
    KMS_ERRORS.invalidParameter,
    'userId',
  );
  await rejects(
    ops.mintKmsApiToken('x', null, 'admin', null, ADMIN),
    KMS_ERRORS.invalidParameter,
    'roleIds',
  );
  await rejects(
    ops.mintKmsApiToken('x', null, [1], null, ADMIN),
    KMS_ERRORS.invalidParameter,
    'roleIds',
  );
  await rejects(
    ops.mintKmsApiToken('x', null, ['missing-role'], null, ADMIN),
    KMS_ERRORS.invalidParameter,
    'roleIds',
  );
  await rejects(
    ops.mintKmsApiToken('x', null, [], 'soon', ADMIN),
    KMS_ERRORS.invalidParameter,
    'expireAt',
  );
  await rejects(
    ops.mintKmsApiToken('x', null, [], 0, ADMIN),
    KMS_ERRORS.invalidParameter,
    'expireAt',
  );
  await rejects(ops.mintKmsApiToken('x', null, [], null, READER), 'nop.err.auth.no-permission');
  const expiring: any = await ops.mintKmsApiToken('x', null, [], 1_800_000_000_000, ADMIN);
  assert.equal(expiring.apiToken.expireAt, 1_800_000_000_000);
});

void test('findPage is admin-only and only whitelisted filter/orderBy columns', async (t) => {
  const { ops } = setup(t);
  await ops.mintKmsApiToken('one', null, [], null, ADMIN);
  await ops.mintKmsApiToken('two', null, ['admin'], null, ADMIN);
  const page: any = await ops.findKmsApiTokenPage({ limit: 10, orderBy: 'label desc' }, ADMIN);
  assert.equal(page.total, 2);
  assert.deepEqual(
    page.items.map((i: any) => i.label),
    ['two', 'one'],
  );
  for (const item of page.items) assert.equal('tokenHash' in item, false);
  const filtered: any = await ops.findKmsApiTokenPage(
    { filter: { field: 'label', operator: '=', value: 'two' } },
    ADMIN,
  );
  assert.equal(filtered.total, 1);
  await rejects(
    ops.findKmsApiTokenPage({ filter: { field: 'tokenHash', operator: '=', value: 'x' } }, ADMIN),
    KMS_ERRORS.invalidParameter,
  );
  await rejects(
    ops.findKmsApiTokenPage({ orderBy: 'lastAccessTime desc' }, ADMIN),
    KMS_ERRORS.invalidParameter,
  );
  await rejects(ops.findKmsApiTokenPage({}, READER), 'nop.err.auth.no-permission');
});

void test('revoke is idempotent and stops resolution; expiry stops it too', async (t) => {
  const { ops, now, advance } = setup(t);
  const minted: any = await ops.mintKmsApiToken('ci', null, [], null, ADMIN);
  assert.equal((await ops.resolveApiToken(minted.token))?.tokenId, minted.apiToken.tokenId);
  assert.equal(await ops.revokeKmsApiToken(minted.apiToken.tokenId, ADMIN), true);
  assert.equal(await ops.resolveApiToken(minted.token), null);
  assert.equal(await ops.revokeKmsApiToken(minted.apiToken.tokenId, ADMIN), true);
  assert.equal(await ops.revokeKmsApiToken('missing', ADMIN), false);
  await rejects(ops.revokeKmsApiToken('', ADMIN), KMS_ERRORS.invalidParameter, 'tokenId');

  const expiring: any = await ops.mintKmsApiToken('short', null, [], now() + 1000, ADMIN);
  assert.ok(await ops.resolveApiToken(expiring.token));
  advance(1001);
  assert.equal(await ops.resolveApiToken(expiring.token), null);
});

void test('resolveApiToken maps identity and enforces the owner account state', async (t) => {
  const { db, ops, now } = setup(t);
  await db.insertUser(userRow());
  const owned: any = await ops.mintKmsApiToken('owned', 'u1', ['admin'], null, ADMIN);
  const resolved = await ops.resolveApiToken(owned.token);
  assert.ok(resolved);
  assert.equal(resolved.userId, 'u1');
  assert.equal(resolved.userName, 'alice');
  assert.equal(resolved.deptId, 'dept-1');
  assert.deepEqual(resolved.roleIds, ['admin']);
  assert.deepEqual(scopesForRoles(resolved.roleIds), [...BASE_SCOPES, 'admin']);
  assert.equal((await db.getApiToken(owned.apiToken.tokenId))?.lastAccessTime, now());

  const userless: any = await ops.mintKmsApiToken('system', null, [], null, ADMIN);
  const systemResolved = await ops.resolveApiToken(userless.token);
  assert.ok(systemResolved);
  assert.equal(systemResolved.tokenId, userless.apiToken.tokenId);
  assert.equal(systemResolved.userId, null);
  assert.equal(systemResolved.userName, null);

  await db.updateUser('u1', { status: 0 });
  assert.equal(await ops.resolveApiToken(owned.token), null, 'disabled owner is rejected');
  await db.updateUser('u1', { status: 1, delFlag: 1 });
  assert.equal(await ops.resolveApiToken(owned.token), null, 'deleted owner is rejected');
  await db.updateUser('u1', { delFlag: 0, expireAt: 1 });
  assert.equal(await ops.resolveApiToken(owned.token), null, 'expired owner is rejected');
  await db.updateUser('u1', { expireAt: null });

  assert.equal(await ops.resolveApiToken('not-a-token'), null);
  assert.equal(await ops.resolveApiToken(null), null);
});
