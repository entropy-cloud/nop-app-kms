# Runtime Knowledge Ingestion

Owner doc for turning a running NOP application into analyzed knowledge: runtime capture, deterministic preprocessing, cross-artifact analysis, and the secret-handling contract for stored artifacts.

## Purpose

A running NOP application is the authoritative view of what a user can actually reach: the site map after role filtering, the page model after i18n and permission transforms, and the platform models loaded by that deployment. This document defines how KMS captures that surface without becoming a second runtime, and how the captured material is normalized before any AI analysis.

The design follows three rules:

1. **Raw material first.** Every response is stored with its source, size, hash, status and truncation facts before interpretation.
2. **Deterministic preprocessing second.** Normalization, flattening, cross-referencing and structural validation are replayable tools, not model judgment.
3. **AI analysis last.** AI consumes the preprocessed artifacts and must not invent fields that the capture did not contain.

Version-specific parsers are deliberately absent. NOP resources evolve additively; incompatibilities are expressed by `x:schema` and Delta paths, and the analyzer keys on those structural markers instead of a global version number.

## Sources

| Surface | Endpoint | Notes |
| --- | --- | --- |
| Login | `POST /r/LoginApi__login` | Bearer token; no credentials are stored. |
| Site map | `POST /r/SiteMapApi__getSiteMap` | Optional `siteId`/`locale`; role-filtered for the principal. |
| Page model | `POST /r/PageProvider__getPage` | Per sitemap url; i18n and permission transforms applied. |
| Page source | `POST /r/PageProvider__getPageSource` | Same model before i18n resolution; may fail on duplicate YAML keys. |
| Runtime introspection | `POST /r/NopActuator__<endpoint>` | Optional; gated by `nop.actuator.enabled` plus per-endpoint switches and admin roles. |

The site map is a menu-reachable surface, not the full VFS inventory. A capture must record that scope explicitly; comparing it with a static export is a separate question with a different denominator.

## Workdir Contract

Runtime material lives under a gitignored machine workdir (`analyzed/<app>-runtime/`). The durable, reviewable artifacts are the tools and their tests, not the captured bytes.

```text
<output>/
  README.md                 how the snapshot was produced
  manifest.json             source, counts, per-page hashes, failures, actuator status,
                            security decisions; corpus markers (pipeline/packageKind)
  sitemap.json              SiteMapBean payload
  sitemap-summary.json      flattened resources
  validation-report.json    structural smoke validation
  pages/**/*.page.json      resolved page model per url
  pages/**/*.page.source.json   unresolved page model (optional)
  actuator/*.json           optional introspection payloads
  runtime-analysis.json     cross-reference report
  runtime-analysis.md
  runtime-diff.json         optional comparison with a baseline
  runtime-diff.md
```

`manifest.json` is the authoritative index of what was captured. A sitemap resource is not a captured page: consumers must not infer capture status from the sitemap list.

The manifest carries the corpus markers consumed by `tools/knowledge-query`:
`pipeline: runtime-capture-v1` and `packageKind: runtime`. A workdir with those
markers is a knowledge-query package root; a capture without them is still a valid
capture but is not indexed as runtime knowledge.

## Pipeline

1. **Capture** (`tools/ingest-runtime.mjs`): login (or `--no-login` for an anonymously reachable instance), site map, page models, optional page sources and actuator endpoints. Failures are recorded per item; one bad page does not abort the run.
2. **Normalize** (same tool): unwrap the REST envelope, deduplicate the `children`/`resources` forest by resource id, mirror VFS paths to files, and write hashes.
3. **Classify and redact** (`tools/secret-scan.mjs`): every artifact written by the runtime pipeline is classified before it reaches disk. Capture payloads go through `writeSecureJson`, the rendered README is asserted clean, and the analysis/diff outputs of `analyze-runtime`/`compare-runtime` are classified through the same contract (JSON via `writeSecureJson` with strict refusal, markdown asserted with `assertNoSecretShapes`). Decisions from the capture land in `manifest.security`.
4. **Cross-reference** (`tools/analyze-runtime.mjs`): resolve each page to application source files, `.flux.yaml` twins, entity names, model modules and ORM tables; infer module short-code aliases from the source tree instead of hard-coding them; derive role exposure, resolved-vs-source i18n deltas and source-YAML fallbacks for failed page sources.
5. **Compare** (`tools/compare-runtime.mjs`): diff two captures by page inventory, page/source hashes, capture status, sitemap resources and actuator availability.
6. **Index** (`tools/knowledge-query`): a runtime workdir becomes a package of FTS5 chunks (see below); a failed page makes the run explicitly incomplete and a quarantine refuses the package.
7. **Validate**: structural smoke in KMS; flux compilation in nop-chaos-flux; browser behavior in nop-app-erp Playwright. KMS does not claim the later layers.

## Identity And Provenance

- Artifacts are identified by content hash plus source url; the manifest records both.
- Symbol identity is owned by nop-code. KMS consumes `symbolKey`/`symbolId` and never mints a second symbol identity or re-derives IDs from names.
- Unstable or missing upstream IDs are recorded as gaps, not repaired locally.
- Every derived record keeps a backlink to the capture file and the original resource path.

## Secret Scanning And Redaction

Upstream redaction is defense in depth, not a substitute for the consumer's own rules. KMS owns the rule set and the redaction decision for stored artifacts.

- **Implementation**: `tools/secret-scan.mjs`, rule set version `secret-rules-v1`.
- **Rule classes**: sensitive key names (`SEC-KEY-PASSWORD`, `SEC-KEY-SECRET`, `SEC-KEY-TOKEN`), value shapes (`SEC-VALUE-PEM-PRIVATE-KEY`, `SEC-VALUE-JWT`, `SEC-VALUE-BEARER`, `SEC-VALUE-CONNECTION-STRING`) and high-entropy strings (`SEC-VALUE-HIGH-ENTROPY`).
- **Allowlist**: `ALW-HEX-DIGEST`, `ALW-UUID`, `ALW-SEMVER` (content hashes and identifiers that look random) and `ALW-KEY-PAGINATION-TOKEN` (`nextToken`-style cursors). Allowlisted matches are recorded with decision `allow`, never silently dropped.
- **Decision levels**: `allow` (store as-is), `redact` (replace the value, keep the key and a marker), `drop` (remove the field), `quarantine` (refuse to index until a human rules).
- **Defaults**: high-confidence secret shapes (PEM/JWT/bearer/connection string) are `quarantine`; sensitive key names are `redact`; high-entropy alone is `allow` (advisory) because it is a heuristic, not proof. A shape rule outranks a key-name rule, so a JWT under `token` is quarantined rather than merely redacted.
- **Fail closed**: an unclassified match with high confidence is quarantined, not stored silently.
- **Decision record**: the manifest stores the rule version, per-file decision counts and, for every quarantine, `{file, path, ruleId, valueSha256}`. Redacted and advisory matches are counted per file; the original value is never written to logs or reports. The `manifest.json` entry covers the manifest body before the `security` block is attached, so rescanning the final file yields a few extra advisory matches from that block itself.
- **Scope**: sitemap roles/permissions, page props, actuator config/beans/model content, the rendered capture README and the analysis/diff reports are all in scope.
- **Transport**: credentials come from environment variables (`ERP_USER`/`ERP_PASSWORD`) or `--token`, never from CLI defaults or committed config.

The manifest block is:

```text
security: {
  rulesVersion, scannedFiles, matches,
  decisions: {allow, redact, drop, quarantine},
  quarantined: [{file, path, ruleId, valueSha256}],
  files: [{file, matches, decisions}],   # only files with matches
  cleanFiles
}
```

A `quarantine` entry blocks knowledge-query indexing for that capture until a
human rules: the runtime package is refused (it is not upserted), the index run
reports the package as failed and `indexComplete` is false. It is not cleared by
an operator flag.

## Actuator Capture

`--actuator` is opt-in and capabilities-driven (`ACTUATOR_ENDPOINTS` in
`tools/ingest-runtime.mjs`): `capabilities` is requested first, and only endpoints
the payload reports as enabled are called. Registry entries carry the request body
and output file (`models`, `model`, `beans`, `config`, `graphqlSchema`,
`graphqlOperations`, `vfs`); `model` requires `--model-path` and is recorded as
`skipped` without it.

Each endpoint's manifest entry is
`{status, file, bytes, sha256, errorCode}` plus optional
`truncated`/`hasMore`/`warnings` (captured payload), `error` (failure text) or
`reason` (skipped endpoint). Status is one of:

| Status | Meaning |
| --- | --- |
| `ok` | payload captured (may still be `truncated`/`hasMore`; both are recorded) |
| `unsupported` | endpoint does not exist in this deployment (`unknown-biz-obj-name`, `not-supported`) |
| `gated` | endpoint exists but is switched off (`feature-disabled`) |
| `forbidden` | endpoint exists but the principal lacks the role (`permission-denied`, `no-auth`, 401/403) |
| `skipped` | a required request input was not supplied |
| `failed` | malformed/truncated-beyond-recovery payload or any other error |

Absence of an endpoint never changes sitemap or page results.

## Knowledge Query Corpus Layout

`tools/knowledge-query/src/runtime-corpus.ts` projects a runtime workdir into FTS5
chunks. Backlinks use `<capture file>#<JSON pointer>` so every statement can be
trace-checked against the machine workdir.

| Chunk kind | Unit | Backlink source |
| --- | --- | --- |
| `runtime-summary` | capture metadata, counts, security decisions, role totals | `manifest.json` |
| `runtime-page` | one sitemap page resource: url, module, entity, ORM table, source files, roles/permissions, i18n delta | `sitemap-summary.json#/resources/<n>` |
| `runtime-finding` | one finding: page-source failure (+ source fallback), module mismatch, unresolved source, validation error code, dev-profile auth warning, i18n totals | the report file and pointer that produced it |

Indexing a runtime package is reported incomplete (`indexComplete:false`) when any
captured page failed. A failed page source keeps the resolved page usable and stays a
finding, not a block. A quarantined secret match refuses the whole package before any
chunk is written. The chunks are indexed for the failed-page case, but the
incompleteness is explicit in the run summary instead of being a silent partial
knowledge surface.

## Version-Neutral Evolution

- Consumers read by field name and tolerate unknown fields; no parser branches on an application version.
- `x:schema` is the model-format discriminator; Delta paths are the resource-override discriminator.
- Endpoint availability is read from actuator `capabilities`, never hard-coded.
- A schema change is handled by adding a normalization rule with a fixture, not by forking the whole pipeline.
- A capture that predates a field remains valid: absent is recorded as absent, not defaulted.

## Availability And Degradation

| Condition | Behavior |
| --- | --- |
| Actuator absent or gated off | Record the error; sitemap/page capture continues. |
| Page source fails | Record per-page error; resolved page remains usable. |
| Sitemap entry has no page url | Keep it in the summary; do not invent a page. |
| Login fails | Abort with a usage/auth error; no partial workdir is claimed complete. |
| Truncated response | Record the limit and truncation warning; never treat it as complete. |

## Non-Goals

- Not a replacement for nop-chaos-flux compilation or Playwright E2E.
- Not a second authorization system; sitemap output is not an auth proof.
- Not a code indexer; Java symbol identity and code graph belong to nop-code.
- Not a secret vault; captures must not retain credentials.
- Not a version-specific compatibility layer for old NOP releases.

## Related

- `docs/analysis/2026-12-20-2115-runtime-sitemap-page-actuator-capture.md` - first capture, NopActuator findings, ID discussion.
- `docs/analysis/2026-12-21-0633-nop-code-symbol-id-stability.md` - symbol identity research and recommendation.
- `docs/context/project-context.md` - verification commands and technical baseline.
