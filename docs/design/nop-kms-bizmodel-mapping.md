# nop-KMS BizModel Migration Mapping

> Owner: `docs/architecture/api-response-conventions.md` (the `ApiResponse` authority; §3 is the
> operation registry this table maps 1:1). Normative direction: `docs/design/nop-platform-knowledge-governance-design.md`
> §6. Acceptance contract: the language-neutral conformance suite delivered by
> `docs/plans/kms-improvement/2026-11-27-1960-wi17-java-conformance-plan.md`
> (`tools/knowledge-query/tests/conformance.test.ts` + `tools/knowledge-query/tests/fixtures/conformance-cases.yaml`).
> This document is the single migration contract from the canonical `/r/{BizObj}__{method}` surface
> to nop GraphQL BizModel beans. The TypeScript server in `tools/knowledge-query` is the reference
> implementation; this repository carries no Java source and none may be added here
> (`docs/design/library-registry-and-access-design.md`).

## 1. Contract Boundary And Reopening Trigger

- This mapping is a **contract**: it records what a Java BizModel bean must be and satisfy, not a
  Java implementation. The beans land in the nop-entropy checkout through that repository's own
  workflow; `mvnw` build/test commands are nop-entropy's verification surface and no command from
  this repository claims to run them.
- **Reopening trigger**: when a KMS-hosting module is opened in nop-entropy (or the coordinator
  explicitly authorizes cross-repo Java work), a successor plan implements the beans against this
  contract. Acceptance = the Phase "Java acceptance gate" conformance command passes for every
  mapped operation with envelope parity.

## 2. Envelope Binding (`ApiResponse`)

Binding rules per `docs/architecture/api-response-conventions.md` §2; they apply to every row of
the mapping table:

- BizModel methods return the **business bean only**. The nop framework materializes the
  `ApiResponse` envelope at the RPC boundary (`status=0` with `data` populated, `code`/`msg`
  absent; business failure = `status=-1` plus a registered `ErrorCode` `code` and English `msg`).
  A Java bean must not embed `success`/`errorCode`/`errorMsg` inside `data`, and must not carry a
  `msg`/`message`/`description` success field.
- The TypeScript `serveRpc` block in `tools/knowledge-query/src/http.ts` materializes exactly this
  envelope today (`rpcOk` sends `{status:0,data}`, the error path sends `{status:-1,code,msg}` plus
  optional `errors` detail). The Java side reproduces it **via the framework**, never through
  hand-rolled serialization: throw `NopException` with the registered `ErrorCode` constant and
  `.param(...)` attachments; the boundary converts the exception.
- Request bodies are **flat**: parameters are top-level keys of the request bean (`@RequestBean`
  flat mapping, never a `data` wrapper). `@selection` travels as a request key named `@selection`
  and must project the returned bean graph; an unknown field is the hard failure
  `nop.err.kq.search.invalid-selection` in both languages.
- Fail-fast: internal functions throw; only the HTTP/RPC boundary catches. Error messages are
  English.

## 3. Naming Rules

Per `docs/design/library-registry-and-access-design.md`: reuse Nop names where nop-entropy defines
the entity (login/users/sessions/roles); KMS-only entities carry the `NopKms` prefix with physical
`nop_kms_*` tables.

- Proposed module: a KMS service module alongside the `nop-auth-service` pattern, package
  `io.nop.kms.service.biz` for BizModels and `io.nop.kms.service.dto` (or the module's generated
  message package) for request/response beans. Module ownership belongs to nop-entropy; the
  package is a proposal, the `@BizModel("...")` objName is the contract.
- BizModel classes: `KnowledgeQueryBizModel` with `@BizModel("KnowledgeQueryApi")`,
  `KnowledgeWikiBizModel` with `@BizModel("KnowledgeWikiApi")`,
  `NopAuthUserBizModel` / `NopAuthUserRoleBizModel`, `NopKmsLibraryBizModel`,
  `NopKmsLibraryMemberBizModel`, `NopKmsApiTokenBizModel` — the objName plus method name must
  reproduce the canonical operation string verbatim (`/r/{objName}__{method}`).
- `LoginApi` reuses the existing nop-entropy bean: it already exposes `login`, `logout`,
  `refreshToken`, `getLoginUserInfo` with `@Auth(publicAccess = true)` in the style of the audited
  anchor `external-anchor:nop-auth/nop-auth-service/src/main/java/io/nop/auth/service/biz/LoginApiBizModel.java`.
- Annotation kind: `@BizQuery` for read operations (GET on the canonical face), `@BizMutation` for
  state changes and token lifecycle. Parameters follow the audited example
  `external-anchor:docs-for-ai/05-examples/ibiz-and-bizmodel.java`: `@Name` for ≤5 simple
  parameters, `@RequestBean` flat DTO otherwise, `IServiceContext` last; every method is declared
  on an `I*Biz` interface and passes the checklist in
  `external-anchor:docs-for-ai/04-reference/bizmodel-method-selfcheck.md`.

## 4. Mapping Table — 100% Of The §3 Registry (47 Operations)

Seven dimensions per operation: canonical operation, BizModel method, annotation, flat request
bean (top-level keys only), response bean (`@selection`-projectable), required scope, mapped error
codes (`nop.err.*` per `docs/architecture/api-response-conventions.md` §6; the canonical `/r/`
face uses the `nop.err.auth.*` session/permission codes, not the `/v1`-only `nop.err.kq.auth.*`).
Every operation supports `@selection` with the unknown-field hard failure, and the generic
`nop.err.kq.internal` / policy codes apply everywhere unless noted.

`KnowledgeQueryApi` (`KnowledgeQueryBizModel`), scope `search` unless noted:

| Operation | Method (`@BizQuery` unless marked) | Request bean (flat) | Response bean | Errors |
| --- | --- | --- | --- | --- |
| `KnowledgeQueryApi__search` | `search` | `SearchRequestBean{q, limit, filter, deep, debug}` | `SearchResultBean{results[SearchHitBean], total, returned, guidance, understanding, bilingual, conceptMap, deep, degraded, timings}` | `nop.err.kq.search.invalid-parameter`, `nop.err.kq.search.invalid-selection`, `nop.err.kq.index.not-ready` |
| `KnowledgeQueryApi__deepsearch` | `deepsearch` | `DeepSearchRequestBean{q, filter, options}` | `DeepSearchResultBean{answer, citations, unsupported, evidence, stats, flags, degraded}` | + `nop.err.kq.analysis.llm-unavailable`, `nop.err.kq.route.multi-library` |
| `KnowledgeQueryApi__synthesize` | `synthesize` | `SynthesizeRequestBean{question, mode, source, limit}` | `SynthesisResultBean{question, answer, mode, model, calls, citations, unsupported, evidence, degraded, timings}` | + `nop.err.kq.analysis.llm-unavailable` |
| `KnowledgeQueryApi__readChapter` | `readChapter` | `ReadChapterRequestBean{doc, file}` | `ChapterBean{doc, chapterFile, title, summary, pages, text}` | `nop.err.kq.search.invalid-parameter`, `nop.err.kq.doc.not-found` |
| `KnowledgeQueryApi__graphNeighbors` | `graphNeighbors` | `GraphNeighborsRequestBean{id, depth, kinds, limit, library?}` | `GraphNeighborsBean{node, nodes, edges, truncated}` | `nop.err.kq.search.invalid-parameter`, `nop.err.kq.doc.not-found` (no map) |
| `KnowledgeQueryApi__graphPath` | `graphPath` | `GraphPathRequestBean{from, to, maxHops, limit, library?}` | `GraphPathBean{found, hops, paths}` | same as `graphNeighbors` |
| `KnowledgeQueryApi__stats` | `stats` | `StatsRequestBean{}` (no fields) | `StatsBean{index, chunks, coverage, vectors, distribution, build, freshness}` | — |
| `KnowledgeQueryApi__libraries` | `libraries` (library-exempt, takes no `library`) | `LibrariesRequestBean{}` | `LibrariesBean{default, libraries[{id, name, description, profile, access, indexReady}]}` | `nop.err.kq.registry.not-configured` |
| `KnowledgeQueryApi__evaluate` | `evaluate` | `EvaluateRequestBean{cases[{q, gold, anchors}], limit, k}` | `EvaluateResultBean{cases, aggregate}` | `nop.err.kq.search.invalid-parameter`, `nop.err.kq.index.not-ready` |
| `KnowledgeQueryApi__claims` | `claims` | `ClaimsRequestBean{library}` | `ClaimsResultBean{library, claims[ClaimBean{id, claimKey, statement, evidence, status, label, source, compileKey}], total}` | `nop.err.kq.search.invalid-parameter` (missing claims.yaml is an empty list, not an error) |
| `KnowledgeQueryApi__lineage` | `lineage` | `LineageRequestBean{library, claimKey?, uri?}` | `LineageResultBean{library, chains[{claim, uri, page, span, text, status}], missing[{claimKey, uri, reason}], stale[{claimKey, uri, status}]}` | `nop.err.kq.search.invalid-parameter`, `nop.err.kq.doc.not-found` |
| `KnowledgeQueryApi__compileStatus` | `compileStatus` | `CompileStatusRequestBean{library, include?}` | `CompileStatusBean{library, buildId, fingerprint, verdict, inputs, drift}` (+ opt-in `chapterDiff`) | `nop.err.kq.index.not-ready`, `nop.err.kq.search.invalid-parameter` |
| `KnowledgeQueryApi__events` | `events` | `EventsRequestBean{library, limit, since, outcome}` | `EventRecordsBean{library, records, total}` (empty telemetry dir = empty list) | `nop.err.kq.search.invalid-parameter` |
| `KnowledgeQueryApi__cost` | `cost` | `CostRequestBean{library, limit, since, outcome}` | `CostRecordsBean{library, records, total}` | `nop.err.kq.search.invalid-parameter` |
| `KnowledgeQueryApi__route` | `route` (library-exempt, takes only `q`/`question`) | `RouteRequestBean{q}` | `RouteDecisionBean{library, scope, reason, method, latencyMs, indexCallsSaved}` | `nop.err.kq.search.invalid-parameter`, `nop.err.kq.route.multi-library` |
| `KnowledgeQueryApi__domain` | `domain` | `DomainRequestBean{mode?, term?}` | `DomainBean{glossary, bilingual, conceptMap}` | `nop.err.kq.search.invalid-parameter` |
| `KnowledgeQueryApi__reindex` | `reindex` — **`@BizMutation`** (admin) | `ReindexRequestBean{confirm}` | `ReindexJobBean{status, mode, elapsedMs, exitCode, lines}` | `nop.err.kq.search.invalid-parameter` |
| `KnowledgeQueryApi__traceability` | `traceability` | `TraceabilityRequestBean{requirementId}` | `TraceabilityChainBean{requirementId, chain[leg, direction, fromId, to, resolved, anchor, evidence], gaps[{kind, leg, expectedTarget, reason, ref}], coverage{implemented, verified}, fingerprintState}` | `nop.err.kq.search.invalid-parameter` (missing `requirementId`), `nop.err.kq.doc.not-found` (unknown id — the single error case), `nop.err.kq.search.invalid-selection` |
| `KnowledgeQueryApi__traceabilityGaps` | `traceabilityGaps` | `TraceabilityGapsRequestBean{kind?}` (closed union `unimplemented\|untested\|unresolved-link\|degraded-anchor`) | `TraceabilityGapsBean{requirements[{requirementId, coverage, gaps, fingerprintState}], total, kinds}` | `nop.err.kq.search.invalid-parameter` (unknown `kind`, carries `errors.allowed`), `nop.err.kq.search.invalid-selection`; empty report is an answer |
| `KnowledgeQueryApi__symbolTrace` | `symbolTrace` | `SymbolTraceRequestBean{ref}` | `SymbolTraceBean{ref, objects[{id, type, title, leg, direction, resolved, evidence?}], total, fingerprintState}` | `nop.err.kq.search.invalid-parameter` (missing `ref`), `nop.err.kq.search.invalid-selection`; zero hits = empty `objects`, never 404 |

`KnowledgeWikiApi` (`KnowledgeWikiBizModel`), all read-only, scope `search`, library-scoped:

| Operation | Method | Request bean (flat) | Response bean | Errors |
| --- | --- | --- | --- | --- |
| `KnowledgeWikiApi__pages` | `pages` | `WikiPagesRequestBean{library, target?}` | `WikiPagesBean{library, pages[WikiPageBean{key, target, page, title, text, trust, sourceKernel, compileKey, publishRunId, sourceUri}], total}` | `nop.err.kq.search.invalid-parameter`, `nop.err.kq.doc.not-found` (with `errors.reason`), `nop.err.kq.search.invalid-selection` |
| `KnowledgeWikiApi__page` | `page` | `WikiPageRequestBean{library, key?, target?, page?}` | `WikiPageResultBean{library, page: WikiPageBean}` | same as `__pages` |
| `KnowledgeWikiApi__wikiStatus` | `wikiStatus` | `WikiStatusRequestBean{library}` | `WikiStatusBean{library, pageCount, trustDistribution, compileKey, sourceKernel, targets, indexedChunks}` | `nop.err.kq.search.invalid-parameter`, `nop.err.kq.search.invalid-selection` |

`LoginApi` (reuses the existing nop-entropy bean; public set, no session scope):

| Operation | Method | Request bean (flat) | Response bean | Errors |
| --- | --- | --- | --- | --- |
| `LoginApi__login` | `login` — `@BizMutation`, `@Auth(publicAccess = true)` | `LoginRequest{principalId, principalSecret}` (Nop's own bean) | `LoginResult{accessToken, refreshToken, expiresIn, refreshExpiresIn, scope, tokenType, sessionState, userInfo}` | `nop.err.auth.login-with-unknown-user`, `nop.err.auth.login-check-fail`, `nop.err.auth.login-check-fail-too-many-times`, `nop.err.auth.user-not-allow-login`, `nop.err.auth.invalid-login-request`, `nop.err.auth.password-length-too-short` |
| `LoginApi__logout` | `logout` — `@BizMutation`, `@Auth(publicAccess = true)` | `LogoutRequest{accessToken}` | `null` (marks `logoutTime`/`logoutType` on the session row) | `nop.err.auth.session-expired` |
| `LoginApi__refreshToken` | `refreshToken` — `@BizMutation`, `@Auth(publicAccess = true)` | `RefreshTokenRequest{refreshToken}` | rotated `LoginResult` in the same session row | `nop.err.auth.session-expired` |
| `LoginApi__getLoginUserInfo` | `getLoginUserInfo` — `@BizQuery`, `@Auth(publicAccess = true)` | `AccessTokenRequest{accessToken}` | `LoginUserInfo` | `nop.err.auth.session-expired` |

`NopAuthUser` / `NopAuthUserRole` (Nop naming reused verbatim; session-gated):

| Operation | Method | Request bean (flat) | Response bean | Scope | Errors |
| --- | --- | --- | --- | --- | --- |
| `NopAuthUser__findPage` | `findPage` — `@BizQuery` | Nop standard `QueryBean{limit, offset, filter, orderBy}` | `{items[NopAuthUser], total, offset, limit}` — beans never carry `password`/`salt` | `admin` | `nop.err.auth.session-expired`, `nop.err.auth.no-permission` |
| `NopAuthUser__get` | `get` — `@BizQuery` | `{id}` | `NopAuthUser` (self-or-admin check in-method, no `password`/`salt`) | in-method self/admin | + `nop.err.kq.user-not-found` |
| `NopAuthUser__save` | `save` — `@BizMutation` | `{data: NopAuthUser}` (Nop CRUD convention) | `NopAuthUser` | `admin` | session/permission codes |
| `NopAuthUser__update` | `update` — `@BizMutation` | `{id, data}`; rejects `password`/`salt` | `NopAuthUser` | `admin` | + `nop.err.kq.user-not-found` |
| `NopAuthUser__delete` | `delete` — `@BizMutation` | `{id}` | `boolean` (logical delete) | `admin` | + `nop.err.kq.user-not-found` |
| `NopAuthUser__changeSelfPassword` | `changeSelfPassword` — `@BizMutation` | `{oldPassword, newPassword}` | `null` (keeps the current session) | in-method self | `nop.err.auth.session-expired`, `nop.err.auth.password-not-match`, `nop.err.auth.password-length-too-short` |
| `NopAuthUser__resetUserPassword` | `resetUserPassword` — `@BizMutation` | `{userId, newPassword}` | `null` (clears all sessions) | `admin` | + `nop.err.kq.user-not-found` |
| `NopAuthUserRole__save` | `save` — `@BizMutation` | `{userId, roleId}` | role bean (the `admin` role grants the `admin` scope) | `admin` | session/permission codes |
| `NopAuthUserRole__delete` | `delete` — `@BizMutation` | `{userId, roleId}` | `boolean` | `admin` | session/permission codes |

`NopKms*` (KMS-only entities over `nop_kms_*` tables; admin scope):

| Operation | Method | Request bean (flat) | Response bean | Errors |
| --- | --- | --- | --- | --- |
| `NopKmsLibrary__findPage` | `findPage` — `@BizQuery` | Nop standard `QueryBean{limit, offset, filter, orderBy}` | `{items[NopKmsLibrary], total, offset, limit}` | `nop.err.kq.registry.not-configured` |
| `NopKmsLibrary__get` | `get` — `@BizQuery` | `{id}` | `NopKmsLibrary` | `nop.err.kq.library-not-found` |
| `NopKmsLibrary__save` | `save` — `@BizMutation` | `{data: NopKmsLibrary}` | `NopKmsLibrary` | `nop.err.kq.registry.not-configured` |
| `NopKmsLibrary__update` | `update` — `@BizMutation` | `{id, data}` | `NopKmsLibrary` | `nop.err.kq.library-not-found`, `nop.err.kq.registry.not-configured` |
| `NopKmsLibrary__delete` | `delete` — `@BizMutation` | `{id}` | `boolean` | `nop.err.kq.library-not-found`, `nop.err.kq.registry.not-configured` |
| `NopKmsLibrary__importFromYaml` | `importFromYaml` — `@BizMutation` | `{}` (reads the configured YAML registry; upserts idempotently, never deletes) | `{imported, skipped}` | `nop.err.kq.registry.not-configured` |
| `NopKmsLibraryMember__save` | `save` — `@BizMutation` | `{libraryId, userId, accessLevel}` | member bean | `nop.err.kq.library-not-found`, `nop.err.kq.registry.not-configured` |
| `NopKmsLibraryMember__delete` | `delete` — `@BizMutation` | `{libraryId, userId}` | `boolean` | same as `__save` |
| `NopKmsApiToken__findPage` | `findPage` — `@BizQuery` | Nop standard `QueryBean{limit, offset, filter, orderBy}` | `{items[NopKmsApiToken], total, offset, limit}` (hash only, never plaintext) | `nop.err.kq.registry.not-configured` |
| `NopKmsApiToken__mint` | `mint` — `@BizMutation` | `{label, userId?, roleIds?, expireAt?}` | `{token, apiToken}` — plaintext returned once | `nop.err.kq.registry.not-configured` |
| `NopKmsApiToken__revoke` | `revoke` — `@BizMutation` | `{tokenId}` | `boolean` | `nop.err.kq.registry.not-configured` |

## 5. Registry-Gap Escape Hatch

The mapping table above covers the live `serveRpc` branch set in
`tools/knowledge-query/src/http.ts` and the §3 owner registry one-to-one; today there is **no**
operation present in one but absent from the other, so the gap list is empty. Rule: when an
operation appears in the owner §3 registry without a `serveRpc` branch (or vice versa), the new row
lands here with an explicit `registry-gap:` note (side affected, owner-doc row, fixture status)
instead of being silently dropped, and the conformance fixture records it as a `planned` case
until the branch exists. No planned cases exist now.

## 6. Deployment Path Into nop-Entropy

Inspected read-only in the nop-entropy checkout; the implementing session re-validates every
anchor against the live checkout before coding:

- **Module layout** (proposal): a KMS service module mirroring the `nop-auth` layout — BizModels
  under the package `io.nop.kms.service.biz`, DTO beans under the module's message/dto package,
  ORM entity models for `NopKmsLibrary` / `NopKmsLibraryMember` / `NopKmsApiToken` over the
  physical `nop_kms_*` tables, and error constants in a `KmsErrors` class following the audited
  `external-anchor:nop-auth/nop-auth-service/src/main/java/io/nop/auth/service/NopAuthErrors.java`
  pattern (re-validate the exact path in the live checkout).
- **Registration**: Nop IoC does not scan annotations; each BizModel bean is explicitly registered
  in the module's `_vfs/{app}/{domain}/beans/*-service.beans.xml` with the
  `ioc:type="@bean:id"` id-is-implementation-class convention, as shown in
  `external-anchor:docs-for-ai/05-examples/beans-registration.beans.xml`. The bean id equals the
  BizModel class's fully qualified name so GraphQL routes by `@BizModel` objName.
- **Method discipline**: every public method lives on an `I*Biz` interface with
  `@BizQuery`/`@BizMutation`, `@Name`/`@RequestBean` parameters and `IServiceContext`, per
  `external-anchor:docs-for-ai/05-examples/ibiz-and-bizmodel.java`, then passes the per-method
  self-check `external-anchor:docs-for-ai/04-reference/bizmodel-method-selfcheck.md` (no `Object`
  parameters, entity ops through `CrudBizModel` helpers, cross-entity access through injected
  `I*Biz` interfaces, `NopException` + `ErrorCode` failures).
- **Verification surface**: nop-entropy's own `mvnw` build/tests verify the Java code inside that
  repository. This repository claims and runs no Java/mvnw verification; its verification surface
  is the conformance suite below, executed from this repository's toolchain.

## 7. Migration Ordering And Compatibility Shells

Per design §6: canonical operations migrate **one-by-one**; there is no big-bang cutover.

- REST `/v1/*` and MCP remain **compatibility shells** for the whole migration: they forward
  internally to the same engine and add no derivation logic. A migrated operation keeps the
  identical wire — `/r/{BizObj}__{method}`, flat body, `ApiResponse` envelope, `@selection`
  projection with hard failure `nop.err.kq.search.invalid-selection` — so the TypeScript and Java
  servers are interchangeable per operation.
- Migration order follows the mapping table groups: `NopKms*` + accounts first (self-contained
  CRUD over `nop_kms_*` / `nop_auth_*` tables), then read-only query operations, then the
  analysis operations that need an LLM provider, with `LoginApi` already native to nop-entropy.
- Each migrated operation is accepted individually by the conformance suite: the same fixture case
  must pass byte-compatibly against both servers before the TypeScript branch for that operation
  is retired.

## 8. Handoff Inputs For The Successor Slices (WI14 / WI15)

- **WI14 storage seam**: the Java side must preserve the `KnowledgeStore` interface target over
  the existing `StorePort` boundary (`tools/knowledge-query/src/store.ts`, guarded by
  `check-store-seam`): coarse knowledge-object operations (get/put/query/graph), SQLite
  implementation swappable with platform persistence, and elimination of the deprecated
  `StorePort.db` direct-SQL channel. Trace context stays W3C-compatible (`traceparent`) and is
  shared with Java; `fingerprintState` remains tri-state (`absent`/`matched`/`stale`) with
  `absent` the honest shipped state; empty stores answer honest empty envelopes, never errors.
- **WI15 graph unification**: the unified query face joins the nop-code graph (code authority)
  with the KMS object graph (knowledge authority) through anchors (`tools/knowledge-query/src/code-anchor.ts`);
  the two graphs are never physically merged into one table. Java BizModels must consume anchor
  refs as opaque strings, keep `degraded-anchor` a typed gap (never an error), and never report
  fingerprint `matched` without a live resolver behind the WI10 seam.

## 9. Java Acceptance Gate

The successor plan's exit command, run from this repository once a Java endpoint exists:

```
KQS_CONFORMANCE_BASE=<java-base> pnpm -C tools/knowledge-query exec node --test 'tests/conformance.test.ts'
```

It must pass for every mapped operation: the fixture
`tools/knowledge-query/tests/fixtures/conformance-cases.yaml` is the single case source, the
coverage gate in `tools/knowledge-query/tests/conformance.test.ts` requires every
`IMPLEMENTED_OPERATIONS` entry to have an `implemented` case, and an external target must seed the
same registry fixture (documented in the fixture header, including `KQS_CONFORMANCE_ROOT` for the
writable conformance root). Passing proves envelope parity — `status=0` data-only success;
`status=-1` + registered `code`/`msg` failure; `@selection` projection; unknown-field hard
failure; debug-only trace fields. This command is recorded here as the contract's exit gate; it is
not executed against any Java server today.
