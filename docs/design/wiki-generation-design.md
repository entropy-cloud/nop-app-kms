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
- Generation state has exactly one home: `wiki-state.yaml` inside the target's wiki directory. No parallel ledger.
- New canonical operations are additive; frozen legacy routes and golden fixtures do not change.

## Artifact Layout

```
<corpusRoot>/wiki/<target>/
  PLAN.yaml          # page-set contract: locked paths, chapter/mechanism/module/topic role, evidence surface, page budget
  wiki-state.yaml    # version, source kernel, compileKey, per-page inputs/fingerprints/version/owner/run/trust
  pages/*.md         # generated pages, never hand-edited
  claims.yaml        # atomic propositions with stable claimKey and evidence[]
  index.md           # deterministic projection of PLAN.yaml
  under_review/      # quarantine for generated drafts awaiting ruling
  overrides/*.md     # human deltas; merged at publish time only
  decisions/  workitems/   # existing arbitration surface
```

Trust states: `draft → reviewed → published`. Conflict or invalidation yields `conflict` or `stale`, matching `claim.status`. The per-page completion record `{fingerprint, pageVersion, completedBy, completedRunId}` lives only in `wiki-state.yaml`; a crashed run resumes from that record instead of regenerating the whole set.

## Evidence Anchors

- PDF: `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>` with the full 64-hex `textHash`; resolved by the existing byte contract.
- Repository: `repo://<repo>@<commit>/<path>#Lx-Ly`; the generator resolves the pinned file before writing and the gate re-checks every line range in full. Unresolvable remote links degrade to repository-relative links and are recorded in `workitems/`, never silently dropped.

Anchor verification reports `intact | moved | changed | missing | unverified`. `moved` may be relocated within a controlled similarity threshold and the relocation is recorded; `changed` and `missing` enter the rework queue. Humans rule sparsely on claims with `confirm | revise | retract`; all other fields are retained by code. The `verified` stamp is written by the gate tool, never by a model.

## Generation Pipeline

| Stage | Name | Responsibility | Determinism |
| --- | --- | --- | --- |
| G0 | Parameter ruling | Source shape, output directory, link basis, page budget | deterministic; shape confirmed by operator |
| G1 | Scan and discovery | Outline, chapter index, fan-in, import graph, file inventory; intermediate results land on disk | fully deterministic |
| G2 | PLAN contract | Lock page paths and evidence surface; declare coverage gaps | deterministic with LLM-assisted clustering subject to confirmation |
| G3 | Page generation | locate-before-write; every assertion anchored; symbol-level diagrams; real excerpts | LLM narrative inside a deterministic template |
| G4 | Gate | Link reachability, diagram parse with graceful degradation, full line-range check plus seeded assertion sampling, density warnings, index/state consistency, compileKey comparison | fully deterministic; exit-2 workitem on failure |
| G5 | Publish | Trust promotion, human delta merge, opt-in `wiki` chunk kind in the index, event and cost accounting | deterministic with human ruling |

A completed page is a durability boundary: generation resumes from `wiki-state.yaml` after interruption.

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

Page-level `inputs → fingerprints` selects affected pages. A cache hit also requires every previously written artifact to still exist, so a manually deleted page is not treated as current. When affected pages exceed 20% of the set, G2 re-plans. Stale pages and claims enter `<target>/workitems/wiki-rework.yaml` in page order; without a `<target>/decisions/` ruling they block G5. Relocated anchors are applied mechanically without a ruling. Parallel G3 results are applied in input order to keep state and sidecars byte-stable.

## Interfaces

- CLI (operator-only): `node tools/wiki-gen/cli.mjs check --wiki <dir>`, `verify-evidence --wiki <dir> [--repo <dir>]`, `plan --source <corpus|repo> --root <dir> --wiki <dir> --confirm-shape`, `generate --wiki <dir> [--corpus-root <dir>] [--repo <dir>] [--run-id <id>] [--completed-by <name>] [--library <id>] [--telemetry-root <dir>] [--provider llm|deterministic] [--config <path>]`, `publish --wiki <dir> --library <id> [--telemetry-root <dir>]`. Generation, checking and publication are operator CLI verbs only; no canonical operation or MCP tool triggers them. `--provider` defaults to `deterministic`; the default path stays offline and byte-identical.
- LLM narrative provider (opt-in): `tools/wiki-gen/lib/llm-provider.mjs` exports `createLlmProvider(modelConfig, {fetchImpl, prompts})`, which posts to the configured endpoint's `/v1/chat/completions` with a system message plus a stable `userPrefix` and a per-call `userData` payload. Response handling strips an optional code fence, parses strict JSON, and enforces `assertNarrative` with stable error codes. The provider is built only when `generate --provider llm` is selected with a readable config and prompt files; otherwise the CLI refuses with exit 2. No agent skill, canonical operation or MCP tool selects it.
- Prompt and config seam: `tools/wiki-gen/prompts/page-system.md` pins the `{lead, sections:[{title, statements:[{uri, quote}]}], diagrams:[...]}` contract — verbatim quotes only from supplied evidence, no invented URIs, no summary evidence, bounded statements per section, symbol-level diagrams, narrative only (never provenance, trust stamps, indexes or state). `tools/wiki-gen/prompts/page-user.md` holds the stable prefix and a `{{USER_DATA}}` sentinel for the dynamic evidence tail. `tools/wiki-gen/config.default.yaml` defines `models.narrator` with `adapter: openai-compat`, env-interpolated `endpoint`, `params`, `chat_template_kwargs` and `timeout-ms`; the bearer token comes from the environment at call time and is never embedded in config.
- Operator boundary: endpoint provisioning and probing are out of scope for this generator and operator-owned per `docs/context/ai-autonomy-policy.md` (LLM endpoints are `ask first`). The CLI never provisions, probes or invents an endpoint; a configuration error is a hard refusal, not an implicit retry.
- Canonical operations (read-only): `KnowledgeWikiApi__pages`, `KnowledgeWikiApi__page`, `KnowledgeWikiApi__wikiStatus`. Each follows `/r/{operationName}` + `ApiResponse` + `@selection` + library scope with visibility enforcement + nop error codes. `__pages` lists published pages only; `__page` resolves a stable `wikiKey` (or `target` plus a locked page path) and reports `not-found` / `unpublished` explicitly; `__wikiStatus` reports page count, trust distribution, compile key and source kernel.
- MCP (read-only): `wiki_page`, `wiki_claims`, `wiki_status`. `wiki_claims` delegates to the same claims reader as `KnowledgeQueryApi__claims`. No generation, plan, check, publish or write tool is exposed to agents.
- Console: the existing query console consumes the read operations; a dedicated wiki review queue and page-diff UI are out of scope (§Product Shape And Non-Goals).
- Operational skill (agent-facing): `.agents/skills/nop-wiki/SKILL.md` carries the step sequence and stop conditions for driving these CLI verbs; the contracts above remain authoritative and are not restated there.

## Verification Contract

Plan-level proof must include: a gate fixture with injected defects (broken link, invalid diagram, out-of-range line, ghost page, missing Sources, compileKey drift, deleted output file) that the gate detects; quote fidelity against resolved evidence with relocated-anchor states; a drift matrix over source/prompt/template/config/resolver changes with byte stability under parallel application; unchanged frozen golden routes and fixtures; cost-ledger reconciliation and library-scope isolation for new operations. Commands come from `docs/context/project-context.md`. A smoke run over one ingested manual with local MinerU/oMLX/StartLux is a manual study, not an automated baseline.

## Update Rule

When a generation contract changes, update this file in the same change. Work-item status lives only in `docs/roadmaps/wiki-generation-roadmap.md`.
