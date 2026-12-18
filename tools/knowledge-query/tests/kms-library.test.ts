// tests/kms-library.test.ts — NopKmsLibrary / NopKmsLibraryMember operations, YAML import
// and the pure library-access verdict (design: library-registry-and-access-design.md
// §NopKms Library Entities, §Library Access Resolution, §Registry Migration).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RegistryDb, type NopAuthUserRow } from '../src/registry-db.ts';
import { hashPassword } from '../src/password.ts';
import {
  BASE_SCOPES,
  KMS_ERRORS,
  RegistryOps,
  libraryAccessVerdict,
  type CallerContext,
} from '../src/registry-ops.ts';
import {
  recordLibraryApprovalWorkitem,
  type LibraryRecord,
  type LibraryRegistry,
} from '../src/library.ts';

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

function libraryRecord(id: string, overrides: Partial<LibraryRecord> = {}): LibraryRecord {
  return {
    id,
    name: `Library ${id}`,
    storage: { provider: 'filesystem', location: `/repo/${id}` },
    layout: 'analyzed-pipeline-v1',
    profile: 'default',
    access: { default: true },
    index: { path: `/repo/index-data/${id}/kb.sqlite` },
    ...overrides,
  };
}

function fixtureRegistry(): LibraryRegistry {
  return {
    version: 1,
    defaultLibrary: 'default',
    libraries: [
      libraryRecord('default'),
      libraryRecord('gated', {
        name: 'Gated',
        access: { default: 'deny', readers: ['alice'], departments: ['dept-1'] },
      }),
      libraryRecord('bool-false', { access: { default: false } }),
    ],
  };
}

function setup(t: TestContext, registry: LibraryRegistry | null = fixtureRegistry()) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kms-library-'));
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
    { now: () => clock, registry },
  );
  return {
    dir,
    db,
    ops,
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

void test('library save/get/update/delete round-trip creates the root directories', async (t) => {
  const { dir, ops } = setup(t);
  const root = path.join(dir, 'lib-root');
  const saved: any = await ops.saveKmsLibrary(
    { libraryId: 'lib-a', name: 'Lib A', rootPath: root },
    ADMIN,
  );
  assert.equal(saved.libraryId, 'lib-a');
  assert.equal(saved.corpusPath, path.join(root, 'corpus'));
  assert.equal(saved.indexPath, path.join(root, 'index', 'kb.sqlite'));
  assert.equal(saved.telemetryPath, path.join(root, 'telemetry'));
  assert.equal(saved.accessDefault, 'allow');
  assert.equal(saved.status, 1);
  assert.equal(saved.version, 0);
  assert.equal(saved.createdBy, 'admin');
  for (const p of [
    root,
    path.join(root, 'corpus'),
    path.join(root, 'index'),
    path.join(root, 'telemetry'),
  ])
    assert.ok(existsSync(p), `${p} created`);

  const got: any = await ops.getKmsLibrary('lib-a', ADMIN);
  assert.equal(got.name, 'Lib A');

  const updated: any = await ops.updateKmsLibrary(
    'lib-a',
    { name: 'Lib A2', accessDefault: 'require-approval' },
    ADMIN,
  );
  assert.equal(updated.name, 'Lib A2');
  assert.equal(updated.accessDefault, 'require-approval');
  assert.equal(updated.version, 1);
  assert.equal(updated.updatedBy, 'admin');

  // rootPath change re-derives the paths unless explicitly overridden.
  const moved: any = await ops.updateKmsLibrary(
    'lib-a',
    { rootPath: path.join(dir, 'moved') },
    ADMIN,
  );
  assert.equal(moved.corpusPath, path.join(dir, 'moved', 'corpus'));
  const pinned: any = await ops.updateKmsLibrary(
    'lib-a',
    { rootPath: path.join(dir, 'moved2'), corpusPath: path.join(dir, 'pinned-corpus') },
    ADMIN,
  );
  assert.equal(pinned.corpusPath, path.join(dir, 'pinned-corpus'));

  assert.equal(await ops.deleteKmsLibrary('lib-a', ADMIN), true);
  await rejects(ops.getKmsLibrary('lib-a', ADMIN), KMS_ERRORS.libraryNotFound, 'libraryId');
  await rejects(ops.deleteKmsLibrary('lib-a', ADMIN), KMS_ERRORS.libraryNotFound);
});

void test('library save/update validation: required fields, id rule, duplicates, status', async (t) => {
  const { dir, ops } = setup(t);
  const root = path.join(dir, 'root');
  await rejects(ops.saveKmsLibrary({ rootPath: root }, ADMIN), KMS_ERRORS.invalidParameter, 'name');
  await rejects(ops.saveKmsLibrary({ name: 'x' }, ADMIN), KMS_ERRORS.invalidParameter, 'rootPath');
  for (const bad of ['../evil', 'a/b', 'a\\b', ' a', 'a ', '.', '']) {
    await rejects(
      ops.saveKmsLibrary({ libraryId: bad, name: 'x', rootPath: root }, ADMIN),
      KMS_ERRORS.invalidParameter,
      'libraryId',
    );
  }
  await ops.saveKmsLibrary({ libraryId: 'lib-a', name: 'x', rootPath: root }, ADMIN);
  await rejects(
    ops.saveKmsLibrary({ libraryId: 'lib-a', name: 'y', rootPath: root }, ADMIN),
    KMS_ERRORS.invalidParameter,
    'libraryId',
  );
  await rejects(
    ops.saveKmsLibrary(
      { libraryId: 'lib-b', name: 'x', rootPath: root, accessDefault: 'sometimes' },
      ADMIN,
    ),
    KMS_ERRORS.invalidParameter,
    'accessDefault',
  );
  await rejects(
    ops.updateKmsLibrary('lib-a', { libraryId: 'lib-z' }, ADMIN),
    KMS_ERRORS.invalidParameter,
    'libraryId',
  );
  await rejects(
    ops.updateKmsLibrary('lib-a', { bogus: 1 }, ADMIN),
    KMS_ERRORS.invalidParameter,
    'bogus',
  );
  await rejects(ops.updateKmsLibrary('missing', { name: 'x' }, ADMIN), KMS_ERRORS.libraryNotFound);
  const disabled: any = await ops.updateKmsLibrary('lib-a', { status: 0 }, ADMIN);
  assert.equal(disabled.status, 0);
});

void test('findPage is admin-only and accepts only the whitelisted columns', async (t) => {
  const { dir, ops } = setup(t);
  const root = path.join(dir, 'root');
  await ops.saveKmsLibrary({ libraryId: 'b-lib', name: 'B', rootPath: root }, ADMIN);
  await ops.saveKmsLibrary({ libraryId: 'a-lib', name: 'A', rootPath: root }, ADMIN);
  const page: any = await ops.findKmsLibraryPage({ limit: 1, orderBy: 'libraryId desc' }, ADMIN);
  assert.equal(page.total, 2);
  assert.equal(page.items[0].libraryId, 'b-lib');
  await rejects(
    ops.findKmsLibraryPage(
      { filter: { field: 'accessDefault', operator: '=', value: 'allow' } },
      ADMIN,
    ),
    KMS_ERRORS.invalidParameter,
  );
  await rejects(ops.findKmsLibraryPage({}, READER), 'nop.err.auth.no-permission');
});

void test('member save upserts and validates the referenced library and user', async (t) => {
  const { db, dir, ops } = setup(t);
  await db.insertUser(userRow());
  const root = path.join(dir, 'root');
  await ops.saveKmsLibrary({ libraryId: 'lib-a', name: 'A', rootPath: root }, ADMIN);

  const first: any = await ops.saveKmsLibraryMember('lib-a', 'u1', 'require-approval', ADMIN);
  assert.equal(first.accessLevel, 'require-approval');
  const second: any = await ops.saveKmsLibraryMember('lib-a', 'u1', 'deny', ADMIN);
  assert.equal(second.accessLevel, 'deny');
  assert.equal(second.createTime, first.createTime, 'createTime survives the upsert');
  assert.equal(
    (await db.findLibraryPage({ filter: { field: 'libraryId', operator: '=', value: 'lib-a' } }))
      .total,
    1,
  );

  await rejects(
    ops.saveKmsLibraryMember('lib-a', 'u1', 'sometimes', ADMIN),
    KMS_ERRORS.invalidParameter,
    'accessLevel',
  );
  await rejects(
    ops.saveKmsLibraryMember('missing', 'u1', 'allow', ADMIN),
    KMS_ERRORS.libraryNotFound,
  );
  await rejects(
    ops.saveKmsLibraryMember('lib-a', 'missing', 'allow', ADMIN),
    KMS_ERRORS.userNotFound,
  );
  await db.insertUser(userRow({ userId: 'u2', userName: 'bob', openId: 'open-2', status: 0 }));
  await rejects(
    ops.saveKmsLibraryMember('lib-a', 'u2', 'allow', ADMIN),
    KMS_ERRORS.invalidParameter,
    'userId',
  );
  await ops.updateKmsLibrary('lib-a', { status: 0 }, ADMIN);
  await rejects(
    ops.saveKmsLibraryMember('lib-a', 'u1', 'allow', ADMIN),
    KMS_ERRORS.invalidParameter,
    'libraryId',
  );
  assert.equal(await ops.deleteKmsLibraryMember('lib-a', 'u1', ADMIN), true);
  assert.equal(await ops.deleteKmsLibraryMember('lib-a', 'u1', ADMIN), false);
});

void test('importFromYaml is idempotent, never deletes, normalizes booleans, reports unmigrated', async (t) => {
  const { db, ops } = setup(t);
  await db.insertUser(userRow());
  const first: any = await ops.importLibraries(ADMIN);
  assert.equal(first.imported, 3);
  assert.equal(first.skipped, 0);
  assert.ok(first.warnings.some((w: string) => w.includes("department 'dept-1'")));
  assert.equal((await db.getLibrary('default'))?.accessDefault, 'allow');
  assert.equal((await db.getLibrary('bool-false'))?.accessDefault, 'deny');
  assert.equal((await db.getLibrary('gated'))?.accessDefault, 'deny');
  assert.equal((await db.getLibrary('default'))?.corpusPath, '/repo/default');
  assert.equal((await db.getLibrary('default'))?.rootPath, '/repo');
  assert.equal((await db.getLibrary('default'))?.telemetryPath, '/repo/telemetry');
  // reader alice exists -> member allow row; departments have no user-level equivalent
  assert.equal((await db.getLibraryMember('gated', 'u1'))?.accessLevel, 'allow');
  assert.ok(!existsSync('/repo/default/corpus'), 'import never creates library roots');

  const second: any = await ops.importLibraries(ADMIN);
  assert.equal(second.imported, 0);
  assert.equal(second.skipped, 3);
  assert.equal(second.warnings.length, first.warnings.length);

  // Import never deletes and never re-enables a disabled library.
  const now = Date.now();
  await db.insertLibrary({
    libraryId: 'operator-only',
    name: 'Operator',
    rootPath: '/data/operator',
    corpusPath: '/data/operator/corpus',
    indexPath: '/data/operator/index/kb.sqlite',
    telemetryPath: '/data/operator/telemetry',
    profile: 'default',
    accessDefault: 'allow',
    status: 1,
    version: 0,
    createdBy: 'system',
    createTime: now,
    updatedBy: 'system',
    updateTime: now,
  });
  await ops.updateKmsLibrary('default', { status: 0 }, ADMIN);
  const third: any = await ops.importLibraries(ADMIN);
  assert.equal(third.imported, 0);
  assert.ok(await db.getLibrary('operator-only'));
  assert.equal((await db.getLibrary('default'))?.status, 0, 'operator disable survives import');
  await rejects(ops.importLibraries(READER), 'nop.err.auth.no-permission');
});

void test('import validates library ids defensively', async (t) => {
  const bad: LibraryRegistry = {
    version: 1,
    defaultLibrary: 'default',
    libraries: [libraryRecord('default'), libraryRecord('../escape')],
  };
  const { ops } = setup(t, bad);
  await rejects(ops.importLibraries(ADMIN), KMS_ERRORS.invalidParameter, 'libraryId');
});

void test('libraryAccessVerdict matrix: member, YAML, default, admin and disabled precedence', async (t) => {
  const { db, dir, ops } = setup(t);
  await db.insertUser(userRow());
  await ops.saveKmsLibrary(
    { libraryId: 'open', name: 'Open', rootPath: path.join(dir, 'open') },
    ADMIN,
  );
  await ops.saveKmsLibrary(
    {
      libraryId: 'closed',
      name: 'Closed',
      rootPath: path.join(dir, 'closed'),
      accessDefault: 'deny',
    },
    ADMIN,
  );
  await ops.saveKmsLibrary(
    {
      libraryId: 'approval',
      name: 'Approval',
      rootPath: path.join(dir, 'approval'),
      accessDefault: 'require-approval',
    },
    ADMIN,
  );
  await ops.saveKmsLibraryMember('closed', 'u1', 'allow', ADMIN);
  await ops.saveKmsLibraryMember('open', 'u1', 'deny', ADMIN);
  const open = await db.getLibrary('open');
  const closed = await db.getLibrary('closed');
  const approval = await db.getLibrary('approval');

  assert.equal(
    libraryAccessVerdict({
      libraryId: 'open',
      libraryRow: open,
      memberRow: await db.getLibraryMember('open', 'u1'),
      userId: 'u1',
    }),
    'deny',
    'member row overrides the default',
  );
  assert.equal(
    libraryAccessVerdict({
      libraryId: 'closed',
      libraryRow: closed,
      memberRow: await db.getLibraryMember('closed', 'u1'),
      userId: 'u1',
    }),
    'allow',
  );
  assert.equal(libraryAccessVerdict({ libraryId: 'closed', libraryRow: closed }), 'deny');
  assert.equal(
    libraryAccessVerdict({ libraryId: 'approval', libraryRow: approval }),
    'require-approval',
  );
  assert.equal(
    libraryAccessVerdict({ libraryId: 'closed', libraryRow: closed, scopes: ['admin'] }),
    'allow',
    'admin override when enabled',
  );
  // YAML readers/departments still allow a DB-backed library without a member row.
  assert.equal(
    libraryAccessVerdict({
      libraryId: 'closed',
      libraryRow: closed,
      userName: 'alice',
      yamlEntry: { access: { default: 'deny', readers: ['alice'] } },
    }),
    'allow',
  );
  assert.equal(
    libraryAccessVerdict({
      libraryId: 'closed',
      libraryRow: closed,
      deptIds: ['dept-1'],
      yamlEntry: { access: { default: 'deny', departments: ['dept-1'] } },
    }),
    'allow',
  );
  // status=0 denies before any admin allow (owner doc §Library Access Resolution).
  const disabled = (await ops.updateKmsLibrary('closed', { status: 0 }, ADMIN)) as any;
  assert.equal(
    libraryAccessVerdict({ libraryId: 'closed', libraryRow: disabled, scopes: ['admin'] }),
    'deny',
  );
  // No row -> the YAML policy exactly as today.
  assert.equal(
    libraryAccessVerdict({ libraryId: 'yaml-open', yamlEntry: { access: { default: true } } }),
    'allow',
  );
  assert.equal(
    libraryAccessVerdict({
      libraryId: 'yaml-gated',
      yamlEntry: { access: { default: 'require-approval' } },
    }),
    'require-approval',
  );
  assert.equal(
    libraryAccessVerdict({
      libraryId: 'yaml-gated',
      userName: 'alice',
      yamlEntry: { access: { default: 'deny', readers: ['alice'] } },
    }),
    'allow',
  );
  assert.equal(libraryAccessVerdict({ libraryId: 'unknown' }), 'deny');
});

void test('recordLibraryApprovalWorkitem writes one stable-key YAML workitem', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kms-approval-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const identity = { user: 'alice' };
  const first = recordLibraryApprovalWorkitem(
    'db-only',
    dir,
    'KnowledgeQueryApi__search',
    identity,
  );
  const second = recordLibraryApprovalWorkitem(
    'db-only',
    dir,
    'KnowledgeQueryApi__search',
    identity,
  );
  assert.ok(first);
  assert.equal(first, second, 'retries keep one key');
  const file = path.join(dir, 'workitems', `${first}.yaml`);
  assert.ok(existsSync(file));
  assert.match(readFileSync(file, 'utf8'), /reason: require-approval/);
  const other = recordLibraryApprovalWorkitem('db-only', dir, 'KnowledgeQueryApi__search', {
    user: 'bob',
  });
  assert.notEqual(other, first, 'the key includes the caller');
  assert.equal(recordLibraryApprovalWorkitem('', dir, 'op', identity), null);
});
