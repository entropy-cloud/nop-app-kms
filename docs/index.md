# nop-app-kms Docs Index

## Purpose

This `docs/` tree is the durable memory and routing surface for `nop-app-kms`.

- start here before making workflow, requirement, design, or implementation changes
- prefer the smallest file that answers the current question
- keep durable conclusions in files, not only in chat

## Routing Authority

- `docs/index.md` (this file) owns navigation and directory responsibilities
- `AGENTS.md` owns agent workflow rules and task routing
- `docs/design/` and `docs/architecture/` own the stable project attractor

## Read This First

| If you need to... | Read |
| --- | --- |
| Understand mandatory AI context | `docs/context/README.md` → `project-context.md`, `ai-autonomy-policy.md`, `codebase-map.md` |
| Record a requirement clarification discussion | `docs/age-guides/discussion-writing.md` |
| Process raw external input | `docs/age-guides/input-processing.md` |
| Record manual/exploratory testing | `docs/age-guides/testing-note.md` |
| Look up coding conventions | `docs/architecture/coding-conventions.md` |
| Follow the default development workflow | `docs/age-guides/application-development-workflow.md` |
| Run the roadmap → goal-directed → accepted-plan delivery loop | `docs/age-guides/roadmap-goal-execution.md` |
| Run that loop in explicit fast/parallel mode | `docs/age-guides/parallel-roadmap-execution.md` |
| Know where a document belongs / how to name it | `docs/age-guides/doc-organization.md` |
| Choose the next work item | the roadmap in `docs/roadmaps/` + `docs/age-guides/roadmap-authoring.md` |
| Understand the project goal and product shape | `docs/architecture/project-vision.md` → `docs/design/app-overview.md` |
| Deploy / operate local model services | `docs/handbook/local-model-deployment.md` → `docs/architecture/llm-config-decision.md` |
| Understand the current app-layer baseline | `docs/design/app-overview.md` |
| Classify derived knowledge / define a report envelope | `docs/design/knowledge-surface-epistemics.md` |
| Understand requirement traceability semantics, identity rules, and AI/human confirmation boundaries | `docs/design/requirements-traceability-design.md` |
| Understand the current technical baseline | `docs/architecture/system-baseline.md`, `module-boundaries.md` |
| Understand or operate the PDF pipeline REST service | `docs/architecture/pdf-pipeline-service.md` → `docs/roadmaps/pdf-pipeline-service-roadmap.md` |
| Plan or review multi-format (Office/legacy) document support | `docs/roadmaps/multi-format-document-pipeline-roadmap.md` → `docs/discussions/2026-12-22-2130-office-format-support.md` |
| Deploy or operate the PDF pipeline service (install, tokens, logs, backup, upgrade, troubleshooting) | `docs/handbook/pdf-pipeline-operations.md` |
| Route a task before coding | `AGENTS.md` Task Routing → `docs/skills/README.md` + the owner doc |
| Start or review a non-trivial implementation | `docs/age-guides/plan-authoring-and-execution.md` + the active plan |
| Review audit workflows | `docs/age-guides/audit-execution.md` + the relevant prompt in `docs/skills/common/` |
| Pre-flight a non-trivial change hand-off | `docs/age-guides/change-handoff-checklist.md` |
| Clarify a fuzzy requirement | `.agents/skills/nop-grillme/SKILL.md` |
| Read raw external inputs (on demand) | create `docs/input/` per `docs/age-guides/doc-organization.md` |
| Read reference-project research reports | `docs/references/README.md` |
| Review tradeoffs or open investigations | `docs/analysis/README.md` |
| Review recent implementation history | `docs/logs/index.md` |
| Look up a past subtle regression | `docs/bugs/` (guide: `docs/age-guides/bug-fix-note.md`) |
| Review durable lessons | `docs/lessons/README.md` |
| Read implementation-ready requirements | `docs/requirements/README.md` |

## Recommended Default Path

1. `docs/context/`
2. `docs/roadmaps/` when choosing work
3. `docs/requirements/` → `docs/design/` / `docs/architecture/`
4. route the task and select candidate skills
5. `docs/plans/<roadmap-slug>/` when planning triggers apply
6. independent execution → independent closure audit
7. `docs/logs/`, and `docs/bugs/` when needed

## Directory Roles

Default skeleton:

- `docs/context/` - mandatory AI context and autonomy rules
- `docs/age-guides/` - AGE template workflow guides (normative)
- `docs/handbook/` - 本项目产出的操作手册/runbook/walkthrough/领域教程（lookup/how-to）
- `docs/references/` - 外部收集的参考资料（转录/语料与厂商调研）
- `docs/roadmaps/` - roadmaps: milestone/work-item status surfaces
- `docs/plans/<roadmap>/` - execution plans with closure criteria
- `docs/requirements/` - synthesized implementation-ready requirements
- `docs/design/` - stable app-layer owner docs
- `docs/architecture/` - stable technical owner docs
- `docs/audits/` - stored audit records
- `docs/analysis/` - investigations and tradeoffs
- `docs/lessons/` - durable engineering lessons
- `docs/bugs/` - regression history and root-cause notes
- `docs/issues/` - unresolved-issue intake, one `ISS-NNNN-<slug>.md` per problem (`docs/age-guides/issue-writing.md`; on demand)
- `docs/registries/` - manually maintained machine-readable authoritative registries with schema + validator (on demand)
- `docs/generated/` - derived read-only indexes/reports, regenerable, never hand-edited (on demand)
- `docs/logs/` - dated implementation memory
- `docs/skills/common/` (+ your shelf) - reusable prompts and playbooks

On-demand (see `docs/age-guides/doc-organization.md`): `docs/discussions/`, `docs/input/`, `docs/testing/`, `docs/references/` (reference-project research reports; created for the knowledge-query platform design), `docs/retrospectives/`, `docs/examples/`, `docs/articles/` (long-form explanatory articles synthesizing project practice; first entry: [模型驱动架构下AI原生开发的最佳实践](articles/model-driven-ai-native-development-best-practices.md)), `docs/archive/`.

## Core Principle

Use files for durable truth: requirements capture what to build; design and architecture capture what must stay true; roadmaps capture what remains; plans capture how a slice closes; audits capture how claims were challenged; logs, tests, and bug notes preserve proof and memory.

## Naming Rule

Stable owner docs keep stable names; time-sensitive records use dated names — see `docs/age-guides/doc-organization.md`.
