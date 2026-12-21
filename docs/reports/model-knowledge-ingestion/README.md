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

## mk5c MC severity policy recalibration (2026-12-21, t34-executor)

Plan `docs/plans/model-knowledge-ingestion/2026-12-21-1-mk5c-mc-policy-adjust-plan.md`.
`check-model-consistency.mjs` 1.0.0 → 1.1.0 (severityPolicy single-source, scale
`error|warn|info`, per-language label pairing, custom-view-field split, MC-05
audit/status allowlists + all-custom grid exemption + add-edit-layout-divergence);
`ingest-model.mjs` 1.1.0 → 1.2.0 (grid col `custom` capture, `x:prototype`
declaration + sibling projection: 368 declared prototype forms, 285 resolved,
0 unresolvable diagnostics). Regenerated `analyzed/erp-model/` additively
(module keys unchanged; layoutFields 13550→17024 from prototype projection).

- `consistency-report.json` — post-policy MEASURED counts (baseline in plan:
  MC-01 1981 = 1903w + 78e; MC-05 931 = 161e + 662w + 108w):
  - MC-01 total 2602 = label-mismatch **1360 warn** (paraphrase, per-entity counter
    kept) + label-substring-mismatch **1163 info** + custom-view-field **36 info** +
    unknown-view-field **43 error**. Coverage: viewFieldsChecked 24574,
    labelCrossLanguageIncomparable 112, customViewFields 36.
  - MC-05 total 1420 = audit-insert-info **656** + audit-update-info **655** (the
    161e + 662w audit/system contradictions demoted to info, auditAllowlistDemoted
    1311) + readonly-mandatory-conflict **108 warn** + add-edit-layout-divergence
    **1 warn** (ErpInvLandedCost add form). Coverage: gridTriggers 1, formTriggers
    1418, gridCustomExempt 7, prototypeResolvedForms 285, **statusWorkflowDemoted 0**
    — honest measured result: the 108 readonly-mandatory findings are workflow-status
    columns whose xmeta props carry updatable=true (only the FORM marks them
    readonly), so the plan's `updatable=false` demotion condition matches none of
    them; they stay warn for human review.
- `check-results-report.json` — re-ingested: current-artifact face 3761 distinct
  objects (erp proofs 1070 unchanged; MC 2691 = error 36 / warn 793 / info 1862),
  0 skipped rows (info findings ingest through the widened `error|warn|info` scale),
  first-run minted 2547 / deduped 2545, idempotent rerun minted 0 / deduped 5092.
  Stale pre-mk5c MC objects remain in the store under old content-hash ids (honest,
  see snapshot counts.note).
- `gap-registry.json` — `GAP-cross-consistency` description extended with the
  recalibration summary (committed delivery-layer note; ingest-orm itself unchanged
  at 1.1.0).

## mk5d VFS dict inventory / dangling-dict-refs adjudication (2026-12-21, t6-executor)

Plan `docs/plans/model-knowledge-ingestion/2026-12-21-2-mk5d-dict-vfs-inventory-plan.md`.
`ingest-orm.mjs` 1.1.0 → 1.2.0: dict inventory now unions orm `<dicts>` blocks with
the VFS dict planes — app `module-*/**/src/main/resources/_vfs/dict/**/*.dict.yaml`
(incl. orm-less `module-common-service` layout and `*-meta` submodule layouts;
`target/`, `_dump/` excluded; output sorted by resolved absolute path) and the
platform checkout via the new `--platform-root <path>` flag (default
`../nop-entropy`, a symlink → `nop-entropy-wt/nop-entropy-master`; existence checks
follow symlinks). If the platform root is absent, a declared namespace allowlist
`{wf, auth, core}` degrades resolution (`platformDicts.mode: allowlist-fallback`,
per-ns `resolvedBy: 'allowlist'`); names outside the allowlist stay dangling.
Manifest keys `dictSources` (orm|app-vfs|platform-vfs per dict name) and `vfsDicts`
are additive; per-file detail (sha256 + channel, sorted) lives in
`analyzed/erp-orm/dict-inventory.json`. Duplicate `<ns>/<name>` dict files are
non-fatal stderr diagnostics + `vfsDicts.conflicts`.

- **Adjudication**: `GAP-dangling-dict-refs` (84 refs under the 1.1.0 orm-only
  defined set) → `status: resolved-false-positive`, `resolvedBy: mk5d`, per two
  independent protected-area approvers (erp WI-T6) — runtime dict resolution goes
  through the merged VFS DictProvider, not the orm `<dicts>` block. The 84
  historical backlinks and the 8 resolving dict files (erpCommit `a5d0320cf` for
  `erp/doc-status`) are preserved in the committed `gap-registry.json` entry.
  Description erratum: the former "includes comment placeholder artifacts" clause
  was inaccurate — comments are dropped at parse time (`xml-loose.mjs skipMisc`)
  and were never counted; all 84 were real `<column ext:dict>` attributes.
- **Measured 2026-12-21** (regenerate command below): danglingDictRefs **84 → 0**;
  app VFS dicts **300** / platform VFS dicts **163** (union defined set 463 files,
  293 orm dicts; `dictSources`: 293 orm / 7 app-vfs / 149 platform-vfs distinct
  names); vfs dict duplicate-name conflicts measured **14** (all platform-side,
  `nop-entropy/_tmp/cg-bench` scratch copies of `nop-core`/`nop-xlang` dicts;
  erp-side 0). Per-name split of the 84 historical refs (measured):
  `wf/approve-status` 48, `erp/doc-status` 28, `erp-drp/simulation-status` 2,
  `erp-mfg/simulation-status` 2, `erp-drp/simulation-param-type` 1,
  `erp-md/posted-status` 1, `erp-md/cash-flow-type` 1,
  `erp-mfg/simulation-param-type` 1 (sum 84).
- `completeness-report.json` — refreshed from the 1.2.0 regeneration
  (content-stable; only `_generatedArtifact` provenance differs from the live copy).
- erp coordinator note: erp-side WI-T6 tick + wording belong to the erp closure
  session; this repo ships zero erp-side changes. New erp `ext:dict` names must be
  backed by a `_vfs/dict/<ns>/<name>.dict.yaml` (or a platform ns) or future
  regenerations will honestly report true danglings again.
