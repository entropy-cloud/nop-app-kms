---
status: active
mission: nop-platform-knowledge-governance
work-item: M1-WI1
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi1-knowledge-object-model-plan Knowledge Object Model (M1-WI1)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M1-WI1; design `docs/design/nop-platform-knowledge-governance-design.md` §2.1/§2.4
> Related: none yet in this roadmap (this is the first plan)

## Current Baseline

- `tools/knowledge-query` (TypeScript, Node ESM, SQLite via `node:sqlite`) ingests PDF-derived chunks only: chunk kinds are fixed in `src/kinds.ts` (`CHUNK_KINDS`), the index schema lives in `src/tables.ts` / `src/store.ts` (`Store`/`StorePort`, `rebuildFts`, `rebuildAtomically`), retrieval in `src/search.ts`.
- Content-addressed storage exists only as the gitignored runtime `blobs/` tree (sha256-sharded raw PDFs from the library registry). There is no writer module in-repo for it and no generic blob put/get API.
- Typed graph navigation exists in `src/graph.ts` (limited `EDGE_KINDS`); crossrefs in `src/crossrefs.ts` (relates-to / parent-of only); evidence URIs in `src/evidence.ts` (no `nop-code:` scheme yet — that is WI6/WI7, out of scope here).
- No lifecycle-artifact object model exists: requirements, plans, decisions, test results, analysis findings, governance states are not knowledge objects.
- The design doc (`docs/design/nop-platform-knowledge-governance-design.md`, status: draft) is untracked; this plan assumes §2.1/§2.4 as the contract for WI1.

## Goals

- A typed knowledge-object model in `tools/knowledge-query`: one envelope for object types `requirement | design | plan | workitem | test-result | analysis-finding | decision | governance-state` per design §2.1.
- Content-addressed object ids (`ko_<sha256-short>`), blob-backed bodies, and provenance (`sourcePath`, `contentHash`, `capturedAt`, `producer`) on every object.
- Typed links (`derived-from | implements | verifies | supersedes | affects | cites`) pointing at ko ids or external anchor refs; anchors accepted as weak references with the design §2.3 three-state fingerprint field (WI1 stores anchors; resolution/navigation is WI6/WI7).
- Persistence + retrieval plumbing: objects stored in their own SQLite tables, bodies in the content-addressed blob store, and object text flowing through the existing FTS index build (`rebuildFts`/`rebuildAtomically` path) with `type` as a filter dimension.
- Object lifecycle status field (`draft|accepted|superseded|deprecated`) accepted at write time; status transition governance/drift detection is WI3, not here.

## Non-Goals

- No producer adapters / ingest connectors (WI2).
- No drift detection or status-transition rules (WI3).
- No nop-resource indexing, glossary terms, code-graph anchors resolution (WI4/WI5/WI6).
- No new REST/MCP query endpoints; `/v1` and `/r/` surfaces are untouched (WI8).
- No `nop-code:` evidence URI scheme, no `graph.ts` edge-kind extension beyond what object/typed-link nodes require.
- No migration of existing PDF chunks into knowledge objects.

## Task Route

- Type: `app-layer design change` (new data model + index integration)
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md` (§2.1, §2.4), `docs/architecture/knowledge-query.md`, `docs/architecture/system-baseline.md`
- Skill Selection Basis: none apply (implementation plan; git skill only at delivery)

## Infrastructure And Config Prereqs

- No new external services. Node >= 25 ESM, pnpm workspace as per `docs/context/project-context.md`.
- Storage layout decision (Phase 1 Decision item): object blobs live under the existing gitignored `blobs/` runtime tree (same sha256 sharding) so evidence/provenance shares one store, per roadmap "Framework / Platform Reuse".
- No data migration: fresh tables; rollback = drop new tables + remove module (no existing data touched).

Verification key bindings (from `docs/context/project-context.md`):

- `test` → `pnpm -C tools/knowledge-query test`
- `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
- `doc-refs` → `node tools/check-doc-references.mjs`
- `doc-timeliness` → `node tools/check-doc-timeliness.mjs`

## Phase 1 — Object model, blob store, persistence

Targets: `tools/knowledge-query/src/knowledge-objects.ts`, `tools/knowledge-query/src/blobs.ts`, `tools/knowledge-query/src/tables.ts`, `tools/knowledge-query/src/types.ts`, `tools/knowledge-query/tests/knowledge-objects.test.ts`
Skill: none

- [x] Add Decision: storage layout — blob path scheme (`blobs/<2-hex>/<sha256>`), object id derivation (`ko_` + sha256 of canonical metadata+body), table names; record choice and alternatives in the plan or module header.
- [x] Add `src/blobs.ts`: content-addressed put/get/has with sha256 sharding; idempotent writes (same content = same path, no rewrite).
- [x] Add `src/knowledge-objects.ts`: `KnowledgeObject` envelope per design §2.1 (id, type, title, status, provenance, body blobRef, anchors, links), write/read/list APIs, referential validation (links point to existing ko ids or well-formed anchor refs; unknown link target = rejected write or `unresolved` per honest-envelope, recorded in the object, never silently dropped).
- [x] Add SQLite tables in `src/tables.ts` for objects, links, and anchors (with indexes for type/status lookups); schema versioning consistent with existing store migration style.
- [x] Add Proof: unit tests covering envelope round-trip, content-addressed idempotency, status values enforced, link validation including the unresolved-link path, provenance required.

Exit Criteria:

- [x] `putObject(getObject())` round-trips; duplicate put is a no-op with identical id; invalid type/status/link writes fail with clear errors.
- [x] No owner-doc update required beyond recording the layout Decision (owner docs are updated in Phase 2 when retrieval lands; `docs/design/nop-platform-knowledge-governance-design.md` stays the contract authority).
- [x] `docs/logs/` updated — satisfied by decision-bearing entries only; the Phase 1 storage-layout Decision gets one log entry, or state "No log entry required" if it is recorded as a constrained choice in the module header instead. No log entry required for Phase 1 alone: the Decision is recorded as a constrained choice in the `src/blobs.ts` / `src/knowledge-objects.ts` module headers; the combined WI1 change set is logged once under Phase 2.

## Phase 2 — Index/retrieval integration and guardrails

Targets: `tools/knowledge-query/src/store.ts`, `tools/knowledge-query/src/chunk.ts` (or a dedicated object-chunk adapter), `tools/knowledge-query/src/knowledge-objects.ts`, `tools/knowledge-query/tests/knowledge-objects.test.ts`, `tools/knowledge-query/tests/store.test.ts`
Skill: none

- [x] Add: object text (title + body text for text-bearing types) flows into the FTS index build (`rebuildFts`/`rebuildAtomically`) as filterable rows with `type` as a filter dimension, without breaking the existing PDF chunk rebuild (existing golden/store tests must stay green).
- [x] Add: list/query helper on `knowledge-objects.ts` (by type, by status, by link target) sufficient for later WIs (WI2/WI8) to build on without new SQL.
- [x] Add Proof: tests — rebuild includes object rows and type filter narrows correctly; existing rebuild behavior unchanged (run the full knowledge-query suite).
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck` and `pnpm -C tools/knowledge-query test` exit 0 (run ids recorded in `## Verification`).

Exit Criteria:

- [x] Object rows appear in a rebuilt index and are retrievable through the FTS path; PDF path regression-free.
- [x] `docs/architecture/knowledge-query.md` updated with the new object model surface (one fact, one surface: object model description lives there; design doc stays the contract).
- [x] `docs/logs/` updated — Phase 2 lands the first behavior change on the retrieval surface; one entry, or "No log entry required" with reason if the Phase 1 entry already covers this change set.

## Execution

- Executor: executor-wi1

Coordinator dispatch note: executor-wi1 was dispatched by coordinator lead.

## Draft Review Record

- dispatch review #review-r1-2026-12-18-wi1-knowledge-object-model-plan-1-a3f82c01 to review-wi1
- 2026-12-18：iteration 1，共识 pass #review-r1-2026-12-18-wi1-knowledge-object-model-plan-1-a3f82c01
- Reviewer findings (non-blocking): baseline claims verified against the live repo — `CHUNK_KINDS` (src/kinds.ts), `EDGE_KINDS` (src/graph.ts), `rebuildFts`/`rebuildAtomically`/`Store`/`StorePort` (src/store.ts), crossref kinds relates-to/parent-of (src/crossrefs.ts), no `nop-code:` scheme in src/evidence.ts, `blobs/` gitignored with no in-repo writer, design doc untracked, Node v25.3.0, check-doc-references.mjs / check-doc-timeliness.mjs present. Scope correctly fences WI2/WI3/WI4+ into Non-Goals; anchor fingerprint three-state stored-not-resolved matches design §2.3 and the roadmap cross-cutting dependency note. Verify keys bind to real commands in docs/context/project-context.md; phase exit criteria are behaviorally verifiable.
- Minor improvement (executor may apply without re-review): Phase 2 target "src/chunk.ts (or a dedicated object-chunk adapter)" — pick one concretely during Phase 2 and record it as a Decision item rather than leaving the alternative open at closure.

## Verification

- payload d74247010bc8a33d03fd7503cac5d0c719b279223bf5f417572610b698ecab1c base=ecd9ba4157fdd0d8f003a9108c5b56a30d974c3f paths=["docs/architecture/knowledge-query.md","docs/design/nop-platform-knowledge-governance-design.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi1-knowledge-object-model-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/blobs.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/tables.ts","tools/knowledge-query/tests/knowledge-objects.test.ts"]
- pass test 2026-12-18-wi1-lead-test exit=0 payload=d74247010bc8a33d03fd7503cac5d0c719b279223bf5f417572610b698ecab1c
- pass typecheck 2026-12-18-wi1-lead-tc exit=0 payload=d74247010bc8a33d03fd7503cac5d0c719b279223bf5f417572610b698ecab1c
- pass doc-refs 2026-12-18-wi1-lead-docrefs exit=0 payload=d74247010bc8a33d03fd7503cac5d0c719b279223bf5f417572610b698ecab1c
- pass doc-timeliness 2026-12-18-wi1-lead-doctime exit=0 payload=d74247010bc8a33d03fd7503cac5d0c719b279223bf5f417572610b698ecab1c

## Closure

- dispatch audit #audit-r1-2026-12-18-wi1-knowledge-object-model-plan-1-b7d4e19c to audit-wi1
- rejected #audit-r1-2026-12-18-wi1-knowledge-object-model-plan-1-b7d4e19c: three blocking findings, all mechanical fixes before re-audit. (1) unfinished counting domain: Phase 2 checkbox `- [ ] Proof: typecheck and test exit 0` (line 82) is unticked although the proof exists — auditor re-ran `pnpm -C tools/knowledge-query run typecheck` (exit 0) and `pnpm -C tools/knowledge-query test` (exit 0, 544 tests: 534 pass / 0 fail / 10 skipped); tick it. (2) `## Execution` line `- Executor: executor-wi1 (coordinator lead dispatched)` does not match the required format `- Executor: <sessionId>` (trailing parenthetical breaks tools/consumer-ledger.mjs parsing → "executor identity missing or ambiguous"); move the coordinator note out of that line. (3) whole-file ownership: `test-results/scenarios-latest.json` is modified in the worktree but is not in the payload paths and is not plan scope — it is a runtime scenario-run artifact (new live-server base URL 127.0.0.1:60115, new timestamp, ms deltas, stale pass:false rows); revert or otherwise remove it from the delivery worktree before an `ownership=whole-files` acceptance can hold. Implementation evidence itself verified clean: envelope per design §2.1 (8 types, draft/accepted/superseded/deprecated, provenance required and runtime-validated), content-addressed `ko_<32-hex>` ids, idempotent blobs (`blobs/<2-hex>/<sha256>`, exists-check short-circuit, temp+rename), honest-envelope unresolvedLinks persisted with resolved=0, §2.3 anchors stored-not-resolved (WI6/WI7 deferred), FTS rebuild integration with type filter (`objectChunk`/`indexObject`, `ko/<type>/<id>` via org=ko/system=<type>), no WI2/WI3/WI4+/WI8 scope creep; docs aligned (roadmap WI1 ticked, docs/architecture/knowledge-query.md "Knowledge Objects (WI1)" section, docs/logs/2026/12-18.md entry, review-wi1/executor-wi1 pairing distinct from audit-wi1); all four verification pass lines carry payload 546b09aff51f1a221c36ee334e7b1f6e0bf72f1e3241db23148fe49b428eb846 and were independently re-run green by audit-wi1.
- dispatch audit #audit-r2-2026-12-18-wi1-knowledge-object-model-plan-1-4c9a2e07 to audit-wi1
- rejected #audit-r2-2026-12-18-wi1-knowledge-object-model-plan-1-4c9a2e07: one finding — the `## Verification` payload proof line still records the stale round-1 digest `546b09aff51f1a221c36ee334e7b1f6e0bf72f1e3241db23148fe49b428eb846` while the pass lines carry `d74247010bc8a33d03fd7503cac5d0c719b279223bf5f417572610b698ecab1c`; auditor re-ran `node tools/commit-plan.mjs --snapshot` over the 9 delivery paths and confirmed `d74247010bc8a33d03fd7503cac5d0c719b279223bf5f417572610b698ecab1c` base=ecd9ba4 is the current fixed point, so the proof line must record that digest (the payload line is digest-exempt, so updating it preserves the fixed point). All three round-1 findings verified fixed: Phase 2 Proof checkbox ticked; `## Execution` is exactly `- Executor: executor-wi1` with the coordinator note on a separate ordinary line; `test-results/scenarios-latest.json` reverted — worktree now contains only the 9 declared delivery paths. Round-1 behavioral evidence stands unchanged (source files untouched since audit round 1).
- dispatch audit #audit-r3-2026-12-18-wi1-knowledge-object-model-plan-1-e51f7b32 to audit-wi1
- accepted #audit-r3-2026-12-18-wi1-knowledge-object-model-plan-1-e51f7b32: closure audit round 3 pass; WI1 delivered per design §2.1/§2.3/§2.4 and plan scope with no WI2/WI3/WI4+/WI8 creep payload=d74247010bc8a33d03fd7503cac5d0c719b279223bf5f417572610b698ecab1c ownership=whole-files evidence=worktree contains exactly the 9 declared delivery paths (scenarios-latest.json reverted); auditor re-ran snapshot and confirmed d74247010bc8a33d03fd7503cac5d0c719b279223bf5f417572610b698ecab1c base=ecd9ba4 is the fixed point recorded on the payload line and all four pass lines; round-1 fixes verified (Phase 2 Proof checkbox ticked; Execution exactly "- Executor: executor-wi1"; stale digest corrected); auditor gate re-runs with source untouched since round 1: typecheck exit 0, test exit 0 (544 tests: 534 pass/0 fail/10 skipped), doc-refs exit 0, doc-timeliness exit 0; envelope 8 types + write-time type/status/provenance validation per §2.1; ko_<32-hex> content-addressed deterministic ids; idempotent blobs/<2-hex>/<sha256> store; honest-envelope unresolvedLinks persisted resolved=0 (target-not-found + self-link); §2.3 anchors stored-not-resolved with optional three-state graphFingerprint (WI6/WI7 deferred); FTS rebuild integration with type filter via objectChunk()/indexObject() under ko/<type>/<id> via whitelisted org/system fields, PDF path regression-free; docs aligned (roadmap WI1 ticked, architecture/knowledge-query.md WI1 section, log entry, review-wi1/executor-wi1/audit-wi1 independence)

## Deferred But Adjudicated
