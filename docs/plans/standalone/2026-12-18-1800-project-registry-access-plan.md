---
status: cancelled
mission: standalone
work-item: local:project-registry-access
verify: [test, typecheck]
---

# 2026-12-18 Project Registry, Tokens With Expiry, Admin API

> Source: user request to register projects by directory, store processed results with the project, use SQLite, and adopt a future-proof JS ORM + web framework, with permissions and expiring tokens.
> Related: `docs/design/library-registry-and-access-design.md`, `docs/architecture/knowledge-query.md`, `docs/design/roles-and-permissions.md`

## Current Baseline

- Library registry is versioned YAML (`tools/knowledge-query/libraries.yaml`) loaded by
  `src/library.ts`; named libraries bind `index-data/<library>/kb.sqlite`.
- Access is library-level `allow|deny|require-approval` plus readers/departments (WI8,
  `src/library.ts` `checkVisibility`).
- Server auth is `server.auth-token` (single) or `server.auth-tokens` (`{token, scopes,
  departments}`) in `src/config.ts`; the gate is in `src/http.ts` around the pre-dispatch block.
- No token expiry, no registry database, no admin API; `node:sqlite` is the SQLite driver;
  Node 25.3.0.
- `docs/design/roles-and-permissions.md` is an unfilled template.

## Goals

- SQLite-backed project registry (Drizzle over `node:sqlite`) storing projects, users,
  hashed API tokens with optional expiry/revocation, and per-token project allowlists.
- Hono admin sub-app for project and token management, mounted in the existing server.
- Auth gate resolves DB tokens after config tokens, rejecting expired/revoked tokens.
- Tests prove hashing, expiry, revocation, project scoping and admin override.
- Owner docs updated; YAML registry and legacy behavior unchanged when the feature is off.

## Non-Goals

- No login UI, OAuth, federation, or rewrite of the existing HTTP server/pipeline.
- No change to the retrieval ranking or `state.yaml` contract.
- No automatic YAML-to-DB migration runner in this slice (loader function only).

## Task Route

- Type: `app-layer design change` plus `architecture change` (auth/integration surface)
- Owner Docs: `docs/design/library-registry-and-access-design.md`, `docs/architecture/knowledge-query.md`, `docs/design/roles-and-permissions.md`
- Skill Selection Basis: `Skill: none`; follows `plan-authoring-and-execution.md`, `coding-conventions.md`, `log-writing.md`.

## Infrastructure And Config Prereqs

- New deps installed in `tools/knowledge-query`: `drizzle-orm`, `hono`, `@hono/node-server`
  (dev: `drizzle-kit`).
- `server.registry-db` optional path; absent = feature off, current behavior byte-stable.

## Phase 1 — Registry Schema And Repository

Targets: `tools/knowledge-query/src/registry-schema.ts`, `tools/knowledge-query/src/registry-db.ts`

- [x] Add (Add) Drizzle `sqlite-core` schema for `projects`, `users`, `api_tokens`, `token_projects`.
- [x] Add (Add) repository over `node:sqlite` via Drizzle `sqlite-proxy`: open/ensure schema; `upsertProject`, `listProjects`, `createUser`, `mintToken` (returns plaintext once, stores sha256), `revokeToken`, `resolveToken` (expiry/revocation aware), `tokenProjects`.
- [x] Proof: unit test over a temp DB file covers mint/resolve/reject paths.

Exit Criteria:

- [x] Plaintext token is never persisted; expired/revoked tokens resolve to null.
- [x] No owner-doc update required in this phase.

## Phase 2 — Hono Admin API

Targets: `tools/knowledge-query/src/admin-api.ts`

- [x] Add (Add) Hono app: `GET/POST /admin/api/projects`, `GET /admin/api/tokens`, `POST /admin/api/tokens`, `DELETE /admin/api/tokens/:id`, `GET /admin/api/users`, `POST /admin/api/users`.
- [x] Proof: tests through `app.fetch` (no socket) for create/list/revoke and validation errors.

Exit Criteria:

- [x] Admin routes reject unauthenticated calls and validate input deterministically.
- [x] No owner-doc update required in this phase.

## Phase 3 — Auth Gate Integration

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/config.ts`

- [x] Add (Add) optional `server.registry-db` config validation and registry handle in service state.
- [x] Fix (Fix) auth gate: after config tokens, resolve DB token; populate identity/scopes/departments; org/project allowlist enforced in the visibility path.
- [x] Proof: integration test proves an expired DB token is 401 and a valid one carries its scopes.

Exit Criteria:

- [x] Feature off (no `registry-db`) leaves existing tests byte-identical.
- [x] Mount the Hono admin app at `/admin/api/*` without changing other routes.

## Phase 4 — Owner Docs And Log

Targets: `docs/architecture/knowledge-query.md`, `docs/design/roles-and-permissions.md`, `docs/logs/2026/12-18.md`

- [x] Add (Add) registry database + token expiry to the knowledge-query owner doc.
- [x] Add (Add) fill `roles-and-permissions.md` with the delivered role/token/visibility model.
- [x] Add (Add) one log entry for this slice.
- [x] Proof (Proof): `pnpm -C tools/knowledge-query test` and `pnpm -C tools/knowledge-query run typecheck` exit 0.

Exit Criteria:

- [x] Owner docs current-tense and consistent with code.
- [x] Doc hygiene checks exit 0.

## Draft Review Record

## Verification

- pass test 20261218-1800-exec exit=0
- pass typecheck 20261218-1800-exec exit=0

## Closure

## Deferred But Adjudicated

### Full user account system and login

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: identity stays bearer-token based per the design; a login/account system is a separate ask-first auth decision.
- Successor Required: `yes`

### Adjudication (AUD-10)

- Ruling: `cancelled` (terminal; never revived). The plan was fully checked with verification lines yet remained `draft` with no executor, draft-review or closure receipts, so its pass lines never constituted acceptance.
- Reason: its planned implementation path (`tools/knowledge-query/src/admin-api.ts`, Hono / `@hono/node-server` dependencies) does not exist in the delivered codebase. The delivered registry and token capabilities live in `tools/knowledge-query/src/registry-schema.ts`, `registry-db.ts` and `registry-ops.ts` with canonical `/r/` dispatch, documented in `docs/design/library-registry-and-access-design.md` and closed under `docs/roadmaps/kms-improvement-roadmap.md` WI1/WI2/WI8; `docs/design/roles-and-permissions.md` is filled.
- Successor: no reopening of this draft; a new independently reviewed plan is required if an Hono admin surface is ever desired.
