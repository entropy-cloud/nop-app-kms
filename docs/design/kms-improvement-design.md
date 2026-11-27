# KMS Improvement Design

## Purpose

Define the capability layer for `nop-app-kms` as it grows from one PDF corpus into an **internal
company knowledge base organized into subdomains, each served by one unified index**. The design
closes gaps identified in `docs/analysis/2026-11-27-1300-kms-vs-bisheng-wiki-graph-ecosystem.md`
and aligns with the Library Registry target already owned by
`docs/architecture/knowledge-query.md`.

Owner boundaries: canonical operation registry and `ApiResponse` rules live in
`docs/architecture/api-response-conventions.md`; library registry, storage and query-pipeline seams
live in `docs/architecture/knowledge-query.md`; this document owns the subdomain capability
contracts and their sequencing.

## Product Shape And Non-Goals

Target shape: a company-internal KB with several subdomains (for example product specs, finance
rules, HR policy). Each subdomain has a stable id, a registered corpus, its own unified index,
its own query/analysis profile, and its own access boundary. Agents ask questions through one
canonical API; the service routes the question to the right subdomain before retrieval and answers
with provenance grounded in that subdomain's documents.

In scope: subdomain registry and scoped operations, front-door routing, per-subdomain access
visibility, change/version governance, per-subdomain telemetry and cost attribution, deterministic
cross-references, and an evidence-location discipline.

Explicit non-goals, with rationale:

- **General document management / authoring source documents**: an existing product boundary.
- **Full enterprise identity stack** (OpenFGA ReBAC, tenant trees, self-service role delegation):
  department-level visibility is in scope; a complete IAM product is not.
- **Distributed storage backends today**: SQLite remains the first adapter; a seam is created only
  when a second subdomain actually requires a different backend.
- **GraphRAG community summaries / global synthesis**: normative subdomains need precise sections
  and identifiers more than corpus-wide themes.
- **Java server implementation**: no Java source exists in this repository. Java is a later
  version; the wire contract is already language-neutral.
- **Bitemporal `as-of` claim queries and answer-output quarantine**: deferred until a concrete
  consumer exists.
- **Tier promotion driven by query hits**: requires a query→pipeline feedback store; future
  experiment only.

## Stable Rules

- All additions are **additive**. Frozen legacy `/search`, `/v1/*` and golden fixtures do not change.
- The `analyzed/<target>/` workdir stays the sole source of truth in each subdomain; indexes are
  disposable projections.
- A request names a subdomain and **can never widen** into another subdomain's scope. Routing and
  scope decisions happen before retrieval.
- Deterministic behavior is the default; LLM-assisted steps are opt-in, budgeted, and reported.
- Telemetry and cost records never carry document text, query text, or secrets.
- Every operation follows `/r/{BizObj}__{method}` + `ApiResponse` + `@selection` from
  `docs/architecture/api-response-conventions.md`.

## 1. Subdomain Registry And Unified Index

A **subdomain** is a library record as defined in `docs/architecture/knowledge-query.md`:
`id`, `name`, `storage`, `layout`, `profile`, `access`, `index`. Registry definitions start as
versioned YAML; a DB-backed registry is the migration target.

Each subdomain owns exactly one unified index (`index-data/<library>/kb.sqlite`) holding all of its
documents' chunks, claims, and FTS/vector projections. Cross-subdomain federation is a later
capability; the first version answers from one subdomain at a time.

Canonical operations take an explicit `library` field. `parseSearchRequest`, the scope map, and
the golden fixtures must prove that omitting or forging the library cannot access another
subdomain's index. `KnowledgeQueryApi__libraries` lists the subdomains visible to the caller;
`__libraries` and `__route` are library-selection operations and are exempt from the `library`
argument. Every other operation, including graph navigation and claim queries, is scoped to the
named library; v1 publishes no cross-library graph edges.

A question that spans two subdomains is **not answered partially**: the router returns
`unsupported` with a stable code (`nop.err.kq.route.multi-library`) and no index call. Federated
cross-subdomain answering is deferred; the explicit refusal prevents silent mixing of unrelated
policies.

## 2. Front-Door Routing

Front-door routing is a core capability: a cheap decision step chooses the target subdomain and
whether retrieval is needed, before any store is touched.

- `route` scores the question's lowercase word tokens against each registered subdomain's name and
  description with a fixed stopword set. A winner needs a score of at least 2 and a lead of at least
  2 over the runner-up; two comparable winners are `unsupported`, and no match is `out-of-scope`.
- `scope` reports `in-scope` when the routed subdomain has outline/profile metadata (its summary can
  answer without retrieval), `needs-retrieval` when retrieval is still required, `out-of-scope` when
  nothing matched, and `unsupported` when the question spans two subdomains. Out-of-scope and
  unsupported decisions make zero index calls.
- `KnowledgeQueryApi__route` exposes this decision with `@selection`. The decision provider is
  injectable; the deterministic scorer is the fallback when it is absent or throws
  (`method=fallback`). Every route records `latencyMs` and `indexCallsSaved` in one `stage=route`
  telemetry event. Federated cross-subdomain answering stays deferred.

## 3. Per-Subdomain Access Visibility

The `requiredRpcScope` operation scopes are extended with a resource-level check tied to each
subdomain's `access` record: operation + subdomain + identity → `allow | deny | require-approval`.
`checkVisibility` runs inside `/r/` dispatch after the library argument is resolved, so a token that
passes the scope gate still cannot widen into a hidden subdomain; `__libraries` and `__route` filter
candidates with the same verdict. Deny maps to `nop.err.kq.policy.denied` and require-approval to
`nop.err.kq.policy.approval-required` (both HTTP 403), with a stable-key YAML workitem under the
library workdir for the latter. The default policy (`access.default` absent, a legacy boolean, or
`allow`) allows every operation, so the single-user behavior is unchanged. Department scoping is the
first real policy; full ReBAC is a later migration.

## 4. Change Governance Per Subdomain

### Compile fingerprint

Every index build records `compile_fingerprint`, `compile_inputs`, `compile_build_id` and
`chapter_hashes` in `index_meta` — on both the incremental path and the atomic rebuild path. The
fingerprint is sha256 over fixed-order JSON of `sourceHash` (sorted document targets, chapter
sidecar `sha256` values and state content versions), `pipelineVersion` (`PIPELINE_ID`),
`splitConfigHash` (`max-chunk-chars`, `chunk-overlap`, `fts-tokenizer`), `promptHashes` (sorted
ingest prompt files, empty when the directory is absent) and `configSubsetHash` (query-relevant
config). Embedding model/dimension drift stays pinned in its own `index_meta` keys.

`KnowledgeQueryApi__compileStatus` reports `unchanged | changed | drift | incomplete` with named
inputs and the build/generation id so a caller can tie a verdict to a specific disposable index.
`changed` names exactly one differing input; `drift` names two or more. Missing metadata yields
`incomplete` rather than an exception. The whole subdomain index is invalidated on non-embedding
config drift; tier-shaped reuse appears only when re-embedding cost becomes measurable.

The full claim stack starts when a subdomain tracks at least two versions of the same manual or
requires fact-level stale detection. Below that threshold, the page/chapter hash diff satisfies
change management without generating claims.

### Evidence and claims

The canonical evidence text is the page section in `analyzed/<target>/conversion/full.md` delimited by
`<a id="pdf-page-N"></a>`; the ingest-side `pdfio.pageText()` is not canonical. Evidence URI:
`analyzed://<target>/pdf-page-<N>#chars=<a>-<b>`, resolved by anchor, character range, and
`textHash`. The exact→normalized→fuzzy(0.8)+number-guard sequence is shared as
`docs/skills/common/evidence-matching.md`.

`tools/knowledge-query/src/evidence.ts` implements the URI contract now: `body` is the untrimmed raw section between the
`</a>` of its page anchor and the next `<a id="pdf-page-`; `chars=a-b` are 0-indexed offsets into
that body (`a` inclusive, `b` exclusive); `textHash` is the full 64-hex sha256 of the body's UTF-8
bytes. `resolveEvidenceUri` confines the resolved target to the supplied library corpus root,
returns explicit `unresolved` reasons (never a neighboring page), and reports `verified:false` when
the caller omits `textHash`; `matchEvidence` delegates to
`tools/knowledge-query/src/deepsearch/verify.ts`. The byte
contract lives in `docs/skills/common/evidence-matching.md` so the ingest package can reimplement
it without a cross-package import.

`claims.yaml` holds atomic propositions with stable `claimKey`, `statement`, `evidence[]`,
`status` (`proposed|confirmed|conflict|stale|retracted`), `label` (`EXTRACTED|INFERRED|AMBIGUOUS`
with scores 1.0/0.5/0.2), `source`, and `compileKey`. Claims are generated from page/chapter body
text with a locate-before-write gate; summaries are never evidence. `tools/ingest-pipeline/src/core/claims.mjs`
re-implements the pinned byte contract independently: it hashes the untrimmed anchor-delimited body
as full 64-hex sha256 and checks `chars=a-b` as 0-indexed offsets before S6 reads `acceptance.yaml`.
A changed evidence hash marks the claim stale; without a ruling at
`decisions/claim-ruling-<claimKey>.yaml` (`status: accepted|rejected`) the gate halts with guidance,
a `claim-stale` workitem, and an ordered per-page queue at `<workdir>/workitems/claim-rework.yaml` (sorted by
page, then stable claim key). A recorded ruling lets the unchanged acceptance path proceed.
`KnowledgeQueryApi__claims` exposes the claims; `KnowledgeQueryApi__lineage` resolves a caller's
`claimKey` or `uri` into claim→evidence URI→page span chains with explicit `missing` and `stale`
objects, confined to the selected library's corpus root. The `claim` chunk kind is opt-in per
subdomain.

The full stack is enabled by `features.claims: true` in the subdomain's registry record;
libraries without the flag produce byte-identical chunks and have no claim chunks. The operator
records the entry-condition note in `features.entryCondition` (a second manual version of the same
manual or a fact-level stale-detection need); enabling the flag without that note logs a warning.
Claim chunks hydrate `chapterFile` from the evidence URI's `target` and `pdf-page-<N>`, so only
claims whose quoted span resolves in `analyzed/<target>/conversion/full.md` of that same library are indexed.

For single-version subdomains, `chapter_hashes` plus the live sidecar `sha256` values give a
deterministic `changed` / `added` / `removed` chapter diff through `__compileStatus.chapterDiff`;
no claim generation or new artifact file is involved. Full claims are introduced when subdomains
must track multiple manual versions.

## 5. Cross-References And Typed Graph

Deterministic extraction of `SEE`, `REFER TO`, `CHAPTER`, `APPENDIX`, and section numbers from
chapter bodies produces `graph-proposed.yaml` per document. A relation registry declares typed
endpoints, `domain`, `range`, and `subclass_of` closure only when subdomains start sharing entities;
the first version uses the existing `EDGE_KINDS` and `graph.ts` DTOs. Invalid edges go to
`decisions/`. Published edges extend the curated concept map. The graph remains a navigation and
ranking channel with the existing seed budget; bitemporal `as-of` is deferred.

`tools/knowledge-query/src/crossrefs.ts` implements a fixed mapping using only the existing
`EDGE_KINDS`: `SEE`/`REFER TO` → `relates-to`, and `CHAPTER`/`APPENDIX`/section-number containment →
`parent-of`; marker text is kept in `evidence` and unresolved targets are recorded under
`decisions/` rather than guessed. `publishProposals` writes validated, deduplicated,
library-tagged edges to `<libraryCorpusRoot>/graph-published.yaml` and drops cross-library
proposals in v1. `GraphEdge` carries an optional `library` tag preserved by `loadFullGraph`;
`loadLibraryGraph` merges the curated map with the library's publication and filters to
`edge.library === library || edge.library == null`. The existing `__graphNeighbors`/`__graphPath`
operations take an optional `library`, keeping their global behavior when it is omitted. Published
`relates-to`/`parent-of` edges are outside `SEED_EDGE_KINDS`, so `graphSeedDocs` output is unchanged
and navigation — not seeding — surfaces them. A relation registry with `domain`/`range`/
`subclass_of` closure and bitemporal `as-of` remain deferred.

## 6. Telemetry And Cost Attribution Per Subdomain

Events and cost records live in `telemetry/<library>/` outside the disposable index root, with
rotation, retention, concurrent append and replay idempotency keyed by `id`.
`events.jsonl`: `{id,ts,traceId,spanId,operation,library,stage,event,outcome,detail}`.
`cost.jsonl`: `{traceId,library,stage,model,inputTokens,outputTokens,ms,outcome}` with explicit
zero-cost rows for deterministic stages. Both pass through JSON-aware `redact()`.
`KnowledgeQueryApi__events` and `KnowledgeQueryApi__cost` expose them through `@selection`, which
supports per-subdomain chargeback and incident review. Trace context stays in `debug`; no
standalone `__trace` operation.

## 7. Storage Seam And Java Contract

A thin `Store` seam is extracted only when a second subdomain needs a different backend; a grep
gate then proves no direct DB calls outside the adapter. With one SQLite backend today, the seam
must not gate routing or registry work.

No Java source exists in this repository. A future Java implementation must satisfy the same
canonical operations, DTOs, error codes, and index/workdir formats; conformance tests are written
when Java source actually exists, not as a stub.

## 8. Verification

Verification commands and fixtures are owned by `docs/context/project-context.md`. Plan-level proof
must include: per-subdomain scope isolation tests, router correctness and zero-index-call proof for
out-of-scope questions, drift matrix, evidence-URI resolvability and quote-fidelity corpus, event
content scan, cost reconciliation against injected calls, and golden wire-contract non-regression
for each new operation. The COBOL benchmark in the analysis report is a manual study, not an
automated baseline.
