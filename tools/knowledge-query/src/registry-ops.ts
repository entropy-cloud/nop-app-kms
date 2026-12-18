// src/registry-ops.ts — NopAuth-backed accounts operations: LoginApi, NopAuthUser and
// NopAuthUserRole (design: docs/design/library-registry-and-access-design.md).
//
// Every operation mirrors a nop-auth BizModel method and error code. Sessions live in
// NopAuthSession with hashed access/refresh tokens and expiry namespaced in cacheData
// ({"nopKms":{expireAt,refreshExpireAt}}); login lockout uses NopAuthLoginAttempt's
// fixed-window counter. The /r/ dispatcher in http.ts owns the ApiResponse envelope.

import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type {
  NopKmsApiTokenRow,
  NopKmsLibraryMemberRow,
  NopKmsLibraryRow,
  RegistryDb} from './registry-db.ts';
import {
  ADMIN_ROLE_ID,
  generateNopId,
  hashToken,
  RegistryError,
  toApiTokenBean,
  toUserBean,
  type NopAuthUserRow,
} from './registry-db.ts';
import {
  checkPasswordPolicy,
  DUMMY_PASSWORD_HASH,
  hashPassword,
  verifyPassword,
} from './password.ts';
import {
  validateLibraryId,
  type AccessVerdict,
  type LibraryAccess,
  type LibraryRegistry,
} from './library.ts';

/** NopAuthConstants.ROLE_ADMIN plus the base scopes every authenticated principal gets. */
export const BASE_SCOPES = ['search', 'deepsearch', 'graph', 'domain'] as const;

export const USER_STATUS_ACTIVE = 1;
export const LOGIN_TYPE_USERNAME_PASSWORD = 1;
export const LOGOUT_TYPE_MANUAL = 1;
export const LOGOUT_TYPE_KILL = 3;
export const MAX_LOGIN_FAILURES = 5;
export const LOGIN_ATTEMPT_WINDOW_MS = 5 * 60_000;
export const DEFAULT_SESSION_TTL_SECONDS = 43_200;

/** nop-auth error codes (NopAuthErrors / AuthCoreErrors / AuthApiErrors). */
export const AUTH_ERRORS = Object.freeze({
  sessionExpired: 'nop.err.auth.session-expired',
  noPermission: 'nop.err.auth.no-permission',
  loginCheckFail: 'nop.err.auth.login-check-fail',
  loginWithUnknownUser: 'nop.err.auth.login-with-unknown-user',
  loginCheckFailTooManyTimes: 'nop.err.auth.login-check-fail-too-many-times',
  userNotAllowLogin: 'nop.err.auth.user-not-allow-login',
  invalidLoginRequest: 'nop.err.auth.invalid-login-request',
  passwordNotMatch: 'nop.err.auth.password-not-match',
});

/** KMS canonical extensions where nop-auth defines no code. */
export const KMS_ERRORS = Object.freeze({
  userNotFound: 'nop.err.kq.user-not-found',
  registryNotConfigured: 'nop.err.kq.registry.not-configured',
  invalidParameter: 'nop.err.kq.search.invalid-parameter',
  libraryNotFound: 'nop.err.kq.library-not-found',
});

/** NopKms access levels (design §NopKms Library Entities). */
export const ACCESS_LEVELS = ['allow', 'deny', 'require-approval'] as const;

export interface CallerContext {
  userId?: string | null;
  sessionId?: string | null;
  scopes?: string[];
}

export interface SessionTokens {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
  expireAt: number;
  refreshExpireAt: number;
}

export interface ResolvedSession {
  sessionId: string;
  userId: string;
  userName: string;
  deptId: string | null;
  scopes: string[];
}

/** Identity of a NopKmsApiToken bearer resolved by the /r/ gate. */
export interface ResolvedApiToken {
  tokenId: string;
  userId: string | null;
  userName: string | null;
  deptId: string | null;
  roleIds: string[];
}

export interface LibraryAccessInput {
  libraryId: string;
  userId?: string | null;
  userName?: string | null;
  deptIds?: readonly string[];
  scopes?: readonly string[];
  /** NopKmsLibrary row when the registry knows this library. */
  libraryRow?: NopKmsLibraryRow | null;
  /** NopKmsLibraryMember row for (library, user), when any. */
  memberRow?: NopKmsLibraryMemberRow | null;
  /** YAML registry entry, when the library is still declared there. */
  yamlEntry?: { access: LibraryAccess } | null;
}

function normalizeAccessLevel(raw: unknown, fallback: AccessVerdict = 'allow'): AccessVerdict {
  const value = String(raw ?? '').trim();
  return (ACCESS_LEVELS as readonly string[]).includes(value) ? (value as AccessVerdict) : fallback;
}

function yamlAllows(access: LibraryAccess | null | undefined, input: LibraryAccessInput): boolean {
  if (!access) return false;
  const userName = String(input.userName ?? '');
  if (userName && Array.isArray(access.readers) && access.readers.includes(userName)) return true;
  const deptIds = new Set((input.deptIds ?? []).filter(Boolean).map(String));
  return [...deptIds].some(
    (dept) => Array.isArray(access.departments) && access.departments.includes(dept),
  );
}

/**
 * Pure library-access verdict (design §Library Access Resolution): no writes, no I/O.
 * A NopKmsLibrary row with status=0 denies every caller first, including admin;
 * admin then allows; a member row overrides the default; YAML readers/departments
 * still allow; otherwise the library accessDefault (or the YAML policy when no row).
 */
export function libraryAccessVerdict(input: LibraryAccessInput): AccessVerdict {
  const scopes = input.scopes ?? [];
  const libraryRow = input.libraryRow ?? null;
  if (libraryRow && Number(libraryRow.status) === 0) return 'deny';
  if (scopes.includes('admin')) return 'allow';
  if (libraryRow) {
    if (input.memberRow) return normalizeAccessLevel(input.memberRow.accessLevel);
    if (yamlAllows(input.yamlEntry?.access, input)) return 'allow';
    return normalizeAccessLevel(libraryRow.accessDefault);
  }
  const yaml = input.yamlEntry;
  if (!yaml) return 'deny';
  const configured = yaml.access?.default;
  if (configured !== 'deny' && configured !== 'require-approval') return 'allow';
  if (yamlAllows(yaml.access, input)) return 'allow';
  return configured;
}

export function sessionTtlSeconds(config: any): number {
  const raw = config?.server?.['session-ttl-seconds'];
  if (raw === undefined || raw === null || raw === '') return DEFAULT_SESSION_TTL_SECONDS;
  const ttl = Number(raw);
  if (!Number.isInteger(ttl) || ttl <= 0)
    throw new RegistryError(
      KMS_ERRORS.invalidParameter,
      'server.session-ttl-seconds must be a positive integer',
      { param: 'session-ttl-seconds' },
    );
  return ttl;
}

/** Base scopes for every authenticated principal; the admin role adds `admin`. */
export function scopesForRoles(roleIds: readonly string[]): string[] {
  const scopes = new Set<string>(BASE_SCOPES);
  if (roleIds.includes(ADMIN_ROLE_ID)) scopes.add('admin');
  return [...scopes];
}

function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

function optionalString(value: unknown): string | null {
  return value === undefined || value === null || value === '' ? null : String(value);
}

interface SessionExpiry {
  expireAt: number | null;
  refreshExpireAt: number | null;
}

/** Expiry is namespaced under nopKms so it cannot collide with Nop's own cache data. */
export function parseSessionExpiry(raw: string | null | undefined): SessionExpiry {
  if (!raw) return { expireAt: null, refreshExpireAt: null };
  try {
    const parsed = JSON.parse(String(raw));
    const kms = parsed?.nopKms ?? {};
    return {
      expireAt: kms.expireAt == null ? null : Number(kms.expireAt),
      refreshExpireAt: kms.refreshExpireAt == null ? null : Number(kms.refreshExpireAt),
    };
  } catch {
    return { expireAt: null, refreshExpireAt: null };
  }
}

/** Nop's account-state checks at login: active status, not deleted, not expired. */
function accountUsable(user: NopAuthUserRow, now: number): boolean {
  return (
    user.status === USER_STATUS_ACTIVE &&
    user.delFlag === 0 &&
    (user.expireAt == null || user.expireAt >= now)
  );
}

function sessionExpired(message: string): RegistryError {
  return new RegistryError(AUTH_ERRORS.sessionExpired, message);
}

export class RegistryOps {
  readonly db: RegistryDb;
  readonly config: any;
  /** YAML library registry, loaded once by ServiceState; used by importFromYaml. */
  readonly registry: LibraryRegistry | null;
  private readonly now: () => number;

  constructor(
    db: RegistryDb,
    config: any,
    {
      now = Date.now,
      registry = null,
    }: { now?: () => number; registry?: LibraryRegistry | null } = {},
  ) {
    this.db = db;
    this.config = config;
    this.registry = registry;
    this.now = now;
  }

  // ---- shared helpers ----

  private async rolesAndScopes(userId: string): Promise<{
    roles: Array<{ roleId: string; roleName: string }>;
    scopes: string[];
  }> {
    const roles = await this.db.listRolesForUser(userId);
    return { roles, scopes: scopesForRoles(roles.map((r) => r.roleId)) };
  }

  private async userInfo(
    user: NopAuthUserRow,
    roles: Array<{ roleId: string; roleName: string }>,
    extra: { locale?: string | null; timeZone?: string | null } = {},
  ): Promise<Record<string, unknown>> {
    const dept = user.deptId ? await this.db.getDept(user.deptId) : null;
    return {
      tenantId: user.tenantId,
      userId: user.userId,
      userName: user.userName,
      nickName: user.nickName,
      deptId: user.deptId,
      deptName: dept?.deptName ?? null,
      // NopAuthUserRole carries no is-primary flag in this slice; the first role id is
      // reported as primary so the bean has a stable, meaningful value.
      roleInfos: roles.map((role, index) => ({
        roleId: role.roleId,
        roleName: role.roleName,
        primary: index === 0,
      })),
      locale: extra.locale ?? null,
      timeZone: extra.timeZone ?? null,
      homePath: null,
      openId: user.openId,
      avatar: null,
    };
  }

  private async loginResult(
    user: NopAuthUserRow,
    tokens: SessionTokens,
    now: number,
    extra: { locale?: string | null; timeZone?: string | null } = {},
  ): Promise<Record<string, unknown>> {
    const { roles, scopes } = await this.rolesAndScopes(user.userId);
    return {
      accessToken: tokens.accessToken,
      expiresIn: Math.round((tokens.expireAt - now) / 1000),
      refreshToken: tokens.refreshToken,
      refreshExpiresIn: Math.round((tokens.refreshExpireAt - now) / 1000),
      scope: scopes.join(' '),
      tokenType: 'bearer',
      sessionState: 'active',
      userInfo: await this.userInfo(user, roles, extra),
    };
  }

  private async requireUserRow(userId: string): Promise<NopAuthUserRow> {
    const user = await this.db.getUser(userId);
    if (!user || user.delFlag !== 0)
      throw new RegistryError(KMS_ERRORS.userNotFound, `user not found: ${userId}`, {
        param: 'userId',
      });
    return user;
  }

  private requireAdmin(caller: CallerContext | undefined): void {
    if (!caller?.scopes?.includes('admin'))
      throw new RegistryError(AUTH_ERRORS.noPermission, 'admin permission is required');
  }

  // ---- LoginApi ----

  async login(
    input: any,
    meta: { loginAddr?: string | null } = {},
  ): Promise<Record<string, unknown>> {
    const principalId = String(input?.principalId ?? '').trim();
    const principalSecret = String(input?.principalSecret ?? '');
    const loginType =
      input?.loginType === undefined || input?.loginType === null ? 0 : Number(input.loginType);
    if (!principalId || !principalSecret) {
      const param = !principalId ? 'principalId' : 'principalSecret';
      throw new RegistryError(
        AUTH_ERRORS.invalidLoginRequest,
        `${param} is required`,
        { param },
      );
    }
    if (loginType !== 0 && loginType !== LOGIN_TYPE_USERNAME_PASSWORD) {
      throw new RegistryError(
        AUTH_ERRORS.invalidLoginRequest,
        `loginType ${loginType} is not supported`,
        { param: 'loginType' },
      );
    }
    const now = this.now();
    const attemptKey = `un:${principalId}`;
    const attempt = await this.db.getLoginAttempt(attemptKey);
    if (
      attempt &&
      Number(attempt.failCount) >= MAX_LOGIN_FAILURES &&
      Number(attempt.expireAt ?? 0) > now
    ) {
      throw new RegistryError(
        AUTH_ERRORS.loginCheckFailTooManyTimes,
        'too many login failures; try again later',
        { principalId },
      );
    }
    const user = await this.db.getUserByUserName(principalId);
    if (!user) {
      // Same bcrypt cost as a known user: the unknown-user path must not be cheap.
      verifyPassword(principalSecret, DUMMY_PASSWORD_HASH);
      await this.db.recordLoginFailure(attemptKey, now, LOGIN_ATTEMPT_WINDOW_MS);
      throw new RegistryError(
        AUTH_ERRORS.loginWithUnknownUser,
        `login with unknown user: ${principalId}`,
        { principalId },
      );
    }
    if (!accountUsable(user, now)) {
      await this.db.recordLoginFailure(attemptKey, now, LOGIN_ATTEMPT_WINDOW_MS);
      throw new RegistryError(
        AUTH_ERRORS.userNotAllowLogin,
        `user is not allowed to login: ${principalId}`,
        { principalId },
      );
    }
    if (!verifyPassword(principalSecret, user.password)) {
      const failCount = await this.db.recordLoginFailure(
        attemptKey,
        now,
        LOGIN_ATTEMPT_WINDOW_MS,
      );
      if (failCount >= MAX_LOGIN_FAILURES) {
        throw new RegistryError(
          AUTH_ERRORS.loginCheckFailTooManyTimes,
          'too many login failures; try again later',
          { principalId },
        );
      }
      throw new RegistryError(AUTH_ERRORS.loginCheckFail, 'login failed: bad credentials', {
        principalId,
      });
    }
    await this.db.clearLoginAttempt(attemptKey);
    const tokens = await this.createSession(user, input, meta, now);
    return this.loginResult(user, tokens, now, {
      locale: optionalString(input?.locale),
      timeZone: optionalString(input?.timeZone),
    });
  }

  private async createSession(
    user: NopAuthUserRow,
    input: any,
    meta: { loginAddr?: string | null },
    now: number,
  ): Promise<SessionTokens> {
    const ttlSeconds = sessionTtlSeconds(this.config);
    const accessToken = generateToken();
    const refreshToken = generateToken();
    const sessionId = generateNopId();
    const expireAt = now + ttlSeconds * 1000;
    const refreshExpireAt = now + ttlSeconds * 2 * 1000;
    await this.db.insertSession({
      sessionId,
      userId: user.userId,
      userName: user.userName,
      tenantId: user.tenantId,
      loginAddr: meta.loginAddr ? String(meta.loginAddr) : null,
      loginDevice: optionalString(input?.deviceType),
      loginApp: optionalString(input?.appName),
      loginOs: optionalString(input?.deviceOs),
      loginTime: now,
      loginType: LOGIN_TYPE_USERNAME_PASSWORD,
      logoutTime: null,
      logoutType: 0,
      logoutBy: null,
      lastAccessTime: now,
      accessToken: hashToken(accessToken),
      refreshToken: hashToken(refreshToken),
      cacheData: JSON.stringify({ nopKms: { expireAt, refreshExpireAt } }),
      remark: null,
      createdBy: user.userName,
      createTime: now,
    });
    return { sessionId, accessToken, refreshToken, expireAt, refreshExpireAt };
  }

  private sessionUsable(
    session: { logoutTime: number | null; cacheData: string | null },
    now: number,
    kind: 'access' | 'refresh',
  ): boolean {
    if (session.logoutTime != null) return false;
    const expiry = parseSessionExpiry(session.cacheData);
    const at = kind === 'access' ? expiry.expireAt : expiry.refreshExpireAt;
    return at != null && at > now;
  }

  private async requireSession(
    token: string | null | undefined,
    kind: 'access' | 'refresh',
  ): Promise<{ session: any; user: NopAuthUserRow; now: number }> {
    if (!token) throw sessionExpired('token is required');
    const hash = hashToken(String(token));
    const session =
      kind === 'access'
        ? await this.db.findSessionByAccessToken(hash)
        : await this.db.findSessionByRefreshToken(hash);
    if (!session) throw sessionExpired('unknown or rotated token');
    const now = this.now();
    if (!this.sessionUsable(session, now, kind)) throw sessionExpired('session is logged out or expired');
    const user = await this.db.getUser(session.userId);
    if (!user || !accountUsable(user, now)) throw sessionExpired('session user is not allowed');
    return { session, user, now };
  }

  async logout(accessToken: unknown): Promise<null> {
    if (!accessToken) throw sessionExpired('accessToken is required');
    const session = await this.db.findSessionByAccessToken(hashToken(String(accessToken)));
    if (!session) throw sessionExpired('unknown access token');
    if (session.logoutTime == null) {
      await this.db.markSessionLogout(session.sessionId, {
        logoutTime: this.now(),
        logoutType: LOGOUT_TYPE_MANUAL,
        logoutBy: session.userName,
      });
    }
    return null;
  }

  async refreshToken(refreshToken: unknown): Promise<Record<string, unknown>> {
    const { session, user, now } = await this.requireSession(
      refreshToken == null ? null : String(refreshToken),
      'refresh',
    );
    const ttlSeconds = sessionTtlSeconds(this.config);
    const nextAccess = generateToken();
    const nextRefresh = generateToken();
    const expireAt = now + ttlSeconds * 1000;
    const refreshExpireAt = now + ttlSeconds * 2 * 1000;
    // Rotation happens in the SAME session row: a replayed old refresh token no longer matches.
    await this.db.updateSession(session.sessionId, {
      accessToken: hashToken(nextAccess),
      refreshToken: hashToken(nextRefresh),
      cacheData: JSON.stringify({ nopKms: { expireAt, refreshExpireAt } }),
      lastAccessTime: now,
    });
    return this.loginResult(
      user,
      {
        sessionId: session.sessionId,
        accessToken: nextAccess,
        refreshToken: nextRefresh,
        expireAt,
        refreshExpireAt,
      },
      now,
    );
  }

  async getLoginUserInfo(accessToken: unknown): Promise<Record<string, unknown>> {
    const { session, user, now } = await this.requireSession(
      accessToken == null ? null : String(accessToken),
      'access',
    );
    await this.db.updateSession(session.sessionId, { lastAccessTime: now });
    const { roles } = await this.rolesAndScopes(user.userId);
    return this.userInfo(user, roles);
  }

  /** Bearer resolution for the /r/ gate: valid session or null (never throws). */
  async resolveSession(accessToken: string | null | undefined): Promise<ResolvedSession | null> {
    if (!accessToken) return null;
    const session = await this.db.findSessionByAccessToken(hashToken(String(accessToken)));
    if (!session) return null;
    const now = this.now();
    if (!this.sessionUsable(session, now, 'access')) return null;
    const user = await this.db.getUser(session.userId);
    if (!user || !accountUsable(user, now)) return null;
    const { scopes } = await this.rolesAndScopes(user.userId);
    try {
      await this.db.updateSession(session.sessionId, { lastAccessTime: now });
    } catch {
      /* bookkeeping only */
    }
    return {
      sessionId: session.sessionId,
      userId: user.userId,
      userName: user.userName,
      deptId: user.deptId,
      scopes,
    };
  }

  /** NopKmsApiToken bearer resolution for the /r/ gate: hashed, unexpired, unrevoked,
   *  and a user-owned token enforces the owner's status/delFlag/expireAt. Null means
   *  "not a valid bearer" (the gate answers 401). */
  async resolveApiToken(plaintext: string | null | undefined): Promise<ResolvedApiToken | null> {
    if (!plaintext) return null;
    const now = this.now();
    const row = await this.db.resolveApiToken(hashToken(String(plaintext)), now);
    if (!row) return null;
    let owner: NopAuthUserRow | null = null;
    if (row.userId) {
      owner = await this.db.getUser(row.userId);
      if (!owner || !accountUsable(owner, now)) return null;
    }
    try {
      await this.db.touchApiToken(row.tokenId, now);
    } catch {
      /* bookkeeping only */
    }
    return {
      tokenId: row.tokenId,
      userId: row.userId,
      userName: owner?.userName ?? null,
      deptId: owner?.deptId ?? null,
      roleIds: parseRoleIds(row.roleIds),
    };
  }

  // ---- NopAuthUser ----

  async findPage(query: any, caller?: CallerContext): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    const page = await this.db.findUserPage({
      limit: query?.limit,
      offset: query?.offset,
      filter: query?.filter,
      orderBy: query?.orderBy,
    });
    return {
      items: page.items.map((row) => toUserBean(row)),
      total: page.total,
      offset: page.offset,
      limit: page.limit,
    };
  }

  async get(id: unknown, caller?: CallerContext): Promise<Record<string, unknown>> {
    const userId = String(id ?? '');
    if (!userId) throw new RegistryError(KMS_ERRORS.invalidParameter, 'id is required', { param: 'id' });
    const user = await this.requireUserRow(userId);
    const isAdmin = caller?.scopes?.includes('admin');
    if (!isAdmin && caller?.userId !== user.userId)
      throw new RegistryError(AUTH_ERRORS.noPermission, 'not allowed to read another user');
    return toUserBean(user)!;
  }

  async save(data: any, caller?: CallerContext): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'data must be a user bean', {
        param: 'data',
      });
    }
    const userName = String(data.userName ?? '').trim();
    if (!userName)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'userName is required', {
        param: 'userName',
      });
    const password = checkPasswordPolicy(data.password);
    const now = this.now();
    const actor = caller?.userId ?? 'system';
    const row: NopAuthUserRow = {
      userId: String(data.userId ?? generateNopId()),
      userName,
      password: hashPassword(password),
      salt: null,
      nickName: String(data.nickName ?? userName),
      deptId: optionalString(data.deptId),
      tenantId: String(data.tenantId ?? '0'),
      openId: String(data.openId ?? generateNopId()),
      userType: data.userType == null ? 0 : Number(data.userType),
      gender: data.gender == null ? 0 : Number(data.gender),
      // Nop's defaultPrepareSave forces the active status on create.
      status: USER_STATUS_ACTIVE,
      email: optionalString(data.email),
      phone: optionalString(data.phone),
      expireAt: data.expireAt == null ? null : Number(data.expireAt),
      pwdUpdateTime: null,
      delFlag: 0,
      version: 0,
      createdBy: actor,
      createTime: now,
      updatedBy: actor,
      updateTime: now,
    };
    await this.db.insertUser(row);
    return toUserBean(row)!;
  }

  async update(id: unknown, data: any, caller?: CallerContext): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    const userId = String(id ?? '');
    if (!userId)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'id is required', { param: 'id' });
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'data must be a user bean', {
        param: 'data',
      });
    }
    // Password changes go through resetUserPassword (which also clears sessions).
    for (const forbidden of ['password', 'salt']) {
      if (Object.prototype.hasOwnProperty.call(data, forbidden)) {
        throw new RegistryError(
          KMS_ERRORS.invalidParameter,
          `${forbidden} cannot be changed through update`,
          { param: forbidden },
        );
      }
    }
    const user = await this.requireUserRow(userId);
    const patch: Partial<NopAuthUserRow> = {
      updatedBy: caller?.userId ?? 'system',
      updateTime: this.now(),
      version: user.version + 1,
    };
    const allowed = [
      'userName',
      'nickName',
      'deptId',
      'tenantId',
      'openId',
      'userType',
      'gender',
      'status',
      'email',
      'phone',
      'expireAt',
    ] as const;
    for (const key of Object.keys(data)) {
      if (!(allowed as readonly string[]).includes(key)) {
        throw new RegistryError(KMS_ERRORS.invalidParameter, `unsupported user field: ${key}`, {
          param: key,
        });
      }
    }
    if (data.userName !== undefined) {
      const userName = String(data.userName ?? '').trim();
      if (!userName)
        throw new RegistryError(KMS_ERRORS.invalidParameter, 'userName cannot be empty', {
          param: 'userName',
        });
      patch.userName = userName;
    }
    if (data.nickName !== undefined) patch.nickName = String(data.nickName);
    if (data.deptId !== undefined) patch.deptId = optionalString(data.deptId);
    if (data.tenantId !== undefined) patch.tenantId = String(data.tenantId);
    if (data.openId !== undefined) patch.openId = String(data.openId);
    if (data.userType !== undefined) patch.userType = Number(data.userType);
    if (data.gender !== undefined) patch.gender = Number(data.gender);
    if (data.status !== undefined) patch.status = Number(data.status);
    if (data.email !== undefined) patch.email = optionalString(data.email);
    if (data.phone !== undefined) patch.phone = optionalString(data.phone);
    if (data.expireAt !== undefined)
      patch.expireAt = data.expireAt == null ? null : Number(data.expireAt);
    await this.db.updateUser(userId, patch);
    return toUserBean(await this.db.getUser(userId))!;
  }

  async delete(id: unknown, caller?: CallerContext): Promise<boolean> {
    this.requireAdmin(caller);
    const userId = String(id ?? '');
    if (!userId)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'id is required', { param: 'id' });
    await this.requireUserRow(userId);
    return this.db.deleteUser(userId, this.now());
  }

  async changeSelfPassword(
    oldPassword: unknown,
    newPassword: unknown,
    caller?: CallerContext,
  ): Promise<null> {
    if (!caller?.userId) throw sessionExpired('no login session');
    const user = await this.db.getUser(caller.userId);
    if (!user || user.delFlag !== 0) throw sessionExpired('session user no longer exists');
    if (!verifyPassword(oldPassword, user.password))
      throw new RegistryError(AUTH_ERRORS.passwordNotMatch, 'old password does not match');
    checkPasswordPolicy(newPassword);
    const now = this.now();
    await this.db.updateUser(user.userId, {
      password: hashPassword(String(newPassword)),
      pwdUpdateTime: now,
      updatedBy: user.userName,
      updateTime: now,
      version: user.version + 1,
    });
    // Keep the current session; every other device is kicked out.
    await this.db.markUserSessionsLogout(user.userId, {
      logoutTime: now,
      logoutType: LOGOUT_TYPE_KILL,
      logoutBy: user.userName,
      exceptSessionId: caller.sessionId ?? null,
    });
    return null;
  }

  async resetUserPassword(
    userId: unknown,
    password: unknown,
    caller?: CallerContext,
  ): Promise<null> {
    this.requireAdmin(caller);
    const user = await this.requireUserRow(String(userId ?? ''));
    checkPasswordPolicy(password);
    const now = this.now();
    await this.db.updateUser(user.userId, {
      password: hashPassword(String(password)),
      pwdUpdateTime: now,
      updatedBy: caller?.userId ?? 'system',
      updateTime: now,
      version: user.version + 1,
    });
    await this.db.markUserSessionsLogout(user.userId, {
      logoutTime: now,
      logoutType: LOGOUT_TYPE_KILL,
      logoutBy: caller?.userId ?? 'system',
    });
    return null;
  }

  // ---- NopAuthUserRole ----

  async saveUserRole(
    userId: unknown,
    roleId: unknown,
    caller?: CallerContext,
  ): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    const user = await this.requireUserRow(String(userId ?? ''));
    const role = String(roleId ?? '');
    if (!role || !(await this.db.getRole(role)))
      throw new RegistryError(KMS_ERRORS.invalidParameter, `unknown role: ${role}`, {
        param: 'roleId',
      });
    return this.db.saveUserRole(user.userId, role);
  }

  async deleteUserRole(
    userId: unknown,
    roleId: unknown,
    caller?: CallerContext,
  ): Promise<null> {
    this.requireAdmin(caller);
    const user = await this.requireUserRow(String(userId ?? ''));
    await this.db.deleteUserRole(user.userId, String(roleId ?? ''));
    return null;
  }

  // ---- NopKmsLibrary / NopKmsLibraryMember / NopKmsApiToken ----
  // (design §NopKms Library Entities)

  private requireLibraryId(raw: unknown): string {
    try {
      return validateLibraryId(raw);
    } catch (e) {
      throw new RegistryError(KMS_ERRORS.invalidParameter, (e as Error).message, {
        param: 'libraryId',
      });
    }
  }

  private async requireLibraryRow(libraryId: string): Promise<NopKmsLibraryRow> {
    const row = await this.db.getLibrary(libraryId);
    if (!row)
      throw new RegistryError(KMS_ERRORS.libraryNotFound, `library not found: ${libraryId}`, {
        param: 'libraryId',
      });
    return row;
  }

  private async requireEnabledUser(userId: string): Promise<NopAuthUserRow> {
    const user = await this.requireUserRow(userId);
    if (user.status !== USER_STATUS_ACTIVE)
      throw new RegistryError(KMS_ERRORS.invalidParameter, `user is disabled: ${userId}`, {
        param: 'userId',
      });
    return user;
  }

  async findKmsLibraryPage(query: any, caller?: CallerContext): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    const page = await this.db.findLibraryPage({
      limit: query?.limit,
      offset: query?.offset,
      filter: query?.filter,
      orderBy: query?.orderBy,
    });
    return page as unknown as Record<string, unknown>;
  }

  async getKmsLibrary(id: unknown, caller?: CallerContext): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    const libraryId = this.requireLibraryId(id);
    return { ...(await this.requireLibraryRow(libraryId)) };
  }

  async saveKmsLibrary(data: any, caller?: CallerContext): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    if (!isBean(data))
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'data must be a library bean', {
        param: 'data',
      });
    const libraryId = this.requireLibraryId(data.libraryId ?? generateNopId());
    const name = String(data.name ?? '').trim();
    if (!name)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'name is required', { param: 'name' });
    const rootPath = String(data.rootPath ?? '').trim();
    if (!rootPath)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'rootPath is required', {
        param: 'rootPath',
      });
    if (await this.db.getLibrary(libraryId))
      throw new RegistryError(
        KMS_ERRORS.invalidParameter,
        `duplicate libraryId: ${libraryId}`,
        { param: 'libraryId' },
      );
    const now = this.now();
    const actor = caller?.userId ?? 'system';
    const paths = deriveLibraryPaths(rootPath, data);
    const accessDefault = String(data.accessDefault ?? 'allow');
    if (!(ACCESS_LEVELS as readonly string[]).includes(accessDefault))
      throw new RegistryError(
        KMS_ERRORS.invalidParameter,
        `accessDefault must be ${ACCESS_LEVELS.join('|')}`,
        { param: 'accessDefault' },
      );
    const status = data.status === undefined ? 1 : Number(data.status);
    if (status !== 0 && status !== 1)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'status must be 0 or 1', {
        param: 'status',
      });
    // Library roots are created only for libraries saved through this operation,
    // never for imported repo libraries (design §Registry Migration).
    for (const dir of [rootPath, paths.corpusPath, path.dirname(paths.indexPath), paths.telemetryPath])
      mkdirSync(dir, { recursive: true });
    const row: NopKmsLibraryRow = {
      libraryId,
      name,
      rootPath,
      ...paths,
      profile: String(data.profile ?? 'default'),
      accessDefault,
      status,
      version: 0,
      createdBy: actor,
      createTime: now,
      updatedBy: actor,
      updateTime: now,
    };
    await this.db.insertLibrary(row);
    return { ...row };
  }

  async updateKmsLibrary(
    id: unknown,
    data: any,
    caller?: CallerContext,
  ): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    const libraryId = this.requireLibraryId(id);
    const existing = await this.requireLibraryRow(libraryId);
    if (!isBean(data))
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'data must be a library bean', {
        param: 'data',
      });
    if (data.libraryId !== undefined && String(data.libraryId) !== libraryId)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'libraryId cannot be changed', {
        param: 'libraryId',
      });
    const allowed = [
      'name',
      'rootPath',
      'corpusPath',
      'indexPath',
      'telemetryPath',
      'profile',
      'accessDefault',
      'status',
    ];
    for (const key of Object.keys(data)) {
      if (key !== 'libraryId' && !allowed.includes(key))
        throw new RegistryError(KMS_ERRORS.invalidParameter, `unsupported library field: ${key}`, {
          param: key,
        });
    }
    const patch: Partial<NopKmsLibraryRow> = {
      updatedBy: caller?.userId ?? 'system',
      updateTime: this.now(),
      version: existing.version + 1,
    };
    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name)
        throw new RegistryError(KMS_ERRORS.invalidParameter, 'name cannot be empty', {
          param: 'name',
        });
      patch.name = name;
    }
    const nextRoot = data.rootPath === undefined ? existing.rootPath : String(data.rootPath).trim();
    if (!nextRoot)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'rootPath cannot be empty', {
        param: 'rootPath',
      });
    // Paths re-derive from rootPath unless explicitly overridden in the same request.
    if (data.rootPath !== undefined) {
      patch.rootPath = nextRoot;
      const derived = deriveLibraryPaths(nextRoot, data);
      patch.corpusPath = derived.corpusPath;
      patch.indexPath = derived.indexPath;
      patch.telemetryPath = derived.telemetryPath;
    } else {
      if (data.corpusPath !== undefined) patch.corpusPath = String(data.corpusPath);
      if (data.indexPath !== undefined) patch.indexPath = String(data.indexPath);
      if (data.telemetryPath !== undefined) patch.telemetryPath = String(data.telemetryPath);
    }
    if (data.profile !== undefined) patch.profile = String(data.profile);
    if (data.accessDefault !== undefined) {
      const value = String(data.accessDefault);
      if (!(ACCESS_LEVELS as readonly string[]).includes(value))
        throw new RegistryError(
          KMS_ERRORS.invalidParameter,
          `accessDefault must be ${ACCESS_LEVELS.join('|')}`,
          { param: 'accessDefault' },
        );
      patch.accessDefault = value;
    }
    if (data.status !== undefined) {
      const status = Number(data.status);
      if (status !== 0 && status !== 1)
        throw new RegistryError(KMS_ERRORS.invalidParameter, 'status must be 0 or 1', {
          param: 'status',
        });
      patch.status = status;
    }
    await this.db.updateLibrary(libraryId, patch);
    return { ...(await this.requireLibraryRow(libraryId)) };
  }

  /** Hard delete of the library row and its member rows (design §Registry Migration). */
  async deleteKmsLibrary(id: unknown, caller?: CallerContext): Promise<boolean> {
    this.requireAdmin(caller);
    const libraryId = this.requireLibraryId(id);
    await this.requireLibraryRow(libraryId);
    return this.db.deleteLibrary(libraryId);
  }

  /** Idempotent YAML -> NopKmsLibrary import: upsert by libraryId, never deletes. */
  async importLibraries(caller?: CallerContext): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    if (!this.registry)
      throw new RegistryError(
        KMS_ERRORS.registryNotConfigured,
        'library registry is not loaded',
      );
    let imported = 0;
    let skipped = 0;
    const warnings: string[] = [];
    const now = this.now();
    const actor = caller?.userId ?? 'system';
    for (const lib of this.registry.libraries) {
      this.requireLibraryId(lib.id);
      const corpusPath = String(lib.storage.location);
      const rootPath = path.dirname(corpusPath);
      const desired = {
        name: lib.name,
        rootPath,
        corpusPath,
        indexPath: String(lib.index.path),
        telemetryPath: path.join(rootPath, 'telemetry'),
        profile: String(lib.profile || 'default'),
        accessDefault: normalizeAccessLevel(
          typeof lib.access.default === 'boolean'
            ? lib.access.default
              ? 'allow'
              : 'deny'
            : lib.access.default,
        ),
      };
      const existing = await this.db.getLibrary(lib.id);
      const equal =
        existing &&
        (Object.keys(desired) as Array<keyof typeof desired>).every(
          (key) => existing[key] === desired[key],
        );
      if (existing && equal) {
        skipped += 1;
      } else if (existing) {
        // status is operator-owned: an import never re-enables a disabled library.
        await this.db.updateLibrary(lib.id, {
          ...desired,
          version: existing.version + 1,
          updatedBy: actor,
          updateTime: now,
        });
        imported += 1;
      } else {
        await this.db.insertLibrary({
          libraryId: lib.id,
          ...desired,
          status: 1,
          version: 0,
          createdBy: actor,
          createTime: now,
          updatedBy: actor,
          updateTime: now,
        });
        imported += 1;
      }
      for (const reader of lib.access.readers ?? []) {
        const user = await this.db.getUserByUserName(String(reader));
        if (!user || user.delFlag !== 0) {
          warnings.push(
            `reader '${reader}' of library '${lib.id}' has no user account; the YAML allow rule keeps applying`,
          );
          continue;
        }
        // Existing member rows are operator decisions: import only fills the gap.
        if (!(await this.db.getLibraryMember(lib.id, user.userId))) {
          await this.db.upsertLibraryMember({
            libraryId: lib.id,
            userId: user.userId,
            accessLevel: 'allow',
            createTime: now,
            updatedBy: actor,
            updateTime: now,
          });
        }
      }
      for (const dept of lib.access.departments ?? [])
        warnings.push(
          `department '${dept}' of library '${lib.id}' is not migrated (no user-level equivalent)`,
        );
    }
    return { imported, skipped, warnings };
  }

  async saveKmsLibraryMember(
    libraryId: unknown,
    userId: unknown,
    accessLevel: unknown,
    caller?: CallerContext,
  ): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    const libId = this.requireLibraryId(libraryId);
    const uid = String(userId ?? '');
    if (!uid)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'userId is required', {
        param: 'userId',
      });
    const library = await this.requireLibraryRow(libId);
    if (library.status !== 1)
      throw new RegistryError(KMS_ERRORS.invalidParameter, `library is disabled: ${libId}`, {
        param: 'libraryId',
      });
    const user = await this.requireUserRow(uid);
    if (user.status !== USER_STATUS_ACTIVE)
      throw new RegistryError(KMS_ERRORS.invalidParameter, `user is disabled: ${uid}`, {
        param: 'userId',
      });
    const level = String(accessLevel ?? 'allow');
    if (!(ACCESS_LEVELS as readonly string[]).includes(level))
      throw new RegistryError(
        KMS_ERRORS.invalidParameter,
        `accessLevel must be ${ACCESS_LEVELS.join('|')}`,
        { param: 'accessLevel' },
      );
    const existing = await this.db.getLibraryMember(libId, uid);
    const now = this.now();
    return this.db.upsertLibraryMember({
      libraryId: libId,
      userId: uid,
      accessLevel: level,
      createTime: existing?.createTime ?? now,
      updatedBy: caller?.userId ?? 'system',
      updateTime: now,
    });
  }

  async deleteKmsLibraryMember(
    libraryId: unknown,
    userId: unknown,
    caller?: CallerContext,
  ): Promise<boolean> {
    this.requireAdmin(caller);
    const libId = this.requireLibraryId(libraryId);
    await this.requireLibraryRow(libId);
    return this.db.deleteLibraryMember(libId, String(userId ?? ''));
  }

  async findKmsApiTokenPage(query: any, caller?: CallerContext): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    const page = await this.db.findApiTokenPage({
      limit: query?.limit,
      offset: query?.offset,
      filter: query?.filter,
      orderBy: query?.orderBy,
    });
    return {
      items: page.items.map((row) => toApiTokenBean(row)),
      total: page.total,
      offset: page.offset,
      limit: page.limit,
    };
  }

  /** Mint a machine token: the plaintext is returned once, only the hash is stored. */
  async mintKmsApiToken(
    label: unknown,
    userId: unknown,
    roleIds: unknown,
    expireAt: unknown,
    caller?: CallerContext,
  ): Promise<Record<string, unknown>> {
    this.requireAdmin(caller);
    const text = String(label ?? '').trim();
    if (!text)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'label is required', {
        param: 'label',
      });
    const uid = userId === undefined || userId === null || userId === '' ? null : String(userId);
    if (uid) await this.requireEnabledUser(uid);
    const roles = roleIds === undefined || roleIds === null ? [] : roleIds;
    if (!Array.isArray(roles) || !roles.every((r) => typeof r === 'string')) {
      throw new RegistryError(
        KMS_ERRORS.invalidParameter,
        'roleIds must be an array of strings',
        { param: 'roleIds' },
      );
    }
    for (const role of roles)
      if (!(await this.db.getRole(role)))
        throw new RegistryError(KMS_ERRORS.invalidParameter, `unknown role: ${role}`, {
          param: 'roleIds',
        });
    const expires =
      expireAt === undefined || expireAt === null || expireAt === ''
        ? null
        : Number(expireAt);
    if (expires !== null && (!Number.isInteger(expires) || expires <= 0))
      throw new RegistryError(
        KMS_ERRORS.invalidParameter,
        'expireAt must be epoch milliseconds or null',
        { param: 'expireAt' },
      );
    const now = this.now();
    const plaintext = generateToken();
    const row: NopKmsApiTokenRow = {
      tokenId: generateNopId(),
      userId: uid,
      tokenHash: hashToken(plaintext),
      label: text,
      roleIds: JSON.stringify(roles),
      expireAt: expires,
      revokedAt: null,
      createTime: now,
      lastAccessTime: null,
    };
    await this.db.insertApiToken(row);
    return { token: plaintext, apiToken: toApiTokenBean(row) };
  }

  async revokeKmsApiToken(tokenId: unknown, caller?: CallerContext): Promise<boolean> {
    this.requireAdmin(caller);
    const id = String(tokenId ?? '');
    if (!id)
      throw new RegistryError(KMS_ERRORS.invalidParameter, 'tokenId is required', {
        param: 'tokenId',
      });
    return this.db.revokeApiToken(id, this.now());
  }
}

function isBean(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseRoleIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** Nop path derivation: <root>/corpus, <root>/index/kb.sqlite, <root>/telemetry,
 *  unless the request overrides the individual path. */
function deriveLibraryPaths(
  rootPath: string,
  data: Record<string, any>,
): { corpusPath: string; indexPath: string; telemetryPath: string } {
  return {
    corpusPath: data.corpusPath ? String(data.corpusPath) : path.join(rootPath, 'corpus'),
    indexPath: data.indexPath ? String(data.indexPath) : path.join(rootPath, 'index', 'kb.sqlite'),
    telemetryPath: data.telemetryPath
      ? String(data.telemetryPath)
      : path.join(rootPath, 'telemetry'),
  };
}
