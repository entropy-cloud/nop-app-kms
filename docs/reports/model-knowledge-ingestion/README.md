# model-knowledge-ingestion committed reports

Generated-artifact snapshots for the M-K1+M-K2 delivery
(plan `docs/plans/model-knowledge-ingestion/2026-12-20-2030-mk1-mk2-orm-ingest-audit-plan.md`)
and the M-K3+M-K4 delivery
(plan `docs/plans/model-knowledge-ingestion/2026-12-20-2100-mk3-mk4-model-artifact-ingest-consistency-plan.md`)
and the M-K5 delivery
(plan `docs/plans/model-knowledge-ingestion/2026-12-20-2200-1-mk5-annotation-channel-plan.md`).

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

## M-K5 annotation channel (2026-12-20, f8-executor-kms)

- `annotations-report.json` — snapshot of the `analyzed/erp-annotations/`
  knowledge package (pipeline `model-package-v1`, produced by
  `node tools/ingest-annotations.mjs --fixtures --input /Volumes/data2/app/nop-app-erp`).
  **inputMode is fixtures, honestly**: erp `docs/annotations/` seeds are not
  delivered yet, so the three snapshot records are embedded fixture annotations —
  but their anchors are real (erp features registry 26 ids / orm entity union
  481 records → 368 distinct / 107 fsm models → 88 state ids / source files that
  exist), so all four back-link registries were validated live with 0 dangling
  and 0 error findings; pending share 2/3 is report-only. No fabricated
  real-face counts: the run against erp seeds remains a reopen condition.
- `gap-registry.json` — `GAP-model-package-retrieval` split per M-K5 Decision 5:
  `status: resolved-for-annotations` (walker delivered + annotation package
  retrieval acceptance: 3 chunks in FTS5, featureId/entity/kind keyword filters
  and FTS queries verified) + new residual entry `GAP-model-package-retrieval-orm`
  (erp-model/erp-orm manifest upgrade + retrieval acceptance, explicitly open).
- Regenerate: `node tools/ingest-annotations.mjs --input /Volumes/data2/app/nop-app-erp
  --output analyzed/erp-annotations --fixtures`, then
  `node tools/knowledge-query/index.ts --corpus analyzed --json --allow-no-embeddings`.

## M-K6 check-result channel (2026-12-21, exec-mk6p)

- `check-results-report.json` — summary snapshot of the `model-check-result` knowledge
  objects ingested per the contract `docs/design/model-check-ingestion.md`
  (plan `docs/plans/model-knowledge-ingestion/2026-12-21-mk6p-check-results-port-plan.md`):
  erp `--report` projection 107 models → 1070 check objects (PASS 787 / FAIL 64 /
  NOT-APPLICABLE 213 / VACUOUS-BY-CONSTRUCTION 6, verbatim four-state) + main
  consistency-report findings 2912 rows → 1912 distinct objects (error 229 / warn 1683);
  store total 2982 after within-artifact content dedup. Idempotent rerun mints 0.
  The authoritative live store is
  `tools/knowledge-query/index-data/knowledge-objects.sqlite`; the gitignored input
  artifacts are `analyzed/erp-orm/check-reports/state-machine-proofs.json` and
  `analyzed/erp-model/consistency-report.json`.
- Regenerate: `cd /Volumes/data2/app/nop-app-erp && npm run check:state-machine-proofs --
  --report <repo>/analyzed/erp-orm/check-reports/state-machine-proofs.json` (exit=1 with
  FAIL is the tool's expected baseline), then `node tools/check-model-consistency.mjs
  --model analyzed/erp-model --orm analyzed/erp-orm --report
  analyzed/erp-model/consistency-report.json`, then
  `node tools/knowledge-query/src/ingest-check-results.ts`, and re-copy the counts.

## M-K5b acceptance (2026-12-20, plan `docs/plans/model-knowledge-ingestion/2026-12-20-2300-1-mk5b-model-package-manifests-plan.md`)

- `ingest-orm.mjs` / `ingest-model.mjs` 1.0.0 → 1.1.0: manifests additively carry
  `pipeline: model-package-v1` + `packageKind` (`orm` / `model`) + honest `chunkEstimate`
  (481 orm entities / 368 model entityArtifacts); existing manifest keys byte-stable
  (re-run diff: only `tool.version`, `ingestedAt` and the three appended fields changed).
- knowledge-query `index.ts` dispatches per `manifest.packageKind ?? 'annotations'`:
  one orm entity = one `orm-entity` chunk; one entityArtifact (meta/view/biz triple) =
  one `model-artifact` chunk with the per-entity MC aggregate from
  `consistency-report.json` riding in the chunk text (MC findings are not chunked
  individually). Annotation path byte-unchanged.
- Acceptance run: `node tools/knowledge-query/index.ts --corpus analyzed --json
  --allow-no-embeddings` → `packages walked=3 indexed=3 failed=0 records=849`,
  `indexComplete=true`. FTS hits: `ErpFinVoucher` → `erp-orm` orm-entity chunks;
  `"label-mismatch"` (MC aggregate) → `erp-model` model-artifact chunks.
- `gap-registry.json` (this committed copy): `tool.version` refreshed 1.0.0 → 1.1.0;
  `GAP-retrieval` and `GAP-model-package-retrieval-orm` → `status: resolved` with
  `resolvedBy` backlinks to the mk5b plan; first `GAP-model-package-retrieval` entry
  notes the orm/model face is closed (see `_generatedArtifact.note`).
