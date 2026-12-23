---
status: active
mission: multi-format-document-pipeline
work-item: M2-WI15
verify: [expression-test, package-test, docs]
---

# multi-format-wi15-expression-fallbacks ASCII and inline-HTML fallbacks plus table textification

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M2-WI15; Mermaid contract `docs/plans/multi-format-document-pipeline/2026-12-23-0845-wi14-mermaid-plan.md`; triage `docs/plans/multi-format-document-pipeline/2026-12-23-0750-wi13-image-triage-plan.md`; stage authority `docs/architecture/ingest-pipeline.md`.
> Related: WI14 produces validated Mermaid; this plan owns what happens when it cannot.

## Current Baseline

- WI14 is delivered (`c0f4b6c`): `mermaid.mjs` validates six diagram types, synthesis has one repair retry and a closed failure reason set, and S4 writes `.mmd` only for validated Mermaid; a failure is kept with `converted: null`, a pipeline review item and no artifact.
- S4's table/form textification writes an HTML table body to `.html`; there is no ASCII path and no single decision tree across Mermaid, ASCII, HTML and a kept image.
- Both the existing textify path and the Mermaid path append a `<details>` source link (`textifyEntry`, `mermaidEntry`); what is missing is one decision tree across the expressions and validators for the ASCII and inline-HTML forms.
- No validator exists for ASCII art or for the inline HTML subset.

## Goals

- One decision tree `Mermaid > ASCII > inline HTML > kept image` applied per triage class, with every step's outcome recorded.
- An ASCII expression for terminal/UI screenshots (box drawings), validated for charset, width and line count.
- An inline HTML table expression for complex tables, validated against an allow-listed tag set and bounded size.
- The source image link retained on every expressed asset, and a review item only when every expression fails.

## Non-Goals

- Improving Mermaid synthesis itself (WI14).
- Vision triage or class-set changes (WI13).
- Rendering the artifacts to images or a browser preview.
- OCR of scanned text.
- Adding npm dependencies.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages: S4).
- Skill Selection Basis: no session skill governs image expression; `Skill: none`. The `office` skill is for producing Office deliverables, and the git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline tests with `fakeProviders` (vision/summarizer); no model endpoint, Java, nop-cli or network.
- Verification command binding for the frontmatter keys:
  - `expression-test` = `node --test tools/ingest-pipeline/tests/image-expression.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`

## Phase 1 — Expression contract

Targets: `tools/ingest-pipeline/src/core/image-expression.mjs`, `tools/ingest-pipeline/src/core/image-triage.mjs`, `tools/ingest-pipeline/tests/image-triage.test.mjs`
Skill: none

- [x] Decision: `EXPRESSION_ORDER = ['mermaid','ascii','html','image']` is the one tree for every class whose WI13 action is `convert` (`diagram`, `flow`, `table`, `form`). The eight real classes are keyed on that action: convert -> the tree (so ASCII is reachable for every convert class after a Mermaid failure), kept (`photo`) -> image only, removed (`logo`, `decorative`) -> no expression because the ref is removed, review (`unknown`) -> image plus a review item. Each step records `{step, ok, reason}`.
- [x] Decision: artifacts are `.mmd` (`kind: mermaid`), `.txt` (`kind: ascii`), `.html` (`kind: html-table`); a kept image writes no artifact and keeps `converted: null`.
- [x] Decision: the source image link goes into the **markdown replacement** (a line after the artifact), never inside the artifact file - `.mmd` stays exactly the parsed payload per WI14. The replacement is a fence (```mermaid / ```text) around the artifact plus `[source image](<asset-ref or media path>)`, while inline HTML is inserted raw so a table still renders as a table. It replaces the ref rather than extending an existing block. Only a fully failed expression gets `action: kept` plus a review item with reason `expression-failed`.
- [x] Decision: `TRIAGE_REASONS` gains only `expression-failed` in `image-triage.mjs` (a Target); the attempt reasons are a separate exported set `EXPRESSION_STEPS = ['mermaid-ok','mermaid-failed','ascii-ok','ascii-failed','html-ok','html-failed','image-kept']`, with the owner-doc lists and the tests updated.
- [x] Decision: `chooseExpression({ asset, synthesizeMermaid, synthesizeAscii, synthesizeHtmlTable })` returns `{ok, kind, text, artifact: {kind, target}, attempts: [{step, ok, reason}], reason}` - the first valid result in the class order, with every attempt recorded. Mermaid keeps WI14's one repair retry; ASCII and HTML are single-attempt (no repair).
- [x] Decision: ASCII validation requires at least 2 lines and at most `ASCII_MAX_LINES = 500`, at most `ASCII_MAX_COLUMNS = 120` columns, at least two lines containing box-drawing characters and at least four box-drawing characters in total (plain prose is rejected), and only printable ASCII plus box-drawing characters (`─│┌┐└┘├┤┬┴┼━┃┏┓┗┛┣┫┳┻╋`). HTML validation requires a `table` root with at least one `tr`, allows only `table, thead, tbody, tfoot, tr, th, td, caption` tags, allows only `colspan`, `rowspan` and `class` attributes on cells (no `style`/`on*`), requires balanced tags, and caps cells at `MAX_TABLE_CELLS = 5000`, per-cell characters at `MAX_CELL_CHARS = 10000` and total bytes at `MAX_TABLE_BYTES = 1048576`.
- [x] Proof: lands in Phases 2-3 (the module tests do not exist at Phase 1).

Exit Criteria:

- [x] Every class has one entry point and every expression one artifact rule.
- [x] An expressed asset cannot lose its source link.

## Phase 2 — ASCII expression

Targets: `tools/ingest-pipeline/src/core/image-expression.mjs`, `tools/ingest-pipeline/prompts/s4-image-ascii.md`, `tools/ingest-pipeline/tests/image-expression.test.mjs`
Skill: none

- [x] Add: `synthesizeAscii({ context, vision, prompt, config })` returning `{ok, text, reason}`, asking for a monospace box-drawing rendering of a terminal/UI screenshot and validating per Phase 1; a provider error records `provider-error`, never throws. S4's vision closure attaches the source image as `images`.
- [x] Add: the three-segment prompt with `asset_kind`, `context_text` and `max_columns`.
- [x] Add: tests for a valid box drawing, a too-wide line, a bad character, a one-line answer, a provider error and an empty answer.
- [x] Proof: `node --test tools/ingest-pipeline/tests/image-expression.test.mjs` exit 0.

Exit Criteria:

- [x] Invalid ASCII never becomes an artifact.
- [x] The width and charset bounds are enforced on real strings, not just constants.

## Phase 3 — Inline HTML table and the decision tree

Targets: `tools/ingest-pipeline/src/core/image-expression.mjs`, `tools/ingest-pipeline/prompts/s4-image-html-table.md`, `tools/ingest-pipeline/tests/image-expression.test.mjs`
Skill: none

- [x] Add: `synthesizeHtmlTable({ context, vision, prompt, config })` returning `{ok, html, reason}`, with the allow-listed validator and a cell cap; the vision closure attaches the source image as `images` (the table must be read from the image, not from text).
- [x] Add: `chooseExpression` wiring the three synthesizers with injectable fakes; the tree is tried in the class order and stops at the first valid result. For `table`/`form`, the Mermaid step passes `erDiagram` (or none) as `diagramTypeHint` and accepts only a result whose type label is `er` or `class`; any other valid diagram (including `flowchart` and `sequenceDiagram`) is treated as `mermaid-failed`, so a semantically wrong diagram cannot win over the real table. A guard test covers the `sequenceDiagram` case.
- [x] Add: tests for mermaid-valid (no ASCII/HTML attempt), mermaid-invalid then ascii-valid, all invalid then image kept with the source link and `expression-failed` reason, the single tree order for a table asset (Mermaid attempted first), photo with no synthesis, and the attempt log. HTML negatives: a `<pre>` root, a disallowed tag, an unbalanced tag, a bad attribute (`style`/`onclick`) and the cell cap; ASCII negatives: plain prose, a too-wide line and a bad character.
- [x] Proof: `node --test tools/ingest-pipeline/tests/image-expression.test.mjs` exit 0.

Exit Criteria:

- [x] The first valid expression wins and later synthesizers are not called.
- [x] A fully failed chain yields a kept image with a source link and one review item.

## Phase 4 — S4 integration, corpus run and owner doc

Targets: `tools/ingest-pipeline/src/core/stages/s4-images.mjs`, `tools/ingest-pipeline/prompts/s4-image-convert.md`, `tools/ingest-pipeline/tests/prompts.test.mjs`, `tools/ingest-pipeline/tests/stages-s4.test.mjs`, `tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`, `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Fix: S4's `MERMAID_CLASSES -> mermaidEntry` dispatch for convert classes is replaced by `chooseExpression`. Synthesis and writing are separated: `mermaidEntry` becomes a pure outcome (`{ok, code, reason}`) and the single artifact writer in S4 writes only the winning expression, so no discarded Mermaid artifact can remain on disk (reconciliation also removes a stale `.mmd`). The ad-hoc textify branch is removed, and `prompts/s4-image-convert.md` is removed with it (it becomes orphaned). A Mermaid failure later expressed by ASCII/HTML is recorded in the attempt log and does **not** emit a review item; the WI14 failure-review assertions in `stages-s4.test.mjs` are updated accordingly and every WI14 Mermaid test stays green.
- [x] Fix: the attempt summary is appended to `verification.notes` (the triage rationale is kept, the whole note is bounded to 200 chars, e.g. `<rationale>; expression: ascii; attempts: mermaid-failed,ascii-ok`); no new registry or disposition field is added.
- [x] Fix: a previously failed Mermaid entry is settled with `converted: null` and is not re-launched (the same one-time rule as WI14); the expression tree applies to new or unsettled entries, and the owner doc states this reach explicitly.
- [x] Fix: `prompts.test.mjs`'s shipped-prompt list drops `s4-image-convert` so deleting the orphaned prompt does not fail the "all shipped prompts load" test.
- [x] Fix: `stages-nonpdf.test.mjs`'s fake vision recognizes the Mermaid/ASCII/HTML-table prompts, and its assertions expect the raw HTML table, `[source image](media/a.png)` and the attempt log instead of the deleted `convert` token.
- [x] Add: tests for a mermaid flow, an ASCII screenshot, an HTML table, an all-failed asset, and a second run that is byte-stable **and makes zero vision calls for settled entries**.
- [x] Add: owner doc S4 update with the decision tree, validators, artifact kinds and source-link rule.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/image-expression.test.mjs tools/ingest-pipeline/tests/stages-s4.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] Every launched asset has one chosen expression or a review item.
- [x] The owner doc is the expression authority.

## Execution
- Executor: executor-wi15

## Draft Review Record
- dispatch review #review-run20261223-wi15-1-7e2b4d83 to reviewer-wi15
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi15-1-7e2b4d83
- dispatch review #review-run20261223-wi15-2-1f5a6c28 to reviewer-wi15
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi15-2-1f5a6c28
- dispatch review #review-run20261223-wi15-3-0c3b7e59 to reviewer-wi15
- 2026-12-23：iteration 3，共识 pass #review-run20261223-wi15-3-0c3b7e59

## Verification
- pass expression-test 38b77c84-46e9-4517-8167-7559afdbf950 exit=0 payload=131e2aa057fc3f06e18648888130bce57837d7486f4191c9a176b72a47c6e1ed
- pass package-test 38b77c84-46e9-4517-8167-7559afdbf950 exit=0 payload=131e2aa057fc3f06e18648888130bce57837d7486f4191c9a176b72a47c6e1ed
- pass docs 38b77c84-46e9-4517-8167-7559afdbf950 exit=0 payload=131e2aa057fc3f06e18648888130bce57837d7486f4191c9a176b72a47c6e1ed
- payload 131e2aa057fc3f06e18648888130bce57837d7486f4191c9a176b72a47c6e1ed base=c0f4b6c563e50cf043c99912320086596988a113 paths=["docs/plans/multi-format-document-pipeline/2026-12-23-0950-wi15-expression-fallbacks-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/prompts/s4-image-ascii.md","tools/ingest-pipeline/prompts/s4-image-convert.md","tools/ingest-pipeline/prompts/s4-image-html-table.md","tools/ingest-pipeline/src/core/image-expression.mjs","tools/ingest-pipeline/src/core/image-triage.mjs","tools/ingest-pipeline/src/core/stages/s4-images.mjs","tools/ingest-pipeline/tests/image-expression.test.mjs","tools/ingest-pipeline/tests/image-triage.test.mjs","tools/ingest-pipeline/tests/prompts.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf.test.mjs","tools/ingest-pipeline/tests/stages-s4.test.mjs"]
- evidence expression-test: `node --test tools/ingest-pipeline/tests/image-expression.test.mjs` -> 35 tests, 35 pass, 0 fail, 0 skipped (ASCII bounds enforced on real strings: 120 columns pass / 121 too-wide, 500 lines pass / 501 too-many, charset negatives `é`, tab, CJK, BEL, prose not-a-diagram; HTML allow-list/caps: `<pre>` root, disallowed tag, unbalanced tag, `style`/`onclick`, cell/per-cell/byte caps; both synthesizers' provider-error/empty/invalid paths; the tree: mermaid-first with no later call, mermaid-failed -> ascii-ok, table/form ER hint and wrong-type guard, all-failed -> kept image + `expression-failed`, photo with no synthesis, attempt log closed).
- evidence package-test: `pnpm -C tools/ingest-pipeline test` -> 523 tests, 511 pass, 0 fail, 12 skipped (the pre-existing `OFFICE_REAL_STACK`/corpus gates; baseline grew from 485 by 35 expression tests and 3 S4 expression-integration tests).
- evidence docs: `npm run check:docs` -> doc references (90 active docs), timeliness (76 docs, no syntax-pattern findings) and the non-blocking garbled heuristic; exit 0.
- evidence Phase 4 proof: `node --test tools/ingest-pipeline/tests/image-expression.test.mjs tools/ingest-pipeline/tests/stages-s4.test.mjs` -> 53 tests, 53 pass, 0 fail, 0 skipped.
- evidence S4 integration: a Mermaid provider error followed by a valid ASCII writes the `.txt` artifact, keeps `[source image](...)` after the fence and emits no review item; an all-failed chain keeps the image with `expression: image; attempts: mermaid-failed,ascii-failed,html-failed,image-kept` (<=200 chars) and one `expression-failed` pipeline item; a table asset's Mermaid step is hinted `erDiagram` and a valid `sequenceDiagram` loses to it; a second run over a mixed registry (one ASCII expression, one settled failure) is byte-identical and makes zero vision calls.
- evidence prompts: `s4-image-convert.md` deleted; `prompts.test.mjs` no longer lists it; `s4-image-ascii.md` and `s4-image-html-table.md` pass the library lint (variables only in user-data).

## Closure
- dispatch audit #audit-run20261223-wi15-1-2d4a8e06 to auditor-wi15
- dispatch audit #audit-run20261223-wi15-2-6a1f3c90 to auditor-wi15-2
- accepted #audit-run20261223-wi15-2-6a1f3c90: 4 phases landed on the one image-expression surface with every checkbox and Exit Criterion met; independently reproduced 53/53 expression+S4 tests, package-test 523 tests/511 pass/0 fail/12 skipped, docs exit 0; the tree is keyed on the WI13 action with `.mmd/.txt/.html` artifact kinds, raw-HTML/fenced replacement carrying the source link outside the artifact, a separate `EXPRESSION_STEPS` with only `expression-failed` added to `TRIAGE_REASONS`, ASCII 500×120 charset/diagram bounds and HTML allow-list/caps, the table/form ER type guard, a pure Mermaid outcome with one artifact writer, the 200-char notes append and no relaunch of settled failures; later synthesizers are not called after a valid step, the all-failed case asserts the retained source ref plus `expression-failed`, the second run makes zero vision calls, and the amended `prompts.test.mjs`/`stages-nonpdf.test.mjs` targets keep their intent (deleted prompt dropped; non-PDF table still asserted as raw HTML with its source link through the real tree); receipts map to the three `verify` keys, `executor-wi15` and the final draft-review pass are recorded, the owner-doc Expression Tree/S4 sections match the code, roadmap WI15 is unticked, no WI15 commit exists (HEAD `c0f4b6c`), and the shared daily log is untracked and declared excluded from the payload. ownership=whole-files payload=131e2aa057fc3f06e18648888130bce57837d7486f4191c9a176b72a47c6e1ed

## Deferred But Adjudicated

### Browser rendering of inline HTML artifacts

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the HTML is validated and stored as text; rendering it would need a browser or a headless stack and no consumer needs it yet.
- Successor Required: `no` (reopening trigger: a consumer needs rendered HTML previews)
