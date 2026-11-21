# Enterprise Knowledge-Base Projects

Projects: [VectifyAI/OpenKB](https://github.com/VectifyAI/OpenKB), [cabinetai/cabinet](https://github.com/cabinetai/cabinet), [nduckmink/arkon](https://github.com/nduckmink/arkon). Studied from their repository descriptions and cloned sources in `~/ai`.

## Project Notes

- **OpenKB** (5k stars, Python, Apache-2.0): "Open LLM Knowledge Base" from the PageIndex team. It focuses on retrieval-oriented knowledge organization for LLM applications and is positioned as an open alternative to closed KB products.
- **cabinet** (2.9k stars, TypeScript, MIT): an AI-first knowledge base and startup OS. It combines knowledge storage with operational workflows, indicating that enterprise KB users expect collaboration and process around the corpus, not only search.
- **arkon** (1.5k stars, Python): an enterprise AI knowledge hub and MCP server. It is explicitly self-hosted, manages RAG contexts and access policies, and exposes organizational knowledge to Claude and other LLM clients through MCP.

## Mapping To This Platform

- **MCP as a first-class consumer** → this platform already ships stdio MCP; the enterprise projects confirm that MCP should be treated as a primary API, with library-scoped tool descriptions and access checks.
- **Access policies over knowledge** → the library registry's `access` field. ArkON's access-policy emphasis supports enforcing scope at the library boundary, not at each query by ad-hoc filters.
- **Multiple RAG contexts** → named option bundles. Enterprise users want several retrieval configurations (for different audiences or products) over the same corpus.
- **Operator surfaces** → the console and admin API. Cabinet's breadth is a warning not to expand this platform into a general startup OS; the scope stays on knowledge query and analysis.
- **Self-hosted, open stack** → aligns with the platform's local-first and provider-neutral rules; no hosted-only dependency.
