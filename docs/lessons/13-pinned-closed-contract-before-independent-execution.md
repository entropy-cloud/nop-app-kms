# 13-pinned-closed-contract-before-independent-execution

## Context

`analysis-capability-supremacy-roadmap.md` 的 19 个 plan 全部由独立 cold-start 子代理执行。前 6 个 WI（WI1–WI6）的 draft review 中，WI4/WI5/WI6 三次被拒，原因相同：plan 仅用 prose 命名新报告 schema（`semantic-analysis-v1`、`field-coverage-certificate-v1` 等）和「五条件否定门」「14 字段证据」，却把具体键集/枚举/公式留给 Phase 1 由**同一执行者**创建的新 owner doc 定义——构成循环权威，cold session 无法在 chat closed 下实现，closure audit 也没有固定验收契约。WI9/WI10/WI11/WI12/WI13/WI14/WI15/WI16/WI17/WI19 在 Current Baseline 固定完整封闭契约并规定「Phase 1 owner doc 只能照录、不得改写」后，全部一次通过 draft review。

此外 WI7 的初稿把「门失败降级」误写为 `not-covered`，与 WI6 已钉死的「门通过才得 `not-covered`/`refuted`，门失败一律降 `unknown`」相反；WI8 初稿写了图中不存在的 `rule`/`testcase` 节点类型与错误的夹具路径。两者都靠对照已落地事实面在 draft review 阶段拦下。

## Lesson

**独立执行前必须在 plan 的 `Current Baseline` 固定可机械核对的封闭契约**（顶层/子对象键集、枚举值、`runId` 与 digest 的 canonicalJson 公式、CLI exit 表、与既有 schema/词表/夹具的真实路径与 sha256 前缀），并写明 Phase 1 owner doc「只能照录、不得改写」。不要命名一个尚未存在的 schema 再把定义委托给同一执行者。对既有检查器/数据面，写 plan 前先实测节点类型、计数与夹具路径，禁止凭 roadmap 词表或记忆推断。

## Promotion path

已由 `tools/plan-status.mjs --check` + draft-review 回执门承载契约完整性；若再出现「plan 与已落地数据面类型/路径不符」，把类型与路径存在性检查提升为 plan draft 的机械预检脚本。
