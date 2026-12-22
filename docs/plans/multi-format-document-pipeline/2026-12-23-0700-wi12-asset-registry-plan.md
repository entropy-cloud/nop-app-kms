---
status: active
mission: multi-format-document-pipeline
work-item: M2-WI12
verify: [registry-test, package-test, docs]
---

# multi-format-wi12-asset-registry Asset registry normalization across formats

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M2-WI12; asset manifests `docs/plans/multi-format-document-pipeline/2026-12-23-0030-wi4-ooxml-assets-plan.md` and `2026-12-23-0115-wi5-legacy-odf-conversion-plan.md`; image stage authority `docs/architecture/ingest-pipeline.md`.
> Related: WI13 consumes the registry for triage; the PDF MinerU registry is the other producer.

## Current Baseline

- WI4/WI5 produce `assets/manifest.yaml` with `{name, path, origin, bytes, sha256, status, refs, role?}` per extracted asset for OOXML and ODF/legacy sources.
- S2 writes `images/image-registry.yaml` with `{doc, source-sha256 (12 hex), source-pdf (absolute input), generated-at, tool-version, images: [{seq, file: 'mineru-locator::…', page, verification}], discarded, stats}`.
- S4 reads each entry's `file` and `page`, keeps the locator `file` unchanged, writes `asset-ref` (the exported `images/assets/img-NNN.png`), `classification`, `action` and `converted`, and overwrites `stats` with its own counters (`s4-images.mjs:269` and around `:334`). `tools/knowledge-query/src/chunk.ts:498` reads `asset-ref`.
- The two registries have different shapes, no shared asset id, no content dedupe and no proof that every markdown reference resolves.

## Goals

- One `images/image-registry.yaml` schema for both producers that keeps every field S4 and the query actually read or write.
- Stable asset identity: MinerU entries keep a locator-derived id across export while content sha256 is recorded separately; manifest assets use a content-addressed id.
- One `resolveRef` used by validation and S4, sha256/bytes verification, dedupe with aliases, and a no-dangling-reference proof.
- An idempotent merge that preserves prior `verification`, `classification` and `action` by asset id, and S4 disposition counters that coexist with the unified stats.

## Non-Goals

- Vision triage, dispositions or Mermaid (WI13+).
- Changing MinerU crop export or its locator semantics.
- Service intake, packaging or publication (WI10/WI11).
- New image formats or extraction sources (WI4/WI5 own them).
- Adding npm dependencies.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages, Workdir Layout).
- Skill Selection Basis: no session skill governs registry normalization; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline suite over the committed corpus fixtures and a committed small S2 registry sample; no Java, nop-cli, model endpoint or network.
- OOXML fixture rows are gated by `OFFICE_REAL_STACK=1` and are labelled scoped when skipped.
- Verification command binding for the frontmatter keys:
  - `registry-test` = `node --test tools/ingest-pipeline/tests/asset-registry.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No data migration: the registry is regenerable from the manifest/locator registry.

## Phase 1 — Registry contract

Targets: `tools/ingest-pipeline/src/core/asset-registry.mjs`
Skill: none

- [x] Decision: the consumer inventory is recorded in the owner doc: S4 reads `file`/`page` and writes `seq`, `asset-ref`, `classification`, `action`, `converted`, `discarded`; the query reads `asset-ref`; nothing reads `source-pdf` or `generated-at`.
- [x] Decision: the registry is `{doc, source (basename), source-format, source-sha256 (12 hex), source-sha256-full (64 hex), tool-version, images, discarded, stats}` and each image is `{assetId, shortId, file, aliases, origin, bytes, sha256, format, role, page, refs, seq, asset-ref, classification, action, converted, verification}` with types/defaults pinned in the module constants. `generated-at` and `source-pdf` are removed (S2 and its tests are updated; no consumer reads them).
- [x] Decision: `assetId` is the full hash - `asset-<sha256>` for content assets and `asset-loc-<sha256(normalizedLocator)>` for MinerU entries - locator-derived **forever**, including after export, so merge can carry `verification`/`classification`/`action`. `shortId` is its first 12 hex for display only; when two entries share a `shortId`, the entries sorted by `assetId` get `-1`, `-2`, … suffixes on the display value only. Identity never depends on the entry set, so a later collision cannot re-key an existing asset.
- [x] Decision: `resolveRef(ref, registry)` normalizes `doc:...` and `mineru-locator::doc:...`, then matches `file`, `asset-ref` or `aliases`; validation and S4 both use it. Dedupe keeps the first sorted name as `file` and lists the others in `aliases`, so an alias ref still resolves.
- [x] Decision: `stats` is `{total, by-format, deduped, dangling, missing, disposition}` where `total` counts unique entries, `deduped` is the number of source assets merged away, `disposition` keeps S4's existing keys exactly (`converted`, `textified`, `kept`, `removed`, `unclassified`, `unsupported`, `byClass`, `discarded`); the base counters are owned by the registry, the disposition block by S4 (it never replaces the base). Top-level `discarded` entries are `{assetId, seq, file, classification}` written by S4 and deduped by `assetId`.
- [x] Decision: the closed error vocabulary is `registry-invalid`, `asset-missing`, `dangling-reference`, `hash-mismatch`, `manifest-invalid`; each carries `{code, message, detail?}` with no absolute path.
- [x] Proof: the contract constants are asserted by the Phase 2-5 tests.

Exit Criteria:

- [x] Every field has a type, a default, a producer and a consumer (or is recorded as unused).
- [x] The existing S4 and query field accesses are covered by the schema.
- [x] Doc/log disposition: Phases 1-4 make no owner-doc or log update; both land in Phase 5.

## Phase 2 — Manifest normalization and validation

Targets: `tools/ingest-pipeline/src/core/asset-registry.mjs`, `tools/ingest-pipeline/tests/asset-registry.test.mjs`
Skill: none

- [x] Add: `registryFromManifest({ workdir, manifest })` building entries with `origin`, `bytes`, `sha256`, `format`, `role` (from `defaultRole` in `office-manifest.mjs`), `refs` from the markdown scan, dedupe by sha256, and per-file verification.
- [x] Add: `validateRegistry(registry, { workdir, fullMd })` returning `{stats, problems}` with a pinned problem→code mapping; `workdir` is the explicit root for the workdir-relative entry paths (never inferred from `fullMd`), and it never throws on a count. The ref grammar recognizes `media/<name>`, `doc:...`, `mineru-locator::doc:...` and `images/assets/<name>` with the same code-fence policy as `scanImageRefs`, and each form has a test.
- [x] Add: tests for the OOXML and ODF fixtures, duplicate content under two names (one entry + aliases, alias ref resolves), a missing file, a hash mismatch through the `{workdir, fullMd}` signature, a dangling ref and an empty asset set (no entries, stats zero).
- [x] Proof: `node --test tools/ingest-pipeline/tests/asset-registry.test.mjs` exit 0.

Exit Criteria:

- [x] A duplicate is one entry with sorted aliases.
- [x] A dangling ref and a missing file are both detected with their codes.

## Phase 3 — MinerU normalization and S2 producer

Targets: `tools/ingest-pipeline/src/core/asset-registry.mjs`, `tools/ingest-pipeline/src/core/stages/s2-convert.mjs`, `tools/ingest-pipeline/tests/asset-registry.test.mjs`, `tools/ingest-pipeline/tests/stages-s2.test.mjs`, `tools/ingest-pipeline/tests/fixtures/s2-image-registry.yaml`
Skill: none

- [x] Add: `registryFromMineru({ workdir, registry, source: {name, sha256Full}, sourceFormat })` mapping each locator entry to a locator-derived `assetId`, `origin` = the normalized locator, `page`, `format` = the locator's extension or `unknown`, `refs: 0` (no markdown input here; S4's scan fills it; the union applies only to duplicate locator entries), preserving `verification`, and deduping repeated locators (keep the minimum `seq`, union refs).
- [x] Fix: S2 writes the unified registry through `registryFromMineru` and passes `source`/`sourceFormat` explicitly from `ctx.input`/`pdfBytes` (no `generated-at`/`source-pdf`); `sourceFormat` is pinned to `'pdf'` for this path (`ctx.sourceFormat` is null there), its existing tests are updated for the new shape and the committed sample asserts `source`, `source-format: pdf` and `source-sha256-full`.
- [x] Add: a committed small S2 registry sample fixture and a test that normalizes it, plus a test that `resolveRef('doc:imgs/page:1/fig.png')` resolves to the `mineru-locator::doc:imgs/page:1/fig.png` entry.
- [x] Proof: `node --test tools/ingest-pipeline/tests/asset-registry.test.mjs tools/ingest-pipeline/tests/stages-s2.test.mjs` exit 0.

Exit Criteria:

- [x] S2 is a real producer of the unified registry.
- [x] A MinerU ref resolves through `resolveRef`.

## Phase 4 — Merge and S4 consumer

Targets: `tools/ingest-pipeline/src/core/asset-registry.mjs`, `tools/ingest-pipeline/src/core/stages/s4-images.mjs`, `tools/ingest-pipeline/tests/asset-registry.test.mjs`, `tools/ingest-pipeline/tests/stages-s4.test.mjs`, `tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`, `tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs`
Skill: none

- [x] Add: `mergeRegistry(existing, incoming)` keyed by `assetId`: incoming structural fields win, except that `seq` and `asset-ref` are always preserved and `verification`, `classification`, `action` and `refs` are preserved unless the incoming entry carries a new classification (a preserved `refs` is re-scanned after merge). Aliases are unioned and sorted; top-level `discarded` is unioned and deduped by `assetId`; `stats` base counters stay registry-owned while `stats.disposition` is S4-owned; images are ordered by `assetId`; the result is deterministic.
- [x] Fix: S4's path is pinned for both branches: read the existing registry (if any) → normalize (a legacy entry without `assetId` is assigned one on read, keeping `seq`/`asset-ref`) → build from the manifest when absent (non-PDF) → `mergeRegistry` → write. It resolves refs through `resolveRef`, keeps writing `asset-ref`/`classification`/`action`/`converted`, and writes the full disposition block under `stats.disposition` without replacing the base stats.
- [x] Add: tests for a locator registry, a merge that preserves a prior vision verdict, an idempotent second merge (byte-identical), a second S4 run preserving prior classification with an unchanged `seq`, an asset exported from locator to file keeping its id and verification, the exact-equality disposition assertion updated in the nonpdf suites, and the S4 disposition stats. `stats.disposition.discarded` is documented as a count while top-level `discarded` is an array.
- [x] Proof: `node --test tools/ingest-pipeline/tests/asset-registry.test.mjs tools/ingest-pipeline/tests/stages-s4.test.mjs` exit 0.

Exit Criteria:

- [x] Merging twice equals merging once.
- [x] A vision verdict survives a re-export.
- [x] S4's disposition counters coexist with the base stats.

## Phase 5 — Corpus non-vacuity, owner doc and final verification

Targets: `tools/ingest-pipeline/tests/asset-registry-corpus.test.mjs`, `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: a per-format capability table with expected media counts and code evidence: OOXML formats prove extraction with a crafted ZIP + fake engine (pptx/crop-to-0 exactly 1), ODF proves crafted `Pictures/`, RTF is asserted at its actual extracted count (0 today, since officeparser exposes no embedded RTF media), and doc/xls/ppt are recorded as no-media-by-design with the library's code path as evidence. For every committed corpus fixture, build the canonical conversion (OOXML rows `OFFICE_REAL_STACK=1`), normalize, assert **non-vacuity** first (entry count equals the manifest asset count, 0 only when the manifest has none), then `dangling == 0` and `missing == 0`. Skipped or refused rows are listed explicitly with the scoped label.
- [x] Add: a post-S4 markdown assertion - after running S4 with fake providers on one fixture, every surviving ref resolves, no `asset-ref` of a removed asset survives in the markdown, and `discarded` equals the removed entries. S4's tests use the committed S2 registry sample so producer and consumer share one fixture.
- [x] Add: owner doc Workdir Layout/Stages update with the unified schema, the id scheme, `resolveRef`, dedupe, merge and the stats split.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/asset-registry.test.mjs tools/ingest-pipeline/tests/asset-registry-corpus.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] An implementation emitting no entries fails the non-vacuity assertion.
- [x] Every committed format has a recorded row (or an explicit scoped skip).
- [x] The owner doc is the schema authority for S4 and later image work.

## Execution
- Executor: executor-wi12

## Draft Review Record
- dispatch review #review-run20261223-wi12-1-4a9d2f70 to reviewer-wi12
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi12-1-4a9d2f70
- dispatch review #review-run20261223-wi12-2-b7e3c095 to reviewer-wi12
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi12-2-b7e3c095
- dispatch review #review-run20261223-wi12-3-e1f7a304 to reviewer-wi12
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi12-3-e1f7a304
- dispatch review #review-run20261223-wi12-4-7c0b9e12 to reviewer-wi12
- 2026-12-23：iteration 4，共识 pass #review-run20261223-wi12-4-7c0b9e12

## Verification

- pass registry-test 7c3f9a52-1e4b-4d6a-9f08-2b5c8e1d4a70 exit=0 payload=dcd65864c643772c528f095dd92d77aefe82d2e864853f280181b18e33c12e97
- pass package-test 7c3f9a52-1e4b-4d6a-9f08-2b5c8e1d4a70 exit=0 payload=dcd65864c643772c528f095dd92d77aefe82d2e864853f280181b18e33c12e97
- pass docs 7c3f9a52-1e4b-4d6a-9f08-2b5c8e1d4a70 exit=0 payload=dcd65864c643772c528f095dd92d77aefe82d2e864853f280181b18e33c12e97
- payload dcd65864c643772c528f095dd92d77aefe82d2e864853f280181b18e33c12e97 base=c9359c165495249ad5794083b0b3771810bd11b6 paths=["docs/plans/multi-format-document-pipeline/2026-12-23-0700-wi12-asset-registry-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/src/core/asset-registry.mjs","tools/ingest-pipeline/src/core/stages/s2-convert.mjs","tools/ingest-pipeline/src/core/stages/s4-images.mjs","tools/ingest-pipeline/tests/asset-registry-corpus.test.mjs","tools/ingest-pipeline/tests/asset-registry.test.mjs","tools/ingest-pipeline/tests/fixtures/s2-image-registry.yaml","tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf.test.mjs","tools/ingest-pipeline/tests/stages-s2.test.mjs","tools/ingest-pipeline/tests/stages-s4.test.mjs"]
- evidence registry-test: `node --test tools/ingest-pipeline/tests/asset-registry.test.mjs` -> 23 tests, 23 pass, 0 fail, 0 skipped.
- evidence registry-test scoped: `node --test tools/ingest-pipeline/tests/asset-registry.test.mjs tools/ingest-pipeline/tests/asset-registry-corpus.test.mjs` -> 41 tests, 38 pass, 0 fail, 3 skipped (the three OOXML corpus rows are scoped to `OFFICE_REAL_STACK=1`; OOXML extraction is still proven offline with a crafted ZIP + fake engine).
- evidence package-test: `pnpm -C tools/ingest-pipeline test` -> 415 tests, 404 pass, 0 fail, 11 skipped (the pre-existing corpus/real-stack gates plus the 3 scoped OOXML corpus rows). Baseline before this plan: 373 tests / 365 pass / 8 skipped / 0 fail.
- evidence docs: `npm run check:docs` -> doc references (90 active docs), timeliness (76 docs, no syntax-pattern findings) and the non-blocking garbled scan ran; exit 0.
- evidence Phase 3 proof: `node --test tools/ingest-pipeline/tests/asset-registry.test.mjs tools/ingest-pipeline/tests/stages-s2.test.mjs` -> 27 tests, 27 pass, 0 fail.
- evidence Phase 4 proof: `node --test tools/ingest-pipeline/tests/asset-registry.test.mjs tools/ingest-pipeline/tests/stages-s4.test.mjs` -> 26 tests, 26 pass, 0 fail.
- evidence capability table: committed fixtures normalize non-vacuously (entry count equals the manifest asset count; today doc/xls/ppt/odt/ods/odp/rtf fixtures carry 0 media, pptx/crop-to-0 exactly 1); ODF `Pictures/` (odt/ods/odp) and OOXML media parts (docx/pptx/xlsx) are separately proven with crafted ZIPs; the OOXML corpus rows stay scoped without `OFFICE_REAL_STACK=1`.
- evidence capability table (real stack, this machine has nop-cli 2.0 + Java 26): `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/asset-registry-corpus.test.mjs` -> 18 tests, 18 pass, 0 fail, 0 skipped; OOXML rows docx/requirements 0 entries, pptx/crop-to-0 1 entry, xlsx/nop-file-orm 0 entries, each with dangling 0 and missing 0.

## Closure
- dispatch audit #audit-run20261223-wi12-1-0f6e4b29 to auditor-wi12
- accepted #audit-run20261223-wi12-1-0f6e4b29: 5 phases landed on one registry surface with every checkbox and Exit Criterion met; independently reproduced registry-test 23/23, corpus 18/18 with `OFFICE_REAL_STACK=1` (0 skipped), package-test 415 tests / 404 pass / 0 fail / 11 skipped, `npm run check:docs` exit 0; S2 is a real producer (`source`, `source-format: pdf`, no `generated-at`/`source-pdf`) and both S4 branches read→normalize→build→merge→write while keeping seq/asset-ref and not replacing base stats; 6 non-blocking findings (merge drops `converted`, seq collision after merge, one untested normalize path, doc wording, test non-vacuity, dead import). ownership=whole-files payload=dcd65864c643772c528f095dd92d77aefe82d2e864853f280181b18e33c12e97

## Deferred But Adjudicated

### Semantic role classification

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: this plan carries the `role` field with its extension default (`defaultRole` in `office-manifest.mjs`); WI13 owns the vision classification and the wider role set.
- Successor Required: `yes` (WI13)
