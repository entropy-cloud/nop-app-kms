# model-knowledge-ingestion committed reports

Generated-artifact snapshots for the M-K1+M-K2 delivery
(plan `docs/plans/model-knowledge-ingestion/2026-12-20-2030-mk1-mk2-orm-ingest-audit-plan.md`)
and the M-K3+M-K4 delivery
(plan `docs/plans/model-knowledge-ingestion/2026-12-20-2100-mk3-mk4-model-artifact-ingest-consistency-plan.md`).

- **Why committed here**: `analyzed/` is a gitignored, regenerable data plane
  (`.gitignore` line 5); the two book packages there are likewise uncommitted.
  The completeness verdict, the gap registry, and the MC-01..MC-05 cross-consistency
  report are delivery conclusions, so byte-stable committed copies live here.
- **Authoritative live copies**: `analyzed/erp-orm/completeness-report.json`,
  `analyzed/erp-orm/gap-registry.json`, `analyzed/erp-model/consistency-report.json`
  (kept byte-faithful apart from the `_generatedArtifact` provenance key added at
  the top of each committed copy; the committed gap registry additionally carries
  the `GAP-model-package-retrieval` delivery-layer entry, see its `_generatedArtifact.note`).
- **Regenerate** (from repo root, input repo read-only; both regeneration commands
  must run before checking — the erp-orm reference package and the erp-model artifact
  package are separate gitignored data planes joined via `entityName` keys):

  ```sh
  node tools/ingest-orm.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-orm
  node tools/ingest-model.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-model
  node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --report docs/reports/model-knowledge-ingestion/consistency-report.json
  ```

- Copied 2026-12-20 by f5-auditor, closure audit `#audit-f5-closure-1-b7729b75`
  (M-K1+M-K2 files); consistency-report.json copied 2026-12-20 by f6-executor
  (M-K3+M-K4). Do not hand-edit these copies; rerun the ingester/analyzer and re-copy.

- Note (closure audit round 2, 2026-12-20): MC-02 resolves multi-declared
  entities (23 entities partially re-declared across orm.xml) to the field-level
  UNION across all per-module ORM records (`unionOrmEntities`, fullest record
  first, per-record `_declaredIn` provenance) — `indexes.json.entityToModule`
  is last-writer-wins and must not be used alone. Post-fix MC-02 findings = 0
  (the first-cut 176 missing-field errors were cross-module false positives).
  Auditor's minor observation: several `add`-form layouts are synthesized from
  the `edit` form (`<form id="add" x:prototype="edit"/>` or duplicated layout
  blocks), so some MC-05 add-form insertable contradictions reflect generated
  layout reuse rather than hand-written drift; findings still carry file+field
  back-links for adjudication.
