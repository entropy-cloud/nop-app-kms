---
status: active
mission: multi-format-document-pipeline
work-item: M5-WI25
verify: [md-test, drill, package-test, docs]
---

# multi-format-wi25-md-manifest md identity manifest representability

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M5-WI25; held WI24 drill evidence `docs/plans/multi-format-document-pipeline/2026-12-23-1640-wi24-final-acceptance-plan.md` `## Verification`; registry contract `docs/plans/multi-format-document-pipeline/2026-12-23-0700-wi12-asset-registry-plan.md`.
> Related: WI24 resumes after this plan is delivered.

## Current Baseline

- The WI24 drill's `md/custom-dsl` row failed: `job_20261223091731_cfec33c7` -> `pipeline-failed` exit 3, `S4-images: asset set is not representable: format`.
- `writeIdentitySource` (`source-adapter.mjs:291-326`) writes `assets/manifest.yaml` with `format: 'md'`, but `office-manifest.mjs`'s closed `FORMATS` set is `['doc','xls','ppt','docx','xlsx','pptx','odt','ods','odp','rtf']`; `assertManifestRepresentable` therefore fails before S4's zero-asset skip (`s4-images.mjs:394-395`) can run.
- `tools/ingest-pipeline/tests/office-manifest.test.mjs:76` asserts the exact `FORMATS` set, so adding `md` requires updating that assertion (the `legacy-convert.test.mjs:59` check is include-only). No test asserts that an md identity workdir's manifest is representable, which is why the defect was invisible.

## Goals

- The md identity conversion writes a manifest the asset registry accepts.
- S4's zero-asset skip is proved for that workdir.
- The WI24 `md/custom-dsl` drill row converts, so WI24 can resume.

## Non-Goals

- Changing any other converter or the registry schema version.
- Re-running the whole WI24 drill inside this plan (only the md row is proved here; WI24 resumes for the rest).
- The empty-outline predicate adjudication recorded by the WI24 executor.
- Adding new source formats.

## Task Route

- Type: `bug investigation` plus a small contract fix.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages: S0-S2, asset manifest).
- Skill Selection Basis: no session skill governs OOXML manifest formats; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline: the md fixture and unit tests; no Java, nop-cli, model endpoint or network.
- Verification command binding for the frontmatter keys:
  - `md-test` = `node --test tools/ingest-pipeline/tests/office-manifest.test.mjs tools/ingest-pipeline/tests/asset-registry.test.mjs tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`
  - `drill` = `node --test tools/pdf-pipeline/tests/acceptance/multi-format-drill.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`

## Phase 1 — Root cause and contract

Targets: `tools/ingest-pipeline/src/core/office-manifest.mjs`
Skill: none

- [x] Decision: `md` is a source format served by the identity path, and it is added to the closed `FORMATS` set (the alternative - omitting the manifest - is rejected because `CANONICAL_SOURCE_FILES`/`validateCanonicalSource` require `assets/manifest.yaml` with an asset list, and `meta.summary` must equal `manifest.summary`). The `FORMATS` comment in `office-manifest.mjs` is updated to say so.
- [x] Decision: the manifest schema version stays 1; `md` has no media prefix, so `OFFICE_MEDIA_PREFIXES` is unchanged.
- [x] Decision: a zero-asset manifest is valid and S4 skips it (`{skipped: 'no image assets'}`) after the registry is representable; the drill row must then be `converted`.
- [x] Proof: the `FORMATS` set assertion and the md-manifest acceptance are in Phase 2 tests.

Exit Criteria:

- [x] The root cause is stated with the failing job id and code.
- [x] The chosen fix and the rejected alternative are recorded.

## Phase 2 — Fix and regression tests

Targets: `tools/ingest-pipeline/src/core/office-manifest.mjs`, `tools/ingest-pipeline/tests/office-manifest.test.mjs`, `tools/ingest-pipeline/tests/asset-registry.test.mjs`, `tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`
Skill: none

- [x] Fix: add `md` to `FORMATS` and update its comment in `office-manifest.mjs`.
- [x] Add: `assert.deepEqual([...FORMATS].sort(), SOURCE_FORMATS.filter((f) => f !== 'pdf' && f !== 'html').sort())` in `office-manifest.test.mjs` (line 76 updated, `SOURCE_FORMATS` imported from `source-adapter.mjs`), so the set cannot silently drift.
- [x] Add: an md identity workdir's manifest passes `assertManifestRepresentable` and `registryFromManifest`, and S4 returns the zero-asset skip.
- [x] Proof: the new tests are run **before** the fix and their failure is recorded in `## Verification`, then `node --test tools/ingest-pipeline/tests/office-manifest.test.mjs tools/ingest-pipeline/tests/asset-registry.test.mjs tools/ingest-pipeline/tests/stages-nonpdf.test.mjs` exit 0 after it.

Exit Criteria:

- [x] The regression test fails on the pre-fix code.
- [x] No existing exact-set test breaks.

## Phase 3 — WI24 md row and owner doc

Targets: `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: run the drill subset `MULTI_FORMAT_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs --rows 'md/*' --report /tmp/wi25/wi25-md.json` (a private evidence dir, not WI24's) and record the row as `converted`.
- [x] Add: record the `drill` key's pass (the fast `multi-format-drill.test.mjs` drills `md/custom-dsl`) and the gated subset's exit code plus report path in `## Verification`.
- [x] Add: the coordinator action that resumes WI24 - remove its `hold` and set `status: active` - is named here and performed after this plan's closure.
- [x] Add: owner doc note that md is a representable manifest format and that zero-asset manifests skip S4.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `md-test` exit 0 (the bound three-file command); `drill` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The WI24 md row is recorded as converted.
- [x] The WI24 hold reason is resolved and the coordinator's resume action is recorded (the plan itself is not edited here).

## Execution
- Executor: executor-wi25

## Draft Review Record
- dispatch review #review-run20261223-wi25-1-6a3c9e58 to reviewer-wi25
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi25-1-6a3c9e58
- dispatch review #review-run20261223-wi25-2-0e7f4a13 to reviewer-wi25
- 2026-12-23：iteration 2，共识 pass #review-run20261223-wi25-2-0e7f4a13

## Verification

- pre-fix md-test (before the `FORMATS` fix; same bound command): exit=1 - 63 tests / 60 pass / 3 fail / 0 skipped. The three failures are the new regressions: `office-manifest.test.mjs` closed-set assertion (`md` missing from `FORMATS`), `asset-registry.test.mjs` md identity manifest (`OfficeConvertError: asset set is not representable: format`), `stages-nonpdf.test.mjs` S4 md identity (`AssetRegistryError manifest-invalid` from `registryFromManifest`, the same code as the WI24 job failure).
- pass md-test wi25-md-20261223-1 exit=0 payload=8cd8610ad23b9f2091596b159e2b983a7a127c66b6bf083870b89e0e18586fd3
- md-test after the fix: 63 tests / 63 pass / 0 fail / 0 skipped (`node --test tools/ingest-pipeline/tests/office-manifest.test.mjs tools/ingest-pipeline/tests/asset-registry.test.mjs tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`).
- drill subset: `MULTI_FORMAT_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs --rows 'md/*' --report /tmp/wi25/wi25-md.json` exit=0 - `md/custom-dsl` recorded `converted` (http 202, outline entries 16, assets 0, summary 1134 chars, converter identity 1); report `/tmp/wi25/wi25-md.json`, evidence `/tmp/wi25/wi24-evidence/md-custom-dsl.json`.
- pass drill wi25-drill-20261223-1 exit=0 payload=8cd8610ad23b9f2091596b159e2b983a7a127c66b6bf083870b89e0e18586fd3
- drill key detail: `node --test tools/pdf-pipeline/tests/acceptance/multi-format-drill.test.mjs` - 3 tests / 3 pass / 0 fail (the fast subset drills `md/custom-dsl`, `doc/47304` and the html refusal).
- pass package-test wi25-pkg-20261223-1 exit=0 payload=8cd8610ad23b9f2091596b159e2b983a7a127c66b6bf083870b89e0e18586fd3
- package-test detail: `pnpm -C tools/ingest-pipeline test` - 691 tests / 673 pass / 0 fail / 18 skipped.
- pass docs wi25-docs-20261223-1 exit=0 payload=8cd8610ad23b9f2091596b159e2b983a7a127c66b6bf083870b89e0e18586fd3
- payload 8cd8610ad23b9f2091596b159e2b983a7a127c66b6bf083870b89e0e18586fd3 base=50365d49da7e382bf687aea5d1f630fc7256f2dc paths=["docs/plans/multi-format-document-pipeline/2026-12-23-1730-wi25-md-manifest-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/src/core/office-manifest.mjs","tools/ingest-pipeline/tests/asset-registry.test.mjs","tools/ingest-pipeline/tests/office-manifest.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf.test.mjs"]
- owner doc: `docs/architecture/ingest-pipeline.md` §Source Adapter states that `md` is a representable manifest format and that a zero-asset manifest is accepted and skips S4 with `no image assets`.
- coordinator resume action (recorded here, not performed by the executor): in `docs/plans/multi-format-document-pipeline/2026-12-23-1640-wi24-final-acceptance-plan.md`, remove the `hold` line and set `status: active`, then re-run the WI24 drill; this plan does not edit WI24.

## Closure
- dispatch audit #audit-run20261223-wi25-1-2b7e0f94 to auditor-wi25
- accepted #audit-run20261223-wi25-1-2b7e0f94: 3 phases landed on one md identity manifest surface with every checkbox and Exit Criterion met; independently replayed the pre-fix tree in a temp copy and reproduced the recorded 63 tests / 60 pass / 3 fail signature (FORMATS exact-set assertion, `OfficeConvertError: asset set is not representable: format` for the md identity manifest, S4 `AssetRegistryError manifest-invalid`) and the post-fix 63/63, fast drill 3/3, package 691/673/0/18 and docs exit 0; the gated md row independently re-ran to `md/custom-dsl` converted (exit 0, http 202, outline 16, assets 0, summary 1134 chars, converter identity 1), matching `/tmp/wi25/wi25-md.json`; `FORMATS` contains `md` with the identity-path comment, `MANIFEST_VERSION` is 1, `OFFICE_MEDIA_PREFIXES` is unchanged, the new assertion equals `SOURCE_FORMATS` minus pdf/html, and S4 returns `{skipped: 'no image assets'}` after `registryFromManifest`; owner doc §Source Adapter matches the code; WI24 stays held (`status: held`, hold line intact) with only the coordinator resume action recorded; roadmap WI25 is unticked, no commit was made, and the shared daily log entry is declared excluded from the payload; `executor-wi25` and the iteration-2 draft pass are recorded, and the no-bug-note/no-lesson decision is recorded and defensible (defect fixed in-plan with an exact-set regression test). ownership=whole-files payload=8cd8610ad23b9f2091596b159e2b983a7a127c66b6bf083870b89e0e18586fd3

## Deferred But Adjudicated

### Empty-outline predicate adjudication

- Classification: `watch-only residual`
- Why Not Blocking Closure: the WI24 executor recorded that `doc/47304`'s golden outline is empty, so the literal non-empty predicate cannot coexist with golden equality; this plan fixes the md defect only and WI24 resumes with that adjudication in its report.
- Successor Required: `no` (reopening trigger: a non-empty outline is required for every converted format)
