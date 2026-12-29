# erp-rules-baseline — 五 checker 棘轮 baseline 快照（WI18）

工具语义权威：`tools/lib/ratchet-baseline.mjs`（invariant-guards.md 模式 b 移植；键归一化 Decision 在其头注释）。
计划：`docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-2130-wi18-ci-gate-plan.md`。

## 棘轮规则（Ratchet Discipline，收缩/扩张纪律——本目录权威声明）

- **对账键** = `<file>|<rule>|<归一化命中文本>`（不含行号，行号漂移不误伤）。
- **门语义 = 计数版子集（⊆）**：每键当前次数 ≤ baseline 记录次数 → 绿；超计数或 baseline 外新键 → 红；次数减少 → 绿。**不要求全绿**——存量 FAIL 面合法驻留，门只挡新增。
- **收缩**：只能随 ①WI5-WI8 修复批次落地 ②裁定终态（如 CTRL-SVC-NAMING、STRUCT-04 方案拍板、ORM-06「360」、E2E diag 白名单裁定）③GEN-01 regen 批次登记 而收缩，且每笔收缩须可追溯引用（commit / 台账 §节 / 登记条目）。收缩操作 = 随该批次重跑 `--emit-baseline` 并在 commit message 引用依据。
- **禁止无依据扩张**：baseline 只允许收缩，不允许把新命中"合法化"入快照（扩张 = 棘轮倒退）。若门红因真实新增命中，正确动作是修掉新增面或走裁定登记后按上述收缩通道重生成——而不是扩 baseline。
- **快照生成**：`node tools/check-<x>.mjs --repo ../nop-app-erp [--orm analyzed/erp-orm] --emit-baseline tools/data/erp-rules-baseline/<x>.json`；对账即 `--baseline tools/data/erp-rules-baseline/<x>.json`（聚合入口 `npm run check:ci-gate`）。

## 初始快照统计（2026-12-29 实测，kms 会话 exec-wi18-gate 对 erp 工作树现场重跑）

| 快照 | keys | hits | 逐规则分层 |
| --- | --- | --- | --- |
| java-style.json | 1 | 1 | STYLE-CTRL-SVC-NAMING ×1（待用户裁定，登记 §2） |
| biz-structure.json | 70 | 76 | STRUCT-08 ×54（须修 WI5-WI8）+ STRUCT-04 ×16（方案拍板前置）+ STRUCT-05 ×6（须修） |
| orm-rules.json | 36 | 36 | ORM-07 ×31 + ORM-01 ×4（须修）+ ORM-06 ×1（待裁定「360」） |
| test-e2e.json | 12 | 12 | TEST-GRAPHQL-ENGINE ×7（须修）+ E2E-GRAPHQL-ASSERT ×5（diag 待裁定维持 FAIL，登记 §19） |
| repo-process.json | 86 | 86 | GEN-01 ×85（regen 批次登记面）+ LOG-01 ×1（真实违规，erp 侧修复面） |
| **合计** | **205** | **211** | 待裁定 + 须修未完成 + GEN-01 regen + LOG-01，无一层为零 |

> 偏差记录：计划 Baseline 节的 502 分层为计划起草时实测；本快照为 WI18 执行时对 erp 工作树**现场重跑**实测（并行会话已修 ORM-02 ×192、ORM-07 部分与部分 GEN-01 面）。棘轮基线以执行时快照为准；修复面收缩归后续批次按上述纪律落地。
>
> 已知边界：GEN-01 键来自 erp 工作树"进行中变更面"（未提交/未跟踪生成文件）——erp 侧并行会话的新增脏面会表现为新键门红，属真实信号；干净 checkout（CI 形态）零变更面平凡绿（工具显式打印，不静默）。LOG-01 聚合条目键为规则级（不携文本），计数语义仍成立。
