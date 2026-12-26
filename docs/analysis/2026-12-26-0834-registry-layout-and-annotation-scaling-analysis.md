# 机器可读登记表布局、规模拆分与代码关联机制分析（ERP 实践 × AGE 模板对照）

> 日期：2026-12-26 · 类型：investigation / tradeoff 分析（timeliness 文档，结论如被采纳应回写 owner 文档）
> 参照仓（只读证据，路径均为实测）：nop-app-erp `main@d367af8f2`、nop-app-kms `erp-practice-absorption@c7fb5f6`
> 问题来源：用户三问——① 现状是否符合 AGE 模板约定（`docs/registries` 等）？② 超大系统单一 feature 文件是否不正确、应否分模块统计、整体规范如何设计？③ Java 代码需要注解关联吗、如何自动生成？并要求举一反三。

## 1. 现状盘点（实测事实）

### 1.1 nop-app-erp（特性追溯 SSOT 所在仓）

| 面 | 现状 | 证据路径 |
|---|---|---|
| 特性登记表 | `docs/requirements/features/<mod>.features.yaml`，**20 个分模块文件 / 135 行**（accepted 132 / proposed 1 / deprecated 2）；信封 `feature-registry/v1`（`schema`+`tombstones`+`aliases` 保留键） | `docs/requirements/features/`、`docs/architecture/registry-schema.md`、`tools/lib/registry.mjs` |
| 校验器 | `node tools/check-feature-registry.mjs`（ID 格式/全局唯一/owner-doc/status/前缀/schema；容忍键超集）+ 共享库自检 | `tools/check-feature-registry.mjs` |
| 实现侧锚点 | **xbiz 模型层** `feat:featId="ID1,ID2"`（带 `xmlns:feat="feat"` 名空间的 ext-prop），biz 根 / action 节点两级；**明确禁止**标注 ORM entity、xmeta 字段、Java BizModel/processor（§6 无锚点口径） | `docs/architecture/feature-annotation.md`；实例 `module-crm/.../ErpCrmProductConfigurator.xbiz:2` |
| 测试侧锚点 | 测试源文件头注册 TC/feat → `gen-test-index.mjs` 生成 `docs/testing/test-index.json`（`_generated` 标记；264 fluxSpecs + unitTests，条目 `{file,tc,feat[],issue[]}`） | `tools/gen-test-index.mjs`、`docs/testing/test-index.json` |
| 覆盖对账 | `check-feature-coverage.mjs` 三侧集合运算 → `docs/testing/feature-coverage.json`（`DO NOT EDIT` 生成物） | `docs/architecture/feature-coverage.md` |
| AI 注解登记 | `docs/annotations/<mod>.annotations.yaml`（`annotation-registry/v1`，独立 kind） | `docs/architecture/ai-annotation-protocol.md` |
| 目录注册 | `docs/index.md` 已注册：`docs/registries/`（实际仅 issues/）、`docs/annotations/`、`docs/testing/` | `docs/index.md:123-125` |

### 1.2 nop-app-kms（吸收方/查询方）

- 自身需求为 markdown（`docs/requirements/*.md`），**无机器登记表、无 `docs/registries/` 目录**。
- 对 ERP 登记表的消费走 `feature-registry` capture family：**SSOT 留 ERP，KMS 不存副本当源**（`featureRegistryRoot` 外部路径注入；对象进知识对象库）。本路线图（`docs/roadmaps/erp-practice-absorption-roadmap.md`，8/8 交付）确立了该边界并落在 `docs/design/nop-platform-knowledge-governance-design.md` producer-adapter 表。

## 2. 对照 AGE 模板约定：逐条合规判定

AGE 权威：`docs/age-guides/doc-organization.md`——机器可读权威登记数据 → `docs/registries/`（schema + validator 在 `tools/`）；派生只读输出 → `docs/generated/`；项目数据目录（annotations/registries/generated 类）可留 docs 顶层但**必须在 `docs/index.md` Directory Roles 注册**；禁止平行台账。

| # | 项 | 判定 | 说明 |
|---|---|---|---|
| 1 | 登记表配 schema + validator | ✅ 合规 | `feature-registry/v1` 信封（保留键/确定性排序/墓碑/别名/schema 版本语法）+ `tools/lib/registry.mjs` + 专用校验器——这正是模板"registries 带 schema 和 validator"的模范实现 |
| 2 | 登记表**位置** | ⚠️ 偏差 | 模板规定权威机器可读登记数据放 `docs/registries/`；ERP 特性登记表在 `docs/requirements/features/`。偏差有实质理由：特性登记表**同时是需求基线的一部分**（owner-doc、验收句、status 生命周期由需求侧治理），`docs/requirements/` 属 normative 目录合法承载；且 ERP `docs/index.md` 已显式注册该目录。**属"已注册的显式偏差"，不是漂移**——但若严格按模板字面，`docs/registries/features/`（数据）+ `docs/requirements/features/README.md`（需求语义）拆分亦成立。裁定建议见 §6 |
| 3 | 派生只读输出位置 | ⚠️ 偏差 | `test-index.json`、`feature-coverage.json` 是生成物但放在 `docs/testing/` 而非 `docs/generated/`。缓解：文件内 `_generated`/`DO NOT EDIT` 标记 + 再生成命令在 header + `--check` 拒绝手编；但按模板"派生 → docs/generated"应迁移（迁移成本：所有消费方路径更替，`check:traceability` 链 17+ 段引用） |
| 4 | 项目数据目录注册 | ✅ 合规 | `docs/annotations/` 已在 index.md 注册（:125）；`docs/testing/` 既有目录 |
| 5 | 平行台账禁令 | ✅ 合规 | 未发现 status 台账副本；feature-coverage.json 是对账投影非状态台账，且其"替代"已在 WI8 声明（crm/inv/aps 权威覆盖真相 = KMS 对账结论） |
| 6 | KMS 侧 | ✅ 合规 | 不复制 ERP SSOT、消费走适配器；KMS 自身如未来出现机器登记需求，应落 `docs/registries/`（目前无此需求，不建空壳目录——符合 on-demand 原则） |

**总判定**：实质合规（schema/校验器/单一写入者/生成物标记/目录注册齐全），存在两处**已缓解的放置偏差**（#2 登记表位置、#3 派生物位置），均属模板演进与历史路径的兼容结果，不是无意识漂移；是否归位是迁移成本与收益的权衡（§6 给出建议）。

## 3. 超大系统：单一 feature 文件是否不正确？

**结论：单一文件在大系统是不正确的；ERP 的"分模块文件 + 全局校验"已是正确的规模形态，但需补齐三件配套才算完整规范。**

单一文件在大系统的失效模式：

1. **合并冲突与写入串行化**：多团队共享一个 YAML，每次加特性都抢同一文件——登记表是"单一写入者"语义最敏感的载体。
2. **评审粒度失配**：一个模块的特性变更被迫在整仓 diff 里评审。
3. **规模无上限**：文件体积随系统线性增长，YAML 解析与人工定位都退化。
4. **所有权模糊**：文件级 ownership 无法表达模块级所有权。

分模块的正确形态（ERP 已做到前 4 点，缺第 5–6 点）：

1. **一模块一文件**：`<mod>.features.yaml`，文件名即模块键；模块键来自**单一前缀表**（ERP：`docs/context/feature-module-prefixes.md` 是 MOD token 的 SSOT，校验器从这里读合法前缀——前缀表本身也是登记面）。
2. **每文件独立信封**：`schema/tombstones/aliases` 保留键逐文件写全（信封是加性顶层键，天然支持分文件）。
3. **全局校验器兜底**：分文件后"ID 全局唯一 / 前缀合法 / 跨模块重复"必须由一个跨文件校验器保证——分文件绝不能意味着各文件自洽即可。
4. **确定性排序与序列化**：条目按 ID 排序（信封 §5），保证多文件并行编辑下的 diff 稳定。
5. **（补）生成式全局索引**：分模块文件的机器消费方（对账、检索、KMS 摄入）不应各自 glob 遍历——由一个 `gen-*` 脚本产出全局索引（id→module→file→status→owner-doc）进 `docs/generated/`，消费方只读索引。ERP 目前由各工具直接 glob `*.features.yaml`，多数场景可接受（工具自带解析），但跨仓消费方（KMS）与未来的检索面需要一个稳定索引面。
6. **（补）规模再上层的分域**：模块数继续增长（>50）时，分模块文件之上再做**域分组目录**（`docs/registries/features/<domain>/<mod>.features.yaml`）+ 域级 owner；但这是目录组织问题，校验器与信封语义不变——**拆分永远是"文件组织"层的事，契约（envelope/validator/ID 语法）必须全域唯一**。

反原则（要避免的）：

- 按团队/迭代切登记表文件（切分轴必须是模块/域，不是时间或组织）；
- 一个"汇总大文件"由脚本聚合各模块（平行台账，违反 one-fact-one-surface——聚合面只能是 `docs/generated/` 派生物）；
- 跨文件 ID 语义漂移（同一 ID 在 A 文件与 B 文件含义不同——靠全局校验器 + ID 语法里的模块前缀段防）。

## 4. 代码关联：Java 注解吗？标注在哪一层？

### 4.1 ERP 的答案：标注在"生成源头层"，不在 Java

ERP 用 `feat:featId` **XML 扩展属性**标注 xbiz 模型（biz 根 / action 节点两级），并**明确禁止**在 ORM entity、xmeta 字段、Java BizModel/processor 上标注（`feature-annotation.md` §6）。这条禁令背后的分层判断值得举一反三：

> **标注必须落在"人工维护的生成源头层"，绝不落在生成物上。**

- Nop 平台：Java BizModel/processor 是从 xbiz 生成的——标注 Java 即标注生成物，再生成即失；且 `_` 前缀生成文件已被对账扫描面排除。
- 标注用无名空间外的扩展属性（`feat:` 名空间 ext-prop）而不是改 schema 主干——标注机制本身不侵入平台契约。
- 粒度两级：实体级（biz 根，覆盖生成 CRUD）与动作级（mutation/query 节点，手维护动作）；一个节点可多 ID（csv），因为一个动作可同时实现多个特性。
- 锚点是"声明性存在"而非"语义正确性"：标注保证"该动作属于该特性"的归属关系；语义正确性由人工评审 + AI 注解（ANN 登记面）补足。

### 4.2 纯 Java（或以 Java 为主的）系统：需要注解吗？

**需要，但注解是三选一策略之一，选择依据是"代码是否生成的源头在哪"。**

| 策略 | 机制 | 优点 | 缺点 | 适用 |
|---|---|---|---|---|
| A. 源内注解 | `@FeatureId("SAL-ORDER-002")`（或平台等价 DSL 属性）标注在 service 类/方法 | 归属 colocated、重构随行、IDE 可导航、编译期存在性可查 | 侵入代码；粒度易失控（方法级标注会爆炸）；多特性需数组 | 代码为人手写、无模型层 |
| B. 外部映射登记表 | `docs/annotations/`（或 registries）里维护 `featId → {file, symbol}` 锚点 | 零代码侵入；标注面/校验面/登记面统一（同 ANN 模式） | 与代码物理分离 → 漂移风险最高，必须配存在性校验（文件/符号不存在即 FAIL）+ 指纹（fingerprint）检测陈旧 | 代码不可改（二进制/外部依赖）、或标注面需要 AI 生成+人审流程 |
| C. 约定推导 | 命名/包路径约定推导（`SalOrderService` → `SAL-ORDER-*`） | 零维护 | 歧义大、覆盖不全，只能做兜底提示 | 永远只做辅助信号，不作为证据 |

推荐决策树：**有模型/DSL 层 → 标模型层（ERP 现状，A 的平台特化）；纯手写 Java → A（类/方法级，禁止行级）；代码不可标注 → B（带存在性校验+指纹）**。C 只做交叉提示。无论哪种，**证据进对账前都必须过校验器**（ERP `check-feat-annotations.mjs` 模式）。

注解设计要点（策略 A 的规范清单）：

1. **保留策略** `CLASS`（或 RUNTIME 如需运行时查询）；不要 SOURCE——构建期扫描器读不到源码外的 class。
2. **定义一次**：`@interface FeatureId { String[] value(); }`（复用型元注解 `@Repeatable` 视需要）；不放业务语义，只放 ID——语义在登记表。
3. **粒度封顶**：类级（实体/服务归属）+ 显式方法级（关键动作）；禁止字段/行级。与 ERP biz 根/action 两级同构。
4. **多特性**：`String[]` 而非单值（一个动作实现多特性，ERP csv 同型）。
5. **未登记 ID 编译失败**：注解处理器（annotation processor）或 ArchUnit 类单测扫描全部 `@FeatureId`，任何一个 ID 不在登记表 → FAIL。这是"注解 ↔ 登记表"闭环的最低保障。
6. **孤儿检查**：反向亦然——登记表中 `status ∈ proposed|accepted` 的特性无任何锚点 → 进缺口清单（ERP coverage `none` 类语义），不静默。

### 4.3 如何自动生成：生成索引，不生成标注

**原则：机器生成"派生索引/报告"，人（或 AI+人审）产生"归属判断"。归属是语义判断，不该被生成器发明。**

- **可自动生成**（`docs/generated/`，只读可重建）：
  - feat→代码位索引（扫描注解/DSL 属性 → `{featId, file, symbol, kind}`）——ERP 由 `check-feat-annotations` 扫描承担同等职能，可升级为显式生成物；
  - feat→TC 索引（ERP `gen-test-index.mjs` 已是典范：测试源头注册 TC/feat → 生成 `test-index.json`，`_generated` 标记 + 校验门禁）；
  - 覆盖对账投影（ERP `feature-coverage.json`；KMS 侧即 WI2 对账行/治理报告）；
  - 全局登记表索引（§3 第 5 点）。
- **不可自动生成**：特性 ID 的分配与语义（`id-namespaces` 单一写入者）、owner-doc、验收句、status 生命周期、"此动作属于此特性"的初次归属判断。AI 可以**起草**归属（ERP 的 ANN 面就是 AI 起草 + 人审状态机的先例），但登记面 schema 必须携带 `provenance + review.status`，未人审不得作为对账证据。
- **闭环三闸**（缺一即漂移）：① 存在性闸（锚点指向的 file/symbol 不存在 → FAIL）；② 新鲜度闸（锚点目标的指纹/内容哈希与上次对账不一致 → stale 标记，KMS `code-anchor.ts` 已有 fingerprintState 语义可复用）；③ 义务闸（proposed/accepted 特性双缺证据 → 缺口清单，deprecated 豁免——ERP §2 语义）。

## 5. 举一反三：可复用的登记表规范设计清单

把 ERP/KMS 实践抽象成与领域无关的规范，可复用于任何"证据登记"场景（特性、测试、AI 注解、决策、问题、接口清单……）：

1. **一个 kind 一份 schema id**（`<kind>/vN`），升级 = 新版本 + 迁移说明，永不原地改语义（ERP registry-schema §2）。
2. **信封三保留键**（schema/tombstones/aliases）：身份永久、退出留墓碑、legacy 别名可解析——任何 ID 承载的登记表都该回答这三个问题。
3. **单一写入者 + 校验器先行**：每类登记表有唯一的分配器/工具与一个先于消费的校验器；"人工编辑须过校验器"写进文件头。
4. **切分轴 = 模块/域**；契约全域唯一；跨文件唯一性由全局校验器兜底；聚合面只能是派生物。
5. **三侧对账**：登记（要什么）/ 实现（做了什么）/ 验证（验了什么）三侧分离登记、集合运算对账，四级结论（full/impl-only/test-only/none）+ 缺口清单；对账只做集合运算，不复刻前序校验器。
6. **标注在生成源头层**；生成物上禁止标注；标注机制不侵入平台 schema（扩展属性/元注解）。
7. **派生面与权威面物理分家**：`docs/registries|annotations`（权威，人工/AI+人审）vs `docs/generated`（派生，机器，只读）vs `docs/testing` 类目录（时效性记录）。
8. **跨仓消费走适配器，SSOT 不复制**（KMS feature-registry 模式：authority 前缀 + 外部 root 注入 + 对象进本仓对象库）。
9. **对账结论有唯一权威面**：新旧口径并行时必须声明替代关系与退役触发器（WI6 §4 / WI8 §8.1 模式），不允许双报告面静默并存。
10. **诚实缺口**：对账的产出包括"没做到的"——none/缺口清单是一等公民，不降口径求绿。

## 6. 对两仓的具体建议（按性价比排序）

1. **ERP：派生物迁移评估**（中成本/中收益）：`test-index.json`、`feature-coverage.json` 迁 `docs/generated/`，`docs/testing/` 回归纯时效性笔记目录。迁移即全消费方路径更替（`check:traceability` 链），建议绑定一次该链重组时顺带做，不单独立项。
2. **ERP：登记表位置保持现状但显式声明**（零成本）：在 `docs/requirements/features/README.md` 顶部加一行放置裁定（"按模板字面应在 docs/registries/，因登记表兼为需求基线而留在 requirements，属已注册偏差"）——把"显式偏差"从口口相传变成文本。若未来某次大重组，可顺手迁 `docs/registries/features/`。
3. **ERP：全局登记索引生成物**（低成本/中收益）：`gen-feature-index.mjs` 产出 `docs/generated/feature-index.json`（id→module→file→status→owner-doc），服务跨仓消费方与检索面；各校验器继续直读 yaml（校验器必须读源头，不读派生）。
4. **KMS：实现链接面落地时的锚点策略**（前置设计，路线图已登记 implemented 全量 false 为缺口）：接入 ERP 实现证据时优先吸收 xbiz `feat:featId` 为 KMS 资源路径/code-symbol 锚点（`code-anchor.ts` 已有 fingerprintState 陈旧语义），策略即本文 §4.1 的"标注在源头层"——不要再发明第二套 Java 注解面。
5. **两仓通用**：任何新登记需求（如接口清单、决策登记）直接按 §5 清单起步，位置按模板 `docs/registries/`，避免再积累历史偏差。

## 7. 结论

- **合规性**：两仓实质符合 AGE 约定——schema、校验器、单一写入者、生成物标记、目录注册、平行台账禁令全部落地；存在两处已缓解的放置偏差（特性登记表在 requirements 而非 registries；派生物在 testing 而非 generated），属历史路径兼容而非漂移，建议以文本声明或低成本迁移收口。
- **规模**：分模块文件是正确形态，ERP 已实践；规范补全点 = 全局校验器（已有）+ 生成式全局索引（建议补）+ 域分组（规模触发再做）。单一文件与"聚合大文件"都是反模式。
- **代码关联**：标注必须落在人工维护的生成源头层——ERP 标 xbiz 模型（禁 Java 生成物）是这一原则的平台特化；纯 Java 系统用类/方法级注解（CLASS retention、String[] 多特性、未登记 ID 编译失败）或带存在性校验的外部锚点表；自动生成只做派生索引与报告，归属判断由人（或 AI 起草+人审）产生，闭环靠存在性/新鲜度/义务三闸。
