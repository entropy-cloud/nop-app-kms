# Jev Decision-Model Ecosystem

Projects: [moritzkremb/jev-team-brain](https://github.com/moritzkremb/jev-team-brain), [robebots/kb-jev](https://github.com/robebots/kb-jev), [vayungodara/jev-lint](https://github.com/vayungodara/jev-lint), [jarodreyes/jev-knowledge-base](https://github.com/jarodreyes/jev-knowledge-base), [Oqura-ai/deepdoc](https://github.com/Oqura-ai/deepdoc). Studied from their repository descriptions and cloned sources in `~/ai`.

## Common Pattern

Jev is TypeSafe AI's System One decision model: a typed model that returns calibrated decisions instead of free text. These projects wrap a knowledge base with Jev judgments — deciding whether an answer is supported, whether a claim contradicts the corpus, which knowledge source should answer, or whether a document corpus is healthy.

## Project Notes

- **jev-team-brain**: a Jev-powered company knowledge layer over any Markdown export. It emphasizes honest "not in the knowledge base" answers, contradiction checks on capture, and a health audit of the KB.
- **kb-jev**: an Obsidian-compatible knowledge base with reviewable Jev classifications and a documented build process.
- **jev-lint**: lints a Markdown knowledge base for contradictions, stale claims, unresolved markers, and missing pages using Jev.
- **jev-knowledge-base**: routes questions across Sanity knowledge bases and Context MCP endpoints before an LLM reads them, with a cost and latency trace.
- **deepdoc** (318 stars, Python): a deep-research tool for a local knowledge base, tagged with Jev topics; it combines local retrieval with research orchestration.

## Mapping To This Platform

- **Evidence judge** → a `decision` channel and a decision-model reranker in the query pipeline, exactly as SAG-Wiki uses `noul` scores. The judge returns a score and a reason, not generated text.
- **Honest empty** → this platform's existing `guidance.honest_empty` and `corpus_external` flags; Jev projects show that an explicit "not in KB" decision is a product feature, not an error case.
- **Contradiction and health audit** → an optional analysis provider over library content. It fits the AI analysis layer without touching deterministic retrieval.
- **Cross-library routing** → per-query routing options. `jev-knowledge-base` demonstrates a decision model selecting which knowledge source answers; this maps to library selection with a trace.
- **Reviewable classifications** → AI-generated artifacts should be reviewable and versioned, consistent with the platform's provenance and delta rules.
- **What to avoid**: a decision model must not become a single point of failure. The platform keeps the deterministic path and reports which provider actually ran, degrading explicitly when the model is unavailable.
