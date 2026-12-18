# 01 Baseline Suite Asserted a Corpus It Was Not Running Against

## Problem

- `setup: pre-index the real corpus into a temp dir` failed on `store.docCount() > 100`, then baseline #1-#10 failed too (no hits or wrong top doc).
- The corpus itself indexed cleanly, so the failures read as a retrieval regression while they were fixture/corpus mismatch.
- Impact: 11 permanent failures on every full run; a real retrieval regression could hide among them.

## Reproduction

- `analyzed/` holds guardian-programmers-guide and tcp-ip-programming-manual (both S5 done), embedding adapter `none`.
- `node --test tools/knowledge-query/tests/baseline.test.ts`.

## Diagnostic Method

- Ran `index.ts` into a temp dir with the test's own config: exit 0, `docsWalked=2`, `chunks.inserted=1598`, `indexComplete=true` — walk gating, `state.yaml` presence and chunking were all fine.
- Inspected the failing gate: `store.docCount()` returns the number of documents (2), not chunks; the `> 100` threshold was calibrated to the old ~398-document corpus.
- Compared `tests/fixtures/queries.yaml` pinned docs with `store.listDocs()`: none of `org-b/mips/*`, `org-a-v2/*`, `umbrella/*`, `initech/*` exists, and the query filters (e.g. `org=org-b`) match no document, so zero hits is correct behaviour.
- Rejected: "walk.ts skips the docs" and "state.yaml missing" — both documents are yielded and chunked.

## Root Cause

- Two stale assumptions in the test, not a retrieval bug: "meaningful corpus" was measured by document count, and the frozen expectations were calibrated against a corpus that `analyzed/` (gitignored data-plane input) no longer contains.

## Fix

- Gate setup on chunk count (> 100), the actual content measure.
- Per query, skip with an explicit reason when none of the fixture's pinned documents is indexed; a query whose pin is present still runs its assertion. No expectation was re-calibrated blindly.

## Tests

- `tools/knowledge-query/tests/baseline.test.ts` (integration): setup passes with 1598 chunks; #1-#10 skip with a corpus-mismatch reason on the current corpus.

## Affected Artifacts

- `tools/knowledge-query/tests/baseline.test.ts:112-128` - setup gate on chunks
- `tools/knowledge-query/tests/baseline.test.ts:148-166` - per-query calibrated-corpus guard

## Notes For Future Refactors

- `analyzed/` is gitignored and swappable: never pin absolute corpus expectations without a corpus-identity guard.
- Keep "meaningful corpus" a content metric (chunks); `docCount()` counts documents and a few large manuals are still a real corpus.

## Prevention Gap

- The suite was accepted as "pre-existing failures" for weeks without checking whether indexing or the fixture was at fault; the 13-failure baseline normalised red output.
