# Roadmaps

## Purpose

A roadmap is a milestone index and a work-item status surface — the planning layer between owner docs and plans. Format and rules: `docs/guides/roadmap-authoring.md`.

- a work item is done iff its checkbox is `[x]` (closure audit passed)
- current work-in-progress is read from active plans under `docs/plans/<roadmap-slug>/`, never from a field here
- candidate work that is not yet roadmap-worthy lives as an unchecked work item or a discussion note — this directory is not a parking lot

## Current Roadmaps

| Roadmap | Scope |
| --- | --- |
| `onboarding-roadmap.md` | first-session orientation work items |
| `kms-improvement-roadmap.md` | multi-subdomain registry and scoped indexes, front-door routing and visibility, evidence/claims, telemetry/cost per subdomain, cross-references |
| `wiki-generation-roadmap.md` | machine-generated wiki pages from PDF corpora and pinned repositories: artifact contract, evidence adapters, compile pipeline, gate, publication, canonical surface |
| `wiki-ai-generation-roadmap.md` | AI half of wiki generation: prompt-driven LLM narrative provider and the operational agent skill that drives the CLI pipeline |
| `wiki-skill-parity-roadmap.md` | make the nop-wiki skill measurably surpass openwiki: review loop, durable queue, stable claims, resilience, benchmark |
| `credit-card-core-roadmap.md` | build a complete credit-card core on the Nop platform from the card-network standards corpus: evidence base, domain model, authorization, clearing/settlement, ledger, disputes, security/keys, certification, operations, platform engineering |
| `analysis-generalization-roadmap.md` | generalize and harden the analysis evidence chain: distinct-id counting guard, multi-module ownership in joins, cross-project state-machine model completeness, reusable deep-question benchmark with replay harness, decision registry and convergence tooling, second-project pilot |
| `nop-platform-knowledge-governance-roadmap.md` | evolve KMS into the nop-platform knowledge-governance layer: unified knowledge object model, producer adapters, lifecycle governance, nop resource indexing, terminology pack, traceability anchors → navigation → reports, console/MCP surfaces, Java migration contract, storage seam, unified graph |
| `pdf-pipeline-service-roadmap.md` | expose the PDF ingest pipeline as a LAN REST service: durable asynchronous job queue, upload/wait/download-ZIP flow, full queue management, agent discovery, operations, batch/events/callbacks and KMS publication |

When adding a roadmap, create `docs/plans/<slug>/` in the same change and add the row here.
