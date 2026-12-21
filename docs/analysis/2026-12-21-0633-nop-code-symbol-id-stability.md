# nop-code 符号 ID 稳定性：现状、对照与策略

- 日期：2026-12-21
- 方法：两个独立子代理分别调研「代码图 ID 策略」与「Neo4j 知识图谱 ID 策略」，本记录由 lead 汇总并用本地源码复核关键事实。全程只读，未修改被调研仓库。
- 性质：分析记录与建议。不是 nop-code 的架构契约；最终方案需在 nop-code 仓库按其流程裁决。

## 1. 问题

nop-code 的 Java 符号 id 是随机 UUID，每次重建都变。下游（KMS、wiki、外部持久引用）无法跨重建把「同一个符号」对上。需要决定：确定性 hash、长名称、还是 surrogate id + 查表？

先区分两种 hash，否则讨论会混淆：

| hash 输入 | 本质 | 能否当身份 |
| --- | --- | --- |
| `H(规范化自然键)` | 自然键的定长编码 | 可当候选键/初始键；重命名仍会变 |
| `H(正文/AST/属性快照)` | 内容指纹 | 不能当身份；每次编辑都变，只能做版本/相似度 |

## 2. nop-code 现状（本地源码复核）

- Java 符号 id 为随机 UUID：`nop-code-lang-java/.../JavaFileAnalyzer.java:295,319,338,351,399`（另有 20+ 处）；Python/Go/TS 等语言分析器同样。
- 文件 id 已是确定性：`sha256(indexId:filePath)[:36]`（`CodeIndexService.java`）。
- 模型符号 id：`sha256(indexId:filePath:qualifiedName)[:36]`（`NopCodeModelSymbolStore.java:33-39`）。
- `indexId` 本身是确定性的：`code-` + `sha256(canonical absolute path)[:16]`（`IndexIdSupport.java:45-55`）。这很关键：同一个项目重建时 indexId 不变。
- 但部分模型 id 的输入含符号 UUID（flow 的 `enclosingSymbolId`、usage 的 `fromSymbolId`），所以整体仍随 Java 符号漂移。
- `NopCodeSymbol` 没有业务唯一键（`_NopCodeSymbol.xmeta` 的 `<keys/>`），`qualifiedName` 不唯一；Java 方法的 qualifiedName 只有「类型.方法名」，不含参数，重载会撞键。
- 增量索引只恢复 call 边；usage/inheritance/annotation 等跨文件引用删除后不重建。

结论：nop-code 已有「确定性 hash」的先例，但只覆盖 file/model 的一部分；Java 符号仍是 UUID。

## 3. 本地代码图对照

| 项目 | ID 机制 | 稳定性 |
| --- | --- | --- |
| codegraph（/Users/abc/ai/codegraph） | `kind:sha256(filePath:kind:name:line)[:32]`；文件节点 `file:<path>`；同次抽取碰撞追加 `:<column>`（`codegraph-kernel/src/ids.rs:1-67`） | 同内容重建稳定；行号移动、文件移动、重命名都不稳定；无持久别名表，增量同步时只在内存里做 old→new 配对 |
| code-review-graph | `nodes.id INTEGER AUTOINCREMENT` + `qualified_name UNIQUE`，upsert 后按 qn 取回 id；边按 qn 连接（`code_review_graph/graph.py:33-66,189-220`） | 业务键稳定；数值 id 可重排但拓扑不受影响 |
| graphify | 名字归一化 slug（`graphify/extract.py:10-14`）；文件只用 stem | 确定但碰撞面大（不同目录同名文件合并） |
| nop-code | Java 符号 UUID；file/model 为 sha256；indexId 由项目路径派生 | 混合；Java 符号每次重建都变 |

codegraph 的 UI 自己也把 qualifiedName/kind/file 当作真实身份，node id 只作快速路径，因为「id 含起始行，代码一改就断」（`docs/design/codegraph-ui-design-spec.md:420`）。

## 4. Neo4j / 知识图谱对照

- `id()` 是数据库内部整数，只在单库单事务内有意义，删除后会复用；官方已建议改用 `elementId()`。
- `elementId()` 也只保证单事务内唯一，官方不保证跨事务的稳定映射，不能持久化为主键。
- 正确做法是应用生成的业务键 + 唯一约束 + `MERGE (n:Label {businessKey: $key}) SET n += $props`。`MERGE` 自身不保证唯一，并发导入必须靠唯一约束兜底。
- 重命名有两种建模：名字即键（改名=新节点，历史断裂），或不可变业务键（改名=更新属性，保留节点与边）。身份键与显示名必须分离；需要时可加 `:SAME_AS` / `:RENAMED_TO`。
- 本地项目里 ontology-driven-agent 用业务 `id` + 唯一约束，swarmvault 用复合 `(vaultId,id)`，trustgraph 用 RDF term URI + workspace/collection，graphify 用名字 slug；没有一个把 elementId 当持久身份。

外部代码图：SCIP 用语义 symbol 字符串（package + descriptor）；LSIF 的 id 只在单个 dump 内有效，跨仓靠 moniker；Kythe 的 `VName` 明确不含 revision；Joern 的 CPG 节点 id 是每次导入的数字，跨图靠 `FULL_NAME`+`SIGNATURE`；CodeQL 数据库本身是不可变快照。共同点是：**没有人用存储层内部 id 做身份**。

## 5. 候选方案比较

| 维度 | 确定性 hash | 长名称（SCIP 风格） | surrogate + lookup |
| --- | --- | --- | --- |
| 长度/列宽 | 36，现成 | 需扩宽所有 FK 列 | 36，固定 |
| 同源重建稳定 | 是 | 是 | 是 |
| 行号移动稳定 | 是（键不含行号） | 是 | 是 |
| 文件移动稳定 | 是（键不含绝对路径） | 是 | 是 |
| 重命名稳定 | 否 | 否 | 是（alias 表） |
| 重载/同名 | 需键消歧 | 需 descriptor | 需键消歧 |
| 可读性 | 差 | 好 | 中 |
| 迁移成本 | 低 | 高（schema/索引膨胀） | 中 |

## 6. 推荐

**自然键 + 确定性 hash 作为初始 ID + 唯一约束；alias/tombstone 按需。**

1. 定义 canonical symbol key（带版本）：
   `v1|language|kind|declaringTypeFqn|memberName|erasedParamTypes|occurrenceOrdinal`
   - 不含行号、列号、绝对路径。
   - 方法/构造器带擦除后的参数类型（Java 重载依据），不含返回类型。
   - `occurrenceOrdinal` 只用于匿名类、局部类、lambda、同擦除重载；这是唯一残留的位置依赖，必须显式承认。
2. `symbolId = sha256(indexId + ":" + symbolKey)[:36]`，并建 `UNIQUE(indexId, symbolKey)`。indexId 由项目路径确定性派生，同一项目重建不变。
3. `qualifiedName` 继续作为展示/查询列，不做主键。
4. 若要求重命名/移动后身份连续，加 alias 表：`(indexId, oldSymbolKey) -> newSymbolKey`，由增量索引的 old qn→new qn 快照填充。lookup 命中时以表为准；**miss 时不能静默回退到 hash 新建**，否则同一实体会得到两个身份。
5. 删除用 tombstone（状态 + 时间），surrogate 永不复用；合并/拆分用 `:MERGED_INTO` / `:SPLIT_FROM` 显式记录。
6. Neo4j 侧：`MERGE` 业务键或 surrogate，永不持久化 `elementId()`/`id()`；hash/name 只做索引属性。

迁移顺序：先修自然键（含参数）→ 全量重建两次验证 ID 一致 → 加唯一约束 → 引入 alias/tombstone → 旧 UUID 写成 alias → 导出 old→new 映射给外部消费者。

## 7. 与 KMS 的分工

ID 分配与稳定性是 nop-code 的职责；KMS 只消费稳定 ID，并把「不稳定/缺失/冲突」作为 gap 记录，不自行生成第二套符号身份。KMS 的职责是密钥扫描规则集、脱敏判定、证据回链与跨工件知识图。

## 8. 未决

- `occurrenceOrdinal` 的稳定性是否足够，还是需要保留更多签名/泛型信息？
- 重命名连续性是否必须？若必须，alias 表的生命周期与清理策略？
- 迁移是破坏性 ID 变更，需要版本化窗口与外部引用 remap 计划。
- nop-code-cli 与 GraphQL 服务必须共享同一导出契约；CLI 是离线/CI 的第一等入口。
