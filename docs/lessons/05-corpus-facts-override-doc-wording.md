# Corpus Facts Override Doc Wording — Verify Against The Real Source Before Building

## Lesson

Across the model-knowledge-ingestion roadmap, every plan that consumed an
external corpus or a foreign tool's output hit the same failure mode: the plan's
baseline wording (drafted from docs, other docs' phrasing, or plausible
assumption) was wrong in a directional or keying detail, and only measuring the
real corpus/tool surfaced it. Five occurrences in one roadmap:

1. M-K1: delta direction is `app.orm.xml x:extends="_app.orm.xml"` (`_app` carries
   the entities; `app` is a near-empty overlay) — the plan text had it reversed;
   draft review's corpus measurement caught it before execution.
2. M-K2: entity identity for dedup/merge is the module-scoped entity NAME, not
   className — test scaffolds legitimately share one java base className
   (23 entities on `DynamicOrmEntity`); className keying wrongly merged
   275→260. Found during real-corpus verification, fixed pre-delivery.
3. M-K3: view `<pages>` children key on `name` (`<crud name="main"/>`), not `id`
   like grids/forms; the id-only assumption structurally failed 27 real view
   files. Caught at execution, fixed, and the closure audit rejected delivery
   until a regression test pinned it.
4. M-K6: `check-state-machine-proofs --report` JSON projection does NOT match the
   canonical check-report-v1 schema in the design doc (field `status` not
   `verdict`, no approx/polarity/witness, NA reason lost in projection); the
   contract had to map the actual projection. Caught by draft review measuring
   the tool.
5. M-K3/M-K4 counts: exclusion-rule scope (with/without `src/test`, `_vfs` only
   vs whole tree) changes headline counts (518 vs 468 xmeta) — state the scope
   with every number.

## Practice

- Treat every baseline claim about an external corpus/tool as a hypothesis:
  measure it (counts, field names, direction of extends/delta, key fields) and
  write the measured facts into the plan's Draft Review Record as
  executor-binding notes.
- Plans should phrase corpus-dependent Decisions as "per corpus evidence"
  where the fact is not yet measured, and the reviewer's first job is to
  measure, not to read.
- When a measured fact contradicts authoritative-looking docs, the corpus wins;
  register the doc drift as a finding instead of silently following either.
