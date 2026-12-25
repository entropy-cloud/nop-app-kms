---
status: active
mission: nop-platform-knowledge-governance
work-item: M3-WI9
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi9-governance-reports-plan Governance Reports As First-Class Knowledge Objects (M3-WI9)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M3-WI9 ("governance reports: coverage/gap reports as first-class knowledge objects with the evidence-citation gate (honest envelope: unresolved/missing links are reported, never claimed complete)", deps WI8, delivered in commit 3e75b650); design `docs/design/nop-platform-knowledge-governance-design.md` §4 (治理报告: coverage/gap reports are ordinary KnowledgeObjects of `type=governance-state`, referencable, supersedeable, MUST carry a gaps section, "完整无缺口"-style conclusions forbidden, envelope validation as a publish gate) + §7 risk 4 (两图指纹不同步: the fingerprint value is pinned into provenance at report-generation time so consumers see its timepoint)
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi8-traceability-navigation-plan.md` (delivered — `traceabilityChain`/`TRACEABILITY_GAP_KINDS` query surface; its Deferred section names WI9 as the declared successor for report objects), `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi11-governance-automation-plan.md` (sibling-module pattern for `governance-state` minting, delivered), `docs/architecture/knowledge-query.md` (owner doc for the query surface)

## Current Baseline

- WI8 (delivered, commit 3e75b650): the coverage/gap derivation exists and is honest — `src/traceability.ts` exports the frozen `TRACEABILITY_GAP_KINDS` (`unimplemented | untested | unresolved-link | degraded-anchor`) and async `traceabilityChain(store, requirementId)` returning the honest envelope `{ requirementId, chain, gaps (always present, possibly empty), coverage: {implemented, verified}, fingerprintState }`; `src/http.ts` `traceabilityGapsData(state, kind)` iterates `ko.list({ type: 'requirement' })`, runs `traceabilityChain` per requirement, and returns `{ requirements, total, kinds }` with empty arrays as answers — never errors, never "complete" claims. Shipped `fingerprintState` is `'absent'` (WI6 absent mode; no code path can produce `matched`/`stale` without the live WI10 resolver seam).
- Knowledge-object persistence: `src/knowledge-objects.ts` `KnowledgeObjectStore` with content-addressed identity — `deriveObjectId` hashes `canonicalIdentity = ko-v1 | type | title | provenance.sourcePath | provenance.producer | provenance.contentHash | bodyHash`; `store.put()` returns `{ created: false }` for an identical payload (this is the idempotence primitive). `ObjectProvenance` is a frozen 4-field shape (`sourcePath`, `contentHash`, `capturedAt`, `producer`); `capturedAt` is NOT part of canonical identity, so timestamp-free bodies dedupe stably (the WI11 `governance-feed.ts` pattern). `ObjectAnchor.graphFingerprint` exists but anchors require `nop-code:`/`vfs:` refs — provenance itself has no fingerprint slot.
- WI11 sibling (delivered): `src/governance-feed.ts` mints `type=governance-state` objects from an external tool capture, with the honest-error path (never an empty success) and merge-window dedup; `src/governance-cli.ts` is WI3's transition/drift CLI. Both are siblings that WI11/WI3 did not let each other modify — that pattern is binding here too.
- CLI entry pattern: sibling files use `src/cli.ts` `parseArgs`/`isEntrypoint`/`runMain`, `--db`/`--blob-root` defaults to `index-data/knowledge-objects.sqlite` + `<db dir>/blobs`, JSON envelope on stdout, exit codes 0/1/2 documented in usage.
- Gap: nothing persists a coverage/gap report as a knowledge object. The WI8 answers are ephemeral query results; there is no referencable, supersedeable report object, no mechanical publish gate that rejects a dishonest "complete coverage" report, and no design §7-risk-4 fingerprint timepoint pinned anywhere.

## Goals

- A report generator (`src/governance-report.ts`) that runs the WI8 gap derivation over the stored knowledge-object store and mints the resulting report as a `type=governance-state` KnowledgeObject: body = the full report (summary, per-requirement coverage rows, and a mandatory `gaps` section — always present, possibly empty, phrased as a list of open items), provenance recording `sourcePath` (the derived-inputs descriptor), `capturedAt`, and the design §7-risk-4 graph fingerprint value pinned at generation time (shipped value `'absent'`, recorded truthfully).
- The evidence-citation publish gate as a pure function: an envelope validator that rejects any report claiming complete coverage without a `gaps` array and rejects forbidden "complete / no-gaps" phrasing, so the honest-envelope rule is mechanical, testable, and runs BEFORE `store.put()` — a failing gate means nothing is minted.
- Idempotent re-generation via content addressing: identical inputs (same store state, same derivation) derive the identical object id and dedupe (`created=false`); changed inputs mint a new object; a `supersedes` typed link chains a new report to the previous one for the same scope.
- A CLI entry consistent with the `governance-cli.ts`/`governance-feed.ts` siblings (new `src/governance-report.ts` module hosting both generator and CLI — Decision in Phase 1), printing the JSON envelope `{ objectId, created, deduped, gate: 'pass' | <failure detail> }` and exiting 0 on mint/dedupe, 1 on usage error, 2 on a gate rejection or derivation error.
- Owner-doc alignment: a current-tense section in `docs/architecture/knowledge-query.md` describing the report object, its gate, and its idempotence contract.

## Non-Goals

- No new HTTP or MCP endpoints: the report is a stored object queryable through the existing object index/search surface (`store.list({ type: 'governance-state' })`, the WI1/WI8 object index); `src/http.ts`, `src/mcp.ts`, `src/v1.ts`, `src/openapi.ts`, `src/api-catalog.ts` are NOT touched (WI10/WI12 own those surfaces).
- No logic changes inside `src/traceability.ts` (frozen WI7 API — consumed, not edited) and no edits to `src/governance.ts`, `src/governance-cli.ts`, `src/governance-feed.ts` (WI3/WI11 siblings stay untouched per the sibling-module pattern).
- No live nop-code fingerprint resolution: the pinned fingerprint value is the shipped `'absent'` state recorded truthfully; `matched`/`stale` become reachable only when the WI10 seam client lands.
- No console views (WI10) and no MCP tools (WI12), including any report-rendering UI.
- No report scheduling/daemon: the generator is invocable only (same adjudication as WI11's feed).
- No roadmap edits and no commits (the coordinator ticks the WI9 checkbox and delivers Git state).

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/knowledge-query.md` (explicit update item, Phase 3), design `docs/design/nop-platform-knowledge-governance-design.md` §4 + §7 risk 4 (read-only contract source), `docs/context/project-context.md` (verification commands)
- Skill Selection Basis: `Skill: none` — no reusable skill covers knowledge-object minting; conventions come from the WI11 sibling pattern (`governance-feed.ts`) and the frozen WI7 API contract in `traceability.ts`.

## Infrastructure And Config Prereqs

- No infra prereqs beyond the existing baseline (Node >= 25 ESM, pnpm workspace; no new ports, env, or secrets). The CLI defaults to the same `index-data/knowledge-objects.sqlite` + `<db dir>/blobs` as the sibling tools.
- No data migration: reports are new content-addressed rows over the existing WI1 schema; no DDL expected. Rollback = delete the minted report object row + blob (disposable derived data).
- Verification Bindings (real commands from `docs/context/project-context.md`; the frontmatter keys bind to these):
  - `test` → `pnpm -C tools/ingest-pipeline test && pnpm -C tools/knowledge-query test`
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-refs` → `node tools/check-doc-references.mjs`
  - `doc-timeliness` → `node tools/check-doc-timeliness.mjs`

## File Overlap Declaration

- New file `tools/knowledge-query/src/governance-report.ts` (generator + validator + CLI in one sibling module) and new `tools/knowledge-query/tests/governance-report.test.ts`. Consumed, NOT edited: `src/traceability.ts` (frozen WI7 API), `src/governance.ts`, `src/governance-cli.ts` (WI3), `src/governance-feed.ts` (WI11), `src/http.ts` (WI8), `src/mcp.ts` (WI12). Strictly-additive read accessor allowed on `src/knowledge-objects.ts` ONLY if the existing `list({ type })` filter proves insufficient (e.g. list-latest-governance-state-by-scope for the supersedes chain) — declared as expected, no write-path, schema, or identity change. Doc surface: `docs/architecture/knowledge-query.md` is ALSO edited by the parallel WI10/WI12 plans — ONE WRITER AT A TIME: this plan's Phase 3 doc edit must be sequenced by the coordinator so that no two plans hold concurrent write claims on that file; if WI10 or WI12 holds an open claim, Phase 3 waits or rebases its section onto their landed state (never a blind merge).

## Phase 1 — Report generator + evidence-citation publish gate (pure core)

Targets: `tools/knowledge-query/src/governance-report.ts`, `tools/knowledge-query/tests/governance-report.test.ts`
Skill: none

- [x] Add (Add): `generateGovernanceReport(store, opts)` — async; iterate stored requirement objects (`store.list({ type: 'requirement' })`), run the frozen WI8 `traceabilityChain` per requirement, and assemble the report payload `{ scope, generatedFrom: { requirementCount, kinds: [...TRACEABILITY_GAP_KINDS] }, coverage: { requirements, implemented, verified, withGaps }, requirements: [{requirementId, coverage, gapCount, fingerprintState}], gaps: [...TraceabilityGap rows with their requirementId], fingerprintState }`. `gaps` is ALWAYS present (an empty array is an honest answer for a fully-covered store, never omitted). An empty store yields the honest empty report (zero requirements, empty gaps) — it is minted like any other, not an error.
- [x] Add (Decision): exact rule of the evidence-citation gate — implement `validateReportEnvelope(report): { ok: true } | { ok: false, violations: string[] }` as a PURE function (no store, no I/O, same input → same verdict). Minimum mechanical rule set to decide and record: (a) a report MUST carry a `gaps` field that is an array (missing or non-array → reject); (b) forbidden-conclusion phrasing is rejected — decide and record the exact token list (proposed baseline: case-insensitive whole-claim matches of "complete coverage", "full coverage", "no gaps", "no missing", "proven complete", "coverage is complete"; a bare word like "complete" inside a per-gap reason must NOT trip the gate — the rule targets summary/conclusion sentences, so decide sentence-scoped matching and record it); (c) a report whose `coverage.withGaps` count is 0 while `requirements.length` > 0 is cross-checked: the `gaps` array must also be empty, else reject (inconsistent envelope). Rationale to record: design §4 makes the gate a publish gate, so the check must be mechanical and pre-put; rejected alternative: prompt-time honesty conventions only (unverifiable). Residual risk: token-based matching cannot catch novel phrasings — the token list is extensible and the test suite pins it.
- [x] Add (Add): mint path — gate FIRST, then `store.put()` of the `type=governance-state` object. A gate rejection mints NOTHING and returns the violations (honest failure, never a silent skip). Body = JSON of the validated report (timestamp-free, per the WI11 dedup pattern) with the mandatory gaps section; title is deterministic for the scope (e.g. `governance-state: traceability-report <scope>`) so identity is stable across re-runs.
- [x] Add (Decision): design §7-risk-4 fingerprint pinning — decide where the pinned graph fingerprint value lives and record it. Constraint: `ObjectProvenance` is a frozen 4-field shape (no fingerprint slot) and `ObjectAnchor` requires `nop-code:`/`vfs:` refs, so neither accepts the value as-is. Options: (a) pin it into provenance-derived identity by hashing the report payload INCLUDING the fingerprint value into `provenance.contentHash`, and record the value itself in the report body evidence block (e.g. `evidence: { graphFingerprint: 'absent', pinnedAt: <excluded from identity> }`); (b) extend `ObjectProvenance` with an optional `graphFingerprint` field (touches the WI1 frozen schema — requires its own additive validation change in `knowledge-objects.ts`). Recommended: (a) — zero schema change, the value is truthfully `'absent'`, its timepoint is visible in the body, and identity still changes if the fingerprint value ever changes. Record choice + rejected alternative + residual risk.
- [x] Add (Add): supersede chaining — when a previous report object for the same scope exists (latest by `store.list({ type: 'governance-state' })` + title/scope match; use an additive read accessor on `knowledge-objects.ts` ONLY if `list({ type })` is insufficient, per the File Overlap Declaration) and a NEW object id is minted, attach a `supersedes` typed link to the previous report id so the old report stays stored and back-linked (design §4: 可被 supersede).
- [x] Add (Proof): `tests/governance-report.test.ts` — seeded stores covering: full chain / missing test leg / missing anchor leg / unresolved link / empty store; gate accepts every honest report INCLUDING the all-gaps and empty-store ones; gate rejects each violation class ((a) missing/non-array gaps, (b) each forbidden token, (c) count inconsistency) with named violations; gate rejection mints nothing (store unchanged asserted); identical inputs re-run → same object id, `created=false` (idempotence); changed store state → new id + supersedes link to the old report.
- [x] Proof: `pnpm -C tools/knowledge-query test` (scope: governance-report suite green) and `pnpm -C tools/knowledge-query run typecheck` exit 0.

Exit Criteria:

- [x] The generator over any stored ko store produces a validated, content-addressed `governance-state` report whose `gaps` array is always present, whose unresolved/missing links are reported (never claimed complete), and whose pinned fingerprint value is truthfully `'absent'` today; re-running on unchanged inputs dedupes (no new object).
- [x] No owner-doc update required in this phase (the normative doc surface is Phase 2's consolidated item).
- [x] `docs/logs/` updated — satisfied by decision-bearing entries only (the gate-rule and fingerprint-pinning decisions); if nothing else needs the log, state "No log entry required" rather than writing filler.

## Phase 2 — CLI entry + owner-doc surface

Targets: `tools/knowledge-query/src/governance-report.ts` (CLI section), `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add (Decision): CLI hosting — decide new sibling file `src/governance-report.ts` hosting generator + validator + CLI (recommended: matches the sibling-module pattern, WI3/WI11 files untouched, no shared-file contention with parallel plans) versus a new subcommand inside `governance-cli.ts` (rejected-by-default: edits a WI3 delivered file against the sibling pattern). Record choice + rationale.
- [x] Add (Add): `node src/governance-report.ts generate [--db <path>] [--blob-root <dir>] [--repo-root <dir>] [--help]` following the sibling conventions (`src/cli.ts` parseArgs/isEntrypoint/runMain; JSON envelope `{ objectId, created, deduped, gate, violations? }` on stdout; exit 0 mint or dedupe, 1 usage error, 2 gate rejection or derivation error with the violations printed). No merge window (unlike the WI11 feed): report generation is derived-state recomputation, and content addressing already makes repeated invocations dedupe — record this difference in the usage text.
- [x] Add (Proof): additive CLI cases in `tests/governance-report.test.ts` (spawn or `main()` level, matching the sibling test style): clean generate on a seeded store, dedupe on immediate re-run, exit 2 on a gate rejection, usage/help behavior; assert the minted object is retrievable via the existing object surface (`store.get(objectId)` and `store.list({ type: 'governance-state' })`).
- [x] Add (Add): `docs/architecture/knowledge-query.md` — current-tense "Governance Reports (WI9)" section after the WI8 section: report object type/scope, the evidence-citation gate rule (the exact tokens and sentence-scoping decided in Phase 1), idempotence/supersede contract, pinned `'absent'` fingerprint semantics (design §7 risk 4), and the CLI invocation; earlier sections untouched. Respect the File Overlap Declaration one-writer-at-a-time ordering against WI10/WI12.
- [x] Proof: full verification on the final worktree, all four bound keys, real commands from the Verification Bindings: `pnpm -C tools/ingest-pipeline test && pnpm -C tools/knowledge-query test` (`test`), `pnpm -C tools/knowledge-query run typecheck` (`typecheck`), `node tools/check-doc-references.mjs` (`doc-refs`), `node tools/check-doc-timeliness.mjs` (`doc-timeliness`) — all exit 0; any scoped pass labeled scoped with residual risk named.

Exit Criteria:

- [x] A cold session can generate a report with one CLI call, re-run it idempotently (dedupe, exit 0), and see a gate rejection (exit 2, violations printed, nothing minted) on a doctored dishonest payload.
- [x] `docs/architecture/knowledge-query.md` documents the delivered report object current-tense with the exact gate rule; doc hygiene checks pass; the WI10/WI12 write-ordering constraint was honored (no concurrent write).
- [x] `docs/logs/` carries the aggregate WI9 entry per `docs/age-guides/log-writing.md` (decision-bearing content only) — or "No log entry required" if all decisions were already logged in Phase 1.

## Draft Review Record

- dispatch review #review-b1-2026-12-18-wi9-governance-reports-plan-1-a3f8c2d1 to review-wi9-10-12
- 2026-12-18：iteration 1，共识 pass #review-b1-2026-12-18-wi9-governance-reports-plan-1-a3f8c2d1
  Cold-start continuity verified: baseline, goals, targets, and all four verify-key bindings are self-contained against commit 3e75b650 (`TRACEABILITY_GAP_KINDS`, `traceabilityChain` envelope, `deriveObjectId` dedupe, WI11 `governance-feed.ts` sibling pattern all match real code). Scope correct: report as `type=governance-state` object, pure `validateReportEnvelope` gate runs BEFORE `store.put()` with nothing minted on rejection, supersede chaining over the existing `supersedes` link kind, pinned fingerprint truthfully `'absent'`, no HTTP/MCP/api-catalog/openapi edits. `supersedes` exists in `LINK_KINDS` (knowledge-objects.ts) so the chaining item is grounded. Anti-slacking clean: no forbidden hedge words in-scope; deferred items carry reopening events. One-writer-at-a-time ordering on `knowledge-query.md` declared.
  Non-blocking notes: (1) Phase 1's "additive read accessor" allowance on `knowledge-objects.ts` is appropriately pre-declared but the executor must keep it read-path-only; (2) gate token list is correctly framed as a Phase 1 Decision, not a fait accompli.

## Verification

- payload 97b592054d0f4c9d6d20102b650d19339494a941b6b2d43f39345d069ddafbb0 base=d7b7bef302d1991ef9adb3ee37741fafae9e4cde paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi9-governance-reports-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/governance-report.ts","tools/knowledge-query/tests/governance-report.test.ts"]
- pass test 2026-12-18-wi9-lead-test exit=0 payload=97b592054d0f4c9d6d20102b650d19339494a941b6b2d43f39345d069ddafbb0
- pass typecheck 2026-12-18-wi9-lead-tc exit=0 payload=97b592054d0f4c9d6d20102b650d19339494a941b6b2d43f39345d069ddafbb0
- pass doc-refs 2026-12-18-wi9-lead-docrefs exit=0 payload=97b592054d0f4c9d6d20102b650d19339494a941b6b2d43f39345d069ddafbb0
- pass doc-timeliness 2026-12-18-wi9-lead-doctime exit=0 payload=97b592054d0f4c9d6d20102b650d19339494a941b6b2d43f39345d069ddafbb0
## Closure

- dispatch audit #audit-coldstart-2026-12-18-wi9-governance-reports-plan-1-7e4c1a92 to audit-wi9
- rejected #audit-coldstart-2026-12-18-wi9-governance-reports-plan-1-7e4c1a92: single blocking reason — ## Execution still carries the original placeholder coordinator note ("record the actual executing session here if a resumed/re dispatched executor differs") instead of the actual completion chain (executor-wi9 + executor-wi9b died on provider rate limits mid-run; coordinator finalized: doc-reference fix in docs/architecture/knowledge-query.md line 288, 18 checkbox ticks after substance verification, verification re-runs), violating AGENTS.md Hard Rule 4 "record actual actors in the plan" and closure criterion 5. Everything else audited clean: worktree = exactly the 6 declared delivery paths + the untracked pending WI10 draft (ignored), knowledge-objects.ts/traceability.ts/WI3/WI11/HTTP/MCP files absent from the diff, test-results/scenarios-latest.json untouched; snapshot re-run reproduces payload=97b592054d0f4c9d6d20102b650d19339494a941b6b2d43f39345d069ddafbb0 base=d7b7bef302d1991ef9adb3ee37741fafae9e4cde; governance-report module matches design §4 + §7 risk 4 (gaps always carried, pure sentence-scoped validateReportEnvelope with tokens {complete coverage, full coverage, no gaps, no missing, proven complete, coverage is complete} run before store.put, gate rejection mints nothing, fingerprint 'absent' pinned in body evidence and hashed into provenance.contentHash per option (a), timestamp-free idempotent dedupe created=false, supersedes chaining, CLI exit 0/1/2); 16/16 governance-report tests pass (node --test), typecheck + check-doc-references + check-doc-timeliness exit 0; roadmap WI9 ticked, WI9 log entry present after WI8's, owner-doc section present; plan-status --check receipt integrity PASS. Coordinator must record the actual Execution chain (which changes the payload → renew snapshot + pass lines) before re-audit.
- dispatch audit #audit-reclose-2026-12-18-wi9-governance-reports-plan-1-b3d9c4e1 to audit-wi9
- accepted #audit-reclose-2026-12-18-wi9-governance-reports-plan-1-b3d9c4e1: re-audit clean after the sole blocking reason was remediated — ## Execution now records the actual completion chain (executor-wi9 partial + executor-wi9b owner-doc/log + coordinator lead's mechanical finalization), satisfying AGENTS.md Hard Rule 4 and closure criterion 5; worktree remains exactly the 6 declared delivery paths + the ignored untracked WI10 draft, knowledge-objects.ts/traceability.ts/WI3/WI11/HTTP/MCP absent from the diff, test-results/scenarios-latest.json untouched; snapshot re-run reproduces payload=97b592054d0f4c9d6d20102b650d19339494a941b6b2d43f39345d069ddafbb0 base=d7b7bef302d1991ef9adb3ee37741fafae9e4cde with the payload line and all four pass lines carrying it; governance-report module matches design §4 + §7 risk 4 (gaps always carried, pure sentence-scoped validateReportEnvelope with the 6 pinned tokens run before store.put, gate rejection mints nothing, fingerprint 'absent' pinned in body evidence and hashed into provenance.contentHash per option (a), timestamp-free idempotent dedupe created=false, supersedes chaining, CLI exit 0 mint/dedupe / 1 usage / 2 gate rejection); re-verified by auditor: 16/16 governance-report tests pass, typecheck + check-doc-references + check-doc-timeliness exit 0; roadmap WI9 ticked, WI9 log entry after WI8's, owner-doc section present; ownership=whole-files.

## Execution

- Executor: executor-wi9

Coordinator completion record: executor-wi9 landed src/governance-report.ts + tests (incomplete) and died on a provider rate limit; executor-wi9b resumed, fixed typecheck, and updated the owner doc + log, then also died on a rate limit during final reporting. The coordinator (lead) finalized the remainder mechanically on their combined work: one doc-reference fix in knowledge-query.md (tests/... → tools/knowledge-query/tests/...), the 18 checkbox ticks after verifying each maps to landed substance, and the verification re-runs recorded in ## Verification. Actual executing sessions: executor-wi9, executor-wi9b; coordinator finalization: lead.

## Deferred But Adjudicated

### Report surfaces on /v1, MCP, and console

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: this plan deliberately adds no HTTP/MCP/console surface — the report is queryable through the existing object index/search; roadmap WI10 (console traceability views incl. the gap board) and WI12 (MCP tools) own consumption surfaces.
- Successor Required: `yes` — reopening event: WI10 or WI12 plan activation on this roadmap.

### Scheduled/automated report regeneration

- Classification: `watch-only residual`
- Why Not Blocking Closure: the generator is invocable only (same adjudication as WI11's feed scheduling); automation cadence is a governance-policy decision no work item currently owns.
- Successor Required: `no` — reopening event: a roadmap item or governance policy that names a report schedule.
