---
status: active
mission: multi-format-document-pipeline
work-item: M3-WI19
verify: [query-test, typecheck, docs]
---

# multi-format-wi19-retrieval Retrieval index handoff and query validation

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M3-WI19; retrieval authority `docs/architecture/knowledge-query.md`; summaries `docs/plans/multi-format-document-pipeline/2026-12-23-1150-wi18-summaries-plan.md`.
> Related: WI20 owns acceptance; WI21 the corpus regression.

## Current Baseline

- WI18 is delivered (`b43555b`): a non-PDF workdir reaches S5 with `summary.md`, `document.yaml`, chapter sidecars (null pages) and the intelligence profile recorded.
- The query walker gates documents on `isS5Done` and the chunker already tolerates `sidecar.source?.pages ?? null` (`chunk.ts:109`); the stored chunk row carries doc/class/pages/breadcrumb metadata (the `ChunkInput` object itself carries none of them).
- No Office workdir has ever been indexed; there is no fixture that builds one, no query set with expected Office evidence, and no rebuild-identity proof.
- `source-format` (in `state.yaml`) and the asset manifest are not projected into chunk metadata, so Office evidence is not distinguishable from a PDF's.

## Goals

- A small synthetic Office workdir fixture (S5 done) written by a test helper with placeholder artifacts, reusable by the query tests.
- A `chunkDoc` option carries `sourceFormat` (default `pdf`) and `assetCount`, persisted as Office-only keyword tokens, and an Office query returns its chapter text as evidence.
- A rebuild drill: index, query, delete the disposable index, re-index, and get an identical chunk-row projection, proving the analyzed workdir is the sole source of truth.

## Non-Goals

- Ranking or embedding-quality tuning for Office content.
- Acceptance/claims mode (WI20).
- Changing the walker's S5 gate or the PDF chunk shape.
- Service or packaging changes (WI10/WI11).
- Wiki or graph surfaces.

## Task Route

- Type: `verification or audit work` with a small metadata addition.
- Owner Docs: `docs/architecture/knowledge-query.md` (Chunking, Index Projection).
- Skill Selection Basis: no session skill governs retrieval indexing; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline: SQLite (node:sqlite), a temp corpus and `embedding.adapter: none` (the e2e pattern); when an adapter is exercised, per-test local mocks follow `tests/embed.test.ts` and `tests/rerank-llm.test.ts`; no model endpoint, Java or network.
- Verification command binding for the frontmatter keys:
  - `query-test` = `pnpm -C tools/knowledge-query test`
  - `typecheck` = `pnpm -C tools/knowledge-query run typecheck`
  - `docs` = `npm run check:docs`
- No data migration; the index stays disposable.

## Phase 1 — Contract

Targets: `tools/knowledge-query/tests/office-workdir.test.ts`, `tools/knowledge-query/src/chunk.ts`, `tools/knowledge-query/index.ts`
Skill: none

- [x] Decision: the Office fixture is a minimal valid workdir at `<root>/analyzed/office-sample`, built by `tools/knowledge-query/tests/helpers/office-workdir.ts` (not a committed binary tree): `state.yaml` (pipeline id `analyzed-pipeline-v1`, S5 done, `source-format: docx`, `target: office-sample`), `conversion/full.md`, `outline.yaml`, two chapters `001-overview.md` (body `The Winget deployment uses a token cache. The cache is cleared every hour.`) and `002-config.md` (body `Set winget.cache.ttl to 3600 seconds. The default token endpoint is https://example.test/token.`) with sidecars `001-overview.yaml`/`002-config.yaml` (`source.pages: null`, title), `assets/manifest.yaml` `assets: [{name: media/a.png}, {name: media/b.png}]`, `document.yaml` and `summary.md` (the latter three plus `conversion/full.md` are placeholders: the query stack never reads them).
- [x] Decision: the Office metadata is persisted as keyword tokens (`source-format=<format>`, `assets=<N>`) in `chunks.keywords` **only for non-PDF sources** (a PDF chunk gets no new tokens, so its shape is literally unchanged). That column is persisted but neither FTS-indexed (`chunks_fts` covers text/title/summary only) nor projected into search hits, so tests observe it by reading and parsing the chunk row's `keywords` through `store.db`; `search()` assertions stay about text and evidence. No new column is added. The tokens are appended to the chapter and text chunks of a non-PDF document only (image-text, claim and wiki chunks keep no Office tokens), and the owner doc states that scope. `sourceFormat` is passed by `index.ts` from `state.source-format` into `chunkDoc` (the option defaults to `pdf`, but the keyword tokens are written only for non-PDF sources); `assetCount` is `manifest.assets.length` (0 with a note when the manifest is missing or malformed).
- [x] Decision: the query set is fixed and listed here with doc `office-sample`: `token cache` -> `{doc: office-sample, chapterFile: 001-overview.md, substring: token cache}`; `3600 seconds` -> `{doc: office-sample, chapterFile: 002-config.md, substring: 3600}` (a dot-free query; the chunk-row assertion separately checks the chapter text contains `winget.cache.ttl`); `token endpoint` -> `{doc: office-sample, chapterFile: 002-config.md, substring: https://example.test/token}`; the negative query `kubernetes operator` returns zero results (the corpus is Office-only). The query surface is `search(store, null, config, {q})` as in `tests/e2e.test.ts` with `embedding.adapter: none` and the `trigram` tokenizer (the value e2e opens the store with); the substring is asserted on the hit's `text_snippet` (`text_snippet.includes(substring)`). Hit/evidence assertions and chunk-row metadata assertions are separate tests. Each positive query returns at least one hit, and rebuild identity compares the stable projection `{doc, chapterFile, kind, ord, pages, keywords, text}` in order (never the SQLite rowid), not just counts. Keyword tokens are appended in the fixed order `source-format` then `assets`, so the raw `keywords` string is deterministic and comparable as-is.
- [x] Proof: the helper and metadata constants are asserted in Phase 2-3 tests.

Exit Criteria:

- [x] The fixture is a valid workdir the walker accepts.
- [x] `tests/golden.test.ts` (`fixtures/golden-legacy.json`) still passes byte-identically.

## Phase 2 — Walker/chunker metadata and tests

Targets: `tools/knowledge-query/src/chunk.ts`, `tools/knowledge-query/index.ts`, `tools/knowledge-query/tests/office-workdir.test.ts`
Skill: none

- [x] Fix: project `sourceFormat` and `assetCount` into chapter and sub-chunks (inherited like the other meta).
- [x] Add: a walker test asserting `walkDocs` accepts the fixture (the S5 gate) and indexing yields the expected chunk kinds, chapter count, null pages and the keyword tokens.
- [x] Fix: `index.ts` passes `sourceFormat` from `state.source-format` into `chunkDoc` (the state is already read there; only the option is missing).
- [x] Proof: `pnpm -C tools/knowledge-query test` exit 0.

Exit Criteria:

- [x] Office chunks are indexed with their format and asset count.
- [x] The real golden `tests/golden.test.ts` (`fixtures/golden-legacy.json`) still passes byte-identically.

## Phase 3 — Index/query/rebuild drill

Targets: `tools/knowledge-query/tests/office-workdir.test.ts`
Skill: none

- [x] Add: index the fixture with `indexMain` (which walks via `walkDocs`; the direct `walkDocs` acceptance assertion stays in Phase 2), run the three queries on that index, assert the exact expected `{doc, chapterFile, substring}` on `text_snippet`, and assert every evidence file path exists; capture the full chunk-row projection as the rebuild baseline. The test config is written out and shared by both runs: `{corpus: <root>, index: {root: <root>/index-data, 'fts-tokenizer': trigram}, embedding: {adapter: none}}`. Then **close the store**, delete `<root>/index-data`, run the `--target/--corpus` handoff from the repo root (cwd pinned; absolute script path) as `node tools/knowledge-query/index.ts --target office-sample --corpus <root> --root <root> --config <root>/config.yaml --json` and assert `docsIndexed: 1` and `freshnessScope: target`. Finally delete `<root>/index-data` again and re-index with `indexMain`; the rebuild compares against the pre-handoff baseline.
- [x] Add: after the final re-index, assert the positive projection is non-empty and the full projection is identical field by field.
- [x] Add: the negative query runs against the final rebuilt index and returns exactly zero results.
- [x] Proof: `pnpm -C tools/knowledge-query test` exit 0.

Exit Criteria:

- [x] A rebuild reproduces the compared chunk-row projection exactly.
- [x] Evidence paths resolve to real files.

## Phase 4 — Owner doc and final verification

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: owner doc Chunking/Index Projection update with the Office metadata and the rebuild proof.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `pnpm -C tools/knowledge-query test` exit 0; `pnpm -C tools/knowledge-query run typecheck` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The owner doc records the Office chunk metadata and the disposable-index evidence.
- [x] No owner-doc or log update is silent.

## Execution
- Executor: executor-wi19

## Draft Review Record
- dispatch review #review-run20261223-wi19-1-1e6f0b87 to reviewer-wi19
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi19-1-1e6f0b87
- dispatch review #review-run20261223-wi19-2-7a3d9e51 to reviewer-wi19
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi19-2-7a3d9e51
- dispatch review #review-run20261223-wi19-3-4b8c0f26 to reviewer-wi19
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi19-3-4b8c0f26
- dispatch review #review-run20261223-wi19-4-e9a1d754 to reviewer-wi19
- 2026-12-23：iteration 4，共识 reject #review-run20261223-wi19-4-e9a1d754
- dispatch review #review-run20261223-wi19-5-2c6b9f07 to reviewer-wi19
- 2026-12-23：iteration 5，共识 reject #review-run20261223-wi19-5-2c6b9f07
- dispatch review #review-run20261223-wi19-6-8d0a5e31 to reviewer-wi19
- 2026-12-23：iteration 6，共识 pass #review-run20261223-wi19-6-8d0a5e31

## Verification

- pass query-test 131db734-4844-42e8-bf17-22dbd432efd8 exit=0 payload=3662881b8cb3f2d9e7512299512320ced13dc6825e98034d41cfd914866c7a1b
- pass typecheck 131db734-4844-42e8-bf17-22dbd432efd8 exit=0 payload=3662881b8cb3f2d9e7512299512320ced13dc6825e98034d41cfd914866c7a1b
- pass docs 131db734-4844-42e8-bf17-22dbd432efd8 exit=0 payload=3662881b8cb3f2d9e7512299512320ced13dc6825e98034d41cfd914866c7a1b
- payload 3662881b8cb3f2d9e7512299512320ced13dc6825e98034d41cfd914866c7a1b base=b43555b0cfbe7bddfa08ffd25050a74e8bfc1234 paths=["docs/plans/multi-format-document-pipeline/2026-12-23-1210-wi19-retrieval-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/knowledge-query/index.ts","tools/knowledge-query/src/chunk.ts","tools/knowledge-query/tests/helpers/office-workdir.ts","tools/knowledge-query/tests/office-workdir.test.ts"]
- evidence query-test: `pnpm -C tools/knowledge-query test` -> 781 tests, 770 pass, 0 fail, 11 skipped (baseline 778 grew by the 3 Office tests; the skips are pre-existing gates). `tests/golden.test.ts` 2/2 pass, so the legacy contract stayed byte-identical.
- evidence Office metadata (Phase 2): `walkDocs` yields exactly `analyzed/office-sample` with `source-format: docx` and S5 done; indexing yields 2 `text` chunks (one per chapter), stored `pages` `[]` for both null-page sidecars, and keywords exactly `["source-format=docx","assets=2"]`. Calling `chunkDoc` without `sourceFormat` yields no Office tokens (the `pdf` default keeps the PDF shape).
- evidence Office queries (Phase 3): on the indexed fixture, `token cache` -> `001-overview.md` snippet contains `token cache`; `3600 seconds` -> `002-config.md` snippet contains `3600`; `token endpoint` -> `002-config.md` snippet contains `https://example.test/token`; `kubernetes operator` -> 0 results. Every `source.chapter_file` resolves to a real file under `split/chapters/`.
- evidence rebuild (Phase 3): 2-chunk baseline captured from `{doc, chapterFile, kind, ord, pages, keywords, text}`; after deleting `index-data` the handoff `node tools/knowledge-query/index.ts --target office-sample --corpus <root> --root <root> --config <root>/config.yaml --json` (cwd = repo root, absolute script path) returned `docsIndexed: 1`, `freshnessScope: target`, `indexComplete: true`; after deleting again and re-indexing, the full projection is deep-equal field by field (2 chunks, non-empty) and the negative query on the final index returns 0 results.
- evidence typecheck: `pnpm -C tools/knowledge-query run typecheck` -> `tsc --noEmit`, exit 0.
- evidence docs: `npm run check:docs` -> doc references (90 active docs), timeliness (76 docs, no configured syntax-pattern findings) and the non-blocking garbled heuristic; exit 0.

## Closure
- dispatch audit #audit-run20261223-wi19-1-7d2e5a09 to auditor-wi19
- accepted #audit-run20261223-wi19-1-7d2e5a09: Office text chunks carry `source-format=docx` + `assets=2` (PDF shape unchanged, golden 2/2), the fixed query set returns the expected chapter snippets with real evidence paths and the negative query 0, and a twice-deleted index rebuilds (handoff `docsIndexed: 1`, `freshnessScope: target`) to a field-identical projection; suite 781/770/0, typecheck and check:docs exit 0. ownership=whole-files payload=3662881b8cb3f2d9e7512299512320ced13dc6825e98034d41cfd914866c7a1b

## Deferred But Adjudicated

### Office ranking quality

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: this plan proves indexing, evidence and rebuild identity; whether Office chunks rank well needs a labelled query set and belongs to a later retrieval evaluation.
- Successor Required: `no` (reopening trigger: an Office retrieval benchmark exists)
