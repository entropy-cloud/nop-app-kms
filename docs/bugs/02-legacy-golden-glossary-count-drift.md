# 02 Legacy Golden Drifted on Live Glossary Counts

## Problem

- `legacy routes match the frozen golden contract` failed with `domain.glossary.terms` 17 vs golden 1 in `/health` and `domain.glossary_terms` 17 vs 1 in `/stats`.
- The legacy wire shape was unchanged; only two data-derived counts moved.

## Reproduction

- Shipped config (`domain.glossary.enabled: true`, `extracted/domain/glossary.yaml` with 17 terms).
- `node --test tools/knowledge-query/tests/golden.test.ts`.

## Diagnostic Method

- The `deepEqual` diff localised the drift to exactly the two counts; no field was added, removed or retyped.
- `git log` on `extracted/domain/glossary.yaml`: the glossary grew from 1 to 17 terms in the WI1-WI17 delivery; the golden fixture was last regenerated before that.
- Rejected: endpoint bug — both values equal the loaded glossary length, which is the documented meaning of those fields.

## Root Cause

- The golden pins live domain-data counts. The glossary data legitimately grew, so the frozen numbers went stale.

## Fix

- Recorded the data coupling in `docs/architecture/knowledge-query.md`, then regenerated the fixture with `KQS_GOLDEN_UPDATE=1`. Diff: only the two counts, 1 -> 17.

## Tests

- `tools/knowledge-query/tests/golden.test.ts` (component) passes against the regenerated fixture; the second golden test (no `/v1`-only fields) is unchanged.

## Affected Artifacts

- `tools/knowledge-query/tests/fixtures/golden-legacy.json` - regenerated `/health` + `/stats` counts
- `docs/architecture/knowledge-query.md:206` - documents which fields are data-coupled

## Notes For Future Refactors

- Any glossary edit changes these counts. Regenerate deliberately after checking the diff, or mask them in `makeNormalizer` if they should stop being contractual.
- Never run `KQS_GOLDEN_UPDATE=1` to silence an unexplained diff: it rewrites every shot, including real wire regressions.
