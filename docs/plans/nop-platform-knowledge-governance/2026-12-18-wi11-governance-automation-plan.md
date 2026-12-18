---
status: active
mission: nop-platform-knowledge-governance
work-item: M4-WI11
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi11-governance-automation-plan Governance Automation Feed (M4-WI11)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M4-WI11; design `docs/design/nop-platform-knowledge-governance-design.md` §2.2 (plan-status table row + WI11 note) + §4
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi2-producer-adapters-plan.md` (producer pattern, delivered); `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi6-code-anchor-integration-plan.md` (file-set overlap on `docs/architecture/knowledge-query.md` — ordering declared below)

## Current Baseline

- `tools/plan-status.mjs` is a standalone Node CLI: `--check <plan>`, `--list [dir]`, `--unfinished [dir]`, `--roadmap <roadmap.md>` (checkbox count + remaining lines, text to stdout), plus the plan-setter mode. All output is human-readable text; no machine-readable mode exists.
- WI2 delivered producer adapters (`tools/knowledge-query/src/producers.ts`): `captureBatch(source, opts)` returns a `CaptureEnvelope` of objects with provenance (source path, hash, timestamp); content-hash dedup rides the blob layer. Sources today: requirement, plans, test-results, decisions.
- WI1 delivered the knowledge-object API (`tools/knowledge-query/src/knowledge-objects.ts`, `types.ts`): typed objects including `governance-state`, persisted via `tables.ts` `KNOWLEDGE_OBJECT_SCHEMA` + `blobs.ts` content-addressed store.
- Design §2.2 maps `plan-status.mjs --roadmap` output to `governance-state` objects (body = result, provenance = roadmap path + capture time) and names the WI11 deliverable: a `--json` machine-readable mode on plan-status.mjs. No KMS ingestion of roadmap/workitem health exists today.

## Goals

- `tools/plan-status.mjs` gains `--json` machine-readable output emitting the SAME data the text modes already produce (per roadmap: work-item checkbox states/counts/remaining lines; per plan check: status/verification/receipt facts). No logic change to the underlying analysis — a serialization of existing results only. Existing text output and all existing flags/behaviors stay byte-identical (backward compatibility is a proof item, not an assumption).
- A small feed in `tools/knowledge-query` ingests that JSON into `governance-state` knowledge objects via the WI1 object API, following the `producers.ts` capture-batch pattern: provenance records the roadmap/plan path and capture timestamp; content-hash dedup prevents capture storms for high-frequency checkbox churn (design §7 risk 2).
- Roadmap/workitem health becomes queryable knowledge: objects indexed through the existing rebuild pipeline so they appear in search/graph like any other type.

## Non-Goals

- No change to plan-status.mjs analysis logic, receipt grammar, format checks, or the legacy human-facing setter — `--json` is additive serialization only.
- No scheduled/cron automation in this plan — the feed is invocable (CLI) and merge-windowed; scheduling is a later concern (design §2.2 "定时/触发式拉取" stays a decision for the roadmap owner).
- No governance reports, coverage/gap report objects, or envelope publish gates (WI9 scope).
- No new HTTP/MCP query endpoints — queryability arrives through the existing index/search surface only.
- No roadmap checkbox writes by the feed — read-only ingestion; the roadmap's checkbox remains the single work-item status surface (AGENTS.md hard rule 6).

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md` (§2.2, §4, §7), `docs/architecture/knowledge-query.md`, `docs/context/project-context.md`
- Skill Selection Basis: `Skill: none` — plan-status serialization + producer-style ingestion follow existing in-repo patterns; no reusable skill applies.

## Infrastructure And Config Prereqs

- No infra prereqs beyond existing baseline (runs locally against `docs/roadmaps/` + `docs/plans/`; uses the existing knowledge-query store/index).

## Phase 1 — `plan-status.mjs --json` mode (additive, text output untouched)

Targets: `tools/plan-status.mjs`, a new or existing test harness for the tool (e.g. `tests/plan-status.test.mjs` following repo test conventions)
Skill: none

- [x] Add (Decision): define the JSON schema for `--json`: one shape per mode — roadmap mode (per-work-item id, checked state, raw line, counts, remaining lines) and check/list modes (plan file, frontmatter status, work-item, unfinished/verification facts as the text mode already computes). Schema documented in the tool's header comment; stable field names, no prose keys.
- [x] Add (Add): implement `--json` flag dispatching: `--roadmap <r> --json`, `--check <p> --json`, `--list [--json]` emit `JSON.parse`-able output to stdout with exit codes unchanged. Refactor limited to extracting the already-computed result objects before their text formatting — no logic change.
- [x] Proof (Proof): golden-output test proving every pre-existing text mode's stdout is byte-identical with and without the change (backward-compat proof item), and `--json` output parses and matches the fixture data for a sample roadmap + sample plan.
- [x] Proof: repo-level verification: `node tools/plan-status.mjs --check <a known plan>` and `--roadmap docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` (text, unchanged) plus `--json` variants run clean; `node tools/plan-status.mjs --check <this plan>` clean.

Exit Criteria:

- [x] `--json` emits the same facts as text mode; all legacy invocations behave identically (proven by test).
- [x] No owner-doc update required in this phase — the tool's header documents usage; the KMS-facing contract lands in Phase 2/3 docs.
- [x] `docs/logs/` updated — satisfied by the backward-compat contract decision entry; otherwise "No log entry required".

## Phase 2 — governance feed in tools/knowledge-query

Targets: `tools/knowledge-query/src/producers.ts` (or a sibling `governance-feed.ts` reusing its envelope), `tools/knowledge-query/src/governance.ts`/`governance-cli.ts` (CLI entry), `tools/knowledge-query/tests/`
Skill: none

- [x] Add (Add): implement the feed: spawn/read `node tools/plan-status.mjs --roadmap <path> --json`, map the result to a `governance-state` knowledge object via the WI1 object API — body = the health data, provenance = roadmap path + capture timestamp + producer identity (`plan-status-feed`), content hash dedup on the serialized payload.
- [x] Add (Add): capture merge window for checkbox churn per design §7 risk 2: unchanged content hash within the window skips re-ingest (window constant recorded as a Decision with rationale).
- [x] Add (Decision): error-path semantics — if plan-status.mjs exits nonzero or emits unparseable JSON, the feed records an unresolved/error entry through the honest-envelope pattern (never an empty-success object); rationale recorded.
- [x] Add (Proof): tests: fixture roadmap JSON ingests into a `governance-state` object with correct provenance; re-run with unchanged content is deduped (no duplicate object); malformed JSON yields the honest error path; object is retrievable via the existing query/index surface.
- [x] Proof: `pnpm -C tools/knowledge-query test && pnpm -C tools/knowledge-query run typecheck` pass.

Exit Criteria:

- [x] Roadmap/workitem health is stored as `governance-state` objects, deduped, provenance-complete, and queryable through the existing index/search surface.
- [x] `docs/architecture/knowledge-query.md` updated in the same change (feed + `governance-state` producer documented, current-tense) — subject to the WI6 ordering note below (one writer at a time).
- [x] `docs/logs/` updated — satisfied by the feed/merge-window decision entry.

## Phase 3 — Docs pass and full verification

Targets: `docs/architecture/knowledge-query.md` (final), plan receipts
Skill: none

- [x] Fix (Add): finalize `docs/architecture/knowledge-query.md`: `--json` contract, governance feed path, dedup/window/error semantics. If WI6's doc edit landed meanwhile, rebase this edit on its version (declared overlap; serialization order: whichever plan's doc pass runs second rebases — no concurrent writes).
- [x] Proof (Proof): `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs` clean; full `pnpm -C tools/knowledge-query test && pnpm -C tools/knowledge-query run typecheck` green; plan-status backward-compat proof re-run.
- [x] Proof (Proof): `node tools/plan-status.mjs --check docs/plans/nop-platform-knowledge-governance/2026-12-18-wi11-governance-automation-plan.md` clean before hand-off.

Exit Criteria:

- [x] Docs current-tense and reference-clean; all `verify` commands run from `docs/context/project-context.md` and recorded in `## Verification`.
- [x] `docs/logs/` updated — one aggregate closure entry for WI11; otherwise "No log entry required".

## Execution

- Executor: executor-wi11

Coordinator dispatch note: executor-wi11 was dispatched by coordinator lead.

## Draft Review Record

- dispatch review #review-rev1-2026-12-18-wi11-governance-automation-plan-1-463103cb to review-wi5-6-11
- 2026-12-18：iteration 1，共识 pass #review-rev1-2026-12-18-wi11-governance-automation-plan-1-463103cb
  Reviewer: review-wi5-6-11 (independent, not the drafter). Verdict detail: scope correct — `--json` is strictly additive serialization of already-computed results with byte-identical text output proven by a golden backward-compat test (a proof item, not an assumption); exit codes unchanged; no analysis-logic or receipt-grammar change (Non-Goals explicit). Feed correctly rides the WI1 object API through the `producers.ts` `captureBatch`/`CaptureEnvelope` pattern into `governance-state` objects, with content-hash dedup against capture storms (design §7 risk 2) and an honest error path (nonzero exit / unparseable JSON → unresolved entry, never empty-success). Baseline verified against real code: `--check/--list/--unfinished/--roadmap` flags exist as described in `tools/plan-status.mjs`; `captureBatch` and the WI1 governance-state type exist; matches design §2.2 WI11 note exactly. Roadmap checkbox write prohibition respects AGENTS.md hard rule 6. Verify keys bind to real project-context commands; plan-status --check self-gate in Phase 3. Non-blocking findings: (1) Phase 2 Targets name `governance.ts`/`governance-cli.ts`, which are WI3's already-delivered modules (transition/drift CLI) — prefer the sibling `governance-feed.ts` option and do not modify WI3's contract surfaces, or record the WI3-ownership overlap explicitly; (2) the knowledge-query.md ordering note names only WI6 — WI5's Phase 3 also edits that file; the one-writer-at-a-time rule should cover all three plans (WI5/WI6/WI11); (3) merge-window constant should name its design §7 rationale value explicitly in the Decision item as planned. Anti-slacking compliant: scheduled automation correctly deferred as out-of-scope improvement with a named promotion trigger.

## Verification
- payload 3e0a14b21b2d8e944ed354e967aa49dd39a762a8769f0664ba09862050c462a3 base=72cfc36dd09329949970702049148184c3be7139 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi11-governance-automation-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/governance-feed.ts","tools/knowledge-query/tests/governance-feed.test.ts","tools/plan-status.mjs","tools/tests/fixtures/plan-status/golden-check.txt","tools/tests/fixtures/plan-status/golden-list.txt","tools/tests/fixtures/plan-status/golden-roadmap.txt","tools/tests/fixtures/plan-status/golden-unfinished.txt","tools/tests/fixtures/plan-status/golden-usage.txt","tools/tests/fixtures/plan-status/plans/2026-01-01-sample-plan.md","tools/tests/fixtures/plan-status/sample-plan.md","tools/tests/fixtures/plan-status/sample-roadmap.md","tools/tests/plan-status.test.mjs"]
- pass test 2026-12-18-wi11-lead-test exit=0 payload=3e0a14b21b2d8e944ed354e967aa49dd39a762a8769f0664ba09862050c462a3
- pass typecheck 2026-12-18-wi11-lead-tc exit=0 payload=3e0a14b21b2d8e944ed354e967aa49dd39a762a8769f0664ba09862050c462a3
- pass doc-refs 2026-12-18-wi11-lead-docrefs exit=0 payload=3e0a14b21b2d8e944ed354e967aa49dd39a762a8769f0664ba09862050c462a3
- pass doc-timeliness 2026-12-18-wi11-lead-doctime exit=0 payload=3e0a14b21b2d8e944ed354e967aa49dd39a762a8769f0664ba09862050c462a3


## Closure

- dispatch audit #audit-audit1-2026-12-18-wi11-governance-automation-plan-1-1cb88bb8 to audit-wi11
- accepted #audit-audit1-2026-12-18-wi11-governance-automation-plan-1-1cb88bb8: Independent closure audit (cold start, auditor audit-wi11 ≠ drafter/reviewer/executor) PASS — ownership=whole-files: uncommitted worktree contains exactly the 16 declared delivery paths plus the unrelated untracked WI6 plan draft (ignored), no test-results/ modification (suite run then restored via git checkout); behavior verified by reading the tools/plan-status.mjs diff — strictly additive serialization-only refactor extracting already-computed result objects, exit codes and receipt grammar untouched, golden-output test re-run by auditor 5/5 pass proving legacy text stdout byte-identical; governance-feed.ts is a NEW sibling module (WI3's governance.ts/governance-cli.ts diff-free, absent from git status), rides the WI1 store.put content-hash path with sha256(raw stdout) contentHash, 5-min MERGE_WINDOW_MS per design §7 risk 2 with disposable gitignored index-data state absent from delivery paths, honest capture-error object on nonzero exit/unparseable JSON with CLI exit 2, no roadmap writes; deviations legitimate — 3 eslint-disable comments in governance-feed.ts each carry a rationale (lint not a bound verify key), doc section "Governance Automation Feed (WI11)" placed after WI3's governance subsection in docs/architecture/knowledge-query.md; auditor independently re-ran: plan-status golden test 5/5, knowledge-query suite 583 pass/0 fail/10 skipped, typecheck exit 0, check-doc-references exit 0, check-doc-timeliness exit 0, plan-status --check receipt integrity PASS exit 0; snapshot re-run read-only over the same 16 paths enumerated in the payload line reproduces the fixed point payload=3e0a14b21b2d8e944ed354e967aa49dd39a762a8769f0664ba09862050c462a3 base=72cfc36dd09329949970702049148184c3be7139; roadmap WI11 ticked, WI11 log entry present in docs/logs/2026/12-18.md, ## Execution = executor-wi11.

## Deferred But Adjudicated

### Scheduled/triggered capture automation

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: design §2.2 names the pull model ("定时/触发式拉取") but no roadmap work item assigns a scheduler; WI11's exit is queryable health, not autonomous polling.
- Successor Required: `no` — promotion trigger: a roadmap decision to run capture on a schedule (then fold into the capturing plan's CLI entry, e.g. cron/launchd or a server-side tick).
