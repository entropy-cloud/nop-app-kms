# 2026-12-29 WI11 规约试点收口评审（裁定门）

> 角色：评审型工作项，评审者=本会话（exec-wi11-gate）；按 roadmap 规则本 WI closure 需独立 auditor 复核，本文档为 auditor 复核对象。
> 输入：WI10 结论档 `2026-12-29-wi10-finance-trace-reconcile.md`、分析报告 §4.4（5 缺口）、WI9/WI10 计划 Verification（`docs/plans/erp-compliance-and-spec-reasoning/`）、erp `docs/architecture/checker-exemption-registry.md`（三分类对照素材）、WI10 audit #audit-20261229-wi10-pilot-1-88d3c1f5 findings。

## 1. Finding 修复（audit-8 载体，实测后修）

1. **source 行号锚 off-by-one 统一修正**：实读 erp `docs/requirements/product-baseline.md` 确认借贷平衡需求行实位 `:21`（`:20` 空行）。修正：
   - `tools/data/spec/finance-pilot.json`：`:20`→`:21`（fin-balance-invariant / fin-balance-required ×2）；
   - `tools/data/spec/finance-loan-balance.json`：`:20`→`:21`（fin-voucher-loan-balance）；
   - WI10 结论档与分析报告 §4.4 缺口①的 `:20` 文字锚同步修正。
   - **弱语义锚处置**：`:29`（原「3. 采购发票登记」行）4 条 fin-post-* judgment/step 按实读重锚至 `:21`——`product-baseline.md:21` 是需求文档唯一财务语义行（「凭证过账时借贷必须平衡…失衡过账被拒绝」），承载过账/拒绝语义；对 fin-post-idempotent（POSTED 态重过拒绝）/fin-post-guard（期间锁定守卫）属**弱锚**（需求文档无专属幂等/守卫需求行）。`fin-close-sequence` 维持 `:13`（产品基线摘要，财务域列名行）加注**域级弱锚**——需求文档无期末结账序列需求行，该缺口本身印证 §4.4 缺口②（域级编排无 schema 形态与需求承载）。弱锚清单集中登记于本文 §4。
2. **validateSourceRef 行语义校验**：实测确认 `tools/spec-obligations.mjs:114-127` 仅校验白名单前缀 + 文件存在 + 正整数行号，无行内容语义校验（schema 封闭键 `{file,line}` 亦无法承载行语义断言）。已补入分析报告 §4.4 **缺口⑤**（行语义校验缺失），缓解=人工锚定纪律 + WI11 修正流程；实现归 schema v2 候选，不在本 WI 实现。
3. **WAIVED 豁免样本补入演练**：选 erp checker-exemption-registry **§9 STRUCT-19 ×6**（`**/spi/**/model/**` 外部 SPI 契约 DTO，EDL 传输/OCR/电子签 provider 适配，登记裁定「豁免（外部 SPI 契约形状）6/0/0」）为真实豁免形态，做 disposition=WAIVED 演练条目（§4.3）。schema v1 无 disposition 键（`SOURCE_KEYS`/`*_KEYS` 全封闭），故演练以**文档演示**承载，同步登记 schema v2 候选（disposition/WAIVED 承载键）。

修复验证：`npm run test:spec` 36/36 绿 + `node --test tools/tests/trace-reconcile.test.mjs` 4/4 绿（本会话独立复跑，锚修正后全绿）。

## 2. 试点证据汇总

**规约面（finance-pilot.json 7 条 + loan-balance 重复锚定 1 条）**：

| 类别 | 条目 | 判定 | 证据承载 |
| --- | --- | --- | --- |
| 真实 SATISFIED（4） | fin-post-idempotent / fin-post-guard / fin-post-step / fin-close-sequence | 真实 wi23 trace 投影 SATISFIED | steps `expectedKind` 实证重过拒绝/守卫求值；snapshots `edges[].when` 守卫表达式全文侧账 |
| 漂移（2，如实登记未反向改 trace） | 期间链形状（OPEN→CLOSED 直连，CLOSING 无迁入边）；steps 无 `guardEvalResult` 键 | 规约断言（计数型 ensures）对两种链形均成立 | WI10 结论档 §2 |
| 缺口（4+1） | §4.4 缺口①聚合守恒无真实运行捕获 ②域级编排无 schema 形态 ③`_tmp/wi23` 非持久归档 ④guardEvalResult 缺失 ⑤SourceRef 行语义校验缺失（本 WI 补登） | fin-balance-invariant 降级「合成 judge + 静态锚定」，不宣称聚合面已真实验证 | 分析报告 §4.4 |
| hardening 闭环 | E_GATE_CYCLE 三色 DFS（gate 互引环拒绝，含自引） | audit-8 实测修复成立 | roadmap Deep Audit Record audit-8 |
| WAIVED 演练（1） | STRUCT-19 ×6 disposition=WAIVED 演练条目（§4.3） | 文档演示，schema v1 无承载键 | 本文 §4.3 |

**验证基线**：WI10 收口时 audit-8 独立复跑 test:spec 36/36 + trace-reconcile 4/4；本会话锚修正后复跑同绿。

## 3. 三分类 Accountability 首次全量演练结论

> 三分类：声明不变式（invariant）/ 命令式+结果不变式（judgment+step）/ 显式豁免（WAIVED）。

### 4.1 声明不变式

- `fin-balance-invariant`（+ loan-balance fixture 同构条目）：Σdebit==Σcredit 可在 schema 层表达并被 judge 三值判定（正反样本+witness 重放实测在测）。
- **遗留面**：真实运行金额数据不在任何现有 trace 数据面内（缺口①）——该类目前只能「合成判定 + 静态锚定」，聚合面真实验证依赖 M5 fact 捕获。

### 4.2 命令式 + 结果不变式

- judgment ×4 + step ×2 全部落在真实 FSM trace 投影上，requires/ensures/gate 三形态均实测在测；gate 互引环 hardening 闭环。
- **遗留面**：域级编排序列（期末结账 xbiz 编排）无 schema 形态（缺口②）；trace 无 guardEvalResult（缺口④）使守卫求值只能间接证据；`_tmp/wi23` 生命周期约束可重放性（缺口③，归 WI18）。

### 4.3 显式豁免（WAIVED 演练条目）

- **演练对象**：erp checker-exemption-registry §9 STRUCT-19 ×6（外部 SPI 契约 DTO）。
- **演练条目（演示形态，非 schema v1 可执行）**：
  - `id`: `waived-struct19-spi-dto`；`disposition`: `WAIVED`；`scope`: `erp module-{b2b,contract}-*/*/**/spi/**/model/**`（6 处）；`reason`: `external-contract-shape`（外部协议返回语义须原样建模，平台异常通道无法横穿 SPI 边界，失败由 BizModel 转换落库）；`authority`: checker-exemption-registry §9；`expiry/review`: 随登记文档复核周期。
- **演练结论**：三分类中「显式豁免」在 spec schema v1 **无承载键**——judge 三值（SATISFIED/VIOLATED/UNPROVABLE）+ 人工豁免登记是当前唯一通路；若第三域推广带来大批豁免条目（erp 登记面 ~1900 处先例），无 disposition 键会导致豁免面在 spec 对账报告里表现为 UNPROVABLE 噪声。**disposition/WAIVED 承载键列入 schema v2 候选（M4 前置条件 §6.1-C3）。**

### 4.4 覆盖率与遗留面总判定

finance 核心判断逻辑 7 条规约（5 主条目 + 2 辅助 judgment）**三分类落位覆盖率 7/7（100%）**：invariant ×1（+1 同构）、judgment+step ×6 全部有判定结论与证据承载。但**证据质量分档**：真实 trace 真实验证 4 条；合成判定 + 静态锚定 1 条（聚合面）；域级弱锚 1 条（fin-close-sequence，需求承载缺失）。遗留面 = §4.4 五缺口 + 弱锚 5 处（fin-post-* ×4 弱锚 + fin-close-sequence 域级锚），均有归属（schema v2 / WI18 / M5）。

## 5. 锚定现状弱锚清单

| 锚 | 条目 | 弱锚性质 | 处置 |
| --- | --- | --- | --- |
| product-baseline.md:21 | fin-balance-invariant / fin-balance-required / fin-voucher-loan-balance | 强锚（需求行实位，WI11 修正） | 无遗留 |
| product-baseline.md:21 | fin-post-idempotent / fin-post-repost-rejected / fin-post-guard / fin-post-step | 弱锚（唯一财务语义行，无幂等/守卫专属需求行） | 已重锚+加注；补需求行归 erp 需求维护，不阻塞 M4 |
| product-baseline.md:13 | fin-close-sequence | 域级弱锚（摘要行，无结账序列需求行） | 加注；印证缺口② |

## 6. M4 / M5 裁定建议

### 6.1 M4 推进建议：**GO-with-conditions**

试点已证明：schema v1 三形态封闭可判定、judge+witness 可重放、真实 trace 投影链路可跑通、三分类演练可全量落位。推进 sales 试点（WI12）具备方法面基础。**条件**：

- **C1 锚定纪律门**：每个规约条目的 source 锚须实读核对行内容（本文 §5 流程模板化进 WI13 runbook）；validateSourceRef 行语义校验入 schema v2 后成为硬门。
- **C2 事实承载先行**：sales 试点（信用检查/核销守恒）**先确认投影事实的真实承载源**（trace/运行数据/合成降级口径）再写规约，禁止先写规约后造无承载的纯合成对账冒充真实验证（WI10 D1 教训的正面化）。
- **C3 WAIVED 承载**：disposition/WAIVED 键随 schema v2 落地；在落地前 sales 试点豁免条目沿用「UNPROVABLE + 登记文档链接」通路且数量须显式登记。
- **C4 WI14 并行**：feature-coverage 扩全与 M4 无依赖，可并行推进（其 none/full 分布是规约覆盖选型的输入）。

### 6.2 M5 平台投入建议：**暂缓全面投入，有条件启动前置件**（WI15 裁定门输入，非最终裁定）

- **依据**：①聚合守恒面（规约最有价值的判定面）当前**无真实运行捕获**（缺口①）——静态求解器即使投入，无 fact 捕获则聚合证明仍是「静态对静态」，无法闭环「实现与描述一致」的业务诉求；②BigDecimal 线性算术决策过程 + ConstraintEngine proof adapter 是 roadmap 标注的最大件（WI16），成本前置而收益依赖①；③试点已用极低成本（复用 fsm-lib/obligation 基座）拿到拓扑/守卫面真实验证，说明「先动态对账、后静态求解」的顺序收益更高。
- **建议顺序**：暂缓 WI16 求解器本体；**有条件启动**前置件——(a) erp-runtime-capture 最小切片（业务运行凭证/聚合 fact 采集 harness，消解缺口①）；(b) WI18 CI 接线（对账门常态化 + fail-loud）。二者完成且合规/审计需求确认后，WI15 再裁 WI16 全量投入。
- **触发条件（转「推进静态证明」）**：T1 fact 捕获 harness 在 ≥1 个域产出真实聚合数据并被 judge 消费；T2 合规/审计方明确需要 UNPROVABLE→PROVED 的静态证明面（而非差分对账面）；T3 WI18 对账门在 CI 稳定运行一个迭代无漂移误报。

## 7. schema 演进清单汇总（v2 候选）

| # | 候选 | 动机 | 归属 |
| --- | --- | --- | --- |
| 1 | SourceRef 行语义校验（行内容断言/锚摘要哈希） | 缺口⑤，audit-8 off-by-one 根因 | M4 前置（C1） |
| 2 | 域级编排序列形态（xbiz 编排声明，非 FSM 迁移） | 缺口②，fin-close-sequence 无需求承载 | WI13 选型/评估面 |
| 3 | 聚合 fact 真实捕获契约（runtime fact source） | 缺口①，聚合面真实验证 | M5 前置件 (a) |
| 4 | disposition/WAIVED 承载键 | §4.3 演练结论，豁免面噪声 | M4 前置（C3） |
| 5 | trace steps `guardEvalResult` 采集键 | 缺口④ | 采集面增强，随 (a)/WI18 |

## 8. 评审者声明

本评审为 WI11 计划性产出；按 roadmap 规则，评审型 WI 的 closure（WI11 行勾选 + Deep Audit Record）由 coordinator 派**独立 auditor** 复核本文档与 §1 修复后落档，本会话不自行勾选。
