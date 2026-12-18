# Reference Project Research

This directory holds stable lookup material on external knowledge-base projects studied for the knowledge-query platform design. These are not rules; they are evidence and mappings. The platform design that consumes them lives in `docs/architecture/knowledge-query.md`.

## Reports

| Report | Projects | Primary borrowing theme |
| --- | --- | --- |
| `chaos-flux-alignment.md` | nop-chaos-flux (sibling repo) | pnpm / React 19 / TypeScript stack baseline and framework-independent core rules |
| `sag-family.md` | SAG, SAG-Wiki, SAG-Benchmark | Decision-model evidence scoring, local service, provenance verification, explainable multi-hop retrieval |
| `sage-wiki.md` | sage-wiki | Evidenced knowledge graph, per-workspace options, tiered compilation, output trust |
| `llm-wiki-family.md` | llm_wiki, claude-obsidian, karpathy-llm-wiki, swarmvault, second-brain | Dual human/agent audience, LLM-compiled wiki, agent skills, per-vault configuration |
| `enterprise-kb.md` | OpenKB, cabinet, arkon | Multi-library access control, MCP-first consumption, operator surfaces |
| `jev-ecosystem.md` | jev-team-brain, kb-jev, jev-lint, jev-knowledge-base, deepdoc | Jev as evidence judge, contradiction audit, cross-library routing |

## Card-Network Reference Documents

Original card-network PDFs + provenance + scan checks + use restrictions: [`card-networks/README.md`](card-networks/README.md).

## How To Use These Reports

Each report answers two questions: how the project is implemented, and what that means for this platform. The mapping is deliberate — a pattern is only recorded here if it can inform a storage, query, or AI-analysis seam.

When a pattern is promoted into the platform contract, the fact moves to `docs/architecture/knowledge-query.md` (one fact, one surface) and this index keeps only the reference link.
