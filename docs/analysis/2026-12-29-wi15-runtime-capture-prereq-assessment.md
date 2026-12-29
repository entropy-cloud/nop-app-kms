# 2026-12-29 WI15 前置件评估：erp-runtime-capture 聚合 fact 采集最小切片（只评估不实现）

> 归属：kms 计划 `docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-2130-wi18-ci-gate-plan.md` Phase 3（WI15 裁定台账要求「前置件 (a) 纳入 WI18 执行评估」）。本档即评估交付面；roadmap 台账行的回填归 coordinator 收口。
> 评估输入（实读）：`analyzed/erp-runtime-capture/README.md` + `manifest.json`（2026-12-21 快照）、`tools/ingest-runtime.mjs`、roadmap WI15 裁定记录、`docs/analysis/2026-12-29-wi10-finance-trace-reconcile.md`（trace 五键封闭面）。

## 结论（三选一明确）

**技术可行，但为独立新 harness 面（中-大型工作量），超出 WI18 范围——建议登记为独立后续工作项，排 M5 重开前置（T1 fact harness 触发器的承载件）。**

## ① 现状面（实读）

- `analyzed/erp-runtime-capture/` 是**页面/sitemap 运行快照 harness**：`ingest-runtime.mjs` 对运行实例采 515 资源 / 345 页 payload（`PageProvider__getPage` + `--page-source`），通道齐备：secret-scan 脱敏（166 matches / 686 files，redact+quarantine 决策落 `manifest.security`）、manifest 审计（逐页 sha256）、结构冒烟 validation。快照在位（2026-12-21）。
- **NopActuator 未启用**（HTTP 500，`NopActuator__capabilities` 未定义业务对象）——运行时业务过程内表面（BizModel 调用轨迹、事务边界、变量快照）当前无采集通路。
- **不是业务数据运行轨迹捕获**：页面 payload 是渲染模型面（页面结构 + i18n + 组件树），不含凭证/单据级业务数据通道；kms `analyzed/erp-runtime-capture/runtime-analysis.md` 结论侧读一致（页面存在性/结构分析，非业务事实）。
- WI10 finance 试点实证：trace 对账键封闭五键（`projectTraceFacts`）**无业务金额字段**——聚合守恒（Σdebit==Σcredit 类）所需的凭证/单据级事实当前无处可采。

## ② 缺口面

聚合守恒 fact 采集需要**新采集契约**，非现有 harness 参数可达：

1. **采集面契约**：采什么——凭证/单据级 API 通道（如 finance BizModel 查询/graphql 查询）或 DB 级导出；何时采（业务动作后即时 / 定期全量）；单域最小面建议 finance 凭证（`ErpFinVoucher` 分录行金额 + 借贷方向）。
2. **脱敏规则扩展**：现有 `secret-rules-v1` 面向凭据/密钥；业务金额属另一类敏感面——需要金额字段白名单/掩码契约（脱敏后仍须保守恒可验证性：脱敏不得破坏 Σdebit==Σcredit 的可判定性，这是与凭据脱敏的本质差异，契约设计的核心难点）。
3. **回放格式 + judge 消费通路**：聚合 fact 的机器可读落档格式（对齐 WI16 求解器未来的 proof adapter 输入形态）+ judge 侧消费校验（守恒断言运行）。
4. **NopActuator 前置**：过程内 trace 面（若需业务动作级轨迹而非终态快照）依赖 erp 侧启用 actuator——这是 erp 仓配置面，kms 侧无法单方面完成。

## ③ 工作量评估

沿既有 harness 三通道模式（采集 / 脱敏 / manifest 审计）可复用，**技术可行**；但采集契约设计（含「脱敏不破坏守恒可判定性」约束）、finance 单域最小切片、judge 消费校验三者都是新面，估**中-大型**（独立工作项级，非 WI18 增量或某修复批次顺手件）。执行时未发现既有通道已可承载聚合 fact——基线预判未被推翻。

## ④ 排程建议

- 建议登记为**独立后续工作项**，排 **M5 重开前置**：WI15 裁定的重开触发 T1（fact harness ≥1 域真实产出被 judge 消费且稳定）即以本切片为承载件——不先做本切片，T1 无从谈起。
- 触发时机建议绑定：M5 裁定门重开讨论时启动契约设计（可与 T3「CI 对账门稳定一个迭代」并行推进，互不依赖）。
- 前置协调面：NopActuator 启用属 erp 仓侧（需 erp 侧会话配合），契约设计中应先落「终态快照 vs 过程轨迹」的采集深度裁定，避免超采。

## 与本计划的关系

本计划（WI18）落地的是 CI 棘轮对账门（T3 触发器观察面：`check:ci-gate`）；本评估不实现任何采集代码、不建新 harness——符合计划 Non-Goals「不实现 capture 切片」。
