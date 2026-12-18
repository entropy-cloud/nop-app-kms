---
status: active
mission: standalone
work-item: local:user-accounts-login
verify: [typecheck, test-accounts, test-conformance]
---

# 2026-12-18 Nop-Aligned Accounts And Login

> Source: user request for a login account system, then the constraint that the whole backend must be Nop-compatible (`/r/{BizObj}__{method}` + `ApiResponse`) with no adapters or historical compatibility, User/Auth consistent with nop-entropy, and KMS entities prefixed `NopKms`.
> Related: `docs/design/library-registry-and-access-design.md` (owner), `docs/architecture/api-response-conventions.md` (owner), `docs/design/roles-and-permissions.md`, `docs/architecture/knowledge-query.md`

## Current Baseline

- `serveRpc` (`tools/knowledge-query/src/http.ts`) is the canonical `/r/` dispatcher with one
  `ApiResponse` envelope, `@selection`, `nop.err.kq.*` codes and W3C trace context.
- A Hono app at `/admin/api/*` and registry tables `projects/users/api_tokens/token_projects`
  exist; this slice removes the adapter and replaces the user/session tables with Nop shapes.
- nop-auth defines `LoginApi` (login/logout/getLoginUserInfo/refreshToken, all
  `@Auth(publicAccess = true)`), the `LoginRequest`/`LoginResult`/`LoginUserInfo`/`RoleInfo`
  beans, entities `NopAuthUser` (`nop_auth_user`), `NopAuthRole`, `NopAuthUserRole`,
  `NopAuthDept`, `NopAuthSession`, `NopAuthLoginAttempt`, and `nop.err.auth.*` codes.
- The conformance coverage gate is stale (lists implemented operations as planned and omits
  others); its harness is single-`BizObj`, POST-only and has no auth headers.
- Full suite has 13 documented pre-existing failures; scoped suites are green.

## Goals

- Nop-shaped account/session/attempt tables in the SQLite registry.
- `LoginApi__login|logout|refreshToken|getLoginUserInfo` with Nop beans and error codes.
- `NopAuthUser` CRUD plus `changeSelfPassword`/`resetUserPassword` with Nop signatures.
- Role-to-scope mapping (`admin` role -> `admin`; base scopes for every authenticated user).
- Adapter surface deleted; every operation canonical under `/r/`.
- Conformance harness upgraded (multiple `BizObj`, per-case method/headers, seeded registry)
  and the coverage gate reconciled with every `serveRpc` branch.

## Non-Goals

- No MFA, SSO, self-registration, email reset, cookie session or console login UI.
- No full `NopAuthResource` permission tree.
- No `NopKmsProject`/`NopKmsProjectMember`/`NopKmsApiToken` operations or project-access
  wiring in this slice (successor plan; the YAML library registry stays the project policy).
- No federation; no Java source.

## Task Route

- Type: `architecture change`
- Owner Docs: `docs/design/library-registry-and-access-design.md`, `docs/architecture/api-response-conventions.md`, `docs/design/roles-and-permissions.md`
- Autonomy Basis: auth is `ask-first`; the user explicitly requested accounts and the Nop-compatible backend, and the owner design plus test strategy are named here.
- Skill Selection Basis: `Skill: none`; follows `plan-authoring-and-execution.md`, `coding-conventions.md`, `log-writing.md`.

## Infrastructure And Config Prereqs

- Dependencies: add `bcryptjs` (pure JS, Nop-compatible BCrypt); remove `hono` and
  `@hono/node-server` with the adapter.
- `server.registry-db` enables accounts; `server.session-ttl-seconds` is optional (default
  43200, positive integer, validated in `config.ts`).
- Migration backup: the old registry tables are exported to `<db>.pre-nop-backup.json` before
  being dropped; restore is a documented JSON re-import.

## Phase 1 — NopAuth Tables, Sanitized Beans And Password Encoder

Targets: `tools/knowledge-query/src/registry-schema.ts`, `tools/knowledge-query/src/registry-db.ts`, `tools/knowledge-query/src/password.ts`, `tools/knowledge-query/package.json`, `tools/knowledge-query/tests/registry.test.ts`, `tools/knowledge-query/tests/password.test.ts`

- [x] Fix (Fix) migration: export `projects/users/api_tokens/token_projects` to `<db>.pre-nop-backup.json`, then create `nop_auth_user/role/user_role/dept/session/login_attempt` with Nop's physical names and columns; drop the old tables after the export. Record the restore step in the owner doc (Phase 5 target).
- [x] Add (Add) `src/password.ts`: BCrypt hash/verify (`bcryptjs`) over `NopAuthUser.password`, policy `min 8` raising `nop.err.auth.password-length-too-short`, and a fixed dummy hash for unknown users.
- [x] Decision (Decision): keep Nop's per-user `salt` column but leave it null; rationale: Nop's `BCryptPasswordEncoder` ignores salt and `generateSalt()` returns null, so populating it would be misleading. Alternative (drop salt) rejected as entity drift.
- [x] Add (Add) Nop's unique keys/indexes: `nop_auth_user.userName`, `nop_auth_role.roleName`, lookup indexes on `nop_auth_session.accessToken/refreshToken`, and `nop_auth_login_attempt.expireAt`; seed the `admin` role row.
- [x] Add (Add) one sanitized `NopAuthUser` projection (no `password`/`salt`) used by every returning path; session token columns are hashed and never projected.
- [x] Add (Add) repository methods for user get/page/save/update/delete (logical), role grant save/delete, dept lookup and session insert/lookup/update/delete.
- [x] Proof (Proof): tests for table creation and Nop mandatory columns, unique `userName` rejection, BCrypt round-trip with a `$2a$` prefix assertion, policy rejection, backup export before drop, sanitized projections, and idempotent re-open.

Exit Criteria:

- [x] No returning path exposes `password`, `salt` or a raw session token.
- [x] The pre-migration backup exists before the old tables are dropped.

## Phase 2 — LoginApi Operations, Sessions And Lockout

Targets: `tools/knowledge-query/src/registry-ops.ts`, `tools/knowledge-query/src/registry-db.ts`, `tools/knowledge-query/src/config.ts`, `tools/knowledge-query/src/types.ts`, `tools/knowledge-query/tests/login-api.test.ts`

- [x] Add (Add) `LoginApi__login`: verify principal, insert `NopAuthSession` with hashed `accessToken`/`refreshToken` and expiry JSON in `cacheData`, return `LoginResult` (`expiresIn` seconds, `tokenType: bearer`).
- [x] Add (Add) `LoginApi__logout` (`accessToken`), `LoginApi__refreshToken` (`refreshToken`, rotates both tokens), `LoginApi__getLoginUserInfo` (`accessToken`, returns `LoginUserInfo`).
- [x] Add (Add) lockout on `NopAuthLoginAttempt`: one atomic upsert that resets to `failCount=1` with a fresh `expireAt` when the window has expired, otherwise increments; five failures lock until `expireAt`; success deletes the row; non-active `status` rejects.
- [x] Add (Add) `server.session-ttl-seconds` validation and use (default 43200; refresh TTL twice; expiry namespaced in `cacheData` as `nopKms`).
- [x] Add (Add) session lifecycle: refresh rotates both tokens in the same row (a replayed old refresh token is rejected), logout marks `logoutTime/logoutType`, `changeSelfPassword` keeps the current session and clears the others.
- [x] Proof (Proof): success shape/units, the four Nop login error codes, locked, disabled, `delFlag` user, `expireAt`-passed user, expired session, refresh rotation + replay rejection, logout marking, post-expiry lockout reset, and a log-capture test proving plaintext never appears in logs or responses.

Exit Criteria:

- [x] Every login error carries its nop-auth code; the unknown-user path runs the dummy hash.
- [x] `getLoginUserInfo` and `LoginResult.userInfo` carry no credential fields.

## Phase 3 — NopAuthUser Operations And Role Mapping

Targets: `tools/knowledge-query/src/registry-ops.ts`, `tools/knowledge-query/tests/user-api.test.ts`

- [x] Add (Add) `NopAuthUser__findPage(query)`, `__get(id)`, `__save(data)`, `__update(id,data)`, `__delete(id) -> boolean` (logical delete), `__changeSelfPassword(oldPassword,newPassword)`, `__resetUserPassword(userId,password)` with Nop parameter names.
- [x] Add (Add) `NopAuthUser__save` mirrors Nop's `defaultPrepareSave`: generate `userId`/`openId` on create, BCrypt-hash a supplied password, fill `tenantId/status/delFlag/version/createdBy/updatedBy/timestamps`; `update` never hashes.
- [x] Add (Add) `NopAuthUserRole__save/delete(userId,roleId)` and the role-to-scope mapping: base `search/deepsearch/graph/domain` for authenticated principals, `admin` role -> `admin`; config `auth-tokens` keep explicit scopes.
- [x] Fix (Fix) `NopAuthUser__update` rejects `password`/`salt` with `nop.err.kq.search.invalid-parameter`; a missing user on get/update/delete/reset is `nop.err.kq.user-not-found` and a duplicate `userName` is `nop.err.kq.search.invalid-parameter` (KMS extensions, never an internal 500).
- [x] Proof (Proof): CRUD round-trips, create-then-login with no plaintext in the DB, update-with-password rejection, non-admin denial on management ops with `nop.err.auth.no-permission`, wrong old password -> `nop.err.auth.password-not-match`, current session survives `changeSelfPassword`, admin reset clears all sessions.

Exit Criteria:

- [x] Signatures and return types match nop's `CrudBizModel`/`NopAuthUserBizModel` mapping in the owner doc.
- [x] A non-admin authenticated user can use base scopes but not management ops.

## Phase 4 — Canonical `/r/` Wiring, Error Registration, Adapter Removal And Conformance

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/server.ts`, `tools/knowledge-query/package.json`, `tools/knowledge-query/pnpm-lock.yaml`, `tools/knowledge-query/src/admin-api.ts` (delete), `tools/knowledge-query/src/access.ts` (delete), `tools/knowledge-query/tests/registry.test.ts` (admin section and access-import tests delete), `tools/knowledge-query/tests/conformance.test.ts`, `tools/knowledge-query/tests/fixtures/conformance-cases.yaml`, `tools/knowledge-query/tests/auth-gate.test.ts`

- [x] Add (Add) `serveRpc` branches for every operation above through `registry-ops`.
- [x] Fix (Fix) `requiredRpcScope`: `LoginApi__*` -> null (public set handled by the gate); `NopAuthUser__save|update|delete|findPage|resetUserPassword` -> `admin`; `NopAuthUserRole__save|delete` -> `admin` (explicit BizObj-prefixed match, never a broad suffix); `__get|__changeSelfPassword` -> null with an in-operation self/admin check.
- [x] Fix (Fix) the bearer gate: the public set is `/health`, `/assets*`, `/r/LoginApi__login`, `/r/LoginApi__logout`, `/r/LoginApi__refreshToken`, `/r/LoginApi__getLoginUserInfo` (each validates its token internally, matching nop `publicAccess`); canonical auth failures use `nop.err.auth.session-expired`; a session sets the request identity to its `userId`, `authedSessionId` and its role-derived scopes.
- [x] Fix (Fix) register every used `nop.err.auth.*` code in `RPC_ERRORS` with its HTTP status (401 login/session, 400 password policy, `password-not-match` and `invalid-login-request`, 403 no-permission), plus the KMS extension codes `nop.err.kq.registry.not-configured` (503) and `nop.err.kq.user-not-found` (404).
- [x] Fix (Fix) delete the Hono adapter (`src/admin-api.ts`), its mount and `ServiceState` field in `http.ts`, its setup in `server.ts`, the `hono`/`@hono/node-server` dependencies (package + lockfile), `src/access.ts` (move `projectAllowed` to its remaining consumer or inline it) and the admin adapter tests.
- [x] Fix (Fix) conformance: reconcile `IMPLEMENTED_OPERATIONS` with every `serveRpc` branch (including wiki, claims, lineage, events, cost, route), support multiple `BizObj` names and per-case method/headers, seed a registry with a user and an **admin** session (the gate turns on with `registry-db`), and add an `ApiResponse` case per new branch plus a public-login case, one `@selection` projection case and one unknown-selection-field hard failure.
- [x] Proof (Proof): `pnpm -C tools/knowledge-query exec node --test tests/auth-gate.test.ts tests/conformance.test.ts`; a public login works without a bearer, `NopAuthUser__findPage` without one is 401, an admin session can call both `me` and a management operation, a non-admin session cannot grant itself the `admin` role, and a session whose user is set to disabled gets 401.

Exit Criteria:

- [x] No adapter surface remains (`/admin/api/*`, `/auth/*`, `hono` deps, `access.ts`).
- [x] The coverage gate passes against the reconciled operation set.

## Phase 5 — Owner Docs, Log And Regression Baseline

Targets: `docs/architecture/api-response-conventions.md`, `docs/architecture/knowledge-query.md`, `docs/design/roles-and-permissions.md`, `docs/logs/2026/12-18.md`

- [x] Fix (Fix) remove the `AuthApi__*`/`UserApi__*`/`ProjectApi__*`/`ApiTokenApi__*` rows and the `/auth/*` `/admin/api/*` adapter prose from the API owner doc; replace them with `LoginApi__*` and `NopAuthUser__*`, and label the surviving `nop.err.kq.*` codes as KMS canonical extensions (not adapter codes).
- [x] Add (Add) the session/role model to `knowledge-query.md` and `roles-and-permissions.md` (current-tense).
- [x] Add (Add) one log entry for the slice.
- [x] Proof (Proof): record the three `verify` commands in `## Verification`, then run the full suite and list the remaining baseline failures.
- [x] Proof (Proof): `node tools/check-doc-references.mjs`, `node tools/check-doc-timeliness.mjs`, `node tools/check-docs-garbled.mjs`.

Exit Criteria:

- [x] `typecheck` -> `pnpm -C tools/knowledge-query run typecheck`
- [x] `test-accounts` -> `pnpm -C tools/knowledge-query exec node --test tests/password.test.ts tests/registry.test.ts tests/login-api.test.ts tests/user-api.test.ts`
- [x] `test-conformance` -> `pnpm -C tools/knowledge-query exec node --test tests/auth-gate.test.ts tests/conformance.test.ts`
- [x] Full-suite results keep only the documented pre-existing failures, listed explicitly: baseline #1-#10 (real-corpus baseline suite), `setup: pre-index the real corpus into a temp dir`, `MCP handshake: initialize -> tools/list -> tools/call runs a real search`, `legacy routes match the frozen golden contract` (502 tests, 489 pass, 13 fail).

## Draft Review Record

- dispatch review #review-20261218-2000-user-accounts-login-plan-1-6f2a91cd to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 1，共识 rejected #review-20261218-2000-user-accounts-login-plan-1-6f2a91cd
- dispatch review #review-20261218-2000-user-accounts-login-plan-2-9c14e7b3 to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 2，共识 rejected #review-20261218-2000-user-accounts-login-plan-2-9c14e7b3
- dispatch review #review-20261218-2000-user-accounts-login-plan-3-2e8d5f0a to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 3，共识 rejected #review-20261218-2000-user-accounts-login-plan-3-2e8d5f0a
- dispatch review #review-20261218-2000-user-accounts-login-plan-4-7d31b0c6 to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 4，共识 rejected #review-20261218-2000-user-accounts-login-plan-4-7d31b0c6
- dispatch review #review-20261218-2000-user-accounts-login-plan-5-f04c8a2d to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 5，共识 rejected #review-20261218-2000-user-accounts-login-plan-5-f04c8a2d
- dispatch review #review-20261218-2000-user-accounts-login-plan-6-7c4e9a10 to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 6，共识 passes draft review #review-20261218-2000-user-accounts-login-plan-6-7c4e9a10

## Execution

- Executor: ses_d7885ba2dffeNOh5eIqYfy62TU

## Verification

- pass typecheck exec-20261218-1 exit=0
- pass test-accounts exec-20261218-2 exit=0
- pass test-conformance exec-20261218-3 exit=0

## Closure

- dispatch audit #audit-20261218-2000-user-accounts-login-plan-1-c4a9e2f7 to ses_d78668d7affe5pGyxbH8SWAVhY
- accepted #audit-20261218-2000-user-accounts-login-plan-1-c4a9e2f7: independently verified live code and docs against all 11 exit-criteria groups; typecheck exit 0, accounts suite 26/26 pass, conformance+gate suite 54/54 pass, doc reference/timeliness checks exit 0, full suite 502 tests with 489 pass and exactly the 13 documented pre-existing failures; receipt integrity PASS and delivery-ready

## Deferred But Adjudicated

### NopKms project, membership and machine-token operations

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: accounts/login is one result surface; the project registry still routes through the YAML library registry, and the `NopKmsProject`/`NopKmsProjectMember`/`NopKmsApiToken` entities plus project-access wiring are a coherent successor slice.
- Successor Required: `yes`

### Console login UI and cookie session

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the API-level accounts and login are delivered; a browser UI can consume the bearer token without a server cookie.
- Successor Required: `no`

### Full NopAuthResource permission tree and MFA

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the delivered model is `admin` role plus base scopes; Nop's full resource tree and MFA are independent nop-auth capabilities the Java swap inherits.
- Successor Required: `yes`
