# Project Registry And Access Design

## Purpose

Own the contract for **project registration, on-disk data layering, and access control** of
`nop-app-kms`: how a project (a named document collection) is registered, where its artifacts
live, how a caller selects one at request time, and how users, project-scoped expiring tokens
and permissions are modeled.

Boundaries: the query/retrieval pipeline stays owned by `docs/architecture/knowledge-query.md`;
canonical operations and `ApiResponse`/`@selection` stay owned by
`docs/architecture/api-response-conventions.md`; the role model summary stays in
`docs/design/roles-and-permissions.md`; the decision-model adapter seam is
`docs/design/decision-model-adapter-design.md`.

## Terminology

- **Project** = **library** = **subdomain**: one named document collection with one corpus,
  one index, one access boundary. `library` is the registry/wire term; `subdomain` is the
  product term used in `docs/design/kms-improvement-design.md`. They are the same object.
- **Registry**: the authority mapping project id -> corpus path, index path, profile, access
  policy. Today a versioned YAML file (`tools/knowledge-query/libraries.yaml`); this design adds
  a SQLite-backed registry as the migration target already named in
  `docs/architecture/knowledge-query.md` §Library Registry.

## Data Layering (one project root, role-separated subdirectories)

A project is self-contained under one root. Artifacts are separated **by role**, not dumped in
one directory, so a corpus walk never sees index or telemetry files.

```text
<projectRoot>/
  corpus/        # source documents + analyzed/ workdirs (state.yaml is the authority)
  index/         # kb.sqlite: disposable, rebuildable retrieval index (vectors inside)
  telemetry/     # cost.jsonl and other append-only per-project records
  registry/      # optional per-project registry export; the live authority is the DB below
```

Rules:

1. **Authoritative processed state (`corpus/`)** lives with the project. It is expensive
   (MinerU conversion + LLM summaries) and must survive index rebuilds.
2. **The index (`index/`) lives with the project but is disposable.** It is rebuilt from
   `corpus/` at any time; it is never treated as source of truth.
3. **Telemetry lives with the project**, and may additionally be aggregated for a global view.
4. **Shared machine infrastructure stays centralized and is never copied per project**: model
   weights, Hugging Face / MinerU model caches, oMLX SSD KV cache. These are machine-level
   resources shared by every project.
5. **The registry lives centrally** (database below), because it is the discovery entry point;
   a registry stored only inside a project cannot list the other projects.
6. Relative paths in registry entries resolve against the repo root for corpus and the package
   root for index (existing behavior); absolute paths are preferred for project roots.

Rationale versus a fully centralized store: project-adjacent storage gives a natural
permission boundary, per-project backup/migration/deletion in one operation, an isolated
failure domain (one corrupt index affects one project), and matches the deliberate
one-library-per-request narrowing (federation is deferred). The cost is that index schema
upgrades must iterate registered projects; the registry is the inventory that makes that a
scripted operation.

## Registry Database

Embedded **SQLite** (the same engine and driver as the retrieval index: built-in
`node:sqlite`). The database file defaults to `<packageRoot>/index-data/registry.sqlite` and is
overridable with `server.registry-db`.

Schema (Drizzle `sqlite-core` definitions in code):

| Table | Columns | Notes |
| --- | --- | --- |
| `projects` | `id TEXT PK`, `name`, `description`, `root TEXT`, `corpus_path`, `index_path`, `telemetry_path`, `profile`, `access_default`, `created_at`, `updated_at` | one row per registered project; paths derived from `root` unless overridden |
| `users` | `id TEXT PK`, `name`, `departments TEXT` (JSON array), `created_at` | identity records; no password material here |
| `api_tokens` | `id TEXT PK`, `token_hash TEXT UNIQUE`, `label`, `owner TEXT`, `scopes TEXT` (JSON array), `departments TEXT` (JSON array), `expires_at INTEGER NULL`, `revoked_at INTEGER NULL`, `created_at`, `last_used_at` | only the SHA-256 hash is stored; plaintext is returned once at creation |
| `token_projects` | `token_id TEXT`, `project_id TEXT`, `PRIMARY KEY(token_id, project_id)` | per-token project allowlist; empty = no project restriction (registry access policy still applies) |

Indexes: `api_tokens(token_hash)` unique, `token_projects(project_id)`.

## Identity, Tokens And Expiry

- A bearer token is the caller identity today (`http.ts` auth gate). A token entry carries
  `scopes` (`search|deepsearch|graph|domain|admin`), `departments`, optional `projects`, and
  optional `expires_at`.
- **Tokens are stored hashed** (SHA-256). The plaintext is shown once when minted and never
  persisted.
- **Expiry**: a token whose `expires_at` is in the past is rejected exactly like an unknown
  token (401). A revoked token (`revoked_at` set) is rejected the same way.
- Resolution order at the auth gate: existing `server.auth-tokens` config entries first (kept
  for compatibility), then the registry database when `server.registry-db` is configured.
  The legacy single `auth-token`/env token keeps full access.
- `last_used_at` is best-effort bookkeeping, never an authorization input.

## Permission Resolution

For a request naming project `p` by caller `c`:

1. Authenticate `c` (token valid, not expired, not revoked) -> else 401.
2. Token project allowlist: if `token_projects` has rows for the token and `p` is absent -> deny.
3. Registry access policy (`access_default` `allow|deny|require-approval`, plus readers and
   departments) via the existing `checkVisibility` -> `allow|deny|require-approval`.
4. `admin` scope overrides a denied/approval-gated project (operator override, existing rule).
5. `require-approval` records a workitem and refuses the request until ruled.

This preserves the delivered WI8 semantics and adds only the token-level project allowlist and
expiry.

## Technology Decisions

### Database: SQLite (keep)

Chosen for a local, single-machine, embedded deployment. Alternatives and why they lose here:

- **PostgreSQL**: a server to operate; wins only when many remote writers need one shared store.
  The Drizzle seam keeps a later migration to Postgres possible.
- **DuckDB**: analytical columnar engine; poor fit for small OLTP registry rows.
- **JSON/YAML files**: no transactions, no concurrent-writer safety, no partial indexes.
- **Embedded KV (LMDB/RocksDB)**: no SQL/ad-hoc queries for an admin surface.

SQLite gives ACID, FTS5 (already used by the retrieval index), a single-file backup unit, and
zero operational overhead.

### ORM: Drizzle ORM

TypeScript-first, SQL-transparent schema-as-code, generated plain-SQL migrations
(`drizzle-kit`), and first-class SQLite + Postgres dialects. Alternatives: Prisma (engine
binary + codegen, heavier runtime), TypeORM/Sequelize (declining maintenance), Kysely (a query
builder, not an ORM).

Driver note: Drizzle 0.45 has no native `node:sqlite` driver. This design uses Drizzle's
`sqlite-proxy` dialect over the built-in `node:sqlite` `DatabaseSync`, keeping zero native
dependencies. If proxy limitations (notably multi-statement transactions) block a required
write path, the fallback is Drizzle's `better-sqlite3` driver for the registry database only;
the retrieval index stays on `node:sqlite`.

### Web framework: Hono

Runtime-agnostic (Node/Bun/Workers/Deno), tiny, fast, typed routing with middleware. It mounts
into the existing hand-written `node:http` server through `@hono/node-server`'s
`getRequestListener`, so the 3403-line server is not rewritten; only the new admin surface is
added. Alternatives: Fastify (mature but Node-only and heavier), Express (declining), Koa
(niche), Elysia (Bun-first).

## Migration

1. Existing YAML registry and built-in default library keep working unchanged.
2. A loader imports YAML registry entries into `projects` (id, corpus, index, profile, access).
3. When `server.registry-db` is set, the database is the authority for tokens; the YAML stays
   the corpus/index routing authority until a follow-up retires it.
4. Rollback: unset `server.registry-db`; config-based behavior is unchanged.

## Non-Goals

- No user login/password UI; identity remains bearer-token based.
- No multi-project federation: a request still names exactly one project.
- No remote/multi-tenant deployment or OAuth.
- No rewrite of the existing HTTP server or the retrieval pipeline.

## Verification

- Unit tests over a temporary SQLite file: project upsert/list, token mint hashes (plaintext not
  stored), expired/revoked/unknown tokens all reject, valid token resolves scopes/projects,
  project allowlist denial, admin override.
- Hono admin routes tested through `app.fetch` (no real socket): create project, mint token,
  revoke token, list.
- Auth-gate integration: an expired DB token yields 401, a valid one yields the scoped identity.
- `pnpm -C tools/knowledge-query test` and `pnpm -C tools/knowledge-query run typecheck` exit 0.
