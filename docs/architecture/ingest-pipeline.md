# Ingest Pipeline

Owner doc for `tools/ingest-pipeline/`: the production layer that turns one PDF into one structured knowledge workdir.

## CLI Contract

```
node tools/ingest-pipeline/cli.mjs --input <source> --output <dir> [--config my.yaml] [--resume] [--until S3]
```

`--input` is one source document: `pdf`, `docx`, `pptx`, `xlsx`, `doc`, `xls`, `ppt`, `odt`, `ods`, `odp`, `rtf` or `md`; `html` is recognized and refused. An extension-less or unknown-extension path is sniffed for the `%PDF-` magic and runs as a PDF when it matches. The workdir is `<output>/<stem>/`, where the stem strips any recognized extension case-insensitively.

Exit codes: `0` complete (or `--until` reached) · `2` halt — agent arbitration required · `3` stage or source failed.
A halt (exit 2) is a designed stop, not an error: the run parks the decision, records it under `decisions/` + `workitems/`, and waits for an external agent or human to resolve it.

A non-PDF source runs through S6 acceptance: the effective `--until` is `S6-acceptance` even when the argument or `run.until` names a later stage, and the cap is logged. An explicit earlier `--until` is honored; under the cap S7 stays pending, never skipped.

## Source Adapter

`tools/ingest-pipeline/src/core/source-adapter.mjs` is the single dispatch point (`prepareSource`). Its contract constants are `SOURCE_FORMATS` (every recognized extension), `DISPATCH` and `SOURCE_STAGE_PLAN`.

| Source format | Dispatch |
| --- | --- |
| `pdf` | explicit no-op: the existing S0-S2 MinerU path runs unchanged |
| `docx`, `pptx`, `xlsx` | `convertOffice` (Office engine adapter) |
| `doc`, `xls`, `ppt`, `odt`, `ods`, `odp`, `rtf` | `convertLegacy` (worker-isolated JS parsers) |
| `md` | identity text: the input bytes are the primary text |
| `html` | refused `unsupported-format` (no vetted HTML-to-markdown converter) |

For a PDF input the adapter writes nothing: it returns before touching state or artifacts, so the existing S0-S2 MinerU path runs unchanged. Every other format converts into the same canonical workdir (§Canonical Conversion Workdir) and then pins the stage plan in one `state.yaml` write: only `S0-structure-source: done` (the outline comes from the converted headings and every canonical artifact is in place). S1 and S2 stay for the orchestrator: S1 classifies samples of the converted markdown, S2 is a no-op that records done, and `state.yaml` gains a top-level `source-format` only on this branch. The adapter never fabricates a `classify.yaml`.

The `md` identity writes `<workdir>/conversion/full.md` (the input bytes), `outline.yaml`, `<workdir>/conversion/meta.yaml` and `<workdir>/assets/manifest.yaml` with converter `{engine: identity, version: "1", argvTemplate: []}` and a zero summary; it creates no `media/`. `md` is a representable manifest format in the version-1 schema (`FORMATS` in `office-manifest.mjs`), so the zero-asset manifest is accepted by the asset registry and S4 skips the workdir with reason `no image assets`. Any image reference the fence-aware scanner reports (a resolved `media/<name>` or an unsupported form such as a bare image reference, an `<img>` tag or a reference definition) is refused `asset-missing`, because the identity cannot extract assets.

Workdir reuse is state-driven, never `--resume`-driven: when `source-format` is set and `S0-structure-source` is already `done`, the adapter re-validates instead of reconverting (every canonical file exists, `outline.yaml` deep-equals `outlineFromMarkdown(full.md, {target: meta.target, source: meta.source.name})`, each manifest asset matches `media/<name>` by bytes and sha256, `meta.source.sha256` matches the input and `meta.summary` deep-equals `manifest.summary`); any mismatch is `output-invalid` detail `resume-mismatch`. This is what makes a resume after an S1 halt or an `--until S0`/`S1` run legal. When the workdir is not prepared that way and canonical artifacts already exist, it is refused `output-invalid` detail `existing-workdir`. Both exit 3. A conversion or materialization failure leaves the stages untouched and, for materialization, keeps the converter staging (`out.md`, `media/`, manifest) for a retry.

Refusals carry a `SourceAdapterError` code: `unsupported-format` (html, or an unknown extension whose bytes are not a PDF), `output-invalid` (`state-missing`, `existing-workdir`, `resume-mismatch`, or a materialization failure) or the converter's own code (`parse-failed`, `input-invalid`, `asset-missing`, …).

## Workdir Layout

`<output>/<stem>/`: `state.yaml` (sole state authority) · `outline.yaml` · `outline.ai.yaml` (optional AI structure outline) · `classify.yaml` · `analyzed/<doc>/conversion/full.md` · `split/` (`index.md`, `chapters/` markdown + YAML sidecars, and the PDF-only `full-stripped.md`) · `images/` (unified registry + exported assets) · `document.yaml` · `summary.md` · `decisions/` · `workitems/` · `acceptance.yaml`.

`conversion/` is canonical for every format, not only PDF: `full.md` is the primary text, `full.html` an optional HTML artifact, `meta.yaml` the converter provenance; `media/` holds the assets and their `manifest.yaml`, and `outline.yaml` sits at the workdir root with `page-model: none` for a page-less source. `outline.ai.yaml` sits beside it when a flat source's structure was reconstructed, and an unreadable or invalid one is quarantined as `outline.ai.yaml.invalid` (§Flat-Source Structure Reconstruction). See §Canonical Conversion Workdir.

`state.yaml` is the sole state authority for both paths. A non-PDF source adds the top-level `source-format` field and starts with only S0 done; the orchestrator records S1 and S2 (§Source Adapter). A PDF source keeps the original shape.

### Asset Registry

`<workdir>/images/image-registry.yaml` is the one registry both producers write, owned by `tools/ingest-pipeline/src/core/asset-registry.mjs`:

| Producer | Entries |
| --- | --- |
| S2 (PDF) | MinerU locator entries from the per-page reads |
| S4 (non-PDF) | `<workdir>/assets/manifest.yaml` assets joined with the markdown scan |

Top level: `{doc, source, source-format, source-sha256 (12 hex), source-sha256-full (64 hex), tool-version, images, discarded, stats}`. `source-pdf` and `generated-at` are not part of the schema: the source is a basename and no timestamp is recorded.

Each image entry is `{assetId, shortId, file, aliases, origin, bytes, sha256, format, role, page, refs, seq, asset-ref, classification, action, converted, verification}`. `file` is the canonical name (`media/<name>`, `mineru-locator::doc:...` or `images/assets/<name>`), `origin` its provenance (archive entry, `engine:<name>` or normalized locator), `format` the lowercase extension, `role` the extension role from `defaultRole`, `page` the PDF page, and `verification` `{status, confidence, notes}` from the closed status set.

- **Identity.** `assetId` is the full hash: `asset-<sha256>` for extracted content and `asset-loc-<sha256(normalizedLocator)>` for MinerU entries. A MinerU entry keeps its locator identity after S4 exports the crop; the exported bytes are recorded in `sha256`/`bytes` separately. `shortId` is the first 12 hash characters for display only; colliding display values get `-1`, `-2`, ... after sorting by `assetId`, so identity never depends on the entry set.
- **resolveRef.** `resolveRef(ref, registry)` normalizes `doc:...` and `mineru-locator::doc:...` to one form and matches `file`, `asset-ref` or `aliases`. Validation and S4 both use it; nothing matches refs by hand.
- **Dedupe.** Equal content under several names is one entry: the first sorted name stays `file`, the others become sorted `aliases`, so an alias ref still resolves. Repeated locators dedupe to the minimum `seq` with the union of refs. `stats.deduped` counts the source assets merged away.
- **Merge.** `mergeRegistry(existing, incoming)` is keyed by `assetId`. Incoming structural fields win, except `seq` and `asset-ref` are always preserved, and `verification`, `classification`, `action`, `converted`, `refs` survive unless the incoming entry carries a new classification (a preserved `refs` is re-scanned after the merge). Aliases union and sort, top-level `discarded` unions and dedupes by `assetId`, images order by `assetId`, and merging twice equals merging once. S4 runs read -> normalize -> build (non-PDF) -> merge -> write for both branches; a legacy entry without `assetId` gets one on read while `seq`/`asset-ref` are kept.
- **Stats.** Base counters are registry-owned: `total` (unique entries), `by-format`, `deduped`, `dangling`, `missing`. `stats.disposition` is S4-owned and never replaces them: `{converted, textified, kept, removed, review, unclassified, unsupported, byClass, discarded}`. The top-level `discarded` array holds `{assetId, seq, file, classification}`; `stats.disposition.discarded` is its count.
- **Errors.** The closed vocabulary is `registry-invalid`, `asset-missing`, `dangling-reference`, `hash-mismatch`, `manifest-invalid`; each problem is `{id, code, message, detail?}` where `id` is a `PROBLEM_CODES` key and `code` its mapped error code, with workdir-relative paths only. `validateRegistry(registry, {workdir, fullMd})` returns `{stats, problems}` and never throws on a count; `workdir` is the explicit root for entry paths, never inferred from the markdown.

S4 and `tools/knowledge-query/src/chunk.ts` are the consumers: S4 reads `file`/`page` and writes `seq`, `asset-ref`, `classification`, `action`, `converted` and `discarded`; the query reads `asset-ref` and `page`.

## Stages

| Stage | What happens | Executor |
|---|---|---|
| S0 structure-source | PDF outline extraction (pdfjs-dist) + TOC crosscheck; outline-less docs route to TOC-regex / AI outline reconstruction / line chunks (`pipeline.structure.source: auto`); a flat markdown source reconstructs into `outline.ai.yaml` (§Flat-Source Structure Reconstruction) | program (+classifier, +summarizer) |
| S1 classify | doc class A-E via a decision model; low-confidence arbitration by a second model; on divergence a generative tiebreaker votes (2-of-3 majority; three-way split settles at capped confidence + workitem). Encoded rulings (`models.classifier.overrides`) settle known-bias families with provenance. A valid `outline.ai.yaml` supplies the three outline statistics. Only class E and unreachable-AI cases halt | classifier (+arbiter, +tiebreaker) |
| S2 convert | MinerU adapter (CLI mode): per-page read -> `pdf-page-N` anchors; unified asset registry (§Asset Registry) | program |
| S3 split | PDF: strip converter headings, then the split-chapters flow (`--outline`, headingize v2) as a subprocess — byte-identical code path. Markdown-native: the converted headings are authoritative, with no strip and no headingize (§Native Split Mode). Chapter English names are adjudicated at document level (`chapter-names.yaml`, second split pass consumes it) | program +namer |
| S4 images | PDF: crop export; non-PDF: `<workdir>/assets/manifest.yaml` -> vision triage (closed class set, layered disposition, confidence floor, deterministic fallbacks — §S4 Image Triage) -> one expression per asset (Mermaid > ASCII > inline HTML > kept image, §Expression Tree), with the source link always kept / photo kept / logo+decorative removed / untrusted answer reviewed -> native re-split; both branches merge and disposition the unified registry (§Asset Registry) | vision |
| S5 summaries | per-chapter EN summary into sidecars + document summary (PDF first pages / markdown sections) -> `document.yaml` + `summary.md`; `run.intelligence` selects the AI or the extractive profile and a converted source adds its Office metadata (§S5 Summaries And Intelligence Profile) | summarizer (none in mechanical) |
| S6 acceptance | gate: no `acceptance.yaml` -> halt with guidance; accepted -> cross-verdict closes S5+S6; the `source-kind` contract must match the workdir (§S6 Acceptance And Evidence Claims) | classifier |
| S7 extract | disabled by default (structured extraction is a downstream concern) | — |

For a non-PDF source, S0 is satisfied by the outline derived from the converted headings and S2 is a no-op that records done (§Source Adapter). S1 runs like any stage but samples `<workdir>/conversion/full.md` at the 25/50/75% character positions instead of PDF pages, with the same decision model, genre question, confidence floor, arbitration, tiebreak and overrides. S3 then runs in native mode (§Native Split Mode). S4 takes its assets from `<workdir>/assets/manifest.yaml`, triages them, expresses the convert classes through the one expression tree (§Expression Tree), keeps photos, removes logo/decorative references, rewrites every reference workdir-root-relative and re-splits natively; an untrusted answer becomes a review entry instead of a silent guess (§S4 Image Triage). An empty asset list writes an empty registry and marks the stage `skipped` with reason `no image assets`, and S5 still runs. S5 builds its document-summary opening block from the first `first-pages * 3000` characters of `<workdir>/conversion/full.md`, delimited `--- section N ---` at each heading (a heading-less document is one section), instead of loading a PDF. The cap is S6: acceptance runs with the same gate and cross-verdict, with no page anchor (§S6 Acceptance And Evidence Claims).

### S5 Summaries And Intelligence Profile

`run.intelligence` selects S5's summary profile: `full` (the default) keeps the AI summarizer, `mechanical` writes extractive summaries and makes no model call. The set is closed (`INTELLIGENCE_MODES`) and an unknown value is a config error, never a silent fallback; the switch changes S5 only.

- **Mechanical chapter summary.** The first three non-heading sentences of the chapter body, each at most 300 characters and 1200 in total (`extractiveSummary`); the sidecar records `ai-status: mechanical` and `reason: intelligence-profile-mechanical` (`MECHANICAL_REASON`), and the PDF path takes the same fallback. The document overview is extracted from the joined chapter-summary block (`extractiveOverview`) - the same input the full prompt reads, so the profiles stay comparable - and the output keeps the `# Document Summary` / `## Overview` contract both modes share.
- **One-way upgrade.** Full mode redoes a `mechanical` chapter (the trivial extract still wins at or under `trivial-max-chars`); mechanical mode never overwrites a `summarized` one.
- **Office metadata.** Only for a converted source (`isNonPdfFormat`): S5 reads `converter` from `<workdir>/conversion/meta.yaml` and the asset count from `<workdir>/assets/manifest.yaml`, through `CONVERSION_WORKDIR_LAYOUT`; the format is `ctx.sourceFormat`, never re-read. The chapter sidecar gains `source.{format, converter, assets}` (merged into the split's existing `source` block) and `reason`; `document.yaml` gains `source-format`, `converter`, `assets: {count}`, `ai-status` (`summarized | mechanical`) and `reason`; `summary.md` gains a `## Source Document` block immediately before `## Chapter Summaries`. Absent values are explicit `null`; a missing or malformed file records nulls plus a logged note and never fails S5. A PDF run records no metadata block and no nulls - only the mechanical profile's real `ai-status`/`reason` when it applies.
- **Prompt.** `s5-doc-summary.md` carries `source_format`, `converter_engine`, `converter_version` and `asset_count` in its user-data; a PDF run passes `pdf` and `n/a` placeholders.

### S6 Acceptance And Evidence Claims

`S6-acceptance` verifies `claims.yaml` before reading `acceptance.yaml`, then enforces the acceptance source-kind contract and cross-verdicts an accepted document with the classifier.

- **Evidence URI forms.** `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>` and `analyzed://<target>/full.md#chars=<a>-<b>[&section=<encoded heading>]` share one validator and one hash rule (`tools/ingest-pipeline/src/core/claims.mjs`). The path is decoded once and the target must stay relative (no `\`, no `..` segment). The raw fragment is split on `chars=` / `&section=` before any further decoding, and only the section value is decoded once, so `%23`, `%26` and `%3D` inside a heading are safe.
- **Bodies and offsets.** Offsets are 0-indexed UTF-16 code units over the raw `<workdir>/conversion/full.md` (`a` inclusive, `b` exclusive; a CRLF `\r` counts). The page body is the untrimmed text between the anchor's `</a>` and the next `pdf-page-` anchor. The markdown body is the enclosing section: it starts after the heading line terminator (`\n` or `\r\n`; a lone `\r` is not a terminator) and ends at the first character of the next ATX heading line of the same or higher level, or EOF, untrimmed. `[a, b)` must lie inside that body, and `textHash` is the full 64-hex sha256 of the whole body (never a slice hash, never the 12-character sidecar hash).
- **Headings.** `scanMarkdownHeadings(text)` in `tools/ingest-pipeline/src/core/conversion-workdir.mjs` returns every fence-aware ATX heading in document order as `{level, title, lineStart, contentStart}` with no dedupe and no empty-title filtering; `outlineFromMarkdown` applies its own dedupe/empty policy on top. `lineStart` includes the 0-3 leading spaces, `contentStart` is after the line terminator, and `title` is raw (closing sequence kept); a section label compares after stripping a space-separated closing sequence and trimming, so `# C#` stays `C#`.
- **Reasons and precedence.** Deterministic: out-of-bounds first (a span inside full.md but outside the enclosing section is out-of-bounds), then preamble (`preamble claim (no enclosing section)` for a claim before the first heading), then section mismatch (including an offset landing inside a heading line), then `textHash mismatch`. A missing `<workdir>/conversion/full.md` is `missing conversion/full.md` for both forms.
- **Rework queue.** One queue for both forms in `<workdir>/workitems/claim-rework.yaml`: page items by `(page, claimKey, uri)`, then valid md items by `(start, claimKey, uri)`, then malformed rows by `(claimKey, uri)`; a md row records `{claimKey, page: null, uri, reason}`. A stale claim blocks acceptance until `decisions/claim-ruling-<claimKey>.yaml` records `status: accepted|rejected`.
- **Source kind.** `acceptance.yaml` carries `source-kind` (`pdf|nonpdf`). A non-PDF workdir requires `nonpdf` (missing is `acceptance-source-kind-missing`, `pdf` is `acceptance-source-kind-mismatch`); a PDF workdir defaults a missing value to `pdf` and halts on `nonpdf` with the mirrored mismatch; any other value is `acceptance-invalid`. Every source-kind problem is a halt (exit 2, not a stage failure) carrying an `AcceptanceError`: the halt text is `<code>: source-kind <value|missing> (expected <pdf|nonpdf>)`, `<workdir>/decisions/S6-acceptance.yaml` records `{code, source-kind, expected, message}` and no workitem is created.
- **Acceptance guidance.** A missing `acceptance.yaml` halts with the procedure for the source kind: a non-PDF source is told to inspect `summary.md`, `document.yaml` and the markdown evidence URIs and to write `acceptance.yaml` with `source-kind: nonpdf`; a PDF source keeps the existing page-render procedure (three-way comparison against the legacy reference and source page renders).
- **Cross-verdict input.** `tools/ingest-pipeline/prompts/s6-verdict.md` takes one `{vision_line}` variable: a PDF renders `Vision verification: done|pending (page renders checked by independent visual judge)`, a non-PDF source renders `Vision verification: not applicable (non-PDF source: no page renders); markdown evidence was checked against conversion/full.md`.

### Flat-Source Structure Reconstruction

`tools/ingest-pipeline/src/core/structure-reconstruct.mjs` owns the AI outline reconstruction shared by S0's PDF front pages and a flat markdown-native source. The prompt is the single `tools/ingest-pipeline/prompts/s0-outline-reconstruct.md`; its `page_hint` variable carries the page model ("page numbers are authoritative; order by page" for a PDF, "no page numbers; list sections in document order" for markdown).

- **Flat rule.** The family decides first: a spreadsheet or presentation source is never flat. A prose source (`docx`, `doc`, `odt`, `rtf`, `md`) is flat when its heading outline has fewer than `pipeline.structure.flat-min-entries` entries (default 3). `pdf` and the refused `html` have no markdown family and are never flat.
- **Sampling.** The first `reconstruct-first-pages * reconstruct-page-chars` characters of `<workdir>/conversion/full.md` are sent as `--- section N ---` windows (`markdownSectionsText`), reusing the two existing PDF keys.
- **Page-less validation.** `validateReconstructedEntries(raw, {pageMode, pageCount})`: `pdf` keeps S0's page clamp, page sort and title+page dedupe; `none` keeps document order, drops no entry for a missing page, sets `page: null`, clamps depth to 1-6 and dedupes by title. No AI reconstruction result can carry a page number.
- **Gates.** `pipeline.structure.source` is total: `outline` and `toc-regex` never reconstruct, `auto` and `ai-reconstruct` reconstruct a flat source. Reconstruction also requires the effective `--until` to reach S1: a `--until S0` run makes no model call, while a later `--resume --until S3` still reconstructs.
- **Artifact.** The AI outline is `<workdir>/outline.ai.yaml` (`outline-source: ai-reconstruct-markdown`, `source` the input basename, `total-pages: 0`, `page-model: none`, `stats.unresolved-pages` the entry count), with `OUTLINE_AI_SOURCES` as its provenance enum. `outline.yaml` stays heading-canonical: resume validation and S4's regeneration never see the AI outline.
- **Quarantine.** An `outline.ai.yaml` that is unreadable, unparseable or fails its schema check (entries array plus stats object) is moved to `<workdir>/outline.ai.yaml.invalid` with a decision reason before S1 runs, so S1 reads a valid file or none.
- **Degradation.** A provider error, an empty answer (`entries: []`), a malformed answer and an unreadable existing file all leave the heading outline in charge, write `<workdir>/decisions/structure-reconstruct.yaml` with the reason, and never write an empty AI outline.
- **S1 consumer.** S1 reads `outline.ai.yaml` when it is valid and uses its stats (entries, max depth, unresolved) for the three outline numbers of the classification prompt, recording the file and its provenance in `classify.yaml` (`outline-consumed`); `total-pages` still comes from `outline.yaml`. The split stays heading-authoritative in WI17: S3 never reads the AI outline.

### S4 Image Triage

`tools/ingest-pipeline/src/core/image-triage.mjs` is the triage policy owner for both S4 branches; S4 itself only exports crops, chooses one expression per entry, rewrites markdown and writes the winning artifact.

- **Class set.** The closed set is `diagram, table, form, flow, photo, logo, decorative, unknown`. A model answer outside it is `unknown` with `verification.status: unclassified` and note `invalid-answer`, never coerced into a neighbour.
- **Disposition.** Layered: base `{table: convert, form: convert, flow: convert, diagram: convert, logo: remove, decorative: remove, photo: keep, unknown: review}`, then `images.convert_classes` / `images.remove_classes` override it (config wins). A class in both lists is a `ConfigError`. Actions are `convert -> converted`, `keep -> kept`, `remove -> removed`, `review -> review`.
- **Confidence floor.** `images.confidence_floor` (default `0.5`) gates model answers only: a below-floor guess keeps its class in `classification` but records `verification.status: unclassified` and action `review`. Fixed fallback confidences are not gated.
- **Fallbacks.** On a provider error or an unavailable provider, in this precedence: `svg -> diagram` (0.4), `emf|wmf -> unknown` (0.2), finite `bytes < 2048 -> decorative` (0.3), otherwise `unknown` (0.1). Origin is the extension of `file` or `asset-ref`; overlaps resolve by that order, and a null/non-finite byte count never matches the size rule. Every fallback records `fallback: <rule>-fallback` in `verification.notes` and a review entry whose reason is the provider cause (`provider-error` / `provider-unavailable`); an `unknown` fallback is `review`. The emf/wmf rule is unit-only: `VISION_UNSUPPORTED_MIMES` keeps those entries out of triage for every source kind.
- **Workitem.** One aggregate `<workdir>/workitems/S4-image-review.yaml`: `{generatedBy: S4-image-triage, entries: [{assetId, file, guess, confidence, reason, kind: triage|pipeline}]}` sorted by `(assetId, kind, reason)`. Reasons are `provider-error, provider-unavailable, invalid-answer, low-confidence, unknown-class, svg-fallback, emf-fallback, small-fallback, default-fallback, export-failed, textify-failed, mermaid-invalid, unsupported-type, empty-output, expression-failed` plus the quality-gate reasons `dangling-ref, dangling-mismatch, undispositioned, registry-problem` (§Image Quality Gate); a provider's raw message is never echoed. Every `review` action has an entry, and an applied fallback still gets one. S4 adds its own pipeline items (`export-failed`, and `expression-failed` when the whole expression chain fails). A Mermaid failure that a later expression expresses emits no item: the failure stays in the attempt log.
- **Converted artifacts.** The winning expression writes exactly one `<workdir>/images/converted/<assetId>.<ext>`: `.mmd` (kind `mermaid`), `.txt` (kind `ascii`) or `.html` (kind `html-table`); `converted` stays `{kind, target}` and no file is written for `photo|logo|decorative|unknown`. Each run reconciles that directory against the current targets, so a discarded Mermaid artifact (or a stale `.mmd` from an earlier run) is removed, and a totally failed chain leaves `converted: null` instead of a dangling value.
- **Mermaid synthesis.** `tools/ingest-pipeline/src/core/mermaid.mjs` owns `MERMAID_TYPES` (closed set `flowchart, sequenceDiagram, classDiagram, erDiagram, stateDiagram-v2, mindmap`; `graph` and `stateDiagram` are the only aliases), `validateMermaid(code)` and `synthesizeMermaid(...)`. Validation is real parsing with `mermaid` 13 (DOM-free in Node), never a structural check: an optional `mermaid`/`flow` fence is stripped, zero or several diagrams are rejected, and the first-line type is checked against the closed set before parsing. Synthesis is the initial answer plus at most one repair that carries the parser errors; the reason set is `invalid-after-repair, provider-error, unsupported-type, empty-output` (a provider error stops immediately, the second attempt's own outcome wins except a second invalid diagram). Only validated code is written to `.mmd`. A failed Mermaid is one failed step of the expression tree (§Expression Tree): it never writes an artifact, the next expression is tried, and only a totally failed chain keeps the image. For `table`/`form` the Mermaid step is hinted `erDiagram` and accepts only an `er` or `class` result, so a valid but semantically wrong diagram (for example `sequenceDiagram`) loses to the table. `verification.notes` is bounded to 200 characters and never echoes the provider's message. A settled diagram converted to the legacy `.md`/text artifact is re-launched once on resume (classification preserved), while `converted === null` is the new failure state and stays settled.
- **Expression Tree.** `tools/ingest-pipeline/src/core/image-expression.mjs` owns the one order `EXPRESSION_ORDER = mermaid > ascii > html > image`, keyed on the disposition action: `convert` walks the tree, `kept` is the image only, `removed` has no expression (the reference is removed) and `review` keeps the image plus its triage item. Every step that runs records one `{step, ok, reason}` attempt from the closed `EXPRESSION_STEPS` set (`mermaid-ok|failed`, `ascii-ok|failed`, `html-ok|failed`, `image-kept`); the first valid expression wins and stops the tree, and only a fully failed chain keeps the image with one `expression-failed` pipeline item.
  - **ASCII validator.** At least 2 lines and at most `ASCII_MAX_LINES = 500`, at most `ASCII_MAX_COLUMNS = 120` columns, only printable ASCII plus the box-drawing set (`─│┌┐└┘├┤┬┴┼━┃┏┓┗┛┣┫┳┻╋`), and at least two box-drawing lines with four box-drawing characters in total, so plain prose cannot pass.
  - **Inline HTML validator.** Exactly one `table` root with at least one `tr`; only `table, thead, tbody, tfoot, tr, th, td, caption`; only `colspan`, `rowspan` and `class` attributes, on cells (never `style` or `on*`); balanced tags; at most `MAX_TABLE_CELLS = 5000` cells, `MAX_CELL_CHARS = 10000` characters per cell and `MAX_TABLE_BYTES = 1048576` bytes.
  - **Markdown replacement.** The source image link goes into the replacement, never inside the artifact: a `mermaid`/`text` fence around the artifact (or the raw inline HTML, so a table still renders as a table) followed by `[source image](<asset-ref or media path>)`. It replaces the reference instead of extending an existing block.
  - **Notes and reach.** The attempt summary is appended to `verification.notes` while keeping the triage rationale (`<rationale>; expression: <kind>; attempts: <reasons>`, whole note <= 200 characters); no registry or disposition field is added. The tree applies to new or unsettled entries only: a settled entry (including a previously failed Mermaid with `converted: null`) is not re-launched, so a second run makes zero vision calls for it.
- **Counters.** `stats.disposition.review` counts entries whose action is `review`; an applied fallback with a workitem entry is counted in the triage summary's review, not in this counter.

### Image Quality Gate

`tools/ingest-pipeline/src/core/image-quality.mjs` owns the final gate that runs after S4 has written the final markdown and the final registry (non-PDF: after the native re-split; PDF: at the end of the branch; the `no image assets` early return runs it too). It proves two invariants over the durable outputs: every image reference resolves and every asset has a disposition.

- **Audit.** `auditImages({workdir, registry})` uses `registry` when given and reads `<workdir>/images/image-registry.yaml` only when it is omitted. It scans `<workdir>/conversion/full.md` only (never the split chapters) with the registry ref grammar, and returns `{ok, refs, assets, metrics, report}` where the top-level values are the same objects embedded in `report` (the report is authoritative). It never throws for a document-level finding. `refs` counts unique refs (`total`, `resolved`, `dangling`, the `mismatch` record and per-ref `entries`), the asset domain is `registry.images` (`discarded` is a view), and `metrics` is `dispositionOf(registry)`.
- **Resolution.** A ref resolves through `resolveRef`; an asset is dispositioned when it has a classification and an action in `ASSET_ACTIONS` (a `review` action counts: it is an explicit disposition).
- **Report.** `<workdir>/images/quality-report.yaml` is `{version: 1, source-format, refs, assets, problems, problemCount, metrics, ok}` with `problems` the `validateRegistry` findings projected to `{id, code, detail}`, sorted by `(code, detail)`, and no timestamp or absolute path. `source-format` is the registry field with a null default.
- **Strictness.** `ok` is the stage-failure signal, not an overall-quality verdict: it is false only for a dangling ref or a `refs.dangling` / persisted `registry.stats.dangling` mismatch. Every other registry problem and every undispositioned asset is queued, so a report can be `ok: true` with a non-empty `problems` list. S4 writes the report and the queue before it throws `AssetRegistryError('dangling-reference')` (`dangling image reference in conversion/full.md`) or `AssetRegistryError('dangling-mismatch')` (`dangling image count mismatch: refs=<n> stats=<m>`); the mismatch is only reachable from a caller-supplied registry whose stats were not persisted.
- **Queue.** Findings merge into the one existing `S4-image-review.yaml` as `kind: pipeline` entries `{kind, assetId, file, reason, detail}`: `dangling-ref` (a ref-only finding: `assetId` null, `file` the ref), `dangling-mismatch` (`assetId`/`file` null, `detail: refs=<n> stats=<m>`), `undispositioned` (the asset id and file) and `registry-problem` (`detail` the problem id, `file` the problem location or null). The writer is a read-merge-write: it unions by `(kind, assetId, file, reason, detail)` keeping the existing full entry (its guess/confidence are never rebuilt from the key), sorts by `(assetId, kind, reason, detail)`, and replaces the file atomically. A clean run writes no queue at all.

The corpus proof is `node --test tools/ingest-pipeline/tests/image-quality-corpus.test.mjs`: every committed fixture builds a canonical workdir, runs S4 with fake providers and must match its pinned per-format `{refs, assets, byClass, byAction, review}` row with a clean report and no quality entry in the queue (the three OOXML rows are gated by `OFFICE_REAL_STACK=1`; html/md pin the source-adapter refusal).

### Native Split Mode

`S3-split` has two modes selected from `state.yaml`, never from the file extension or the presence of page anchors: a state without `source-format` (or with `source-format: pdf`) takes the PDF path, a state whose `source-format` is in `FORMAT_FAMILY` takes native mode, and any other value is refused `source-format-invalid` (`SourceSplitError`). `pdf` always wins over every other rule.

Native mode reads `<workdir>/conversion/full.md`, never strips MinerU headings, never runs headingize, never reads `outline.yaml` and never writes `<workdir>/split/full-stripped.md`; it writes `<workdir>/split/chapters/` plus `<workdir>/split/index.md`. Chapter naming keeps its two-pass contract (`chapter-names.yaml`, the second split consuming `--names`); with `pipeline.naming.enabled: false` the namer is never reached. A `<workdir>/conversion/full.md` that is empty after `trim()` fails `empty-source` before split-chapters runs.

`FORMAT_FAMILY` in `source-adapter.mjs` is the single family owner; `NATIVE_SPLIT_POLICY` and `nativeSplitArgs()` in `s3-split.mjs` are the single policy owner:

| Family | Formats | Split policy |
| --- | --- | --- |
| spreadsheet | `xlsx`, `xls`, `ods` | `--level 1`: one chapter per sheet |
| presentation | `pptx`, `odp`, `ppt` | `--level 2`: one chapter per slide |
| prose | `docx`, `doc`, `odt`, `rtf`, `md` | `--max-level <pipeline.split.max-level>` |

Prose ignores the global `pipeline.split.level`/`levels` (they were tuned for the PDF headingize path) and honors only an explicit `pipeline.split.target-overrides.<target>`; `max-lines`/`max-bytes` apply to every family.

Native chapter sidecars record `source.pages: null` for every chapter, even when the markdown contains `<a id="pdf-page-N">` anchors (the `md` identity copies the input bytes): anchors are not a page model. The PDF path keeps its page range.

## Invariants

- **Structure recovery is mandatory**: raw text extraction has no markdown headings. The PDF path must pass through headingize (`tools/ingest-pipeline/lib/headingize.mjs`) or chapter quality collapses; a markdown-native source already carries converter headings, so native S3 treats them as the authority and never strips or re-inserts them.
- **Single split path**: S3 invokes `tools/ingest-pipeline/lib/split-chapters.mjs` as a subprocess in both modes (native mode only changes the argv); there must never be a second splitter.
- **Resumability**: every stage reads/writes `state.yaml`; `--resume` continues a crashed run.
- **Sidecar honesty**: `truncated: true` means the summarizer's INPUT was tail-truncated (`pipeline.summaries.chapter-max-chars`) — the chapter markdown itself is never truncated. Post-split edits can leave stale `sha256` in sidecars; re-splitting refreshes them.
- **ASCII chapter slugs**: chapter files are `<NNN>-<english-slug>.md`; titles stay verbatim. Naming happens inside S3 (the split wipes `chapters/`, so post-hoc renames would be erased). Degradation: invalid name -> one retry with the rejection reason -> mechanical ASCII slug + workitem; a non-ASCII path is never silently accepted.
- **Retrieval handoff**: when a workdir reaches S5, an optional post-hook refreshes that document's query index (config `retrieval:`; failure warns, never fails the pipeline). A non-PDF workdir is not handed off until WI19 validates Office indexing, even when `retrieval.index` is true: the index stays disposable either way.

## Sibling analyzed/ Data Planes (M-K1..M-K5)

`analyzed/` also hosts machine-normalized model-knowledge packages that are NOT document workdirs — they carry no `state.yaml` and are never claimed by this pipeline's stages:

| Package | Producer | Pipeline id |
| --- | --- | --- |
| `analyzed/erp-orm/`, `analyzed/erp-model/`, `analyzed/erp-runtime/` | `tools/ingest-orm.mjs` / `tools/ingest-model.mjs` / `tools/ingest-runtime.mjs` | — (plain JSON data planes, gitignored) |
| `analyzed/erp-annotations/` | `tools/ingest-annotations.mjs` (M-K5) | `model-package-v1` (declared in its `manifest.json`) |

Only packages declaring `pipeline: model-package-v1` in `manifest.json` are recognized by the knowledge-query `walkPackages()` retriever (see `docs/architecture/knowledge-query.md` §Model Package Walker). Snapshot copies of delivery conclusions live under `docs/reports/model-knowledge-ingestion/` with `_generatedArtifact` provenance headers.

### Model consistency checker (1.2.0)

`tools/check-model-consistency.mjs` is the MC-NN analyzer family over those model packages and the read-only erp checkout. Every registry entry declares the contexts it reads — `model` (the entity quadrant contexts built from `analyzed/erp-model` + `analyzed/erp-orm`), `orm`, `fsm`, `config`, `erp` — and one run loads only the union of contexts declared by the selected checks:

```bash
node tools/check-model-consistency.mjs [--model <dir>] [--orm <dir>] [--checks MC-01,MC-06]
    [--fsm <dir>] [--config <dir>] [--erp <root>] [--no-default-report] [--report <path>]
```

- Inputs and defaults: `--fsm` defaults to `<erp-root>/state-machines`, `--config` to `analyzed/erp-config`, `--erp` to the erp checkout; precedence is explicit flag > `ERP_DIR` environment > built-in default.
- Report ownership: a full run writes the canonical analyzed/erp-model/consistency-report.json (the file the query walker aggregates per entity) plus `--report`; `--no-default-report` suppresses the canonical write, so a scoped run cannot overwrite it.
- Missing contexts: a flag-supplied path that does not exist is a tooling error (exit 1). An environment/default path that does not exist marks its context missing — every check needing it is skipped with one `{check, context, source}` entry in `coverage.skipped[]` and `checkCounts[id].skipped = true`, which is neither a silent no-op nor an error.
- Exit code 0 means the selected checks ran (findings are data, not failure); MC-NN findings never change the exit code.

| Check | Contexts | Mapping rule | Codes (severity) |
| --- | --- | --- | --- |
| MC-06 | fsm, config, orm | fsm `stateProp` field → ORM field dict → dictionary options; `stateValue ?? state.id` normalized by `convertStateValue(..., stateValueType)`; entity resolved in pinned order entity var → file name → minus `StateMachine` → minus `Approval`/`Document` | `fsm-unknown-entity` (error), `fsm-entity-name-unmapped` (warn), `fsm-unknown-state-prop` (error), `fsm-missing-dict` (warn), `fsm-dict-missing` (info), `fsm-state-value-not-in-dict` (warn), `fsm-composite-state-unsupported` (info) |
| MC-07 | erp | Maven pom dependencies (erp group or known artifact) ∪ `IErp*Biz` import module pairs; three-color DFS reports every cycle path with its `pom:<file>` / `biz:<file>` edge sources, Kahn emits the deterministic topological order | `module-dep-cycle` (error), `module-pom-missing` (warn), `module-unknown` (warn), `module-self-edge` (info) |
| MC-08 | erp | BOM header product → BOM line material graph; static DFS reports full cycle paths with BOM/line provenance | `bom-cycle` (error), `bom-line-orphan` (warn), `bom-product-missing` (warn), `bom-material-seed-missing` (info), `bom-duplicate-line` (info) |

Per-check coverage records what was actually read: MC-06 `modelsTotal` / `modelsChecked` / `modelsSkipped` / `fieldsResolved` / `dictsResolved` / `stateValuesChecked` / `stateValuesOutOfDict` (plus the per-step `resolvedBy` record), MC-07 `modules` / `pomEdges` / `bizEdges` / `bizImportLines` / `cycles` / `topoOrderFirst20`, MC-08 `boms` / `lines` / `nodes` / `edges` / `cycles`. `--list-checks` prints each entry's source pair, contexts, mapping rule and severities.

## Configuration

`config.default.yaml` ships defaults; user configs deep-merge over it (lists replace wholesale). Batch runs use `config.batch.yaml`-style overrides for per-target classification rulings and split parameters. LLM endpoints come from env vars with `${VAR:-fallback}` syntax.

## Office Conversion Engine Adapter

`tools/ingest-pipeline/src/core/office-engine.mjs` is the single process boundary for Office (docx/pptx/xlsx) conversion. Callers pass the resolved `engines.office` object and never spawn the engine themselves; the pair table is the extension point (WI4/WI5 add formats, the adapter stays unchanged).

```js
const engine = createOfficeEngine({ config, log, env });
const result = await engine.convert({ inputPath, format, target, outDir, signal, validateOutput });
```

- Request: `format` is one of `docx | pptx | xlsx`, `target` one of `md | shtml`; `outDir` is created recursively; `signal` is an optional `AbortSignal`; `validateOutput` is an optional sync or async `(text) => { ok, reason }`.
- Result: `{ outputPath, assetsDir, outputBytes, outputSha256, assets, provenance }`. `outputPath` is the absolute `<outDir>/out.<target>` (the target is the only extension authority), `assetsDir` is `<outDir>/media` when a docx conversion extracted assets (else `null`), and `assets` is `[{ name, bytes, sha256 }]` sorted by name with single-segment names.
- Provenance: `{ engine, engineVersion, format, target, argvTemplate, outputBytes, outputSha256 }`. `engine` is the resolved command's basename, `engineVersion` is the parsed numeric version, and `argvTemplate` holds relative names only. No timestamp, duration or absolute path is recorded, so the same conversion always yields the same provenance.

Supported pairs:

| Format | Targets | Engine argv |
| --- | --- | --- |
| docx | md | `convert -a media -o out.md input.docx` |
| pptx | md | `convert -o out.md input.pptx` |
| xlsx | md, shtml | `convert -o out.<target> input.xlsx` |

Anything else is `unsupported-pair`; the argv is a fixed array per pair (`buildArgv`), never an interpolated filename or shell string.

### Error Vocabulary

Every failure is one `OfficeEngineError` of `engine-missing`, `spawn-failed`, `engine-version`, `input-invalid`, `unsupported-pair`, `timeout`, `cancelled`, `engine-failed`, `empty-output`, `output-too-large` or `output-invalid`, carrying `{ code, message, detail?, exitCode?, signal?, stderrTail? }`. `stderrTail` is bounded to 4 KiB, `message` never contains a temp path, and a `validateOutput` reason lands in `detail`.

### Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `command` | `${NOP_CLI:-nop-cli}` | one executable, no arguments, no shell |
| `min-version` | `"2.0"` | numeric dot segments compared segment-wise |
| `timeout-ms` | `120000` | one conversion, enforced on the process group |
| `kill-grace-ms` | `2000` | SIGTERM to SIGKILL escalation delay |
| `max-input-bytes` | `134217728` | input size ceiling |
| `max-output-bytes` | `67108864` | converted output ceiling |
| `max-stdio-bytes` | `65536` | captured stdout/stderr per stream |
| `jvm-max-heap-mb` | `512` | heap cap appended as `-Xmx<n>m` to the existing `NOP_CLI_OPTS` (never overwritten) |

`command` must be one executable string: whitespace, quotes and shell metacharacters are rejected, a value containing a path separator resolves against the package root then the repo root, and a bare name is looked up on `PATH`. `min-version` must be a quoted dotted string. `validateConfig` rejects every invalid value with its dotted field; the section is optional in a caller-supplied partial config and shipped defaults fill it in.

### Process Discipline

- The version is probed once per adapter instance (`command --version`, stdout and stderr combined, 10 s timeout) and cached by resolved command; a missing command is `engine-missing`, any other spawn error `spawn-failed`, and an unparsable, too-low or timed-out probe `engine-version`.
- The input is validated first (regular file, not a symlink, extension matching `format`, size 1..`max-input-bytes`), then copied into a per-call `mkdtemp(<outDir>/.office-engine-)`; the child runs there with `shell: false` and that directory is removed in `finally` on every path.
- The child is spawned `detached` on POSIX; a timeout or abort signals the whole process group (SIGTERM, wait `kill-grace-ms`, SIGKILL) with `child.kill` as the Windows/fallback path, so a grandchild started by the engine does not survive.
- Output validation is ordered: missing file, trimmed-empty content, symlink, over `max-output-bytes`, existing destination, then `validateOutput` rejection. A zero exit code is never proof by itself. Outputs and assets move into `outDir` by rename and an existing destination is `output-invalid`, never overwritten.

## Legacy And ODF Conversion

`tools/ingest-pipeline/src/core/legacy-convert.mjs` is the worker-isolated counterpart for the formats no external engine converts. It validates one input, runs the shared archive pre-scan, dispatches it to a per-format JS adapter in a worker thread (`legacy-worker.mjs`), extracts ODF `Pictures/` media through the shared bounded ZIP reader, scans the produced markdown, and publishes `<outDir>/out.md`, `<outDir>/media/` and `<outDir>/assets/manifest.yaml` all-or-nothing. `tools/ingest-pipeline/src/core/office-manifest.mjs` owns the version-1 manifest schema, the media-name rules, the image-reference scan and the atomic publish for both the OOXML and the legacy path; `legacy-adapters.mjs` owns the library adapters so the parent and the worker never import each other.

```js
const result = await convertLegacy({ inputPath, format, target: 'md', outDir, signal, maxInputBytes });
```

- `format` is one of `doc | xls | ppt | odt | ods | odp | rtf`; `target` is `md`; `maxInputBytes` defaults to the shipped `engines.office.max-input-bytes`.
- Result: `{ outputPath, mediaDir, manifestPath, assets, summary, provenance }`. `summary` is `{sourceMedia, engineMedia, extracted, referenced, unreferenced, totalRefs, skippedAssets}`; `skippedAssets` is returned but stripped from the committed manifest, which keeps exactly the OOXML version-1 shape.
- `provenance` is `{ engine, engineVersion, format, target, argvTemplate: [], sourceSha256, manifestSha256 }`: `engine` is the JS library and `engineVersion` its installed version.
- `signal` is checked before parsing and before publishing. The parse itself runs in a worker thread, so a hung or memory-hungry library is terminated by the worker limits (§Untrusted-Input Security) instead of blocking the process; an aborted signal surfaces as its own `AbortError` at the next check and never leaves a half-published output.

| Format | Adapter | Output structure |
| --- | --- | --- |
| doc | word-extractor | body text (the library exposes no paragraph styles, so no headings) |
| xls | xlsx | one `# <sheet>` section per worksheet plus markdown tables |
| ppt | ppt-to-text | one `## Slide N` section per slide |
| odt | officeparser | headings, paragraphs, lists and tables; `Pictures/*` media |
| ods | officeparser | one `# <sheet>` section per sheet plus tables; `Pictures/*` media |
| odp | officeparser | one `## Slide N` section per slide; `Pictures/*` media |
| rtf | officeparser | text, headings and basic tables |

Per format: `doc` supports Word 97+ binary documents and refuses Word 6/95 as `parse-failed`; `xls`, `ppt`, `odt`, `ods`, `odp` and `rtf` are supported. Every format refuses a text-empty document as `empty-output`, and a malformed or unreadable input with its own code (`archive-invalid` for a broken ODF container, `parse-failed` when the parser throws).

### Legacy Error Vocabulary

Every failure is one `LegacyConvertError` of `unsupported-format` (dispatch with no library), `parse-failed` (the library throws), `empty-output` (no text), `asset-unsafe` / `asset-too-large` / `archive-invalid` (ODF `Pictures/` entry through the shared ZIP reader, or a pre-scan refusal), `asset-missing` (markdown reference without an asset), `manifest-invalid` (manifest shape or an unresolvable image form), `output-invalid` (publish, target, outDir or a pre-existing destination), `input-invalid` (regular file, symlink, extension, size), `timeout` (the worker exceeded `engines.office.timeout-ms`) or `memory-limit` (the worker exhausted its heap). Word 6/95 `.doc` files are `parse-failed`: their FIB magic is `0xA5DC` and no evaluated JS library reads them. An ODF `Pictures/` entry with a non-media extension (for example `.svm`) is skipped and counted, never published.

## Untrusted-Input Security

Untrusted-input hardening for Office conversion is owned by this document (the roadmap's `pdf-pipeline-service.md` owner entry is re-routed here; that service doc keeps deployment and operational limits, WI23). `tools/ingest-pipeline/src/core/office-security.mjs` owns the threat contract and the shared archive pre-scan: `inspectArchive(bytes)` reads every entry of an archive through the bounded ZIP reader, records `entries` (`[{name, compressedBytes, uncompressedBytes}]`, the declared central-directory sizes) and `totalBytes` (the actual inflated bytes across the whole scan, nested levels included), lists macro parts and reports the XML parts that declare a `DOCTYPE`/`ENTITY`. `inspectArchiveCached` keys the inspection by the input sha256 for one run, so the assets and engine call sites scan the same bytes once. A top-level input without ZIP magic is opaque (an OLE2 `.doc`, an RTF); an entry that starts with bare ZIP magic but has no parseable central directory is opaque data too - the depth is not increased and it is not `zip-invalid`.

| Threat | Guard | Applies to | Outcome | Fixture |
| --- | --- | --- | --- | --- |
| zip bomb | per-entry ratio `MAX_COMPRESSION_RATIO = 100` plus the ZIP caps | both | engine `input-invalid` detail `zip`; assets/legacy `asset-too-large` | `ratio-bomb` |
| XML entity expansion | pre-scan refuses a part declaring `DOCTYPE`/`ENTITY` | both | engine `input-invalid` detail `xml-entity`; assets/legacy `archive-invalid` detail `xml-entity` | `entity-utf16` |
| macro-enabled file | detect, log, never extract | both | log field `macros: true|false|undetected-legacy` (a warning, never a refusal) | `macro-docx`, `macro-odf` |
| oversize input | `engines.office.max-input-bytes` | both | `input-invalid` detail `too-large` | `oversize` |
| path traversal | single-segment media-name rule | js | `asset-unsafe` detail `entry-name` | `traversal` |
| nested archive | `MAX_ARCHIVE_DEPTH = 2` (outer archive depth 0) | both | engine `input-invalid` detail `archive-nested`; assets/legacy `archive-invalid` | `nested-bomb` |
| parser timeout | worker timeout | js | `timeout` | `busy-loop` |
| memory exhaustion | worker resource limit | js | `memory-limit` | `heap-allocator` |
| JVM heap exhaustion | `-Xmx<n>m` plus the existing process-group kill | jvm | `engine-failed` with `exitCode` on a Java OOM exit, `timeout` on a timeout kill, `engine-failed` with `signal` on a signal kill | `jvm-oom` |

- **Pre-scan rule.** Guard order is `validateInput -> bounded read -> inspectArchive -> resolve/probe -> spawn`; `office-assets` and `legacy-convert` run the same pre-scan before their JS parser. No parser receives bytes the pre-scan refused, and a refusal never runs the engine's version probe or conversion.
- **ZIP.** The reader refuses a per-entry declared ratio above `MAX_COMPRESSION_RATIO` with `zip-too-large` (the actual-output cap stays the backstop for a lying header), on top of its existing ZIP64, encryption, truncation and named-cap refusals.
- **XML.** A part that is XML by extension (`.xml`, `.rels`, `.vml`) or by content (leading whitespace trimmed, then `<?xml`/`<`), decoded by BOM or the declaration encoding (UTF-8, UTF-16LE, UTF-16BE), is refused when it contains a case-insensitive `<!DOCTYPE` or `<!ENTITY`.
- **Macros.** Macro parts are the OOXML `(word|xl|ppt)/vbaProject.bin`, the ODF `Basic/` and `Scripts/` entries, and OLE2 legacy containers recorded as `undetected-legacy` (no CFB macro scanner exists yet; the same rationale covers OOXML embedded OLE objects). A macro part is inert archive data: it is never executed and never extracted to `media/`, the log records the `macros` field as a warning, and the version-1 asset manifest is unchanged.
- **Legacy worker.** One library parse runs in a worker thread with `resourceLimits {maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64}` (V8 heap only - external Buffers and RSS are not bounded by it) and `engines.office.timeout-ms` (default `120000`). The protocol is `workerData = {format, bytes, options: {timeoutMs, maxInputBytes}}` in (bytes structured-cloned as a `Uint8Array`, never transferred) and one message out: `{ok: true, markdown}` or `{ok: false, code}`. The parent terminates the worker on timeout, waits for `exit` under a second 5 s deadline and removes its staging directories itself; only `ERR_WORKER_OUT_OF_MEMORY` maps to `memory-limit`.
- **JVM.** `engines.office.jvm-max-heap-mb` (default 512) is appended as `-Xmx<n>m` to any existing `NOP_CLI_OPTS` rather than overwriting it. The cap depends on the configured command honoring that variable (the installed `nop-cli` launcher does).

## Canonical Conversion Workdir

`tools/ingest-pipeline/src/core/conversion-workdir.mjs` turns one WI4/WI5 conversion result into the workdir layout every downstream stage reads. It is the single definition of the canonical artifacts; the converters keep their `out.md` staging contract.

| Path | Content |
| --- | --- |
| `<workdir>/conversion/full.md` | primary text (the converted `out.md`, moved at the commit point) |
| `<workdir>/conversion/full.html` | optional HTML artifact, written only when the caller supplies `htmlPath` |
| `<workdir>/conversion/meta.yaml` | converter provenance and the v1 summary |
| `media/<name>` | assets, already in place from the conversion; the materializer never moves, copies or rolls them back |
| `<workdir>/assets/manifest.yaml` | the v1 manifest plus the optional `role` / `role-source` |
| `outline.yaml` | S0's outline schema derived from the markdown headings |

`materializeConversion({ conversion, outDir, htmlPath = null })` reads `format` / `target` from `conversion.provenance` (no parameter overrides them) and requires the conversion result to live in `outDir`: `outputPath` directly under it, `mediaDir` equal to `<outDir>/media`, `manifestPath` equal to `<outDir>/assets/manifest.yaml`, else `source-mismatch`. `htmlPath` is an explicit external file (regular, not a symlink, `.html` / `.htm` / `.shtml`, at most `engines.office.max-input-bytes`, outside `outDir`) that is copied, never moved. It resolves to `{fullMdPath, fullHtmlPath|null, metaPath, outlinePath, manifestPath}`.

Image references in `full.md` stay workdir-root-relative (`media/<name>`): the markdown file lives under `conversion/`, but a consumer resolves references against the workdir root.

### Outline Schema

`outlineFromMarkdown(text, {target, source})` emits S0's schema:

```yaml
target: md
source: requirements.docx
outline-source: markdown-headings
total-pages: 0
page-model: none
entries:
  - {title: One, depth: 1, page: null}
stats: {entries: 1, max-depth: 1, unresolved-pages: 1}
```

- `source` is the input basename (`manifest.source.name`), never absolute; `target` is the conversion target.
- ATX headings only; fenced code is ignored, empty titles are dropped and the first of a duplicate title is kept (case-insensitive, like S0's dedupe).
- Every entry is page-less: `page: null`, `total-pages: 0` (a number, so S2-style arithmetic is safe), `page-model: none` (distinguishing it from a real zero-page PDF) and `unresolved-pages` equal to the entry count (S0's null-page rule, not an error signal). `max-depth` is 0 for an empty outline; page-less consumers ignore `page`.
- `outline-source` is one of the closed enum `pdf-outline | ai-reconstruct | markdown-headings`.
- S2 never runs in this mode: the source adapter marks it done before S3, so `total-pages: 0` is never fed to MinerU.

### Meta Schema

`<workdir>/conversion/meta.yaml` is `{format, target, converter: {engine, version, argvTemplate}, source: {name, sha256}, summary, html: true|false}`. `converter.version` is `provenance.engineVersion`, `source.name` the manifest's source name, `source.sha256` `provenance.sourceSha256`, and `summary` the v1 manifest summary with legacy `skippedAssets` stripped. No timestamp or absolute path enters it, `outline.yaml` or the manifest.

### Asset Role

A canonical manifest asset carries the optional pair `role` (`image | unknown`; the image work items extend the set) and `role-source` (`extension`). `role-source` is required exactly when `role` is present, and the WI4/WI5 converters keep emitting the unchanged v1 shape. `defaultRole(extension)` is the single extension-to-role rule: `image` for representable media, `unknown` otherwise.

### Publish Order And Rollback

Publishing is in-place and ordered: `outline.yaml` -> `<workdir>/conversion/meta.yaml` -> `<workdir>/conversion/full.html` (when supplied) -> atomic manifest replace -> `rename(out.md, <workdir>/conversion/full.md)` as the commit point. The four canonical destinations must be absent first (`destination`), and the original manifest bytes are backed up in memory. A failure before the commit restores the manifest and removes every file already published in reverse order; the staging directory `<outDir>/.canonical-tmp-*` is always removed. A failure is one `ConversionWorkdirError` of `destination`, `source-mismatch`, `html-invalid`, `manifest-invalid`, `rollback` (rollback left residue) or `publish-failed` (rollback completed).

## Testing

`pnpm -C tools/ingest-pipeline test` — node:test suites covering S0-S6, naming, config merge, providers, the query walker, and the Office conversion layer; PDFs are generated programmatically (`tools/ingest-pipeline/tests/helpers/build-pdf.mjs`). The Office suites (`tools/ingest-pipeline/tests/office-engine.test.mjs`, `office-assets.test.mjs`, `office-convert.test.mjs`, `office-manifest.test.mjs`, `zip-reader.test.mjs`) drive `tools/ingest-pipeline/tests/fixtures/fake-nop-cli.sh` and in-memory archives built by `tools/ingest-pipeline/tests/helpers/build-zip.mjs`, so they need no Java, `nop-cli` or network. The legacy suite `node --test tools/ingest-pipeline/tests/legacy-convert.test.mjs` converts the committed corpus fixtures through the installed JS libraries and needs no network after install.

Office conversion with assets: `convertOffice({ engine, inputPath, format, target, outDir, signal, validateOutput, maxInputBytes })` in `tools/ingest-pipeline/src/core/office-convert.mjs` is the conversion entry above the engine adapter. It extracts the source media part (`word/media`, `ppt/media` or `xl/media`, via `tools/ingest-pipeline/src/core/office-assets.mjs`), runs the engine, reconciles the source and engine media sets, resolves every markdown image reference in the non-code body (fenced blocks and inline code are ignored), and publishes `<outDir>/out.md`, `<outDir>/media/<name>` and `<outDir>/assets/manifest.yaml` all-or-nothing. The version-1 manifest is `{version, format, target, converter: {engine, version, argvTemplate}, source: {name, sha256}, assets: [{name, path, origin, bytes, sha256, status, refs}], summary: {sourceMedia, engineMedia, extracted, referenced, unreferenced, totalRefs}}`, sorted by name and free of timestamps and absolute paths; `path` is always `media/<name>`, `origin` is the archive entry or `engine:<name>`, and `status` is `referenced` (refs > 0) or `unreferenced`. A reference that does not resolve fails the conversion (`asset-missing`), so a successful conversion has no dangling reference. `maxInputBytes` is optional and carries the resolved `engines.office` limit when it differs from the shipped default.

Real-stack smoke: `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/office-real-smoke.test.mjs` runs `fetch.mjs --check` first (skipping when the corpus is absent), attempts all six OOXML corpus documents and records one outcome per document, including two expected `empty-output` refusals, then re-runs `matrix.mjs --verify`. Without the variable the suite is skipped; the default suite never invokes `nop-cli`, Java or the network.

Multi-format validation corpus: `tools/ingest-pipeline/tests/corpus/office/` holds `corpus.yaml` (pinned source URLs, revisions, formats and licenses) plus `corpus.lock.json` (reviewed size + sha256), covering docx/xlsx/pptx/doc/xls/ppt/odt/ods/odp/rtf/html/md with two downloads per format and one committed fixture per format. Fetch and verify with `node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --fetch` then `--check` (`--report` prints per-format coverage); `downloads/` is gitignored and never committed, and its offline suite runs in the package test glob. Every source carries a license, every committed fixture needs a `NOTICE.md` entry, and a changed upstream file surfaces as `hash-mismatch` rather than silent drift.

Format support matrix: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --run` converts the corpus and writes the committed `matrix.md` + `matrix.json`; raw conversion output stays in the gitignored `matrix-out/`. OOXML rows go through `nop-cli` (`NOP_CLI` or `--engine` overrides the command); legacy/ODF/RTF rows go through `convertLegacy` in process, recording the JS library as `engine` and its version. The header lists every engine with its version and each row carries its own `engine` field, so mixed rows are explicit. Every row records the exact argv (null for in-process rows), engine and version, exit code, output statistics, a verdict (`converts` / `loses` / `fails` / `unsupported`), a concrete loss note (a legacy refusal records its closed error code) and the successor work item that owns the gap. `--verify` re-runs the matrix and exits non-zero on any projected drift (exit 2 when the engine cannot be spawned), so a converter change surfaces as a diff instead of silent drift; re-baseline deliberately with `--run` after reviewing the new rows. This matrix is the conversion baseline WI4 (OOXML), WI5 (legacy/ODF) and WI7 (source adapter) inherit, and `tools/ingest-pipeline/src/core/zip-reader.mjs` (node:zlib only, bounded ZIP reader) is the shared reader behind the source inventory (`ooxml-inventory.mjs`) and the Office asset extractor.

Canonical conversion suites: `node --test tools/ingest-pipeline/tests/conversion-workdir.test.mjs` proves the materializer contract (canonical layout, HTML pass-through, role extension, destination refusal, rollback when a rename fails, manifest restore at the commit point, byte-identical repeated runs). `node --test tools/ingest-pipeline/tests/conversion-corpus.test.mjs` is the determinism command for the canonical output contract: it pins one row per committed corpus fixture (12 rows: 3 OOXML rows gated by `OFFICE_REAL_STACK=1`, 7 legacy/ODF/RTF rows converted, html/md refused as `unsupported-format`), converts every converted row twice, materializes both and asserts byte-identical `<workdir>/conversion/full.md`, `outline.yaml`, `<workdir>/assets/manifest.yaml` and `<workdir>/conversion/meta.yaml`, plus content assertions (root-relative refs, outline equal to the headings, asset bytes/sha256/origin against the source media, meta provenance); a deliberately corrupted artifact must fail a content assertion. The default run never invokes `nop-cli`, Java or the network.

Corpus golden regression: `tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs` pins the exact converted output of the same 12 fixtures under `tests/corpus/office/golden/<format>/<id>/`. One row per committed fixture: the input is `fixtures/<format>/<id>.<ext>` (named by id, extension from the manifest `sourcePath`), the target is `md` (the xlsx row additionally an `shtml`-derived `full.html`) and the expected outcome is converted for docx/requirements, pptx/crop-to-0, xlsx/nop-file-orm, doc/47304, xls/48325, ppt/text-shapes, odt/character-styles, ods/test-spreadsheet, odp/test-presentation, rtf/tracked-changes and md/custom-dsl, refused (`unsupported-format`) for html/flex-layout. Workdir rows convert through the production dispatch (`prepareSource` with `until: S0`, so `md` is identity, `html` refuses before any state read and no structure reconstruction or provider call happens); the xlsx row runs `convertOffice(md)`, then the office engine with target `shtml` into a path outside the workdir, then exactly one `materializeConversion({htmlPath})`. A converted row's artifacts are `full.md` (and `full.html` for xlsx), `outline.json` and `manifest.json` (parsed YAML re-emitted as canonical JSON: recursive object-key sort, array order preserved) and `meta.json` (`{format, target, converter, summary, html}`); a refused row is a single `outcome.json` (`{outcome: 'refused', code}`). Text is LF with exactly one trailing newline, and the sum of a row's artifacts is capped at 64 KiB: an over-cap row fails and is never truncated.

The default check is `node tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs --check`. It skips the OOXML rows by design (they need `nop-cli`) and runs them only with `OFFICE_REAL_STACK=1`, never merely because nop-cli exists; the committed OOXML goldens are checked by the opt-in read-only probe `OFFICE_REAL_STACK=1 node tools/ingest-pipeline/tests/corpus/office/probe-ooxml-golden.mjs` (`NOP_CLI` or `--engine` resolves the engine), which imports `runGolden` and never writes. Every selected row is converted twice and must produce byte-identical normalized artifacts, and each converted row is asserted non-vacuous first: `full.md` is non-empty, the outline entry count equals an independent heading count, and the manifest entry count equals the source package's `MEDIA_EXTENSIONS`-filtered media entries (1 for pptx/crop-to-0, 0 for every other fixture). Comparison is exact for every artifact and every row must exist; extra files, artifact-set changes and golden row directories outside the row table are failures.

A re-baseline is never silent: `--write` requires `CORPUS_GOLDEN_REBASELINE=1` and a non-empty `CORPUS_GOLDEN_REASON`; a missing golden additionally requires `CORPUS_GOLDEN_ALLOW_NEW_ROW=1` and `CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1`, and a row whose outcome class changed (converted <-> refused) or whose artifact-name set changed requires `CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1`. `tools/ingest-pipeline/tests/corpus/office/golden/REBASE.md` is append-only with one section per writing run (`## <ISO date> reason=<reason> env=<KEY=value,...> rows=<n>` plus one `- <row>: <old outcome> -> <new outcome>` line per row), is committed with the goldens and is excluded from row comparison. `CORPUS_GOLDEN_ROWS=<comma globs>` selects rows with path-segment globs (`*` never crosses `/`, so `doc/*` cannot match `docx/requirements`); the OOXML skip is decided before the missing-golden gate. The harness suite itself is `node --test tools/ingest-pipeline/tests/corpus-golden.test.mjs` (part of the package test glob) and always uses a temp golden root, never the committed tree.

## MinerU Provisioning

S2 needs the MinerU CLI (Python). Provision a venv at `tools/ingest-pipeline/vendor/mineru-venv/` or point `MINERU_CLI` at any CLI path / HTTP service URL. The venv itself is machine-local and never committed.
