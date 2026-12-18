---
status: active
mission: nop-platform-knowledge-governance
work-item: M1-WI2
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi2-producer-adapters-plan Producer Adapters For Lifecycle Artifacts (M1-WI2)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M1-WI2; design `docs/design/nop-platform-knowledge-governance-design.md` §2.2 (producer adapters table)
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi1-knowledge-object-model-plan.md` (executed; delivery pending — this plan starts only after WI1 merge-back)

## Current Baseline

- WI1 landed the knowledge-object model in `tools/knowledge-query/src/knowledge-objects.ts`: envelope with types `requirement | design | plan | workitem | test-result | analysis-finding | decision | governance-state`, statuses `draft | accepted | superseded | deprecated`, `ObjectProvenance { sourcePath, contentHash, capturedAt, producer }`, typed links, anchors, and honest-envelope unresolved-link handling. Bodies go through the content-addressed blob store (`src/blobs.ts`, shared `blobs/<2-hex>/<sha256>` tree), so content-hash dedup is natural: writing the same artifact twice mints the same object id (id is derived from a canonical identity string that includes `contentHash`).
- `tools/knowledge-query/src/cli.ts` provides shared arg parsing / entrypoint plumbing (`parseArgs`, `isEntrypoint`, `runMain`); each tool ships its own entry module. No producer/ingest connectors exist yet: nothing reads lifecycle artifacts into the knowledge-object store.
- `tools/plan-status.mjs` emits text status output only (`--roadmap`, `--check`, `--list`, `--unfinished`). Its `--json` machine-readable mode is **WI11's deliverable, not WI2's** (design §2.2 note): WI2 consumes the existing text/file surfaces directly (plan frontmatter + roadmap checkbox parsing) and does not modify `tools/plan-status.mjs`.
- Drift detection is WI3; status transition governance is WI3. This plan only produces objects (all ingested objects land as `status: draft` with truthful provenance; lifecycle changes are not in scope).

## Goals

- A producer adapter module in `tools/knowledge-query` (`src/producers.ts` + per-source adapters) that ingests four source families into the WI1 knowledge-object store, each object carrying provenance (source path, sha256 content hash, capture timestamp, producer id):
  1. **nop-entropy requirement docs** → `type=requirement` (source root configurable; default `~/app/nop-entropy/docs/requirements/` per `docs/context/public-tool-locations.md` conventions; when the external root is absent, that source is skipped and the skip is reported, never faked).
  2. **This repo's plans and roadmaps** — `docs/plans/**/*-plan.md` and `docs/roadmaps/*.md` → one `type=plan` object per plan file (frontmatter fields mapped into body/header text), and `type=workitem` + `type=governance-state` objects derived from roadmap work-item checkboxes (checkbox state at capture time becomes the object body text).
  3. **Test results** — `test-results/` tree and e2e run logs → `type=test-result`.
  4. **Decision records** — ADR/decision files → `type=decision`.
- A CLI entry (`tools/knowledge-query/src/ingest-lifecycle.ts`, run via `node src/ingest-lifecycle.ts --source <family> [--path <root>]`) that runs one capture pass and prints an honest envelope: per-source object ids minted, unchanged (deduped) counts, and skipped sources with reasons.
- Content-hash dedup: re-running a capture over unchanged sources produces zero new objects (WI1 identity derivation gives this for free; the adapter must not bypass it).
- A capture-batch Decision for checkbox churn (design §7 risk 2 merge-window): a single CLI invocation is one capture batch — all roadmap/plan objects captured in one run share one `capturedAt` batch marker and the CLI refuses zero-interval back-to-back reruns over identical inputs via the content-hash dedup instead of a scheduler. No daemons, no timers.

## Non-Goals

- No status lifecycle / transition records / supersede back-links (WI3).
- No drift detection (WI3).
- No modification of `tools/plan-status.mjs` (its `--json` mode is WI11); no governance automation feeds (WI11).
- No REST/MCP/query surface changes, no graph.ts edge extensions, no traceability links between requirement and code (WI7/WI8).
- No nop-resource indexing, anchors resolution, or `nop-code:` URI work (WI4/WI6).
- No scheduling daemon or file-watcher; capture is explicit CLI invocation only.

## Task Route

- Type: `implementation-only change` (new connectors over an existing, freshly executed model)
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md` (§2.2, §7 risk 2), `docs/architecture/knowledge-query.md`, `docs/architecture/system-baseline.md`
- Skill Selection Basis: none apply (implementation plan; git skill only at delivery)

## Infrastructure And Config Prereqs

- No new external services. Node >= 25 ESM, pnpm workspace per `docs/context/project-context.md`.
- nop-entropy source root read-only path may be provided via `--path`; no secrets, no network. When the external root is absent, that adapter reports `skipped` in its envelope (honest envelope) and exits 0 only if at least the in-repo sources succeeded; full-absence is exit 2.
- No data migration: new objects only; rollback = delete minted ko rows / blobs by producer id (all WI2 objects carry `producer` starting with a distinctive adapter prefix).

Verification key bindings (from `docs/context/project-context.md`):

- `test` → `pnpm -C tools/knowledge-query test`
- `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
- `doc-refs` → `node tools/check-doc-references.mjs`
- `doc-timeliness` → `node tools/check-doc-timeliness.mjs`

## Phase 1 — Adapter module and file-family connectors

Targets: `tools/knowledge-query/src/producers.ts`, `tools/knowledge-query/tests/producers.test.ts`
Skill: none

- [x] (Add) `producers.ts` exports `captureBatch(source: string, opts)` returning the batch envelope (`{ minted, deduped, skipped[] }`), plus per-family adapters. Every adapter fills `ObjectProvenance` with the real source path, `sha256Hex` of the file bytes, ISO-8601 `capturedAt` shared across the batch, and `producer` = `wi2-adapter/<family>`. Writes go through the existing `knowledge-objects.ts` write path (no direct SQL).
- [x] (Add) Connectors: (a) requirements adapter (external root, front-matter/title → object title, body verbatim into blob); (b) plans/roadmaps adapter: parse `docs/plans/**/*-plan.md` frontmatter (status/mission/work-item) into `plan` objects; parse roadmap `### M<n>` sections' `- [x]/- [ ] WI<a>` lines into `workitem` objects and one `governance-state` object per roadmap capture summarizing checkbox state; (c) test-results adapter over `test-results/` and e2e log files → `test-result`; (d) decisions adapter over decision/ADR paths → `decision`.
- [x] (Decision) Capture-batch merge approach for checkbox churn (design §2.2 collection merge-window, §7 risk 2): **one CLI invocation = one capture batch with one shared `capturedAt`**, dedup by content hash (unchanged roadmap → same governance-state id, no new row). Alternatives rejected: a timed merge window / daemon (over-engineering for the current single-operator repo; adds a process to babysit and a config knob with no consumer), and per-file capture timestamps on roadmap-derived objects (would fragment one logical snapshot into N micro-versions). Residual risk: two batches run within the same minute on genuinely changed checkboxes produce two governance-state versions — acceptable, both retained with truthful timestamps, WI3 lifecycle handles supersede later.
- [x] (Proof) Unit tests: fixture trees (tiny fake plan/roadmap/test-result/decision files) mint objects with correct type/title/provenance; re-capture over identical fixture yields zero minted; unknown source family and missing external root produce the honest skipped envelope; malformed frontmatter is a rejected capture (not a silent fallback).

Exit Criteria:

- [x] Adapters land for all four families; every minted object carries complete provenance; dedup is observable in tests (success and failure modes).
- [x] No owner-doc update required for Phase 1 (module contract documented in source header comment per repo convention; architecture update happens with the CLI surface in Phase 2).
- [x] `docs/logs/` updated — satisfied by the Phase 1 Decision entry only if capture merge-window behavior changes the recorded decision; otherwise "No log entry required". → No log entry required (the capture-batch Decision landed exactly as recorded in this plan; no change to any previously recorded decision).

## Phase 2 — CLI entry, envelope output, verification

Targets: `tools/knowledge-query/src/ingest-lifecycle.ts`, `tools/knowledge-query/tests/ingest-lifecycle.test.ts`, `docs/architecture/knowledge-query.md`
Skill: none

- [x] (Add) CLI entry `src/ingest-lifecycle.ts` using `src/cli.ts` plumbing (`parseArgs`/`isEntrypoint`/`runMain`): `--source requirement|plans|test-results|decisions|all`, optional `--path <root>` override, `--db <path>` passthrough for test isolation. Prints the batch envelope (minted/deduped/skipped + object ids) to stdout; exit codes: 0 clean, 1 usage/config error, 2 all sources skipped.
- [x] (Proof) Run the real capture against this repo: `node tools/knowledge-query/src/ingest-lifecycle.ts --source all` mints plan/workitem/governance-state/decision/test-result objects from the live tree; run it twice — second run reports `minted: 0`. Record the observed counts in the phase notes (they are the proof, not a claim).
  - Executor evidence (live tree, run 1): minted 147 (32 plan, 107 workitem, 7 governance-state, 1 test-result), deduped 0, exit 0. Run 2 (identical inputs): minted 0, deduped 147, all `created=false`. Skipped honestly in both runs: `requirement` (`~/app/nop-entropy/docs/requirements` absent on this machine) and `decisions` (this repo has no `docs/decisions/` directory yet) — deviation from the plan's expected live decision-object minting, honest skip per the goals section.
- [x] (Proof) Full verification: `pnpm -C tools/knowledge-query test`, `pnpm -C tools/knowledge-query run typecheck`, `node tools/check-doc-references.mjs`, `node tools/check-doc-timeliness.mjs`. All exit 0 (557 pass / 0 fail in the suite; `test-results/scenarios-latest.json` regenerated by the suite and restored).

Exit Criteria:

- [x] CLI produces the honest envelope on success, skip, and error paths; idempotent re-capture demonstrated on the live repo.
- [x] `docs/architecture/knowledge-query.md` updated with the ingest CLI surface (one paragraph: command, source families, envelope shape).
- [x] `docs/logs/` updated with one decision-bearing entry recording the capture-batch Decision outcome (or "No log entry required" if Phase 1 already recorded it). → No log entry required (decision landed as recorded; no outcome change to log).

## Execution

- Executor: executor-wi2

Coordinator dispatch note: executor-wi2 was dispatched by coordinator lead.
## Draft Review Record

- dispatch review #review-batch1-2026-12-18-wi2-producer-adapters-plan-1-a3f81c02 to review-wi2-wi3
- 2026-12-18：iteration 1，共识 accepted #review-batch1-2026-12-18-wi2-producer-adapters-plan-1-a3f81c02
Reviewer findings (cold start, independent batch dispatch): baseline checks out against the live WI1 API — `KnowledgeObjectStore.put/get/has/list/count`, `ObjectProvenance`, `sha256Hex` (src/blobs.ts), and the `parseArgs`/`isEntrypoint`/`runMain` plumbing in src/cli.ts all exist as the plan assumes; the dedup claim is correct because `capturedAt` is excluded from `canonicalIdentity`, so one shared batch timestamp does not break re-capture idempotence. Scope is correct: four connector families per design §2.2, capture-batch Decision with rejected alternatives and residual risk, no daemon, `tools/plan-status.mjs` untouched and correctly deferred to WI11. Anti-slacking clean (no forbidden hedges; Deferred item names successor and reopening event). Verify keys bind to real commands in docs/context/project-context.md. Non-blocking note: the batch envelope's `deduped` count must come from `put()` returning `created=false` — keep that mapping explicit in Phase 1 tests so deduped is observable, not inferred.

## Verification
- payload 8d7cf706c02c15a150a2ff0f80ab81eb3ab1e81341ff98e7c184df733235efc7 base=d7ca9aeb8b053fdcbb08c55f97afcb546dfdba78 paths=["docs/architecture/knowledge-query.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi2-producer-adapters-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/ingest-lifecycle.ts","tools/knowledge-query/src/producers.ts","tools/knowledge-query/tests/ingest-lifecycle.test.ts","tools/knowledge-query/tests/producers.test.ts"]
- pass test 2026-12-18-wi2-lead-test exit=0 payload=8d7cf706c02c15a150a2ff0f80ab81eb3ab1e81341ff98e7c184df733235efc7
- pass typecheck 2026-12-18-wi2-lead-tc exit=0 payload=8d7cf706c02c15a150a2ff0f80ab81eb3ab1e81341ff98e7c184df733235efc7
- pass doc-refs 2026-12-18-wi2-lead-docrefs exit=0 payload=8d7cf706c02c15a150a2ff0f80ab81eb3ab1e81341ff98e7c184df733235efc7
- pass doc-timeliness 2026-12-18-wi2-lead-doctime exit=0 payload=8d7cf706c02c15a150a2ff0f80ab81eb3ab1e81341ff98e7c184df733235efc7


## Closure

- dispatch audit #audit-2026-12-18-wi2-producer-adapters-plan-1-8b5145f2 to audit-wi2
- rejected #audit-2026-12-18-wi2-producer-adapters-plan-1-8b5145f2: receipt integrity FAIL — the `## Execution` record is malformed (section header, `- Executor: executor-wi2`, and the coordinator dispatch note collapsed onto one line, so `tools/plan-status.mjs --check` reports "closure requires known reviewer and executor from Execution record" and "executor identity missing or ambiguous"; per roadmap-goal-execution.md "One Accepted Plan, One Commit" the Execution record is the coordinator's to maintain and the auditor does not rewrite it). Everything else audited PASS and would accept on re-audit after the one-line formatting fix: worktree ownership exactly the 7 declared whole-file paths plus the untracked WI3 draft, test-results/scenarios-latest.json restored after this auditor's test run, tools/plan-status.mjs untouched; behavior matches design §2.2 (four families, producer ids wi2-adapter/<family>, status=draft, full provenance, deduped derived from put() created=false and asserted in tests, one invocation = one capture batch with shared capturedAt, no daemon, honest source-root-absent skips for requirement and decisions); deviations legitimate (--repo-root documented in the CLI usage header; live capture 147 minted then 0/147 deduped); auditor re-ran read-only snapshot identical (payload=8d7cf706c02c15a150a2ff0f80ab81eb3ab1e81341ff98e7c184df733235efc7 base=d7ca9aeb8b053fdcbb08c55f97afcb546dfdba78), typecheck PASS, doc-refs PASS, doc-timeliness PASS, full suite 557 pass/0 fail exit=0; roadmap WI2 ticked, knowledge-query.md WI2 section added with WI1/WI4 untouched. Fix the Execution record newlines, refresh the snapshot/payload/pass lines for the resulting content change, and re-dispatch audit for acceptance with payload=<new> ownership=whole-files.
- dispatch audit #audit-2026-12-18-wi2-producer-adapters-plan-1-2512dc19 to audit-wi2
- accepted #audit-2026-12-18-wi2-producer-adapters-plan-1-2512dc19: re-audit after rejected #audit-2026-12-18-wi2-producer-adapters-plan-1-8b5145f2 PASS — the single blocker (malformed `## Execution` record) is fixed with newlines restored (`- Executor: executor-wi2` parses; plan-status no longer flags executor identity) and ownership unchanged: worktree is exactly the 7 declared whole-file paths plus the untracked WI3 draft, test-results/scenarios-latest.json restored after this auditor's test runs, tools/plan-status.mjs untouched; behavior matches design §2.2 (four families requirement/plans/test-results/decisions with producer ids wi2-adapter/<family>, status=draft, full provenance, deduped derived from put() created=false and asserted in producers.test.ts:144-158 and ingest-lifecycle.test.ts:73-85 second-run minted=0, one invocation = one capture batch with shared capturedAt excluded from object identity, no daemon, honest source-root-absent skips for requirement and decisions, live capture 147 then 0/147 deduped recorded in phase notes, --repo-root documented in the CLI usage header); auditor independently re-ran on the fixed content: read-only snapshot reproduces the recorded proof exactly (payload=8d7cf706c02c15a150a2ff0f80ab81eb3ab1e81341ff98e7c184df733235efc7 ownership=whole-files base=d7ca9aeb8b053fdcbb08c55f97afcb546dfdba78 paths=7), typecheck PASS, check-doc-references PASS, check-doc-timeliness PASS, full suite 557 pass/0 fail exit=0; roadmap WI2 checkbox ticked (single-line diff), knowledge-query.md "Lifecycle Producer Adapters (WI2)" section added after WI1/WI4 sections with theirs untouched, Execution records executor-wi2, coordinator ran the full verification suite green and refreshed the payload/pass lines to the new hash, and plan-status --check receipt integrity PASS confirmed after this receipt.

## Deferred But Adjudicated

### plan-status.mjs `--json` consumption

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: design §2.2 explicitly assigns the `--json` machine-readable mode to WI11 governance automation; WI2 consumes existing text/file surfaces.
- Successor Required: `yes` (WI11 plan; reopening event = WI11 plan activation).
