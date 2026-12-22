# Legacy and ODF Library Evaluation (WI5)

Date: 2026-12-23
Scope: the M0-WI5 library decision for `doc`, `xls`, `ppt`, `odt`, `ods`, `odp` and `rtf` conversion in the multi-format document pipeline. This is an investigation record, not an architecture contract; the conversion contract lands in `docs/architecture/ingest-pipeline.md` and `tools/ingest-pipeline/src/core/legacy-convert.mjs`.

Environment: Node 25.3.0, npm 11 on macOS (darwin-arm64). Every install and parse ran in scratch directories outside the repository (`/tmp/wi5-eval`, `/tmp/wi5-deps`, `/tmp/wi5-samples`); nothing from the evaluation is committed except the corpus entries and fixtures described below.

## Acceptance Criteria And How They Were Measured

The plan fixes these criteria for a candidate library:

1. **Permissive license only** (MIT/ISC/Apache-2.0/BSD-3): read from the installed `package.json`.
2. **Zero native build steps in the dependency tree**: scanned every installed `package.json` for `install`/`preinstall`/`postinstall` scripts and every package directory for `binding.gyp` or compiled `.node` outputs.
3. **Runs on Node 25**: the parse probe ran under Node 25.3.0.
4. **Byte-identical output on two runs**: each parse ran twice in one process and the produced text was compared.
5. **At most 20 runtime dependencies**: recorded as `direct/transitive` (the library's own `dependencies` count / the number of production package instances npm installs for it alone, optional dependencies excluded). The cap is applied to the direct count per library and to the 17 direct dependencies of the four chosen libraries together; the transitive closure is recorded beside it because it is the real supply-chain weight.
6. **A release within 24 months**: the release date of the evaluated version from the npm registry; older packages need a recorded exception.
7. **Non-empty text on at least one text-bearing sample**: measured as characters of extracted text (whitespace included) with the non-whitespace count in parentheses.

"Maintained", "reasonable dependency count" and "deterministic" are not separate criteria: they mean exactly points 4-6.

## Candidate Metadata

| Format | Library | Version | License | Runtime deps (direct/transitive) | Last release | Node 25 note |
| --- | --- | --- | --- | --- | --- | --- |
| doc | `word-extractor` | 1.0.4 | MIT | 2/7 | 2021-07-26 | runs |
| doc | `@jose.espana/docstream` | 0.1.3 | MIT | 6/42 | 2026-03-12 | runs (0.1.x maturity caveat) |
| xls | `xlsx` | 0.18.5 | Apache-2.0 | 7/9 | 2022-03-24 | runs |
| ppt | `ppt-to-text` | 1.0.1 | Apache-2.0 | 3/15 | 2026-01-13 | runs |
| odt/ods/odp/rtf | `officeparser` | 8.4.1 | MIT | 5/27 | 2026-10-29 | runs (`engines.node >=22.13.0`) |
| odt/ods/odp/rtf | `officeparser` | 8.9.1 | MIT | 5/27 | 2026-12-17 | **not selected**: `engines.node` is `>=22.23.4 <23 \|\| >=24.22.1 <25 \|\| >=26.12.1`, which excludes Node 25 |

Native-build scan: no `binding.gyp` and no node-gyp build script anywhere in the five closures. The only install script is `tesseract.js`'s `postinstall: opencollective-postinstall || true` (a donation banner, not a build). `pdfjs-dist` declares the prebuilt `@napi-rs/canvas` as an **optional** dependency (two platform packages, no build step); it is not needed for text extraction.

## Rows: One Per (Format, Library, Corpus File)

Corpus files are `tools/ingest-pipeline/tests/corpus/office/downloads/<format>/<id>.<ext>` after the corpus extension below. "Tables" counts markdown table nodes (ODF/RTF: AST `table` nodes; xls: worksheets rendered as tables).

| Format | Library | Corpus file | Version | License | Deps (direct/transitive) | Last release | Parse | Text chars (non-ws) | Tables | Error message |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| doc | word-extractor | bug60942b.doc | 1.0.4 | MIT | 2/7 | 2021-07-26 | error | 0 | 0 | `This does not seem to be a Word document: Invalid magic number: a5dc` |
| doc | word-extractor | 47304.doc | 1.0.4 | MIT | 2/7 | 2021-07-26 | ok | 18 (11) | 0 | - |
| doc | @jose.espana/docstream | bug60942b.doc | 0.1.3 | MIT | 6/42 | 2026-03-12 | error | 0 | 0 | `[OfficeParser]: DOC: Invalid FIB magic 0xa5dc (expected 0xA5EC)` |
| doc | @jose.espana/docstream | 47304.doc | 0.1.3 | MIT | 6/42 | 2026-03-12 | ok | 15 (11) | 0 | - |
| xls | xlsx | 48325.xls | 0.18.5 | Apache-2.0 | 7/9 | 2022-03-24 | ok | 9 (7) | 1 | - |
| xls | xlsx | 12561-1.xls | 0.18.5 | Apache-2.0 | 7/9 | 2022-03-24 | ok | 3005 (2925) | 1 | - |
| ppt | ppt-to-text | text-shapes.ppt | 1.0.1 | Apache-2.0 | 3/15 | 2026-01-13 | ok | 44 (37) | 0 | - |
| ppt | ppt-to-text | incorrect-slide-order.ppt | 1.0.1 | Apache-2.0 | 3/15 | 2026-01-13 | ok | 5 (0) | 0 | - |
| odt | officeparser | odf-text-document.odt | 8.4.1 | MIT | 5/27 | 2026-10-29 | ok | 857 (734) | 0 | - |
| odt | officeparser | character-styles.odt | 8.4.1 | MIT | 5/27 | 2026-10-29 | ok | 806 (682) | 0 | - |
| ods | officeparser | odf-spreadsheet-document.ods | 8.4.1 | MIT | 5/27 | 2026-10-29 | ok | 862 (737) | 0 | - |
| ods | officeparser | test-spreadsheet.ods | 8.4.1 | MIT | 5/27 | 2026-10-29 | ok | 11116 (8229) | 0 | - |
| odp | officeparser | odf-presentation-document.odp | 8.4.1 | MIT | 5/27 | 2026-10-29 | ok | 862 (737) | 0 | - |
| odp | officeparser | test-presentation.odp | 8.4.1 | MIT | 5/27 | 2026-10-29 | ok | 11471 (8998) | 6 | - |
| rtf | officeparser | tracked-changes.rtf | 8.4.1 | MIT | 5/27 | 2026-10-29 | ok | 271 (223) | 0 | - |
| rtf | officeparser | embedded.rtf | 8.4.1 | MIT | 5/27 | 2026-10-29 | ok | 474 (399) | 0 | - |

Every successful row produced byte-identical text on two runs. The `doc` and `ppt` probes use the library text API (`Document#getBody`, `utils.to_text`); the ODF/RTF rows use the AST's markdown rendering (`ast.to('md')`).

**Word 6/95 finding (explicit):** `bug60942b.doc` is a Word 6/95 file whose FIB magic is `0xA5DC`. Both evaluated `.doc` libraries reject it (`word-extractor`: "Invalid magic number: a5dc"; `docstream`: "Invalid FIB magic 0xa5dc (expected 0xA5EC)"). The Word 97+ sample `47304.doc` parses in both. Word 6/95 support is therefore a recorded residual, not a silent gap.

## Corpus Extension (Recorded Swaps)

The corpus keeps its invariant - exactly two sources and one fixture per format - by swapping entries, never by adding a third. `downloads/` is gitignored; only fixtures and the manifest/lock/notice are committed.

| Format | Change | Reason |
| --- | --- | --- |
| doc | `52117` replaced by `47304` (`test-data/document/47304.doc`, POI `ecfbf38970c73cc48e33dab65238af509dfbe74a`); `47304` becomes the fixture, `bug60942b` becomes download-only | `52117` and `bug60942b` are both Word 6/95 (`0xA5DC`); a Word 97+ sample is needed to prove the supported path |
| doc | removed `fixtures/doc/bug60942b.doc` and its fixture lock entry; removed the stale `downloads/doc/52117.doc` and its source lock entry | `--record-hash` preserves old entries and `--fetch-fixtures` never deletes, so stale files/entries were removed by hand |
| ppt | `single-coloured-page` replaced by `text-shapes` (`test-data/slideshow/text_shapes.ppt`), still the fixture; removed the stale fixture, its lock entries and the stale download | `single-coloured-page` and `basic_test_ppt_file.ppt` carry no extractable text; `text_shapes.ppt` has text (44 chars, 1 slide), so the recorded fallback applies |
| ods | added `odf-spreadsheet-document` (ODF Toolkit) and `test-spreadsheet` (officeParser, fixture) | New ODF family coverage; the ODF Toolkit sample has no body text, so the text-bearing officeParser sample is the fixture |
| odp | added `odf-presentation-document` (ODF Toolkit) and `test-presentation` (officeParser, fixture) | New ODF family coverage; same text-bearing fixture rule |
| rtf | added `tracked-changes` (fixture, officeParser) and `embedded` (officeParser) | New RTF family coverage |
| odt | fixture moved from `odf-text-document` to `character-styles` | The ODF Toolkit text sample has an empty body; the fixture must prove the adapter |
| doc/xls/ppt | family stays `legacy-binary` | No family change |

The `ods`/`odp` officeParser ids are `test-spreadsheet` / `test-presentation` rather than `test`: the NOTICE check matches ids as whole tokens, so one shared `test` id made each entry require the other format's URL. The tdf ODF fixtures carry no body text (an empty paragraph / one empty sheet), so the text-bearing officeParser samples are the committed fixtures; for `odt` the fixture flag moved to `character-styles`.

Corpus docs updated in the same change: `README.md` (twelve formats, the rtf family, the corrected license note - officeParser is MIT, not Apache-2.0) and `NOTICE.md` (one line per committed fixture; removed the two stale fixtures, added the five new ones).

Re-lock sequence actually run: `fetch.mjs --fetch --retries 5` -> `--record-hash` -> `--fetch-fixtures` -> hand removal of stale files and lock entries -> `--record-hash`.

## Decisions Per Format

| Format | Decision | Chosen | Alternatives rejected and why |
| --- | --- | --- | --- |
| doc | supported (Word 97+); Word 6/95 refuses as `parse-failed` | `word-extractor` 1.0.4 | `@jose.espana/docstream` 0.1.3: same Word 6/95 refusal, slightly less text on the Word 97+ sample, 42 transitive packages vs 7, and a 0.1.x maturity caveat. Kept as fallback only. |
| xls | supported | `xlsx` 0.18.5 | None named; it is the only evaluated `.xls` candidate. |
| ppt | supported for text; slides come from `utils.to_text` | `ppt-to-text` 1.0.1 | None named. Its output is text-only: no tables or assets are exposed, which is recorded as a fidelity loss. |
| odt | supported | `officeparser` 8.4.1 | 8.9.1: its `engines.node` excludes Node 25. No other ODF candidate was named. |
| ods | supported | `officeparser` 8.4.1 | same |
| odp | supported | `officeparser` 8.4.1 | same |
| rtf | supported | `officeparser` 8.4.1 | same |

**Recorded release-age exceptions (criterion 6):**

- `word-extractor` 1.0.4 (2021-07-26): no maintained pure-JS successor reads Word 97 `.doc`; the package is small, MIT, stable, and the evaluated behavior is correct for the supported path.
- `xlsx` 0.18.5 (2022-03-24): the npm registry line is frozen at 0.18.5 (upstream distributes newer builds outside npm); it is the only evaluated `.xls` parser and is pure JS.

## Proof

After the corpus extension:

```
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --check   # exit 0, "corpus ok"
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --report  # exit 0, "report ok"
```

`--report`: 12 formats, 24 downloads, 12 fixtures, 1,553,536 bytes of 41,943,040 allowed.

No library entered `tools/ingest-pipeline/package.json` before the rows and decisions above existed.
