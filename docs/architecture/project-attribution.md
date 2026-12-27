# Project Attribution

## Purpose

`profiles/<project>.profile.yaml` is the machine authority for project identity, data-plane roots, and read-only discipline across analysis surfaces. `--project <短名>` is the mandatory first step of every analysis task; zero implicit cross-project reads are permitted.

## Profile Contract

`profiles/<project>.profile.yaml`：封闭键恰为 `{schema, project, displayName, allowedRoots, dataPlanes, anchors, semanticContracts, readonly}`。`schema` 常量 `project-profile-v1`；`project` 为 `[a-z][a-z0-9-]*` 短名；`displayName` 非空字符串；`allowedRoots` 为非空绝对路径数组（须真实存在，`kms` 为本仓根，`erp` 为 `/Volumes/data2/app/nop-app-erp`）；`dataPlanes` 为相对 `allowedRoots` 的非空路径数组；`anchors` 为非空字符串数组（指向本项目内真实文件路径）；`semanticContracts` 为 `semantic-contract-v1` 文件路径数组（可空数组）；`readonly: true|false` 为机器可执行只读标记（`erp` 必须 `true`）。未知/缺失键或越界根一律 fail-loud exit 2。

## Semantic Contract

`semantic-contract-v1`（JSON）：封闭键恰为 `{schema, from, to, allowedCrossings, epistemic, reason}`；`schema` 常量 `semantic-contract-v1`；`from`/`to` 为不同项目短名；`allowedCrossings` 为 `{anchor, fields, symbols}` 对象封闭键（`fields`/`symbols` 为字符串数组，可空数组）；`epistemic ∈ proved|measured|heuristic|judged`；`reason` 非空字符串。跨项目锚点仅当存在双方 profile 与合同且 `<anchor>` 命中 `allowedCrossings` 时放行，否则拒绝。

## Attribution Check Report

`project-attribution-check-v1` 顶层封闭键恰为 `{schema, runId, project, anchor, targetProject, contract, allowed, reasons, summary}`；`runId = pa- + sha256(canonicalJson(input))[0:16]`（canonicalJson 为 UTF-8 字节序键排序 JSON，无时间戳）；`allowed` 布尔；`reasons` 为封闭字符串数组（含 `E_MISSING_PROJECT|E_UNKNOWN_PROJECT|E_ANCHOR_ATTRIBUTION|E_CROSS_PROJECT_UNCONTRACTED|E_OUT_OF_BOUNDS_ROOT|E_PROFILE_SCHEMA|E_CONTRACT_SCHEMA|E_OUT_PROTECTED` 中的实际命中）；`summary` 封闭键 `{profileLoaded, anchorChecked, contractChecked}`；确定性排序、无时间戳、拒写 `analyzed/`。

## CLI

CLI `node tools/project-profile.mjs check --project <短名> [--anchor <project>:<path>] [--target-project <短名> --contract <contract.json>] [--strict] [--out <path>]`：usage/缺 `--project`/未知项目/profile 封闭键错/越界根/合同封闭键错/`--out` 写 `analyzed/` 一律 exit 2；归属或合同门拒绝且 `--strict` exit 1（不带 `--strict` 输出 `allowed: false` 报告 exit 0）；全部通过 exit 0。

第二项目真实正例锚点：`erp:docs/architecture/entity-state-machine-bean.md`（`/Volumes/data2/app/nop-app-erp` 中真实存在），`kms:docs/architecture/project-attribution.md`（本仓真实存在）；跨项目拒绝用例为 `--project kms --anchor erp:docs/architecture/entity-state-machine-bean.md --strict`。

## Zero Implicit Cross-Project Reads

Every anchor carries the `<project>:<anchor>` prefix. An anchor whose prefix differs from `--project` is refused unless both profiles exist and a `semantic-contract-v1` covering that anchor is presented. No default sibling checkout or `analyzed/erp-*` path may be read implicitly across project boundaries.
