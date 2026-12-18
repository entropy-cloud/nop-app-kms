# nop 平台深度分析战略：KMS 的能力摄入、自省机制与独特价值

- 日期：2026-12-19
- 方法：4 个独立探索子代理（内省/dump、nop-code、生命周期工件、KMS 能力与问题清单）分头只读调研 nop-entropy、nop-code、nop-ib 与 KMS 源码，本报告由 lead 综合。全程未修改任何被调研仓库的文件。
- 性质：分析报告（非架构契约）。结论供决策；未改动路线图、设计文档或代码。

## 0. 结论摘要（TL;DR）

1. **KMS 自身的登录/分析管线保持现状**：采纳。它是 KMS 作为独立服务的既有能力面，与本议题无关。
2. **"自省模块"方向值得做，但应落在 nop-entropy 平台内**，作为可选的库模块（下文称 nop-actuator 提案），并严格 opt-in：引入依赖才存在、默认关闭、按端点开关、admin-only、有界输出、脱敏。KMS 侧只做采集与消费，不在 KMS 里解析 XDSL。
3. **`_dump` 不是"全套文件"**：它是 `nop.debug=true` 时运行期写出的*已加载模型的合并结果* + 少量运行期产物（本检出根 dump 364 个文件）。它是优秀的离线有效视图与 LOC 溯源材料，但不是权威、不完整、无清单。定位应为"诊断投影"，而非知识权威。
4. **nop-code 今天没有命令行工具**：只有 Quarkus 服务 + GraphQL JSON 导出面（`NopCodeIndex__exportIndex` 返回 13 个集合的确定性 JSON/NDJSON）。近期最可行的是调用服务 API（零改动）；中期再做薄 CLI 封装（小到中等 Java 工作量）。Java 符号 id 是随机 UUID，跨重建不稳定，锚点必须用 `qualifiedName + filePath` 次级键。
5. **最佳架构是分层摄入**：L0 源 XDSL 与模块图（权威、静态）→ L1 `_dump` 定向有效视图（诊断）→ L2 运行期自省（opt-in）→ L3 nop-code 代码图导出 → L4 KMS 知识层（类型化对象、证据链接、锚点、治理）→ L5 AI 消费（混合检索、deepsearch、追溯、MCP、控制台）。
6. **KMS 的不可替代点**不是"更好的 grep/IDE/监控"，而是：带证据溯源与内容寻址的跨工件知识图、诚实缺口分类、确定性引用校验、中英双语检索。它的独特性只有在真实链接与 nop 资源被摄入后才兑现（当前数据面偏薄）。

## 1. 背景与问题

要在基于 nop 平台开发的过程中，把平台架构知识（XDSL、Delta、VFS、BizModel、ORM、代码图）与生命周期工件（需求、计划、测试、日志、决策）汇成一个 AI 可深度分析的知识面，并回答跨域问题：

- 这个需求对应哪些实现符号与测试？缺的是哪一段？
- 这个 Delta 层覆盖了哪些 view？合并后的有效模型是什么？
- 这次测试失败涉及哪些模块、哪些模型文件、哪条依赖链？
- 这次评审的结论是否已被后续决策取代？

用户提出三种候选机制： (a) 仿 Spring Boot Actuator 的应用内自省模块（引入才具有）、(b) nop-code 做成命令行工具输出 JSON、(c) 利用现有 `_dump` 目录。要求独立探索后给出最优选择，并列举 KMS 能解决的问题与其他技术无法提供的帮助。

## 2. 事实基线（含证据）

### 2.1 nop 平台的模型与资源机制

- 模块资源位于 `_vfs/{moduleId}/...`：`_module` 空标记（唯一允许重复的路径）、`beans/app-*.beans.xml`（自动加载）、`model/{Entity}/{Entity}.xmeta` 与 `_X.xmeta`（base + delta 合并）、`orm/app.orm.xml`、`pages/**/*.view.xml`、`*.page.yaml`、`xlib/`、`i18n/`、`auth/*.action-auth.xml`、`app.module.yaml`。
- VFS 把所有 classpath 的 `_vfs/` 合并为扁平命名空间；解析顺序为 tenant → `/_delta/{layer}/…`（按配置顺序）→ base。Delta 层 id 来自 `nop.core.vfs.delta-layer-ids` 或 VFS 配置 JSON。
- **层归属缺口**：`ResourceHelper.getDeltaLayerId(path)` 能对已知路径判断层，但 `IDeltaResourceStore` 不暴露活动层列表，`DefaultVirtualFileSystem` 的 delta store 字段是私有且无 getter。外部消费者无法通过公共 VFS API 枚举活动 Delta 层（nop-code 的 deep-analysis 设计 §3.2 也记录了同一限制）。
- nop-entropy 源码实测（本检出）：513 个 `.xmeta`、449 个 `.xbiz`、465 个 `.view.xml`、120 个 `app.orm.xml`、307 个 `beans.xml`、514 个 `page.yaml`、71 个 `action-auth.xml`、50 个 `_delta` 文件（层目录 `default` 与 `test`）；`app.module.yaml` 只有 4 个且只含 version 行，**本检出内没有 `dependsOn`**。

### 2.2 `_dump` 机制

- `_dump/` 被 `.gitignore`，是运行期调试输出，默认位置 `{workDir}/_dump/{appName}`，`appName` 默认 `nop-app`（`DumpNamespaceHandler.java`、`ApiConfigs.java`）。
- 总开关 `nop.debug`（默认 false）。各写入方：XDSL 合并模型（`DslNodeLoader.dumpMergedResult`）、IoC 容器（`AppBeanContainerLoader.dumpContainer`）、ORM 合并模型、i18n、JSON/YAML delta 合并、模型注册表、GraphQL SDL、站点菜单等。
- 实际内容（根 dump，4.6 MB / 364 文件）：118 YAML、85 XML、59 `.xmeta`、59 `.xbiz`、26 `.xdef`、14 `.xlib`、2 JSON、1 GraphQL。**没有** `.java`、`.class`、`application.yaml`、`pom.xml`。
- 为何不是全套：只存合并后的最终文件（base+delta 收敛为一个）；按需加载的 page/view 未加载则不出现；只含该应用 classpath 上的模块。
- 质量特点：含 `<!--LOC:...-->` 与 `@name=[...]` 层归属注释，无绝对路径、无时间戳（grep 验证）；两份独立 app dump 的 GraphQL SDL 逐字节相同（同一 sha256）。
- 与 `x:dump="true"`（只打印到日志）不是一回事。
- 一个不一致：当前代码里 GraphQL schema dump 由 `nop.graphql.dump-schema-enabled`（默认 false）控制，而非 `nop.debug`；但 dump 里存在该文件。文档与代码不一致，值得反馈平台。

### 2.3 平台现有内省面

| 面 | 类/路径 | 门控（默认） |
|---|---|---|
| GraphQL introspection | `GraphQLConfigs` | `nop.graphql.schema-introspection.enabled`（false） |
| GraphQL SDL dump | `BizObjectManager.dumpGraphQLSchema` | `nop.graphql.dump-schema-enabled`（false） |
| `DevDoc` | `DevDocBizModel`（graphql/globalFunctions/globalVars/methods/beans/configVars/dependsSet） | `nop.debug` + admin |
| `DevTool` | `DevToolBizModel`（clearComponentCache/refreshVirtualFileSystem） | `nop.debug` + admin |
| `DevStat` | `DevStatBizModel`（jdbcSql/rpc 统计） | `nop.biz.stat.enabled`（默认开）+ admin |
| 健康/指标 | Quarkus/Spring 宿主集成 | 宿主框架 |
| XLang debugger / DevTools gateway | `nop-devtools-*` | 默认 false，fail-closed 权限 |
| AI/MCP 工具 | `nop-ai-tools` (`AiFileTool`, `DslToolImpl`)、`GraphQLToolCallbackProvider` | 取决于应用 |

**缺口**：平台没有任何 actuator/diagnostics/observability 模块；没有 VFS 枚举、Delta 层枚举、classpath 清单、路由表、结构化模型注册表查询端点。`DevDoc/DevTool` 是 `nop.debug` 下的一揽子开关，不是按端点暴露。`DevDoc.configVars` 可暴露敏感值（已做 `maskSecretVar` 掩码），必须继续脱敏。

### 2.4 nop-code

- 15 个 Maven 模块，Java 库 + Quarkus 服务；唯一的生产 `main` 是 `NopCodeApplication`（Quarkus 服务器），**没有 CLI、没有 bin 脚本、主源码不写 stdout JSON**。
- JSON 导出面已存在：`CodeIndexExporter`（`NopCodeIndex__exportIndex`）输出 13 个集合（files、symbols、calls、inheritances、annotationUsages、usages、dependencies、semanticEdges、routes、flows、dataFlows、unresolvedRefs、resourceDependencies），确定性、无时间戳；split 模式写 `manifest.json` + `*.ndjson`（需要 `nop.code.export.artifact-root`）。`exportGraph` 支持 JSON/GRAPHML/MERMAID。
- `CodeSymbol` 是锚点目标（`nop-code-core` 模型类），但 **Java 符号 id 是 `UUID.randomUUID()`**、重建后文件记录会被删除重建；模型（XDSL）符号 id 才是确定性 sha256。稳定次级键是 `qualifiedName + filePath`。
- deep-analysis roadmap 现状（以代码证据核对）：WI1–WI5 已交付（WI1 的完整构建无生产入口，仅测试调用）；WI6 实现存在但未集成/未提交（roadmap 未勾、计划未跟踪）；WI8 是"全链路路径查询"，**不是符号查询面**（符号查询已在 `NopCodeSymbolBizModel` 提供）；**WI10 `getGraphFingerprint` 在代码中完全不存在**。
- 因此 KMS 的锚点指纹三态只能以 `absent` 运行，直到 nop-code 真正实现 WI10。

### 2.5 nop-ib（服务化先例）

- 它是 nop-entropy 平台内的模块：`nop-tools/nop-ib`（74 个 Java 文件，包 `cli/compile/engine/ibrun/index/javac/json/junit/model/runtime/scope/service/tasks/util`）。
- 部署形态是 `~/nop-ib` 下的 HTTP 服务（127.0.0.1:8188）+ CLI（`bin/ib`、`bin/ib-run`）。`ib-run` 是薄 HTTP 门面；服务负责队列、worker 预算、Maven 回退，可对任意 Maven 项目工作（`/v1/health` 显示 workerBudget=8、按项目 root 分 lane）。
- 这证明"把 nop-entropy 能力包装为服务模块"在平台内是成熟范式，但它封装的是构建/测试能力，不是通用的模型/运行时自省总线。

### 2.6 生命周期工件事清单（摘要）

完整表格见探索报告，关键结论：

- **源工件（权威）**：XDSL 模型、Delta 覆盖、beans、i18n、action-auth、xdef、`_gen` 生成物（1,829 文件，应由版本+生成器派生而非手工维护）、`pom.xml`（520 个）。
- **构建工件**：14,227 个主 `.class`、10,202 个测试 `.class`、4,733 份 surefire XML、`.nop-ib` 缓存（443 MB，内部版本化格式）、8,152 个 jar（2.8 GB）。
- **运行工件**：68 个 `application*.yaml`（**含真实密钥**：client-secret、enc-key、DB 密码）、36 个 dump 目录（6,705 文件 / 81 MB）、运行日志（59 个 221 MB，含启动 env dump）、指标/健康 HTTP 面。
- **测试工件**：surefire XML（含完整 classpath 属性块，需丢弃 `<properties>`）、`_cases` autotest 快照（1,239 文件，部分含凭据风险）、251 个 `jacoco.exec`（无报告）、Flux e2e 结果 JSON。
- **nop-code 导出**：`exp-split-*/manifest.json` + NDJSON，确定性契约已实现。

### 2.7 KMS 现状与诚实局限

已交付（15/15 路线图）：混合检索（FTS5+向量 RRF）、双语术语理解、深搜引擎与引用校验、类型化图导航、nop 资源索引（path-list）、知识对象（8 类型/4 状态/6 链接/4 锚点）、追溯链与 gap 分类、生命周期治理与 drift、治理报告（发布门）、治理 feed、MCP 11 工具、控制台追溯视图、统一图查询面、Java 迁移契约、存储 seam。

诚实局限（实测）：对象存储中 0 条链接、0 个锚点；需求/决策源根默认不存在；知识对象未进入生产搜索索引（`indexObject()` 无生产调用方）；nop 资源图默认未配置；nop-code resolver 为 null（absent 模式）；deepsearch/MCP 默认关闭；无运行时日志/指标/配置图能力。

## 3. 候选机制评估

| 方案 | 判断 | 理由（证据） |
|---|---|---|
| **A. 应用内自省模块（actuator 式，引入才具有）** | **推荐，平台侧** | 平台已有 `DevDoc/DevTool/DevStat`、`ModuleManager`、`ResourceComponentManager`、VFS 可复用；缺一个 per-endpoint 的 opt-in 面。以 GraphQL BizModel 形态实现可直接复用认证、`/r/`、`/graphql`、`@selection` 与 MCP 适配。必须默认关闭、admin、有界、脱敏、后端只读。不放进 KMS（KMS 是消费者，不解析 XDSL）。 |
| **B. nop-code CLI → JSON** | **可行，分层推进** | 今天无 CLI；服务 API（GraphQL `exportIndex/exportGraph` + 符号查询）零改动可用。中期在 `nop-runner/nop-cli-core` 或新 `nop-code-cli` 加 picocli 命令：boot IoC + H2 → `indexDirectory` →（资源依赖需新 mutation）→ `exportIndex` 打印 JSON。工作量小到中等，无新分析代码。 |
| **C. 直接用 `_dump` 目录** | **采纳为诊断投影，非权威** | 它已经是合并后的有效模型 + LOC 溯源，但运行依赖、不完整、无清单，且需要 `nop.debug`。适合做 L1 有效视图与层归属证据，不能替代源 XDSL 权威。 |
| **D. 把能力服务化（nop-ib 模式）** | **采纳为消费方式** | 平台内已有先例；KMS 作为客户端调用 nop-entropy/nop-code 服务。与 A/B 不冲突：A/B 是能力供给，D 是消费方式。 |
| **E. KMS 进程内 BizModel（WI13 现行方向）** | **保留但并非唯一** | 契约级映射已交付；若走服务化，需在设计与路线图中记录模式选择。 |

### 3.1 推荐的 nop-actuator 模块形状（若决策推进）

- 位置：`nop-dev-tools/nop-actuator`（库模块，非应用），`_module` + `beans/app-actuator.beans.xml` + `@BizModel("NopActuator")`。
- 门控三层：模块在 classpath → `nop.actuator.enabled`（默认 false）→ 每端点开关（默认 false）；全部方法 `@Auth(roles="admin")`，无 checker 时 fail-closed；只读；分页/深度/字节上限；`maskSecretVar` 脱敏；不加入公开路径白名单。
- P0 端点：`capabilities()`、`models(kind,module,deltaLayer,loadedOnly,page)`、`model(path)`（合并模型 + `dependsSet` + LOC 归属 + hash）、`beans()`（结构化而非 raw XML）、`config(prefix, includeSecrets=false)`、`graphqlSchema()/operations()`、`vfs(path,depth,suffix)`。
- P1：`modules()`、`routes()`、`stats()`、`dump(manifest|read(path))`、`classpath()`（不可得时显式说明）。
- P2：`deltaOverrides(path)`、`modelLineage(path)`、`gaps()`（诚实信封）。
- 明确不做：新解析器、新存储引擎、新认证、新指标体系；不依赖 `_dump` 已开启。

## 4. 推荐架构与阶段

```
L0 权威源        _vfs 源 XDSL、Delta 覆盖、beans、module 标记、pom 模块图、docs
L1 有效视图      _dump 定向文件（merged ORM/beans/menu/i18n/SDL/registry）+ LOC 层归属
L2 运行期自省    nop-actuator（opt-in、admin、有界、脱敏）→ 仅应用引入时存在
L3 代码图        nop-code exportIndex/exportGraph（服务 API，其后薄 CLI）+ 符号查询
L4 知识层        KMS KnowledgeObject：typed links、anchors、provenance、governance
L5 AI 消费       hybrid retrieval、deepsearch+verify、traceability、MCP、console、governance reports
```

摄入纪律：每个工件成为带 `sourcePath/contentHash/capturedAt/producer(+version)` 与脱敏判定的对象；易变字段（时间戳、绝对路径、classpath、run id）入库前归一化；确定性用两次捕获的哈希对比验证；原始密钥类文件永不入库（只存键名或脱敏值）。

## 5. KMS 能解决的问题（按场景）

### 开发
- "这个 VFS 路径属于哪个模块？被哪个 Delta 层覆盖？"（图：containment / delta-override / module-dep）
- "模块 X 依赖谁？改这里影响哪些模块？"（`graphPath` 传递闭包）
- "这个中文/英文术语在平台语境里指什么？"（双语术语包，确定性、无模型调用）
- "这个错误信息出自哪个模块/配置？"（需 L2 自省 + 日志摄入；当前缺口）
- "这段代码被谁引用？"（需 nop-code 符号查询；KMS 只做锚点引用）

### 测试
- "哪些需求没有测试？哪些测试覆盖了符号 S？"（追溯链 + gap 分类；负答案是一等结果）
- "最近一次测试失败涉及哪些类/原因？"（surefire XML → test-result 对象，丢弃 `<properties>`）
- "这次改动后应重测什么？"（代码图 + 链接后可达；当前需人工链接）

### 诊断
- "索引/库是否就绪、是否降级？"（`/health`、degraded 标记）
- "为什么这个查询没结果？哪条通道降级？"（解释轨迹、覆盖缺口）
- "模型是否编造了数字/引文/页码？"（确定性 verify：精确→规范化→模糊，数字不可借模糊通过）
- "哪些知识链接断了、锚点过期了？"（drift 三类，区分"尚不可知"与"确实错误"）
- "运行时到底加载了哪些模型/bean/配置？"（需 L2 自省；当前缺口）

### 评审
- "这个设计决策是否已被取代？"（supersede 回链 + 追加历史，当前无 decision 数据）
- "这份覆盖报告是否过度声称？"（发布门机械拒绝 complete/no-gaps 措辞）
- "这条链接的证据是什么？"（证据 blobRef、来源路径、内容哈希、采集时间）
- "哪些工件自上次捕获后变了？"（内容寻址幂等：同内容即 no-op）
- "哪些发现是可行动的，哪些只是降级可见性？"（`stale-anchor/broken-link` vs `absent-fingerprint`）

## 6. 独特性：其他技术做不到什么

KMS 的差异化不是速度或 UI，而是**语义结构与证据纪律**：

1. **跨工件类型化连接 + 负答案**：需求↔设计/计划↔代码符号↔测试结果在同一图里，未引用符号返回空 200 而不是 404。grep 只能找文本，IDE 看不到需求与计划，纯 LLM 无法给出可重复、可审计的"没有"。
2. **缺口分类学而非通过/失败**：`unimplemented | untested | unresolved-link | degraded-anchor`，每类带目标类与真实原因。覆盖率工具只给百分比。
3. **确定性引用校验**：引文精确→规范化→模糊，数字令牌不可借模糊蒙混，页码与证据核对。LLM 无法自证引用，KMS 可以拒绝。
4. **保留溯源的混合检索**：每条命中带来源位置、哈希、引用标签；FTS 与向量经 RRF 融合；任一通道降级都显式报告。grep 无语义，LLM 无稳定溯源。
5. **内容寻址的知识身份与幂等捕获**：对象按内容去重，治理报告 supersede 而不覆盖，状态变迁本身也是对象。git 只管文件字节，没有"需求对象"概念。
6. **不可过度声称的治理报告**：报告是 `governance-state` 对象，必带 gaps，措辞越界在铸造前被拒绝。
7. **区分"无知"与"错误"的漂移检测**：`absent-fingerprint` 是降级可见性，`stale-anchor/broken-link` 才是可行动错误并驱动退出码。
8. **平台结构图**：模块依赖、模块包含、Delta 覆盖作为可查询边，IDE 只给树，grep 只给路径。
9. **双语 nop 术语**：英文/中文/原始 token（view.xml、xbiz、flux.json）确定性映射，同时服务查询扩展与 rerank。
10. **双权威图组合**：KMS 知识图与 nop-code 代码图只经锚点连接、绝不物理合并，逐结果报告指纹状态、只在真实解析器产出时给值，并带类型化 gaps 与 degraded 标签。

诚实地讲：第 1、4、5、6、7 项今天已有真实数据或机制支撑；第 2、3、8、9、10 项是机制完备但数据面偏薄或依赖外部。**独特性成立的前提是把真实链接与 nop 资源摄进来**，而不是再加查询面。

## 7. 风险与红线

- **密钥泄露（最高）**：`application*.yaml`、`target/classes` 配置副本、启动 env dump、`_cases` 认证快照、e2e network 捕获都含凭据或会话信息。任何摄入前必须有 secret scanner + 脱敏门；原始文件永不入库。
- **锚点 id 不稳定**：Java `CodeSymbol.id` 是随机 UUID；锚点应存 `qualifiedName + filePath` 并记录解析时点，指纹缺失时标 `heuristic`。
- **dump 非权威**：合并结果丢失"哪些层参与"，只能作为诊断投影；层归属需结合路径前缀与 LOC 注释。
- **外部依赖未交付**：nop-code 的图指纹（WI10）与路径查询（WI8）不存在；不得在 KMS 中伪造 matched 指纹（现有不变量已强制）。
- **平台不一致**：GraphQL schema dump 的门控与文档不符；`_dump` 完整性无清单。应向平台反馈，而不是在 KMS 里猜测。
- **越权**：自省面必须 admin-only + fail-closed + 默认关闭；不得进入公开路径白名单。
- **体积与噪声**：71 GB 检出、大量二进制/缓存；只摄入稳定文本格式并做归一化，二进制走 nop-code 派生。

## 8. 对路线图的影响（需要人决定，不由 AI 擅改）

`nop-platform-knowledge-governance-roadmap.md` 已 15/15 完成。本报告建议的后续方向（若要推进，应重开或新建路线图）：

- **WI16（建议）nop-actuator 自省模块**：在 nop-entropy 内实现 §3.1 的 P0 端点 + 门控 + 脱敏 + 测试；KMS 侧增加对应的采集器（actor 式，仅当端点可用）。
- **WI17（建议）nop-code 导出摄入**：KMS 新增 nop-code export 解析器（manifest + NDJSON 13 集合）→ 对象/锚点；中期为 nop-code 增加 CLI 命令（或先补资源依赖 mutation）。
- **WI18（建议）源 XDSL 语料与 Delta 索引**：把 L0 权威源（含 `_delta` 配对、模块图）摄入 KMS，配套脱敏门与确定性校验。
- **WI19（建议）运行期诊断采集**：日志 tail、surefire 解析、`_cases` 快照（带 PII 门）。
- 以及一个**模式决策**：能力消费走服务封装（nop-ib 模式）还是进程内 BizModel（WI13 方向）——二者可并存，但必须在设计 §6 记录选择与边界。

## 9. 开放问题

1. nop-actuator 应建在 nop-entropy 上游（影响所有应用）还是先作为 KMS 的私有工具？上游更通用，但跨仓库代价大。
2. KMS 是否应在服务模式下直接调用 nop-code 的 GraphQL 端点（今天可行），还是等 CLI（离线可复现）？
3. `_dump` 的定向摄入清单由谁维护（平台版本相关）？
4. 密钥扫描规则集与脱敏判定由谁负责、如何审计？
5. 是否把 nop-code 的 Java 符号 id 不稳定问题反馈给 nop-code 团队（改用确定性 id 或提供 qualifiedName 查询契约）？

## 10. 证据与未验证项

- 本报告的所有文件计数、路径、类名来自 4 个探索代理的只读检查（nop-entropy 主检出实际是 `nop-entropy-wt/nop-entropy-master` 的符号链接）。
- 未运行任何应用、构建或测试；`_dump` 的确定性只对 GraphQL SDL 做了逐字节验证；`*.flux.json` 在本检出无样例；`.nop-ib` 内部格式的跨版本稳定性未验证；`_cases` 凭据风险来自抽样 grep 而非全量审计。
- KMS 的数据面状态（0 links / 0 anchors、对象未入搜索索引等）来自对 `index-data/*.sqlite` 的只读查询与源码检查。
