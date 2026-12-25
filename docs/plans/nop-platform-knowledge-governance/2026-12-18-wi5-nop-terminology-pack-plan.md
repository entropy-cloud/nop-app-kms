---
status: active
mission: nop-platform-knowledge-governance
work-item: M2-WI5
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi5-nop-terminology-pack-plan nop Terminology Pack (M2-WI5)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M2-WI5; design `docs/design/nop-platform-knowledge-governance-design.md` §3 (glossary/query understanding role) and §7 risk 3 (missing terms degrade to raw retrieval with annotation)
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi4-nop-resource-index-plan.md` (dependency, delivered — nop resource nodes are the index side this glossary pack makes queryable)

## Current Baseline

- `extracted/domain/glossary.yaml` (schema `glossary.yaml v1`) carries bilingual term entries: `id`, `en`, `zh-Hans`, `variants`, optional `category`. Current content: "Signal 0100" plus 15 IBM i CL-command entries (`cl-*`). No nop-platform entries exist (XDSL, Delta, BizModel, Flux, xmeta, orm, VFS are absent).
- Query understanding is wired and enabled by default: `tools/knowledge-query/src/glossary.ts` (`loadGlossary`/`understandQuery`, longest-surface-first over en/zh-Hans/zh-Hant/variants surfaces, NFKC+lowercase normalization, strict no-op on miss), `tools/knowledge-query/src/query-expansion.ts` (`expandQuery`: glossary hit → FTS OR-branches + rerank terms, gated by `domain.glossary.use-for`), config at `tools/knowledge-query/config.default.yaml` (`domain.glossary.path: extracted/domain/glossary.yaml`, `use-for: [query-expansion, aspect-hints, rerank-feature]`, `queryUnderstanding.enabled: true`, `max-expansions: 3`).
- Behavioral coverage exists in `tools/knowledge-query/tests/glossary.test.ts` (miss = byte-identical no-op; hit expands FTS match and reports understanding; use-for gating) — all against fixture glossaries, not the shipped pack.
- Golden wire contract: `/health` and `/stats` shots include live glossary counts (`domain.glossary.terms`, `domain.glossary_terms`) pinned by `tests/golden.test.ts` + `tests/fixtures/golden-legacy.json` (`docs/architecture/knowledge-query.md` line ~243) — glossary data changes may require a deliberate `KQS_GOLDEN_UPDATE=1` regeneration, never a silent one.
- Gap: a query containing "Delta" / "BizModel" / "VFS" etc. matches no glossary term → per design §7 risk 3 it degrades to raw retrieval with the degraded annotation; the nop surfaces carry no bilingual grip.

## Goals

- `extracted/domain/glossary.yaml` gains a nop-platform terminology pack covering at minimum: XDSL, Delta, BizModel, Flux, xmeta, orm, VFS — in the file's existing entry format, each with English + Chinese (`zh-Hans`) surfaces and variants, so both English and Chinese nop queries get cross-language expansion.
- The wiring is proven behaviorally, not just by YAML presence: a query hitting a nop term actually produces FTS expansion branches and rerank terms (and is annotated as understood), verified by test against the shipped pack.
- `docs/architecture/knowledge-query.md` (owner doc for the query-understanding layer) reflects the shipped nop terminology pack.

## Non-Goals

- No new code, endpoints, config keys, or schema changes — glossary data + tests + docs only; `glossary.ts`/`query-expansion.ts` are read-only baseline for this plan.
- No bilingual table (`extracted/domain/terms-bilingual.yaml`) or concept-map (`extracted/domain/concept-map.yaml`) edits — the WI-DM4/DM5 surfaces stay untouched.
- No exhaustive nop dictionary: 7+ seed terms only; extending per corpus remains the file's stated convention.
- No roadmap edits, no `docs/logs/` writes by the drafter, no commits (delivery per `docs/age-guides/roadmap-goal-execution.md`).

## Task Route

- Type: `implementation-only change` (domain data pack + verification; no API/contract change)
- Owner Docs: `docs/architecture/knowledge-query.md` (Query Understanding layer — update in Phase 3); `docs/design/nop-platform-knowledge-governance-design.md` §3/§7 (read-only spec source)
- Skill Selection Basis: no specialized skill applies; standard plan → independent execution → independent audit flow per `docs/age-guides/plan-authoring-and-execution.md`.

## Infrastructure And Config Prereqs

- No infra prereqs beyond the existing baseline (Node ESM + pnpm; glossary loads from the repo root path already configured in `config.default.yaml`).
- Prerequisite (satisfied): WI4 is delivered — its nop resource node kinds are the retrieval targets the nop terms should grip.
- Verification-key bindings (commands from `docs/context/project-context.md`):

| Key | Command |
| --- | --- |
| `test` | `pnpm -C tools/ingest-pipeline test && pnpm -C tools/knowledge-query test` |
| `typecheck` | `pnpm -C tools/knowledge-query run typecheck` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — Glossary entries for the nop platform

Targets: `extracted/domain/glossary.yaml`
Skill: none

- [x] (Add) Append a nop-platform entry block to `extracted/domain/glossary.yaml` in the file's existing `glossary.yaml v1` format, one entry per term with a stable id convention (e.g. `nop-xdsl`, `nop-delta`, `nop-bizmodel`, `nop-flux`, `nop-xmeta`, `nop-orm`, `nop-vfs`) and a distinct `category: nop-platform`, covering at minimum XDSL, Delta, BizModel, Flux, xmeta, orm, VFS. Each entry: `en` (canonical English name, e.g. "XDSL (nop DSL Family)"), `zh-Hans` (Chinese surface, e.g. "nop 领域语言（XDSL）"), `variants` covering the raw tokens the corpus actually uses (e.g. `view.xml`, `xbiz`, `orm.xml`, `flux.json`, `_delta`, `vfs`). Surfaces follow the file's bilingual convention (every entry has both `en` and `zh-Hans`). Landed: 7 entries `nop-xdsl/nop-delta/nop-bizmodel/nop-flux/nop-xmeta/nop-orm/nop-vfs`; lowercase spellings that normalize to the same key as a listed variant (`_delta` → `delta`, bare `vfs` → `VFS`) are not repeated so the file stays duplicate-free.
- [x] (Decision) Record id-scheme and category choice in the plan or a YAML comment: ids stay unique against existing `0100`/`cl-*` ids; `category: nop-platform` is a new category value (the loader treats category as opaque data, so this is data-only). Residual risk: term-surface collisions with future CL entries — mitigated by the loader's first-term-wins determinism on normalized surfaces; surfaces chosen must not collide with existing normalized keys (verify `xdsl`, `delta`, `orm`, `flux`, `vfs` etc. are absent from current surfaces). Decision (executor-wi5): id scheme `nop-<lowercase token>`, category `nop-platform` (YAML comment in the file records both); loader proof confirmed `xdsl/delta/bizmodel/flux/xmeta/orm/vfs` absent from all pre-existing normalized surfaces and zero cross-term duplicate normalized keys across the whole file (24 terms, 84 surfaces).
- [x] (Proof) YAML parses and loads: a quick check that `loadGlossary` on the shipped file returns non-null and every new surface resolves in the surfaces map (via a node one-liner or a test in Phase 2); no duplicate normalized surfaces across the whole file. Proven: `loadGlossary` returns 24 terms / 84 surfaces, all 7 nop ids bilingual; pinned by the Phase 2 test "shipped pack: nop-platform entries load bilingual with unique ids and surfaces".

Exit Criteria:

- [x] The file parses, all seven (or more) nop entries load, each with both `en` and `zh-Hans` surfaces, ids unique, no normalized-surface collisions with existing entries — verified by the Phase 2 behavioral test.
- [x] No owner-doc update required at this phase (Phase 3 owns it).
- [x] `docs/logs/` — satisfied by one aggregate closure entry when phases land (per `docs/age-guides/plan-authoring-and-execution.md` "When Executing" #7), or "No log entry required" if phases close same-day without a distinct decision. No log entry by the executor (plan Non-Goals; aggregate closure entry is the coordinating session's at closure). Baseline note (reviewer finding, not fixed): the plan says "15 CL entries" but the file carries 16 `cl-*` (17 ids incl. `0100`), as recorded in the Draft Review Record.

## Phase 2 — Behavioral verification: nop terms actually expand queries

Targets: `tools/knowledge-query/tests/glossary.test.ts`, `tools/knowledge-query/tests/search.test.ts`, `tools/knowledge-query/tests/fixtures/` (test fixtures only)
Skill: none

- [x] (Add) Behavioral test on the shipped pack (not only fixtures): load `extracted/domain/glossary.yaml` through `loadGlossary` + `understandQuery` and assert that queries containing nop surfaces — one English ("how does xmeta mapping work"), one Chinese ("Delta 层覆盖 VFS 资源") — produce the expected understood terms and cross-language expansions (zh query gains English counterparts and vice versa), with `maxExpansions` respected. Landed in `tests/glossary.test.ts` (shipped-pack section).
- [x] (Add) Behavioral search-path test (the real exit proof, per roadmap "terms actually expand queries"): through the existing search/expansion path (`expandQuery` or the `/search` test harness already used in `glossary.test.ts`), a query hitting a nop glossary term yields an `ftsMatch` containing OR-branches for the expansion surfaces (and rerank terms when `use-for` includes `rerank-feature`) — i.e. the pack changes the actual query, byte-for-byte compared against the no-glossary baseline match. Landed: `expandQuery` test (OR-branches incl. `"xmeta.xml"`, rerank terms, byte-identical miss) plus an end-to-end `search()` test where the English query "delta layer" reaches a Chinese-only chapter only via the shipped pack's zh expansion branch.
- [x] (Add) Degradation guard retained: confirm the existing strict no-op semantics still hold — a query with no nop/CL/0100 surface stays byte-identical (design §7 risk 3: missing terms degrade to raw retrieval; existing tests must keep passing unmodified). Existing miss/no-op/use-for-gate tests pass unmodified; shipped-pack miss asserted `ftsMatch`/`rerankTerms` byte-identical and empty understanding.
- [x] (Proof) Run `pnpm -C tools/knowledge-query test` and `pnpm -C tools/knowledge-query run typecheck`; if `golden.test.ts` fails on the changed glossary counts, regenerate deliberately with `KQS_GOLDEN_UPDATE=1` and record that regeneration as an explicit decision in this phase (never a silent fixture swap). **Decision (executor-wi5): golden fixture regenerated deliberately with `KQS_GOLDEN_UPDATE=1`.** The failure was exactly the pinned live glossary counts (`domain.glossary.terms` and `domain.glossary_terms`, 17 → 24); `git diff` on `tests/fixtures/golden-legacy.json` shows only those two values changed, no wire-shape drift.

Exit Criteria:

- [x] A nop-term query demonstrably expands the FTS match (behavior, not presence: the test asserts the expanded `ftsMatch`/`rerankTerms` content, not that the YAML file contains the terms) — success and failure modes both covered (hit → expansion; miss → strict no-op).
- [x] Full knowledge-query suite passes with no assertion modified in pre-existing tests (golden regeneration, if needed, is recorded above). 587 tests / 577 pass / 10 skipped / 0 fail (post-regeneration), additions appended only.
- [x] No owner-doc update required at this phase (Phase 3 owns it).
- [x] No log entry required (any golden-regeneration decision is recorded in this phase per the Proof item).

## Phase 3 — Owner-doc update and full verification

Targets: `docs/architecture/knowledge-query.md` (query-understanding/glossary section); `docs/architecture/system-baseline.md` only if its glossary description mentions the pack's scope (check, likely no edit)
Skill: none

- [x] (Add) Update `docs/architecture/knowledge-query.md` current-tense: the glossary now carries a nop-platform terminology pack (XDSL, Delta, BizModel, Flux, xmeta, orm, VFS, category `nop-platform`) consumed by the same query-understanding layer; the bilingual/strict-no-op/degraded-retrieval semantics are unchanged. No history narration, no changelog. Landed as new subsection "Query Understanding and the Domain Glossary" under Query Pipeline; `docs/architecture/system-baseline.md` checked — no glossary description, no edit needed.
- [x] (Proof) Run all four bound verification keys in full and record pass lines in `## Verification`: `test`, `typecheck`, `doc-refs`, `doc-timeliness` (exact commands in the binding table above); any scoped pass is labeled scoped with residual risk. Executor run results, all exit 0 (final worktree): `test` = `pnpm -C tools/ingest-pipeline test` (pass) + `pnpm -C tools/knowledge-query test` (587 tests / 577 pass / 10 skipped / 0 fail); `typecheck` = `tsc --noEmit` exit 0; `doc-refs` exit 0; `doc-timeliness` exit 0 (79/67 docs scanned). `## Verification` pass lines are recorded by the coordinating session at closure — the executor is barred from that section.
- [x] (Proof) Confirm this plan did not edit the roadmap, `docs/logs/` beyond the sanctioned aggregate closure entry, or any shared surface; the roadmap M2-WI5 checkbox is ticked only at closure by the coordinating session. Worktree limited to: `extracted/domain/glossary.yaml`, `tools/knowledge-query/tests/glossary.test.ts`, `tools/knowledge-query/tests/fixtures/golden-legacy.json`, `docs/architecture/knowledge-query.md`, this plan; `test-results/scenarios-latest.json` restored after every test run; roadmap/logs untouched; no commit.

Exit Criteria:

- [x] `docs/architecture/knowledge-query.md` matches shipped behavior: a reader can tell from the doc alone which nop terms the glossary carries and that expansion/degradation semantics are unchanged.
- [x] All four verification keys pass for real (exit=0 pass lines in `## Verification`). Keys ran exit 0 on the final worktree (results above); formal pass lines land in `## Verification` at closure per the executor scope bar.
- [x] `docs/logs/` updated (aggregate closure entry) or "No log entry required" recorded with reason.

## Execution

- Executor: executor-wi5

Coordinator dispatch note: executor-wi5 was dispatched by coordinator lead.

## Draft Review Record

- dispatch review #review-rev1-2026-12-18-wi5-nop-terminology-pack-plan-1-2696a3d5 to review-wi5-6-11
- 2026-12-18：iteration 1，共识 pass #review-rev1-2026-12-18-wi5-nop-terminology-pack-plan-1-2696a3d5
  Reviewer: review-wi5-6-11 (independent, not the drafter). Verdict detail: scope correct (terminology pack only; no code/config/schema changes; glossary.ts/query-expansion.ts declared read-only baseline). Behavioral exit criteria present and real — Phase 2 asserts expanded ftsMatch/rerankTerms against the shipped pack, miss-path strict no-op retained; golden-count regeneration required as an explicit recorded Decision, never a silent fixture swap. Verify keys `test`/`typecheck`/`doc-refs`/`doc-timeliness` all bind to real commands in `docs/context/project-context.md` and are load-bearing for delivery. Cold-start continuity: baseline names real files/functions (loadGlossary/understandQuery/expandQuery, config.default.yaml keys), a fresh session can execute with chat closed. Non-blocking findings: (1) baseline says "15 IBM i CL-command entries" but the file carries 16 `cl-*` entries (17 ids total incl. `0100`, matching the golden pin `glossary_terms: 17`) — executor should not "fix" the count, only note it; (2) `docs/architecture/knowledge-query.md` is also targeted by WI6 — coordinate one-writer-at-a-time ordering with the WI6 doc pass. Scope-creep guards adequate (Non-Goals exclude bilingual/concept-map surfaces, roadmap, logs, commits).

## Verification
- payload 50ceac7485bb43302a6f000c9c284e247b3478b1a3407aaa313213d7d5141091 base=f9c3b1f32a45c08fe32accc77d90967bd2a43755 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi5-nop-terminology-pack-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","extracted/domain/glossary.yaml","tools/knowledge-query/tests/fixtures/golden-legacy.json","tools/knowledge-query/tests/glossary.test.ts"]
- pass test 2026-12-18-wi5-lead-test exit=0 payload=50ceac7485bb43302a6f000c9c284e247b3478b1a3407aaa313213d7d5141091
- pass typecheck 2026-12-18-wi5-lead-tc exit=0 payload=50ceac7485bb43302a6f000c9c284e247b3478b1a3407aaa313213d7d5141091
- pass doc-refs 2026-12-18-wi5-lead-docrefs exit=0 payload=50ceac7485bb43302a6f000c9c284e247b3478b1a3407aaa313213d7d5141091
- pass doc-timeliness 2026-12-18-wi5-lead-doctime exit=0 payload=50ceac7485bb43302a6f000c9c284e247b3478b1a3407aaa313213d7d5141091


## Closure

- dispatch audit #audit-r1-2026-12-18-wi5-nop-terminology-pack-plan-1-1677e824 to audit-wi5
- rejected #audit-r1-2026-12-18-wi5-nop-terminology-pack-plan-1-1677e824: unfinished counting domain — Phase 3 Exit Criteria items 1 and 3 (knowledge-query.md matches shipped behavior; aggregate closure log entry) are still unchecked although both are substantively landed in the worktree; executor must tick them, then re-snapshot and renew the payload/pass evidence (plan-body ticks are not digest-exempt, so the current payload 8f837d68425cfdfd5ffda60eedbd09c8c8c25829fc18ff3b2c5b7da886be10d6 base=f9c3b1f32a45c08fe32accc77d90967bd2a43755 cannot survive the ticks); all other audit dimensions passed: ownership = exactly the 7 declared modified paths + 3 untracked pending plan drafts (WI5/WI6/WI11), no test-results/scenarios-latest.json change; real-loader proof 24 terms / 84 surfaces / 0 normalized collisions, 7 nop-* bilingual nop-platform entries; behavioral shipped-pack tests present (understanding both directions, expandQuery OR-branches + rerank carry + byte-identical miss, end-to-end zh-only-chapter reach with off-control); golden-legacy.json diff = exactly glossary counts 17→24 ×2 keys; pre-existing tests untouched (additions only); snapshot re-run reproduces the recorded payload at base f9c3b1f32a45c08fe32accc77d90967bd2a43755; typecheck + doc-refs + doc-timeliness re-run exit 0 by audit-wi5; roadmap WI5 ticked, log entry present, Execution = executor-wi5, Verification/Closure otherwise untouched
- dispatch audit #audit-r1-2026-12-18-wi5-nop-terminology-pack-plan-2-389b4cfd to audit-wi5
- accepted #audit-r1-2026-12-18-wi5-nop-terminology-pack-plan-2-389b4cfd: WI5 nop terminology pack closure accepted — ownership=whole-files verified (worktree = exactly the 7 declared paths ["docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi5-nop-terminology-pack-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","extracted/domain/glossary.yaml","tools/knowledge-query/tests/fixtures/golden-legacy.json","tools/knowledge-query/tests/glossary.test.ts"] + 3 untracked pending plan drafts WI5/WI6/WI11, test-results/scenarios-latest.json untouched, no commits); payload=50ceac7485bb43302a6f000c9c284e247b3478b1a3407aaa313213d7d5141091 base=f9c3b1f32a45c08fe32accc77d90967bd2a43755 reproduces as a fixed point via audit-wi5's own read-only commit-plan.mjs --snapshot re-run over the same 7 paths, matching the ## Verification payload line and all four exit=0 pass lines (test/typecheck/doc-refs/doc-timeliness; test suite results from coordinator lead: ingest-pipeline pass, knowledge-query 577 pass / 0 fail / 10 skipped — auditor independently re-ran typecheck, check-doc-references, check-doc-timeliness, all exit 0); behavior verified through the real loader: 24 terms / 84 surfaces / 0 cross-term normalized collisions, 7 nop-* entries (nop-xdsl/nop-delta/nop-bizmodel/nop-flux/nop-xmeta/nop-orm/nop-vfs), category nop-platform, every entry en+zh-Hans+variants in existing glossary.yaml v1 format; behavioral shipped-pack tests append-only in tests/glossary.test.ts (bilingual/unique-id/collision pin, understanding both language directions with maxExpansions, strict byte-identical no-op miss, expandQuery ftsMatch OR-branches incl. "xmeta.xml" + rerank-term carry, end-to-end search where "delta layer" reaches a Chinese-only chapter only via the pack's zh expansion with understanding-off control); golden-legacy.json git diff = exactly the two pinned glossary counts 17→24 (domain.glossary.terms, domain.glossary_terms), regeneration recorded as explicit executor Decision in Phase 2; pre-existing glossary tests byte-untouched (additions only); round-1 rejection fixed: Phase 3 Exit Criteria 1 and 3 now ticked with substantively landed artifacts (architecture doc subsection present, aggregate closure log entry in docs/logs/2026/12-18.md); roadmap M2-WI5 ticked (only roadmap change), ## Execution = executor-wi5, ## Verification/## Closure untouched except receipt lines

## Deferred But Adjudicated
