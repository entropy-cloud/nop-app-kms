# 06 Timing-Sensitive Tests Need Injected Nondeterminism And Repeated Runs

Status: durable · Sources: pdf-pipeline roadmap (M0-WI1, M1-WI3, M1-WI4, M2-WI6, M3-WI10)

## Rule

A test that depends on a clock, free disk space, process scheduling, subprocess exit or a file being written atomically must inject that input (clock, statfs, spawn, fetch, stream factory) or wait with a bound on the actual condition - and it must be run repeatedly before it is called green. One green run is not evidence.

## Why

The same class failed repeatedly inside one roadmap:

- a health test deep-compared two live `statfs` readings of free bytes;
- a lock-takeover test asserted "exactly one winner" and produced two winners under load;
- a workers-view test asserted a transient `busy=1` snapshot;
- a progress test passed against a bare stage marker while the real CLI prefixes every line;
- a marker reader parsed a file caught mid-write.

Each was green once and red later. The fixes were: inject the value, poll for the invariant, write markers atomically, and mirror the real producer's format.

## How To Apply

- Prefer injecting `now`, `statfs`, `spawnImpl`, `fetchImpl`, `createStream` over sleeping.
- When observing a transient state, poll with a deadline for the invariant, then assert the exact value.
- Run the suite in a loop (at least 10 times) and under parallel load before declaring a flake fixed.
- If the real producer formats or prefixes output, the fixture must mirror it; a "cleaner" fixture hides integration bugs.
