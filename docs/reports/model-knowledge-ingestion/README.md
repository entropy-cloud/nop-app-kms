# model-knowledge-ingestion committed reports

Generated-artifact snapshots for the M-K1+M-K2 delivery
(plan `docs/plans/model-knowledge-ingestion/2026-12-20-2030-mk1-mk2-orm-ingest-audit-plan.md`).

- **Why committed here**: `analyzed/` is a gitignored, regenerable data plane
  (`.gitignore` line 5); the two book packages there are likewise uncommitted.
  The completeness verdict and the gap registry are delivery conclusions, so
  byte-stable committed copies live here.
- **Authoritative live copies**: `analyzed/erp-orm/completeness-report.json`,
  `analyzed/erp-orm/gap-registry.json` (kept byte-faithful apart from the
  `_generatedArtifact` provenance key added at the top of each committed copy).
- **Regenerate** (from repo root, input repo read-only):

  ```sh
  node tools/ingest-orm.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-orm
  ```

- Copied 2026-12-20 by f5-auditor, closure audit `#audit-f5-closure-1-b7729b75`.
  Do not hand-edit these copies; rerun the ingester and re-copy.
