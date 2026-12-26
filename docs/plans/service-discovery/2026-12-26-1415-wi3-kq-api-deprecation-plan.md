---
status: active
mission: service-discovery
work-item: M2-WI3
verify: [typecheck, test]
---

# 2026-12-26-1415-wi3-kq-api-deprecation-plan knowledge-query `GET /api` 废弃标记

> Source: docs/requirements/2026-12-26-service-discovery-unification.md；docs/roadmaps/service-discovery-roadmap.md M2-WI3；docs/architecture/service-discovery-convention.md §Deprecation
> Related: docs/plans/service-discovery/2026-12-26-1400-wi2-kq-operation-catalog-plan.md（已交付：注册表与投影端点）

## Current Baseline

- WI2 已交付：`api-catalog.ts` 为单一操作注册表，`apiCatalog()` 为纯投影；`GET /v1/capabilities`、`GET /openapi.json` public 上线；`GET /api` 响应被 `tests/discovery-consistency.test.ts` golden fixture 与 wire 断言冻结（31 行 wire-frozen endpoints，`deprecations: []` 为空数组）。
- `ApiCatalog` 接口已含 `deprecation_policy` 与 `deprecations: {route, since, removal, successor}[]` 字段（现为空）。
- 缺口：`GET /api` 响应无废弃标记、无 successor、无移除时限；文档未声明废弃期。

## Goals

- `GET /api` 响应进入废弃期（约定 §Deprecation）：响应携带废弃标记 + successor `/v1/capabilities` + 移除时限。期限：自 2026-12-26 起约定默认 90 天，**最早移除 2027-03-26**（WI4 的执行门）。
- 实现走注册表投影：`deprecations[]` 填入 `/api` 条目，并新增顶层标记字段（如 `deprecated: true`、`successor`、`removalDeadline`）由同一声明投影——不产生第二手写清单。
- 文档同步：owner doc `docs/architecture/knowledge-query.md` §Surfaces Discovery 声明废弃期与移除时限；约定 §Deprecation 为契约权威，不重述。
- 一致性/契约测试更新：golden fixture 按**增量字段**更新（这是本 WI 唯一有意 wire 变更：纯增量，旧客户端按未知字段忽略），并新增断言：`/api` 响应含废弃标记、successor、移除时限且与注册表声明一致。

## Non-Goals

- 不移除 `GET /api`（WI4，最早 2027-03-26 废弃期满后另立执行）。
- 不改 `deprecation_policy` 文案之外的业务端点语义；不动 `/v1/capabilities`、`/openapi.json`、`/v1/openapi.json`。
- 不修改 web console 对 `/api` 的消费（WI4 时核验归零；本 plan 先检索确认消费点并在日志记录证据）。

## Task Route

- Type: `app-layer design change`
- Owner Docs: docs/architecture/knowledge-query.md（§Surfaces）、docs/architecture/service-discovery-convention.md §Deprecation（只读权威）
- Skill Selection Basis: Skill: none

## Infrastructure And Config Prereqs

- No infra prereqs beyond existing baseline。
- 验证命令：`pnpm -C tools/knowledge-query run typecheck`；`pnpm -C tools/knowledge-query run test`。

## Phase 1 — 废弃标记投影与 wire 增量

Targets: `tools/knowledge-query/src/api-catalog.ts`, `tools/knowledge-query/tests/discovery-consistency.test.ts`（golden fixture）
Skill: none

- [x] Add: 注册表声明 `/api` 废弃（since 2026-12-26, removal 2027-03-26, successor /v1/capabilities）；`apiCatalog()` 投影 `deprecations[]` 条目与顶层 `deprecated`/`successor`/`removalDeadline` 标记；`/api` 之外的响应不变。
- [x] Fix: golden fixture 与 wire 断言按增量字段更新（记录这是有意的增量 wire 变更）；新增断言：标记存在、值与声明一致、successor 可解引用（`/v1/capabilities` 200）。
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] `GET /api` 每次响应携带废弃标记 + successor + 移除时限（投影自唯一声明）。
- [x] 除标记字段外 `/api` 响应其余内容与 WI2 冻结形态逐字段一致。
- [x] No owner-doc update required（Phase 2 一并落）。
- [x] No log entry required（聚合条目 Phase 2 落）。

## Phase 2 — 文档同步与收尾

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-26.md`
Skill: none

- [x] Fix: owner doc §Surfaces Discovery 条目补废弃期声明（`GET /api` deprecated since 2026-12-26, removal 2027-03-26, successor `/v1/capabilities`）。
- [x] Add: 消费方检索：grep web console/测试对 `/api` 的依赖并在日志记录证据（为 WI4 归零核验打底，不改动）。
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck && pnpm -C tools/knowledge-query run test` 全绿。
- [x] Proof: `node tools/plan-status.mjs --check docs/plans/service-discovery/2026-12-26-1415-wi3-kq-api-deprecation-plan.md` 干净。
- [x] Add: `docs/logs/2026/12-26.md` 追加聚合 closure 条目。

Exit Criteria:

- [x] 文档声明与实现一致（时限、successor）。
- [x] `docs/logs/` 聚合条目落地（含消费方检索证据与 record-note 评估）。

## Execution

- Executor: executor-wi3

## Draft Review Record

- dispatch review #review-2026-12-26-1415-wi3-1-2c8cc63f to reviewer-wi3
- 2026-12-26：iteration 1，共识 pass #review-2026-12-26-1415-wi3-1-2c8cc63f

## Verification

- payload a1c0dda3f96a55f54f465aa34cd28a8725d468139d4095b19a3f93089c6b53b7 base=07f6fd7c0d38a6d98913cabdfba035f3293ec9b9 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-26.md","docs/plans/service-discovery/2026-12-26-1415-wi3-kq-api-deprecation-plan.md","docs/roadmaps/service-discovery-roadmap.md","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/tests/discovery-consistency.test.ts","tools/knowledge-query/tests/fixtures/golden-legacy.json"]
- pass typecheck <runId> exit=0 payload=a1c0dda3f96a55f54f465aa34cd28a8725d468139d4095b19a3f93089c6b53b7
- pass test <runId> exit=0 payload=a1c0dda3f96a55f54f465aa34cd28a8725d468139d4095b19a3f93089c6b53b7

## Closure

- dispatch audit #audit-2026-12-26-1415-wi3-1-b957f0ef to auditor-wi3
- accepted #audit-2026-12-26-1415-wi3-1-b957f0ef: independent closure audit by auditor-wi3 — single API_DEPRECATION declaration (since 2026-12-26, removal 2027-03-26, successor /v1/capabilities) projected into deprecations[]/deprecated/successor/removalDeadline; golden fixture diff verified purely additive (only deprecations value + 3 new marker fields, all other envelope fields unchanged); tests assert markers == declaration and successor dereferences 200; typecheck exit=0 and 889-test suite 878 pass / 0 fail run by auditor; snapshot recomputed by auditor matches payload exactly; camelCase removalDeadline adjudicated non-blocking (frozen envelope already mixes casing; typed interface + fixture + test keep it consistent); log entry carries consumer-scan evidence and an explicit considered-negative record-note assessment; all 7 payload paths plan-scoped whole-file ownership. payload=a1c0dda3f96a55f54f465aa34cd28a8725d468139d4095b19a3f93089c6b53b7 ownership=whole-files

## Deferred But Adjudicated
