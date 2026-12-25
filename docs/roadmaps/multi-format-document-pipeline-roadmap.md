---
audit-rounds: 0
---

# Multi-Format Document Pipeline Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`. Owner docs: `docs/architecture/ingest-pipeline.md` (conversion and splitting), `docs/architecture/pdf-pipeline-service.md` (REST service), `docs/architecture/knowledge-query.md` (retrieval handoff).
> Scope basis: customers hand over raw material in mixed formats. Every input must convert deterministically, split into chapters, and be delivered as markdown (with HTML where it carries structure the markdown loses) plus extracted assets. Images are classified and expressed as Mermaid where possible, with ASCII-diagram and inline-HTML fallbacks. Intelligent splitting, summaries and index handoff are an optional profile on top of the deterministic core.
> Strategy analysis: `docs/discussions/2026-12-22-2130-office-format-support.md`.
> Verification commands: `docs/context/project-context.md`.

## Work Item Status

### M0 — Conversion Foundation And Evidence

- [x] WI1 Validation corpus acquisition (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: a fetch script plus provenance manifest (source URL, license, sha256, format) under `tools/ingest-pipeline/tests/corpus/office/` and a small committed fixture per family, covering dev documentation in docx/xlsx/pptx/doc/xls/ppt/odt and HTML/markdown; deps: none)
- [x] WI2 Format support matrix (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: a per-format matrix over the WI1 corpus recording what converts, what loses structure and what fails today, with the exact command and engine version for every row; also close the WI1 audit's non-blocking validator notes: enforce exactly two entries and one fixture per format, require each NOTICE line to carry the pinned URL and license, and record a fixture hash only when the fixture exists; deps: WI1)
- [x] WI3 Conversion engine adapter contract (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: one adapter module with a configured engine endpoint, pinned version, temp-dir confinement, timeout, output validation (a zero exit code is not proof), closed error vocabulary and conversion provenance, tested against a fake engine script; deps: none)
- [x] WI4 OOXML conversion with complete asset extraction (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: docx/pptx/xlsx convert to canonical markdown with a `media/` directory and a per-document asset manifest for all three formats, not only docx; sheet and slide structure preserved; deps: WI2, WI3)
- [x] WI5 Legacy and ODF conversion through JS parsers (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: doc/xls/ppt/odt/ods/odp/rtf adapters using one vetted JS library per family, a recorded support matrix per format, stable refusal codes for anything unsupported, and no native binary dependency; deps: WI2, WI3)
- [x] WI6 Canonical conversion output contract (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: `conversion/full.md` as the primary text, optional `conversion/full.html`, `assets/manifest.yaml` with role/checksum/origin, and `outline.yaml` derived from the converted headings, with a determinism test over the corpus; deps: WI4, WI5)

### M1 — Deterministic Splitting And Service Intake

- [x] WI7 Format-neutral source adapter in the ingest pipeline (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: source dispatch where PDF keeps the existing MinerU path and every other format writes `outline.yaml` + `conversion/full.md` + `state.yaml` with S2 marked done and no MinerU call; deps: WI6)
- [x] WI8 Page-less S3 split mode (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: S3 detects a markdown-native source, treats native headings as the authority (no demotion), bypasses headingize, applies a per-format split policy (headings for docx/legacy, sheets for xlsx, slides for pptx), writes sidecars with null pages, and keeps the PDF path byte-identical; deps: WI7)
- [x] WI9 Non-PDF S1/S4/S5 behavior (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: classification from markdown samples, an asset-backed image registry instead of MinerU locators, summaries read the converted markdown rather than loading a PDF, and every skip has an explicit reason in `state.yaml`; deps: WI7, WI8)
- [x] WI10 Multi-format intake contract in the REST service (Owner: `docs/architecture/pdf-pipeline-service.md`; Deliverable: extension/content-type/magic dispatch, per-format limits, capabilities and OpenAPI advertise the formats, and the job input records format plus converter provenance while PDF behavior stays unchanged; deps: WI6)
- [x] WI11 Multi-format packaging, publication and client (Owner: `docs/architecture/pdf-pipeline-service.md`; Deliverable: the ZIP manifest carries format/converter/assets, publication and index handoff work for Office targets, and the client and batch intake accept every supported format including mixed batches; deps: WI10)

### M2 — Image Understanding And Expression

- [x] WI12 Asset registry normalization across formats (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: stable asset ids, checksums and dedupe for docx/pptx/xlsx/legacy media in the existing `images/image-registry.yaml` schema shared with the MinerU path, with no dangling references; deps: WI4, WI5)
- [x] WI13 Image triage and disposition policy (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: vision classification into a closed class set with deterministic fallbacks by origin and size, a disposition table (keep/textify/remove), and a work item for low confidence instead of a silent guess; deps: WI12)
- [x] WI14 Mermaid synthesis and validation (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: diagram candidates (flow, sequence, class, ER, state, mindmap) become Mermaid, validated by parsing with one repair retry, and a recorded failure reason when still invalid; deps: WI13)
- [x] WI15 ASCII and inline-HTML fallbacks plus table textification (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: one decision tree Mermaid > ASCII > inline HTML > kept image; ASCII box drawings for terminal/UI screenshots, inline HTML tables for complex tables, and the source image link always retained; deps: WI14)
- [x] WI16 Image quality gate and no-dangling-reference proof (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: a corpus-wide proof that every image reference resolves and has a disposition, a work-item queue for unresolved entries, and metrics for class/disposition counts; deps: WI15)

### M3 — Optional Intelligence Profile

- [x] WI17 AI structure reconstruction and chapter naming for flat sources (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: the S0 outline reconstruction and S3 chapter-naming flow reused for markdown-native sources, producing `chapter-names.yaml` with no page dependency; deps: WI8)
- [x] WI18 Office-aware S5 summaries and document rollup (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: per-chapter summaries plus `document.yaml`/`summary.md` from markdown and assets without loading a PDF, gated by an explicit intelligence profile switch; deps: WI9)
- [x] WI19 Retrieval index handoff and query validation (Owner: `docs/architecture/knowledge-query.md`; Deliverable: Office chapters are indexed by the existing walker, queries return Office evidence, and a rebuild proves the index is disposable; deps: WI11, WI18)
- [x] WI20 Acceptance and claims mode for non-page sources (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: S6 acceptance without page anchors and claims expressed as markdown offsets or section anchors with stale detection; deps: WI18)

### M4 — Hardening And Closure

- [x] WI21 Corpus regression and golden conversions (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: golden markdown/HTML/assets per format behind a deliberate re-baseline gate, plus one opt-in real-stack probe; deps: WI6, WI16)
- [x] WI22 Untrusted-input security and resource limits (Owner: `docs/architecture/pdf-pipeline-service.md`; Deliverable: zip-bomb, XML-entity, macro-enabled-file, timeout and memory guards for both the JVM and JS parsers, temp-dir cleanup, and a hostile-input fixture set; deps: WI10)
- [x] WI23 Deployment, operations and version pinning (Owner: `docs/references/pdf-pipeline-operations.md`; Deliverable: Java/nop-cli install and pinning with a jar checksum, a locked JS dependency set, a startup capability probe, an offline install path and an updated runbook; deps: WI10)
- [x] WI24 Final end-to-end acceptance and completion report (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: a customer-material drill for every supported format (upload -> wait -> ZIP -> markdown/HTML/assets/Mermaid inspection -> optional index query) with recorded results and a completion summary; deps: WI19, WI20, WI21, WI22, WI23)

### M5 — Follow-ups From Acceptance

- [x] WI25 md identity manifest representability (Owner: `docs/architecture/ingest-pipeline.md`; Deliverable: the md identity conversion writes an asset manifest the registry accepts (add `md` to the closed `FORMATS` set or skip the manifest for zero-asset sources), with regression tests and a re-run of the WI24 md row; deps: WI12)

## Framework / Platform Reuse

- `nop-cli convert` and `nop-cli split` already cover docx -> markdown, xlsx -> markdown/html/shtml, pptx -> markdown, markdown split by heading level and shtml split by sheet (`nop-format/nop-converter` registry plus `nop-excel` `SimpleHtmlSplitter`). The roadmap reuses them instead of reimplementing OOXML.
- The `nop-ai` `ai-convert-docx` task already shows the intended docx flow (markdown + `media/` extraction + per-image AI analysis); its patterns are reused, not its orchestration.
- The ingest pipeline already owns the state machine, S3 `split-chapters` (the single splitter), the vision/summarizer/namer roles, chapter sidecars and the workitem/decision surfaces.
- `tools/pdf-pipeline` already owns durable jobs, batches, auth, limits, packaging, events/callbacks, publication and the agent client; multi-format support extends its intake contract rather than adding a second service.
- `tools/knowledge-query` already indexes analyzed workdirs and CSV/table artifacts; Office output plugs into the same walker and index.
- MinerU remains the PDF converter only; PDF behavior and its golden contract are unchanged.
- Repo conventions reused: `node:test` with fake child-process fixtures (`tests/fixtures/fake-ingest.mjs` pattern), `tools/plan-status.mjs`, doc reference/timeliness checks.

## Current Baseline

- The REST document service exists and its roadmap is complete, but intake is PDF-only: upload requires `application/pdf` plus the `%PDF-` magic, and the ingest pipeline is page-anchored from S0 to S5.
- `nop-cli` 2.0 is installed on this machine (Java 26, `~/.nop/cli/nop-cli.jar`) and converts docx/xlsx/pptx to markdown (plus xlsx to shtml) in about 1.6 s warm; it exits 0 even on conversion failure and extracts assets only for docx.
- No Office parsing, no multi-format corpus, no format matrix and no non-PDF split path exist in this repository.
- Legacy `.doc/.xls/.ppt`, ODF families and RTF have no conversion path today; the JS library choice is unproven.
- Image handling is MinerU-locator-driven (S4), so extracted Office media has no registry, classification or disposition path yet.

## Dependency Graph

```mermaid
flowchart LR
  WI1 --> WI2
  WI2 --> WI4
  WI2 --> WI5
  WI3 --> WI4
  WI3 --> WI5
  WI4 --> WI6
  WI5 --> WI6
  WI6 --> WI7
  WI7 --> WI8
  WI7 --> WI9
  WI8 --> WI9
  WI6 --> WI10
  WI10 --> WI11
  WI4 --> WI12
  WI5 --> WI12
  WI12 --> WI13 --> WI14 --> WI15 --> WI16
  WI8 --> WI17
  WI9 --> WI18
  WI11 --> WI19
  WI18 --> WI19
  WI18 --> WI20
  WI6 --> WI21
  WI16 --> WI21
  WI10 --> WI22
  WI10 --> WI23
  WI19 --> WI24
  WI20 --> WI24
  WI21 --> WI24
  WI22 --> WI24
  WI23 --> WI24
  WI12 --> WI25
  WI25 --> WI24
```

## Cross-Cutting

- **One pipeline path.** Formats are source adapters writing the same workdir contract; there is never a second splitter, a second job store or a second status ledger. PDF keeps its existing path and golden behavior.
- **Deterministic core first.** M0-M2 must pass with the intelligence profile disabled; M3 items are opt-in and never a prerequisite for a correct conversion or split.
- **One canonical intermediate.** Markdown is the primary text for retrieval; HTML is an additional artifact only where it preserves structure (spreadsheet layout, complex tables, inline diagrams). Every asset has a manifest entry and no dangling reference survives a job.
- **Engine boundaries.** OOXML goes through `nop-cli`; legacy/ODF goes through vetted JS libraries; PDF goes through MinerU. Each engine has a pinned version, a recorded provenance line and a closed error vocabulary at the adapter boundary.
- **Untrusted input.** Macro-enabled OOXML (`.docm/.xlsm/.pptm`) is parsed as inert data and never executed; archive size, expanded size, entity expansion, wall time and memory are bounded for both the JVM and JS parsers.
- **Honest degradation.** Unsupported format, unreadable file, low-confidence image or failed Mermaid all produce a recorded reason or a work item, never a silent empty chapter.
- **Corpus discipline.** Downloaded documents carry URL, license and hash; large binaries stay out of git (fetch script), small fixtures are committed. A golden output is re-baselined only deliberately.
- **Service identity.** The `pdf-pipeline` package keeps its name in this roadmap while its capability surface advertises multiple formats; a product rename is a separate decision.
- One work item = one plan under `docs/plans/multi-format-document-pipeline/`, executed and closure-audited by distinct independent actors.
- Verification commands come from `docs/context/project-context.md`; the final acceptance item requires a live round trip per format.

## Deep Audit Record
