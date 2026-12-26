# API Response Conventions（Java 兼容的线协议）

> Normative owner doc for every HTTP/RPC surface of the unified KMS app: `packages/kms-search`
> (canonical `/r/NopKmsSearchApi__*`, `/r/NopKmsWikiApi__*` and the preserved
> LoginApi/NopAuth*/NopKmsLibrary*/NopKmsApiToken families) AND `packages/kms-ingest`
> (canonical `/r/NopKmsIngestApi__*`, error namespace `nop.err.kms.ingest.*`, binary pair
> `/f/upload` + `/f/download/{fileId}` per docs/analysis/2026-12-26-nopfile-contract-research.md).
> The legacy unversioned routes are removed (M2-WI2 zero-compat); the canonical surface is the
> only surface, and the merged `/openapi.json` of the unified app is its machine-readable projection.
> The TypeScript server is the current implementation; a Java server replaces it in a later version.
> The wire contract defined here is language-neutral and must not change when the implementation language changes.

## 1. Principle

- There is **one canonical operation surface**: `/r/{BizObj}__{method}` (GET for queries, POST for mutations/queries with a body), using the same `operationName` as GraphQL.
- With M2-WI2 zero-compat the canonical surface is the ONLY HTTP surface: `/search` and `/v1/*` are removed, and the canonical
  operations of both sides (ingest `NopKmsIngestApi__*`, search `NopKmsSearchApi__*` / `NopKmsWikiApi__*`, plus the preserved
  LoginApi/NopAuth*/NopKmsLibrary*/NopKmsApiToken families and the `/f/` binary pair) are served by the ONE unified app
  (`packages/kms-app`, deployment artifact via workspace `pnpm pack:dist` at `~/nop-dist/nop-app-kms/`) under one token.
  MCP tools remain a read-only adapter over the same query engine; they are not a parallel contract and must not drift from
  the canonical operations.
- Request and response DTOs are typed beans, not ad-hoc maps. Define them once in a language-neutral form; implement in TypeScript now and Java later.
- A response carries as many **optional structural attributes** as the caller asks for; content completeness is a selection decision, not a separate endpoint.

## 2. Response envelope (`ApiResponse`)

Alien to ad-hoc wrappers; match the nop-entropy `io.nop.api.core.beans.ApiResponse` shape exactly:

```json
// success — status=0, only data is populated; code/msg are absent
{ "status": 0, "data": { ... } }

// failure — status=-1, code and msg are populated; data is absent
{ "status": -1, "code": "nop.err.kq.search.invalid-selection", "msg": "Unknown selection field: bogus" }
```

- `status = 0` (`ApiConstants.API_STATUS_OK`) means success; `status = -1` (`API_STATUS_FAIL`) means a business failure. `code` / `msg` are omitted on success; no success toast fields (`msg`, `message`, `description`) in the business bean.
- A business-expected failure is expressed by `status=-1` plus `code` / `msg`, never by embedding `success` / `errorCode` / `errorMsg` inside `data`, and never by an accidental HTTP 500. The framework maps `status` to the HTTP status; `httpStatus` is transport metadata and is not serialized to clients.
- Request bodies are **flat**: parameters are top-level keys. Do not wrap them in `data` (a legacy mistake that nop-entropy explicitly rejects).
- Fail-fast / let-it-crash: internal functions throw; only the HTTP/RPC boundary catches and converts an exception into `ApiResponse`. Do not turn exceptions into `null` / boolean / failure beans, and do not catch-and-log without rethrow or a logged throwable. Error messages are English.

## 3. Operation names

| Operation (`/r/{operationName}`) | Legacy routes | Purpose |
| --- | --- | --- |
| `NopKmsSearchApi__search` | `GET/POST /search`, `/v1/search` | ranked hits + optional structural attributes |
| `NopKmsSearchApi__deepsearch` | `POST /deepsearch`, `/v1/deepsearch` | cited analysis answer + evidence ledger |
| `NopKmsSearchApi__synthesize` | — (new) | answer synthesis over retrieved evidence: `mode=compact|refine|tree`, `source=text|chapterText`, `limit` |
| `NopKmsSearchApi__readChapter` | `GET /chapter`, `/v1/chapter` | full chapter Markdown from the authoritative workdir |
| `NopKmsSearchApi__graphNeighbors` | `GET /v1/graph/neighbors` | typed-graph BFS neighbours |
| `NopKmsSearchApi__graphPath` | `GET /v1/graph/path` | typed-graph shortest path |
| `NopKmsSearchApi__stats` | `GET /stats`, `/v1/stats` | index/health statistics |
| `NopKmsSearchApi__libraries` | — (new, delivered) | registered libraries visible to the caller: `default` plus `libraries[{id,name,description,profile,access,indexReady}]`; does not take a `library` argument |
| `NopKmsSearchApi__evaluate` | — (new) | batch retrieval evaluation: `cases[{q,gold,anchors}]`, `limit`, `k`; returns `cases` + `aggregate` metrics |
| `NopKmsSearchApi__claims` | — (new, delivered) | library-scoped atomic claims with located evidence; `id,claimKey,statement,evidence,status,label,source,compileKey` |
| `NopKmsSearchApi__lineage` | — (new, delivered) | library-scoped claim→evidence URI→page span resolution; explicit missing/stale report |
| `NopKmsSearchApi__compileStatus` | — (new, delivered) | compile fingerprint verdict with named drift inputs and opt-in chapter hash diff |
| `NopKmsSearchApi__events` | — (new, delivered) | append-only event records from `telemetry/<library>/events.jsonl` |
| `NopKmsSearchApi__cost` | — (new, delivered) | cost ledger from `telemetry/<library>/cost.jsonl`, incl. zero-cost deterministic rows |
| `NopKmsSearchApi__route` | — (new, delivered) | front-door scope decision with deterministic fallback; library-exempt, `q` only |
| `NopKmsSearchApi__domain` | `GET /domain/*`, `/v1/domain/*` | glossary / bilingual terms / concept map |
| `NopKmsSearchApi__reindex` | `POST /admin/reindex` | rebuild the disposable index |
| `LoginApi__login` | `/r/` only (Nop canonical, public) | `principalId` + `principalSecret` -> `LoginResult` (access/refresh tokens, `expiresIn` in seconds) |
| `LoginApi__logout` | `/r/` only (Nop canonical, public) | `accessToken` -> `null`; marks `logoutTime`/`logoutType` on the session row |
| `LoginApi__refreshToken` | `/r/` only (Nop canonical, public) | `refreshToken` -> rotated tokens in the same session row |
| `LoginApi__getLoginUserInfo` | `/r/` only (Nop canonical, public) | `accessToken` -> `LoginUserInfo` |
| `NopAuthUser__findPage` / `__get` | `/r/` only (Nop canonical) | admin page / self-or-admin single user; beans never carry `password` or `salt` |
| `NopAuthUser__save` / `__update` / `__delete` | `/r/` only (Nop canonical) | admin CRUD; `update` rejects `password`/`salt`, `delete` is logical and returns boolean |
| `NopAuthUser__changeSelfPassword` / `__resetUserPassword` | `/r/` only (Nop canonical) | self-service (keeps the current session) / admin reset (clears all sessions) |
| `NopAuthUserRole__save` / `__delete` | `/r/` only (Nop canonical) | admin role grants (`userId`, `roleId`); the `admin` role grants the `admin` scope |
| `NopKmsLibrary__findPage` / `__get` / `__save` / `__update` / `__delete` / `__importFromYaml` | `/r/` only (Nop canonical) | admin library-registry CRUD over `NopKmsLibrary`; `__importFromYaml` upserts the YAML registry idempotently and never deletes |
| `NopKmsLibraryMember__save` / `__delete` | `/r/` only (Nop canonical) | admin membership upsert (`libraryId`, `userId`, `accessLevel`) / delete |
| `NopKmsApiToken__findPage` / `__mint` / `__revoke` | `/r/` only (Nop canonical) | admin machine-token page / mint (plaintext returned once) / revoke |
| `NopKmsWikiApi__pages` | — (new, delivered) | library-scoped published wiki pages only: `library`, optional `target`; `{library,pages[],total}` |
| `NopKmsWikiApi__page` | — (new, delivered) | one published wiki page by `key` or `target`+`page`; explicit `not-found` / `unpublished` reasons |
| `NopKmsWikiApi__wikiStatus` | — (new, delivered) | published wiki status: `pageCount`, `trustDistribution`, `compileKey`, `sourceKernel`, per-target detail |
| `NopKmsSearchApi__traceability` | `GET /v1/traceability/requirement` (`?requirementId=` or `?requirementKey=`, exactly one; frozen by-id `GET /v1/traceability/requirement/{id}` kept) | chain query for one requirement — by version id or by T1 logical key resolved to its accepted version: legs + typed gaps + real-leg coverage + `requirementKey?`/`versionState` + T2 `verification` (`tests[]` deduped by objectId with the v1/legacy `rawEvidence` rules, `outcomes` histogram; field registration only — no new error codes; `coverage.verified` semantics unchanged, `verified=true` never means tests passed) + optional T6 `acceptanceRefs` (the declared acceptance denominator echoed verbatim from the requirement object's metadata, UTF-8 sorted; field registration only — no new error codes; absent when the requirement declares no sidecar, never faked with an empty array) + T3 `confirmation` (`{targetRequirementId, requirementKey?, state ∈ confirmed|partial|unconfirmed|conflict, confirmedRefs, unconfirmedRefs, conflicts[], latest[]}` derived at query time from stored `confirmation-v1` objects; field registration only — no new error codes) + T3 `reviewState ∈ current|pending-review|unconfirmed|conflict` |
| `NopKmsSearchApi__traceabilityGaps` | `GET /v1/traceability/gaps?kind=...` | WI8 per-requirement gap report; optional `kind` filter over the closed gap union; rows carry the T3-derived `reviewState`/`confirmationState` pair (field registration only — no new error codes) |
| `NopKmsSearchApi__symbolTrace` | `GET /v1/traceability/symbol/{ref}` | T8 reverse trace: objects anchoring or linking to a `nop-code:`/`vfs:` ref or ko id; stored-anchor legs carry `anchorKind`/`anchorStatus`/`reason` and the `<anchorKind>-anchor` leg name, resolved per scheme through the injected resolver seams; top-level `gaps[]` is always present (unresolved → `unresolved-link`, degraded → `degraded-anchor`) |
| `NopKmsSearchApi__impactAnalysis` | `GET /v1/traceability/impact` (`refs=<percent-encoded>` repeated query parameters, `style: form, explode: true`, each ref encoded individually; optional `depth=` integer 1..3) | T4 impact analysis (requirements-traceability design §5.5): request `{refs: string[], depth?: integer}` — `refs` entries must be `nop-code:<symbolId>` or `vfs:<path>`, deduped and UTF-8 sorted, echoed as `refs`; empty array / foreign scheme (incl. `ko_`/`requirement:`) / non-integer or out-of-range `depth` → `nop.err.kq.search.invalid-parameter` with `errors.field`; format-legal refs with no match or unresolved anchors land in `gaps[]` with HTTP 200. Response `{refs, affectedRequirements[{requirementId, requirementKey?, via[{kind ∈ anchor\|implements\|affects, ref, sourceObjectId?}]}], dependentRequirements[{requirementId, requirementKey?, viaRequirementId, depth}], regressionTests[{objectId, requirementId, outcome, acs[], rawEvidence}], gaps[], dependencyCycles[][], fingerprintState ∈ absent\|matched\|stale, truncated, warnings[]}` (field registration only — no new error codes); `warnings` always contains `code-graph-edges-may-be-incomplete` and adds `dependency-depth-truncated` when `truncated=true` |
| `NopKmsSearchApi__modelChecks` | `GET /v1/model/checks?tool=&status=&model=` | M-K6 check-result retrieval over the knowledge-object store: optional flat `tool` / `status` / `model` filters; returns `{filters, checks[], counts, total}` |
| `NopKmsSearchApi__derivedKnowledge` | `GET /v1/knowledge/derived?epistemic=&channel=&kind=&subject=&scope=` | M3-WI9 derived-knowledge retrieval over the knowledge-object store: optional flat filters; judgment entries read-only with `actor` / `rationale`; items carry the T5 `unresolvedRefs?` field (failed exact-reference tokens, field registration only — no new error codes) |

`__libraries` is delivered: it returns the registry's `default` id and the visible library beans
with read-only `indexReady` derived from the bound index file, requires the `search` scope, and
supports `@selection` like any other operation.

`NopKmsSearchApi__compileStatus` is delivered: it is library-scoped, requires the `search` scope,
and returns `{library, buildId, fingerprint, verdict, inputs{stored,current}, drift}`. `verdict` is
`unchanged` (no named input differs), `changed` (exactly one input differs), `drift` (two or more
differ, or the stored fingerprint disagrees with the stored inputs), or `incomplete` (metadata
absent — reported as a verdict, not an exception). `drift` names the differing compile inputs in
fixed order: `sourceHash`, `pipelineVersion`, `splitConfigHash`, `promptHashes`, `configSubsetHash`.
A missing index maps to `nop.err.kq.index.not-ready` through the shared library resolution. The
optional `chapterDiff{changed{doc,chapter,old,new},added{doc,chapter,new},removed{doc,chapter,old}}`
attribute is projected only when requested via `include=chapterDiff` or `@selection=chapterDiff`;
it compares recorded `chapter_hashes` with live sidecar `sha256` values and writes no artifact.
Unknown fields in `@selection` still fail with `nop.err.kq.search.invalid-selection`.

`NopKmsSearchApi__events` and `NopKmsSearchApi__cost` are delivered: both are library-scoped,
require the `search` scope, and return `{library, records:[...], total}`. Optional flat arguments
are `limit` (default 100, max 1000), `since` (ISO timestamp) and `outcome` (`ok|error`); `total`
counts all matches before the limit. A library with no telemetry directory returns an empty list,
not an error. Event rows are `{id,ts,traceId,spanId,operation,library,stage,event,outcome,detail}`;
cost rows are `{traceId,library,stage,model,inputTokens,outputTokens,ms,outcome}` with tokens
derived as `ceil(chars/4)` from `LlmCompletion` and explicit zero-cost rows for deterministic
completion. `detail` is a closed map of numeric/boolean values and fixed-enum strings; query text,
document quotes and secret-like keys are dropped before a row reaches disk or a reply.
`@selection=records{...}` projects both operations and unknown fields still fail with
`nop.err.kq.search.invalid-selection`.

`NopKmsSearchApi__route` is delivered: it is library-exempt, takes a flat `q` (or `question`)
argument, and never reads or accepts `library`. It requires the `search` scope and returns
`{library, scope, reason, method, latencyMs, indexCallsSaved}`; `scope` is one of `in-scope`,
`needs-retrieval`, `out-of-scope`, `unsupported` and `method` is `decision` or `fallback`. A question
that matches two subdomains at comparable scores returns `unsupported` with
`nop.err.kq.route.multi-library` (HTTP 400) and makes no index call. Exactly one event is written at
stage `route` to `telemetry/<library>/events.jsonl` with `detail.scope`, `detail.latencyMs` and
`detail.indexCallsSaved`; the generic dispatch completion is suppressed, and no query or document
text is recorded. `@selection` projects the DTO as on any other operation.

`NopKmsSearchApi__claims` is delivered: it is library-scoped, requires the `search` scope, and
reads `claims.yaml` from that library's analyzed corpus root (a missing file returns an empty
list). It returns `{library, claims:[{id,claimKey,statement,evidence,status,label,source,compileKey}], total}`;
each evidence item is `{uri,quote,textHash?}` with an `analyzed://` URI. Only claims that pass the
locate-before-write gate at `exact` or `normalized` mode are stored; fuzzy-only matches and
summary-sourced claims are workitems. `@selection` projects both the claim rows and the top-level
bean, and unknown fields fail with `nop.err.kq.search.invalid-selection`.

`NopKmsSearchApi__lineage` is delivered: it is library-scoped, requires the `search` scope,
and reads `claims.yaml` plus `analyzed/<target>/conversion/full.md` from the selected library's analyzed corpus
root (no index is needed). A request carries a required selector: `claimKey` **or** `uri`,
supplied by the caller from a prior `__claims`/`__synthesize` response; there is no `answerId`
and no standalone answer store in v1. It returns
`{library, chains:[{claim, uri, page, span:{start,end}, text, status}], missing:[{claimKey,uri,reason}], stale:[{claimKey,uri,status}]}`.
A chain's `status` is the resolution verdict `resolved`; each `claim` is the `__claims` bean,
so the claim's own status (including `stale`) lives in `claim.status`. `missing` rows are
objects with a stable `reason` (for example `claim-not-found` or a resolver reason), `stale`
rows carry the claim's stale `status`, and a URI is never resolved by guessing a neighboring
page or another library. `@selection` projects the top-level bean and every nested row, and
unknown fields fail with `nop.err.kq.search.invalid-selection`.

The three `NopKmsWikiApi__*` operations are delivered and read-only: they resolve one
registered library through the same registry/visibility gate as `__claims`, read only that
library's corpus-root wiki artifacts, and require the `search` scope. `__pages` returns
`{library,pages:[{key,target,page,title,text,trust,sourceKernel,compileKey,publishRunId,sourceUri}],total}`
with drafts, traversal and foreign libraries refused. `__page` takes a stable `key` or a
`target` + locked `page` path; a hidden page returns `nop.err.kq.doc.not-found` with
`errors.reason=unpublished`, an absent one with `errors.reason=not-found`, and a missing
selector or unknown library returns `nop.err.kq.search.invalid-parameter`. `__wikiStatus`
returns `{library,pageCount,trustDistribution,compileKey,sourceKernel,targets,indexedChunks}`.
`@selection` projects all three operations and unknown fields fail with
`nop.err.kq.search.invalid-selection`. Generation, check and publication are operator CLI
verbs; no canonical operation exposes them.

The three `NopKmsSearchApi__traceability` / `__traceabilityGaps` / `__symbolTrace`
operations are delivered and read-only (design `docs/design/nop-platform-knowledge-governance-design.md`
§3): they wrap the internal `packages/kms-search/src/traceability.ts` chain API with no
logic moves, take flat arguments (exactly one of `requirementId` / `requirementKey` for the
chain query; optional `kind`; required `ref`), require
the `search` scope, and support `@selection` with the usual unknown-field hard failure
`nop.err.kq.search.invalid-selection`. They read the knowledge-object store configured via
`knowledge-objects.db` / `knowledge-objects.blob-root` (defaults matching the CLI tools:
`index-data/knowledge-objects.sqlite` + `<db dir>/blobs`); an unconfigured or absent store
answers the honest empty envelope (`requirements: []`, `objects: []`, `conflicts: []`,
`unresolvedKeys: []`), never an error, and
the fact is visible at `/health` as `knowledgeObjects: {configured, present}`. A nonexistent
requirement id is the single `nop.err.kq.doc.not-found` (HTTP 404) case; a `requirementKey`
with no accepted version returns the same code with `errors.state: "no-accepted-version"`
when non-accepted records exist (drafts are never guessed into answers); an ambiguous
logical key is `nop.err.kq.traceability.ambiguous-key` (mapped to HTTP 409 on
`/v1/traceability/requirement`) carrying `errors.candidates[]` (UTF-8 sorted accepted
candidate ids) and `errors.reason` (`multiple-accepted-vertices | supersedes-cycle`) — a
conflict is never resolved by a capture-time tiebreak. Each `chain[]` leg carries
`evidenceRefs: string[]` (required, UTF-8 sorted and deduped, `[]` when the leg has no
evidence) aggregating all distinct evidence of the leg's matching links, which merge per
logical key `(direction, source.id?, type, to)` with `resolved` true when any matching link
resolved — unresolved writes still surface in `gaps` link by link; the legacy
`evidence?: string` field stays as the `evidenceRefs[0]` projection (absent when
`evidenceRefs` is empty). Missing chain legs
are typed gaps, never errors, and no response ever claims coverage "complete". `kind` is
validated against the closed WI7 union `unimplemented | untested | unresolved-link |
degraded-anchor` — an unknown value is `nop.err.kq.search.invalid-parameter` carrying
`errors.allowed`; the design §3 wording `stale-anchor` is deliberately not a kind (absent
fingerprint mode reports `degraded-anchor`). `fingerprintState` is `absent` in the shipped
no-resolver mode; `matched`/`stale` activate only through the live WI10 seam. A ref nothing
references returns an empty `objects` array with HTTP 200. The `/v1/traceability/*` routes
are forward-only adapters: they translate path/query parameters and map the canonical codes
onto the `/v1` taxonomy (400 `invalid-parameter` with `detail.field`/`detail.allowed`, 404
`not-found`) and carry no derivation logic of their own.

`NopKmsSearchApi__impactAnalysis` (T4) is delivered on the same terms: read-only,
`search` scope, `@selection` supported, derivation in
`packages/kms-search/src/impact.ts` with the canonical `/r/` operation, the
`/v1/traceability/impact` adapter and the MCP `impact_analysis` tool wrapping it
(parameter parsing and error translation only; the `/v1` adapter reads the repeated
`refs` query parameters with `params.getAll`, each ref decoded exactly once). Parameter
errors reuse `nop.err.kq.search.invalid-parameter` (HTTP 400) carrying
`errors.field: "refs" | "depth"`; an absent store answers the honest empty envelope
(`refs` echoed, all arrays empty, `fingerprintState: "absent"`, `truncated: false`,
`warnings: ["code-graph-edges-may-be-incomplete"]`), never an error.

Every operation in this registry is delivered, including the three read-only wiki operations
and the three WI8 traceability operations; the planned-operation count is **zero**.
The per-operation Java BizModel migration mapping for this registry — BizModel class and method,
annotation, flat request bean, response bean, scope and error codes — lives in
`docs/design/nop-kms-bizmodel-mapping.md`; that document governs the migration, this section
remains the single registry authority.
No standalone `__trace` operation: trace context stays in the `debug` DTO. `__libraries` and
`__route` are library-selection operations and are exempt from the `library` argument; every
other operation — including all three wiki operations — must be library-scoped.

`NopKmsSearchApi__modelChecks` is delivered (M-K6): it is a read-only,
knowledge-object-store operation that requires the `search` scope. It retrieves ingested
check-tool results — state-machine proof checks (the §8 four-state
`PASS | FAIL | NOT-APPLICABLE | VACUOUS-BY-CONSTRUCTION`, verbatim) and consistency
findings (severity `error | warn`, verbatim; the two scales are never folded into each
other) — with optional flat filters `tool` (producer name), `status`, and `model`
(state-machine bean or finding entity). Results enter the store only through the ingest
CLI (committed copies under `docs/reports/model-knowledge-ingestion/`; data-plane
originals live in the gitignored analyzed/ data plane: erp-orm/check-reports/ and
erp-model/consistency-report.json; contract `docs/design/model-check-ingestion.md`), with content-derived
identity that excludes report-level run metadata, so re-ingesting a re-generated report
is a dedup no-op. Unfavorable results are indexed as-is: FAIL checks and error findings
are honest query answers, never beautified or dropped. An absent knowledge-object store,
an un-ingested tool, or a status nothing holds is the honest empty envelope
(`checks: []`, `counts: {}`, `total: 0`) with the per-status `counts` of the filtered
set — never an error; there is no enum gate on `status` at query time.

`NopKmsSearchApi__derivedKnowledge` is delivered (M3-WI9): it is a read-only,
knowledge-object-store operation that requires the `search` scope and answers
`{filters, items, counts{byEpistemic,byChannel}, malformed, skipped, total}` over the
`derived-knowledge` objects written by the M3-WI8 knowledge-report ingest. The optional
flat filters `epistemic` (the closed §2 class set), `channel`
(`checks|facts|signals|judgments`), `kind`, `subject` and `scope` match exactly; an
unknown value is the honest empty set, not an error. `counts` and `total` describe the
filtered set (`total = items.length`), `malformed` counts unparseable body lines and
`skipped` counts objects without a valid `epistemic`/`channel`. `items[]` is
`{objectId, epistemic, channel, kind?, subject?, scope?, question?, verdict?, actor?, rationale?, unresolvedRefs?}`:
judgment rows carry `question`/`verdict`/`actor`/`rationale`, and no query path rewrites
them (judgments are citable, never re-classified). `unresolvedRefs` (T5,
requirements-traceability design §6.1) is the additive field registration for failed
exact-reference tokens — `[{field ∈ subject|derivedFrom|inputs|suggests, token, reason ∈
not-found|no-accepted-version|logical-key-conflict|wrong-target-type, candidates?}]`,
sorted by `(field, token, reason)` — read from the `knowledge_object_unresolved_refs`
table and present only when non-empty; field registration only, no new error codes (a
failed token is a data row, never an error: it produced no link and never fails the
ingest). An absent store is the honest empty envelope, never an error.


Adapters translate legacy parameter names into `SearchRequestBean` / etc. and project the result back to the legacy shape. A legacy client that sends no `@selection` keeps receiving the historical snippet-only payload; an opt-in client can request richer attributes without a version bump.

## 4. `@selection` semantics

- The caller narrows the returned bean graph with `@selection` in the query string or as a body key:
  `GET /r/NopKmsSearchApi__search?q=JSON-CODE&@selection=results{doc,chapterFile,pages,text,chapterText,keywords,summary},total,returned`
- Syntax: comma-separated field paths; `field{subField,...}` for nested beans; absent or `*` means the **default selection**.
- Precedence: explicit request argument > URL path selection > `?@selection=` query parameter (align with `nopRpcResolver.ts`).
- Unknown fields are a hard failure `nop.err.kq.search.invalid-selection`; silently ignoring a misspelled field would hide broken clients.
- `@selection` is not a filter on the search space; it only projects the returned DTO graph. Query filters remain in `filter`.

**Default selection** is agent-safe and small: `results{doc,chapterFile,kind,title,pages,score,textSnippet,summarySnippet,source},total,returned,degraded`. Analysis-grade fields are opt-in.

## 5. Optional structural attributes

`SearchHitBean` exposes the following optional groups. All of them are selected explicitly; nothing is computed unless requested or required by the engine.

| Group | Fields | Meaning / when to request |
| --- | --- | --- |
| identity | `doc`, `library`, `chapterFile`, `kind`, `title`, `score` | provenance and ranking |
| location | `pages`, `pageNumbers`, `breadcrumb`, `source{doc,chapterFile,pages,textHash}` | `pages` keeps the legacy chapter range; `pageNumbers` is the precise page list derived from anchors |
| legacy content | `textSnippet`, `summarySnippet` | ~320 / 240 character windows; default only |
| **full content** | `text` | complete matched sub-chunk (up to `max-chunk-chars`); **required for analysis use cases** |
| **chapter content** | `chapterText` | complete chapter Markdown from the source-of-truth workdir, via `/r/NopKmsSearchApi__readChapter` semantics; analysis-grade context |
| metadata | `summary`, `keywords`, `class`, `aiStatus`, `truncated` | AI-enriched sidecar metadata; explains coverage and truncation |
| neighbours | `neighbors{chapterFile,ord,text}` | sibling sub-chunks that repair a cut definition; opt-in |
| images | `images{ref,page,kind,classification}` | image refs attached to the chapter |
| graph | `graph{nodes,edges}` | typed-graph neighbourhood / path, opt-in |
| evidence | `evidence{quote,page,doc,chapterFile}` | deepsearch evidence ledger with citations |
| explanation | `debug{id,channels,fusion,rerankScore,mmrKept,traceId,spanId,traceparent,operation,durationMs}`, `timings`, `rerankMode` | diagnostics; trace context is W3C-compatible and shared with Java; never on by default |

`SearchResultBean` adds `total`, `returned`, `guidance`, `understanding`, `bilingual`, `conceptMap`, `deep`, `degraded`, `timings`.

`SynthesisResultBean` (from `NopKmsSearchApi__synthesize`) exposes `question`, `answer`, `mode`, `model`, `calls`, `citations{n,doc,chapterFile,pages}`, `unsupported`, `evidence{n,doc,chapterFile,pages,text}`, `degraded{noEvidence,uncited,unsupported}`, `timings`. `compact` makes one LLM call over all evidence, `refine` iteratively revises (up to 6 items), `tree` summarizes each item then synthesizes the summaries (up to 8). A cited `[n]` absent from the evidence used is reported in `unsupported`; the answer string is unwrapped from a model JSON envelope when one is returned. Requires an available analysis LLM; otherwise `nop.err.kq.analysis.llm-unavailable`.

A downstream agent that must **analyze** rather than merely locate asks for `text` or `chapterText` together with `summary`, `keywords`, `pageNumbers`, and `source`; a downstream agent that only needs citations asks for identity + location + `textSnippet`. The API must be able to serve both from one operation.

## 6. Error codes

Codes follow nop's `nop.err.[module].[subdomain].[error]` convention with dot separators; messages are English. Parameter names get constants (e.g. `ARG_DOC`, `ARG_FIELD`) and are attached with `.param(...)` when the message alone cannot locate the problem.

| Code | Condition |
| --- | --- |
| `nop.err.kq.search.invalid-parameter` | bad `q` / `limit` / filter / override key / unknown `library` id (carries `errors.param=library`); chain query with both or neither of `requirementId`/`requirementKey` (carries `errors.field: "requirementId/requirementKey"`, and `errors.field: "requirementKey"` for a syntactically invalid key) |
| `nop.err.kq.traceability.ambiguous-key` | a `requirementKey` resolves to a `supersedes` cycle or multiple accepted vertices; carries `errors.candidates[]` + `errors.reason` (HTTP 409 on `/v1/traceability/requirement`) |
| `nop.err.kq.search.invalid-selection` | unknown field in `@selection` |
| `nop.err.kq.index.not-ready` | index missing or inconsistent with the corpus |
| `nop.err.kq.auth.required` / `nop.err.kq.auth.permission-denied` | `/v1` and legacy faces only: bearer token missing / scope check failed (the canonical `/r/` face uses the `nop.err.auth.*` codes below) |
| `nop.err.kq.doc.not-found` | chapter / document absent |
| `nop.err.kq.analysis.llm-unavailable` | analysis provider unreachable and no deterministic fallback |
| `nop.err.kq.internal` | unexpected defect (only case eligible for HTTP 500) |
| `nop.err.kq.policy.denied` | policy filter denied the operation |
| `nop.err.kq.policy.approval-required` | operation requires a recorded agent ruling before execution |
| `nop.err.kq.route.multi-library` | question spans more than one subdomain; federated answering is deferred |
| `nop.err.auth.login-with-unknown-user` | login id does not exist (a dummy BCrypt verification still runs) |
| `nop.err.auth.login-check-fail` | password mismatch |
| `nop.err.auth.login-check-fail-too-many-times` | five failures inside the fixed lockout window |
| `nop.err.auth.user-not-allow-login` | user disabled, logically deleted or expired |
| `nop.err.auth.invalid-login-request` | missing principal fields or an unsupported `loginType` |
| `nop.err.auth.password-length-too-short` | password shorter than 8 characters |
| `nop.err.auth.password-not-match` | `changeSelfPassword` old password mismatch |
| `nop.err.auth.session-expired` | missing/invalid/expired/logged-out session, or the session user is no longer allowed |
| `nop.err.auth.no-permission` | scope check or self/admin check failed |
| `nop.err.kq.user-not-found` | `NopAuthUser` operation names a missing user (KMS canonical extension) |
| `nop.err.kq.library-not-found` | `NopKms*` operation names a missing library (KMS canonical extension, HTTP 404) |
| `nop.err.kq.registry.not-configured` | accounts operation while `server.registry-db` is unset (KMS canonical extension) |

The `nop.err.kq.*` codes are **KMS canonical extensions**, not adapter codes: nop-auth defines
no equivalent for retrieval, policy, routing or registry availability, so they stay part of the
canonical contract. The accounts codes are nop-auth's own (`NopAuthErrors`, `AuthCoreErrors`,
`AuthApiErrors`); a Java server registers them as the same `ErrorCode` constants.

The three policy/route codes are part of the visibility and routing extension owned by
`docs/design/kms-improvement-design.md`; both policy codes map to HTTP 403 and the route code to
HTTP 400. The default policy allows every operation, so the policy codes are inert until an operator
configures `deny` or `require-approval` in a library's `access` block. A require-approval ruling
also writes a stable-key YAML workitem under the library workdir; no third JSONL telemetry schema is
introduced.

The TypeScript server defines the same strings in `packages/kms-search/web/src/api.js` (`KQ_ERRORS`) and throws `KqsError` carrying `status`, `code`, `msg`. A future Java server must define them as `ErrorCode` constants (e.g. `KqSearchErrors.ERR_INVALID_SELECTION`) and throw `NopException` with `.param(...)`; no Java source exists in this repository.

`NopKmsSearchApi__evaluate` exposes the dependency-free metric registry from `packages/kms-search/src/metrics.ts`: `hit_rate`, `mrr`, `precision`, `recall`, `ap`, `ndcg`, plus KMS's `answer_anchor_coverage` (defining sentences present in returned contexts). It is the in-service equivalent of llamaIndex's `RetrieverEvaluator` + `metrics.py`, and keeps KMS's answer-grade metric as a first-class citizen.

### T3 ingest-confirmations CLI rejection reasons

The restricted `confirmation-v1` ingestion CLI `packages/kms-search/src/ingest-confirmations.ts`
(the only confirmation write channel; the query faces expose no confirmation write operation)
reports per-record rejections with a closed-set machine `reason` (from
`CONFIRMATION_REJECT_REASONS` in `packages/kms-search/src/confirmations.ts`):
`unknown-field`, `producer-not-allowed`, `target-not-found`, `invalid-target-object-id`,
`target-content-hash-mismatch`, `logical-key-mismatch`, `logical-key-not-allowed`,
`empty-ac-refs`, `ac-ref-star-mixed`, `invalid-ac-ref`, `unknown-acceptance-ref`,
`invalid-verdict`, `actor-not-human`, `invalid-rationale`, `invalid-observed-at`,
`invalid-evidence`, `evidence-required`, `attestation-syntax`, `attestation-blob-missing`,
`invalid-supersedes`, `invalid-record`. These are CLI stdout envelope values, not
`nop.err.*` codes: the CLI mints nothing for a rejected record, exits 0 only when every
record is accepted, and an empty producer allowlist (the honest default) rejects every
record with `producer-not-allowed`.

## 7. AJAX adapter (single wrapper, no per-component edits)

The console never calls `fetch` directly. `packages/kms-search/web/src/api.js` is the only adapter:

- `jfetch(url, init)` is the backwards-compatible entry that every component already uses. It resolves the canonical operation from a path table, adds the bearer token, attaches `@selection` when supplied in `init.selection`, calls either the legacy route or `/r/{operationName}` according to `RPC_MODE`, and unwraps the response.
- `rpc(operationName, params, { selection })` is the canonical entry for new code; it builds the flat body with `@selection` and uses the same unwrap path.
- `unwrap()` accepts both the nop `ApiResponse` envelope and the legacy body. On `status=-1` it throws `KqsError`; a legacy `{error:{code,message}}` body is normalized to the same error type. Components keep consuming plain `data`, so switching to a future Java server will require only `RPC_MODE=canonical` — no component changes.
- `RPC_MODE` comes from `window.KQ_RPC_MODE` or `VITE_KQ_RPC_MODE`, default `legacy`.

## 8. Java reimplementation compatibility

- A future Java server must implement the operations and beans above without redefining field names or envelope shape; no Java source exists in this repository.
- The index file (`kb.sqlite`), the `analyzed/` workdir layout, and `packages/kms-search/tests/fixtures/queries.yaml` golden cases are shared contracts, not implementation details.
- MCP tools map to fixed selections over the same operations; a Java MCP adapter must emit identical tool names and field sets.
- The language-neutral wire-contract conformance suite in `packages/kms-search/tests/conformance.test.ts` (declarative cases in `packages/kms-search/tests/fixtures/conformance-cases.yaml`) drives every implemented `/r/{operationName}` branch against the TypeScript reference server — checking the `ApiResponse` envelope, nop error codes, `@selection` projection, unknown-field hard failure and debug-only trace fields — and accepts `KQS_CONFORMANCE_BASE` to run the same cases against any server exposing the contract; a Java run starts when Java source actually exists in this repository, and no Java implementation has been verified here. The snippet-only legacy adapter is tested separately for backwards compatibility.
