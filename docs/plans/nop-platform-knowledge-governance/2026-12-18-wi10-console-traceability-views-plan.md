---
status: active
mission: nop-platform-knowledge-governance
work-item: M4-WI10
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi10-console-traceability-views-plan Console Traceability Views (M4-WI10)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M4-WI10 ("web console extension: traceability views (requirement map, coverage matrix, gap board) in the React console alongside the existing search/deepsearch UI", deps WI8, delivered commit 3e75b650); design `docs/design/nop-platform-knowledge-governance-design.md` §5 (控制台: three views; code-graph content via embedded links to the nop-code workbench — deep link + fingerprint param omitted in absent state — KMS does not replicate the code-graph UI) + Cross-Cutting honest-envelope discipline
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi8-traceability-navigation-plan.md` (delivered, commit 3e75b650 — the `/v1/traceability/*` + canonical `KnowledgeQueryApi__traceability/__traceabilityGaps/__symbolTrace` surface these views consume), `docs/architecture/knowledge-query.md` (console owner section — shared doc surface with WI9/WI12, see File Overlap Declaration)

## Current Baseline

- Console today: `tools/knowledge-query/web/` is a React 19 + Vite single-page app. `src/main.jsx` holds all app state at the top (no router library — one `App` component renders StatusBar / side cards / search Playground / DocPanel / BaselinePanel). `src/api.js` is the single AJAX adapter: all calls go through `jfetch(url, init)` which maps legacy paths to canonical `/r/{operation}` names via the `OPERATION_BY_PATH` table, unwraps the `ApiResponse` envelope, attaches the auth token, and throws `KqsError`. Components under `src/components/` are plain function components styled with class names from `src/styles.css` (CSS custom properties, light/dark via `[data-theme]`). Console behavior is regression-tested in `tools/knowledge-query/tests/console.test.ts` with the existing node:test style: file-content assertions over the console sources (palette contrast, theme wiring) plus request-level HTTP tests through a started service.
- WI8 API surface (delivered, commit 3e75b650): `GET /v1/traceability/requirement/{id}` → `{ requirementId, chain, gaps, coverage: {implemented, verified}, fingerprintState }`; `GET /v1/traceability/gaps?kind=...` → `{ requirements: [{requirementId, coverage, gaps, fingerprintState}], total, kinds }`; `GET /v1/traceability/symbol/{ref}` → `{ ref, objects, total, fingerprintState }`. Gap kinds are the closed WI7 union `unimplemented | untested | unresolved-link | degraded-anchor` (`src/openapi.ts` `gapSchema`, `TRACEABILITY_GAP_KINDS` in `src/traceability.ts`). Honest envelope: absent store answers empty lists (`{requirements:[], total:0, kinds}`), never an error; `fingerprintState` is `'absent'` in shipped mode; a nonexistent requirement id is the single 404.
- `src/api-catalog.ts` `USAGE.traceability` and the openapi contract document the three endpoints; the console `OPERATION_BY_PATH` table has NO traceability rows yet.
- Gap: the WI8 answers are reachable only via HTTP/CLI. The console has no traceability view — an operator cannot see requirement→anchor→test linkage, coverage grids, or the gap union without hand-crafting requests.

## Goals

- The console gains one traceability section (tabbed within the existing single-page layout, styled with the existing `styles.css` vocabulary) with three views over the WI8 endpoints:
  - **Requirement map**: pick/enter a requirement id → three-point linkage requirement → implementation symbol anchor → verifying test result, rendered from `/v1/traceability/requirement/{id}` chain legs (`implements`/`verifies`/`derived-from`), with per-leg resolved/unresolved status.
  - **Coverage matrix**: requirement × coverage grid from `/v1/traceability/gaps` (unfiltered) — one row per requirement, `implemented`/`verified` cells plus per-kind gap counts; filterable by gap kind (`?kind=`).
  - **Gap board**: kanban-style columns, one per WI7 gap kind (`unimplemented`, `untested`, `unresolved-link`, `degraded-anchor`), cards = requirement + gap reason from the same `/v1/traceability/gaps` response.
- Honest-envelope UI: empty store renders an explicit empty state (named as "no knowledge-object data", with the reason — never a fabricated grid); degraded anchors carry a visible `absent-fingerprint` badge; no surface ever emits a "complete" claim — coverage booleans are shown as `implemented: yes/no` derived from real legs only, and `fingerprintState` is always displayed.
- nop-code deep links: every code-symbol anchor renders as a link whose target is the nop-code workbench URL pattern (documented placeholder); in the shipped absent state NO fingerprint query param is emitted and the link renders with a `absent` marker tooltip documenting that fingerprint deep-linking activates only when the live seam lands (design §5: KMS does not replicate the code-graph UI).
- Console conventions preserved: data flows through `src/api.js` (`jfetch` + `OPERATION_BY_PATH` traceability rows so `RPC_MODE=canonical` keeps working), state stays in `main.jsx`, and all new styling reuses existing tokens — including WCAG AA contrast for any new text color usage (the existing console.test.ts contrast gate must keep passing).

## Non-Goals

- No KMS-side code-graph rendering: symbol detail lives in the nop-code workbench via links only (design §5).
- No new/changed server endpoints, no `src/http.ts`, `src/openapi.ts`, `src/api-catalog.ts`, `src/mcp.ts`, or `src/traceability.ts` edits (WI8 is consumed as delivered; MCP is WI12).
- No fingerprint validation UI and no `matched`/`stale` states — shipped mode is `absent` only; the components must render all three enum values defensively but only `absent` is exercised by tests.
- No router library, no state library, no new dependencies, no build pipeline changes.
- No governance report objects (WI9), no persisted query results, no export/PDF.
- No roadmap edits and no commits (the coordinator ticks the WI10 checkbox and delivers Git state).

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/knowledge-query.md` (console section — explicit update item, see File Overlap Declaration), design `docs/design/nop-platform-knowledge-governance-design.md` §5 (read-only contract source), `docs/architecture/api-response-conventions.md` (read-only — envelope already honored by `api.js`)
- Skill Selection Basis: `Skill: none` — no reusable skill covers console UI work; conventions come from the live `tools/knowledge-query/web/` patterns and the existing `tests/console.test.ts` style.

## Infrastructure And Config Prereqs

- No infra prereqs beyond the existing baseline (Node >= 25 ESM, pnpm; commands from `docs/context/project-context.md`: `pnpm -C tools/knowledge-query test`, `pnpm -C tools/knowledge-query run typecheck`, doc-hygiene trio). The traceability views read the same service the console already talks to; no new ports, env, or secrets.
- The views require a WI8-configured knowledge-object store for non-empty data; against an absent store every view must render its explicit empty state (this is the default local dev condition and is the primary test fixture condition — see Phase 3 Proof).

## File Overlap Declaration

- Console sources: `web/src/api.js`, `web/src/main.jsx`, `web/src/styles.css` and new files under `web/src/components/` are WI10-exclusive in this execution window; no other work item touches them.
- Doc surface `docs/architecture/knowledge-query.md` is shared with WI9 (governance reports) and WI12 (MCP tools). **One-writer-at-a-time ordering**: WI10's executor is the only actor editing `knowledge-query.md` while this plan is active — WI10 edits are strictly additive (a "Traceability Views (WI10)" console subsection); WI9/WI12 executors must not edit that file concurrently, and whoever lands second re-reads the file and rebases its subsection onto the other's landed text. Cross-plan ordering is a coordinator concern; this plan claims the write slot from dispatch until its final doc update.
- Tests: additive `void test(...)` blocks in `tests/console.test.ts` following its existing file-content + HTTP-service style; no other test file is edited (traceability HTTP contract tests already live in the WI8 suites).

## Phase 1 — Adapter plumbing + traceability section shell with honest states

Targets: `tools/knowledge-query/web/src/api.js`, `tools/knowledge-query/web/src/main.jsx`, `tools/knowledge-query/web/src/styles.css`, `tools/knowledge-query/web/src/components/traceability.jsx`, `tools/knowledge-query/tests/console.test.ts`
Skill: none

- [x] Add: `OPERATION_BY_PATH` rows mapping `/v1/traceability/requirement/…`, `/v1/traceability/gaps`, `/v1/traceability/symbol/…` to their canonical `KnowledgeQueryApi__traceability` / `__traceabilityGaps` / `__symbolTrace` operations, so the views keep working unchanged when `RPC_MODE=canonical` is switched on (follow the existing regex-row style; no reordering of existing rows).
- [x] Add: `components/traceability.jsx` exporting a `TraceabilityViews` container that owns tab state (map / matrix / board), fetches through `jfetch` only, renders loading / error (`KqsError` message surfaced verbatim) / empty / data states, and exposes a stable DOM id hook (e.g. `id="traceability"`) for the test suite.
- [x] Add: explicit empty state component: when `/v1/traceability/gaps` answers `{requirements: [], total: 0}` the container shows "no knowledge-object data — nothing ingested yet" and disables the map/matrix/board tabs; a request error (including 404 from an unknown requirement id in the map view) renders the server's `msg` — never a blank grid, never a fabricated "all clear".
- [x] Add: mount `TraceabilityViews` in `main.jsx` below the existing main column (single-page layout preserved, no router) with styling additions in `styles.css` reusing existing custom properties only.
- [x] Decision — nop-code workbench URL contract (placeholder): the anchor deep link is built by one exported helper, `workbenchUrl(ref, fingerprintState)`, returning the documented pattern `<workbench-base>/symbol/<ref>` with the `fingerprint` query param appended ONLY when `fingerprintState !== 'absent'`; the base is a single constant (`WORKBENCH_URL_BASE`) with a code comment naming it as the open Decision: the exact external workbench URL is not delivered, so the executor MUST record the chosen placeholder value and its swap procedure in this plan's Closure Findings when landing, and the helper carries a test asserting the absent state omits the fingerprint param. Alternatives considered: embedding an iframe (rejected — design §5 says link, not replicate) and per-call config plumbing (rejected as premature for an undelivered target). Residual risk: the placeholder URL 404s until WI15-era delivery; acceptable because the link is explicitly labeled as pointing at the external nop-code workbench.
- [x] Proof: `tests/console.test.ts` gains a test asserting (a) `api.js` maps all three traceability paths to their canonical operations, and (b) `workbenchUrl` includes the fingerprint param only in non-absent states (both following the existing file-content-assertion style of the palette/theme tests, since the views are client-rendered).

Exit Criteria:

- [x] The console renders the traceability section: tabs visible, absent-store state shows the explicit empty state, an HTTP failure shows the error message, and no view ever renders a grid/board from empty data as if it were coverage truth.
- [x] `workbenchUrl('nop-code:svc:x', 'absent')` produces a URL with no fingerprint param; non-absent states produce one.
- [x] `docs/architecture/knowledge-query.md` console subsection drafted (additive) describing the three views and the honest-empty behavior.
- [x] `docs/logs/` updated — satisfied by decision-bearing entries only; if nothing needs the log, state "No log entry required" rather than writing filler.

## Phase 2 — The three views: requirement map, coverage matrix, gap board

Targets: `tools/knowledge-query/web/src/components/traceability.jsx`, `tools/knowledge-query/web/src/components/` (view subcomponents, same file or siblings), `tools/knowledge-query/web/src/styles.css`
Skill: none

- [x] Add: requirement map view — requirement id input + fetch of `/v1/traceability/requirement/{id}`; renders the chain as a three-point linkage (requirement → anchor symbol → verifying test-result) grouped by `leg`/`direction`; each leg shows resolved state; each code-symbol anchor is a `workbenchUrl` link carrying the `absent`/degraded badge when `fingerprintState === 'absent'` or when a leg's anchor resolved against an absent fingerprint; unknown id renders the 404 `msg` inline.
- [x] Add: coverage matrix view — one row per requirement from `/v1/traceability/gaps`; cells `implemented` / `verified` (rendered as yes/no, never "complete") plus a count per gap kind; a kind filter drives `?kind=` on the request; `fingerprintState` shown per row.
- [x] Add: gap board view — four kanban columns keyed to the WI7 closed union (`unimplemented`, `untested`, `unresolved-link`, `degraded-anchor`), cards = requirement id + gap `reason` (+ `expectedTarget` where present), counts in column headers; kind counts must come from the same response the matrix uses (single fetch shared by both views, per `traceability.jsx` data flow — no duplicate requests for one tab switch).
- [x] Add: degraded-anchor honesty: wherever an anchor contributes to a boolean (`implemented: yes`), a visible marker states the fingerprint is absent, so the UI never presents a degraded anchor as verified provenance (design §5 + roadmap Cross-Cutting honest-envelope discipline).
- [x] Proof: `tests/console.test.ts` gains source-contract tests asserting (a) the board columns enumerate exactly the four WI7 kinds (no extra, no missing column), (b) the coverage cells render implemented/verified as yes/no with no "complete" string anywhere in the traceability sources, (c) map anchors render through `workbenchUrl`, and (d) both matrix and board consume the same `/v1/traceability/gaps` fetch helper.

Exit Criteria:

- [x] All three views render correctly against (1) an absent store (empty states) and (2) a seeded store (real legs, gaps of ≥2 kinds, degraded anchors) — verified through the Phase 3 HTTP-level test.
- [x] No owner-doc update required beyond the Phase 1 `knowledge-query.md` subsection (extended there with the three-view descriptions if wording changed during implementation).
- [x] `docs/logs/` — "No log entry required" unless an implementation decision beyond the Phase 1 Decision item lands.

## Phase 3 — Verification: console regression suite, typecheck, doc gates

Targets: `tools/knowledge-query/tests/console.test.ts`
Skill: none

- [x] Proof: HTTP-level test in `tests/console.test.ts` (reusing its `startService` fixture pattern, seeded with knowledge objects if the fixture supports it, else asserting the absent-store honest envelopes end-to-end): `/v1/traceability/gaps` and `/v1/traceability/requirement/{id}` answer the exact envelope shapes the views consume, and unknown-id 404 carries the `msg` the map view renders. Any fixture limitation (no ko-seeding in `console.test.ts`'s corpus fixture) is recorded as a scoped-verification note in Closure Findings with the WI8 suites named as the behavioral backstop.
- [x] Proof: `pnpm -C tools/knowledge-query test` — full suite passes including all new console traceability tests (label the run as covering server + console sources; the existing palette-contrast gate must stay green if any new color usage lands).
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck` exit=0 (JSX sources are `.jsx`; typecheck covers the package including `tests/` — new test code must typecheck).
- [x] Proof: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs` exit=0 (the plan carries no roadmap/log edits; `knowledge-query.md` stays current-tense).
- [x] Proof: `node tools/plan-status.mjs --check docs/plans/nop-platform-knowledge-governance/2026-12-18-wi10-console-traceability-views-plan.md` clean.

Exit Criteria:

- [x] All four `verify` keys have passing `## Verification` lines (or a recorded scoped-verification note with residual risk, for any gate the fixture cannot exercise).
- [x] Visual/UX verification gate justification (per plan-authoring customization rule): **no pixel-perfect or screenshot gate** — the console has no visual-regression harness and `web/` has no component-test runner; behavioral UI contracts (which views exist, which kinds appear as columns, that empty/degraded states render, that no "complete" claim is emitted, WCAG contrast of any new tokens) are pinned by source-contract + HTTP-envelope tests in `console.test.ts` instead, matching that file's existing palette/theme source-assertion conventions. Residual risk: exact layout/spacing is human-review territory and is not mechanically proven; recorded here as accepted.
- [x] `docs/architecture/knowledge-query.md` final state consistent with the shipped views (one-writer slot released after this item).
- [x] `docs/logs/` — "No log entry required" unless a decision-bearing event occurred during execution.

## Draft Review Record

- dispatch review #review-b1-2026-12-18-wi10-console-traceability-views-plan-1-b7e94a02 to review-wi9-10-12
- 2026-12-18：iteration 1，共识 pass #review-b1-2026-12-18-wi10-console-traceability-views-plan-1-b7e94a02
  Cold-start continuity verified: baseline matches the live console (`api.js` `jfetch`/`OPERATION_BY_PATH`/`KqsError`, `RPC_MODE` switch, `console.test.ts` file-content + `startService` HTTP style) and the WI8 endpoint envelope shapes match `http.ts`/`openapi.ts` exactly. Scope correct: three views consume only the delivered WI8 endpoints; explicit honest empty/degraded states with `absent-fingerprint` marking; no pixel gate with the recorded justification + residual risk in Phase 3; `workbenchUrl` Decision names the placeholder constant, the absent-state param omission (tested), and the Closure-Findings swap procedure. Server files untouched per Non-Goals; no new deps. One-writer-at-a-time ordering on `knowledge-query.md` declared.
  Non-blocking notes: (1) the exact `OPERATION_BY_PATH` regex-row shapes must follow the existing table's convention at execution time — plan correctly leaves row details to the live style; (2) Phase 3 already anticipates the ko-seeding fixture limitation as a scoped-verification note with WI8 suites as backstop.

## Verification

- payload ceb18d58792c49976e5020ae986b6d71decd51b09d5520ff547cff3acfeaf17e base=b45120b005cd55dce8ee22c4b4ab1a01ae67094d paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi10-console-traceability-views-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/tests/console.test.ts","tools/knowledge-query/web/src/api.js","tools/knowledge-query/web/src/components/traceability.jsx","tools/knowledge-query/web/src/main.jsx","tools/knowledge-query/web/src/styles.css"]
- pass test 2026-12-18-wi10-lead-test exit=0 payload=ceb18d58792c49976e5020ae986b6d71decd51b09d5520ff547cff3acfeaf17e
- pass typecheck 2026-12-18-wi10-lead-tc exit=0 payload=ceb18d58792c49976e5020ae986b6d71decd51b09d5520ff547cff3acfeaf17e
- pass doc-refs 2026-12-18-wi10-lead-docrefs exit=0 payload=ceb18d58792c49976e5020ae986b6d71decd51b09d5520ff547cff3acfeaf17e
- pass doc-timeliness 2026-12-18-wi10-lead-doctime exit=0 payload=ceb18d58792c49976e5020ae986b6d71decd51b09d5520ff547cff3acfeaf17e
## Execution

- Executor: executor-wi10

Coordinator note: executor-wi10 is dispatched by the coordinator as the independent executor for this plan; the actual executing session id must be recorded here if a resume replaces it.

## Closure

- dispatch audit #audit-3f8c2b1d-2026-12-18-wi10-console-traceability-views-plan-1-9a41c7e2 to audit-wi10
- rejected #audit-3f8c2b1d-2026-12-18-wi10-console-traceability-views-plan-1-9a41c7e2: payload=d1766aed0874e06a09cdbafa7bbf5740fc1eea8e4e2e2ceb937ec9be62af1839 base=b45120b005cd55dce8ee22c4b4ab1a01ae67094d ownership=whole-files; payload re-snapshotted read-only to the fixed point (same 9 paths, no extras beyond the untracked WI13 plan draft), typecheck + check-doc-references + check-doc-timeliness + plan-status --check re-run clean by the auditor, ownership exact (7 modified + traceability.jsx + this plan; test-results/scenarios-latest.json untouched), docs/roadmap/log all in order, honest-envelope source contracts and absent/seeded HTTP envelope tests verified. BLOCKING: requirement-map anchor links are broken — `RequirementMapView` renders `<AnchorLink ref={leg.anchor.ref} …>` but `AnchorLink` destructures `{ anchorRef, fingerprintState }`; `ref` is React's reserved prop (forwarded as `props.ref` in React 19), so `anchorRef` is `undefined` and every map anchor renders as `<a>undefined</a>` linking to `…/symbol/undefined` instead of the anchor's actual ref. This violates the plan Goals item "every code-symbol anchor renders as a link whose target is the nop-code workbench URL pattern" with the real ref, and defeats the WI8→view data flow the seeded HTTP test proves at the envelope layer (`anchorLeg.anchor.ref = 'nop-code:svc:order'`) but no test pins at the view layer (source-contract test only matches `href={workbenchUrl(`). Fix: pass `anchorRef={leg.anchor.ref}` in `tools/knowledge-query/web/src/components/traceability.jsx` (~line 170) and add a source-contract assertion pinning the `anchorRef=` prop name; then re-snapshot (payload will change) and re-audit. No other blocking findings; non-blocking: none recorded.
- dispatch audit #audit-3f8c2b1d-2026-12-18-wi10-console-traceability-views-plan-2-c45b09de to audit-wi10
- accepted #audit-3f8c2b1d-2026-12-18-wi10-console-traceability-views-plan-2-c45b09de: payload=ceb18d58792c49976e5020ae986b6d71decd51b09d5520ff547cff3acfeaf17e base=b45120b005cd55dce8ee22c4b4ab1a01ae67094d ownership=whole-files; round-2 re-audit of the coordinator-applied closure fix (lead, on top of executor-wi10's landed work): verified in code that traceability.jsx:170 now passes `anchorRef={leg.anchor.ref}` (reserved `ref` prop eliminated; AnchorLink destructures anchorRef and renders the real ref into both the workbenchUrl link and its text), and console.test.ts test (c) pins `/anchorRef=\{leg\.anchor\.ref\}/` so the view-layer prop drop is regression-guarded; snapshot re-run read-only reproduces the fixed point exactly (same 9 paths; worktree ownership still exact — 7 modified + traceability.jsx + this plan + the untracked WI13 plan draft; test-results/scenarios-latest.json untouched); auditor re-ran typecheck exit=0, check-doc-references exit=0, check-doc-timeliness exit=0; coordinator ran the full knowledge-query suite exit=0 (656 pass / 0 fail / 10 skipped) and renewed all four ## Verification pass lines with this payload; roadmap WI10 ticked, WI10 log entry (workbench placeholder decision + swap procedure + closure-fix), additive knowledge-query.md console subsection, ## Execution = executor-wi10, visual/UX gate justification recorded; all round-1 behavior evidence (three views, honest-envelope UI with zero "complete" strings, workbenchUrl absent-state param omission, additive canonical mapping with flat params + query-string preservation, absent-store + seeded-ko-store HTTP envelope tests) re-confirmed unchanged; plan-status --check receipt integrity PASS after this acceptance.

## Deferred But Adjudicated

### Live fingerprint deep-link activation

- Classification: `watch-only residual`
- Why Not Blocking Closure: the nop-code workbench URL contract and fingerprint param activation both depend on the external workbench being delivered (roadmap Cross-Cutting external dependency; design §5 absent state); this plan ships the documented placeholder + param-omitting helper.
- Successor Required: `no` — reopening event: the nop-code workbench URL is published (WI15-era seam); the swap is a one-constant change recorded by the Phase 1 Decision item.
