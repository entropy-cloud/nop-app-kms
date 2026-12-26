# nop-entropy 服务发现能力考察与实现设计（2026-12-26）

> 回答：nop-entropy 是否已有类似 KMS `service-discovery-convention` 的 Java 实现？要不要补？怎么补（全量 API 信息、单 API 信息、xbiz/注解补 example·description、确定性排序）？
> 结论基于对 `~/app/nop-entropy`（worktree 实际路径 `/Volumes/data2/app/nop-entropy-wt/nop-entropy-master`）的只读考察，三个并行 probe 的代码证据见各节；除标注"推测"外均为代码确证。

## 一、现状：三块分散的拼图，无统一约定

| 能力面 | 现状 | 证据 |
| --- | --- | --- |
| capabilities | **两处**：`ApiWorkbench__capabilities`（`@BizQuery`，公开免 admin，`nop-dev-tools/nop-api-workbench/.../biz/ApiWorkbenchIntrospection.java` + `ApiWorkbenchBizModel.java`）；`NopActuator__capabilities`（admin 级，更细粒度 endpoints/limits/auth/vfs，`nop-dev-tools/nop-actuator/.../NopActuatorCapabilitiesEndpoint.java`）。均为 BizObj RPC 路径（`/r/…`），非固定 HTTP 根 | probe-discovery |
| 全量服务枚举 | `ApiWorkbench__bizTree`（全部 BizObj→methods，含 name/opType/args/returnType/description）+ `ApiWorkbench__schema`（合并 GraphQL SDL） | 同上 |
| OpenAPI | **服务端无**（全仓 Java/xdef 无 openapi/swagger 生成）；只有 `nop-api-workbench/src/main/resources/META-INF/resources/api-workbench/core/openapi.js` 在浏览器端生成 OpenAPI 3.0.3（`POST /r/{operationId}` paths，arg schema 一律 loose object，自注"P2 successor"）。服务端现成基础件：`nop-graphql-core/.../schema/meta/GraphQLToJsonSchema.java` | probe-discovery |
| GraphQL introspection | 引擎自带（`GraphQLEngine.java` L250/L366 + `_vfs/nop/graphql/introspection.graphql`），但 `nop.graphql.schema-introspection.enabled` **默认 false**，开启暴露系统对象有安全考量 | probe-discovery |
| 默认 Web 端点 | JAXRS 注册（RESTEasy jandex 自动发现）：`POST /graphql`、`POST/GET /r/{op}`、`POST /px/{svc}/{m}`、`GET/POST /p/{query}`、`/f/upload`、`/f/download`、`/ws/*`。HTTP 路由不在 nop-boot 层 | probe-discovery |

**结论：不需要新发明，需要在 `nop-api-workbench`（+少量 `nop-quarkus-web`）上补齐投影**：它已有全量枚举与公开 capabilities，缺的是服务端 openapi、固定 banner 入口、逐端点 usage/example，以及三面统一。

## 二、要不要增加实现？——要，但形态是"补齐与统一"，不是新建

理由：ApiWorkbench 已承担"平台 API 自助工作台"角色（bizTree/schema/proxy/swagger-ui 齐备），在其上加服务端投影代价最小、复用最大；actuator capabilities 面向运维（admin），保持不动；GraphQL introspection 维持默认关（安全），自描述走文档投影而非 introspection。

对应 KMS 约定（`docs/architecture/service-discovery-convention.md`）的映射：

| 约定端点 | nop-entropy 落点 |
| --- | --- |
| `GET /`（banner+links） | 新增轻量 JAXRS 资源（建议在 `nop-quarkus-web` 或 workbench 模块）：返回 `{service, version, links:{capabilities, openapi, health}}`。注：平台多服务部署形态下这是**每应用**一个入口 |
| `GET /v1/capabilities` | 服务端投影：枚举全部 BizObj/方法（bizTree 数据源）+ auth/limits，endpoints[] 含 usage/example/params。可保留 `ApiWorkbench__capabilities` 作为 RPC 别名 |
| `GET /openapi.json` | **新增服务端生成**：从 BizModel→GraphQL definition（已有）经 `GraphQLToJsonSchema` 转 JSON Schema，paths 沿平台 `POST /r/{operationId}` 约定（与 workbench openapi.js 的 paths 规则一致），arg schema 不再 loose |
| 单 API 信息 | **新增** `ApiWorkbench__api(name: "BizObj__method")`（或 REST `GET /r/ApiWorkbench__api?name=…`）：返回单个端点的完整自描述（summary/usage/example/args schema/return schema/auth），与 bizTree 同源投影——对应 KMS"只返回单个 api"的诉求 |

## 三、example/description 元数据：挂载点与汇聚链（probe-bizmeta）

现状缺口（确证）：

- `xbiz.xdef` 的 `BizActionModel` 仅有 `displayName`（L30），**无 description/example**；`<arg>` 已有 `<description>` 子元素与 `<schema>`；`<return>` 只有 type+schema。
- 注解侧 **`@Description` 与 `@Example` 均已存在**（`io.nop.api.core.annotations.core`，Target METHOD/PARAMETER 等）。`@Description` 已有消费链：`ReflectionBizModelBuilder.java` L356-358 写入 GraphQL field description；**`@Example` 全仓无消费者**（占位状态）。
- 运行期兜底现状：`BizModelToGraphQLDefinition.java` L87 用 **displayName 顶替方法 description**；ORM 侧 `ObjMetaToGraphQLDefinition.java` L90-95 description 缺省回退 displayName。
- 合并规则（确证）：`BizObjectBuildHelper.java` L54/L70——"xbiz 文件已定义则忽略 Java 类上的定义"，运行期 merge（反射结果并入 xbiz 模型）。
- example/sample 生成能力：**空白**（无 nop-api-mock，schema.xdef 无 mock/example 域）。

汇聚链设计（xbiz + 注解 → 文档，一处出口）：

1. **xbiz.xdef 扩展 `BizActionModel`**：增加 `<description>string</description>` 与 `<example>…</example>`（与 `<arg><description>` 同模式；schema 体系原生支持）。这是"手工撰写、最规范"的挂载点。
2. **合并优先级**：`xbiz description/example > @Description/@Example 注解 > displayName 兜底`。落点在 BizModel merge 处（xbiz 缺失时回读注解，`BizObjectBuildHelper`/`ReflectionBizModelBuilder`），再由 `BizModelToGraphQLDefinition` 统一写入 GraphQL definition——**GraphQL definition 就是唯一的汇聚出口**，introspection、capabilities、openapi 全部从它投影，不产生第二份清单。
3. **@Example 激活**：新增读取点，把 example 挂到 GraphQLFieldDefinition/ArgumentDefinition（注解值可为 xpl 模板以引用静态样例常量）；xbiz `<example>` 同路径。
4. xmeta 继续负责实体字段级 description（已支持），方法级不进 xmeta。

## 四、确定性排序（probe-ordering）

平台惯例（确证）：

- order 惯例：`IOrdered`（`nop-api-core/.../util/IOrdered.java`，NORMAL_PRIORITY=5000）+ `OrderedComparator`（**无 tie-break**，同序靠 stable sort 的插入序）+ `SafeOrderedComparator`（IOrdered 先比 order，同类 Comparable 回落 compareTo）+ `KeyedList.sort()`。
- 名称序先例：`ReflectConfig.java` L52-55 按 name sort；`BeanModelBuilder`/`ClassModelBuilder`/`RecordBeanModelBuilder` 属性表用 `TreeMap`；codegen GraalVM 配置同。
- xdef 侧：`xdef:order-attr` + `xdef:key-attr`（`xdef.xdef` L63；用例 `data-auth.xdef` L19 priority），`XDslValidator.java` L176-199 在 validate 阶段按 order-attr 自动 `sortChildren`；`XNode` 属性用 LinkedHashMap 保定义序；delta merge 是"追加不排序"（`DeltaMerger` appendChildren）。
- 字节稳定生成先例（最强）：`nop-code-service/.../CodeIndexExporter.java`——LinkedHashMap 固定字段插入序 + 每集合显式 orderBy 查询 + `JsonTool.stringify` + payload 无时间戳，文档承诺"同 indexId 两次导出字节级一致"（`docs-for-ai/03-modules/nop-code.md` L302）。
- JSON 序列化：平台自研 `JsonTool`（非 Jackson），`JsonSerializer.writeMap` 按 Map 迭代序输出，**无 sortKeys 配置**——确定性责任在调用方容器选择。

实现规则（写进实现约定）：

1. 文档骨架字段：LinkedHashMap 固定插入序（CodeIndexExporter 模式）。
2. 所有列表（endpoints/args/props）：**生成前显式 sort，排序键 = 显式 order（如有）优先，名称字典序 tie-break**：`Comparator.comparingInt(IOrdered::order).thenComparing(name)`。平台无现成复合比较器，需自建（两半各有先例）；**必须加名称 tie-break**——多来源合并（xbiz+注解+delta 追加）时插入序不稳定，只靠 stable sort 会漂移。
3. 输出经 `JsonTool.stringify`，payload 不含时间戳；测试断言"同构建两次序列化字节一致"。
4. 若走 xdef/XML 驱动列表，声明 `xdef:order-attr` 即可获得 validate 阶段自动排序。

## 五、落地建议 → roadmap

新增 M3（nop-entropy Java 侧，与 KMS 侧 M1/M2 无依赖）：

- WI5 服务端 `/openapi.json` + 统一 capabilities/banner（ApiWorkbench 服务端投影 + JAXRS 入口 + `GraphQLToJsonSchema` 路径 + 单 API 端点 `ApiWorkbench__api`）
- WI6 xbiz/注解元数据汇聚（BizActionModel 加 description/example + @Example 消费链 + 优先级合并 + 唯一出口 GraphQL definition）
- WI7 确定性排序门（复合比较器 + 字节稳定测试）

（拆分粒度见 roadmap；nop-entropy 侧改动属于外部仓库，比照 erp-guide-authoring 先例在 roadmap 中显式声明授权。）

## 附：证据文件索引

- probe-discovery：`nop-quarkus/nop-quarkus-web/.../service/QuarkusGraphQLWebService.java`、`nop-service-framework/nop-graphql/nop-graphql-core/.../engine/GraphQLEngine.java`（L250/L366）、`GraphQLConfigs.java`（L52-53）、`nop-dev-tools/nop-api-workbench/.../biz/ApiWorkbenchIntrospection.java`、`ApiWorkbenchBizModel.java`、`resources/META-INF/resources/api-workbench/core/openapi.js`、`nop-dev-tools/nop-actuator/.../NopActuatorCapabilitiesEndpoint.java`、`ActuatorCapabilitiesCollector`
- probe-bizmeta：`nop-kernel/nop-xdefs/.../nop/schema/biz/xbiz.xdef`（L30/L56-62/L64-67）、`nop/schema/xmeta.xdef`、`nop/schema/schema/schema.xdef`（L64-87）、`io/nop/api/core/annotations/core/{Description,Example,Label}.java`、`nop-graphql-core/.../reflection/ReflectionBizModelBuilder.java`（L356-358）、`nop-biz/.../impl/BizObjectBuildHelper.java`（L54/L70）、`BizModelToGraphQLDefinition.java`（L87/L252）、`ObjMetaToGraphQLDefinition.java`（L90-95）
- probe-ordering：`nop-api-core/.../util/IOrdered.java`、`OrderedComparator.java`、`nop-commons/.../SafeOrderedComparator.java`、`KeyedList.java`、`xdef.xdef`（L63）、`XDslValidator.java`（L176-199）、`XNodeAttrComparator.java`、`nop-code-service/.../graph/CodeIndexExporter.java`、`nop-code.md`（L302）、`JsonSerializer.java`（L122-134）、`BeanModelBuilder.java`（L291）、`ReflectConfig.java`（L52-55）
