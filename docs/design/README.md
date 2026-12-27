# Design Docs Index

## Purpose

`docs/design/` holds stable app-layer owner docs.

Use this directory for:

- product feature baselines
- page and flow behavior
- roles and permissions
- app-shell behavior

Use `docs/architecture/` for cross-cutting technical structure.

## Scope Boundary

- `docs/requirements/` owns what should be built for the current slice
- `docs/design/` owns the stable app-layer baseline after that slice is accepted
- `docs/architecture/` owns technical design and cross-feature structure

When a feature depends on both business design and technical design, keep the two concerns in separate files and cross-reference them.

## Starter Files

- `app-overview.md`
- `feature-inventory.md`
- `roles-and-permissions.md`

## Domain Design Sets

- `business-semantic-core.md` — 受限业务语义内核规范权威（词法/语法、无隐式转换类型系统、规范 IR 与 `exprHash`、封闭十类约束 kind、`semantic-validation-v1` 封闭键报告）；执行面见 `docs/roadmaps/analysis-capability-supremacy-roadmap.md`。
- `field-observability-epistemics.md` — 字段可观测性认识论权威：六条正交状态轴、一命题一证书 `field-coverage-certificate-v1`、最小 14 字段证据、五条件严格否定门与禁止 `no-hit → absent/unused` 转述；执行面见 `docs/roadmaps/analysis-capability-supremacy-roadmap.md`。
- `fsm-proof-toolchain.md` — nop 声明式 DSL 证明校验工具链设计权威（语义模型 / 普查 / 求值 / 判定报告 schema v2）；执行面见 `docs/roadmaps/nop-platform-proof-completion-roadmap.md`。
- `knowledge-surface-epistemics.md` — 派生知识的认识论分类权威（四类准入测试、报告信封 `knowledge-report-v1` 的封闭键 schema、消费规则、自由度账本）；执行面见 `docs/roadmaps/knowledge-surface-roadmap.md`。
- `requirements-traceability-design.md` — KMS 需求追溯语义权威：概念模型、身份与命名空间纪律、追溯关系与证据契约、生命周期/确认/覆盖度推导、查询契约、DSL/证明结果接入与 AI/人类权限边界。
- Template source workspace only: `source:docs/design/age-autonomy/00-overview.md` — AGE Ledger · Law · Supervisor · Efficiency owner docs; not part of the installed consumer baseline.
