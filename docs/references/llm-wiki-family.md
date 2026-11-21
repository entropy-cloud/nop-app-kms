# LLM Wiki / Second-Brain Family

Projects: [nashsu/llm_wiki](https://github.com/nashsu/llm_wiki), [AgriciDaniel/claude-obsidian](https://github.com/AgriciDaniel/claude-obsidian), [Astro-Han/karpathy-llm-wiki](https://github.com/Astro-Han/karpathy-llm-wiki), [swarmclawai/swarmvault](https://github.com/swarmclawai/swarmvault), [NicholasSpisak/second-brain](https://github.com/NicholasSpisak/second-brain). Studied from their repository descriptions and cloned sources in `~/ai`.

## Common Pattern

All of these implement the Karpathy LLM-Wiki idea: raw sources (papers, notes, screenshots, code) are compiled by an LLM into a persistent, interlinked Markdown wiki instead of being re-read and re-summarized on every query. The wiki is the durable artifact; retrieval navigates it rather than rebuilds an answer from scratch each time. Humans read and edit Markdown; agents query through MCP or skill files.

## Project Notes

- **llm_wiki** (21.8k stars, TypeScript desktop): turns documents into an organized, interlinked knowledge base automatically. Its scale shows that the pattern has strong user demand outside developer tooling.
- **claude-obsidian** (16.6k stars, Python): self-organizing second brain for Obsidian + Claude Code. It emphasizes file ownership: a connected knowledge graph of plain Markdown the user owns, mirroring the platform rule that human content is a delta over machine artifacts.
- **karpathy-llm-wiki** (2.8k stars, Python): an Agent-Skills-compatible implementation for Claude Code, Cursor, and Codex, with citations and linting. It demonstrates that onboarding an agent via a skill file is a product surface, not an afterthought.
- **swarmvault** (737 stars, TypeScript): local-first LLM Wiki, knowledge graph builder, RAG knowledge base, and agent memory store; explicit OpenCode/Claude/Codex memory use case.
- **second-brain** (782 stars, Shell): LLM-maintained personal KB for Obsidian, intentionally small and transparent.

## Mapping To This Platform

- **Dual audience** → this platform's API/MCP plus human console. The wiki family proves that the same underlying store can serve both without forcing humans to use agent tooling.
- **Durable compiled artifacts** → the analysis layer. AI analysis results should be persistable artifacts with provenance, not only transient chat answers.
- **Skill-based onboarding** → MCP tool descriptions and generated skills. This platform's MCP tools already follow the "tool description teaches the next call" convention; reference skills reinforce it.
- **Per-vault configuration** → per-library option bundles. Each vault/wikis has its own settings; libraries need the same, with access policy added.
- **Local-first, Markdown-readable output** → keep the analyzed workdir source of truth and avoid locking knowledge into the index database.
- **What to avoid**: most of this family relies on LLM calls for compilation. For large corpora this is expensive and non-deterministic; the platform keeps deterministic indexing as the baseline and AI compilation as an opt-in tier.
