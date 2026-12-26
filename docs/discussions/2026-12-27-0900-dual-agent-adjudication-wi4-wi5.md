# 双独立子 agent 共识裁决：erp-change-impact roadmap M2-WI4 / M2-WI5

> Date: 2026-12-27
> Status: adjudicated（双独立子 agent 共识；裁决方式由用户明示授权——「需要裁决的内容采用两个独立子 agent 达成共识来实现判断」，与本仓 erp 特性登记 2026-12-21 adj-a/adj-b 先例同法）
> 源起：`docs/roadmaps/erp-change-impact-roadmap.md` M2-WI4/WI5/WI9 blocker；审计 `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §6 E-4/E-5
> 说明：本文件是裁决过程的澄清记录；已定结论的规范表述落在 `docs/architecture/knowledge-query.md`（owner doc）与 roadmap，本文件不是 final truth

## 裁决一（M2-WI4 / E-4）：xbiz `<source>` 与 view url 字符串绑定边

**问题**：在 `tools/ingest-assembly.mjs` 现有 xbiz 解析上多读字符串字面量（`<source>` 存在性、`inject('X')`/`thisObj.invoke("X")`、`feat:featId`、view 的 `@mutation:`/`@query:`）并产出 `action→bean`、`action→action`、`view-control→action`、`feature→action` 边——是否触碰既有裁决「KMS 不解析代码」？

- 裁决 A（adj-wi4-a）：allow-with-conditions（confidence: high）
- 裁决 B（adj-wi4-b）：allow-with-conditions（confidence: high）
- **共识：allow-with-conditions**，条件合并如下：
  1. 仅字面量级提取（text/XML 层匹配五种模式），不求值 XPL 表达式、不解析 Java、不新增源码级解析器；裁决依据：`docs/design/fsm-proof-toolchain.md:22`（非目标仅约束知识服务的代码解析/索引，DSL 模型轻量解析不受约束但不得重建 nop-code 能力）与 K-2「kms 不重建代码图，只消费 nop-code 导出」——xbiz/view 本就是 KMS 摄取面（`ingest-assembly` 已解析 736 xbiz；`feat:featId` 已被 WI11 读取 54 处）。
  2. 解析不到的目标显式记 `unresolved`（view→action 悬空、inject 目标不在 beans 索引），不猜、不做启发式补边；未来任何启发式边必须带 `epistemic`/`matchKind` 标注且可从 measured 边过滤。
  3. 输出为 additive 派生边表（analyzed/ 数据面），不物理并入统一图（不预支 WI5 裁决）、不改既有 analyzed/ 文件 schema；新读取逻辑置于离线摄取工具，不进 `packages/kms-search`（`knowledge-query.md:227` 的无 XDSL 解析哨兵不变）。
  4. WI4 保持 plan-first：先立独立 plan 并过独立 draft review，方可实施。
  5. 边须标注 string-binding 来源（区别于 nop-code `calls`/`inheritances`），不重建 nop-code 能力。
  6. xlib `<source>` 维持既有「不读」规则，本裁决不外延（如需另裁）。

## 裁决二（M2-WI5 / E-5）：统一工件图 `erp-artifact-graph-v1`

**问题**：是否允许建立第三个派生边表（16 类节点 / 11 类边，逐边 provenance + epistemic，构建器只 join 现有数据面）？存储落点选独立派生存储还是细化 `nop_resource_edges`？

- 裁决 A（adj-wi5-a）：allow-with-conditions（confidence: high）
- 裁决 B（adj-wi5-b）：allow-with-conditions（confidence: high）
- **共识：allow-with-conditions**，条件合并如下：
  1. 存储落点：**独立派生存储**（独立 DDL + 单事务 wholesale replace，仿 `NOP_RESOURCE_SCHEMA`/`replaceNopResources` 先例），**不细化 `nop_resource_edges`**——后者由 corpus index build 整表替换、节点身份为 VFS path、granularity 锁定 path-list，混入另一构建器/生命周期会造成跨构建器双写漂移。
  2. §Unified Graph「两图不物理合并」的实质范围是知识权威图 vs 代码权威图两个带指纹权威的 join 纪律（`knowledge-query.md` §Unified Graph Query Surface (WI15)），不是对派生索引数据的一般禁令——仓内已有先例（`nop_resources`/`nop_resource_edges` 即派生索引数据、整表替换、与 knowledge_object_* 物理分置）。第三边表是派生投影：单一事实仍在各源面，表不持任何权威/指纹，不编码新事实。WI15 契约本身不变。
  3. 构建器零源码解析（只 join 已注册数据面：E-4 输出、xmeta/xbiz/orm/view 索引、feature-registry、codegraph 导出）；unresolved join 显式记录，不猜。
  4. 完全确定性可重建：幂等内容寻址 id、单事务整表替换、无增量手改。
  5. 每条边带 `provenance`（structural/name-match/platform-rule）与 `epistemic`（对齐 `docs/design/knowledge-surface-epistemics.md` 通道）：structural ≤ measured；name-match 必须标 heuristic 且查询可过滤，v1 检查中不得呈现为 proved。
  6. 构建器不得写/改 `nop_resources`/`nop_resource_edges`；两存储物理分置、无交叉外键。
  7. owner doc（`knowledge-query.md`）在本变更内新增「统一工件图（派生投影）」表述（derivable/rebuild-only/non-authoritative + 重建路径），先于 WI5 plan 落文；WI5 保持 plan-first。

## 连带解除

- M2-WI9（查询服务接线）依赖的 WI5 裁决已成立：WI9 blocker 解除，依赖改为「deps: WI5（WI5 plan 落地后）」。
- M2-WI4 blocker 解除（条件如上）；WI4 进入 plan 起草。

## 未决项

- 无（本两题均已共识）。WI9 自身的契约面（MCP 工具面 / `/v1/traceability/impact` 起点扩展）在其 plan draft review 中独立把关。
