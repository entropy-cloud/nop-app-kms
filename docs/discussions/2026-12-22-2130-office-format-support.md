# Office Format Support for the Document Service

Date: 2026-12-22 21:30
Status: analysis / recommendation (not a requirement; no code changed)

## Question

The document-splitting service is exposed over HTTP today, but it only accepts PDF.
Should DOCX/XLSX/PPTX be added? If so, should the Office conversion reuse
`nop-cli` from the Nop platform, be completed inside the Nop platform, or be
reimplemented in TypeScript inside this repository?

## Current State (verified in this repo)

- The API exists: `tools/pdf-pipeline` is a zero-dependency Node REST service with
  durable jobs, batches, events, callbacks, publication and an agent client. Its
  roadmap (`docs/roadmaps/pdf-pipeline-service-roadmap.md`) is fully checked.
- It is PDF-only by contract, not by accident:
  - `tools/pdf-pipeline/src/upload.mjs` requires `Content-Type: application/pdf`
    and sniffs the `%PDF-` magic for raw and multipart uploads.
  - `docs/architecture/pdf-pipeline-service.md` lists "supporting formats the
    ingest pipeline does not accept" as a non-goal.
- The ingest pipeline is PDF/page-centric:
  - S0 reads the PDF outline with pdfjs; S1 samples PDF pages; S2 converts pages
    through MinerU; S3 relies on `<a id="pdf-page-N">` anchors; S4 exports image
    crops through MinerU; S5 loads the PDF again for the document summary.
  - S3 is a real integration hazard for a page-less source: `stripMineruHeadings`
    demotes every heading that matches an outline title, and
    `headingizeFromOutline` returns the markdown unchanged when there are no
    page anchors, so the demoted headings are never re-inserted.
- There is no Office parsing anywhere in `tools/` today.

## Verified Nop Platform Capability

The installed `nop-cli` (2.0, `~/.nop/cli/nop-cli.jar`, Java 26) was run against
real files from the sibling nop-entropy checkout:

| Input | Command | Result |
| --- | --- | --- |
| `requirements.docx` | `nop-cli convert -o out.md` | Markdown with `#`/`##`/`###` headings, lists and tables |
| `features.docx` | `nop-cli convert -a imgdir -o out.md` | Markdown plus `imgdir/image1.png`; the markdown references `media/image1.png` |
| `nop-file.orm.xlsx` | `nop-cli convert -o out.md` | One `# <sheet name>` section with a markdown table per sheet |
| `nop-file.orm.xlsx` | `nop-cli convert -o out.shtml` | HTML tables with `data-sheet-name` per sheet |
| `nop-file.shtml` | `nop-cli split -o dir` | One `.shtml` per sheet (`目录.shtml`, `配置.shtml`, ...) |
| `xlang-intro.pptx` | `nop-cli convert -o out.md` | `## Slide N` sections with the slide text |

The converter registry (`nop-format/nop-converter/.../default.convert.xml`) wires
`docx→md`, `xlsx→md|html|shtml`, `pptx→md`, plus `workbook.xml` round trips.
`nop-cli split` splits markdown by heading level and shtml by sheet.

Measured cost per invocation: about 1.6-1.7 s with a warm OS file cache,
about 8.5 s cold. The cost is JVM/Quarkus startup, not conversion.

## Options

### A. Spawn `nop-cli convert` from the pipeline (recommended)

Pros:

- The parsers already exist and are the platform's own tested code: styles,
  numbering, tables, merged cells, images, slide structure.
- No second implementation to maintain; conversion fixes land in nop-entropy and
  benefit every Nop application.
- Consistent with the existing external-tool architecture: the ingest pipeline
  already shells out to MinerU, and the service shells out to the ingest CLI.
- No new npm dependency in a zero-dependency service.

Cons:

- Java 22+, a ~61 MB jar and nop-cli must be provisioned on the worker host.
- Output can drift with the nop-cli version; it must be pinned and recorded.
- The CLI is a thin interface: it exits 0 even when conversion fails (verified
  with a corrupt docx and with an unconvertible input), has no stdout target
  (`-o -` fails), and only extracts assets for docx (`-a`).
- Legacy `.doc/.xls/.ppt` and ODF are not wired in the registry.

### B. Reimplement Office parsing in TypeScript

Pros: no JVM; in-process; easy unit tests.

Cons: a very large surface (OOXML relationships, styles, numbering, tables,
merged cells, images, footnotes, malformed files) that would diverge from the Nop
converters and need permanent maintenance. Existing npm packages cover only
fragments (mammoth for docx, exceljs for xlsx, weak pptx support) and would still
need a KMS-specific normalization layer.

### C. Convert Office to PDF (LibreOffice) and reuse the PDF pipeline

Pros: the whole S0-S6 path is reused; handles legacy formats.

Cons: a heavy external dependency; heading structure may not survive into the
PDF outline; every Office file pays the MinerU/vision/model cost; quality loss
from double conversion. Reasonable only as a fallback for legacy formats.

### D. A persistent Java bridge over the same nop-format code

Same conversion code as A, but a long-lived process (HTTP/stdio) instead of one
JVM per file. Only worth it if per-file startup becomes a throughput problem;
it adds a Java build/deployment to this repository. Do not start here.

## Recommendation

1. Use option A: treat `nop-cli` as the Office conversion engine, configured as an
   engine endpoint exactly like MinerU (`engines.office.endpoint`), with:
   - a pinned nop-cli version checked at worker startup or recorded per job;
   - a timeout, a temp workdir per input and output validation (non-empty output,
     expected markdown/HTML shape) because the exit code alone is not trustworthy;
   - the converter version and command recorded in the workdir provenance;
   - unit tests against a fake nop-cli script (the `fake-ingest.mjs` pattern) and
     one opt-in real-stack probe.
2. Use markdown as the canonical KMS intermediate for all three formats:
   - DOCX: `convert -a <out>/media -o <out>/full.md`.
   - XLSX: `convert -o full.md` for retrieval text; keep the per-sheet `shtml`
     split as an optional rendered artifact when layout/merged cells matter.
   - PPTX: `convert -o full.md`, then promote the slide title from bold text to a
     heading in KMS if the flat `## Slide N` sections are too coarse.
3. Fix small gaps in the Nop platform instead of reimplementing: return a non-zero
   exit code on conversion failure, wire asset extraction for pptx/xlsx, and
   decide legacy-format support (reject with a clear code, or LibreOffice
   fallback). These are CLI/plumbing fixes, not new parsers.
4. Treat the pipeline adaptation as the larger work item, separate from
   conversion: a format-neutral source adapter that writes `outline.yaml` +
   `conversion/full.md` from markdown headings, a page-less S3 mode that does not
   demote native headings, and explicit S4/S5 behavior for non-PDF inputs. S1 can
   classify from markdown samples; S2/S4/S5 are skipped or adapted for Office.
5. If the near-term need is only "split Office documents", a narrower second job
   kind (convert → heading/sheet/slide split → chapters) is much cheaper than
   full S0-S6 parity. It should still reuse the same conversion adapter, and the
   product contract should say which stages it skips.

In short: do not reimplement the Office parsers; call the Nop CLI, keep the
splitting logic in KMS, and extend the pipeline with a source adapter rather than
forking a second pipeline.

## Open Questions

- Is the goal full knowledge workdirs (summaries, acceptance) or splitting only?
- Are legacy `.doc/.xls/.ppt` or ODF formats in scope?
- Is Java on the service host acceptable for deployment (it is already present
  on this machine)?
- Should nop-cli be pinned by a vendored jar or by a documented minimum version?

## Follow-Up

- Planning surface: `docs/roadmaps/multi-format-document-pipeline-roadmap.md`
  (24 work items across conversion foundation, deterministic splitting and
  service intake, image understanding, optional intelligence, and hardening).
