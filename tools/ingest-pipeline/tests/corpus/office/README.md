# Office / multi-format validation corpus

Pinned, reproducible sample documents for the multi-format document pipeline
(roadmap `multi-format-document-pipeline`, M0-WI1). Twelve formats, two pinned
downloads per format, and exactly one small committed fixture per format.

`corpus.yaml` + `corpus.lock.json` together are the provenance manifest: the
manifest names every source URL at an immutable revision with its license, and
the lock records the resolved size and sha256 that were actually downloaded
and reviewed. A URL is never followed at a moving branch or tag.

## Layout

```
corpus.yaml        source manifest: corpusMaxBytes + sources[{id,format,family,url,revision,license,sourcePath,maxBytes,fixture}]
corpus.lock.json   reviewed lock: sources/<format>/<id> and fixtures/<format>/<id> -> {bytes, sha256}
fetch.mjs          fetch/verify/report CLI
fetch.test.mjs     offline node:test suite (local HTTP server, no external network)
NOTICE.md          provenance for every committed fixture (origin URL, revision, license)
downloads/         full downloads, gitignored, never committed
fixtures/          one small fixture per format, committed, <= 256 KiB each
golden/            committed golden conversions, one row per fixture (see below)
```

Formats and families: `docx`, `xlsx`, `pptx` (`ooxml`); `doc`, `xls`, `ppt`
(`legacy-binary`); `odt`, `ods`, `odp` (`odf`); `rtf` (`rtf`); `html`, `md`
(`text`).

Downloads are never committed. Fixtures are committed and each one requires a
`NOTICE.md` entry; every source carries a mandatory license (the Apache POI,
nop-entropy and Apache ODF Toolkit material is Apache-2.0; the officeParser
material is MIT).

## Commands

Run from the repository root after `pnpm -C tools/ingest-pipeline install`:

```bash
# list the manifest entries
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --list

# download every entry (safe to re-run: verified files are skipped)
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --fetch [--retries 3]

# pin the reviewed source hashes (never re-pins a mismatching file)
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --record-hash

# copy the fixture entries into fixtures/ (after --fetch and --record-hash)
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --fetch-fixtures

# pin the fixture hashes once the fixture files exist
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --record-hash

# verify downloads, fixtures, lock and NOTICE entries
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --check

# per-format coverage and total bytes (exit 1 when a format is short or the cap is exceeded)
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --report

# offline tests
node --test tools/ingest-pipeline/tests/corpus/office/fetch.test.mjs
```

`--json` turns `--list`, `--check`, `--record-hash` and `--report` output into
JSON.

The corpus lives under `downloads/` (gitignored) and is capped at 40 MiB
(`corpusMaxBytes`), with at most 5 MiB per entry and 256 KiB per fixture.
Deleting `downloads/` and re-running `--fetch` restores it. Fetch retries
connection errors, timeouts, 429 and 5xx with exponential backoff
(`--retries`, default 3); a 4xx is never retried.

## Golden regression

`golden/<format>/<id>/` holds the normalized canonical artifacts of each
committed fixture, produced by `corpus-golden.mjs` (one row per fixture, the
same 12 rows as `conversion-corpus.test.mjs`):

- A converted row has `full.md`, `outline.json` and `manifest.json` (the parsed
  YAML re-emitted as canonical JSON: recursive object-key sort, array order
  preserved) and `meta.json` (`{format, target, converter, summary, html}`); the
  xlsx row additionally has `full.html` from the engine's `shtml` target.
- A refused row (html/flex-layout) is a single `outcome.json`
  (`{outcome: 'refused', code}`).
- Text is LF with exactly one trailing newline; the sum of a row's artifacts is
  capped at 64 KiB and an over-cap row fails instead of being truncated.

The "assets" golden is the manifest contract (`sha256`, `bytes`, `origin`,
`refs` per asset), not the asset bytes: `media/` is never committed.

```bash
# compare the committed tree (OOXML rows are skipped by design unless OFFICE_REAL_STACK=1)
node tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs --check

# deliberate re-baseline; the gates and the append-only REBASE.md record are mandatory
CORPUS_GOLDEN_REBASELINE=1 CORPUS_GOLDEN_REASON='<reviewed reason>' \
  CORPUS_GOLDEN_ALLOW_NEW_ROW=1 CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1 \
  node tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs --write

# read-only real-stack check of the OOXML goldens (needs nop-cli; NOP_CLI or --engine overrides)
OFFICE_REAL_STACK=1 node tools/ingest-pipeline/tests/corpus/office/probe-ooxml-golden.mjs
```

`CORPUS_GOLDEN_ROWS=<comma globs>` limits a run to matching rows
(path-segment globs: `*` never crosses `/`). A row without a golden needs
`CORPUS_GOLDEN_ALLOW_NEW_ROW=1`, and an outcome-class change
(converted <-> refused) or an artifact-set change needs
`CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1`, so deleting a row directory or flipping
a verdict cannot launder a regression. Every writing run appends one section to
`golden/REBASE.md` (date, reason, gate environment, one
`- <row>: <old outcome> -> <new outcome>` line per row); it is committed with
the goldens and never compared as a row artifact.

Stable failure codes (printed by `--check`/`--fetch` and in JSON output):
`manifest-invalid`, `http-status`, `network-error`, `too-large`,
`corpus-too-large`, `hash-mismatch`, `missing-lock`, `missing-source`,
`missing-license`, `missing-notice`.

Notes:

- A fresh format is locked in four steps: `--fetch` (download the sources) →
  `--record-hash` (pin the source hashes) → `--fetch-fixtures` (copy the
  verified fixture entries) → `--record-hash` (pin the fixture hashes).
  `--record-hash` only records a fixture hash when the fixture file exists, so
  the second pass is required; it never pins a hash for a file that is absent.
- `--check` needs the downloads present; in a fresh clone run `--fetch` first.

## Consumption by later work items

- **WI2 (format support matrix)** iterates `corpus.yaml` and opens
  `downloads/<format>/<id>.<ext>` (or the committed fixture) to record what
  converts, what loses structure and what fails, with the exact command and
  engine version per row.
- **WI3-WI5 (adapter, OOXML, legacy/ODF conversion)** use the same manifest as
  their regression input: the fixture per format is the always-available
  sample, the second download exercises a different document shape, and
  `corpus.lock.json` makes a silently changed source visible as
  `hash-mismatch` instead of a drifting baseline.
- Extending the corpus (for example macro-enabled samples in WI22) only means
  adding entries to `corpus.yaml` and re-running `--fetch`/`--record-hash`; the
  script contract does not change.
