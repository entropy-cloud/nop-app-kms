---
status: active
mission: multi-format-document-pipeline
work-item: M0-WI1
verify: [corpus-test, corpus-check, docs]
---

# multi-format-wi1-validation-corpus Validation corpus acquisition

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M0-WI1; strategy `docs/discussions/2026-12-22-2130-office-format-support.md`.
> Related: WI2 (format support matrix) consumes this corpus.

## Current Baseline

- No Office or multi-format corpus exists in this repository; `tools/ingest-pipeline/tests` builds PDFs programmatically and knows nothing about docx/xlsx/pptx/doc/xls/ppt/odt.
- Shell network egress works (verified at drafting: the pinned URLs below return HTTP 200) and the candidate files were downloaded and identified by magic (`Microsoft Word 2007+`, `CDFV2 Microsoft Excel`, `OpenDocument Text`, ...).
- The roadmap work item M0-WI1 is unchecked and no plan existed for it.

## Goals

- A pinned, reproducible, license-documented corpus covering docx, xlsx, pptx, doc, xls, ppt, odt, html and md: two downloads per format and exactly one small committed fixture per format.
- A fetch/verify CLI with offline tests, a manifest of sources and a committed lock of resolved size/sha256 for downloads and fixtures.
- Provenance (`NOTICE.md`) and a layout (`README.md`) that later work items (WI2 conversion matrix, WI3-WI5) consume unchanged.

## Non-Goals

- Judging conversion quality or producing the format support matrix (that is WI2).
- Implementing Office conversion, splitting or image handling (WI3 onwards).
- Committing the full downloaded corpus; only small fixtures enter git.
- Customer or private documents. Every source is public and license-recorded.
- ODS/ODP, RTF and macro-enabled formats; WI5 owns the ODF families and WI22 owns macro-enabled hostile input.

## Task Route

- Type: `implementation-only change` (test infrastructure and evidence acquisition).
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Testing section), `docs/roadmaps/multi-format-document-pipeline-roadmap.md`.
- Skill Selection Basis: no session skill governs corpus acquisition or test-fixture download; `Skill: none`. The git skill belongs to the coordinator's delivery step, not to this plan's executor.

## Infrastructure And Config Prereqs

- Network egress to `raw.githubusercontent.com`; no secrets, ports or services. The network proved intermittent during drafting, so `--fetch` retries transient failures and re-running it is always safe (verified files are skipped).
- Dependencies: `pnpm -C tools/ingest-pipeline install` (the package already declares `js-yaml`; `fetch.mjs` imports it as a package dependency, not a vendored path).
- Disk: the full corpus lives under `tools/ingest-pipeline/tests/corpus/office/downloads/` (gitignored). The manifest caps the corpus at 40 MiB and each entry at 5 MiB.
- Pinned immutable revisions (resolved at drafting, recorded in `corpus.yaml`):
  - nop-entropy mirror: `45146e1c14c111ac0ddae9707d25a90c2c7cfa15` (`https://github.com/entropy-cloud/nop-entropy`).
  - Apache POI: `ecfbf38970c73cc48e33dab65238af509dfbe74a` (`https://github.com/apache/poi`, trunk at drafting).
  - ODF Toolkit: `9fb07960d9a841cdb7a440d9f02f3da315f800a6` (`https://github.com/tdf/odftoolkit`, HEAD at drafting).
- A source unreachable at its pinned revision is a recorded refusal with a stable code, never a silent substitution.
- Verification command binding for the frontmatter keys:
  - `corpus-test` = `node --test tools/ingest-pipeline/tests/corpus/office/fetch.test.mjs`
  - `corpus-check` = `node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --check`
  - `docs` = `npm run check:docs`
- No data migration; deleting `downloads/` and re-running `--fetch` restores the corpus.

## Phase 1 — Pinned manifest and source selection

Targets: `tools/ingest-pipeline/tests/corpus/office/corpus.yaml`
Skill: none

- [x] Decision: select two downloads per format (one of them the committed fixture), all public and license-compatible, from these pinned sources:
  - docx: nop-entropy `nop-ai/nop-ai-coder/src/test/resources/io/nop/ai/coder/requirements.docx` (fixture, 16,325 B) + POI `test-data/document/Bug60341.docx`.
  - xlsx: nop-entropy `nop-file/model/nop-file.orm.xlsx` (fixture, 20,932 B) + POI `test-data/spreadsheet/59021.xlsx`.
  - pptx: POI `test-data/slideshow/crop-to-0.pptx` (fixture, 10,314 B) + nop-entropy `docs/ppt/xlang-intro.pptx` (941,106 B).
  - doc: POI `test-data/document/Bug60942b.doc` (fixture, 6,144 B) + POI `test-data/document/52117.doc`.
  - xls: POI `test-data/spreadsheet/48325.xls` (fixture, 4,096 B) + POI `test-data/spreadsheet/12561-1.xls`.
  - ppt: POI `test-data/slideshow/Single_Coloured_Page.ppt` (fixture, 9,728 B) + POI `test-data/slideshow/incorrect_slide_order.ppt`.
  - odt: odftoolkit `odfdom/src/main/resources/OdfTextDocument.odt` (fixture, 9,897 B) + odftoolkit `docs/docs/presentations/character-styles.odt`.
  - html: nop-entropy `docs/frontend/examples/flex-layout.html` (fixture, 1,829 B) + nop-entropy `docs/ppt/prompts/template.ppt.html`.
  - md: nop-entropy `docs/tutorial/simple/13-custom-dsl.md` (fixture, 7,312 B) + nop-entropy `docs/tutorial/tutorial_en.md`.
- [x] Add: `corpus.yaml` with `corpusMaxBytes: 41943040` and entries `{id, format, family, url, revision, license, sourcePath, maxBytes, fixture}`; every URL embeds its pinned revision (never a branch or tag that can move).
- [x] Add: the manifest's top-level shape is exactly `corpusMaxBytes: <int>` plus `sources: [<entry>...]`; unknown top-level keys are rejected.
- [x] Add: `fixture: true` means exactly "this entry is copied to `fixtures/<format>/<id>.<ext>` and checked by `--check`"; exactly one entry per format carries it, and its `maxBytes` is 262144.
- [x] Add: `license` is mandatory (`Apache-2.0` for all three sources); the README states that downloads are never committed and fixtures require a NOTICE entry.
- [x] Proof: the manifest parses and lists its URLs:
  `node --input-type=module -e "import {load} from './tools/vendor/js-yaml.mjs'; import {readFileSync} from 'node:fs'; const m=load(readFileSync('tools/ingest-pipeline/tests/corpus/office/corpus.yaml','utf8')); console.log(m.sources.map(s=>s.url).join('\n'))" | while read -r u; do curl -sIL --retry 3 --retry-delay 2 -o /dev/null -w "%{http_code} $u\n" "$u"; done`
  (every line must print 200).

Exit Criteria:

- [x] Every format has exactly two entries and one `fixture: true` entry.
- [x] Every URL is pinned, licensed and returns 200.

## Phase 2 — Fetch and verify script with offline tests

Targets: `tools/ingest-pipeline/tests/corpus/office/fetch.mjs`, `tools/ingest-pipeline/tests/corpus/office/fetch.test.mjs`, `tools/ingest-pipeline/tests/corpus/office/corpus.lock.json`
Skill: none

- [x] Add: `fetch.mjs` with `--list`, `--fetch`, `--fetch-fixtures`, `--check`, `--record-hash`, `--report` and `--json`. It reads `corpus.yaml` + `corpus.lock.json`, streams each download to a temp file with a byte cap, verifies sha256, writes atomically under `downloads/<format>/<id>.<ext>`, skips files that already verify, and emits stable codes: `manifest-invalid`, `http-status`, `network-error`, `too-large`, `corpus-too-large`, `hash-mismatch`, `missing-lock`, `missing-source`, `missing-license`, `missing-notice`.
- [x] Add: bounded retry (`--retries`, default 3, exponential backoff) for connection errors, timeouts, 429 and 5xx only; 4xx is never retried. A final failure reports `network-error` or `http-status` and leaves no partial file.
- [x] Add: path confinement (`id`/`format` never become an unchecked path), an HTTPS-only URL rule (redirects capped at 3, final URL must stay HTTPS), and a test-only `allowInsecureLoopback` option that is accepted only for `127.0.0.1`.
- [x] Add: `--record-hash` writes the lock only for entries fetched or copied successfully; `--check` never mutates the lock or files; `--report` prints per-format download/fixture counts and total bytes and exits 1 when any format is short (fewer than two downloaded entries or no fixture entry) or the total exceeds `corpusMaxBytes`.
- [x] Add: `fetch.test.mjs` starts a local `node:http` server over in-memory bytes and covers first fetch, cached skip, tampered hash, oversize entry, corpus total overflow, 404, transient 500 then success, retry exhaustion, invalid manifest, invalid lock, missing license, missing NOTICE entry, a traversal id (`../x`) refused, non-HTTPS URL rejection, HTTPS-to-HTTP redirect rejection and `--check` failure exit codes; the test injects `allowInsecureLoopback` and uses no external network.
- [x] Proof: `node --test tools/ingest-pipeline/tests/corpus/office/fetch.test.mjs` exit 0, and `pnpm -C tools/ingest-pipeline test` exit 0 (the package glob `tests/**/*.test.mjs` picks up the new test).

Exit Criteria:

- [x] Success and failure paths are covered by offline tests; no test reaches the network.
- [x] The script writes only under `downloads/` and `fixtures/`, plus `corpus.lock.json` when `--record-hash` is explicit, and OS temp files during a transfer.

## Phase 3 — Full fetch, lock and committed fixtures

Targets: `tools/ingest-pipeline/tests/corpus/office/downloads/` (gitignored), `corpus.lock.json`, `fixtures/`, `README.md`, `NOTICE.md`, `.gitignore`
Skill: none

- [x] Add: run `--fetch`, then `--record-hash` to write the reviewed lock, then `--fetch-fixtures`.
- [x] Add: one small fixture per format under `fixtures/<format>/<id>.<ext>`, each at most 256 KiB and hashed in the lock.
- [x] Add: `README.md` (purpose, layout, fetch/check commands, how WI2-WI5 consume it, and the statement that `corpus.yaml` + `corpus.lock.json` together are the provenance manifest) and `NOTICE.md` (one line per fixture id: origin URL, pinned revision, license).
- [x] Add: `.gitignore` for `downloads/` and `*.tmp`; no downloaded binary is committed.
- [x] Proof: `node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --check` exit 0; `--report` shows two downloads and one fixture for each of the nine formats with a total under 40 MiB; `du -sk tools/ingest-pipeline/tests/corpus/office/fixtures` at most 3072; `git status --porcelain tools/ingest-pipeline/tests/corpus/office` lists only the script, test, manifest, lock, README, NOTICE, `.gitignore` and `fixtures/` (no `downloads/`).

Exit Criteria:

- [x] Downloads and fixtures both verify against the lock.
- [x] Every fixture appears in NOTICE and carries a license.
- [x] No large binary, secret or customer document is staged.

## Phase 4 — Corpus validation and owner-doc update

Targets: `docs/architecture/ingest-pipeline.md`, `docs/context/project-context.md` (only if a new standard command is added), `docs/logs/2026/12-22.md`
Skill: none

- [x] Proof: `node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --check` exit 0 after a fresh `--fetch`; `--report` covers all nine formats within the cap.
- [x] Add: update the owner doc's Testing section with the corpus location, fetch/check commands and the license rule.
- [x] Add: update `docs/context/project-context.md` Verification Commands only if the corpus command becomes a standard verification command; otherwise record "No project-context update required" in `## Verification`.
- [x] Add: one aggregate log entry in `docs/logs/2026/12-22.md`, written by the executor. The daily log is a shared surface with unrelated in-flight entries from another session, so it does not ride this plan's commit payload; the coordinator owns committing it once those entries are resolved.
- [x] Proof: `npm run check:docs` exit 0.

Exit Criteria:

- [x] Nine formats covered with two downloads and one committed fixture each.
- [x] Fetch/verify is reproducible, offline-tested and fails closed on hash/size/status/license/notice errors.
- [x] Owner doc updated; the log entry is written and its shared-surface delivery is owned by the coordinator.

## Execution

- Executor: executor-wi1

## Draft Review Record

- dispatch review #review-run20261222-wi1-1-3f9c2a10 to reviewer-wi1
- 2026-12-22：iteration 1，共识 reject #review-run20261222-wi1-1-3f9c2a10
- dispatch review #review-run20261222-wi1-2-8d4e6b21 to reviewer-wi1
- 2026-12-22：iteration 2，共识 pass #review-run20261222-wi1-2-8d4e6b21

## Verification

- pass corpus-test run20261222T2230-wi1-corpus-test exit=0
- pass corpus-check run20261222T2230-wi1-corpus-check exit=0
- pass docs run20261222T2230-wi1-docs exit=0

Execution evidence:

- Phase 1 URL probe: all 18 manifest URLs returned HTTP 200 at their pinned revisions. The first probe run printed one transient `000` for `docx/requirements`; the exact command was re-run and printed 200 for all 18 lines.
- Phase 2 package proof: `pnpm -C tools/ingest-pipeline test` exit=0 (133 tests, 133 pass, including the 18 new corpus tests).
- Phase 3 `--report` (exit 0): 9 formats, each `downloads=2 fixtures=1`; total 18 downloads / 9 fixtures / 1,163,032 bytes against the 41,943,040-byte cap. Per-format download bytes: doc 13312, docx 18622, html 29530, md 47696, odt 23267, ppt 19456, pptx 951420, xls 36864, xlsx 22865.
- Phase 3 `du -sk tools/ingest-pipeline/tests/corpus/office/fixtures` = 100 (limit 3072).
- Phase 3 `git status --porcelain tools/ingest-pipeline/tests/corpus/office` prints the single untracked-directory line; with `--untracked-files=all` it lists exactly `fetch.mjs`, `fetch.test.mjs`, `corpus.yaml`, `corpus.lock.json`, `README.md`, `NOTICE.md`, `.gitignore` and the nine `fixtures/` files, with no `downloads/` (`git check-ignore` confirms `downloads/` is ignored).
- Phase 4 fresh `--fetch` re-run: every entry reported `skip ... (verified)`; `--check` exit=0 and `--report` exit=0 afterwards.
- No project-context update required: `corpus-check` needs network access and the downloaded corpus, so it does not become a standard repo-wide verification command; the offline suite is already picked up by the package test glob.

Final re-run against the finished tree:

- pass corpus-test run20261222T2232-wi1-corpus-test exit=0 payload=e7206058d1557bc5dd5045f56da24f304df70724d9edea6013cb433835aa919b
- pass corpus-check run20261222T2232-wi1-corpus-check exit=0 payload=e7206058d1557bc5dd5045f56da24f304df70724d9edea6013cb433835aa919b
- pass docs run20261222T2232-wi1-docs exit=0 payload=e7206058d1557bc5dd5045f56da24f304df70724d9edea6013cb433835aa919b
- payload e7206058d1557bc5dd5045f56da24f304df70724d9edea6013cb433835aa919b base=8831356f7332b32596a919a1d53d1babe4e4b6b0 paths=["docs/architecture/ingest-pipeline.md","docs/plans/multi-format-document-pipeline/2026-12-22-2200-wi1-validation-corpus-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/tests/corpus/office/.gitignore","tools/ingest-pipeline/tests/corpus/office/NOTICE.md","tools/ingest-pipeline/tests/corpus/office/README.md","tools/ingest-pipeline/tests/corpus/office/corpus.lock.json","tools/ingest-pipeline/tests/corpus/office/corpus.yaml","tools/ingest-pipeline/tests/corpus/office/fetch.mjs","tools/ingest-pipeline/tests/corpus/office/fetch.test.mjs","tools/ingest-pipeline/tests/corpus/office/fixtures/doc/bug60942b.doc","tools/ingest-pipeline/tests/corpus/office/fixtures/docx/requirements.docx","tools/ingest-pipeline/tests/corpus/office/fixtures/html/flex-layout.html","tools/ingest-pipeline/tests/corpus/office/fixtures/md/custom-dsl.md","tools/ingest-pipeline/tests/corpus/office/fixtures/odt/odf-text-document.odt","tools/ingest-pipeline/tests/corpus/office/fixtures/ppt/single-coloured-page.ppt","tools/ingest-pipeline/tests/corpus/office/fixtures/pptx/crop-to-0.pptx","tools/ingest-pipeline/tests/corpus/office/fixtures/xls/48325.xls","tools/ingest-pipeline/tests/corpus/office/fixtures/xlsx/nop-file-orm.xlsx"]

## Closure

- dispatch audit #audit-run20261222-wi1-1-5c7a9e30 to auditor-wi1
- accepted #audit-run20261222-wi1-1-5c7a9e30: 18 pinned sources (all 18 URLs HTTP 200 today) across 9 formats with 2 downloads + exactly 1 fixture each; `fetch.test.mjs` 18/18, `--check`/`--report` exit 0 (1,163,032 B < 41,943,040), `pnpm -C tools/ingest-pipeline test` 133/133, `npm run check:docs` exit 0; fixtures 100 KB, `downloads/` ignored; roadmap WI1 unticked and no commit made. payload=e7206058d1557bc5dd5045f56da24f304df70724d9edea6013cb433835aa919b ownership=whole-files

## Deferred But Adjudicated

### ODS/ODP/RTF and macro-enabled samples

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI1 names nine formats; WI5 owns ODS/ODP/RTF conversion and WI22 owns macro-enabled hostile input, and both can extend `corpus.yaml` without changing the script contract.
- Successor Required: `yes` (WI5 for ODF/RTF families, WI22 for macro-enabled samples)
