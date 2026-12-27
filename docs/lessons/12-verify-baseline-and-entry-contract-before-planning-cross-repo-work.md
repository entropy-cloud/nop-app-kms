# Verify Baseline And Entry Contract Before Planning Cross-Repo Work

## Lesson

When a plan's execution depends on an external platform CLI, a live runtime index,
or a protected data surface, the drafter must **run the actual entry command and
inspect the real data contract before writing the plan's verify bindings**. Three
distinct failures in the `erp-change-impact` roadmap (WI7, WI10, WI13) were caught
only by independent draft review because the draft extrapolated from source code or
older artifacts:

1. **Wrong executable**: `nop-code-app/target/quarkus-app/quarkus-run.jar` boots an
   HTTP server and hangs on `--help`; the working CLI is
   `nop-code-cli/target/nop-code.jar` (`NopCodeCliMain`). Source-level presence of
   both artifacts did not tell which one dispatches commands.
2. **Stale live-index counts**: a 2026-12-26 export's `files.ndjson` row count
   (5,427) was mistaken for the live H2 index's `fileCount` (20,416, 366,573
   symbols). Counts from exported snapshots and live indices are different
   authorities.
3. **Closed-set assertions and hard-coded collection dependencies**: extending
   `TYPED_LINK_TYPES` deterministically broke an exact 7-type assertion in
   `knowledge-objects.test.ts`; and `ingest-code-export.mjs` hard-depends on
   `rows.symbols`, so a single-collection `resourceDependencies` split export
   crashed it. Both required naming the test file / new pipeline tool explicitly
   in Phase `Targets:` and verify bindings.

Practice rule for drafters and reviewers:

1. Before binding a verify key to an external command, execute its `--help`
   (or equivalent fast probe) and confirm it exits 0 with the expected subcommands.
2. Before claiming baseline counts, read the **live authority** (CLI `--stats`,
   SQLite `COUNT(*)`, `git show --name-status`) rather than carrying forward a
   number from an earlier report or export. If a number is moving because parallel
   sessions add files, state the stable signature (e.g. pre-existing failure
   count) instead of a stale total.
3. Before proposing an additive vocabulary extension, grep for exact
   `deepEqual`/closed-set assertions over that vocabulary in tests; list the
   re-baselined test file in Phase `Targets:` and label the change a deliberate
   contract re-baseline.
4. Before reusing an ingest tool for a subset export, read its `main()` and
   `summarize*()` for unconditional collection references; add a scoped pipeline
   tool instead of assuming incremental behavior.

## Evidence

`erp-change-impact` roadmap (2026-12-27): WI7 iteration-1 rejection (wrong CLI jar,
broken ingest contract, stale 5,427 vs 20,416 count), WI10 iteration-1 rejection
(stale 462/354 vs 481/368 entity counts, moving `tools/tests/*.test.mjs` total),
and WI13 iteration-1 rejection (exact 7-type closed-set assertion in
`knowledge-objects.test.ts:497-517`). All three passed on iteration 2 after
measured corrections. WI7 also surfaced an honest E-7 deviation (DELTA_OVERRIDE 4
vs 32 committed delta files) that was reported per file rather than forced to
equality.
