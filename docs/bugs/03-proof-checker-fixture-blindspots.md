# 03 Proof-Checker Fixture Blindspots (extractor window + synthetic-fixture coverage)

## Status

Fixed (WI13/WI14, roadmap nop-platform-proof-completion).

## Symptom

1. `tools/extract-state-machines.mjs` sliced a 1200-char window after `isTerminal` (600 after `initialStatuses`) to grab constants; window overflow mis-collected unrelated constants and mislabeled states as "可逆终态", and 31/103 generated models had no `final` (inferred from "no out-edges") → P2/P3/P4 vacuous or false results.
2. `task-check.mjs` T2/T6/T7 were written against synthetic fixture shapes (root `graphMode` attrs, `maxRetry`, root `defaultSaveState`) that never occur in the real 163-file corpus — 0 findings on real data while real shapes (`<graph>` elements, `maxRetryCount`, step-level `saveState`) went unchecked.
3. `wf-check.mjs` dropped `join`/`flow` nodes from the graph and missed `ref-action` indirect edges → 159 false FAILs over 88 xwf files.

## Root Cause

Checkers/generators were validated only against self-test synthetic fixtures ("self-test green ≠ corpus green"), and source scraping used fixed char windows instead of method-body boundaries.

## Fix

WI13: generator rewritten D-driven (guard-table allowed×target), `final` from explicit `terminalStatuses()`, method-body-boundary parsing; failset baseline version-switched 6→64 (all real structural findings). WI14: T2 rewritten to real `<graph>` + DAG cycle FAIL, T6/T7 real shapes, join/flow graph modeling fixed (159 false positives removed), new wf/task invariants registered WARN-capped pending WI8 differential-green.

## Guard

Full-corpus drift guards: `tools/tests/failset-equality.mjs` + `erp-full-baseline.mjs` + `wf-full-baseline.mjs` + `task-full-baseline.mjs` + `corpus-inventory.test.mjs` (all drift-red fixtures).
