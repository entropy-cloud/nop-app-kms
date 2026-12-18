# Library Registry And Access Design

## Purpose

Own the contract for **accounts, login, library registration, on-disk data layering and access
control** of `nop-app-kms`, so that a future nop-entropy Java server can replace the TypeScript
implementation without frontend changes.

Boundaries: retrieval is owned by `docs/architecture/knowledge-query.md`; canonical operations
and `ApiResponse`/`@selection` by `docs/architecture/api-response-conventions.md`; role summary
by `docs/design/roles-and-permissions.md`; the decision-model seam by
`docs/design/decision-model-adapter-design.md`.

## Nop Compatibility Principle

1. **Canonical surface**: every backend operation is `/r/{BizObj}__{method}` returning
   `ApiResponse` (`{status:0,data}` / `{status:-1,code,msg}`) with `@selection`. No parallel
   REST contract and no compatibility adapter.
2. **Reuse Nop names**: where nop-entropy defines an entity, operation, bean, field or error
   code for users, login or sessions, this project uses the same names, field names and types.
3. **KMS-only entities** are prefixed `NopKms` (`NopKmsLibrary`, `NopKmsLibraryMember`,
   `NopKmsApiToken`); their physical tables are `nop_kms_*`.
4. **Entity vs physical table**: a design row names the entity (`NopAuthUser`) and its Nop
   `tableName` (`nop_auth_user`). SQLite uses the Nop physical table names so a Java nop-auth
   server can operate on the same file.
5. A Java implementation swaps in `nop-auth` plus `NopKms*` BizModels; the wire stays identical.

Anchors in the nop-entropy checkout: `nop-auth/model/nop-auth.orm.xml`,
`nop-auth-service/.../biz/LoginApiBizModel.java` (`@BizModel("LoginApi")`, all login methods
`@Auth(publicAccess = true)`), `.../entity/NopAuthUserBizModel.java`,
`nop-biz-auth-api/.../messages/{LoginRequest,LoginResult,LoginUserInfo,RoleInfo}.java`,
`nop-biz-auth-core/.../AuthCoreErrors.java`, `nop-auth-service/.../NopAuthErrors.java`.

## Data Layering

```text
<libraryRoot>/
  corpus/        # source documents + analyzed/ workdirs (state.yaml is the authority)
  index/         # kb.sqlite: disposable, rebuildable retrieval index (vectors inside)
  telemetry/     # cost.jsonl and other append-only per-library records
```

Authoritative processed state lives with the library (expensive to rebuild); the index lives
with the library but is disposable; telemetry lives with the library and may be aggregated.
Shared machine infrastructure (model weights, Hugging Face / MinerU caches, oMLX SSD KV cache)
stays centralized and is never copied per library. The registry stays central because it is the
discovery entry point. Absolute library paths are preferred.

## Registry Database

Embedded **SQLite** through the built-in `node:sqlite` driver; the file defaults to
`<packageRoot>/index-data/registry.sqlite` and is overridable with `server.registry-db`.

Tables delivered by the accounts slice mirror nop-auth exactly where the entity exists:

| Entity (physical table) | Key columns | Notes |
| --- | --- | --- |
| `NopAuthUser` (`nop_auth_user`) | `userId PK`, `userName`, `password`, `salt`, `nickName`, `deptId`, `tenantId`, `openId`, `userType`, `gender`, `status`, `email`, `phone`, `expireAt`, `pwdUpdateTime`, `delFlag`, `version`, `createdBy`, `createTime`, `updatedBy`, `updateTime` | `password` is a BCrypt hash (`$2a$`); `salt` is kept only for schema compatibility (Nop's BCrypt encoder ignores it and `generateSalt()` returns null). `userName` is UNIQUE. All Nop mandatory columns exist; insert defaults: `tenantId=0`, `openId` generated as a UUID on create, `gender=0`, `userType=0`, `status=USER_STATUS_ACTIVE (1)`, `delFlag=0`, `version=0`, `createdBy/updatedBy='system'`, `createTime/updateTime=now` |
| `NopAuthRole` (`nop_auth_role`) | `roleId PK`, `roleName` | `admin` is the management role, seeded as `roleId='admin'`, `roleName='admin'`; `roleName` is UNIQUE |
| `NopAuthUserRole` (`nop_auth_user_role`) | `userId`, `roleId` (PK pair) | role grants, managed through `NopAuthUserRole__save/delete` |
| `NopAuthDept` (`nop_auth_dept`) | `deptId PK`, `deptName` | departments |
| `NopAuthSession` (`nop_auth_session`) | `sessionId PK`, `userId`, `userName`, `tenantId`, `loginAddr`, `loginDevice`, `loginApp`, `loginOs`, `loginTime`, `loginType`, `logoutTime`, `logoutType`, `logoutBy`, `lastAccessTime`, `accessToken`, `refreshToken`, `cacheData`, `remark`, `createdBy`, `createTime` | Nop column set; tokens are stored hashed with a lookup index each. Expiry lives in `cacheData` as `{"nopKms":{"expireAt":<ms>,"refreshExpireAt":<ms>}}` so it cannot collide with Nop's own cache data. Logout marks `logoutTime/logoutType` (rows are retained as Nop session logs) |
| `NopAuthLoginAttempt` (`nop_auth_login_attempt`) | `attemptKey PK`, `expireAt`, `failCount` | Nop's fixed-window counter shape; index on `expireAt` |

KMS-only entities complete the registry (see §NopKms Library Entities). The YAML library
registry is imported into `NopKmsLibrary` at migration and remains readable as a fallback only
until every library has a row.

## Accounts, Login And Sessions

Operations, all canonical under `/r/` (nop method names):

| Operation | Request (flat) | Response `data` |
| --- | --- | --- |
| `LoginApi__login` | `principalId`, `principalSecret`; optional `loginType` (int, Nop bean default `0`; only the username/password type is supported, others -> `nop.err.auth.invalid-login-request`), `rememberMe` (bool, default false), `deviceId`, `deviceType`, `deviceOs`, `appName`, `clientId`, `locale`, `timeZone` | `LoginResult` |
| `LoginApi__logout` | `accessToken` | `null` |
| `LoginApi__refreshToken` | `refreshToken` | `LoginResult` |
| `LoginApi__getLoginUserInfo` | `accessToken` | `LoginUserInfo` |
| `NopAuthUser__findPage` | `query` (QueryBean subset: `limit`, `offset`, `filter`, `orderBy`) | `PageBean` subset `{items, total, offset, limit}` |
| `NopAuthUser__get` | `id` | `NopAuthUser` |
| `NopAuthUser__save` | `data` (user bean) | `NopAuthUser` |
| `NopAuthUser__update` | `id`, `data` | `NopAuthUser` |
| `NopAuthUser__delete` | `id` | `boolean` |
| `NopAuthUser__changeSelfPassword` | `oldPassword`, `newPassword` | `null` |
| `NopAuthUser__resetUserPassword` | `userId`, `password` | `null` |
| `NopAuthUserRole__save` / `__delete` | `userId`, `roleId` | role grant bean / `null` |

Beans (delivered fields; other Nop fields are omitted until needed):

- `LoginResult`: `accessToken` (string), `expiresIn` (long, **seconds**), `refreshToken`
  (string), `refreshExpiresIn` (long, seconds), `scope` (string), `tokenType` (`"bearer"`),
  `sessionState` (string), `userInfo` (`LoginUserInfo`).
- `LoginUserInfo`: `tenantId`, `userId`, `userName`, `nickName`, `deptId`, `deptName`,
  `roleInfos` (`[{roleId, roleName, primary}]`), `locale`, `timeZone`, `homePath`, `openId`,
  `avatar`.

Rules:

- **Public set**: Nop marks login, logout, refreshToken and getLoginUserInfo `publicAccess`;
  the `/r/` gate therefore exempts exactly these four operations (plus `/health` and
  `/assets*`). Each validates its request token internally.
- **Password encoder**: BCrypt through a pure-JS implementation producing the `$2a$` variant
  that nop-auth's `BCryptPasswordEncoder` accepts; rationale: a Nop-shipped encoder means a Java
  swap verifies the stored hashes with no custom bean. `salt` is retained only because the Nop
  column exists; Nop's BCrypt encoder ignores it (`generateSalt()` returns null).
- **Password policy**: minimum 8 characters, `nop.err.auth.password-length-too-short` (Nop's
  richer complexity rules are a non-goal until a requirement demands them).
- **Login errors (Nop codes)**: `nop.err.auth.login-with-unknown-user`,
  `nop.err.auth.login-check-fail`, `nop.err.auth.login-check-fail-too-many-times`,
  `nop.err.auth.user-not-allow-login`. Unknown users still run a dummy BCrypt verification.
- **Residual risk (accepted)**: Nop distinguishes unknown user from wrong password, so the
  public error reveals account existence. This is accepted because matching nop-auth is a hard
  requirement; the dummy hash still equalizes timing.
- **Lockout**: `NopAuthLoginAttempt` fixed window keyed by login id, updated in one atomic
  upsert: `failCount = CASE WHEN expireAt <= now THEN 1 ELSE failCount + 1 END`,
  `expireAt = CASE WHEN expireAt IS NULL OR expireAt <= now THEN now + 300000 ELSE expireAt END`.
  Five failures lock login until `expireAt`; after it passes a fresh window starts from one.
  A successful login deletes the row.
- **Sessions**: `deviceType`/`deviceOs`/`appName` map to `loginDevice`/`loginOs`/`loginApp`, `loginAddr` to the request address, and `locale`/`timeZone` only to `LoginUserInfo`. Login inserts `NopAuthSession`; `accessToken`/`refreshToken` are random,
  returned once, and stored hashed (a Java lookup hashes the presented token before querying).
  Access TTL is `server.session-ttl-seconds` (default 43200, positive integer, validated);
  refresh TTL is twice that. `LoginApi__refreshToken` validates the presented refresh token
  and rotates both tokens **in the same session row**, so a replayed old refresh token no
  longer matches. A session is invalid when logged out or expired.
- **Logout and revocation**: "clearing" a session means Nop's logout marking (`logoutTime`,
  `logoutType`); rows are retained as session logs. Logout clears the current session;
  `changeSelfPassword` clears the user's **other** sessions but keeps the current one (the gate
  records `authedSessionId`); `resetUserPassword` clears all of them.
- **Account state at login and session resolution**: reject when `status != USER_STATUS_ACTIVE`,
  `delFlag != 0`, or `expireAt < now` (Nop's checks).
- **User save**: `NopAuthUser__save` mirrors Nop's `defaultPrepareSave`: generate `userId` and
  `openId` on create, BCrypt-hash a supplied `password`, and fill `tenantId`, `status`,
  `delFlag`, `version`, `createdBy/updatedBy` and timestamps. `__update` never accepts
  `password`/`salt` (password changes go through `resetUserPassword`, which also clears
  sessions) and rejects them with `nop.err.kq.search.invalid-parameter`. `__delete` is a
  logical delete (`delFlag=1`) returning boolean; a missing user is `nop.err.kq.user-not-found`
  (a KMS extension code, since Nop auth has no user-not-found code).
- **Sanitized beans**: one user projection excludes `password` and `salt` on every returning
  path; session tokens are never returned outside `LoginResult`.

## Roles, Scopes And Library Access

- Every authenticated principal receives the base scopes `search`, `deepsearch`, `graph`,
  `domain`; the `admin` role additionally grants `admin`. The `admin` role row is seeded at
  migration and granted through `NopAuthUserRole__save`. Config `auth-tokens` keep their
  explicit scopes (operator bootstrap).
- `NopAuthUser` management (`save/update/delete/resetUserPassword`) requires `admin`;
  `changeSelfPassword` requires an authenticated caller; `get` allows self or admin;
  `findPage` requires `admin`.
- Library-level access is resolved from `NopKmsLibraryMember` when the library has a registry
  row, falling back to the YAML library registry's `access` block otherwise (see §Library
  Access Resolution).

## NopKms Library Entities

KMS-only entities use the `NopKms` prefix and `nop_kms_*` physical tables:

| Entity (physical table) | Key columns | Notes |
| --- | --- | --- |
| `NopKmsLibrary` (`nop_kms_library`) | `libraryId PK`, `name`, `rootPath`, `corpusPath`, `indexPath`, `telemetryPath`, `profile`, `accessDefault`, `status`, `version`, `createdBy`, `createTime`, `updatedBy`, `updateTime` | One row per registered library. Paths derive from `rootPath` (`<root>/corpus`, `<root>/index/kb.sqlite`, `<root>/telemetry`) unless explicitly overridden. `accessDefault` is `allow \| deny \| require-approval` (default `allow`). |
| `NopKmsLibraryMember` (`nop_kms_library_member`) | `libraryId`, `userId` (PK pair), `accessLevel`, `createTime`, `updatedBy`, `updateTime` | `accessLevel` is `allow \| deny \| require-approval`; a row overrides `accessDefault` for that user. |
| `NopKmsApiToken` (`nop_kms_api_token`) | `tokenId PK`, `userId`, `tokenHash` UNIQUE, `label`, `roleIds` (JSON), `expireAt`, `revokedAt`, `createTime`, `lastAccessTime` | Machine tokens. Plaintext is returned once by mint; only the SHA-256 hash is stored. |

Operations (Nop CRUD parameter names where the entity is KMS-only):

| Operation | Request (flat) | Response `data` |
| --- | --- | --- |
| `NopKmsLibrary__findPage` | `query` (`limit`, `offset`, `filter`, `orderBy`) | `{items, total, offset, limit}` |
| `NopKmsLibrary__get` | `id` (libraryId) | `NopKmsLibrary` |
| `NopKmsLibrary__save` | `data` | `NopKmsLibrary` |
| `NopKmsLibrary__update` | `id`, `data` | `NopKmsLibrary` |
| `NopKmsLibrary__delete` | `id` | boolean |
| `NopKmsLibraryMember__save` | `libraryId`, `userId`, `accessLevel` | member bean |
| `NopKmsLibraryMember__delete` | `libraryId`, `userId` | boolean |
| `NopKmsApiToken__findPage` | `query` | `{items, total, offset, limit}` |
| `NopKmsApiToken__mint` | `label`, optional `userId`, `roleIds`, `expireAt` | `{token, apiToken}` (plaintext once) |
| `NopKmsApiToken__revoke` | `tokenId` | boolean |

All management operations require the `admin` role; a missing library is
`nop.err.kq.library-not-found` (KMS extension, HTTP 404) and a duplicate `libraryId` is
`nop.err.kq.search.invalid-parameter`.

### Library Access Resolution

For a request naming library `p` by principal `c`:

1. Authenticate `c`; reject invalid, expired, revoked, disabled or deleted accounts.
2. `admin` role -> allow.
3. If a `NopKmsLibrary` row exists for `p`: a `NopKmsLibraryMember` row for `(p, c)` gives its
   `accessLevel`; otherwise, while the YAML entry still names `readers`/`departments`, that YAML
   allow rule applies first, then the library's `accessDefault`. `deny` ->
   `nop.err.auth.no-permission`; `require-approval` -> `nop.err.auth.no-permission` plus an
   approval workitem. The pure verdict (no workitem write) is used by `__libraries` and
   `__route`; only the enforcing path writes a workitem.
4. If no registry row exists: the YAML library registry `access` policy (readers,
   departments, `default`) applies exactly as today.
5. A request never falls back to another library's index when access is refused.

- A `NopKmsLibrary` row with `status=0` denies data access for every caller, including admin (admin can still manage the row through `NopKmsLibrary__*`). The principal keys are `userId`
  (identity), `userName` (matched by YAML `readers`) and `deptId` (matched by YAML
  `departments`); the gate records all three for every auth source.

### Registry Migration

An import operation (`NopKmsLibrary__importFromYaml`, admin scope) reads the YAML library
registry and upserts one `NopKmsLibrary` per entry: `storage.location` -> `corpusPath`,
`index.path` -> `indexPath`, `dirname(corpusPath)` -> `rootPath`, `<rootPath>/telemetry` ->
`telemetryPath`, `profile`, and normalized `accessDefault` (boolean `true|false` ->
`allow|deny`). Readers are imported as member `allow` rows only when the named user exists;
otherwise they are reported as a warning and the YAML allow rule keeps applying (departments
have no user-level equivalent and are likewise reported). Library roots are created only for
libraries saved through `NopKmsLibrary__save`, never for imported repo libraries. It is
idempotent by `libraryId` and never deletes a library. After every library is imported, the YAML registry stays as the
corpus/index routing input for libraries without a row; retiring it is a follow-up once the
import is proven complete.

## Technology Decisions

- **Database: SQLite.** Embedded, ACID, FTS5, single-file backup, zero operations; already the
  retrieval driver. PostgreSQL is the later server option behind Drizzle; DuckDB, JSON files
  and embedded KV lose for transactional registry rows.
- **ORM: Drizzle ORM.** TypeScript-first, schema-as-code, plain-SQL migrations, SQLite and
  Postgres dialects. Drizzle 0.45 has no native `node:sqlite` driver, so the registry uses the
  `sqlite-proxy` dialect over `DatabaseSync`; the fallback is its `better-sqlite3` driver.
- **Web framework: none on the canonical surface.** `serveRpc` owns the envelope, selection,
  error taxonomy and trace context; a second framework would create a second contract. Hono is
  removed with the adapter and remains only the candidate for a future console router.

## Migration

1. Before creating the Nop tables, the accounts slice exports the existing registry tables
   (`projects/users/api_tokens/token_projects`) to `<db>.pre-nop-backup.json` and then drops
   them; the backup plus the documented restore step is the rollback (the user authorized
   replacing the earlier shape). The YAML library registry is untouched.
   Restore: stop the service, remove the registry SQLite file, recreate the pre-accounts
   DDL, and re-import each table's rows from the backup's `tables` object (JSON re-import,
   one insert per row). The backup file is never read by the service at runtime.
2. The YAML registry remains the corpus/index routing input until the successor migrates it to
   `NopKmsLibrary`.
3. Rollback is non-destructive: unset `server.registry-db`; the `nop_kms_*` tables are left in place (membership and machine-token rows cannot be re-imported from YAML), and the YAML library registry keeps routing.

## Non-Goals

- No MFA, SSO, self-registration, email reset, cookie web session or console login UI.
- No full `NopAuthResource` role-resource permission tree; `admin` role plus base scopes.
- No `NopKms*` library/membership/machine-token operations in the accounts slice (successor).
- No multi-library federation; no Java source in this repository.

## Verification

- Unit tests over a temporary SQLite file: user CRUD and logical delete, BCrypt `$2a$` verify,
  unique `userName`, policy rejection, role mapping with a seeded `admin` role, lockout window
  and post-expiry reset, session insert/expiry/logout, refresh rotation and old-refresh replay
  rejection, current-session survival after `changeSelfPassword`, session clearing after
  `resetUserPassword`, and sanitized beans.
- Login tests: `LoginResult` shape and units; the four Nop login error codes plus
  `nop.err.auth.password-not-match`; dummy verification; no plaintext password in a database
  dump, a user list, `getLoginUserInfo` or captured logs.
- Gate tests: the four public operations work without a bearer; a protected operation returns
  401; a session whose user is set to disabled is rejected with 401.
- `/r/` conformance: one `ApiResponse` case per new branch, including an `@selection`
  projection case and an unknown-selection-field hard failure, the four public operations
  without a bearer, and a protected operation returning 401; the harness supports multiple
  `BizObj` names and per-case method/headers, and the coverage gate is reconciled with every
  existing `serveRpc` branch.
- `pnpm -C tools/knowledge-query run typecheck` exits 0; scoped auth/conformance suites exit 0;
  the full-suite baseline keeps only the documented pre-existing failures.
