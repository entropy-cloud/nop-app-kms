# New Contracts Bind To An Existing Convention Source

## Lesson

When a plan adds a cross-cutting artifact (a cost/telemetry stream, a chunk kind, a public operation
name), it must name the existing convention source by path and symbol and record every owner doc
that must change. A plan that only describes the new artifact's shape invites an implementation that
invents a parallel, incompatible contract and leaves public-name registries stale.

## Evidence

The WI6 draft review rejected the plan for three related defects: a `wiki-cost.jsonl` writer was
described with an invented `id`-based replay key instead of the existing `TelemetryCost` row shape
and content-derived `cost:<digest>` dedupe in `tools/knowledge-query/src/telemetry.ts`; the
cross-package import boundary for reproducing that contract was left undecided; and the canonical
and MCP operation names in the plan did not match the owner design, with no owner-doc update target
for the drift. All three were fixed before execution by naming the convention source and adding
explicit owner-doc targets to the plan.

## Practice

- In `Infrastructure And Config Prereqs`, name the source file and exported symbols that define the
  contract being extended, not just the new artifact's desired fields.
- State the package boundary explicitly when the convention cannot be imported: reproduce the
  contract locally with the same field names, ordering, and dedupe semantics.
- When a plan introduces or renames a public operation, include every registry/owner doc that must
  change in the phase `Targets:`; a stale registry is a blocking defect, not a follow-up.
