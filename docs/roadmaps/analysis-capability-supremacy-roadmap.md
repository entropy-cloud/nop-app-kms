---
audit-rounds: 0
---

# Analysis Capability Supremacy Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`.
> Purpose: 把 KMS 从「平台资产摄取 + 结构检索 + 变更影响」推进为**覆盖封闭分母、类型化语义判定、量恒等式推理、AI 起草机械核验、运行时语义差分、跨项目归属与基准回放**的完整分析判定平台，使本仓在结构分析、形式证明、变更兼容性、字段可观测性、证据纪律与消费闭环的每一项可测能力上都达到并超过同类分析系统的最高水平。
> Source: `docs/analysis/2026-12-26-1330-kms-automated-analysis-capability-assessment.md`（K-1…K-12）、`docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md`（E-1…E-14）、`docs/architecture/analysis-benchmark.md`、`docs/architecture/knowledge-query.md`、`docs/design/knowledge-surface-epistemics.md`、`docs/design/fsm-proof-toolchain.md`。
> Verification commands: `docs/context/project-context.md`（`npm run check:proofs`、`npm run check:arch`、`npm run check:docs`、`pnpm -C packages/kms-search run typecheck|test`、`node --test tools/tests/**`）。
> Autonomy note: `analyzed/` 与 `golden wire contract` 仍受 `docs/context/ai-autonomy-policy.md` §Protected Areas 约束；所有数据面写入只经 pipeline 再生成，所有契约面变更均标 `plan-first`。

## Work Item Status

### M1 — 封闭分母、覆盖门与收敛真值（先修正"已检查数 ≠ 覆盖完整性"）

- [x] WI1 分析面封闭分母与处置登记 (Autonomy: implement; Deliverable: 新增 `tools/analysis-denominator.mjs` 与 `analysis-denominator-v1` 封闭 schema，为 `check-model-consistency` 九检查、`check-arch-patterns` 三规则、`check-config-keys`、`customization-registry`、`code-impact` 逐面机械派生完整分母与 `modeled|exempt-out-of-scope|exempt-legacy|exempt-technical|future|unknown|unmodeled` 封闭处置集；分母来源与基线写入报告并可由输入重算，禁止把 `NOT-APPLICABLE(calls-empty|nondomain)` 或零分母算作通过; deps: none)
- [x] WI2 覆盖门与 roadmap 勾选一致性门 (Autonomy: plan-first; Deliverable: `check:coverage` 脚本 + `coverage-check-v1` 报告，`unknown>0 / unmodeled>0 / violated>0 / 分母为空且无整面 scopeDisposition` 一律 exit 1；补 CI 门校验 roadmap 勾选与当次检查器实跑一致，关闭 `convergence.mjs` 的 error=38 / warn=104 / unexplained=142 与勾选"零未解释问题"的过期状态，重基线须附归因记录; deps: WI1)

### M2 — 类型化语义模型层与自动判定（超越 DSL 特化检查，进入通用业务语义推理）

- [x] WI3 受限业务语义语言与无 eval 类型检查内核 (Autonomy: plan-first; Deliverable: `tools/semantic-core/` 实现词法/语法/强类型/规范 IR/`exprHash`，表达式永不 eval、无隐式转换；定义封闭约束 kind：`domain/required/conditional-requirement/uniqueness/inclusion-dependency/invariant/arithmetic-identity/merge-policy/lifecycle-claim/coverage-disposition`，附拒绝向量与正例向量测试；owner doc `docs/design/business-semantic-core.md`; deps: WI1)
- [x] WI4 多引擎求解器与四值 verdict 契约 (Autonomy: plan-first; Deliverable: `enum`（有限域穷举，显式上界）、`sat`（纯 JS DPLL）、`datalog`（分层闭包）、`arith`（精确有理数与有界线性搜索，永不输出 proved）、`interval`、`fsm` 委托适配器六引擎；封闭四值 `proved|violated|unprovable|skipped` + 封闭 reason 集；`violated` 必带可复核 witness，`unprovable/skipped` 禁带 witness；独立 witness 自检 fail-loud；owner doc `docs/design/business-semantic-core.md`; deps: WI3)
- [x] WI5 语义层装配、MUS 与变更六态兼容性判定 (Autonomy: plan-first; Deliverable: `tools/semantic-core/cli.mjs` 提供 `validate|assemble|prove|coverage|analyze-change`；支持 presence condition 全称化、最小冲突集（MUS）与反例；变更判定六态优先序 `model-gap → contradiction → covered → compatible-with-switch → narrowing → incompatible`；所有报告封闭键集、无时间戳、同输入重跑逐字节一致，runId 取输入内容哈希；与 `knowledge-report-v1` 四通道共存不互改类别; deps: WI4)

### M3 — 字段可观测性与证书化否定（把"无证据"做成可复核命题）

- [x] WI6 正交状态轴与一命题一证书 (Autonomy: plan-first; Deliverable: `tools/field-observability/` 新子命令族与 `field-coverage-certificate-v1`：`observation | mappingResolution | coverage | runtimeActivation | proposedBy | signoff` 六轴正交，不压成单一 status；每条证书含规范 JSON SHA-256 摘要、最小 14 字段证据、五条件严格否定门；明确禁止 `no-hit → absent/unused` 转述；owner doc `docs/design/field-observability-epistemics.md`; deps: WI1)
- [x] WI7 全通道否定门与合成隔离 (Autonomy: plan-first; Deliverable: 覆盖手写 Java accessor、属性拷贝、MyBatis mapper XML、xbiz XPL、view 绑定、配置键消费、运行激活 evidence 的通道全集登记；`state: absent` 与 `NOT-APPLICABLE` 必须附通道全集、模式、范围、命中计数与 sweep 证据，门通过得 `not-covered`，否则降级 `coverage: unknown` + `verdict: unknown`；合成输入强制 `synthetic:true`、校准恒 `not-rated`，确定性回放工具 `replay-fixtures.mjs`; deps: WI6)
- [x] WI8 字段级影响分析与写语义契约 (Autonomy: plan-first; Deliverable: 在统一工件图上支持 `orm-field` 多跳到 `view-col`/`dict`/`java-method`/`rule`/`testcase`，方向标注 `in/out`；仅显式 operation contract 精确命中才输出 create/update 写候选，页面字段与控件恒只读候选；展示为 MCP `field_impact` 与 React 控制台字段视图; deps: WI6, WI10)

### M4 — 行为语义、运行时差分与量守恒（补上 DSL ↔ Java 最后一环）

- [x] WI9 运行时语义差分 harness ①③ (Autonomy: plan-first; Deliverable: 交付 `docs/design/fsm-proof-toolchain.md` 中长期 `harness-pending` 的差分 ① XDSL 装载一致性与 ③ 运行时 step 轨迹/守卫求值差分；以受控 Java harness 采集真实迁移轨迹，与 `fsm-lib/semantics.mjs` 的 `step()` 六类结果逐边对账，报告差分别名、approx 方向与 witness；owner doc `docs/design/fsm-proof-toolchain.md`; deps: WI4)
- [x] WI10 wf/task 语义差分 ④–⑨ 与 Bean 守卫穷举对账 (Autonomy: plan-first; Deliverable: 补齐 ④–⑨ 六项差分与 `assertCan*` 守卫方法 ↔ 声明式模型守卫的穷举对账；取消 WARN 封顶，改为四态 + approx/polarity 门禁；状态轴普查双口径（含/不含豁免）纳入 `nop-census-v1`; deps: WI9)
- [x] WI11 量恒等式、活性与多实体编排判定 (Autonomy: research-only 起步; Deliverable: 扩展 `check-model-consistency` MC-09 凭证模板借贷多重集平衡到全域量守恒带乘子归纳不变量证书；增加活性/公平/时序性质、多实体交错原子性、授权与职责分离、WF-net 编排健全性五类可判定义务及负例夹具；owner doc 增量; deps: WI5, WI10)

### M5 — 变更定位、派生家族与召回率校准（让"影响多大"可证伪）

- [x] WI12 派生家族与影子实体建模 (Autonomy: plan-first; Deliverable: `tools/derived-family.mjs` 建立 codegen 派生边与非派生手写覆盖（`x:override="replace"`）、一次性生成与每次重生成、影子实体、VFS Delta 层叠的显式模型；对"加一列"等标准变更输出必须手改集 P、重新生成集 D、依赖影响集 F、验证义务集 V 四集合；`analyzed/` 只读消费; deps: WI5, WI8)
- [x] WI13 变更模式库与 `change-plan` (Autonomy: plan-first; Deliverable: 关闭 `erp-change-impact-roadmap.md` WI6；沉淀典型变更模式（加字段、加状态迁移、加动作、覆写 bean、加配置键）到 `tools/change-patterns/`，`change-plan` 从变更点推导受影响工件与必跑验证集，逐条附证据面与 epistemic 类别; deps: WI12, `erp-change-impact` WI1)
- [x] WI14 git 历史变更集召回基准 (Autonomy: research-only 起步; Deliverable: 关闭 `erp-change-impact-roadmap.md` WI8；以真实提交变更集为真值，计算 P/D/F/V 预测集合的召回率与精确率，作为所有"影响范围"断言的可证伪回归基准，禁止只由工具自报数字自证; deps: WI13)
- [x] WI15 `resource-deps` 摄入与对象图补齐 (Autonomy: plan-first（跨仓触发）; Deliverable: 关闭 `erp-change-impact-roadmap.md` WI7 与 WI13；触发并摄入 `resource-deps`，把特征/测试/问题/运行证据的类型化链接铸入知识对象图，消除 `knowledge-objects.sqlite` 0 链接与 `degraded-anchor` 210 gaps; deps: WI10)

### M6 — AI 起草防伪造、项目归属与消费闭环（把能力交付给人和 Agent）

- [x] WI16 AI 草稿失败模式库与机械核验门 (Autonomy: implement; Deliverable: `tools/validate-draft.mjs` + `docs/skills/semantic-model/ai-draft-failure-modes.md`，固化幻觉字段、错误量词、预算当证明、缺证据、货币舍入、配置当行为、非法约束/计算、AI 自签 `approved` 等失败夹具；AI 永不写 `approved`，trust 戳由确定性工具写；与 `knowledge-surface-epistemics.md` 四类不冲突; deps: WI3)
- [x] WI17 跨项目归属纪律与语义合同 (Autonomy: plan-first; Deliverable: 引入 `profiles/<project>.profile.yaml` 为机器权威、`--project <短名>` 为分析任务首步必填、锚点带项目归属、跨项目只经 `semantic-contract-v1` 或显式 profile 路径、零隐式跨项目读取；对第二项目做端到端隔离回归; deps: WI5)
- [x] WI18 一页式分析查询路由与基准回放 (Autonomy: implement; Deliverable: `docs/handbook/analysis-query-routing.md` 把"问题 → 命令 → 数据面 → 边界"固化为单一路由面，附 `unknown/unresolved/NONE` 合法、先再生再作答、标注数据基线、量级当次实测、不猜不可静态判定项；以 `analysis-benchmark-v1` 题目集接入全部新能力，每题 ≥2 evidence surface + 确定性只读 replay + expect token + `check-answer-record` 核对，形成能力退化断言; deps: WI8, WI13)
- [x] WI19 服务与控制台全能力投影 (Autonomy: plan-first（契约面）; Deliverable: 新增的语义判定、字段证书、覆盖门、变更计划、量守恒与差分能力全部经单一操作目录投影到 canonical `/r/{BizObj}__{method}`、MCP 只读工具与 React 控制台（deep-trace / distribution / traceability / baseline-panel）；三冻结夹具字节不变，MCP 工具数递增且前序位次不变，direction 与 epistemic 逐边呈现; deps: WI5, WI8, WI13, WI18)

## Framework / Platform Reuse

- 既有摄取与检查面：`tools/ingest-{orm,model,config,assembly,runtime,code-export,string-bindings,feature-registry,knowledge-export}.mjs`、`tools/check-model-consistency.mjs`（MC-01…MC-09）、`tools/check-arch-patterns.mjs`、`tools/code-impact.mjs`、`tools/build-artifact-graph.mjs`、`tools/customization-registry.mjs`、`tools/check-config-keys.mjs`、`tools/fsm-check.mjs`、`tools/task-check.mjs`、`tools/wf-check.mjs`。
- 既有纪律面：`docs/design/knowledge-surface-epistemics.md` 四类 `proved|measured|heuristic|judged` + `approx exact|over|under` + `knowledge-report-v1` 四通道与内容身份；`docs/architecture/analysis-benchmark.md` `analysis-benchmark-v1` 与重基线规则；`tools/convergence.mjs`、`tools/baseline-check.mjs`、`tools/decision-registry.mjs`、`tools/evidence-count.mjs`（distinct FQ 归一）。
- 既有流程面：`docs/age-guides/` 规范指南、独立草案评审/执行/收口审计回执、`tools/plan-status.mjs --check`、`tools/age-drift.mjs`、`npm run check:docs`、AGE 独立 receipt 门。
- Protected areas: `docs/context/ai-autonomy-policy.md` §Protected Areas —— `analyzed/` 只经 pipeline 再生成；`state.yaml / PIPELINE_ID` wire contract、`golden-legacy.json` 为 `plan-first`；MinerU / LLM endpoint provisioning 为 `ask-first`。

## Current Baseline

- 已具备：11+ `analyzed/` 声明式资产数据面；九项跨模型一致性检查 MC-01…MC-09；DSL 形式语义工具链（`fsm-lib` XLANG-EQ 语义表、control P1–P5、extended E1–E5、四态 `check-report-v1` + `approx`/`polarity`/`witness`）；统一工件图 103,040 节点 / 183,117 边（逐边 `provenance`/`epistemic`，`name-match` 恒 heuristic 可过滤）；反向代码影响 `code-impact`；16 个 MCP 工具 + canonical REST + React 控制台；`npm run check:proofs` 20/20、`npm run check:docs` exit 0。
- 待补的硬缺口：① 缺少按机械分母核算的覆盖门与处置登记，`convergence.mjs` 状态与勾选不一致；② 无类型化通用业务语义模型、MUS、变更六态兼容性与分母覆盖审计；③ `state: absent` / `NOT-APPLICABLE` 缺少全通道证书化否定门槛；④ 运行时语义差分 ①③ 与 wf/task ④–⑨ 全 `harness-pending`，Java 业务规则与 xbiz XPL 体未进入分析面；⑤ 派生家族、影子实体、变更模式库与 git 真值召回基准缺失；⑥ AI 起草失败模式库、跨项目归属纪律与一页式分析查询路由尚未建成。

## Dependency Graph

```mermaid
graph TD
  WI1[M1-WI1 封闭分母] --> WI2[M1-WI2 覆盖门与一致性]
  WI1 --> WI3[M2-WI3 语义语言与类型检查]
  WI3 --> WI4[M2-WI4 多引擎与四值 verdict]
  WI4 --> WI5[M2-WI5 装配/MUS/变更六态]
  WI1 --> WI6[M3-WI6 正交轴与证书]
  WI6 --> WI7[M3-WI7 全通道否定门]
  WI6 --> WI8[M3-WI8 字段级影响与写语义]
  WI4 --> WI9[M4-WI9 运行时差分 ①③]
  WI9 --> WI10[M4-WI10 差分 ④–⑨ 与守卫对账]
  WI5 --> WI11[M4-WI11 量守恒/活性/编排]
  WI10 --> WI11
  WI5 --> WI12[M5-WI12 派生家族与影子实体]
  WI8 --> WI12
  WI12 --> WI13[M5-WI13 变更模式库与 change-plan]
  WI13 --> WI14[M5-WI14 git 历史召回基准]
  WI10 --> WI15[M5-WI15 resource-deps 与对象图]
  WI3 --> WI16[M6-WI16 AI 草稿失败模式]
  WI5 --> WI17[M6-WI17 跨项目归属与合同]
  WI8 --> WI18[M6-WI18 查询路由与基准回放]
  WI13 --> WI18
  WI5 --> WI19[M6-WI19 服务与控制台全能力投影]
  WI8 --> WI19
  WI13 --> WI19
  WI18 --> WI19
```

## Cross-Cutting

- **能力超越的可测判据**：本 roadmap 完成时，每一项能力必须有「机械可复算的分母 + 封闭 verdict/处置集 + 反例/负例夹具 + 确定性回放 + 真值召回基准」五件证据；只有 `proved ∧ approx: exact` 的非空 FAIL 可阻塞，其余按 `knowledge-surface-epistemics.md` 呈现但不阻塞。
- **单一事实面**：语义模型、字段规则、状态词表、配置档案、生命周期步骤仍以各自 owner doc/schema 为唯一事实面，新层通过稳定 id 引用，不复制定义；同一规则不得在不同文件各写一份口径。
- **数据与契约纪律**：`analyzed/` 只读消费、再生成只经 pipeline；三冻结夹具字节不变；报告无时间戳、确定性排序、`runId = 输入哈希前缀`；每次数据面刷新必须带 `sourceHead`，禁止静默移动基线。
- **独立性**：每个 WI 对应一个 2–6 阶段的独立 plan；独立草案评审、独立执行、不同收口审计；勾选只在 closure audit 通过后由收口审计写入，本 roadmap 不设第二状态通道。
