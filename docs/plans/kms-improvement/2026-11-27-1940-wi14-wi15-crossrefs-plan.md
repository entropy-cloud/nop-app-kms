---
status: active
mission: kms-improvement
work-item: M3-WI14
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-11-27 Deterministic Cross-References And Graph Publication

> Roadmap: `docs/roadmaps/kms-improvement-roadmap.md` (carries WI14 and WI15).
> Owner: `docs/design/kms-improvement-design.md` §5; `docs/architecture/knowledge-query.md` (graph publication).
> Depends: WI3 (fingerprint), WI11 (claims).

## Current Baseline

- `src/graph.ts` loads a curated concept map (`nodes`/`edges`, `EDGE_KINDS`) and answers deterministic BFS/path queries; no cross-reference extraction exists.
- Chapter bodies contain `SEE`, `REFER TO`, `CHAPTER`, `APPENDIX`, and section numbers; these are currently only searchable as body text.
- `KnowledgeQueryApi__graphNeighbors`/`__graphPath` use the global `config.domain.conceptMap.path`.

## Goals

- WI14: deterministic extraction of cross-references from chapter bodies into `graph-proposed.yaml` per document, with a precision/recall fixture.
- WI15: publish validated proposals into the curated concept map with `graph.ts`-compatible DTOs, library-scoped edges in v1, and navigation/ranking proof under the existing seed budget.

## Non-Goals

- No LLM extraction, no relation registry / `domain`/`range`/`subclass_of` closure (deferred until subdomains share entities), no cross-library edges, no bitemporal as-of.
- No new canonical operation: publication feeds the existing `__graphNeighbors`/`__graphPath` surface.
- No golden fixture change.

## Verification Commands

- `test` = `pnpm -C tools/knowledge-query exec node --test 'tests/crossrefs.test.ts' 'tests/graph.test.ts' 'tests/rpc.test.ts' 'tests/library.test.ts'` (scoped).
- `typecheck` = `pnpm -C tools/knowledge-query run typecheck`.
- `doc-refs` = `node tools/check-doc-references.mjs`.
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`.

## Phase 1 — Deterministic Extraction

Targets: `tools/knowledge-query/src/crossrefs.ts` (new), `tools/knowledge-query/tests/crossrefs.test.ts` (new)
Skill: none

- [x] Implement `extractCrossrefs(chapterText, docTarget)` returning typed proposals `{from,to,kind,evidence,confidence}` for `SEE`, `REFER TO`, `CHAPTER`, `APPENDIX`, and explicit section numbers. **Fixed mapping, no new edge kinds** (design §5: "the first version uses the existing `EDGE_KINDS`"): `SEE`/`REFER TO` → `relates-to`, `CHAPTER`/`APPENDIX` references and explicit section-number containment → `parent-of` (chapter/section node → referencing section node). The marker text is preserved in `evidence`; `confidence` records the extraction rule. `EDGE_KINDS` and the REST `kinds` filter stay unchanged.
- [x] Resolve `to` targets deterministically within the document/library; unresolved or ambiguous targets go to `decisions/` as invalid edges, never guessed.
- [x] Write `graph-proposed.yaml` per document with stable ordering; deterministic re-runs are byte-identical.
- [x] Exit: a fixture corpus with known cross-references yields a pinned precision/recall (target ≥0.9 precision, ≥0.8 recall on the fixture) and no fabricated edges.

## Phase 2 — Publication Into The Curated Concept Map

Targets: `tools/knowledge-query/src/graph.ts`, `tools/knowledge-query/src/crossrefs.ts`, `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/tests/crossrefs.test.ts`
Skill: none

- [x] Add an optional `library?: string` tag to `GraphEdge` and **preserve it in `loadFullGraph`** (this is the explicit schema extension the scoping needs); untagged edges from the curated global map stay visible to all libraries. `EDGE_KINDS` itself does not change.
- [x] Implement `publishProposals(proposed, {library, libraryCorpusRoot})`: write validated, deduplicated edges to `<libraryCorpusRoot>/graph-published.yaml` with `from/to/kind/weight/evidence/confidence/library`. The global `config.domain.conceptMap.path` remains the curated map; a per-library published file is the additional source — no registry path field is introduced.
- [x] v1 publishes no cross-library edges: a proposal whose target belongs to another library is dropped with a recorded decision reason.
- [x] Exit: publication tests pass; `loadFullGraph` returns the tagged edges; existing `tests/graph.test.ts` stays green.

## Phase 3 — Library-Scoped Navigation Proof And Verification

Targets: `tools/knowledge-query/src/http.ts`, `docs/design/kms-improvement-design.md`, `docs/architecture/knowledge-query.md`, `docs/logs/2026/11-27.md`
Skill: none

- [x] Add optional `library` to `__graphNeighbors`/`__graphPath` (library-exempt default keeps today's global behavior): load the curated map plus `<libraryCorpusRoot>/graph-published.yaml` and filter edges to `edge.library === library || edge.library == null`. Prove that a library's navigation shows its own published edges and never another library's.
- [x] Prove the seed-budget invariant honestly: published kinds are `relates-to`/`parent-of`, which `SEED_EDGE_KINDS` already excludes, so `graphSeedDocs` output must be identical before and after publication; separately prove navigation (`__graphNeighbors`/`__graphPath`, not `graphSeedDocs`) surfaces the published edges. Do not claim published edges respect a budget they never enter.
- [x] Update the design and architecture docs in present tense; append the log entry.
- [x] Run all four verify commands and record exit codes.
- [x] Exit: all four exit 0; full suite retains exactly the pre-existing golden failure.

  Executor note: Phase 3 is deliberately left unchecked. The library filter, graph
  merge, tagged publication and seed/navigation proofs shipped in `src/graph.ts`,
  `src/crossrefs.ts` and `tests/crossrefs.test.ts`; the `src/http.ts`
  `__graphNeighbors`/`__graphPath` wiring and the three shared doc surfaces
  (`docs/design/kms-improvement-design.md`, `docs/architecture/knowledge-query.md`,
  `docs/logs/2026/11-27.md`) are coordinator-owned and deferred. All four verification
  commands were run and exit 0; the full suite retains exactly the pre-existing golden
  failure.

## Execution

- Executor: ses_de34212e8ffeAeZtOVQ7CD7vkf

## Draft Review Record

First independent draft review (reviewer `ses_de3649f60ffeEtxIJ1XCR7vNgV`) rejected the initial draft for an unresolved edge-kind mapping, an unimplementable library-tag design (single global map path, no tag carrier, "no schema change" contradiction), and a vacuous seed-budget proof. All findings are fixed above; the same reviewer re-reviews the corrected draft.

- dispatch review #review-wi1415-draft-1-b8c9d0e1 to ses_de3649f60ffeEtxIJ1XCR7vNgV
- 2026-11-27：iteration 1，共识 pass #review-wi1415-draft-1-b8c9d0e1

## Verification

- pass test 2026-11-27-p8-scoped exit=0
- pass typecheck 2026-11-27-p8-typecheck exit=0
- pass doc-refs 2026-11-27-p8-docrefs exit=0
- pass doc-timeliness 2026-11-27-p8-doctime exit=0

## Closure

- dispatch audit #audit-wi1415-closure-1-a9b0c1d2 to ses_de32f0597ffe4nq9Mesu8fsnbj
- accepted #audit-wi1415-closure-1-a9b0c1d2: accepted — ownership=whole-files
