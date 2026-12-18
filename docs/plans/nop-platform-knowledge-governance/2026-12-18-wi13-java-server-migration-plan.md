---
status: active
mission: nop-platform-knowledge-governance
work-item: M5-WI13
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi13-java-server-migration-plan WI13 Java Server Migration Contract (M5-WI13)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M5-WI13 ("re-implement the `/v1` service as nop-entropy GraphQL BizModel beans honoring `ApiResponse` shape", Owner: `docs/architecture/api-response-conventions.md`, deps M2+M3 — both complete as of 2026-12-18); design `docs/design/nop-platform-knowledge-governance-design.md` §6 API 层 (canonical `/r/{BizObj}__{method}` ops migrate one-by-one to nop GraphQL BizModel beans; success `status=0` data-only, failure `code`+`msg`; flat request body; REST/MCP stay as compatibility shells forwarding internally during migration)
> Related: `docs/architecture/api-response-conventions.md` (ApiResponse authority), `docs/design/library-registry-and-access-design.md` (future nop-entropy Java server alignment, Nop naming rules), `docs/plans/kms-improvement/2026-11-27-1960-wi17-java-conformance-plan.md` (delivered — the language-neutral conformance suite this plan pins as the Java acceptance contract), `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi10-console-traceability-views-plan.md` (shared doc surface, see File Overlap Declaration)

## Current Baseline

- Canonical surface (delivered): every operation in `docs/architecture/api-response-conventions.md` §3 is implemented behind `/r/{BizObj}__{method}` in `tools/knowledge-query/src/http.ts` (canonical RPC block, ~line 809) with the `KnowledgeQueryApi`/`KnowledgeWikiApi`/`NopKms*`/auth registry; REST `/v1/*` and MCP are compatibility adapters over the same engine (owner doc §1). `src/api-catalog.ts` and `src/openapi.ts` hold the typed request/response contracts; error codes are `nop.err.kq.*`.
- Conformance harness (delivered, M4-WI17): `tools/knowledge-query/tests/conformance.test.ts` + `tests/fixtures/conformance-cases.yaml` drive `/r/{BizObj}__{method}` over the whole implemented operation set with a coverage gate (`serveRpc` branch without an `implemented` case fails loudly) and an explicit pending list. The suite is declared language-neutral: it is the contract any future Java run must satisfy.
- nop-entropy side (inspected read-only at `~/app/nop-entropy`, 2026-12-18): a full Java/Maven repo (`mvnw`, `nop-auth`, `nop-datav`, …) with real BizModel patterns to copy — `nop-auth/nop-auth-service/src/main/java/io/nop/auth/service/biz/LoginApiBizModel.java`, `docs-for-ai/05-examples/ibiz-and-bizmodel.java` (`@BizModel`/`@BizQuery`/`@BizMutation`/`@RequestBean` flat-body mapping, `IServiceContext`), `docs-for-ai/04-reference/bizmodel-method-selfcheck.md`. It has **no KMS code**: no `NopKms*` file and no `KnowledgeQueryApi` reference anywhere in its Java sources.
- Gap: nothing in this repo or nop-entropy records *which* BizModel bean each canonical operation becomes, what its flat request bean and response bean are, which scope guards it, or how a Java deployment proceeds. The roadmap item is unstarted; without a written contract, WI14 (storage seam) and WI15 (graph unification) have no pinned Java target.

## Goals

- One migration contract, versioned in this repo: a per-operation BizModel mapping table (`/r/{BizObj}__{method}` → BizModel class name, `@BizQuery`/`@BizMutation`, flat request bean fields, response bean, scope, error codes) covering **every** canonical operation in the owner doc §3 registry, honoring the `ApiResponse` envelope (success `status=0` data-only; failure `status=-1` + `code`/`msg`; flat request body) and `@selection` semantics.
- A documented deployment path into nop-entropy: target module layout, bean registration/model discovery conventions copied from the audited `LoginApiBizModel`/`IOrderBiz` examples, and the REST/MCP compatibility-shell forwarding posture during migration (design §6).
- Conformance parity pinned: the delivered WI17 suite is named as the Java acceptance gate, and its case fixture is cross-checked against the mapping table so every mapped operation has a case (implemented or explicitly `planned`-style pending entry — the current planned count is zero).

## Non-Goals

- **No Java code is written or landed.** nop-entropy is an external repo with its own build (`mvnw`) and workflow; this plan cannot commit source there. No `mvnw`/Java command is claimed as runnable verification from this repo — none is.
- No change to the TypeScript server's behavior, operation semantics, error codes, DTO shapes, or the golden fixtures; the TS server remains the reference implementation and the wire contract does not move.
- No new REST/MCP endpoints, no storage-seam work (WI14), no nop-code graph unification (WI15), no auth model changes.
- No roadmap edits and no commits (the coordinator ticks the WI13 checkbox and delivers Git state).

## Task Route

- Type: `architecture change` (contract/design work; implementation is deferred to the external repo's own workflow)
- Owner Docs: `docs/architecture/api-response-conventions.md` (owner), `docs/design/nop-platform-knowledge-governance-design.md` §6, `docs/design/library-registry-and-access-design.md`, `docs/architecture/knowledge-query.md`, `docs/context/project-context.md` (verify commands)
- Skill Selection Basis: none — drafting a contract document plus test-fixture cross-check uses only existing repo tooling (`node tools/plan-status.mjs`, `check-doc-references.mjs`, `check-doc-timeliness.mjs`, the WI17 conformance suite).

## File Overlap Declaration (doc surface)

- This plan edits `docs/architecture/knowledge-query.md` (the owner doc for `tools/knowledge-query`), which is also the shared doc surface of M4-WI9/WI10/WI12. WI10 (`2026-12-18-wi10-console-traceability-views-plan.md`, status `active`) runs before WI13 execution: the executor must re-read `knowledge-query.md` immediately before its doc-edit phase and rebase its additions on WI10's landed console sections, never on a remembered version. No other file-surface overlap exists (the mapping document is net-new).

## Infrastructure And Config Prereqs

- No infra prereqs beyond the existing baseline: Node/pnpm toolchain for `tools/knowledge-query` (per `docs/context/project-context.md`); the conformance suite runs in-process against a local reference server (WI17 fixture pattern), no external services.
- nop-entropy is inspected **read-only** at `~/app/nop-entropy` for anchor evidence; nothing is written or built there.

## Decision — Contract-Level Scope Boundary

- Decision: WI13 is delivered as a **contract-level migration slice** executed entirely in `nop-app-kms`: the BizModel mapping table, the deployment path, and conformance parity pinning. The actual Java BizModel bean code lands in the nop-entropy repo through that repo's own workflow, against this contract.
  - Rationale: `~/app/nop-entropy` is an external checkout with its own build and delivery rules; this repo's plan cannot author commits there, and fabricating Java code inside `nop-app-kms` would violate the repo boundary recorded in `docs/design/library-registry-and-access-design.md` ("no Java source in this repository").
  - Alternatives rejected: (a) promising Java code in this plan — unenforceable, breaks honest-verification rule 8; (b) doing nothing until a Java module exists — leaves WI14/WI15 unpinned and loses the mapping knowledge while the TS surface is fresh.
  - Residual risk: the contract may drift from nop-entropy framework versions (annotation set, registration mechanism). Mitigation: the mapping doc records the audited framework anchors (`LoginApiBizModel`, `docs-for-ai/05-examples/ibiz-and-bizmodel.java`) so the implementing session re-validates against live examples.
  - **Reopening trigger (recorded here and in the mapping doc):** when a KMS-hosting module is opened in nop-entropy (or the coordinator explicitly authorizes cross-repo Java work), a successor plan implements the beans; acceptance = the WI17 conformance suite passes against the Java endpoint with envelope parity (`status=0` data-only success, `status=-1` + `code`/`msg` failure) for every mapped operation. Until that trigger fires, no `mvnw`/Java verification is claimed anywhere in this plan.

## Phase 1 — Operation Inventory And Mapping Table

Targets: `docs/design/nop-kms-bizmodel-mapping.md` (new)
Skill: none

- [x] (Add) Build the mapping table over the **complete** owner-doc §3 registry — every `KnowledgeQueryApi__*`, `KnowledgeWikiApi__*`, `LoginApi__*`, `NopAuthUser__*`/`NopAuthUserRole__*`, and `NopKms*` operation — read live from `tools/knowledge-query/src/http.ts` (`serveRpc` registry) and `src/api-catalog.ts`, cross-checked against `tests/fixtures/conformance-cases.yaml`, not from memory. Per operation record: canonical operation name, BizModel class + method following the Nop naming rules (`docs/design/library-registry-and-access-design.md` §Reuse Nop names / `NopKms` prefix, physical `nop_kms_*` tables), annotation kind (`@BizQuery` vs `@BizMutation` per GET/POST semantics), flat request bean (top-level keys only, no `data` wrapper), response bean with `@selection`-projectable fields, required scope, and mapped error codes (`nop.err.kq.*`).
- [x] (Decision) Record the envelope binding per the `ApiResponse` authority (`docs/architecture/api-response-conventions.md` §2): the nop framework maps `status`/`httpStatus`; BizModel methods return business beans and throw typed errors at the boundary — no `success`/`errorCode` fields inside `data`, `msg` absent on success; note where the TS `serveRpc` currently materializes the envelope so the Java side reproduces it via the framework, not hand-rolled serialization.
- [x] (Proof) Coverage gate: a check (in-plan checklist item, verified by command) that every operation with a `serveRpc` branch appears in the mapping table and in `conformance-cases.yaml`; the WI17 loud-failure gate must pass as-is with zero new failures. Run: `pnpm -C tools/knowledge-query exec node --test 'tests/conformance.test.ts' 'tests/rpc.test.ts'` — exit 0.

Exit Criteria:

- [x] The mapping table enumerates 100% of canonical operations with all seven recorded dimensions; any operation absent from the TS registry but present in the owner doc is listed with a `registry-gap` note instead of being silently dropped.
- [x] `docs/design/nop-kms-bizmodel-mapping.md` is linked from `docs/architecture/api-response-conventions.md` (a one-line pointer in the migration/§3 area) so the owner doc stays the single router — no content duplication of the registry table itself.
- [x] `docs/logs/` entry only if a Decision-driven adjustment beyond the above lands; otherwise state "No log entry required" — the boundary Decision is already a plan artifact.

## Phase 2 — Deployment Path And Compatibility-Shell Contract

Targets: `docs/design/nop-kms-bizmodel-mapping.md`
Skill: none

- [x] (Add) Write the deployment path into nop-entropy using anchors found by live inspection: target module proposal (KMS BizModels alongside the `nop-auth-service` pattern, e.g. `io/nop/kms/service/...` — proposal only, final module ownership belongs to nop-entropy), bean/model registration conventions observed in `docs-for-ai/05-examples/ibiz-and-bizmodel.java` and `docs-for-ai/04-reference/bizmodel-method-selfcheck.md`, and the explicit statement that nop-entropy's own build/tests (`mvnw`) are the Java-side verification surface — with no command from this repo claimed to run them.
- [x] (Add) Write the migration-ordering contract (design §6): canonical operations migrate **one-by-one**; during migration REST `/v1/*` and MCP remain compatibility shells that forward internally to the same engine with no derivation logic added; a migrated operation must keep the identical wire (`/r/{BizObj}__{method}`, flat body, `ApiResponse`, `@selection` hard-failure `nop.err.kq.search.invalid-selection`) so TS and Java can serve interchangeably per operation.
- [x] (Add) Record the WI14/WI15 handoff inputs: WI14's storage seam targets the `KnowledgeStore` interface over `StorePort` (`tools/knowledge-query/src/store.ts`), WI15 joins via `codeAnchor.ts` anchors — the mapping doc states what the Java side must preserve for each (trace context W3C-compatible, `fingerprintState` tri-state, honest empty envelopes).
- [x] (Proof) Reference integrity: `node tools/check-doc-references.mjs` exit 0 — every repo path and nop-entropy anchor named in the mapping doc resolves (nop-entropy anchors are cited as inspection evidence, not as files this repo's checker must open; the doc marks them `external-anchor:` so they are prose references, not doc-graph edges).

Exit Criteria:

- [x] A cold session in nop-entropy could implement one bean end-to-end from this document alone: class name, annotation, request/response bean, scope, error codes, registration step, and the acceptance command (`tests/conformance.test.ts` cases pointed at the Java endpoint via the existing `KQS_CONFORMANCE_BASE` override).
- [x] No normative doc carries future-tense/changelog narration: `node tools/check-doc-timeliness.mjs` exit 0.
- [x] No owner-doc update beyond the Phase 1 pointer is required — the migration contract is a design doc, and §6 of the design already carries the normative direction.

## Phase 3 — Conformance Parity Pinning

Targets: `tools/knowledge-query/tests/fixtures/conformance-cases.yaml`, `tools/knowledge-query/tests/conformance.test.ts` (Fix surface per the Draft Review Record finding: the coverage gate's `IMPLEMENTED_OPERATIONS` list must be extended to the live `serveRpc` branch set), `docs/design/nop-kms-bizmodel-mapping.md`, `docs/plans/kms-improvement/2026-11-27-1960-wi17-java-conformance-plan.md` (reference only — no edits unless a drift Fix is required)
Skill: none

- [x] (Add) Cross-check every mapping-table row against the case fixture: each mapped operation has a case marked `implemented` (the current planned count is zero, so any mismatch is contract drift). Add nothing to operation semantics; if a case is missing for a mapped operation, add the minimal case consistent with the WI17 fixture schema (`operation`, `status`, `params`, `selection`, `expectStatus`, `expectCode`, `expectKeys`) — this is a Fix-class item, never a silent table adjustment.
- [x] (Add) In the mapping doc, name the Java acceptance gate explicitly: `KQS_CONFORMANCE_BASE=<java-base> pnpm -C tools/knowledge-query exec node --test 'tests/conformance.test.ts'` must pass for every mapped operation, proving envelope parity (`status=0` data-only success; `status=-1` + registered `code`/`msg` failure; `@selection` projection; unknown-field hard failure). This is the successor plan's exit command, recorded here — not executed now against any Java server.
- [x] (Proof) Run the scoped suite and record it as this plan's `test` key: `pnpm -C tools/knowledge-query exec node --test 'tests/conformance.test.ts' 'tests/rpc.test.ts'` exit 0 (same command as Phase 1 re-run after any fixture change). If the fixture changed, also run `pnpm -C tools/knowledge-query test` and report the result honestly (the known pre-existing golden failure, if still present, is reported as such and excluded from success claims — verification scope is the conformance+rpc slice, labeled scoped).

Exit Criteria:

- [x] Mapping table ↔ fixture parity holds with zero uncovered `serveRpc` branches; any Fix landed is recorded in this phase's items with the diff surface named.
- [x] The Java acceptance gate sentence in the mapping doc matches the real fixture path, env-var name, and command verbatim.

## Phase 4 — Verification And Doc Sync

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-18.md`
Skill: none

- [x] (Add) Update `docs/architecture/knowledge-query.md` with a short current-tense "Java migration contract" pointer (where the mapping doc lives, what it governs, and that REST/MCP remain forwarding compatibility shells per design §6), rebased on WI10's landed state per the File Overlap Declaration.
- [x] (Proof) Run all four verify keys and record exit codes in `## Verification`:
  - `test` = `pnpm -C tools/knowledge-query exec node --test 'tests/conformance.test.ts' 'tests/rpc.test.ts'` (scoped to the conformance+rpc slice; **binding note**: this plan is contract/conformance-only — `test` and `typecheck` bind to the knowledge-query commands above; no nop-entropy-side verification is claimed because no Java command is runnable from this repo).
  - `typecheck` = `pnpm -C tools/knowledge-query run typecheck` (guards any fixture-adjacent typed sources; expected no-diff pass if only docs/fixture change).
  - `doc-refs` = `node tools/check-doc-references.mjs`.
  - `doc-timeliness` = `node tools/check-doc-timeliness.mjs`.
- [x] (Add) Append the `docs/logs/2026/12-18.md` entry: the boundary Decision (contract-level slice + reopening trigger), the nop-entropy inspection evidence, and scoped-verification results — decision-bearing content only; plan progress stays in this plan.

Exit Criteria:

- [x] All four verify commands exit 0 with pass lines in `## Verification`; any scoped limitation is stated next to the pass line.
- [x] `node tools/plan-status.mjs --check docs/plans/nop-platform-knowledge-governance/2026-12-18-wi13-java-server-migration-plan.md` exits clean.

## Execution

- Executor: executor-wi13
Coordinator note: dispatched by the roadmap-goal coordinator; the executor is an independent session that must re-read this plan, `docs/architecture/api-response-conventions.md`, design §6, and the WI17 conformance plan before its first tick, and must not touch the roadmap, Git state, or the nop-entropy checkout (read-only inspection only).

## Draft Review Record

Independent cold-start draft review (reviewer did not draft the plan; nop-entropy inspected read-only).

- Verified against live sources: owner registry `docs/architecture/api-response-conventions.md` §3 (47 canonical operations incl. the 3 WI8 traceability ops and all `NopKms*`/auth ops) matches the live `serveRpc` branch set in `tools/knowledge-query/src/http.ts` (44 `if` branches covering 47 operations) and the WI17 fixture (61 cases, 44 distinct operations, all `status: implemented`, zero planned). nop-entropy claims confirmed: `LoginApiBizModel.java`, `docs-for-ai/05-examples/ibiz-and-bizmodel.java`, `docs-for-ai/04-reference/bizmodel-method-selfcheck.md` all exist; no `NopKms*` file and no `KnowledgeQueryApi` Java reference anywhere in `~/app/nop-entropy`.
- Scope honesty holds: every plan item writes only to this repo (mapping doc, fixture, owner-doc pointer, logs); no item requires writing or landing Java, `mvnw`/Java verification is explicitly disclaimed, and the boundary Decision plus reopening trigger are recorded in-plan and echoed in Deferred But Adjudicated. Envelope binding (§2), flat-body rule, and `@selection` hard-failure code match the conventions doc exactly; deployment-path anchors and the `KQS_CONFORMANCE_BASE` acceptance command are real and verbatim-consistent with the WI17 suite.
- Finding for the executor (absorb via the existing Phase 3 Fix mechanism): the WI17 coverage gate derives coverage from the hardcoded `IMPLEMENTED_OPERATIONS` list in `tests/conformance.test.ts` (44 ops), which currently **omits the three WI8 traceability operations** (`KnowledgeQueryApi__traceability`, `__traceabilityGaps`, `__symbolTrace`) even though all three have live `serveRpc` branches and owner-registry rows. The plan's exit criterion "zero uncovered `serveRpc` branches" therefore cannot be met by fixture cases alone: the Fix must also extend `IMPLEMENTED_OPERATIONS` (add `tests/conformance-test.ts` to Phase 3 Targets as the Fix surface) and add minimal runnable cases for the three ops (the honest-empty-envelope path needs no knowledge-objects store, so they run here). The baseline sentence "drives the whole implemented operation set" overstates today's gate for these three ops; treat the parity cross-check as against the live branch set, not the hardcoded list.
- Verdict: accepted with the finding above; contract-level slice, honest verification, real commands, behavioral cold-start exit criteria all present.

- dispatch review #review-r1-2026-12-18-wi13-java-server-migration-plan-1-9c4e1f27 to review-wi13
- 2026-12-18：iteration 1，共识 accepted #review-r1-2026-12-18-wi13-java-server-migration-plan-1-9c4e1f27

## Verification

- payload a763f665f8e22b2bca470e3d5c28543011d678cdd4b643bb8acb940cdd93b4e9 base=438a171f96e88be9657e73229729a75a3b04beb1 paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/design/nop-kms-bizmodel-mapping.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi13-java-server-migration-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/tests/conformance.test.ts","tools/knowledge-query/tests/fixtures/conformance-cases.yaml"]
- pass test 2026-12-18-wi13-lead-test exit=0 payload=a763f665f8e22b2bca470e3d5c28543011d678cdd4b643bb8acb940cdd93b4e9
- pass typecheck 2026-12-18-wi13-lead-tc exit=0 payload=a763f665f8e22b2bca470e3d5c28543011d678cdd4b643bb8acb940cdd93b4e9
- pass doc-refs 2026-12-18-wi13-lead-docrefs exit=0 payload=a763f665f8e22b2bca470e3d5c28543011d678cdd4b643bb8acb940cdd93b4e9
- pass doc-timeliness 2026-12-18-wi13-lead-doctime exit=0 payload=a763f665f8e22b2bca470e3d5c28543011d678cdd4b643bb8acb940cdd93b4e9
## Closure

- dispatch audit #audit-wi13-closure-2026-12-18-wi13-java-server-migration-plan-1-8ac89b9c to audit-wi13
- accepted #audit-wi13-closure-2026-12-18-wi13-java-server-migration-plan-1-8ac89b9c: independent cold-start closure audit (auditor ≠ executor/draft reviewer). Ownership verified: worktree diff = exactly the 8 declared delivery paths, nothing else uncommitted, no test-results/scenarios-latest.json change, no `.java` file anywhere in the diff, no mvnw/Java verification claimed (mapping doc §6 disclaims it; reopening trigger §1). Behavior verified: mapping doc §4 table = 47 rows, op-name set exactly equals the owner `api-response-conventions.md` §3 registry (47 ops incl. the 3 WI8 traceability ops; programmatic set-compare zero missing/zero extra) with all seven dimensions per row (sampled `search`, `deepsearch`, `claims`, `route`, `wikiStatus`, `login`, `NopAuthUser__update`, `NopKmsLibrary__importFromYaml`, `NopKmsApiToken__mint` against owner rows); §2 envelope binding matches ApiResponse authority; §5 registry-gap escape hatch present and empty; §6/§7 deployment path (io.nop.kms.service.biz proposal, beans registration anchors, one-by-one migration, REST/MCP compatibility shells, WI14/WI15 handoff §8); §9 acceptance gate command verbatim `KQS_CONFORMANCE_BASE=<java-base> pnpm -C tools/knowledge-query exec node --test 'tests/conformance.test.ts'`. Review finding Fix landed: IMPLEMENTED_OPERATIONS 44→47 in tests/conformance.test.ts; 3 minimal traceability cases in conformance-cases.yaml (404 nop.err.kq.doc.not-found with [status,code,msg]; traceabilityGaps + symbolTrace honest empty-store envelopes). Docs verified: roadmap WI13 ticked, log entry 2026/12-18, owner §3 one-line pointer without registry duplication, knowledge-query.md "Java Migration Contract (WI13)" section placed after WI10's console sections, review receipt line "- " bullet parser-legal, ## Execution chain recorded. Re-verified live: scoped `pnpm -C tools/knowledge-query exec node --test 'tests/conformance.test.ts' 'tests/rpc.test.ts'` exit 0 (74 pass, 0 fail, 0 skipped), typecheck exit 0, check-doc-references exit 0, check-doc-timeliness exit 0, plan-status --check PASS (only closure acceptance was pending at check time); snapshot re-run read-only fixed point payload=a763f665f8e22b2bca470e3d5c28543011d678cdd4b643bb8acb940cdd93b4e9 base=438a171f96e88be9657e73229729a75a3b04beb1 unchanged, ownership=whole-files

## Deferred But Adjudicated

### Java BizModel bean implementation in nop-entropy

- Classification: `out-of-scope improvement` for this repo's plan set; successor-required for the roadmap
- Why Not Blocking Closure: the nop-entropy checkout is an external repo whose build and delivery workflow this plan cannot commit to; this plan delivers the contract (mapping table + deployment path + conformance gate) that the implementation must satisfy.
- Successor Required: `yes` — opens when a KMS-hosting module exists in nop-entropy or the coordinator authorizes cross-repo Java work (reopening trigger recorded in the Decision above); acceptance = the Phase 3 conformance gate passes against the Java endpoint.
