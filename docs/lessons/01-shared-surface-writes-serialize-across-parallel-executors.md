# Shared Surface Writes Serialize Across Parallel Executors

## Lesson

When several independent executors run in parallel, appoint one owner for the shared append surfaces
(`docs/logs/`, roadmap checkboxes, and cross-cutting owner docs) and forbid other executors from
writing them. Parallel code changes are safe on disjoint source/test files; parallel prose appends
to one log or owner doc are not.

## Evidence

During the 17-work-item KMS improvement roadmap, three executors ran concurrently. Two wrote the
daily log and owner docs at the same time; one recorded `doc-refs exit=0` while another executor's
in-flight owner-doc edit made that command exit 1. A design-doc edit using short paths
(`src/evidence.ts`) introduced two broken local references that `check-doc-references.mjs` caught
only after the fact, and a conformance executor's pass receipt became temporarily inaccurate.

## Practice

- Name the shared-surface owner in every parallel dispatch; other executors defer those edits and
  report the exact text the owner must add.
- Owner docs referenced from `docs/` must use repo-relative paths (for example
  `tools/knowledge-query/src/evidence.ts`), not package-relative symbol paths.
- Re-run the doc checks after the owner applies deferred edits; do not trust a receipt written
  against a temporarily different worktree state.
