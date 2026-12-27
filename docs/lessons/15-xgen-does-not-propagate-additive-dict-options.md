# 15-xgen-does-not-propagate-additive-dict-options

## Context

2026-12-27 上游 ERP 双 agent 共识裁决（`docs/discussions/2026-12-27-2100-consensus-{a3,b3}-approved-dict-ruling.md`）向 `module-projects/model/app-erp-projects.orm.xml` 的共享字典 `erp-prj/project-status` 补 `APPROVED` option 后，`mvn clean install -DskipTests` **BUILD SUCCESS 但零传播**：XGEN 生成链未把加性字典 option 同步到 `__XGEN_FORCE_OVERRIDE__` 运行期产物——`erp-prj-meta` 的 `project-status.dict.yaml`、`i18n/en/_erp-prj.i18n.yaml`、`erp-prj-dao` 的 `_app.orm.xml` 均保持旧值，且 `src` 与 `target/classes` 在生成前逐字节相同，构建毫无静默失败信号。KMS `MC-06` 读 `analyzed/`（由 ORM/配置摄入），不受此影响，但 UI 筛选层与运行期字典校验仍会用旧集合。

## Lesson

**对字典/枚举类加性修改，`mvn` BUILD SUCCESS ≠ 运行期产物已更新。**凡改动 ORM 内联 `<dicts>`/枚举，必须：改后 diff `src` 运行期 `_vfs` 产物 vs `target/classes`，未传播则手工同步同一加性变更（保持纯加性），并重跑增量构建确认 `target` 与 `src` 收敛。只信退出码会把静默漂移带进运行期。

## Promotion path

已在 `exec-approved-dict` 落实手工同步 + closure audit 复核 src↔target 一致；若再出现「ORM 改了、运行期字典没跟上」的静默漂移，提升为 check 脚本：对 `_vfs` 字典产物与 ORM 内联 dicts 做加性一致性比对。
