// src/registry-db.ts — SQLite-backed accounts registry mirroring nop-auth.
// (design: docs/design/library-registry-and-access-design.md §Registry Database)
//
// Storage is the built-in node:sqlite DatabaseSync; standard CRUD goes through
// Drizzle's sqlite-proxy dialect over that single connection (no native addon), while
// the atomic/windowed login-attempt upsert and the dynamic QueryBean-subset paging use
// prepared SQL on the same handle. Session tokens are stored as SHA-256 hashes only:
// the plaintext is returned once by LoginApi__login. Entity/column names, physical
// table names and error codes mirror nop-auth so a Java server can open the same file.

import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { and, eq, gt, isNull, ne, or } from 'drizzle-orm';
import { textValue } from './config.ts';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import {
  nopAuthDept,
  nopAuthLoginAttempt,
  nopAuthRole,
  nopAuthSession,
  nopAuthUser,
  nopAuthUserRole,
  nopKmsApiToken,
  nopKmsLibrary,
  nopKmsLibraryMember,
} from './registry-schema.ts';

export type NopAuthUserRow = typeof nopAuthUser.$inferSelect;
export type NopAuthRoleRow = typeof nopAuthRole.$inferSelect;
export type NopAuthUserRoleRow = typeof nopAuthUserRole.$inferSelect;
export type NopAuthDeptRow = typeof nopAuthDept.$inferSelect;
export type NopAuthSessionRow = typeof nopAuthSession.$inferSelect;
export type NopAuthLoginAttemptRow = typeof nopAuthLoginAttempt.$inferSelect;
export type NopKmsLibraryRow = typeof nopKmsLibrary.$inferSelect;
export type NopKmsLibraryMemberRow = typeof nopKmsLibraryMember.$inferSelect;
export type NopKmsApiTokenRow = typeof nopKmsApiToken.$inferSelect;

/** A business failure carrying a nop error code; the /r/ boundary maps it to ApiResponse. */
export class RegistryError extends Error {
  readonly code: string;
  readonly detail?: Record<string, unknown>;

  constructor(code: string, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
    this.detail = detail;
  }
}

/** Nop's admin role id (NopAuthConstants.ROLE_ADMIN), seeded at migration. */
export const ADMIN_ROLE_ID = 'admin';

/** Legacy registry tables replaced by the NopAuth shape (design §Migration). */
const LEGACY_TABLES = ['projects', 'users', 'api_tokens', 'token_projects'] as const;

// Mirrors registry-schema.ts. Nop physical table/column names so a Java nop-auth
// server can operate on the same SQLite file.
const DDL = `
CREATE TABLE IF NOT EXISTS nop_auth_user (
  user_id TEXT PRIMARY KEY,
  user_name TEXT NOT NULL,
  password TEXT NOT NULL,
  salt TEXT,
  nick_name TEXT NOT NULL,
  dept_id TEXT,
  tenant_id TEXT NOT NULL DEFAULT '0',
  open_id TEXT NOT NULL,
  user_type INTEGER NOT NULL DEFAULT 0,
  gender INTEGER NOT NULL DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 1,
  email TEXT,
  phone TEXT,
  expire_at INTEGER,
  pwd_update_time INTEGER,
  del_flag INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT 'system',
  create_time INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'system',
  update_time INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_nop_auth_user_name ON nop_auth_user (user_name);
CREATE TABLE IF NOT EXISTS nop_auth_role (
  role_id TEXT PRIMARY KEY,
  role_name TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_nop_auth_role_name ON nop_auth_role (role_name);
CREATE TABLE IF NOT EXISTS nop_auth_user_role (
  user_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  PRIMARY KEY (user_id, role_id)
);
CREATE TABLE IF NOT EXISTS nop_auth_dept (
  dept_id TEXT PRIMARY KEY,
  dept_name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS nop_auth_session (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT '0',
  login_addr TEXT,
  login_device TEXT,
  login_app TEXT,
  login_os TEXT,
  login_time INTEGER NOT NULL,
  login_type INTEGER NOT NULL,
  logout_time INTEGER,
  logout_type INTEGER NOT NULL DEFAULT 0,
  logout_by TEXT,
  last_access_time INTEGER,
  access_token TEXT,
  refresh_token TEXT,
  cache_data TEXT,
  remark TEXT,
  created_by TEXT NOT NULL,
  create_time INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_nop_auth_session_access_token ON nop_auth_session (access_token);
CREATE UNIQUE INDEX IF NOT EXISTS ix_nop_auth_session_refresh_token ON nop_auth_session (refresh_token);
CREATE TABLE IF NOT EXISTS nop_auth_login_attempt (
  attempt_key TEXT PRIMARY KEY,
  expire_at INTEGER,
  fail_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_nop_auth_login_attempt_expire ON nop_auth_login_attempt (expire_at);
CREATE TABLE IF NOT EXISTS nop_kms_library (
  library_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL,
  corpus_path TEXT NOT NULL,
  index_path TEXT NOT NULL,
  telemetry_path TEXT NOT NULL,
  profile TEXT NOT NULL DEFAULT 'default',
  access_default TEXT NOT NULL DEFAULT 'allow',
  status INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT 'system',
  create_time INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'system',
  update_time INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nop_kms_library_member (
  library_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  access_level TEXT NOT NULL DEFAULT 'allow',
  create_time INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'system',
  update_time INTEGER NOT NULL,
  PRIMARY KEY (library_id, user_id)
);
CREATE INDEX IF NOT EXISTS ix_nop_kms_library_member_user ON nop_kms_library_member (user_id);
CREATE TABLE IF NOT EXISTS nop_kms_api_token (
  token_id TEXT PRIMARY KEY,
  user_id TEXT,
  token_hash TEXT NOT NULL,
  label TEXT,
  role_ids TEXT,
  expire_at INTEGER,
  revoked_at INTEGER,
  create_time INTEGER NOT NULL,
  last_access_time INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_nop_kms_api_token_hash ON nop_kms_api_token (token_hash);
`;

export function hashToken(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

/** Nop-style 32-char hex id (StringHelper.generateUUID strips the dashes). */
export function generateNopId(): string {
  return randomUUID().replace(/-/g, '');
}

/** One sanitized NopAuthUser projection for every returning path (no password/salt). */
export function toUserBean(row: NopAuthUserRow): Record<string, unknown>;
export function toUserBean(row: NopAuthUserRow | null | undefined): Record<string, unknown> | null;
export function toUserBean(row: NopAuthUserRow | null | undefined): Record<string, unknown> | null {
  if (!row) return null;
  const { password: _password, salt: _salt, ...bean } = row;
  return bean;
}

export interface UserPageInput {
  limit?: unknown;
  offset?: unknown;
  filter?: unknown;
  orderBy?: unknown;
}

export interface UserPage {
  items: NopAuthUserRow[];
  total: number;
  offset: number;
  limit: number;
}

export type PageInput = UserPageInput;

export interface LibraryPage {
  items: NopKmsLibraryRow[];
  total: number;
  offset: number;
  limit: number;
}

export interface ApiTokenPage {
  items: NopKmsApiTokenRow[];
  total: number;
  offset: number;
  limit: number;
}

// QueryBean subset: whitelisted user columns only; every value is parameterized.
const USER_FILTER_COLUMNS: Record<string, string> = {
  userId: 'user_id',
  userName: 'user_name',
  nickName: 'nick_name',
  deptId: 'dept_id',
  tenantId: 'tenant_id',
  openId: 'open_id',
  userType: 'user_type',
  gender: 'gender',
  status: 'status',
  email: 'email',
  phone: 'phone',
  expireAt: 'expire_at',
  pwdUpdateTime: 'pwd_update_time',
  delFlag: 'del_flag',
  version: 'version',
  createdBy: 'created_by',
  createTime: 'create_time',
  updatedBy: 'updated_by',
  updateTime: 'update_time',
};

// QueryBean whitelists for the KMS entities (design §NopKms Library Entities):
// anything outside these maps is rejected, never interpolated.
const LIBRARY_FILTER_COLUMNS: Record<string, string> = {
  libraryId: 'library_id',
  name: 'name',
  status: 'status',
  createTime: 'create_time',
  updateTime: 'update_time',
};

const TOKEN_FILTER_COLUMNS: Record<string, string> = {
  tokenId: 'token_id',
  userId: 'user_id',
  label: 'label',
  expireAt: 'expire_at',
  revokedAt: 'revoked_at',
  createTime: 'create_time',
};

const FILTER_OPERATORS: Record<string, string> = {
  '=': '=',
  eq: '=',
  '!=': '<>',
  ne: '<>',
  '>': '>',
  gt: '>',
  '>=': '>=',
  ge: '>=',
  '<': '<',
  lt: '<',
  '<=': '<=',
  le: '<=',
  like: 'LIKE',
};

function invalidParameter(message: string, detail?: Record<string, unknown>): RegistryError {
  return new RegistryError('nop.err.kq.search.invalid-parameter', message, detail);
}

function compileFilter(
  raw: unknown,
  columns: Record<string, string> = USER_FILTER_COLUMNS,
): { where: string; params: unknown[] } {
  if (raw == null || raw === '') return { where: '1=1', params: [] };
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw invalidParameter('filter must be valid JSON');
    }
  }
  if (typeof raw !== 'object' || Array.isArray(raw))
    throw invalidParameter('filter must be a condition object');

  const compile = (cond: any): { where: string; params: unknown[] } => {
    if (!cond || typeof cond !== 'object' || Array.isArray(cond))
      throw invalidParameter('filter condition must be an object');
    const op = String(cond.operator ?? cond.op ?? 'eq');
    const combinator = op.toLowerCase();
    if (combinator === 'and' || combinator === 'or') {
      const children = Array.isArray(cond.conditions) ? cond.conditions : null;
      if (!children || !children.length)
        throw invalidParameter(`${combinator} requires a non-empty conditions array`);
      const parts = children.map(compile);
      return {
        where: `(${parts.map((p: { where: string }) => p.where).join(` ${combinator.toUpperCase()} `)})`,
        params: parts.flatMap((p: { params: unknown[] }) => p.params),
      };
    }
    const fieldName = String(cond.name ?? cond.field ?? '');
    const column = columns[fieldName];
    if (!column)
      throw invalidParameter(`unsupported filter field: ${fieldName || '(missing)'}`, {
        param: fieldName || 'field',
      });
    if (op === 'in') {
      const values = Array.isArray(cond.value) ? cond.value : [cond.value];
      if (!values.length) throw invalidParameter(`in filter on ${fieldName} needs values`);
      return {
        where: `${column} IN (${values.map(() => '?').join(',')})`,
        params: values,
      };
    }
    const sqlOp = FILTER_OPERATORS[op];
    if (!sqlOp) throw invalidParameter(`unsupported filter operator: ${op}`, { param: 'operator' });
    return { where: `${column} ${sqlOp} ?`, params: [cond.value ?? null] };
  };
  return compile(raw);
}

function compileOrderBy(
  raw: unknown,
  columns: Record<string, string> = USER_FILTER_COLUMNS,
  defaultOrder = 'user_name ASC, user_id ASC',
  tiebreak = 'user_id ASC',
): string {
  const items: Array<{ field: string; dir: 'ASC' | 'DESC' }> = [];
  const push = (entry: any) => {
    if (typeof entry === 'string') {
      for (const part of entry.split(',')) {
        const [field, dir = ''] = part.trim().split(/\s+/);
        if (field) items.push({ field, dir: /^desc$/i.test(dir) ? 'DESC' : 'ASC' });
      }
      return;
    }
    if (entry && typeof entry === 'object') {
      const field = String(entry.name ?? entry.field ?? '');
      const dir =
        entry.desc === true ||
        entry.asc === false ||
        /^desc$/i.test(String(entry.order ?? entry.dir ?? ''))
          ? 'DESC'
          : 'ASC';
      if (field) items.push({ field, dir });
    }
  };
  if (Array.isArray(raw)) raw.forEach(push);
  else if (raw != null && raw !== '') push(raw);
  if (!items.length) return defaultOrder;
  return (
    items
      .map(({ field, dir }) => {
        const column = columns[field];
        if (!column)
          throw invalidParameter(`unsupported orderBy field: ${field}`, { param: 'orderBy' });
        return `${column} ${dir}`;
      })
      .join(', ') + (tiebreak ? `, ${tiebreak}` : '')
  );
}

function positiveInt(raw: unknown, fallback: number, max: number, name: string): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > max)
    throw invalidParameter(`${name} must be an integer 0-${max}`, { param: name });
  return n;
}

export interface SessionTokenPatch {
  accessToken?: string | null;
  refreshToken?: string | null;
  cacheData?: string | null;
  lastAccessTime?: number | null;
}

export class RegistryDb {
  readonly file: string;
  readonly handle: DatabaseSync;
  readonly db: ReturnType<typeof drizzle>;

  constructor(file: string) {
    this.file = file;
    mkdirSync(path.dirname(file), { recursive: true });
    this.handle = new DatabaseSync(file);
    this.handle.exec('PRAGMA journal_mode = WAL;');
    // The old project/user/token registry is replaced by the NopAuth shape. Export it
    // first (the documented rollback is a JSON re-import), then create the Nop tables
    // and only then drop the legacy ones.
    const legacy = this.legacyTables();
    if (legacy.length) this.exportLegacyTables(legacy);
    this.handle.exec(DDL);
    this.seed();
    for (const table of legacy) this.handle.exec(`DROP TABLE "${table}"`);
    // sqlite-proxy returns rows as value arrays, exactly what Drizzle maps back to
    // typed objects. A missing `get` row is reported as null so Drizzle yields undefined.
    this.db = drizzle((sql, params, method) => {
      const stmt = this.handle.prepare(sql);
      stmt.setReturnArrays(true);
      const bound = params.map((p: unknown) => (p === undefined ? null : p)) as any[];
      if (method === 'run') {
        stmt.run(...bound);
        return Promise.resolve({ rows: [] });
      }
      if (method === 'get') {
        const row = stmt.get(...bound) as unknown[] | undefined;
        return Promise.resolve({ rows: (row ?? null) as any });
      }
      return Promise.resolve({ rows: stmt.all(...bound) as unknown as unknown[][] });
    });
  }

  private legacyTables(): string[] {
    const rows = this.handle
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${LEGACY_TABLES.map(() => '?').join(',')})`,
      )
      .all(...LEGACY_TABLES) as Array<{ name: string }>;
    return rows.map((r) => r.name);
  }

  private exportLegacyTables(tables: string[]): void {
    const snapshot: Record<string, unknown[]> = {};
    for (const table of tables) {
      snapshot[table] = this.handle.prepare(`SELECT * FROM "${table}"`).all();
    }
    writeFileSync(
      `${this.file}.pre-nop-backup.json`,
      `${JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), tables: snapshot }, null, 2)}\n`,
    );
  }

  private seed(): void {
    this.handle
      .prepare('INSERT OR IGNORE INTO nop_auth_role (role_id, role_name) VALUES (?, ?)')
      .run(ADMIN_ROLE_ID, ADMIN_ROLE_ID);
  }

  close(): void {
    this.handle.close();
  }

  // ---- NopAuthUser ----

  async getUser(userId: string): Promise<NopAuthUserRow | null> {
    return (
      (await this.db.select().from(nopAuthUser).where(eq(nopAuthUser.userId, userId)).get()) ?? null
    );
  }

  async getUserByUserName(userName: string): Promise<NopAuthUserRow | null> {
    return (
      (await this.db.select().from(nopAuthUser).where(eq(nopAuthUser.userName, userName)).get()) ??
      null
    );
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- Promise contract: the SQLite handle is synchronous, but callers rely on rejection (assert.rejects); a sync throw would escape the returned promise
  async findUserPage(input: UserPageInput = {}): Promise<UserPage> {
    const limit = positiveInt(input.limit, 10, 500, 'limit');
    const offset = positiveInt(input.offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
    const { where, params } = compileFilter(input.filter);
    const total = (
      this.handle
        .prepare(`SELECT count(*) AS n FROM nop_auth_user WHERE del_flag = 0 AND ${where}`)
        .get(...(params as any[])) as { n: number }
    ).n;
    const rows = this.handle
      .prepare(
        `SELECT * FROM nop_auth_user WHERE del_flag = 0 AND ${where} ORDER BY ${compileOrderBy(input.orderBy)} LIMIT ? OFFSET ?`,
      )
      .all(...(params as any[]), limit, offset) as any[];
    return { items: rows.map(userFromSqlite), total, offset, limit };
  }

  async insertUser(row: NopAuthUserRow): Promise<NopAuthUserRow> {
    try {
      await this.db.insert(nopAuthUser).values(row);
    } catch (e) {
      throw mapUserConstraint(e, row.userName);
    }
    return row;
  }

  async updateUser(userId: string, patch: Partial<NopAuthUserRow>): Promise<boolean> {
    if (!(await this.getUser(userId))) return false;
    try {
      await this.db.update(nopAuthUser).set(patch).where(eq(nopAuthUser.userId, userId));
    } catch (e) {
      throw mapUserConstraint(e, patch.userName ?? '');
    }
    return true;
  }

  async deleteUser(userId: string, now = Date.now()): Promise<boolean> {
    if (!(await this.getUser(userId))) return false;
    await this.db
      .update(nopAuthUser)
      .set({ delFlag: 1, updatedBy: 'system', updateTime: now })
      .where(eq(nopAuthUser.userId, userId));
    return true;
  }

  // ---- NopAuthRole / NopAuthUserRole / NopAuthDept ----

  async getRole(roleId: string): Promise<NopAuthRoleRow | null> {
    return (
      (await this.db.select().from(nopAuthRole).where(eq(nopAuthRole.roleId, roleId)).get()) ?? null
    );
  }

  async listRolesForUser(userId: string): Promise<Array<{ roleId: string; roleName: string }>> {
    return this.db
      .select({ roleId: nopAuthRole.roleId, roleName: nopAuthRole.roleName })
      .from(nopAuthUserRole)
      .innerJoin(nopAuthRole, eq(nopAuthRole.roleId, nopAuthUserRole.roleId))
      .where(eq(nopAuthUserRole.userId, userId))
      .orderBy(nopAuthRole.roleId)
      .all();
  }

  async listRoleIdsForUser(userId: string): Promise<string[]> {
    return (await this.listRolesForUser(userId)).map((r) => r.roleId);
  }

  async saveUserRole(userId: string, roleId: string): Promise<NopAuthUserRoleRow> {
    await this.db.insert(nopAuthUserRole).values({ userId, roleId }).onConflictDoNothing();
    return { userId, roleId };
  }

  async deleteUserRole(userId: string, roleId: string): Promise<boolean> {
    const existing = await this.db
      .select()
      .from(nopAuthUserRole)
      .where(and(eq(nopAuthUserRole.userId, userId), eq(nopAuthUserRole.roleId, roleId)))
      .get();
    if (!existing) return false;
    await this.db
      .delete(nopAuthUserRole)
      .where(and(eq(nopAuthUserRole.userId, userId), eq(nopAuthUserRole.roleId, roleId)));
    return true;
  }

  async getDept(deptId: string): Promise<NopAuthDeptRow | null> {
    return (
      (await this.db.select().from(nopAuthDept).where(eq(nopAuthDept.deptId, deptId)).get()) ?? null
    );
  }

  // ---- NopAuthSession ----

  async insertSession(row: NopAuthSessionRow): Promise<NopAuthSessionRow> {
    await this.db.insert(nopAuthSession).values(row);
    return row;
  }

  async getSession(sessionId: string): Promise<NopAuthSessionRow | null> {
    return (
      (await this.db
        .select()
        .from(nopAuthSession)
        .where(eq(nopAuthSession.sessionId, sessionId))
        .get()) ?? null
    );
  }

  async findSessionByAccessToken(tokenHash: string): Promise<NopAuthSessionRow | null> {
    return (
      (await this.db
        .select()
        .from(nopAuthSession)
        .where(eq(nopAuthSession.accessToken, tokenHash))
        .get()) ?? null
    );
  }

  async findSessionByRefreshToken(tokenHash: string): Promise<NopAuthSessionRow | null> {
    return (
      (await this.db
        .select()
        .from(nopAuthSession)
        .where(eq(nopAuthSession.refreshToken, tokenHash))
        .get()) ?? null
    );
  }

  async updateSession(sessionId: string, patch: SessionTokenPatch): Promise<void> {
    await this.db.update(nopAuthSession).set(patch).where(eq(nopAuthSession.sessionId, sessionId));
  }

  async markSessionLogout(
    sessionId: string,
    input: { logoutTime: number; logoutType: number; logoutBy: string },
  ): Promise<void> {
    await this.db.update(nopAuthSession).set(input).where(eq(nopAuthSession.sessionId, sessionId));
  }

  /** Nop logout marking: rows are retained as session logs. Returns the affected count. */
  async markUserSessionsLogout(
    userId: string,
    input: {
      logoutTime: number;
      logoutType: number;
      logoutBy: string;
      exceptSessionId?: string | null;
    },
  ): Promise<number> {
    const condition = and(
      eq(nopAuthSession.userId, userId),
      isNull(nopAuthSession.logoutTime),
      input.exceptSessionId ? ne(nopAuthSession.sessionId, input.exceptSessionId) : undefined,
    );
    const open = await this.db
      .select({ sessionId: nopAuthSession.sessionId })
      .from(nopAuthSession)
      .where(condition)
      .all();
    if (!open.length) return 0;
    await this.db
      .update(nopAuthSession)
      .set({ logoutTime: input.logoutTime, logoutType: input.logoutType, logoutBy: input.logoutBy })
      .where(condition);
    return open.length;
  }

  // ---- NopAuthLoginAttempt ----

  /**
   * Nop's fixed-window counter in ONE atomic upsert: expired window restarts at 1 with a
   * fresh expireAt; otherwise the count increments and expireAt is kept.
   */
  // eslint-disable-next-line @typescript-eslint/require-await -- Promise contract: the SQLite handle is synchronous, but callers rely on rejection (assert.rejects); a sync throw would escape the returned promise
  async recordLoginFailure(attemptKey: string, now: number, windowMs: number): Promise<number> {
    const freshExpireAt = now + windowMs;
    const row = this.handle
      .prepare(
        `INSERT INTO nop_auth_login_attempt (attempt_key, expire_at, fail_count)
         VALUES (?, ?, 1)
         ON CONFLICT(attempt_key) DO UPDATE SET
           fail_count = CASE WHEN nop_auth_login_attempt.expire_at IS NULL
               OR nop_auth_login_attempt.expire_at <= ? THEN 1
             ELSE nop_auth_login_attempt.fail_count + 1 END,
           expire_at = CASE WHEN nop_auth_login_attempt.expire_at IS NULL
               OR nop_auth_login_attempt.expire_at <= ? THEN ?
             ELSE nop_auth_login_attempt.expire_at END
         RETURNING fail_count`,
      )
      .get(attemptKey, freshExpireAt, now, now, freshExpireAt) as
      { fail_count: number } | undefined;
    return row?.fail_count ?? 1;
  }

  async getLoginAttempt(attemptKey: string): Promise<NopAuthLoginAttemptRow | null> {
    return (
      (await this.db
        .select()
        .from(nopAuthLoginAttempt)
        .where(eq(nopAuthLoginAttempt.attemptKey, attemptKey))
        .get()) ?? null
    );
  }

  async clearLoginAttempt(attemptKey: string): Promise<void> {
    await this.db.delete(nopAuthLoginAttempt).where(eq(nopAuthLoginAttempt.attemptKey, attemptKey));
  }

  // ---- NopKmsLibrary / NopKmsLibraryMember / NopKmsApiToken ----
  // (design §NopKms Library Entities). accessDefault/accessLevel are validated in
  // registry-ops.ts; these methods own rows, paging whitelists and lookups.

  async getLibrary(libraryId: string): Promise<NopKmsLibraryRow | null> {
    return (
      (await this.db
        .select()
        .from(nopKmsLibrary)
        .where(eq(nopKmsLibrary.libraryId, libraryId))
        .get()) ?? null
    );
  }

  /** Synchronous row lookup for the visibility path (isVisible/libFor are synchronous).
   *  Prepared SQL on the existing handle follows the lockout-upsert precedent. */
  getLibrarySync(libraryId: string): NopKmsLibraryRow | null {
    const row = this.handle
      .prepare('SELECT * FROM nop_kms_library WHERE library_id = ?')
      .get(libraryId) as Record<string, unknown> | undefined;
    return row ? libraryFromSqlite(row) : null;
  }

  getMemberSync(libraryId: string, userId: string): NopKmsLibraryMemberRow | null {
    if (!userId) return null;
    const row = this.handle
      .prepare('SELECT * FROM nop_kms_library_member WHERE library_id = ? AND user_id = ?')
      .get(libraryId, userId) as Record<string, unknown> | undefined;
    return row ? memberFromSqlite(row) : null;
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- Promise contract: the SQLite handle is synchronous, but callers rely on rejection (assert.rejects); a sync throw would escape the returned promise
  async findLibraryPage(input: PageInput = {}): Promise<LibraryPage> {
    const limit = positiveInt(input.limit, 10, 500, 'limit');
    const offset = positiveInt(input.offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
    const { where, params } = compileFilter(input.filter, LIBRARY_FILTER_COLUMNS);
    const total = (
      this.handle
        .prepare(`SELECT count(*) AS n FROM nop_kms_library WHERE ${where}`)
        .get(...(params as any[])) as { n: number }
    ).n;
    const rows = this.handle
      .prepare(
        `SELECT * FROM nop_kms_library WHERE ${where} ORDER BY ${compileOrderBy(
          input.orderBy,
          LIBRARY_FILTER_COLUMNS,
          'library_id ASC',
          '',
        )} LIMIT ? OFFSET ?`,
      )
      .all(...(params as any[]), limit, offset) as any[];
    return { items: rows.map(libraryFromSqlite), total, offset, limit };
  }

  async insertLibrary(row: NopKmsLibraryRow): Promise<NopKmsLibraryRow> {
    try {
      await this.db.insert(nopKmsLibrary).values(row);
    } catch (e) {
      throw mapLibraryConstraint(e, row.libraryId);
    }
    return row;
  }

  async updateLibrary(libraryId: string, patch: Partial<NopKmsLibraryRow>): Promise<boolean> {
    if (!(await this.getLibrary(libraryId))) return false;
    await this.db.update(nopKmsLibrary).set(patch).where(eq(nopKmsLibrary.libraryId, libraryId));
    return true;
  }

  /** Hard delete: the library row and every member row (no FK cascade in the DDL). */
  async deleteLibrary(libraryId: string): Promise<boolean> {
    if (!(await this.getLibrary(libraryId))) return false;
    await this.db.delete(nopKmsLibraryMember).where(eq(nopKmsLibraryMember.libraryId, libraryId));
    await this.db.delete(nopKmsLibrary).where(eq(nopKmsLibrary.libraryId, libraryId));
    return true;
  }

  async getLibraryMember(
    libraryId: string,
    userId: string,
  ): Promise<NopKmsLibraryMemberRow | null> {
    return (
      (await this.db
        .select()
        .from(nopKmsLibraryMember)
        .where(
          and(eq(nopKmsLibraryMember.libraryId, libraryId), eq(nopKmsLibraryMember.userId, userId)),
        )
        .get()) ?? null
    );
  }

  async upsertLibraryMember(row: NopKmsLibraryMemberRow): Promise<NopKmsLibraryMemberRow> {
    await this.db
      .insert(nopKmsLibraryMember)
      .values(row)
      .onConflictDoUpdate({
        target: [nopKmsLibraryMember.libraryId, nopKmsLibraryMember.userId],
        set: {
          accessLevel: row.accessLevel,
          updatedBy: row.updatedBy,
          updateTime: row.updateTime,
        },
      });
    return row;
  }

  async deleteLibraryMember(libraryId: string, userId: string): Promise<boolean> {
    if (!(await this.getLibraryMember(libraryId, userId))) return false;
    await this.db
      .delete(nopKmsLibraryMember)
      .where(
        and(eq(nopKmsLibraryMember.libraryId, libraryId), eq(nopKmsLibraryMember.userId, userId)),
      );
    return true;
  }

  async getApiToken(tokenId: string): Promise<NopKmsApiTokenRow | null> {
    return (
      (await this.db
        .select()
        .from(nopKmsApiToken)
        .where(eq(nopKmsApiToken.tokenId, tokenId))
        .get()) ?? null
    );
  }

  async insertApiToken(row: NopKmsApiTokenRow): Promise<NopKmsApiTokenRow> {
    try {
      await this.db.insert(nopKmsApiToken).values(row);
    } catch (e) {
      throw mapTokenConstraint(e);
    }
    return row;
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- Promise contract: the SQLite handle is synchronous, but callers rely on rejection (assert.rejects); a sync throw would escape the returned promise
  async findApiTokenPage(input: PageInput = {}): Promise<ApiTokenPage> {
    const limit = positiveInt(input.limit, 10, 500, 'limit');
    const offset = positiveInt(input.offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
    const { where, params } = compileFilter(input.filter, TOKEN_FILTER_COLUMNS);
    const total = (
      this.handle
        .prepare(`SELECT count(*) AS n FROM nop_kms_api_token WHERE ${where}`)
        .get(...(params as any[])) as { n: number }
    ).n;
    const rows = this.handle
      .prepare(
        `SELECT * FROM nop_kms_api_token WHERE ${where} ORDER BY ${compileOrderBy(
          input.orderBy,
          TOKEN_FILTER_COLUMNS,
          'create_time DESC, token_id ASC',
          'token_id ASC',
        )} LIMIT ? OFFSET ?`,
      )
      .all(...(params as any[]), limit, offset) as any[];
    return { items: rows.map(tokenFromSqlite), total, offset, limit };
  }

  async revokeApiToken(tokenId: string, now = Date.now()): Promise<boolean> {
    const row = await this.getApiToken(tokenId);
    if (!row) return false;
    if (row.revokedAt == null) {
      await this.db
        .update(nopKmsApiToken)
        .set({ revokedAt: now })
        .where(eq(nopKmsApiToken.tokenId, tokenId));
    }
    return true;
  }

  /** Hash + expiry + revocation: a revoked or expired token never resolves. */
  async resolveApiToken(tokenHash: string, now = Date.now()): Promise<NopKmsApiTokenRow | null> {
    return (
      (await this.db
        .select()
        .from(nopKmsApiToken)
        .where(
          and(
            eq(nopKmsApiToken.tokenHash, tokenHash),
            isNull(nopKmsApiToken.revokedAt),
            or(isNull(nopKmsApiToken.expireAt), gt(nopKmsApiToken.expireAt, now)),
          ),
        )
        .get()) ?? null
    );
  }

  async touchApiToken(tokenId: string, now = Date.now()): Promise<void> {
    await this.db
      .update(nopKmsApiToken)
      .set({ lastAccessTime: now })
      .where(eq(nopKmsApiToken.tokenId, tokenId));
  }
}

/** Map a raw-SQL row (physical column names) to the Drizzle-shaped user row. */
function userFromSqlite(row: Record<string, unknown>): NopAuthUserRow {
  const str = textValue;
  const opt = (v: unknown): string | null => (v == null ? null : textValue(v));
  const num = (v: unknown): number => Number(v);
  const optNum = (v: unknown): number | null => (v == null ? null : Number(v));
  return {
    userId: str(row.user_id),
    userName: str(row.user_name),
    password: str(row.password),
    salt: opt(row.salt),
    nickName: str(row.nick_name),
    deptId: opt(row.dept_id),
    tenantId: str(row.tenant_id),
    openId: str(row.open_id),
    userType: num(row.user_type),
    gender: num(row.gender),
    status: num(row.status),
    email: opt(row.email),
    phone: opt(row.phone),
    expireAt: optNum(row.expire_at),
    pwdUpdateTime: optNum(row.pwd_update_time),
    delFlag: num(row.del_flag),
    version: num(row.version),
    createdBy: str(row.created_by),
    createTime: num(row.create_time),
    updatedBy: str(row.updated_by),
    updateTime: num(row.update_time),
  };
}

function mapUserConstraint(error: unknown, userName: string): unknown {
  const messages = [
    error instanceof Error ? error.message : String(error),
    error instanceof Error && error.cause instanceof Error ? error.cause.message : '',
  ];
  if (
    messages.some((m) => /UNIQUE constraint failed: nop_auth_user\.(user_name|USER_NAME)/i.test(m))
  ) {
    return invalidParameter(`duplicate userName: ${userName}`, { param: 'userName' });
  }
  return error;
}

/** One projection for every returning token path: the hash is never exposed, and the
 *  stored JSON role list is returned as the Nop bean's string list. */
export function toApiTokenBean(
  row: NopKmsApiTokenRow | null | undefined,
): Record<string, unknown> | null {
  if (!row) return null;
  const { tokenHash: _tokenHash, roleIds, ...bean } = row;
  let roles: string[] = [];
  try {
    const parsed = roleIds ? JSON.parse(roleIds) : [];
    if (Array.isArray(parsed)) roles = parsed.map(String);
  } catch {
    roles = [];
  }
  return { ...bean, roleIds: roles };
}

function libraryFromSqlite(row: Record<string, unknown>): NopKmsLibraryRow {
  const str = (v: unknown): string => String(v);
  const num = (v: unknown): number => Number(v);
  return {
    libraryId: str(row.library_id),
    name: str(row.name),
    rootPath: str(row.root_path),
    corpusPath: str(row.corpus_path),
    indexPath: str(row.index_path),
    telemetryPath: str(row.telemetry_path),
    profile: str(row.profile),
    accessDefault: str(row.access_default),
    status: num(row.status),
    version: num(row.version),
    createdBy: str(row.created_by),
    createTime: num(row.create_time),
    updatedBy: str(row.updated_by),
    updateTime: num(row.update_time),
  };
}

function memberFromSqlite(row: Record<string, unknown>): NopKmsLibraryMemberRow {
  return {
    libraryId: String(row.library_id),
    userId: String(row.user_id),
    accessLevel: String(row.access_level),
    createTime: Number(row.create_time),
    updatedBy: String(row.updated_by),
    updateTime: Number(row.update_time),
  };
}

function tokenFromSqlite(row: Record<string, unknown>): NopKmsApiTokenRow {
  const opt = (v: unknown): string | null => (v == null ? null : textValue(v));
  const optNum = (v: unknown): number | null => (v == null ? null : Number(v));
  return {
    tokenId: String(row.token_id),
    userId: opt(row.user_id),
    tokenHash: String(row.token_hash),
    label: opt(row.label),
    roleIds: opt(row.role_ids),
    expireAt: optNum(row.expire_at),
    revokedAt: optNum(row.revoked_at),
    createTime: Number(row.create_time),
    lastAccessTime: optNum(row.last_access_time),
  };
}

function mapLibraryConstraint(error: unknown, libraryId: string): unknown {
  const messages = [
    error instanceof Error ? error.message : String(error),
    error instanceof Error && error.cause instanceof Error ? error.cause.message : '',
  ];
  if (
    messages.some((m) =>
      /UNIQUE constraint failed: nop_kms_library\.(library_id|LIBRARY_ID)/i.test(m),
    )
  ) {
    return invalidParameter(`duplicate libraryId: ${libraryId}`, { param: 'libraryId' });
  }
  return error;
}

function mapTokenConstraint(error: unknown): unknown {
  const messages = [
    error instanceof Error ? error.message : String(error),
    error instanceof Error && error.cause instanceof Error ? error.cause.message : '',
  ];
  if (
    messages.some((m) =>
      /UNIQUE constraint failed: nop_kms_api_token\.(token_hash|TOKEN_HASH)/i.test(m),
    )
  ) {
    return invalidParameter('duplicate token hash', { param: 'tokenHash' });
  }
  return error;
}
