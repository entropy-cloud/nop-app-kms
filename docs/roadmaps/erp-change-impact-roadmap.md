---
audit-rounds: 0
---

# ERP Change Impact Capability Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`.
> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md`（E-1…E-14；只读审计，改进承接方为本仓 kms）。
> Related: `docs/analysis/2026-12-26-1330-kms-automated-analysis-capability-assessment.md`（K-1…K-12，前序）。
> Verification commands: `docs/context/project-context.md` + plan prerequisites。

## Work Item Status

### M1 — P0/P1 Implement 级修复（口径、遍历工具、registry 地基）

- [x] WI1 代码图判定口径修正 + `code-impact` 反向/多跳工具 + 文档细节更正 (Autonomy: implement; audit E-1 + E-3 + E-14; Deliverable: `check-arch` 分母回到 469 且归因如实、cc4 标签改 `xbiz-source` 并重基线、新工具 `tools/code-impact.mjs` 过单测且验收数字（363/365/55/310）复现、E-14 五处细节更正落盘; deps: none; plan: `docs/plans/erp-change-impact/2026-12-27-0700-wi1-codegraph-calibration-plan.md`, closure audit #audit-r1-2026-12-27-0700-wi1-codegraph-calibration-plan-1-39dd49cc)
- [x] WI2 customization-registry 来源漂移修复 (Autonomy: implement; audit E-2; Deliverable: 来源路径表外置并指向 `erp:guide/{dev,impl}-guide/`、来源缺失时不写出任何文件且 exit 1、`evidencePaths` 落盘前存在性解析、包清单带来源内容哈希; deps: none; plan: `docs/plans/erp-change-impact/2026-12-27-0710-wi2-registry-source-drift-plan.md`, closure audit #audit-r1-2026-12-27-0710-wi2-registry-source-drift-plan-1-e3a7c4d1)
- [x] WI3 配置面修补 (Autonomy: implement; audit E-11; Deliverable: `config-key-no-consumer` 检查（56 个零消费键逐条裁定）、YAML 默认值通道修复、消费方附调用上下文; deps: none; plan: `docs/plans/erp-change-impact/2026-12-27-0720-wi3-config-surface-fixes-plan.md`, closure audit #audit-r1-2026-12-27-0720-wi3-config-surface-fixes-plan-1-9c41bd7e)

### M2 — 需裁决 / 跨仓 / 后续面（均未立项，承接前需人工裁决或独立 plan）

- [x] WI4 xbiz `<source>` 与 view url 字符串绑定边 (Autonomy: plan-first; audit E-4; ruling: dual-agent adjudicated allow-with-conditions 2026-12-27，条件见 `docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md` 与 owner doc §String-Binding Edges——仅字面量级、unresolved 显式、additive 派生边表、不进 packages/kms-search、保持 plan-first; plan: `docs/plans/erp-change-impact/2026-12-27-1000-wi4-string-bindings-plan.md`, closure audit #audit-r1-2026-12-27-1000-wi4-string-bindings-plan-1-6f0f25b6)
- [x] WI5 统一工件图 `erp-artifact-graph-v1` (Autonomy: plan-first; audit E-5; ruling: dual-agent adjudicated allow-with-conditions 2026-12-27，条件见 discussion note 与 owner doc §Derived Artifact Graph——独立派生存储（不细化 nop_resource_edges）、join-only、逐边 provenance/epistemic、name-match 恒 heuristic 可过滤、确定性整表替换; plan: `docs/plans/erp-change-impact/2026-12-27-1100-wi5-artifact-graph-plan.md`, closure audit #audit-r1-2026-12-27-1100-wi5-artifact-graph-plan-1-c7e99734)
- [x] WI6 变更模式库与 `change-plan` 工具 (Autonomy: plan-first; audit E-6; deps: WI1; Deliverable: `tools/data/change-patterns/` 五类 `change-pattern-v1` 模式 + 只读 `tools/change-plan.mjs` P/D/F/V 投影；D 召回 `7b064d98b`/ErpMdPartner 9/9=100%、5 手改文件逐条归因; plan: `docs/plans/erp-change-impact/2026-12-27-1130-wi6-change-plan-plan.md`, closure audit #audit-r1-2026-12-27-1130-wi6-change-plan-plan-1-1b940949)
- [x] WI7 触发并摄入 nop-code `resource-deps` (Autonomy: plan-first（跨仓，执行在 entropy 仓）; audit E-7; Deliverable: 触发 `resource-deps --index-id nop-app-erp`（edgeCount=29673，无 no-model-configs）+ split 导出 29,673 行 `resourceDependencies.ndjson` + 单集合增量 pipeline `tools/ingest-resource-deps.mjs`（其余 12 集合逐字节不变）+ 按 edgeType 分布与 `DELTA_OVERRIDE` 4 vs 32 delta 逐文件归因报告（28 .beans.xml + 2 .xlib 超出适配器后缀，不硬编码相等）; plan: `docs/plans/erp-change-impact/2026-12-27-1350-wi7-resource-deps-plan.md`, closure audit #audit-r1-2026-12-27-1350-wi7-resource-deps-plan-1-4b9e27c5)
- [x] WI8 变更集召回基准（git 历史校准） (Autonomy: research-only 起步; audit E-8; deps: WI6; Deliverable: 15 个校准三元组真值矩阵 + 只读 `tools/change-recall-benchmark.mjs`（D 召回与手改召回分开计分）+ `analysis-benchmark-v1` 5 题基准/答案记录；实测 D 21/34=62%、手改 6/559=1%、残差 553，诚实低分不冒充 measured; plan: `docs/plans/erp-change-impact/2026-12-27-1145-wi8-recall-benchmark-plan.md`, closure audit #audit-r1-2026-12-27-1145-wi8-recall-benchmark-plan-1-7c4e9a21)
- [x] WI9 查询服务接线 (Autonomy: plan-first（契约面）; audit E-9; deps: WI5 落地; plan: `docs/plans/erp-change-impact/2026-12-27-1200-wi9-query-wiring-plan.md`, closure audit #audit-r1-2026-12-27-1200-wi9-query-wiring-plan-1-2738bce4)
- [x] WI10 派生家族、影子实体、布局覆盖建模 (Autonomy: plan-first; audit E-10; Deliverable: `tools/model-surface-report.mjs` + 三份确定性报告 `tools/data/{derived-family,shadow-entities,layout-override}-report.json`；368×9=3312 派生槽 3282 present / 353 完整 / 15 契约域 InputBean 路径漂移如实；113 影子 → 23 目标、unresolved=0、逐条字段差集；241 `<layout x:override=replace>` 漏显清单一条命令再生 + 241/242 差值逐文件归因; plan: `docs/plans/erp-change-impact/2026-12-27-1220-wi10-derived-shadow-layout-plan.md`, closure audit #audit-r1-2026-12-27-1220-wi10-derived-shadow-layout-plan-1-b7e3c91a)
- [x] WI11 特性 / 测试 / 知识包重摄入（数据面） (Autonomy: implement; audit E-12 第 0/1 步; Deliverable: `erp-knowledge` 重摄入（TC 986 对齐 erp 当前导出）+ 新数据面 `analyzed/erp-feature-registry/`（features.yaml 135 特性、test-cases.yaml 986 用例、xbiz `feat:featId` 54 处）+ action→feat→TC 配方可验证; note: `analyzed/` 为 protected research-only，仅经 pipeline 再生成; plan: `docs/plans/erp-change-impact/2026-12-27-0800-wi11-feature-registry-ingest-plan.md`, closure audit #audit-r1-2026-12-27-0800-wi11-feature-registry-ingest-plan-1-d8e43656)
- [x] WI13 erp-knowledge 对象与链接铸入对象图 (Autonomy: plan-first; audit E-12 第 2 步 = K-12 路径; deps: WI11; Deliverable: `tools/cast-erp-knowledge-objects.mjs` 只读铸造 1553 对象 / 3342 链接入 `knowledge-objects.sqlite`（5764→7317 对象、0→3342 链接全 resolved、幂等重跑），`KNOWLEDGE_OBJECT_TYPES` 16 类 / `TYPED_LINK_TYPES` 15 型 additive 扩展与封闭集重基线；`FIN-VOUCHER-001` → 19 covers TC / 1 documented-in DOC / 18 evidenced-by RUN; plan: `docs/plans/erp-change-impact/2026-12-27-1320-wi13-knowledge-object-graph-plan.md`, closure audit #audit-r1-2026-12-27-1320-wi13-knowledge-object-graph-plan-1-7c4e9b21)
- [x] WI12 定制问答技能升级 (Autonomy: research-only; audit E-13; Deliverable: `tools/customization-qa.mjs` 中文实体/动作解析 + `--classify` + 第 4 节 WI6/WI8 接线，30 题分类基准 `tools/data/change-pattern-classification-benchmark.json`（每类 6 题、`humanScore=pending`、AI 不自评 measured），§2.7 四需求 C/S 面 5/5 非空且与实体一致; plan: `docs/plans/erp-change-impact/2026-12-27-1245-wi12-customization-qa-upgrade-plan.md`, closure audit #audit-r1-2026-12-27-1245-wi12-customization-qa-upgrade-plan-1-67775677)

## Framework / Platform Reuse

- 既有工具与测试：`tools/check-arch-patterns.mjs`（`npm run check:arch`）、`tools/codechain-replay.mjs`、`tools/customization-registry.mjs`、`tools/ingest-config.mjs`、`tools/tests/arch-patterns.test.mjs`、`tools/tests/customization-registry.test.mjs`。
- 既有纪律面：`check-report-v1` / `knowledge-report-v1` 封套、`tools/fsm-lib/report.mjs` 四态报告、`docs/analysis/analysis-benchmark.md` 的重基线规则。
- Protected areas: `docs/context/ai-autonomy-policy.md` §Protected Areas（`analyzed/` 只读，工具消费不写；`golden-legacy.json` plan-first）。

## Current Baseline

- 审计（2026-12-26/27，独立复核 33/35 复现）：`check-arch` 分母 941 含 472 个接口抽象声明；472 个「零出边」归因错误；`cc4 platform-handled=39` 解释错（实为 erp 自己的 xbiz `<source>`）；PROC-02 PASS 是一跳空真（全图 190 条跨模块 Biz 调用）；registry 重跑 exit 1 且会写出 24 条缩水包覆盖 87 条包；反向/多跳遍历没有任何工具。
- 代码图数据面 `analyzed/erp-codegraph/` 已摄入（calls 108,464；symbols 158,233，含 `kind: INTERFACE` 标记），为只读消费面。

## Dependency Graph

```mermaid
graph TD
  WI1[M1-WI1 口径+code-impact] --> WI6[M2-WI6 change-plan]
  WI2[M1-WI2 registry] 
  WI3[M1-WI3 config]
  WI6 --> WI8[M2-WI8 召回基准]
  WI5[M2-WI5 工件图裁决] --> WI9[M2-WI9 查询服务接线]
  WI4[M2-WI4 字符串绑定边] --> WI6
```

## Deep Audit Record

- accepted #audit-r1-2026-12-27-0700-wi1-codegraph-calibration-plan-1-39dd49cc findings=none: 分母 469（469+472 拆分）、depth 1/6 变体带 judgmentDepth、cc4 `xbiz-source=39 inject=26 inline-xpl=13`、code-impact 验收数字 363/365/55/310 与 assertCanApprove main 口径 1/0 复现、E-14 五处更正核验（NUL 清零、10 种边、锚点与 owner doc 现在时）；verify 七键全 exit=0。
- accepted #audit-r1-2026-12-27-0710-wi2-registry-source-drift-plan-1-e3a7c4d1 findings=none: 20/20 来源解析到 erp 当前 HEAD（含 SOURCE_DOCS[0] 独立确认存在）、缺失源门（exit 1 且零写出）、87 条逐条对齐（measured 73/heuristic 14 不变）、sourceManifest sha256 20/20、evidenceByResolution {file:38, dir:2, unresolved:107} 与审计口径一致；`analyzed/` 未动。
- accepted #audit-r1-2026-12-27-0720-wi3-config-surface-fixes-plan-1-9c41bd7e findings=none: 56 个零消费键三分类（dead-key 46 / inline-read 9 / non-java-consumer 1）、审计三抽验键归 dead-key 候选、yaml 主源/测试源分流与 consumer method/role 落地、`--report` 拒绝 `analyzed/` 路径、owner doc 同步为现在时；`analyzed/` 未动。
- accepted #audit-r1-2026-12-27-0800-wi11-feature-registry-ingest-plan-1-d8e43656 findings=none: `erp-knowledge` 重摄入 1,553 对象 / 3,342 链接 / TC 986 / RUN 3（sourceCommit f7ca276d 透传，重跑字节幂等）；新数据面 `erp-feature-registry` 135 特性 / 986 用例 / 54 绑定（committed HEAD 口径，worktree 漂移按 Deferred 条款裁定）；ErpSalOrder recipe → SAL-ORDER-002（21 TC）+ SAL-STATE-006（5 TC）非 0；两包字节级确定性复现；`analyzed/` 仅经两个 pipeline 工具触写。
- accepted #audit-r1-2026-12-27-1000-wi4-string-bindings-plan-1-6f0f25b6 findings=none: 边表 636（action-bean 141 / action-action 90 / view-action 325 / feature-action 80），gap 109（dangling-view-ref 0）；ErpSalOrder entry-chain 贯通至 assertCanApprove（5/5 审批族动作 complete）；committed HEAD 计数逐项复测一致；三段式 view 解析（144 xbiz-declared / 126 bizmodel-annotation / 55 codegen-crud，逐边 resolutionTier 可过滤）裁定为符合裁决条件 2（不冒充 measured xbiz 边）；P2 残余（tier 间 epistemic 词表细分）并入 WI5 边表设计。
- accepted #audit-r1-2026-12-27-1100-wi5-artifact-graph-plan-1-c7e99734 findings=none: 七条裁决条件逐条复验（独立 DDL `tables.ts:163-219` + `store.ts:402` 单事务整表替换、join-only 源码审读、nop_* 表零写入哨兵 + 实库 0 行、确定性双库 diff、name-match 1,274 边 100% heuristic 且经 filterEdgesForLibrary 可过滤、tier 映射 fail-fast、owner doc 现在时）；建图 103,040 节点 / 183,117 边（16 节点类全 populated，delta-overrides=0 诚实 inputs-absent），unresolved 249 显式入库；三跳 walk 验收通过（displays/validates-by-dict 1 跳、java-method 5 跳 join）；kq typecheck/test 全绿（800 tests）。P3 备注：log 叙事中 name-match 384 仅计 string-binding 子集，全库真值 1,274（实质结论不变）。
- accepted #audit-r1-2026-12-27-1200-wi9-query-wiring-plan-1-2738bce4 findings=none: 三冻结夹具字节不变（sha256 逐一对账 + mcp.test 字节门 + conformance/canonical 重跑绿）；12 新 kind 真实入库且可检索（assembly-bean 1678 / config-key 433 / runtime-page 690…，基线 0 行）；MCP 14→16（前 14 位不变）；direction 仅在 artifact-graph 来源边（真实响应 80 artifact 边全带 out/in，curated 边 never 测试绿）；`artifact:` impact 对 assertCanApprove 返回 26 行非空、legacy 路径回归不变；kq typecheck/test 全绿（808 tests）。P3 备注：closure 回执记录两处回执精度 nit（lint HEAD 计数、 Deviation 2 断言处数）与 mcp.ts:671 报错文案未含 artifact:（message-only）。
- accepted #audit-r1-2026-12-27-1130-wi6-change-plan-plan-1-1b940949 findings=none: 五类 change-pattern-v1 JSON 确定性键排序、无时钟戳、全 heuristic、每类 ≥3 校准提交来自 12 个实测存在集；read-only `tools/change-plan.mjs` 无硬编码提交文件名，D 召回 7b064d98b / ErpMdPartner 9/9（100%）+ 5 手改逐条归因 + 3 SQL 单列，F 真实 join WI5/WI4/WI1（ErpMdPartner 119 present 边，五类模式非 stub，unresolved 如实）；五 verify 键全绿（pattern-tests 7/7、kq-tests 808/797 pass/11 skip/0 fail、doc-checks、plan-status-check）；owner doc 现在时、log record-note 到位、analyzed/ 未动。P3：模式文件 mode 0600（不影响确定性）。
- accepted #audit-r1-2026-12-27-1145-wi8-recall-benchmark-plan-1-7c4e9a21 findings=none: 15 三元组（5×3）git cat-file -e 与 git show --name-status A/M/D 精确分区独立复核；预测仅传 --pattern + --entity/--key（无 --calibration、无文件名泄漏）；dRecall 与 handEditRecall 分母分离、绝不合并，replay exit 0 如实低分（Q1 70%/16%、Q2 0%/0%、Q3 0%/0%、Q4 n/a/0%、Q5 n/a/0%；553 文件残差）；5 题 evidence P/C/T/E、重基线规则与诚实升级判定（无模式升 measured）；七 verify 键全绿（pattern-tests 12/12、kq-tests 808/797 pass/11 skip/0 fail、benchmark-schema/replay/answer-record 5/5、doc-checks、plan-status-check）；analyzed/、packages/kms-*、change-plan.mjs 与模式库零改动。P3：Phase 1 文本 Q5 主工件名与固定矩阵 config-key 标识符不一致（提交与文件集一致）。
- accepted #audit-r1-2026-12-27-1220-wi10-derived-shadow-layout-plan-1-b7e3c91a findings=none: ERP HEAD c889aab2f 独立复核——113 notGenCode 影子 → 23 目标、unresolved=0、逐边主字段−影子列差集、unknown-tableName 夹具实证 fail-loud exit 1；368×9=3312 派生槽诚实上报 3282 present / 353 完整 / 15 契约域 InputBean 路径漂移（30 缺失，不粉饰 100%）；241 `<layout x:override="replace">` 漏显清单一条命令再生、241/242 差值归因 `ErpMdMaterialCategory.view.xml:71,87` `<table>`；三报告重跑字节一致、ERP 只读、analyzed/ 与 WI6/WI8 零改动；七 verify 键全绿（derived-tests 4/4、kq-tests 808/797 pass/11 skip/0 fail、doc-checks、plan-status-check）。
- accepted #audit-r1-2026-12-27-1245-wi12-customization-qa-upgrade-plan-1-67775677 findings=none: 七 verify 键全绿（qa-tests 18/18、qa-four-requirements 4/4 实体一致 C/S=5/5、qa-pattern-classification 30/30 仅机械 agreement、benchmark-drill 14/14 第 4 节零 TODO(AI)、kq-tests 808/797 pass/11 skip/0 fail、doc-checks、plan-status-check）；30 题分类基准键排序确定性、每类 6 题、humanScore 全 pending（AI 不自评 measured）；未解析需求输出 entity-resolution=unresolved 不编造；技能文档现在时、analyzed/ 与 WI6/WI8/WI10 零改动。P3：人工 30 题打分基线仍属 Deferred（须人执行回填）。
- accepted #audit-r1-2026-12-27-1320-wi13-knowledge-object-graph-plan-1-7c4e9b21 findings=none: 六 verify 键全绿（cast-tests 8/8、cast-real 两次幂等 created=0/linkRows=3342、graph-navigation FIN-VOUCHER-001 → 19 covers TC + 1 documented-in DOC + 18 evidenced-by RUN、kq-tests 808/797 pass/11 skip/0 fail、doc-checks、plan-status-check）；knowledge-objects.sqlite 1553 erp 对象 / 3342 全 resolved 链接、既有 5764 对象零改写、analyzed/ 包 sha256 未变；16 类 / 15 型词表 additive 扩展与唯一封闭集断言重基线；owner doc 现在时、log record-note 到位。
- accepted #audit-r1-2026-12-27-1350-wi7-resource-deps-plan-1-4b9e27c5 findings=none: 七 verify 键全绿（trigger 由 32,955 行日志 payload edgeCount=29673 + graphFingerprint 独立核验、export 重跑 29,673 行 sha256 字节一致、ingest 6/6 单测、edge-report、kq-tests 808/797 pass/11 skip/0 fail、doc-checks、plan-status-check）；edgeType 分布逐条重算一致（BIZ_REF 15383 / LOADER_REF 10141 / INCLUDE 3935 / ORM_REF 210 / DELTA_OVERRIDE 4 / FLOW 0 / EXPR_REF 0，heuristic=false）；DELTA_OVERRIDE 4 vs 32 delta 逐文件归因（2 VFS 坐标 × 2 物理副本 resolved=false；30 超出适配器后缀：28 .beans.xml + 2 .xlib），不硬编码相等；其余 12 集合文件与 manifest/indexes 条目 12/12 逐字节保留、entropy/ERP committed 源码零改动。P3：plan `## Execution` 有一行残留空 `- Executor:` 占位（不影响回执完整性）。

## Cross-Cutting

- 审计报告是冻结证据面；每个 E-条目恰好由一个 WI 承接，状态只在本 roadmap 勾选。
- `analyzed/` 各数据面在本 roadmap 内一律只读消费；再生成走 pipeline 且属 WI11 的第 0 步。
- 需人裁决的 WI（WI4/WI5/WI9）在裁决落文（owner doc 或 discussion note）前不得进入执行。
