# Architecture Docs Index

## Purpose

`docs/architecture/` defines the stable cross-cutting technical baseline for `nop-app-kms`.

Use `docs/design/` for app-layer feature and business design. Use `docs/architecture/` for technical structure that spans multiple features.

## Suggested Reading Order

1. `project-vision.md`
2. `system-baseline.md`
3. `module-boundaries.md`
5. more specific owner docs as the project grows

## Owner-Doc Rules

- keep one document responsible for one stable topic
- explain current rationale and constraints, not step-by-step history
- when implementation changes supported architecture, update the owner doc in the same change
- move rejected options and exploration notes to `docs/analysis/`
- cite the relevant app-layer owner doc under `docs/design/` when the technical rule exists to support a concrete product behavior

## Precedence Boundary

- `docs/design/` owns app behavior and feature semantics
- `docs/architecture/` owns technical structure and cross-cutting implementation rules
- if a question is about persistence or schema truth, the model/schema files themselves are authoritative

## Initial Owner Docs

- `project-vision.md` - product and system intent
- `system-baseline.md` - current stack and runtime baseline
- `module-boundaries.md` - package/module/domain ownership boundaries
- `service-discovery-convention.md` - the cross-service self-description/discovery contract (root banner, capabilities, OpenAPI)
- `project-attribution.md` - `profiles/<project>.profile.yaml` machine authority, `--project` mandatory first step, `<project>:<anchor>` attribution, `semantic-contract-v1` and `project-attribution-check-v1`
- `spec-authoring-runbook.md` - 需求层规约（spec-input-v1）编写方法面 owner doc：锚定纪律（C1）/承载源实测先行（C2）/三形态选用/降级口径/disposition 通路/fixture 范式/schema v2 候选引用（工具基座 `tools/spec-obligations.mjs`）
