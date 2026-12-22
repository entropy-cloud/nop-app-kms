---
status: active
mission: multi-format-document-pipeline
work-item: M1-WI9
verify: [nonpdf-test, package-test, docs]
---

# multi-format-wi9-nonpdf-stages Non-PDF S1/S4/S5 behavior

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M1-WI9; source adapter `docs/plans/multi-format-document-pipeline/2026-12-23-0340-wi7-source-adapter-plan.md`; native split `docs/plans/multi-format-document-pipeline/2026-12-23-0410-wi8-page-less-s3-plan.md`; stage authority `docs/architecture/ingest-pipeline.md`.
> Related: WI10 consumes the finished workdir in the service.

## Current Baseline

- WI7/WI8 are delivered (`3d64d5f`, `c1da05d`): the source adapter converts a non-PDF input and pre-writes S0 done / S1 skipped / S2 done, the cap is S3, and S3 splits natively.
- `S1-classify` samples PDF pages (`contentSignals` loads the input with pdfjs); `S4-images` exports crops through MinerU and its third pass re-runs the PDF split; `S5-summaries` loads the PDF for the document-summary first pages.
- `node-runner.mjs` unconditionally marks a stage done after `run` returns, so a stage cannot record `skipped` with a reason.
- `classify.yaml` is consumed by `query.mjs` and `backfill-genre.mjs`, so a non-PDF workdir without classification is incomplete.

## Goals

- The non-PDF flow runs S1 in the orchestrator (markdown samples, same decision logic), makes S2 a no-op, reaches S4/S5, and completes with a `classify.yaml`, an asset-backed image registry and `summary.md`.
- S4 works from `assets/manifest.yaml` with no MinerU call, a native re-split, and an explicit skip reason when there are no assets.
- S5 builds its document summary from the converted markdown.
- Every skipped stage carries a reason in `state.yaml`, and the non-PDF cap rises to S5.

## Non-Goals

- Service intake, packaging or publication (WI10/WI11).
- Asset registry normalization, Mermaid synthesis or semantic summaries (WI12, WI13 and WI18 own those).
- S6 acceptance semantics for non-PDF sources (WI20).
- Changing the PDF path or its suites.
- HTML sources (still refused by the source adapter).

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages, Workdir Layout).
- Skill Selection Basis: no session skill governs pipeline stage adaptation; `Skill: none`. The `office` skill is for producing Office deliverables, and the git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline tests use `fakeProviders` and the legacy/markdown fixtures; the OOXML cases stay `OFFICE_REAL_STACK=1` gated.
- The CLI e2e uses a local dual-route fake server (`/v1/systemone` for the classifier, `/v1/chat/completions` for naming/vision/summarizer) with `pipeline.naming.enabled: false` and `retrieval.index: false`; no real model endpoint.
- Verification command binding for the frontmatter keys:
  - `nonpdf-test` = `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`

## Phase 1 — Stage behavior contract

Targets: `tools/ingest-pipeline/src/core/stages/index.mjs`, `tools/ingest-pipeline/src/core/source-adapter.mjs`
Skill: none

- [x] Decision: the source adapter for non-PDF marks **only S0 done** (conversion + outline + canonical artifacts). It no longer marks S1 skipped or S2 done; S1 and S2 stay for the orchestrator, so a classification halt follows `node-runner`'s normal path (S1 running, exit 2, `--resume` legal) with no illegal state.
- [x] Decision: `cli.mjs` sets `ctx.sourceFormat` from `state.yaml`'s `source-format` before the orchestrator loop (the field does not exist today); S1 and S4 branch on it.
- [x] Decision: for non-PDF, `S1-classify` samples `conversion/full.md` at the same 25/50/75% character positions the PDF path uses for pages, with the same decision model, genre question, confidence floor, arbitration, tiebreak and overrides. `S2-convert` is a no-op that logs `non-PDF source: already converted by the source adapter; MinerU not called` and is marked done.
- [x] Decision: `S4-images` for non-PDF reads `assets/manifest.yaml`, vision-classifies each asset, textifies table/form/flow, keeps photos, removes logo/decorative refs, rewrites refs workdir-root-relative, writes the image registry, and re-runs the split through WI8's native args (no strip, no full-stripped, naming pass that mirrors `pipeline.naming.enabled`, `writeChapterSidecars(ctx,{pages:false})`). After rewriting refs it regenerates `outline.yaml` from the final `full.md`, so a later `--resume` compares like with like. With zero assets it writes the empty registry (zero stats) and then returns `{skipped: 'no image assets'}`. The registry pins `source` = input basename, `tool-version` = `analyzed-pipeline s4-nonpdf v1`, and `stats` = `{total, byClass, textified, kept, removed, unsupported}`; a mime the vision provider rejects (emf/wmf) is kept with `verification.status: unsupported`, counted in `stats.unsupported`, and never textified.
- [x] Decision: `node-runner` supports a `{skipped: reason}` stage result (`markSkipped`), and `checkOrder` still permits a later stage to be done after a skipped one.
- [x] Decision: `S5-summaries` for non-PDF replaces the PDF first-pages block with the first `first-pages * 3000` characters of `conversion/full.md`, delimited as `--- section N ---` at each heading (a document without headings is one section). Chapter summaries are unchanged.
- [x] Decision: the non-PDF cap is `S5-fidelity-review`; under it S6 and S7 remain **pending**, not skipped.
- [x] Decision: the S5-gated retrieval handoff is disabled for non-PDF sources until WI19 validates Office indexing (a `retrieval.index` guard in `cli.mjs` with a log line); the index stays disposable either way.
- [x] Proof: the stage plan and constants are asserted by the Phase 2-3 tests.

Exit Criteria:

- [x] Every stage has one recorded non-PDF behavior and one recorded status under the cap.
- [x] No pre-written state can make a halt or resume illegal.

## Phase 2 — Adapter simplification and S1/S2

Targets: `tools/ingest-pipeline/src/core/source-adapter.mjs`, `tools/ingest-pipeline/cli.mjs`, `tools/ingest-pipeline/src/core/stages/s1-classify.mjs`, `tools/ingest-pipeline/src/core/stages/s2-convert.mjs`, `tools/ingest-pipeline/tests/source-adapter.test.mjs`, `tools/ingest-pipeline/tests/stages-source-adapter.test.mjs`, `tools/ingest-pipeline/tests/stages-s1.test.mjs`
Skill: none

- [x] Fix: the adapter's stage plan becomes S0-only and the validate-vs-refuse discriminator becomes `source-format` set + S0 done (not S2 done): with canonical artifacts present it re-validates (outline, manifest, meta) instead of refusing `existing-workdir`, so a resume after an S1 halt or `--until S1/S0` works. Update `source-adapter.test.mjs` and add a halt-then-resume test.
- [x] Fix: no-provider rows in `stages-source-adapter.test.mjs` pin `--until S3`, so the raised S5 cap cannot drive them into provider stages.
- [x] Add: the `cli.mjs` retrieval guard for non-PDF (skip and log when `retrieval.index` is true) and a test with `retrieval.index: true` asserting the indexer is not spawned.
- [x] Fix: `SOURCE_UNTIL_CAP` becomes `S5-fidelity-review`, and `cli.mjs`'s cap log/help text is updated (`capping at S5 until S6 acceptance is adapted`).
- [x] Add: `contentSignalsFromPages` (PDF, unchanged) and `contentSignalsFromMarkdown(text)` selected by `ctx.sourceFormat`; the rest of S1 is shared.
- [x] Add: S2 returns immediately for non-PDF with the recorded log line and no MinerU spawn.
- [x] Add: tests with fake providers for confident class, low-confidence arbitration, class-E halt (workitem written, no `classify.yaml`, exit semantics unchanged), an override, and a markdown-sample assertion.
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-s1.test.mjs tools/ingest-pipeline/tests/source-adapter.test.mjs tools/ingest-pipeline/tests/stages-source-adapter.test.mjs` exit 0.

Exit Criteria:

- [x] PDF and markdown sampling share every downstream decision path.
- [x] A non-PDF run reaches S3 with S1 done and S2 done without MinerU.

## Phase 3 — S4 assets, native re-split and S5 markdown

Targets: `tools/ingest-pipeline/src/core/stages/s4-images.mjs`, `tools/ingest-pipeline/src/core/stages/s5-summaries.mjs`, `tools/ingest-pipeline/src/core/stages/s3-split.mjs`, `tools/ingest-pipeline/src/orchestrator/node-runner.mjs`, `tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`, `tools/ingest-pipeline/tests/stages-s4.test.mjs`
Skill: none

- [x] Add: the S4 non-PDF branch (manifest input, vision dispositions, ref rewrite, native re-split through `reSplitNative(ctx)` exported from `s3-split.mjs` and reusing `splitArgsFor` native mode plus `writeChapterSidecars(ctx,{pages:false})`, `{skipped: 'no image assets'}` when empty, MinerU sentinel never invoked). The registry is `{doc, source-sha256, source, tool-version, images, discarded, stats}` with entries `{seq, file: media/<name>, origin, mimeType, page: null, verification: {status, confidence, notes}}`; `mimeType` comes from a fixed extension map (png image/png, jpg/jpeg image/jpeg, gif image/gif, svg image/svg+xml, webp image/webp, bmp image/bmp, tif/tiff image/tiff, emf image/emf, wmf image/wmf, unknown application/octet-stream).
- [x] Add: the S5 non-PDF first-pages block.
- [x] Add: `node-runner` `{skipped}` support with a unit test.
- [x] Add: tests with fake providers for S4 (one table, one photo, one logo, zero assets) and S5 (the summary input contains markdown sections, not `--- page N ---`).
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs tools/ingest-pipeline/tests/stages-s4.test.mjs` exit 0.

Exit Criteria:

- [x] S4 makes no MinerU call for non-PDF (sentinel asserted).
- [x] S4 records `skipped` with its reason when there are no assets, and S5 still runs.
- [x] S5 never loads a PDF for non-PDF.

## Phase 4 — E2E, owner doc and final verification

Targets: `tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs`, `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: the dual-route fake server and a CLI run over the legacy doc fixture to S5 with naming and retrieval disabled; assert `classify.yaml`, the image registry (zero assets + S4 skip reason), `summary.md`, S1/S2/S3/S4/S5 statuses, and that S6/S7 remain pending.
- [x] Add: owner doc update with the non-PDF behavior, the cap and skip reasons, plus a rewrite of the CLI Contract cap line and the Source Adapter paragraph (`ingest-pipeline.md:16, 30-34`), which still pin S1 skipped / S2 done and the S3 cap.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] A legacy document runs to S5 with recorded reasons and no MinerU/PDF access.
- [x] The PDF suites are unchanged and green.

## Execution
- Executor: executor-wi9

## Draft Review Record
- dispatch review #review-run20261223-wi9-1-5a8f3c27 to reviewer-wi9
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi9-1-5a8f3c27
- dispatch review #review-run20261223-wi9-2-3e7b0d64 to reviewer-wi9
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi9-2-3e7b0d64
- dispatch review #review-run20261223-wi9-3-b2f6e810 to reviewer-wi9
- 2026-12-23：iteration 3，共识 pass #review-run20261223-wi9-3-b2f6e810

## Verification
- pass nonpdf-test d20e0bc0-302c-4890-844d-403e88894428 exit=0 payload=6d5a2b5fa28ae90de36e5d461c891d71ee724b9a443dcd2f9d7100099a890238
- pass package-test d20e0bc0-302c-4890-844d-403e88894428 exit=0 payload=6d5a2b5fa28ae90de36e5d461c891d71ee724b9a443dcd2f9d7100099a890238
- pass docs d20e0bc0-302c-4890-844d-403e88894428 exit=0 payload=6d5a2b5fa28ae90de36e5d461c891d71ee724b9a443dcd2f9d7100099a890238
- payload 6d5a2b5fa28ae90de36e5d461c891d71ee724b9a443dcd2f9d7100099a890238 base=9ee5d5f7b1fc176d8c838e62623f12a3aa2dae49 paths=["docs/plans/multi-format-document-pipeline/2026-12-23-0430-wi9-nonpdf-stages-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/cli.mjs","tools/ingest-pipeline/src/core/source-adapter.mjs","tools/ingest-pipeline/src/core/stages/s1-classify.mjs","tools/ingest-pipeline/src/core/stages/s2-convert.mjs","tools/ingest-pipeline/src/core/stages/s3-split.mjs","tools/ingest-pipeline/src/core/stages/s4-images.mjs","tools/ingest-pipeline/src/core/stages/s5-summaries.mjs","tools/ingest-pipeline/src/orchestrator/node-runner.mjs","tools/ingest-pipeline/tests/source-adapter.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf.test.mjs","tools/ingest-pipeline/tests/stages-s1.test.mjs","tools/ingest-pipeline/tests/stages-source-adapter.test.mjs"]
- Evidence: `nonpdf-test` = `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs` -> 7 tests, 7 pass, 0 fail. The Phase 4 e2e ran with it (`node --test .../stages-nonpdf.test.mjs .../stages-nonpdf-e2e.test.mjs`) -> 8 tests, 8 pass, 0 fail: the fake-server run over the legacy .doc fixture reached S5 (exit 0) with S1/S2/S3/S5 done, S4 skipped (`no image assets`), S6/S7 pending, a zero-stat image registry, `summary.md`, and no MinerU or indexer spawn.
- Evidence: `package-test` = `pnpm -C tools/ingest-pipeline test` -> 373 tests, 365 pass, 0 fail, 8 skipped (the skipped rows are the pre-existing `OFFICE_REAL_STACK`/corpus gates; the PDF suites are unchanged and green).
- Evidence: `docs` = `npm run check:docs` -> doc references, timeliness and the garbled scan all exit 0.
- Note: the non-PDF CLI rows in `stages-source-adapter.test.mjs` stay pinned at `--until S3`; because S1 now really runs there, they get a local `/v1/systemone` provider stub (`OMLX_URL`) instead of a real model endpoint. No assertion was weakened.

## Closure
- dispatch audit #audit-run20261223-wi9-1-7cb3e15a to auditor-wi9
- accepted #audit-run20261223-wi9-1-7cb3e15a: contract matches code (adapter S0-only + source-format/S0 resume validation, ctx.sourceFormat, markdown S1/S5, S2 no-op, asset-backed S4 with native re-split and outline refresh, node-runner {skipped}, S5 cap, non-PDF retrieval guard); node --test stages-nonpdf{,-e2e} 8/8 pass, pnpm -C tools/ingest-pipeline test 373 tests/365 pass/0 fail/8 skipped, npm run check:docs exit 0; receipts nonpdf-test/package-test/docs map to verify keys, executor-wi9 named, draft review accepted at iteration 3, roadmap WI9 unticked and no commit made. ownership=whole-files payload=6d5a2b5fa28ae90de36e5d461c891d71ee724b9a443dcd2f9d7100099a890238

## Deferred But Adjudicated

### S6 acceptance for non-PDF

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: S6 acceptance semantics are WI20's scope; this plan stops at S5 with recorded evidence. The retrieval handoff is disabled for non-PDF until WI19 (Phase 1 decision), so a non-PDF document is not indexed before its acceptance is adapted.
- Successor Required: `yes` (WI20)
