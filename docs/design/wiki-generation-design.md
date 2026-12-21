# Wiki Generation Design

## Purpose

Define the artifact contracts and pipeline for `nop-app-kms` to compile source material into navigable, evidence-grounded wiki pages. This is the machine side of L3 "Wiki collaboration": generated pages are drafts; humans review and publish deltas. The analyzed workdir stays the sole source of truth; wiki pages are rebuildable projections.

Owner boundaries: canonical operations and `ApiResponse` rules live in `docs/architecture/api-response-conventions.md`; library registry, storage and query-pipeline seams live in `docs/architecture/knowledge-query.md`; evidence byte semantics live in `docs/skills/common/evidence-matching.md`. This document owns the wiki artifact layout, generation pipeline, compile key, and trust states. The analysis basis is `docs/analysis/2026-11-28-1000-wiki-generation-deep-analysis.md`.

## Product Shape And Non-Goals

The wiki generation layer accepts two source kinds through one pipeline:

- `pdf-corpus`: consumes an `analyzed/<target>/` workdir; evidence resolves through the existing `analyzed://` URI.
- `git-repo`: consumes a source repository at a pinned commit; evidence resolves through `repo://<repo>@<commit>/<path>#Lx-Ly`.

Both produce the same page-set contract and pass the same gate. The generator never decides what is published: pages land as drafts, enter an under-review area, and become visible to query consumers only after a human ruling and a deterministic publish step.

Explicit non-goals:

- **A second retrieval stack**: embedding/RAG stays in the query service; the generator does not create a vector index.
- **Whole-corpus indiscriminate coverage**: page count follows the evidence surface; no per-directory page quota.
- **GraphRAG community summaries or global synthesis**: normative manuals need precise sections and identifiers, not corpus-wide themes.
- **Interactive Q&A or hosted wiki product surface**: generation is an operator capability; reading is served through the existing query API and MCP.
- **Full IAM / multi-tenancy**: library visibility rules in the owner doc apply; no new identity product.
- **Java server implementation**: contracts stay language-neutral; no Java stub.

## Stable Rules

- `analyzed/<target>/state.yaml` remains the sole source of truth; wiki artifacts are disposable and rebuildable from it or from the pinned repository state.
- Generated pages are never hand-edited. Human contributions live in `overrides/` and are merged only at publish time.
- Every factual assertion carries a resolvable evidence anchor. Summaries are never evidence.
- A model writes narrative only. Provenance, trust stamps, indexes, and compile state are written by deterministic tools.
- The gate is deterministic: failure opens an exit-2 workitem with an ordered rework queue, never an implicit retry.
- Finding-code epistemic classes are registered in `tools/wiki-gen/lib/check.mjs`; the gate's blocking surface is owned by `docs/design/knowledge-surface-epistemics.md` §5 and is not restated here.
- Page completion records (fingerprint, version, owner, run, trust) have exactly one home: `wiki-state.yaml` inside the target's wiki directory. Run progress has exactly one home: `<wiki>/meta/run.json` in the same directory. The queue only snapshots a baseline from `wiki-state.yaml`; it is not a second status ledger.
- New canonical operations are additive; frozen legacy routes and golden fixtures do not change.
- Only transient provider failures (`LLM_TIMEOUT`, `LLM_CONN`) retry, at most once (two attempts total); the final thrown code is the last transient code observed. Gate findings, HTTP errors, JSON/protocol errors and narrative defects are never retried. Each retry emits one cost row on the unchanged `TelemetryCost` contract.
- `--max-pages` and `--max-tokens` are preflight checks: a breach writes an ordered `<target>/workitems/wiki-cost-cap.yaml`, exits 2 and writes no drafts. Caps never change gate severity or turn a failing gate green.
- Lint is an advisory layer beside the deterministic gate: `LINT*` findings are always warnings, lint writes no artifacts and never escalates a finding to a gate error.

## Artifact Layout

```
<corpusRoot>/wiki/<target>/
  PLAN.yaml          # page-set contract: locked paths, titles, chapter/mechanism/module/topic role, evidence surface, relatedPages, instructions, quickstart routing, page budget
  wiki-state.yaml    # version, source kernel, compileKey, per-page inputs/fingerprints/version/owner/run/trust
  meta/run.json      # one durable run: ordered page jobs, status and attempt log
  meta/snapshots/    # per-active-page draft/state bytes for failed-submit restore
  pages/*.md         # generated pages, never hand-edited
  claims.yaml        # atomic propositions with stable claimKey and evidence[] carrying uri + textHash/contentHash versions
  index.md           # deterministic projection of PLAN.yaml
  under_review/      # quarantine for generated drafts awaiting ruling
  overrides/*.md     # human deltas; merged at publish time only
  decisions/               # claim rulings (confirm|revise|retract), page rulings and review diffs
  subdomains.yaml          # optional operator-authored semantic planner config (versioned chapter groups)
  workitems/               # ordered gate rework queue
```

Trust states: `draft → reviewed → published`. Conflict or invalidation yields `conflict` or `stale`, matching `claim.status`. The per-page completion record `{fingerprint, pageVersion, completedBy, completedRunId}` lives only in `wiki-state.yaml`; a crashed run resumes from the ordered queue in `<wiki>/meta/run.json`, using that record as the baseline, instead of regenerating the whole set.

A page ruling is a human file `decisions/page-ruling-<safe-key>.yaml` carrying `{status: approved|rejected, reviewer, claimRefs[]}`. The `review` verb reads that file, re-runs the gate over `under_review/`, and stamps `trust: reviewed` atomically only on approval plus a clean gate; the agent never writes a ruling. A missing, invalid, rejected, unsafe-key or dirty-gate case refuses without changing trust. `buildReviewDiff` writes `decisions/<page-key>-review.md` showing draft vs published content, changed evidence anchors and claims needing a ruling. Both operations use `wiki-state.yaml` as the single trust home; no parallel status ledger.

## Evidence Anchors

- PDF: `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>` with the full 64-hex `textHash`; resolved by the existing byte contract.
- Repository: `repo://<repo>@<commit>/<path>#Lx-Ly`; the generator resolves the pinned file before writing and the gate re-checks every line range in full. Unresolvable remote links degrade to repository-relative links and are recorded in `workitems/`, never silently dropped.

Anchor verification reports `intact | moved | changed | missing | unverified`. `moved` may be relocated within a controlled similarity threshold and the relocation is recorded; `changed` and `missing` enter the rework queue. Every generated claim carries a stable `claimKey = sha256(pagePath + '\n' + normalizedStatement)` truncated to a safe key, plus an evidence version (`textHash` for `analyzed://`, `contentHash` for `repo://`); unchanged statements keep their keys while evidence drift is detected as a stored-vs-current version difference. Humans rule sparsely on claims with `confirm | revise | retract` in `decisions/claim-ruling-<claimKey>.yaml`; `confirm` keeps stored text, `revise` applies a reviewed statement with gate-located evidence, `retract` removes the claim, and all other fields are retained by code. `verifyClaims` also accepts legacy `accepted | rejected` on stale claims. The `verified` stamp is written by the gate tool, never by a model.

## Generation Pipeline

| Stage | Name | Responsibility | Determinism |
| --- | --- | --- | --- |
| G0 | Parameter ruling | Source shape, output directory, link basis, page budget | deterministic; shape confirmed by operator |
| G1 | Scan and discovery | Outline, chapter index, fan-in, import graph, file inventory; intermediate results land on disk | fully deterministic |
| G2 | PLAN contract | Lock page paths, titles, roles, evidence surface, `relatedPages`, instructions and quickstart routing; declare coverage gaps for ungrouped entries | deterministic fallback, or operator-authored `subdomains.yaml` subject to shape confirmation |
| G3 | Page generation | locate-before-write; every assertion anchored; symbol-level diagrams; real excerpts; bounded page concurrency (default 1, capped at 8) with per-page cache decisions | LLM narrative inside a deterministic template; results applied in input order so state bytes match sequential output |
| G4 | Gate | Link reachability, diagram parse with graceful degradation, full line-range check plus seeded assertion sampling, density warnings, index/state consistency, compileKey comparison | fully deterministic; exit-2 workitem on failure |
| G4.5 | Review | Read a human page ruling, re-run the draft gate, atomically stamp trust `reviewed` only on approval plus a clean gate, and emit a human-readable review diff | fully deterministic; refusal is trust-read-only |
| G4.6 | Lint | Report orphan pages, missing cross-references, unanchored concepts and contradictory claims as advisory `LINT*` warnings, exposed in the `--json` code array | fully deterministic and read-only; never a gate error or a write |
| G5 | Publish | Trust promotion, human delta merge, opt-in `wiki` chunk kind in the index, event and cost accounting | deterministic with human ruling |

A completed page is a durability boundary: generation resumes from the ordered queue in `<wiki>/meta/run.json`, regenerating only pages whose recorded fingerprint or artifact no longer matches.

## Compile Key And Invalidation

```
compileKey = sha256( fixed-order JSON of {
  sourceKernelHash,        # PDF: chapter/state content versions; repo: commit or tree hash
  pipelineVersion,
  promptHashes,
  templateHash,
  configSubsetHash,
  evidenceResolverVersion
} )
```

`KnowledgeWikiApi__wikiStatus` reports the recorded `compileKey` and `sourceKernel` alongside published page count and trust distribution. Compile drift classes (`source | pipeline | prompt | template | config | resolver`) are evaluated by the deterministic gate (G4), not by a canonical operation: one changed class yields `changed`, two or more yield `drift`, missing metadata yields `incomplete`. This key is distinct from the query index `compile_fingerprint`; index stability does not imply wiki validity.

Page-level `inputs → fingerprints` selects affected pages. A cache hit also requires every previously written artifact to still exist, so a manually deleted page is not treated as current. When affected pages exceed 20% of the set, G2 re-plans. Stale pages and claims enter `<target>/workitems/wiki-rework.yaml` in page order; without a `<target>/decisions/` ruling they block G5. Relocated anchors are applied mechanically without a ruling. Parallel G3 results are applied in input order to keep state and sidecars byte-stable. Page fan-out is bounded (default 1, capped at 8); generation itself performs no writes, so every bounded concurrency converges byte-for-byte with a sequential run.

## Interfaces

- CLI (operator-only): `node tools/wiki-gen/cli.mjs check --wiki <dir>`, `verify-evidence --wiki <dir> [--repo <dir>]`, `plan --source <corpus|repo> --root <dir> --wiki <dir> --confirm-shape [--taxonomy <path>]`, `generate --wiki <dir> [--page <path>] [--corpus-root <dir>] [--repo <dir>] [--run-id <id>] [--completed-by <name>] [--library <id>] [--telemetry-root <dir>] [--provider llm|deterministic] [--config <path>] [--max-pages <n>] [--max-tokens <n>] [--concurrency <n>]`, `lint --wiki <dir>`, `next-page --wiki <dir>`, `submit-page --wiki <dir> --page <path> [--ok|--fail] [--reason <text>|--result <json>]`, `resume --wiki <dir> [--corpus-root <dir>] [--run-id <id>] [--provider llm|deterministic] [--config <path>]`, `finish --wiki <dir>`, `publish --wiki <dir> --library <id> [--telemetry-root <dir>]`, `review --wiki <dir> --page <path> [--ruling <path>]`, `reconcile --wiki <dir> [--repo <dir>]`, `status --wiki <dir>`. Every verb except `plan` accepts `--json` for a stable `{verb, ok, exitCode, ...}` envelope with sorted finding-code arrays; default text output and exit codes stay byte-identical. Generation, checking, review and publication are operator CLI verbs only; no canonical operation or MCP tool triggers them. `--provider` defaults to `deterministic`; the default path stays offline and byte-identical.
- LLM narrative provider (opt-in): `tools/wiki-gen/lib/llm-provider.mjs` exports `createLlmProvider(modelConfig, {fetchImpl, prompts, onRetry, retryTelemetry})`, which posts to the configured endpoint's `/v1/chat/completions` with a system message plus a stable `userPrefix` and a per-call `userData` payload. Response handling strips an optional code fence, parses strict JSON, and enforces `assertNarrative` with stable error codes. Transient transport failures retry at most once through `onRetry`, which receives a row on the unchanged cost-ledger contract; non-transient codes are terminal. The provider is built only when `generate --provider llm` is selected with a readable config and prompt files; otherwise the CLI refuses with exit 2. No agent skill, canonical operation or MCP tool selects it.
- Prompt and config seam: `tools/wiki-gen/prompts/page-system.md` pins the `{lead, sections:[{title, statements:[{uri, quote}]}], diagrams:[...]}` contract — verbatim quotes only from supplied evidence, no invented URIs, no summary evidence, bounded statements per section, symbol-level diagrams, narrative only (never provenance, trust stamps, indexes or state). `tools/wiki-gen/prompts/page-user.md` holds the stable prefix and a `{{USER_DATA}}` sentinel for the dynamic evidence tail. `tools/wiki-gen/config.default.yaml` defines `models.narrator` with `adapter: openai-compat`, env-interpolated `endpoint`, `params`, `chat_template_kwargs` and `timeout-ms`; the bearer token comes from the environment at call time and is never embedded in config.
- Operator boundary: endpoint provisioning and probing are out of scope for this generator and operator-owned per `docs/context/ai-autonomy-policy.md` (LLM endpoints are `ask first`). The CLI never provisions, probes or invents an endpoint; a configuration error is a hard refusal, not an implicit retry.
- Canonical operations (read-only): `KnowledgeWikiApi__pages`, `KnowledgeWikiApi__page`, `KnowledgeWikiApi__wikiStatus`. Each follows `/r/{operationName}` + `ApiResponse` + `@selection` + library scope with visibility enforcement + nop error codes. `__pages` lists published pages only; `__page` resolves a stable `wikiKey` (or `target` plus a locked page path) and reports `not-found` / `unpublished` explicitly; `__wikiStatus` reports page count, trust distribution, compile key and source kernel.
- MCP (read-only): `wiki_page`, `wiki_claims`, `wiki_status`. `wiki_claims` delegates to the same claims reader as `KnowledgeQueryApi__claims`. No generation, plan, check, publish or write tool is exposed to agents.
- Console: the existing query console consumes the read operations; a dedicated wiki review queue and page-diff UI are out of scope (§Product Shape And Non-Goals).
- Operational skill (agent-facing): `.agents/skills/nop-wiki/SKILL.md` carries the step sequence and stop conditions for driving these CLI verbs (including sparse claim reconciliation); the contracts above remain authoritative and are not restated there.

## Run Queue

`<wiki>/meta/run.json` is the single home for run progress. It holds one ordered job per locked PLAN page: `{path, status, baseline{inputHash, pageVersion, completedRunId}, attempts[]}`. `status` is `pending → active → done`, or terminal `failed`; the baseline is a read-only snapshot of the matching `wiki-state.yaml` record, so no completion fact is duplicated. Writes are atomic (temp file + rename) and byte-stable: fixed field order, no timestamps or random ids.

`createRunQueue(wikiDir, plan, state, runId)` builds the queue from PLAN + wiki-state; `nextPage` returns the next pending (or crashed active) job and marks it `active`, capturing that page's draft bytes and state record under `meta/snapshots/`. `submitPage(wikiDir, path, result)` advances an active job to `done` or, on failure, restores the snapshot, records the failed attempt and leaves the page terminal. Unsafe paths, duplicate submits and submits before activation are read-only refusals with `QT*` codes. `finishRun` refuses while any job is not `done` and stamps `phase: complete` only when the queue is drained. A crash re-drive does not overwrite the activation snapshot, so resume regenerates only unfinished pages and converges byte-for-byte with a clean run; completed pages keep their artifacts and provider is not called for them.

The host drives the queue with `next-page` → `generate --page` → `submit-page` until `next-page` reports `complete`, then `resume` (optional after an interruption) and `finish`. `finish` and `check` own the whole-set gate; a single-page `generate --page` is a partial step and does not gate. Failed pages and `QT*` refusals route to `workitems/` with no silent retry — see `.agents/skills/nop-wiki/SKILL.md`.

## Verification Contract

Plan-level proof must include: a gate fixture with injected defects (broken link, invalid diagram, out-of-range line, ghost page, missing Sources, compileKey drift, deleted output file) that the gate detects; quote fidelity against resolved evidence with relocated-anchor states; a drift matrix over source/prompt/template/config/resolver changes with byte stability under parallel application; unchanged frozen golden routes and fixtures; cost-ledger reconciliation and library-scope isolation for new operations; a crash/resume fixture that interrupts after one page and proves only unfinished pages regenerate and the final wiki is byte-identical to a clean run. Resilience proof must also include mock-fetch fail-once, fail-twice and non-retryable sequences with stable final codes and unchanged cost rows; a cap fixture that writes an ordered workitem and exits 2 with no draft mutation; concurrency output byte-equal to a sequential run; and lint warnings that stay warnings in both text and `--json` output. Commands come from `docs/context/project-context.md`. A smoke run over one ingested manual with local MinerU/oMLX/StartLux is a manual study, not an automated baseline.

## Update Rule

When a generation contract changes, update this file in the same change. Work-item status lives only in `docs/roadmaps/wiki-generation-roadmap.md`.
