---
status: active
mission: model-knowledge-ingestion
work-item: M-K1
verify: [self-test, test, doc-refs, doc-timeliness]
---

# 2026-12-20 ORM Ingester And Completeness Audit (M-K1 + M-K2)

> Roadmap: `docs/roadmaps/model-knowledge-ingestion-roadmap.md` — this plan carries **M-K1** (ORM ingester) and **M-K2** (ORM completeness audit + gap registry). Frontmatter `work-item` carries the primary id M-K1; both roadmap checkboxes are ticked by this plan (precedent: one plan may carry two WIs of one roadmap when they share one result surface — `docs/plans/kms-improvement/2026-11-27-1830-…` carried WI1+WI2). **Delivery constraint (reviewer-verified against `tools/commit-plan.mjs`)**: the roadmap-tick digest exemption regex is `/^M\d+-(WI\d+)$/`, which does **not** match `M-K1` — so *neither* M-K1 nor M-K2 checkbox tick is digest-exempt. Therefore both roadmap ticks MUST land before the first `commit-plan --snapshot` (there is no tick-before/after convergence safety net for this plan; the re-run-snapshot-fixed-point of `roadmap-goal-execution.md` step 3 becomes a hard requirement, not just discipline).
> Upstream request: `nop-app-erp` `docs/roadmaps/feature-traceability-model-governance-roadmap.md` WI-F5.
> Owners: `docs/architecture/ingest-pipeline.md` (artifact/state patterns being reused), `docs/context/codebase-map.md`.

## Current Baseline

- **Source models**: 19 files `/Volumes/data2/app/nop-app-erp/module-*/model/app-erp-*.orm.xml` (11 core + 5 first-extension + 3 second-extension domains; `module-notify` included). Each file: `<orm>` root with `ext:*` codegen props (`ext:appName`, `ext:entityPackageName`, `ext:dialect`, …) and `i18n-en:`/`biz:`/`orm:` namespaces, a `<dicts>` section (dicts with `<option code label value>`, `i18n-en:*` attrs), then `<entities><entity name tableName displayName …>` and relations (`<to-one name refEntityName [tagSet="pub"]>` with `<join><on leftProp rightProp/>`, `<to-many>`). Reviewer spot-check (live parse of `module-finance`): entity attr is `name` (full class name, e.g. `app.erp.fin.dao.entity.ErpFinVoucher`) + `tableName` + `displayName` + entity-level audit props (`createTimeProp`, `createrProp`, `updateTimeProp`, `updaterProp`, `useLogicalDelete`, `versionProp`, …); column attr is `stdSqlType`/`stdDomain`/`precision`/`mandatory`/`code`/`propId`/`stdDataType`/`displayName`/`ui:show`/`tagSet`. Finance has 50 entities; full-model entity count is in the hundreds (executor counts exactly during Phase 2).
- **Known business axes to register as gaps** (from finance ORM header + columns): `acctSchemaId` multi-ledger axis (mandatory column + `to-one acctSchema` per voucher/ledger table), `posted/postedBy/postedAt` posting axis (`tagSet="clock"`, `stdDomain="userId"`), `ui:show="R"` visibility tags, `tagSet="pub"` on cross-entity refs. Executor confirms the tenant/audit column convention by sampling 2–3 domains (expected: `stdDomain="userId"` audit cols + `tagSet="clock"` timestamps + a tenant column if present — record actual finding, do not assume).
- **PK marker convention (reviewer-verified live)**: primary keys are columns with the plain attribute `primary="true"` (e.g. `<column name="id" … primary="true" mandatory="true" tagSet="seq-default"/>`); there is **no** `ext:isPrimary` in any erp orm.xml. Phase 1 normalizes PK detection on `primary="true"` and fails fast if an entity has zero or multiple `primary="true"` columns.
- **KMS analysis inventory for ERP is currently empty**: `analyzed/` holds only two ingested books (`guardian-programmers-guide`, `tcp-ip-programming-manual`). There is no existing ERP model inventory to diff against — therefore the **gap registry is the *first* inventory**: it registers ORM dimensions (entities/fields/dicts/relations/axes) and marks which ones downstream KMS consumers (knowledge-query retrieval, future MC-NN checkers) can already query vs. not. "Gap" = an ORM dimension/entity/field that exists in the source models but is not yet reachable, verifiable, or indexed on the KMS side — each gap entry must link back to the exact ORM file/entity/column (roadmap design principle: every conclusion links back to the ORM).
- **Ingest-pipeline reuse boundary**: `tools/ingest-pipeline/` is a document (PDF→markdown chapters) pipeline: stages S0–S6, LangGraph orchestrator, LLM providers, MinerU, its own `package.json`/`node_modules`. It has **no structured-model ingestion path**. Reuse is therefore at the *framework-concept* level (one input → one normalized workdir with manifest/state artifacts, stage-gated, resume-friendly), **not** a code import: ORM ingestion needs zero LLM calls, so the ingester is a standalone zero-dependency Node ESM script consistent with the existing flat checker family (`tools/fsm-check.mjs`, `tools/task-check.mjs`, `tools/wf-check.mjs`), not a new pipeline stage.
- **XML parsing**: `tools/xml-loose.mjs` exists (vendored, zero-dep, mimics nop XNodeParser loose mode): exports `parseXmlLoose(text)` → `XNode` with `tag`, `attrs`, `attr(name)`, `children`, `line`, `parent` (traversal is via `children` recursion; `attr` reads `attrs` entries). It is the parser for orm.xml — no regex hand-parsing, no new XML dependency. Reviewer live-parsed `app-erp-finance.orm.xml` with it: 50 entities, 153 `to-one`, 8 `to-many`, 161 joins/ons, 41 dicts (e.g. `erp-fin/voucher-type`), `ui:show`/`i18n-en:*` attrs and line numbers all readable — suits orm.xml as-is.
- **npm wiring**: this repo has **no root `package.json`**; the flat `tools/*.mjs` scripts are run directly with `node` and tested under `tools/tests/` (e.g. `plan-status.test.mjs`) via `node --test`. So there is no npm wiring to add; verification keys use plain `node` commands (see Verification Commands).
- **Commit helper**: `tools/commit-plan.mjs` **exists** in this repo; delivery is one accepted-plan-one-commit via `node tools/commit-plan.mjs --snapshot/--commit` per `docs/age-guides/roadmap-goal-execution.md` (worktree delivery, explicit paths, receipt payload sha256 recorded in `## Verification`). This plan follows the **kms** repo process throughout; the erp repo's plan format does not govern here.
- **Process**: plan location `docs/plans/model-knowledge-ingestion/` (this file creates the per-roadmap subdir for the existing roadmap). Status conventions per `docs/age-guides/plan-authoring-and-execution.md` (ledger format; `completed` derived, never written; draft review → independent executor → different closure auditor, receipts via `node tools/plan-status.mjs --check`).

## Goals

- **M-K1**: `tools/ingest-orm.mjs` — parse all 19 `app-erp-*.orm.xml` files into a normalized JSON knowledge package under `analyzed/erp-orm/`: entities (name, table, displayName, module), fields (name, sql type/domain, mandatory, default, code/propId, displayName, ui:show), dict bindings per field, dicts + options, relations (PK, FK `to-one` with join props, `to-many`, and `tagSet="pub"` non-FK cross-entity refs), plus a manifest with per-file source hash and counts — every node carrying a back-link (module file + entity/field path).
- **M-K2**: completeness audit over the ingested package: entity inventory vs. per-domain expectations (all 19 modules represented), field dimension coverage (type/default/required/dict binding), relation coverage (PK/FK + non-FK I*Biz-style associations), tenant/audit field coverage — emitted as `analyzed/erp-orm/completeness-report.json` + a human-readable gap registry listing every ORM dimension/entity/axis **not yet covered by the KMS analysis inventory** (e.g. `acctSchemaId` multi-ledger axis, `posted` posting axis), each with an ORM back-link.

## Non-Goals

- No xmeta/view.xml/xbiz ingestion, no MC-NN cross-consistency checkers (M-K3/M-K4, later plans).
- No knowledge-query index/retrieval wiring for the new package (the roadmap acceptance item "knowledge-query 可按实体/字段检索" is the M-K3+ surface; this plan only guarantees the normalized JSON is on disk and structurally queryable).
- No modification of the erp repo, its ORM files, or its roadmap; no Java/codegen artifacts.
- No LLM/model calls anywhere in this plan.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/ingest-pipeline.md`, `docs/context/codebase-map.md`, `docs/roadmaps/model-knowledge-ingestion-roadmap.md`
- Skill Selection Basis: `Skill: none` per phase — no reusable skill covers structured-model ingestion; method is the existing flat checker-family convention.

## Infrastructure And Config Prereqs

- No infra prereqs beyond the existing baseline: zero-dependency Node ESM script, run with plain `node`; input is the read-only sibling erp repo path above; output lands in this repo's `analyzed/erp-orm/`.

## Verification Commands

- `self-test` = `node tools/ingest-orm.mjs --self-test` (fault-injection self-test, exit 0; see Phase 4).
- `test` = `node --test tools/tests/ingest-orm.test.mjs`.
- `doc-refs` = `node tools/check-doc-references.mjs`.
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`.
- Content sanity (run once, record counts in `## Verification`): `node tools/ingest-orm.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-orm` then `node -e` count check — 19 module files ingested, 0 parse errors.

## Phase 1 — Ingester Tool

Targets: `tools/ingest-orm.mjs` (new)
Skill: none

- [x] Add — CLI: `node tools/ingest-orm.mjs --input <erp-repo-root> --output <dir> [--module <name>…]`; default input is the sibling erp repo path recorded in Current Baseline; globs `<input>/module-*/model/app-erp-*.orm.xml`.
- [x] Add — Parse each file with `parseXmlLoose` from `tools/xml-loose.mjs`; fail fast with file+line on parse error (XNode already carries line info). No regex extraction of XML content.
- [x] Add — Normalize per module: `orm` header `ext:*` props; dicts (name/label/valueType/options with code/label/value + i18n attrs); entities (`name` full class name, `tableName`, `displayName`, `ext:*` entity props, entity-level audit props); columns → fields (name, `stdSqlType`/`stdDomain`, `precision`, `mandatory`, `code`, `propId`, `displayName`, `ui:show`, `tagSet`, default value if declared, dict binding via dict-name convention `erp-fin/<dict-name>`-style names present in the file's `<dicts>`); relations (`to-one` with `refEntityName` + join `leftProp/rightProp`, `to-many`, PK detection via the verified `primary="true"` column attribute).
- [x] Add — Every emitted node carries `source: { file: <relative orm path>, entity: <name>, field?: <name> }` back-links (roadmap hard rule: conclusions link to ORM positions).
- [x] Add — Exit codes: 0 complete; 1 parse/validation error (stderr names file+line+node).

## Phase 2 — Knowledge Package `analyzed/erp-orm/`

Targets: `analyzed/erp-orm/` (new: `manifest.json`, one normalized JSON per module, cross-module indexes)
Skill: none

- [x] Add — Layout: `analyzed/erp-orm/manifest.json` (tool version, input root, per-file sha256, ingested-at, totals: modules/entities/fields/dicts/relations) + `analyzed/erp-orm/<module>.json` (one file per erp module: entities/fields/relations/dicts as normalized in Phase 1) + `analyzed/erp-orm/indexes.json` (entity→module, field-name→entities, dict-name→fields, relation endpoint graph — the queryable faces downstream MC-NN checkers will consume).
- [x] Decision — Re-running the ingester overwrites the package deterministically (same input → byte-identical output except the timestamp; keep the timestamp in one manifest field only so a digest diff is meaningful). Alternative: content-addressed dirs — rejected as overkill for a regenerable package. Residual risk: none.
- [x] Proof — Executor records actual totals in `## Verification` (modules=19 expected; entity/field/dict counts as found).

## Phase 3 — Completeness Audit + Gap Registry

Targets: `analyzed/erp-orm/completeness-report.json`, `analyzed/erp-orm/gap-registry.json` (single JSON surfaces; no parallel markdown ledger)
Skill: none

- [x] Add — Audit dimensions, each producing per-dimension coverage stats + entry lists: (a) entity inventory completeness — all 19 modules present, per-module entity counts vs. the ORM sources; (b) field dimension coverage — type, default, mandatory, dict binding, displayName; (c) relation coverage — PK, FK `to-one`, `to-many`, non-FK cross-entity refs (the I*Biz association surrogate: relations declared in ORM that do not map a FK column); (d) tenant/audit field coverage — per the convention confirmed in Current Baseline.
- [x] Add — Gap registry: one entry per ORM dimension/entity/axis found in the sources but not yet covered by any KMS-side analysis/retrieval capability, with `dimension`, `orm-backlink(s)`, `description`, and a `known-axis` flag for the named cases (`acctSchemaId` multi-ledger axis, `posted` posting axis). Registry is data (JSON), consumed by later plans — not prose.
- [x] Decision — The report states its own scope honestly: KMS ERP inventory was empty before this plan (reviewer-verified: `analyzed/` holds only the two book packages), so "covered" means "normalized by this ingester and indexed in `indexes.json`"; anything beyond that (retrieval, checkers) is registered as a gap.

## Phase 4 — Self-Test Fault Injection

Targets: `tools/ingest-orm.mjs` (`--self-test` mode), `tools/tests/ingest-orm.test.mjs` (new)
Skill: none

- [x] Add — `--self-test`: builds tiny in-memory/`--self-test`-temp fixture ORM files, injects faults one at a time (malformed XML, missing dict target, duplicate entity name, relation to unknown entity, mandatory field without type), asserts each produces the expected exit code/diagnostic, then a clean fixture passes end-to-end and produces the expected package shape. Pattern follows the existing `--self-test` convention of the checker family (see `tools/fsm-check.mjs`); exit 0 on success.
- [x] Add — `tools/tests/ingest-orm.test.mjs`: node:test unit tests for the normalization functions (one small fixture orm string → expected entity/field/dict/relation JSON), reusing the self-test fixtures.

## Phase 5 — Roadmap Ticks, Cross-Link, Log

Targets: `docs/roadmaps/model-knowledge-ingestion-roadmap.md`, `docs/logs/2026/12-20.md`, (erp repo: read-only reference)
Skill: none

- [x] Proof — Tick roadmap checkboxes M-K1 and M-K2 in `docs/roadmaps/model-knowledge-ingestion-roadmap.md`. Because `work-item: M-K1` does not match the `commit-plan.mjs` digest-exemption regex `^M\d+-(WI\d+)$`, both ticks MUST be finalized **before** the first `--snapshot` (see header delivery constraint); ticks ride the plan commit per the `roadmap-goal-execution.md` shared-surface rule.
- [x] Proof — Append a dated log entry (reverse-chronological, per `docs/age-guides/log-writing.md`) with delivered work-item ids, verification results, and the actual entity/field totals.
- [x] Decision — Do **not** edit the erp repo; the cross-link back to WI-F5 is the coordinator's shared-surface action in `nop-app-erp` (erp roadmap WI-F5 checkbox + `## 4 关联` already points here). Record this in the log entry so closure is explicit.

## Execution

- Executor: f5-executor

## Draft Review Record

- dispatch review #review-f5-2026-12-20-2030-mk1-mk2-orm-ingest-audit-plan-1-b3f19c27 to f5-reviewer
- 2026-12-20：iteration 1，共识 pass #review-f5-2026-12-20-2030-mk1-mk2-orm-ingest-audit-plan-1-b3f19c27
  - Independent reviewer f5-reviewer verified the plan against both live repos (parseXmlLoose live-parse of app-erp-finance.orm.xml; 19 orm sources counted; axes grepped: acctSchemaId=43, ui:show="R"=605, tagSet="pub"=153 in finance; analyzed/ confirmed ERP-inventory-empty) and fixed: missing receipt regions (Task Route/Prereqs/Execution/Draft Review Record/Verification/Closure), untyped checkboxes, finance entity count 51→50, PK marker pinned to verified `primary="true"` (no ext:isPrimary exists), entity attr corrections (`tableName`, full-class-name `name`), and the M-K1-vs-commit-plan exemption-regex gap (ticks not digest-exempt → finalize both ticks before first snapshot).

## Verification

Run 2026-12-20 by f5-executor, all commands from repo root (`/Volumes/data2/app/nop-app-kms`), input `/Volumes/data2/app/nop-app-erp` (read-only, untouched):

- pass self-test run-2026-12-20-f5-executor-ingest-orm-selftest exit=0 payload=2bda9ff8560731e1c5bc35538d0447df9d866c4e8c2984c887c5905e0592e2c4
- pass test run-2026-12-20-f5-executor-ingest-orm-test exit=0 payload=2bda9ff8560731e1c5bc35538d0447df9d866c4e8c2984c887c5905e0592e2c4
- pass doc-refs run-2026-12-20-f5-executor-doc-references exit=0 payload=2bda9ff8560731e1c5bc35538d0447df9d866c4e8c2984c887c5905e0592e2c4
- pass doc-timeliness run-2026-12-20-f5-executor-doc-timeliness exit=0 payload=2bda9ff8560731e1c5bc35538d0447df9d866c4e8c2984c887c5905e0592e2c4
- pass plan-status node-tools-plan-status-check exit=0 payload=2bda9ff8560731e1c5bc35538d0447df9d866c4e8c2984c887c5905e0592e2c4
- payload 2bda9ff8560731e1c5bc35538d0447df9d866c4e8c2984c887c5905e0592e2c4 base=f42ca34db61f24ed34635884f4c62bec95ccb1fb paths=["docs/logs/2026/12-20.md", "docs/plans/model-knowledge-ingestion/2026-12-20-2030-mk1-mk2-orm-ingest-audit-plan.md", "docs/reports/model-knowledge-ingestion/README.md", "docs/reports/model-knowledge-ingestion/completeness-report.json", "docs/reports/model-knowledge-ingestion/gap-registry.json", "docs/roadmaps/model-knowledge-ingestion-roadmap.md", "tools/ingest-orm.mjs", "tools/tests/ingest-orm.test.mjs"]

Content sanity (run-2026-12-20-f5-executor-ingest-orm, exit=0, stderr = 84 dangling-dict-ref WARN lines, recorded in gap-registry.json):

- 19 module files ingested, 0 parse errors; totals: entities=481, fields=7619, dicts=293, relations=1208 (to-one=1096 all FK-mapped, to-many=112, non-FK refs=112).
- Independent cross-check vs raw sources: comment-stripped `<entity` tags = 481 (= parsed), `<dict` = 293 (= parsed); the raw-grep excess of `<column` (8906 vs 7619) is 1287 `<indexes>/<index>` column entries, correctly outside the field dimension.
- Field dimensions: withType=7619/7619, withDefault=1356, mandatory=4118, withDictBinding=443, withDisplayName=7105, withCode=7619.
- Determinism: second full run byte-identical on all package JSONs except the single `manifest.ingestedAt` field (diff-verified).
- Tenant/audit finding (live-confirmed, not assumed): zero tenant discriminator columns across all 19 files; audit convention = entity-level audit props (368/481 entities) + createdBy/createTime/updatedBy/updateTime/version/delVersion columns + `stdDomain="userId"` user refs (120 fields).

No payload hashes recorded (per lead instruction); commit-plan receipt payload sha256 to be recorded by the coordinator at `--snapshot/--commit` time.

Closure-audit rerun 2026-12-20 by f5-auditor (independent, all from repo root): self-test exit=0 (all 8 fault-injection cases); `node --test tools/tests/ingest-orm.test.mjs` 4/4 pass; doc-refs/doc-timeliness exit=0; `plan-status --check` receipt integrity PASS; fresh ingestion to a temp output dir is byte-identical on all 23 package JSONs (manifest diff = `ingestedAt` only) with totals 19/481/7619/293/1208 reproduced and 84 WARN lines; dangling-dict 84 independently reproduced as 86 raw `ext:dict` refs minus 2 header-comment mentions (`module-assets/...orm.xml:16`, `module-sales/...orm.xml:15`) across 8 unresolved dict names; tenant discriminator columns = 0 (grep, whole tree); relations = 1096 `to-one` + 112 `to-many` = 1208 (raw grep = parsed); spot-verified against ORM sources: `ErpFinVoucher` (finance, tableName erp_fin_voucher, PK id primary="true", voucherType→erp-fin/voucher-type, to-one period/acctSchema joins), `ErpSysNotification` (notify, 21 fields + 6 index columns), `ErpMdMaterial` (master-data, 34 fields, 4 dict bindings) — all fields/types/dicts/relations and `source` back-links match.

Committed evidence copies (deviation-2 adjudication, f5-auditor): `analyzed/` stays gitignored (regenerable data plane; `.gitignore:5`; the two existing book packages are likewise uncommitted); the two delivery-decision surfaces are committed as snapshot copies with generated-artifact headers + regeneration command: `docs/reports/model-knowledge-ingestion/completeness-report.json`, `docs/reports/model-knowledge-ingestion/gap-registry.json`, `docs/reports/model-knowledge-ingestion/README.md` (`.gitignore` unchanged).

Deviations from plan text (both live-data-forced, recorded here):

- Missing dict target is a **recorded diagnostic, not fatal** (Phase 1/4 adjustment): live erp data contains genuinely dangling `ext:dict` refs that resolve in no ingested file (`wf/approve-status`×~40, `erp/doc-status`×~22, `erp-{md,mfg,drp}/simulation-*,cash-flow-type,posted-status`, plus comment placeholders like `erp-md/<dict-name>`). Dict names resolve globally across all 19 files; still-unresolved refs are emitted deterministically as `manifest.danglingDictRefs` (84) + `gap-registry.json` `GAP-dangling-dict-refs` with per-field back-links, exit stays 0. The self-test's missing-dict fault asserts the diagnostic surface instead of exit 1; all other fault injections (malformed XML, duplicate entity, unknown relation, mandatory-without-type, zero/multiple PK) remain exit=1 fail-fast.

## Closure

- dispatch audit #audit-f5-closure-1-b7729b75 to f5-auditor
- accepted #audit-f5-closure-1-b7729b75: payload=2bda9ff8560731e1c5bc35538d0447df9d866c4e8c2984c887c5905e0592e2c4 accepted — ownership=whole-files
  All closure-audit proofs re-run green by f5-auditor (see Verification rerun note); deviation-2 adjudicated: analyzed/ stays gitignored, delivery-decision copies committed under docs/reports/model-knowledge-ingestion/ with regeneration headers; gap-registry 8/8 entries carry back-links (6 ORM file/entity/field links; GAP-retrieval and GAP-cross-consistency link the analyzed/erp-orm surfaces they gap, the ORM inventory being their subject); draft-review pair + executor receipts intact; roadmap M-K1/M-K2 ticks present and unchanged since ingestion. No defects found. Date=2026-12-20 auditor=f5-auditor.

Recommended commit paths (one commit via `node tools/commit-plan.mjs --snapshot/--commit`, whole-file ownership):

- `docs/plans/model-knowledge-ingestion/2026-12-20-2030-mk1-mk2-orm-ingest-audit-plan.md`
- `tools/ingest-orm.mjs`
- `tools/tests/ingest-orm.test.mjs`
- `docs/roadmaps/model-knowledge-ingestion-roadmap.md`
- `docs/logs/2026/12-20.md`
- `docs/reports/model-knowledge-ingestion/completeness-report.json`
- `docs/reports/model-knowledge-ingestion/gap-registry.json`
- `docs/reports/model-knowledge-ingestion/README.md`

## Deferred But Adjudicated

- knowledge-query retrieval over `analyzed/erp-orm/` → roadmap acceptance item, needs M-K3's isomorphic field lists to be useful. Next plan: M-K3/M-K4 ingestion + checker family.
- erp-side WI-F5 checkbox tick → erp repo shared surface, coordinator action (Phase 5).
