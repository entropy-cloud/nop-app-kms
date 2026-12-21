---
status: active
mission: standalone
work-item: local:runtime-knowledge-ingestion
verify: [test]
---

# 2026-12-21 Runtime Knowledge Ingestion Hardening

> Source: direct user request to evolve KMS runtime download/analysis tools toward long-term NOP platform analysis; design owner `docs/architecture/runtime-knowledge-ingestion.md`.
> Related: `docs/analysis/2026-12-20-2115-runtime-sitemap-page-actuator-capture.md`, `docs/analysis/2026-12-21-0633-nop-code-symbol-id-stability.md`

## Current Baseline

- `tools/ingest-runtime.mjs` captures site map, resolved page JSON, optional page source and optional NopActuator endpoints; manifest records per-page hashes and failures.
- `tools/analyze-runtime.mjs` cross-references a capture with the application source tree, `analyzed/erp-model` and `analyzed/erp-orm`; it infers module short-code aliases from source directories.
- `tools/compare-runtime.mjs` diffs two captures by page inventory, hashes, status, sitemap resources and actuator availability.
- The running nop-app-erp instance exposes 345 menu pages; 325 resolve to source, 31 have `.flux.yaml` twins, 259 map to entities and all mapped entities have ORM tables; 9 page-source requests fail with `nop.err.core.json.duplicate-key`.
- NopActuator is not on the running instance's classpath, so actuator payloads are only recorded as unavailable.
- There is no secret-scanning rule set or redaction decision record for stored runtime artifacts.
- Runtime captures are gitignored machine workdirs; tools and tests are the durable artifacts.

## Goals

- Add a deterministic secret-scanning and redaction layer for runtime artifacts, with rule ids and decisions recorded in the manifest.
- Make actuator capture endpoint-registry driven and degrade cleanly when endpoints are absent or gated off.
- Deepen the runtime analysis with role exposure, resolved-vs-source i18n deltas, and a source-YAML fallback for duplicate-key pages.
- Index a runtime workdir into knowledge-query so the captured knowledge is retrievable.
- Keep every step replayable and version-neutral: no parser branches on an application version.

## Non-Goals

- No flux compiler or browser rendering in KMS; those stay in nop-chaos-flux and nop-app-erp.
- No change to nop-code symbol identity; KMS consumes its IDs (see `docs/analysis/2026-12-21-0633-nop-code-symbol-id-stability.md`).
- No write access to the captured application; everything is read-only REST.
- No committed runtime payloads; only tools, tests and docs enter git.
- No actuator enablement in the production instance; gating remains opt-in.

## Task Route

- Type: `architecture change`
- Owner Docs: `docs/architecture/runtime-knowledge-ingestion.md`, `docs/context/project-context.md`
- Skill Selection Basis: `Skill: none`; follows `plan-authoring-and-execution.md`, `coding-conventions.md`, `log-writing.md`, and the existing zero-dependency tool/test pattern.

## Infrastructure And Config Prereqs

- A running NOP application reachable by `--base`; nop-app-erp at `http://127.0.0.1:8011` is the reference instance.
- Credentials via `ERP_USER`/`ERP_PASSWORD` environment variables or `--token`; never in files.
- Acts on a disposable workdir under `analyzed/`; rollback is deleting the workdir and re-running the capture.
- Actuator work can be verified with fixtures; a live actuator-enabled instance is optional.

## Phase 1 — Secret Scanning And Redaction

Targets: `tools/secret-scan.mjs` (new), `tools/ingest-runtime.mjs`, `tools/tests/secret-scan.test.mjs` (new)

- [x] Add (Add) rule set with rule ids, severity and default decision (`allow|redact|drop|quarantine`): sensitive key names, JWT/bearer/PEM/connection-string shapes, high-entropy values, and an allowlist for known false positives.
- [x] Add (Add) recursive scanner over parsed JSON with JSON-path locations; returns matches `{ruleId, path, decision, valueSha256}` and never the original value.
- [x] Add (Add) redaction writer used before any runtime artifact is persisted; manifest gets `security: {rulesVersion, scannedFiles, matches, decisions, quarantined}`.
- [x] Decision (Decision): default decision for high-confidence secret shapes is `quarantine`, not `redact`, unless the artifact is required for analysis (then `redact` with a marker).
- [x] Proof (Proof): fixtures for password key, JWT, PEM block, connection string, high-entropy false positive, nested arrays; assert no secret text survives in output or logs.
- [x] Proof (Proof): `node --test tools/tests/secret-scan.test.mjs` plus a live capture whose manifest reports zero quarantined / zero unredacted high-confidence matches（159 条为 allow 的 advisory/allowlisted 值，按决策保留）。

> Decision: 高熵值单独出现只是启发式，默认 `allow`；只有敏感键名或已知密钥形态才升级为 `redact`/`quarantine`。当前没有 per-artifact 覆盖钩子：`quarantine` 一律拒绝整个 runtime package，直到人工裁决。

Exit Criteria:

- [x] Secrets are classified before write; quarantine blocks indexing.
- [x] Manifest carries rule version and per-file decision counts.
- [x] Design doc `docs/architecture/runtime-knowledge-ingestion.md` matches the implementation.
- [x] `docs/logs/` updated with the rule-set decision.

## Phase 2 — Actuator-Aware Capture

Targets: `tools/ingest-runtime.mjs`, `tools/tests/ingest-runtime.test.mjs`, `analyzed/erp-runtime/manifest.json` (generated)

- [x] Add (Add) endpoint registry for `capabilities, models, model, beans, config, graphqlSchema, graphqlOperations, vfs` with per-endpoint request shapes and output files.
- [x] Fix (Fix) `capabilities` is read first; absent endpoints are recorded as `unsupported`, gated endpoints as `forbidden`, and neither aborts the capture.
- [x] Add (Add) manifest `actuator: {requested, endpoints: {<id>: {status, file, bytes, sha256, errorCode}}}`; no endpoint payload is claimed when absent.
- [x] Add (Add) `--actuator` remains opt-in; default capture is unchanged.
- [x] Proof (Proof): fixture HTTP server covers available, gated-off, forbidden, malformed and truncated payloads; assert per-endpoint status and no crash.
- [x] Proof (Proof): live run against nop-app-erp records `unknown-biz-obj-name` and completes with the same page counts（345 pages）。

> Decision: manifest 状态把 `gated`（端点存在但开关关闭）与 `forbidden`（角色不足）分开记录，比本条 checklist 原文的「gated 记为 forbidden」更细，因此 exit criteria 的 absent/gated/forbidden/failed 四类才真正可区分。`--no-login` 与 sitemap `locale` 参数被拒时的降级是同一版本无关原则的补充能力。

Exit Criteria:

- [x] Actuator absence never changes sitemap/page results.
- [x] Capabilities drives the captured endpoint set.
- [x] Manifest distinguishes absent, gated, forbidden and failed.

## Phase 3 — Analysis Depth

Targets: `tools/analyze-runtime.mjs`, `tools/tests/analyze-runtime.test.mjs`

- [x] Add (Add) role exposure matrix from `sitemap.json`: per-role page counts, pages with no roles, and an explicit `devProfileMayDisableAuth` warning when permissions are empty.
- [x] Add (Add) resolved-vs-source i18n delta: for each page with both files, count keys present only in source, only in resolved, or with changed values; never resolve keys heuristically.
- [x] Add (Add) source-YAML fallback for page-source failures: resolve the page url to the application source file and record it, without parsing YAML in KMS.
- [x] Fix (Fix) module alias inference is reported in the analysis output (alias map + conflicts) so a future domain rename is visible.
- [x] Proof (Proof): fixture covers role matrix, i18n deltas, duplicate-key page with source fallback; real run on nop-app-erp reports 15 roles, 9 source failures with source paths.

Exit Criteria:

- [x] Every reported count is traceable to capture files.
- [x] Empty permissions are labeled as a profile artifact, not an authorization conclusion.
- [x] Duplicate-key pages have a source file backlink.

## Phase 4 — Knowledge Query Indexing And Closure

Targets: `tools/knowledge-query`, `docs/architecture/runtime-knowledge-ingestion.md`, `docs/context/project-context.md`

- [x] Add (Add) a corpus layout for runtime workdirs: manifest as document metadata, sitemap resources and analysis findings as chunks with backlinks.
- [x] Fix (Fix) `indexComplete:false` when any captured page failed or was quarantined; no silent partial index.
- [x] Proof (Proof): index a fixture runtime workdir twice -> byte-stable index except timestamps; query by page url, entity and error code returns the expected chunks.
- [x] Proof (Proof): full real run: capture -> secret scan -> analyze -> compare against a 100-page subset -> index; record every command and count.
- [x] Follow-up (Follow-up): propose the nop-code CLI/service parity follow-up in the nop-code repo plan `36-n11-symbol-identity-registry.md`.

Exit Criteria:

- [x] Runtime knowledge is queryable with provenance.
- [x] Quarantined or failed artifacts are excluded and reported.
- [x] Owner doc and project context verification commands are current.
- [x] Independent closure audit records receipts.

## Execution

- Executor: session-b9330113-6fa8-4338-81ad-897994c3ce54

## Draft Review Record

Note: the independent reviews ran after execution (status flow deviation: execute -> review -> audit), so each verdict was re-verified against the live repo rather than the draft text alone.

- dispatch review #review-r1-20261221-1-a1b2c3d4 to kms-plan-reviewer
- 2026-12-21：iteration 1，共识 reject #review-r1-20261221-1-a1b2c3d4
- dispatch review #review-r1-20261221-2-b2c3d4e5 to kms-plan-reviewer
- 2026-12-21：iteration 2，共识 reject #review-r1-20261221-2-b2c3d4e5
- dispatch review #review-r1-20261221-3-c3d4e5f6 to kms-plan-reviewer
- 2026-12-21：iteration 3，共识 pass #review-r1-20261221-3-c3d4e5f6

## Verification

- `test` = `node --test 'tools/tests/*.test.mjs'`（runtime 工具与仓库 tools 测试，75 pass / 0 fail）+ `pnpm -C tools/knowledge-query test`（含 `tests/runtime-corpus.test.ts`；699 pass / 10 skip / 0 fail）。
- `typecheck` = `pnpm -C tools/knowledge-query run typecheck`（tsc --noEmit，exit 0）。
- pass test 2026-12-21-runtime-tools exit=0
- Live capture：`node tools/ingest-runtime.mjs --base http://127.0.0.1:8012 --user "$ERP_USER" --password "$ERP_PASSWORD" --output analyzed/erp-runtime-capture --locale zh-CN --page-source --actuator --concurrency 4` -> 345 pages / 0 failed / 336 sources / 9 source failures / 166 secret matches（allow 159, redact 7, quarantine 0），`manifest.security.scannedFiles=686`；该实例拒绝 sitemap `locale` 参数并在降级后继续（`manifest.source.localeArgRejected=true`）。
- Manifest 决策可复核：用当前 `secret-scan.mjs` 重扫 `manifest.security.files` 的 23 个文件，22 个的 rule/decision 计数完全一致；`manifest.json` 自身的条目按契约只覆盖附加 `security` 块之前的正文（见 owner doc）。
- Live analyze：`node tools/analyze-runtime.mjs --capture analyzed/erp-runtime-capture --source-root /Volumes/data2/app/nop-app-erp --model-dir analyzed/erp-model --orm-dir analyzed/erp-orm` -> 325/325 应用页命中源码、259/345 实体映射、15 个角色（345 个 page resource，222 个无角色，345 个空权限 -> `devProfileMayDisableAuth=true`）、9 个 source 失败全部带 `sourceFallback`、i18n 对比 336 页（sourceOnly 33696 / resolvedOnly 1300 / changed 1137）。
- Live compare：`node tools/compare-runtime.mjs --baseline analyzed/erp-runtime-subset100 --current analyzed/erp-runtime-capture` -> added 245 / removed 0 / changed 0。
- Live index：`node index.ts --corpus <capture copy> --config <text-only config>` -> 357 runtime chunks，`indexComplete:true`；再次运行 0 inserted / 357 unchanged。FTS 查询命中：page url -> `page:/erp/md/pages/ErpMdMaterial/main.page.yaml`；entity `app.erp.md.dao.entity.ErpMdMaterial` -> 同上；`nop.err.core.json.duplicate-key` -> `finding:source-failure:...`。
- Quarantine 端到端：给 capture 副本注入一条 `security.quarantined` 后重新索引 -> package indexed=0 / failed=1 / 0 chunks，exit 1，`indexComplete:false`。

## Closure

- dispatch audit #audit-r1-20261221-1-d4e5f6a7 to kms-closure-auditor
- accepted #audit-r1-20261221-1-d4e5f6a7: Closure audit accepted (independent auditor): Phase 1-4 verified against the live repo - every capture artifact classified before write (README asserted and recorded; strict refusal wired into analyze/compare), actuator capture capabilities-driven and non-aborting, analysis depth and runtime provenance wired end-to-end, quarantine refuses indexing; tools 75/75, knowledge-query 709 tests / 699 pass / 10 skip / 0 fail, typecheck exit 0; no hollow or silently-skipped branch found.

## Deferred But Adjudicated
