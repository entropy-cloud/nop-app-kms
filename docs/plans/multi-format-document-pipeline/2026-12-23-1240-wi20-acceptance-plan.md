---
status: active
mission: multi-format-document-pipeline
work-item: M3-WI20
verify: [claims-test, package-test, docs]
---

# multi-format-wi20-acceptance Acceptance and claims mode for non-page sources

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M3-WI20; claims authority `docs/architecture/ingest-pipeline.md` (S6); registry `docs/plans/multi-format-document-pipeline/2026-12-23-0700-wi12-asset-registry-plan.md`.
> Related: WI21 runs the corpus regression; this plan closes the deterministic pipeline's acceptance surface.

## Current Baseline

- `src/core/claims.mjs` verifies evidence URIs of exactly one form, `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>`: `parseEvidenceUri`, `pageBody(markdown, page)` and `bodyHash(body)` compute the full-body sha256, and stale items sort by page then claim key.
- `S6-acceptance` halts without `acceptance.yaml`, then cross-verdicts an accepted document with the classifier; the guidance text assumes page anchors.
- A non-PDF workdir has no page anchors: its `conversion/full.md` is a plain markdown body, so every non-PDF claim URI is currently invalid and acceptance cannot pass.
- WI19 proved the retrieval side reads such a workdir; nothing in the claims path does.

## Goals

- One additional evidence URI form for non-page sources, `analyzed://<target>/full.md#chars=<a>-<b>` (0-indexed, a inclusive, b exclusive), with an optional `&section=<encoded heading>` that must match the heading enclosing offset a.
- The same stale detection (`textHash` = full 64-hex sha256 of the whole enclosing body, exactly as the page form hashes the whole page body) and the same rework queue for both forms, with a pinned sort order for page-less items.
- S6 acceptance guidance and cross-verdict input for a non-PDF document, with no page-anchor assumption.

## Non-Goals

- Retrieval indexing or query validation (WI19).
- Corpus regression (WI21).
- Changing the page-based URI semantics or its hash rule.
- A new acceptance authority or auto-approval: `acceptance.yaml` remains an external agent/human input.
- Service or packaging changes (WI10/WI11).

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages: S6).
- Skill Selection Basis: no session skill governs claims verification; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline tests with a crafted non-PDF workdir (full.md + claims.yaml + acceptance.yaml) and the existing `fakeProviders` for the S6 cross-verdict; no model endpoint, Java, nop-cli or network.
- Verification command binding for the frontmatter keys:
  - `claims-test` = `node --test tools/ingest-pipeline/tests/claims-nonpdf.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`

## Phase 1 — Evidence URI contract

Targets: `tools/ingest-pipeline/src/core/claims.mjs`, `tools/ingest-pipeline/src/core/conversion-workdir.mjs`
Skill: none

- [x] Decision: `parseEvidenceUri` accepts both forms and returns `{target, kind: 'pdf'|'md', page?, start, end, section?}`; the md form requires `target`, `full.md`, `chars=<a>-<b>` with `0 <= a < b` and an optional `section`. The path is decoded once exactly as today; the raw fragment is then split on `chars=`/`&section=` **before** any further decoding, and only the section value is decoded once (so `%23`, `%26` and `%3D` inside a heading are safe).
- [x] Decision: offsets are UTF-16 code units over the raw file (so a CRLF `\r` counts), the unit of `body.length` on the page path. The md body is the **enclosing section body**: it starts after the heading line terminator (`\n` or `\r\n`; a lone `\r` is not a terminator) and ends at the first character of the next ATX heading line (including its 0-3 leading spaces) of the same or higher level, or EOF, untrimmed; `[a, b)` must lie inside it, and `textHash` is the full 64-hex sha256 of the whole body via the same `bodyHash` rule as the page form (never a slice hash, never a 12-char sidecar hash). A claim before the first heading is stale with reason `preamble claim (no enclosing section)`. Offsets satisfy the roadmap's "markdown offsets or section anchors"; the section is an extra verified label. Reason precedence is deterministic: out-of-bounds first (`a >= b`, `a >= body.length` or `b > body.length`, so a span inside full.md but outside the enclosing section is out-of-bounds), then preamble, then section mismatch (including an offset landing inside a heading line).
- [x] Decision: the heading scanner is exported from `conversion-workdir.mjs` as `scanMarkdownHeadings(text)`, returning **every** fence-aware ATX heading in document order as `{level, title, lineStart, contentStart}` (0-3 leading spaces, backtick and tilde fences, no dedupe, no empty-title filtering), while `outlineFromMarkdown` applies its own dedupe/empty filtering on top. Titles are compared after stripping a space-separated closing sequence (`/\s+#+\s*$/`) and trimming, so `# C#` stays `C#`. `lineStart` is the index of the heading line's first character (including its 0-3 leading spaces), `contentStart` is the index after the heading line terminator, and `title` is the raw text between the ATX marker and the line end (untrimmed, closing sequence kept) - consumers strip and trim. The decoded `section` must equal the heading enclosing `a` exactly; a document with no preceding heading is the preamble case above.
- [x] Decision: `acceptance.yaml` carries `source-kind` with enum `pdf|nonpdf`. Every source-kind problem is a **halt** (exit 2, not a stage failure) carrying an `AcceptanceError` `{code, message}` exported from `s6-gate.mjs`: for a non-PDF workdir missing is `acceptance-source-kind-missing` and `pdf` is `acceptance-source-kind-mismatch`; an out-of-enum value is `acceptance-invalid`. For a PDF workdir `nonpdf` halts with the mirrored mismatch and missing defaults to `pdf`. This is the only PDF-side change (the mirrored halt), because a silent mismatch would cross-verdict the wrong source kind. The one halt-text template is `<code>: source-kind <value|missing> (expected <pdf|nonpdf>)`, with the three codes above. Before halting, `decisions/S6-acceptance.yaml` is written as `{code, source-kind, expected, message}`, no workitem is created, and the same code goes to the worker log.
- [x] Decision: the rework queue sorts page items by `(page, claimKey, uri)`, then valid md items by `(start, claimKey, uri)`, then malformed rows (no page, no start) by `(claimKey, uri)`; the queue records `{claimKey, page: null, uri, reason}` for md items - because a malformed row must still have a stable position.
- [x] Proof: the grammar and sort comparator are asserted by Phase 2 tests.

Exit Criteria:

- [x] Both forms share one validator and one hash rule.
- [x] An invalid md URI carries a specific reason.

## Phase 2 — Claims verification for non-page sources

Targets: `tools/ingest-pipeline/src/core/claims.mjs`, `tools/ingest-pipeline/tests/claims-nonpdf.test.mjs`
Skill: none

- [x] Fix: `verifyClaims` branches on `parsed.kind`, computes the md slice, and reports `missing conversion/full.md`, `character range out of bounds`, `section mismatch` and `textHash mismatch` with the same shape as the page path.
- [x] Add: tests for a valid md claim, a wrong hash, an out-of-bounds range, a bad section, a missing full.md, a mixed page+md claims file with one stale page claim, one stale md claim and two valid ones (asserting the exact queue order page-then-md), a separate malformed-row case with its pinned position, and a missing claims file (`present: false`). The expected hashes are computed independently in the test (like `pageHash`), never with the production `bodyHash`.
- [x] Proof: `node --test tools/ingest-pipeline/tests/claims-nonpdf.test.mjs` exit 0; the existing claims coverage in `stages-s3-s6.test.mjs` rides on `package-test` and is labelled as such (not in `claims-test`).

Exit Criteria:

- [x] The page path's behavior is unchanged (existing claims tests green).
- [x] A md claim and a page claim coexist in one queue.

## Phase 3 — S6 acceptance for non-PDF

Targets: `tools/ingest-pipeline/src/core/stages/s6-gate.mjs`, `tools/ingest-pipeline/prompts/s6-verdict.md`, `tools/ingest-pipeline/cli.mjs`, `tools/ingest-pipeline/src/core/source-adapter.mjs`, `tools/ingest-pipeline/tests/stages-s6-nonpdf.test.mjs`, `tools/ingest-pipeline/tests/source-adapter.test.mjs`
Skill: none

- [x] Fix: `SOURCE_UNTIL_CAP` is raised to `S6-acceptance` now that S6 is adapted; the cap assertion in `source-adapter.test.mjs` is updated here, the `stages-nonpdf-e2e.test.mjs:152,166` assertions are updated in Phase 4, and the CLI Contract line is rewritten in Phase 4.
- [x] Fix: the missing-acceptance guidance for a non-PDF source pins the non-PDF acceptance procedure (write `acceptance.yaml` after inspecting `summary.md`, `document.yaml` and md evidence URIs) instead of citing the PDF-centric `docs/skills/analyzed-acceptance-prompt.md`; the stale halt wording no longer says "ordered per-page queue"; an accepted non-PDF document crosses the verdict with the classifier and the `source-kind` contract is enforced.
- [x] Fix: `prompts/s6-verdict.md` replaces the `{vision_done}` interpolation with one `{vision_line}` variable. The PDF branch renders exactly `Vision verification: {done|pending} (page renders checked by independent visual judge)` (the existing done/pending value is preserved, so the PDF cross-verdict input is unchanged); the non-PDF branch renders exactly `Vision verification: not applicable (non-PDF source: no page renders); markdown evidence was checked against conversion/full.md`. A test asserts both exact strings.
- [x] Add: tests for the halt guidance (procedure text, no page wording), an accepted non-PDF document with a fake classifier, a stale claim blocking before acceptance (an accepted `acceptance.yaml` is present; the halt message names the stale claim; no classifier call and no `S6-model-verdict` file, so it cannot pass on a missing-acceptance halt), a rejected verdict, and each `source-kind` outcome (missing, nonpdf, mismatch halt, invalid value) with its exact halt text asserted.
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-s6-nonpdf.test.mjs` exit 0.

Exit Criteria:

- [x] Acceptance for a non-PDF document requires no page anchor.
- [x] A stale claim still blocks before `acceptance.yaml` is read.

## Phase 4 — E2E, owner doc and final verification

Targets: `tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs`, `docs/architecture/ingest-pipeline.md`, `docs/skills/common/evidence-matching.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: extend the dual-route fake-server e2e to write a **two-claim** claims file and an `acceptance.yaml` carrying `source-kind: nonpdf` for the Office workdir, asserting the claims read is non-empty, both md claims verify, the run reaches S6 and the cross-verdict is recorded. A second fixture has an **accepted** `acceptance.yaml` (also `source-kind: nonpdf`) and one stale md claim: it halts with the stale claim named, makes no S6 cross-verdict call and writes no `S6-model-verdict` file (S1's classifier call is expected and not asserted against).
- [x] Add: owner doc S6 update with the md URI form, the section rule, the queue order, the `source-kind` contract, the acceptance guidance and the CLI Contract cap line; `docs/skills/common/evidence-matching.md` records the md offsets (UTF-16), the section rule, the preamble case and the md body/hash contract alongside the page form.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/claims-nonpdf.test.mjs tools/ingest-pipeline/tests/stages-s6-nonpdf.test.mjs tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] A non-PDF document completes S6 with recorded evidence.
- [x] No owner-doc or log update is silent.

## Execution
- Executor: executor-wi20

## Draft Review Record
- dispatch review #review-run20261223-wi20-1-9b4e7c12 to reviewer-wi20
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi20-1-9b4e7c12
- dispatch review #review-run20261223-wi20-2-6f2a8e05 to reviewer-wi20
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi20-2-6f2a8e05
- dispatch review #review-run20261223-wi20-3-1c5d7b93 to reviewer-wi20
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi20-3-1c5d7b93
- dispatch review #review-run20261223-wi20-4-8f6b2d05 to reviewer-wi20
- 2026-12-23：iteration 4，共识 reject #review-run20261223-wi20-4-8f6b2d05
- dispatch review #review-run20261223-wi20-5-b3d90e47 to reviewer-wi20
- 2026-12-23：iteration 5，共识 reject #review-run20261223-wi20-5-b3d90e47
- dispatch review #review-run20261223-wi20-6-a2f4c810 to reviewer-wi20
- 2026-12-23：iteration 6，共识 pass #review-run20261223-wi20-6-a2f4c810

## Verification

- pass claims-test 2026-12-23-wi20-claims-test exit=0 payload=1ba986d02df06417d20cee160cb86c48207e495501b51573877c37dc76eb7d00
- pass package-test 2026-12-23-wi20-package-test exit=0 payload=1ba986d02df06417d20cee160cb86c48207e495501b51573877c37dc76eb7d00
- pass docs 2026-12-23-wi20-docs exit=0 payload=1ba986d02df06417d20cee160cb86c48207e495501b51573877c37dc76eb7d00
- payload 1ba986d02df06417d20cee160cb86c48207e495501b51573877c37dc76eb7d00 base=c75d852bd3fd1dbda1e9b0c56407825343b2aeac paths=["docs/plans/multi-format-document-pipeline/2026-12-23-1240-wi20-acceptance-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","docs/skills/common/evidence-matching.md","tools/ingest-pipeline/cli.mjs","tools/ingest-pipeline/prompts/s6-verdict.md","tools/ingest-pipeline/src/core/claims.mjs","tools/ingest-pipeline/src/core/conversion-workdir.mjs","tools/ingest-pipeline/src/core/source-adapter.mjs","tools/ingest-pipeline/src/core/stages/s6-gate.mjs","tools/ingest-pipeline/tests/claims-nonpdf.test.mjs","tools/ingest-pipeline/tests/source-adapter.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs","tools/ingest-pipeline/tests/stages-s6-nonpdf.test.mjs"]
- evidence: claims-test = `node --test tools/ingest-pipeline/tests/claims-nonpdf.test.mjs` (16 tests, 0 fail).
- evidence: Phase 4 combined proof `node --test tools/ingest-pipeline/tests/claims-nonpdf.test.mjs tools/ingest-pipeline/tests/stages-s6-nonpdf.test.mjs tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs` exit=0 (27 tests: 16 + 7 + 4).
- evidence: package-test = `pnpm -C tools/ingest-pipeline test` (635 tests, 617 pass, 0 fail, 18 skipped; baseline 610/592/18, +25 tests).
## Closure
- dispatch audit #audit-run20261223-wi20-1-6c0b3e58 to auditor-wi20
- accepted #audit-run20261223-wi20-1-6c0b3e58: independently re-ran 27 scoped tests (16 claims + 7 S6 + 4 e2e), the 635-test package suite (617 pass/0 fail/18 skipped) and check:docs (exit 0); md URI/section/whole-body hash, source-kind halt contract, receipts, owner doc and delivery hygiene audited with no blocking findings (roadmap WI20 unticked, no commit, log excluded). ownership=whole-files payload=1ba986d02df06417d20cee160cb86c48207e495501b51573877c37dc76eb7d00

## Deferred But Adjudicated

### Acceptance policy automation

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: `acceptance.yaml` stays an external ruling; the plan only proves the gate consumes it for a non-PDF document.
- Successor Required: `no` (reopening trigger: an automated acceptance policy is required)

### Query-side markdown evidence resolver

- Classification: `watch-only residual`
- Why Not Blocking Closure: `tools/knowledge-query/src/evidence.ts` still resolves only the page URI form; this plan owns the pipeline's claims verification. `docs/skills/common/evidence-matching.md` documents both forms, so the divergence is adjudicated here rather than silent.
- Successor Required: `no` (reopening trigger: a query consumer needs md evidence resolution)
