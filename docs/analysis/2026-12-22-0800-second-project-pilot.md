# 2026-12-22-0800 第二项目试点报告（WI12）

> Roadmap: `docs/roadmaps/analysis-generalization-roadmap.md` G5-WI12。
> 目的：在非 erp 项目上实跑 G1–G4 的机制，记录哪些真正可迁移、哪些在此工作区不可演练、以及遇到的摩擦与修复。

## 环境

- 第二项目：`/Volumes/data2/app/nop-entropy`，HEAD `1ab3348c0a`（2026-12-22T07:31+08:00）。
- 分析工具：本仓 `nop-app-kms`（版本见本报告所在提交）。
- 只读：试点没有修改 nop-entropy 的任何文件。

## 迁移矩阵（实测）

| 机制 | 在 entropy 上可演练？ | 实测证据 | 摩擦与修复 | 后继 |
| --- | --- | --- | --- | --- |
| distinct-id 计数（WI1） | **不可** | checkout 内 `.orm.xml` = 0（`find ... -name '*.orm.xml'`） | 无对象可跑 | 若 entropy 暴露 ORM 索引再演练 |
| declared-edge union（WI3） | **部分** | 可达性可跑；union 无声明边可并 | `_tmp` 是 symlink（根级 `find` 不跟随）；守卫是子元素 `<when>` 而非属性 | 无（规则已可移植） |
| P5 多目标口径（WI5） | **可** | `approval-axis`: NA(no-shadow-candidates)；`creditcard-lifecycle.validated`: 带守卫多组 → FAIL；`p5-cross-project.test.mjs` 3/3 | P1 witness 按模型序不排序（记录，不假设 sorted） | 无 |
| P1 declared-only（WI4） | **不可** | 无可跟踪的 `state-machine.xdef` 源（只有 target/_tmp 生成物） | 无 | xdef 源可得时再做 |
| benchmark schema + harness（WI6/WI7/WI8） | **可** | 6 题 `analysis-benchmark-v1`，`benchmark-verify` OK（真实 replay） | 证据面只有 `FSM`/`KERNEL`/`TREE`（无 model/orm/runtime 索引） | 无 |
| decision registry（WI9） | **机制通用，未演练** | entropy 没有决策登记文件 | 无 | 出现登记需求时用同一校验器 |
| convergence report（WI10） | **不可** | entropy 没有 MC 一致性报告 | 无 | entropy 侧接入检查器后 |
| baseline discipline（WI11） | **机制通用，未演练** | entropy 没有本仓意义的基线文件；机制已在 KMS failset 上实测 | 无 | 出现基线时用同一工具 |

## 结论

- **真正跨项目有效的机制**（在 entropy 真实语料上跑过）：P5 口径与共享 kernel 判定、基准 schema 与 replay harness、可达性规则。
- **在此工作区不可演练的机制**（原因均为结构性且已实测）：依赖 ORM/模型索引的计数、声明边 union、xdef 属性、收敛计数。
- **没有发现「只在 erp 成立」的机制**：所有未演练项都是**缺语料/缺 schema 源**，而不是机制本身依赖 erp 的形状。
- 试点期间对工具/测试做的调整：测试 helper 读取子元素 `<when>`；`_tmp` pilot 目录显式列出；不对 kernel witness 的排序做假设。

## 后继

- 若 `nop-entropy` 后续提供 ORM 索引或可跟踪的 `state-machine.xdef`，重开对应机制（重开事件：该文件出现在 checkout 的跟踪树中）。
