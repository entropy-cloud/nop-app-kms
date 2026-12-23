---
status: active
mission: multi-format-document-pipeline
work-item: M2-WI13
verify: [triage-test, package-test, docs]
---

# multi-format-wi13-image-triage Image triage and disposition policy

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M2-WI13; registry contract `docs/plans/multi-format-document-pipeline/2026-12-23-0700-wi12-asset-registry-plan.md`; stage authority `docs/architecture/ingest-pipeline.md`.
> Related: WI14 consumes the textified output for Mermaid; WI15 owns the final quality gate.

## Current Baseline

- WI12 is delivered (`84f150b`): `images/image-registry.yaml` is the unified registry, S4 is its consumer for both source kinds, and `asset-registry.mjs` owns the vocabularies.
- S4 already classifies with `CLASSES = ['diagram','table','form','flow','photo','logo','decorative']`, config `images.remove_classes`/`convert_classes`, a confidence floor and a review-item list. `ASSET_ACTIONS` is `['kept','converted','removed']`, `converted` is an object `{kind, target}`, and `verification.status` comes from `VERIFICATION_STATUSES` (`finalizeEntry` coerces an unknown status to `pending`).
- The classification logic is embedded in the stage, the floor is a local literal, and there is no shared fallback or workitem schema.

## Goals

- One `image-triage.mjs` with a closed class set, a config-layered disposition table, deterministic fallbacks by origin and size, and a low-confidence review entry instead of a silent guess.
- S4 uses it for both source kinds, writes the outcome into the unified registry using the existing field vocabularies, and keeps its textification/removal behavior.
- A provider failure degrades to a recorded fallback, never a silent keep or drop.

## Non-Goals

- Mermaid synthesis or ASCII/HTML expression improvements (WI14/WI15): the textified bodies still come from S4's existing prompts and no new expression logic is added here.
- New image classes beyond the closed set (a new class is a contract change).
- MinerU crop semantics, journal replay, or the PDF export path.
- OCR of scanned text pages.
- Adding npm dependencies.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages: S4).
- Skill Selection Basis: no session skill governs image triage; `Skill: none`. The `office` skill is for producing Office deliverables, not pipeline stages, and the git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline tests use `fakeProviders` (vision role) and the committed registry fixtures; no model endpoint, Java, nop-cli or network.
- OOXML corpus rows are gated by `OFFICE_REAL_STACK=1`; the triage suite uses crafted registries and the ungated legacy fixtures.
- Verification command binding for the frontmatter keys:
  - `triage-test` = `node --test tools/ingest-pipeline/tests/image-triage.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`

## Phase 1 — Triage contract

Targets: `tools/ingest-pipeline/src/core/image-triage.mjs`, `tools/ingest-pipeline/src/core/asset-registry.mjs`, `tools/ingest-pipeline/src/config.mjs`, `tools/ingest-pipeline/config.default.yaml`, `tools/ingest-pipeline/tests/asset-registry.test.mjs`, `tools/ingest-pipeline/tests/config.test.mjs`
Skill: none

- [x] Decision: `CLASSES` is the closed set `diagram, table, form, flow, photo, logo, decorative, unknown`; a model answer outside it is `unknown`, recorded as `verification.status: unclassified` with note `invalid-answer`, never coerced into a neighbor.
- [x] Decision: the disposition table is the today behavior, layered: base `{table: convert, form: convert, flow: convert, logo: remove, decorative: remove, diagram: keep, photo: keep, unknown: review}`, then `images.convert_classes`/`images.remove_classes` override the base (config wins), then a class in both lists is a `ConfigError` (see the config item below).
- [x] Decision: `ASSET_ACTIONS` is extended with `review` in `asset-registry.mjs`, and the counter `review` is added to all three closed sets - `DISPOSITION_FIELDS`, `emptyDisposition` and `normalizeDisposition` - with the exact-equality tests updated; otherwise `baseStats` silently drops it. `action` stays one of the values. The `converted` field keeps its object shape `{kind, target}` and the fallback reason lives in `verification.notes` (`fallback: <reason>`), not a new field (`ai-status` does not exist in `IMAGE_FIELDS`, so none is added).
- [x] Decision: the confidence floor stays today's `0.5`, exposed as `images.confidence_floor` with default 0.5 (not 0.6, matching the existing underscore naming); it gates model answers only. Fallback confidences are fixed (`svg` 0.4, `emf|wmf` 0.2, small 0.3, default 0.1), are applied by their deterministic rule but always get a review entry, and an `unknown` fallback is `review`. The disposition-to-action mapping is `convert -> converted`, `keep -> kept`, `remove -> removed`, `review -> review`; a below-floor model answer keeps its guessed class with `verification.status: unclassified`, every fallback records `verification.status: unclassified`, and an invalid answer records confidence 0. The disposition function takes the final class (model or fallback) and then applies the layered config, so an explicit `images.convert_classes: [unknown]` wins over the base `unknown: review`; only the floor can still force review for a below-floor model answer. `stats.disposition.review` counts entries whose action is `review`; an applied fallback (kept/removed) that also gets a workitem entry is counted in the triage summary's `review`, not in the disposition counter.
- [x] Decision: fallbacks apply in this fixed precedence when the provider errors or is unavailable: `svg` -> `diagram`, `emf|wmf` -> `unknown`, then `bytes` that are finite and `< 2048` -> `decorative`, otherwise `unknown`. "Origin" is the extension of the entry's `file` or `asset-ref` (whichever exists), and overlaps resolve by this order (svg wins over size, emf wins over size); a null/non-finite `bytes` never matches the size rule. The emf/wmf rule is unit-only for now: S4 keeps emf/wmf entries out of triage via `VISION_UNSUPPORTED_MIMES` for every source kind, so the rule is covered by unit tests and reserved for a future caller.
- [x] Decision: the workitem is one aggregate `workitems/S4-image-review.yaml` `{generatedBy: 'S4-image-triage', entries: [{assetId, file, guess: string|null, confidence: number|null, reason, kind: 'triage'|'pipeline'}]}` sorted by `(assetId, kind, reason)`; `file` is the registry ref (`asset-ref` for a launched PDF asset, the media path for a non-PDF asset) and the artifact writer adds `id`. **Every** `review` action gets an entry - high-confidence `unknown`, below-floor guesses and invalid answers alike - so the Phase 4 exit criterion is satisfiable. `reason` comes from the closed set `provider-error | provider-unavailable | invalid-answer | low-confidence | unknown-class | svg-fallback | emf-fallback | small-fallback | default-fallback | export-failed | textify-failed`; a provider's raw message is never echoed. S4 merges its own pipeline items (`export-failed` with `assetId` = the entry id, `file` = the locator as today, null guess/confidence; `textify-failed` after a failed conversion) with the triage entries into that one file.
- [x] Add: `mergeRegistry` preserves `converted` when the incoming entry carries no new classification (the same rule as verification/classification/action), because `registryFromManifest` writes `converted: null` for every incoming entry; the test goes through `mergeRegistry` (not the private `mergeEntry`) and asserts base `{kind,target}` survives.
- [x] Add: a class in both `images.convert_classes` and `images.remove_classes` is `ConfigError` with message `images.convert_classes and remove_classes overlap: <class>`, tested in `config.test.mjs`.
- [x] Proof: the constants and the `ASSET_ACTIONS` extension are asserted by Phase 2-4 tests and `dispositionOf` is updated.

Exit Criteria:

- [x] Every class has exactly one base disposition.
- [x] A model answer outside the class set or under the floor can never be silently applied.

## Phase 2 — Triage implementation and tests

Targets: `tools/ingest-pipeline/src/core/image-triage.mjs`, `tools/ingest-pipeline/tests/image-triage.test.mjs`
Skill: none

- [x] Add: `triageAsset({ entry, vision, config })` returning `{assetId, class, confidence, action, status, notes, review?}` and never throwing for a provider error (it records the fallback).
- [x] Add: `triageRegistry({ registry, launched, vision, config })` where `launched` is an array of asset ids, returning `{registry (updated), workitem | null, summary: {byClass, byAction, fallback, review}}`, sorted by `assetId` and touching only launched entries. A launched id missing from the registry is `registry-invalid` (thrown, not a provider error), duplicate ids are deduped, and a malformed vision payload follows the invalid-answer path rather than throwing.
- [x] Add: tests for every class, a below-floor answer (action review + workitem, and the note that its `classification` exists while `dispositionOf`'s unclassified counter stays 0 - the review counter records it instead), an invalid answer, a provider error (fallback recorded), overlapping fallback rules (svg+small, emf+small, small-only, default), null bytes, a config override of convert/remove, an empty launched set (no workitem) and two runs producing byte-identical registry and workitem **with non-empty entries and a non-null workitem asserted first**.
- [x] Proof: `node --test tools/ingest-pipeline/tests/image-triage.test.mjs` exit 0.

Exit Criteria:

- [x] Every class, fallback, review and invalid branch has a test.
- [x] Determinism is asserted on the full files, not just counts.

## Phase 3 — S4 integration

Targets: `tools/ingest-pipeline/src/core/stages/s4-images.mjs`, `tools/ingest-pipeline/tests/stages-s4.test.mjs`, `tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`
Skill: none

- [x] Fix: S4 keeps the crop export, journal replay and textification; after export it calls `triageRegistry` with the launched (exported + referenced) asset ids only. The export-failure path is preserved exactly as today: it logs, queues a pipeline review item (`reason: export-failed`, `assetId` = the entry id, `file` = the locator, null guess/confidence) and leaves `verification`/`action` untouched (`s4-images.mjs:365-368`); it is not sent to triage.
- [x] Fix: the `VISION_UNSUPPORTED_MIMES` path (emf/wmf) stays `unsupported`/kept and out of triage, so the deterministic fallback cannot change it and the existing non-PDF assertion stays green.
- [x] Fix: the textified result is written under `images/converted/<assetId>.<ext>` by the class mapping `flow -> .mmd (kind mermaid)`, `table|form -> .html (kind html-table)`, `diagram -> .md (kind text)`, and no file for `photo|logo|decorative|unknown`; `converted = {kind, target}`. Cleanup is per-run reconciliation: the expected file set for the current classifications is compared with the files on disk and every unexpected `<assetId>.*` is removed; the `converted` path is validated to exist by a test assertion only (no new registry problem code or owner-doc vocabulary line). If the textification call fails after triage set `converted`, the entry is downgraded to `kept` + review with a `textify-failed` pipeline item, never left with a dangling `converted`.
- [x] Fix: a second S4 run preserves the full entry including `converted` (the merge rule above, plus the skip path) and is byte-stable.
- [x] Add: tests for a PDF registry (crop + classify + textify), a non-PDF registry, a low-confidence review workitem, an export-failure entry, a textify-failure entry (kept + pipeline item + no dangling converted), stale-file reconciliation with a pre-seeded wrong-extension file, and a second-run full-entry equality.
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-s4.test.mjs tools/ingest-pipeline/tests/stages-nonpdf.test.mjs` exit 0.

Exit Criteria:

- [x] The PDF behavior is preserved (existing assertions green, updated only where the plan pins it).
- [x] Both paths write the same registry fields.
- [x] A second run is byte-stable for the full entry.

## Phase 4 — Corpus run, owner doc and final verification

Targets: `tools/ingest-pipeline/tests/image-triage-corpus.test.mjs`, `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: triage the ungated legacy fixtures plus a crafted registry with media (the pptx/crop-to-0 row is gated), assert one recorded outcome per launched asset, that the crafted media asset is classified, and that no launched asset ends without an action. The legacy rows are labelled zero-media (they prove the refusal/write-back path, not extraction) and skipped rows carry the scoped label.
- [x] Add: owner doc S4 update with the class set, layered disposition, floor 0.5, fallback precedence, workitem, the `review` action and `stats.disposition.review`.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/image-triage.test.mjs tools/ingest-pipeline/tests/image-triage-corpus.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] Every launched asset has an applied action or a review entry.
- [x] The owner doc is the triage policy authority.

## Execution
- Executor: executor-wi13

## Draft Review Record
- dispatch review #review-run20261223-wi13-1-2f8c6d15 to reviewer-wi13
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi13-1-2f8c6d15
- dispatch review #review-run20261223-wi13-2-8b5e1c40 to reviewer-wi13
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi13-2-8b5e1c40
- dispatch review #review-run20261223-wi13-3-c0a4f726 to reviewer-wi13
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi13-3-c0a4f726
- dispatch review #review-run20261223-wi13-4-5e0d8a31 to reviewer-wi13
- 2026-12-23：iteration 4，共识 reject #review-run20261223-wi13-4-5e0d8a31
- dispatch review #review-run20261223-wi13-5-a8f2d610 to reviewer-wi13
- 2026-12-23：iteration 5，共识 pass #review-run20261223-wi13-5-a8f2d610

## Verification

- pass triage-test 847aa1c2-8c92-42be-bd3b-18950802f2f5 exit=0 payload=382829360fe4af862667851cb356a26ce58cd83429375412edeec7ca10a252e2
- pass package-test 847aa1c2-8c92-42be-bd3b-18950802f2f5 exit=0 payload=382829360fe4af862667851cb356a26ce58cd83429375412edeec7ca10a252e2
- pass docs 847aa1c2-8c92-42be-bd3b-18950802f2f5 exit=0 payload=382829360fe4af862667851cb356a26ce58cd83429375412edeec7ca10a252e2
- payload 382829360fe4af862667851cb356a26ce58cd83429375412edeec7ca10a252e2 base=84f150bbc4af424475340707d3f3a70ca4951f67 paths=["docs/plans/multi-format-document-pipeline/2026-12-23-0750-wi13-image-triage-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/config.default.yaml","tools/ingest-pipeline/src/config.mjs","tools/ingest-pipeline/src/core/asset-registry.mjs","tools/ingest-pipeline/src/core/image-triage.mjs","tools/ingest-pipeline/src/core/stages/s4-images.mjs","tools/ingest-pipeline/tests/asset-registry.test.mjs","tools/ingest-pipeline/tests/config.test.mjs","tools/ingest-pipeline/tests/image-triage-corpus.test.mjs","tools/ingest-pipeline/tests/image-triage.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf.test.mjs","tools/ingest-pipeline/tests/stages-s4.test.mjs"]
- evidence triage-test: `node --test tools/ingest-pipeline/tests/image-triage.test.mjs` -> 25 tests, 25 pass, 0 fail, 0 skipped (constants, every class, the floor, invalid answers, every fallback and its precedence, null bytes, config overrides, empty launched set, missing/duplicate launched ids, full-file determinism).
- evidence package-test: `pnpm -C tools/ingest-pipeline test` -> 456 tests, 444 pass, 0 fail, 12 skipped (the pre-existing `OFFICE_REAL_STACK`/corpus gates plus the scoped pptx OOXML corpus row).
- evidence docs: `npm run check:docs` -> doc references (90 active docs), timeliness (76 docs, no syntax-pattern findings) and the non-blocking garbled scan; exit 0.
- evidence Phase 3 proof: `node --test tools/ingest-pipeline/tests/stages-s4.test.mjs tools/ingest-pipeline/tests/stages-nonpdf.test.mjs` -> 16 tests, 16 pass, 0 fail (journal replay, low-confidence review, export failure, textify failure, stale-artifact reconciliation, second-run byte stability).
- evidence Phase 4 proof: `node --test tools/ingest-pipeline/tests/image-triage.test.mjs tools/ingest-pipeline/tests/image-triage-corpus.test.mjs` -> 34 tests, 33 pass, 0 fail, 1 skipped (`row pptx/crop-to-0` scoped to `OFFICE_REAL_STACK=1`). Legacy fixtures are zero-media and prove the write-back path; the crafted ODF `Pictures/` asset is classified `table` and converted, and every launched asset ends with an action.

## Closure
- dispatch audit #audit-run20261223-wi13-1-3a7c9e05 to auditor-wi13
- accepted #audit-run20261223-wi13-1-3a7c9e05: 4 phases landed on one triage surface with every checkbox and Exit Criterion met; independently reproduced triage-test 25/25, package-test 456 tests / 444 pass / 0 fail / 12 skipped, Phase 3 proof 16/16, docs exit 0, and corpus 9/9 with OFFICE_REAL_STACK=1 (0 skipped); CLASSES/BASE_DISPOSITION/floor 0.5/fallback precedence/workitem schema/`review` counter/`converted` merge preservation match the contract; roadmap WI13 unticked, no commit, daily log untracked and excluded. ownership=whole-files payload=382829360fe4af862667851cb356a26ce58cd83429375412edeec7ca10a252e2

## Deferred But Adjudicated

### OCR of scanned text pages

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: a scanned page is a text-extraction problem, not an image-disposition problem; the vision role classifies it and the existing pipeline keeps the source image with a link for the kept/textified classes.
- Successor Required: `no` (reopening trigger: a requirement for searchable scans or an OCR provider lands)
