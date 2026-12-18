// src/registry-schema.ts — Drizzle sqlite-core schema for the accounts registry
// (design: docs/design/library-registry-and-access-design.md §Registry Database).
//
// Entity names, property names and physical table names mirror nop-auth
// (nop-auth.orm.xml): NopAuthUser/nop_auth_user, NopAuthRole/nop_auth_role,
// NopAuthUserRole/nop_auth_user_role, NopAuthDept/nop_auth_dept,
// NopAuthSession/nop_auth_session and NopAuthLoginAttempt/nop_auth_login_attempt.
// KMS-only entities keep the NopKms prefix and nop_kms_* physical tables:
// NopKmsLibrary/nop_kms_library, NopKmsLibraryMember/nop_kms_library_member and
// NopKmsApiToken/nop_kms_api_token (design §NopKms Library Entities).
// The DDL in registry-db.ts must mirror these definitions.

import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const nopAuthUser = sqliteTable(
  'nop_auth_user',
  {
    userId: text('user_id').primaryKey(),
    userName: text('user_name').notNull(),
    password: text('password').notNull(),
    // Kept only for schema compatibility: Nop's BCrypt encoder ignores it and
    // generateSalt() returns null, so it stays null here too.
    salt: text('salt'),
    nickName: text('nick_name').notNull(),
    deptId: text('dept_id'),
    tenantId: text('tenant_id').notNull().default('0'),
    openId: text('open_id').notNull(),
    userType: integer('user_type').notNull().default(0),
    gender: integer('gender').notNull().default(0),
    status: integer('status').notNull().default(1),
    email: text('email'),
    phone: text('phone'),
    expireAt: integer('expire_at'),
    pwdUpdateTime: integer('pwd_update_time'),
    delFlag: integer('del_flag').notNull().default(0),
    version: integer('version').notNull().default(0),
    createdBy: text('created_by').notNull().default('system'),
    createTime: integer('create_time').notNull(),
    updatedBy: text('updated_by').notNull().default('system'),
    updateTime: integer('update_time').notNull(),
  },
  (t) => [uniqueIndex('uk_nop_auth_user_name').on(t.userName)],
);

export const nopAuthRole = sqliteTable(
  'nop_auth_role',
  {
    roleId: text('role_id').primaryKey(),
    roleName: text('role_name').notNull(),
  },
  (t) => [uniqueIndex('uk_nop_auth_role_name').on(t.roleName)],
);

export const nopAuthUserRole = sqliteTable(
  'nop_auth_user_role',
  {
    userId: text('user_id').notNull(),
    roleId: text('role_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] })],
);

export const nopAuthDept = sqliteTable('nop_auth_dept', {
  deptId: text('dept_id').primaryKey(),
  deptName: text('dept_name').notNull(),
});

export const nopAuthSession = sqliteTable(
  'nop_auth_session',
  {
    sessionId: text('session_id').primaryKey(),
    userId: text('user_id').notNull(),
    userName: text('user_name').notNull(),
    tenantId: text('tenant_id').notNull().default('0'),
    loginAddr: text('login_addr'),
    loginDevice: text('login_device'),
    loginApp: text('login_app'),
    loginOs: text('login_os'),
    loginTime: integer('login_time').notNull(),
    loginType: integer('login_type').notNull(),
    logoutTime: integer('logout_time'),
    logoutType: integer('logout_type').notNull().default(0),
    logoutBy: text('logout_by'),
    lastAccessTime: integer('last_access_time'),
    // Tokens are stored hashed (SHA-256); the plaintext is returned once.
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    // {"nopKms":{"expireAt":<ms>,"refreshExpireAt":<ms>}}
    cacheData: text('cache_data'),
    remark: text('remark'),
    createdBy: text('created_by').notNull(),
    createTime: integer('create_time').notNull(),
  },
  (t) => [
    uniqueIndex('ix_nop_auth_session_access_token').on(t.accessToken),
    uniqueIndex('ix_nop_auth_session_refresh_token').on(t.refreshToken),
  ],
);

export const nopAuthLoginAttempt = sqliteTable(
  'nop_auth_login_attempt',
  {
    attemptKey: text('attempt_key').primaryKey(),
    expireAt: integer('expire_at'),
    failCount: integer('fail_count').notNull().default(0),
  },
  (t) => [index('ix_nop_auth_login_attempt_expire').on(t.expireAt)],
);

// ---- KMS-only entities (design §NopKms Library Entities) ----
// accessDefault/accessLevel validate allow|deny|require-approval in registry-ops.ts;
// library status is 1 enabled / 0 disabled (default 1).

export const nopKmsLibrary = sqliteTable('nop_kms_library', {
  libraryId: text('library_id').primaryKey(),
  name: text('name').notNull(),
  rootPath: text('root_path').notNull(),
  corpusPath: text('corpus_path').notNull(),
  indexPath: text('index_path').notNull(),
  telemetryPath: text('telemetry_path').notNull(),
  profile: text('profile').notNull().default('default'),
  accessDefault: text('access_default').notNull().default('allow'),
  status: integer('status').notNull().default(1),
  version: integer('version').notNull().default(0),
  createdBy: text('created_by').notNull().default('system'),
  createTime: integer('create_time').notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
  updateTime: integer('update_time').notNull(),
});

export const nopKmsLibraryMember = sqliteTable(
  'nop_kms_library_member',
  {
    libraryId: text('library_id').notNull(),
    userId: text('user_id').notNull(),
    accessLevel: text('access_level').notNull().default('allow'),
    createTime: integer('create_time').notNull(),
    updatedBy: text('updated_by').notNull().default('system'),
    updateTime: integer('update_time').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.libraryId, t.userId] }),
    index('ix_nop_kms_library_member_user').on(t.userId),
  ],
);

export const nopKmsApiToken = sqliteTable(
  'nop_kms_api_token',
  {
    tokenId: text('token_id').primaryKey(),
    userId: text('user_id'),
    // Plaintext is returned once by mint; only the SHA-256 hash is stored.
    tokenHash: text('token_hash').notNull(),
    label: text('label'),
    // JSON array of Nop role ids, mapped to scopes exactly like NopAuthUserRole.
    roleIds: text('role_ids'),
    expireAt: integer('expire_at'),
    revokedAt: integer('revoked_at'),
    createTime: integer('create_time').notNull(),
    lastAccessTime: integer('last_access_time'),
  },
  // The unique index is also the tokenHash lookup index.
  (t) => [uniqueIndex('uk_nop_kms_api_token_hash').on(t.tokenHash)],
);
