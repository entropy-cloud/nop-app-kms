---
status: active
mission: standalone
work-item: local:nopkms-library-registry
verify: [typecheck, test-kms, test-conformance]
---

# 2026-12-18 NopKms Library Registry, Membership And Machine Tokens

> Source: continuation of the Nop-aligned accounts work; the user asked to implement everything remaining from the library-registration design.
> Related: `docs/design/library-registry-and-access-design.md` (owner, §NopKms Library Entities, §Library Access Resolution, §Registry Migration), `docs/architecture/api-response-conventions.md`, `docs/architecture/knowledge-query.md`

## Current Baseline

- Accounts/login are delivered: `nop_auth_*` tables, `LoginApi__*`, `NopAuthUser__*`,
  `NopAuthUserRole__*`, canonical `/r/` only (`docs/plans/standalone/2026-12-18-2000-user-accounts-login-plan.md`).
- Library registration is still the YAML library registry (`src/library.ts`); library visibility
  uses its `access` block (`src/http.ts` `checkVisibility`/`enforceVisibility`).
- No `NopKms*` entity exists. `serveRpc` is the canonical dispatcher and the conformance
  coverage gate matches every branch (33 operations at the last run).
- `RegistryDb` is async over the Drizzle proxy, but holds the synchronous `DatabaseSync` handle
  (a synchronous prepared-SQL path already exists for the lockout upsert).
- Full suite: 13 documented pre-existing failures.

## Goals

- `NopKmsLibrary`, `NopKmsLibraryMember`, `NopKmsApiToken` (`nop_kms_*`) with Nop-style CRUD under `/r/`.
- Library access from membership, with the YAML allow rules retained until migrated.
- Machine tokens resolved by the gate with their owner's account state enforced.
- Idempotent `NopKmsLibrary__importFromYaml`.
- Conformance cases for every new branch.

## Non-Goals

- No removal of the YAML registry in this slice.
- No console UI, MFA, full `NopAuthResource` tree, federation, or Java source.
- No change to retrieval ranking, `state.yaml`, or the decision-model adapter.

## Task Route

- Type: `architecture change`
- Owner Docs: `docs/design/library-registry-and-access-design.md`, `docs/architecture/api-response-conventions.md`, `docs/architecture/knowledge-query.md`, `docs/design/roles-and-permissions.md`
- Autonomy Basis: auth/permission and registry shape are protected; the user explicitly asked to implement the remaining library-registration features, and the owner design plus test strategy are named here.
- Skill Selection Basis: `Skill: none`; follows `plan-authoring-and-execution.md`, `coding-conventions.md`, `log-writing.md`.

## Infrastructure And Config Prereqs

- No new dependency.
- `server.registry-db` must be configured; otherwise the NopKms operations return
  `nop.err.kq.registry.not-configured` (503).
- Migration is additive (`nop_kms_*` tables + idempotent YAML import). Rollback is
  non-destructive: unset `server.registry-db` and leave the tables (membership/token rows cannot
  be re-imported from YAML).

## Phase 1 — NopKms Schema, Repository And YAML Import

Targets: `tools/knowledge-query/src/registry-schema.ts`, `tools/knowledge-query/src/registry-db.ts`, `tools/knowledge-query/src/registry-ops.ts`, `tools/knowledge-query/tests/registry.test.ts`

- [x] Add (Add) `NopKmsLibrary`, `NopKmsLibraryMember`, `NopKmsApiToken` Drizzle tables with the owner-doc columns, `nop_kms_*` names, unique `NopKmsApiToken.tokenHash`, indexes on `tokenHash` and `NopKmsLibraryMember.userId`; `accessDefault`/`accessLevel` validate `allow|deny|require-approval`; library `status` is `1` enabled / `0` disabled (default 1).
- [x] Add (Add) audit defaults for every NopKms row (`createdBy/updatedBy='system'`, `createTime/updateTime`, `version` incremented on update) and token defaults (`tokenId` generated, `lastAccessTime` null).
- [x] Add (Add) async repository methods (Drizzle): library get/page/save/update, member upsert (`ON CONFLICT DO UPDATE`) and delete, token insert/page/revoke (update `revokedAt`) and resolve (hash + expiry + revocation); library delete removes its member rows.
- [x] Decision (Decision): the visibility path gets synchronous prepared-SQL lookups (`getLibrarySync`, `getMemberSync`) on the existing `DatabaseSync` handle instead of awaiting the async proxy; rationale: `isVisible`/`libFor` are synchronous, and the sync lockout upsert is the precedent. Alternative (make the whole request path async) rejected as a wide refactor.
- [x] Add (Add) `importLibraries()`: idempotent upsert by `libraryId`; `name=library name`, `corpusPath=storage.location`, `indexPath=index.path`, `rootPath=dirname(corpusPath)`, `telemetryPath=<root>/telemetry`, `profile`, normalized `accessDefault` (`true|false -> allow|deny`); readers become member `allow` rows only for existing users, otherwise a reported warning; departments are reported as unmigrated. No duplicate-id branch (the YAML loader already rejects duplicates).
- [x] Fix (Fix) `libraryId` validation on import and save with the library id rule (no `/`, `\`, `..`, leading/trailing space).
- [x] Proof (Proof): table/unique-key tests, CRUD round-trips, member upsert, cascade delete, import twice -> no change, import never deletes, boolean normalization, invalid id rejection, and no `tokenHash` in any projection.

- [x] Add (Add) `RegistryOps` receives the loaded `LibraryRegistry` so `NopKmsLibrary__importFromYaml()` reads it without a new argument.

- [x] Add (Add) `ResolvedSession` carries `userName` and `deptId`; the gate sets `authedDepartments=[deptId]`; YAML readers match `userName`, departments match `deptId`, and imported readers resolve `userName -> userId`.
- [x] Add (Add) `recordLibraryApprovalWorkitem(libraryId, corpusPath, operation, identity)` writes the stable-key workitem for DB-only libraries (the YAML helper returns null without a YAML row).
- [x] Fix (Fix) lifecycle and references: `NopKmsLibrary.status=0` denies access in the verdict; `__delete` hard-deletes the row and its members; `__update` rejects a changed `libraryId`; member save and token mint validate that the referenced library/user exists and is enabled; `findPage` accepts only whitelisted filter/orderBy columns (library: libraryId,name,status,createTime,updateTime; token: tokenId,userId,label,expireAt,revokedAt,createTime).

Exit Criteria:

- [x] Re-running the import changes no row and removes no library.
- [x] No returning path exposes `tokenHash` or a plaintext token.

## Phase 2 — NopKms Operations

Targets: `tools/knowledge-query/src/registry-ops.ts`, `tools/knowledge-query/tests/kms-library.test.ts`, `tools/knowledge-query/tests/kms-token.test.ts`, `tools/knowledge-query/tests/login-api.test.ts`, `tools/knowledge-query/tests/user-api.test.ts`

- [x] Add (Add) `NopKmsLibrary__findPage(query)`, `__get(id)`, `__save(data)` (caller-supplied id allowed; creates the library root directories), `__update(id,data)`, `__delete(id) -> boolean`, `__importFromYaml() -> {imported, skipped, warnings}`; a missing library is `nop.err.kq.library-not-found`, a duplicate id is `nop.err.kq.search.invalid-parameter`.
- [x] Add (Add) `NopKmsLibraryMember__save(libraryId,userId,accessLevel)` (upsert), `__delete(libraryId,userId) -> boolean`.
- [x] Add (Add) `NopKmsApiToken__findPage(query)`, `__mint(label,userId?,roleIds?,expireAt?)` -> `{token, apiToken}` (plaintext once; `roleIds` must be an array of strings, `expireAt` epoch ms or null), `__revoke(tokenId) -> boolean`.
- [x] Add (Add) a pure `libraryAccessVerdict(libraryId, principal)` (admin -> allow; member row -> level; YAML readers/departments -> allow; else `accessDefault`; no library row -> YAML policy) and an enforcing `enforceLibraryAccess` that only adds the approval workitem.
- [x] Proof (Proof): CRUD and validation failures, member verdict matrix, admin override, YAML additional allow, token mint/resolve/expiry/revocation, import operation, and `require-approval` writing one stable-key workitem.

Exit Criteria:

- [x] Every operation has the request/response shape from the owner doc.
- [x] The pure verdict writes nothing; the enforcing path writes at most one workitem.

## Phase 3 — Canonical `/r/` Wiring, Gate Resolution And Conformance

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/tests/auth-gate.test.ts`, `tools/knowledge-query/tests/conformance.test.ts`, `tools/knowledge-query/tests/fixtures/conformance-cases.yaml`

- [x] Add (Add) `serveRpc` branches for all `NopKms*` operations through `registry-ops`.
- [x] Fix (Fix) `requiredRpcScope`: every `NopKmsLibrary*`, `NopKmsLibraryMember*` and `NopKmsApiToken*` operation -> `admin` (explicit BizObj-prefixed matches).
- [x] Fix (Fix) the gate: after sessions, resolve `NopKmsApiToken` (hashed, unexpired, unrevoked); a user-owned token sets `authedUserId` from `userId` and enforces the owner's `status/delFlag/expireAt`, a userless token gets identity `tokenId` with no user; role ids map to scopes like user roles.
- [x] Fix (Fix) `enforceVisibility`/`isVisible`: when a `NopKmsLibrary` row exists, use `libraryAccessVerdict` (pure for `__libraries`/`__route`, enforcing for data operations); otherwise keep the YAML policy. `__libraries` reports the effective `access` object (`default` from the library or YAML, plus YAML `readers`/`departments`).
- [x] Fix (Fix) `rpcGraph` and the graph branches enforce the library verdict (and the token allowlist) before loading a named library's graph; add a deny test for `__graphNeighbors`/`__graphPath`.
- [x] Fix (Fix) register `nop.err.kq.library-not-found` (404) and every other new KMS code in `RPC_ERRORS`/`rpcHttpStatus`; unknown codes must never fall through to 500.
- [x] Fix (Fix) conformance: seed the YAML `default` library as a NopKmsLibrary row plus a member and a machine token with id substitutions (or capture ids from ordered save cases), document the fixture registry for `KQS_CONFORMANCE_BASE` runs, and add envelope + `@selection` + unknown-field cases per new branch.
- [x] Proof (Proof): `pnpm -C tools/knowledge-query exec node --test tests/auth-gate.test.ts tests/conformance.test.ts`; disabled owner -> 401, member allow/deny/approval, `__libraries` consistent, YAML fallback, expired machine token -> 401.

Exit Criteria:

- [x] The coverage gate passes with every new branch represented.
- [x] A refused request never falls back to another library's index.

## Phase 4 — Owner Docs, Log And Regression Baseline

Targets: `docs/architecture/api-response-conventions.md`, `docs/architecture/knowledge-query.md`, `docs/design/library-registry-and-access-design.md`, `docs/design/roles-and-permissions.md`, `docs/logs/2026/12-18.md`

- [x] Fix (Fix) remove the stale `AuthApi__*`/`UserApi__*`/`ProjectApi__*`/`ApiTokenApi__*` rows and the `/auth/*` `/admin/api/*` prose from the API owner doc, then add the `NopKms*` operations and their KMS extension error codes with HTTP status.
- [x] Add (Add) the membership/access rules to `knowledge-query.md` and `roles-and-permissions.md` (current-tense).
- [x] Add (Add) one log entry for the slice.
- [x] Proof (Proof): record the three `verify` commands in `## Verification`, then the full suite with remaining baseline failures listed.
- [x] Proof (Proof): `node tools/check-doc-references.mjs`, `node tools/check-doc-timeliness.mjs`, `node tools/check-docs-garbled.mjs`.

- [x] Fix (Fix) precedence: `status=0` denies before any admin allow (test admin + disabled); the gate records `authedUserName` and a machine token's owner `userName`/`deptId`.
- [x] Decision (Decision): imported reader member rows are not reconciled with later YAML removals; revocation is `NopKmsLibraryMember__delete`. `NopKmsLibrary__save` requires `name`+`rootPath` and re-derives paths on update; `importFromYaml.skipped` counts entries already present with equal values.
- [x] Proof (Proof): conformance delete cases use a disposable library id, never the seeded `default`; `test-kms` covers the new suites (typecheck also covers them).

Exit Criteria:

- [x] `typecheck` -> `pnpm -C tools/knowledge-query run typecheck`
- [x] `test-kms` -> `pnpm -C tools/knowledge-query exec node --test tests/registry.test.ts tests/kms-library.test.ts tests/kms-token.test.ts`
- [x] `test-conformance` -> `pnpm -C tools/knowledge-query exec node --test tests/auth-gate.test.ts tests/conformance.test.ts`
- [x] Full-suite results keep only the documented pre-existing failures, listed explicitly.

## Draft Review Record

- dispatch review #review-20261218-2200-nopkms-library-registry-plan-1-3a5f9c21 to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 1，共识 rejected #review-20261218-2200-nopkms-library-registry-plan-1-3a5f9c21
- dispatch review #review-20261218-2200-nopkms-library-registry-plan-2-6b2e8d14 to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 2，共识 rejected #review-20261218-2200-nopkms-library-registry-plan-2-6b2e8d14
- dispatch review #review-20261218-2200-nopkms-library-registry-plan-3-5e9b1f7a to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 3，共识 rejected #review-20261218-2200-nopkms-library-registry-plan-3-5e9b1f7a
- dispatch review #review-20261218-2200-nopkms-library-registry-plan-4-9f1c3e70 to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 4，共识 rejected #review-20261218-2200-nopkms-library-registry-plan-4-9f1c3e70
- dispatch review #review-20261218-2200-nopkms-library-registry-plan-5-b7d4e2a9 to ses_d78ae82b7ffej3eNF1Ky20grAm
- 2026-12-18：iteration 5，共识 passes draft review #review-20261218-2200-nopkms-library-registry-plan-5-b7d4e2a9

## Execution

- Executor: ses_d78218106ffeB0x639jJdtwRN5

## Verification

- pass typecheck exec-20261218-1 exit=0
- pass test-kms exec-20261218-2 exit=0
- pass test-conformance exec-20261218-3 exit=0
- full-suite exec-20261218-4 exit=1 (535 tests, 522 pass, 13 documented pre-existing failures: baseline setup + baseline #1-#10, MCP handshake, legacy golden contract)

## Closure

- dispatch audit #audit-20261218-2200-2026-12-18-2200-nopkms-library-registry-plan-1-b7e2c4a1 to ses_d7804f9b8ffeKRnd1tUTVnbzK8
- accepted #audit-20261218-2200-2026-12-18-2200-nopkms-library-registry-plan-1-b7e2c4a1: independently verified live code (nop_kms_* schema/unique tokenHash/member index, idempotent non-deleting YAML import, Nop CRUD ops with admin scope, status=0-before-admin verdict, single stable-key approval workitem, hashed machine-token mint/resolve/expiry/revocation and owner-state gate, 404 library-not-found, conformance coverage incl. disposable delete id) and re-ran every command: typecheck exit=0; registry+kms-library+kms-token 22/22 pass exit=0; auth-gate+conformance 72/72 pass exit=0; check-doc-references and check-doc-timeliness exit=0; full suite exit=1 with exactly the 13 documented pre-existing failures (baseline setup, baseline #1-#10, MCP handshake, legacy golden).

## Deferred But Adjudicated

### Retiring the YAML library registry

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the import proves parity first; retiring the YAML routing input is safe only after a complete-import check.
- Successor Required: `yes`

### Console library/login UI and MFA

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the API contract is the delivered surface; the console and MFA are independent nop-auth capabilities.
- Successor Required: `yes`
