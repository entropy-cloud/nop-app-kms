# Office / multi-format validation corpus

Pinned, reproducible sample documents for the multi-format document pipeline
(roadmap `multi-format-document-pipeline`, M0-WI1). Nine formats, two pinned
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
```

Formats and families: `docx`, `xlsx`, `pptx` (`ooxml`); `doc`, `xls`, `ppt`
(`legacy-binary`); `odt` (`odf`); `html`, `md` (`text`).

Downloads are never committed. Fixtures are committed and each one requires a
`NOTICE.md` entry; every source carries a mandatory license (all three upstream
repositories are Apache-2.0).

## Commands

Run from the repository root after `pnpm -C tools/ingest-pipeline install`:

```bash
# list the manifest entries
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --list

# download every entry (safe to re-run: verified files are skipped)
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --fetch [--retries 3]

# pin the reviewed hashes (never re-pins a mismatching file)
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --record-hash

# copy the fixture entries into fixtures/ (after --fetch and --record-hash)
node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --fetch-fixtures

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

Stable failure codes (printed by `--check`/`--fetch` and in JSON output):
`manifest-invalid`, `http-status`, `network-error`, `too-large`,
`corpus-too-large`, `hash-mismatch`, `missing-lock`, `missing-source`,
`missing-license`, `missing-notice`.

Notes:

- `--record-hash` pins a verified download; for a fixture entry it also pins
  the expected copy hash (the fixture is a byte copy of its source), and
  `--check` confirms the real fixture file against it.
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
- Extending the corpus (for example ODS/ODP/RTF in WI5 or macro-enabled
  samples in WI22) only means adding entries to `corpus.yaml` and re-running
  `--fetch`/`--record-hash`; the script contract does not change.
