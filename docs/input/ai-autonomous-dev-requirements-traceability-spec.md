# AI 全自动开发需求追溯规范

本规范与具体编程语言无关，约定的是**语义**：标什么、标在哪、怎样关联、怎样校验、谁能改什么。各语言的具体写法放在适配表中。

本规范覆盖需求追溯及围绕追溯展开的 AI 开发流程。安全、权限、审计、部署另行规定，但本规范明确标注了与这些领域的接口点。

---

## 1. 目标与原则

### 1.1 目标

| 目标 | 说明 |
|---|---|
| **精确上下文** | AI 按编号直接拿到需求、相关代码和测试，不靠全仓搜索猜测 |
| **可计算的完成度** | 一个需求是否已实现，由测试结果自动算出，不靠人工填写 |
| **影响分析** | 代码变更后能反查受影响的需求和需要回归的测试 |
| **可演进** | 需求变更或废弃时，能沿追溯链找到需要修改的代码和测试 |
| **防绕过** | 关键门禁不能被 AI 自闭环，AC 变更必须有人审 |

### 1.2 原则

1. **单一来源**：需求内容只写在台账里；映射关系只写在代码和测试旁边；索引全部由工具生成，不手工维护。
2. **代码对应特性，测试对应验收标准**。代码有标注只说明写了相关代码；测试通过才说明需求被满足。
3. **状态靠计算，不靠填写**。台账只记录需求本身的生命周期，实现进度由工具算出。
4. **按需查询，不全量加载**。AI 通过查询工具获取追溯信息。
5. **约定语义，不约定语法**。各语言选最自然的写法，提取器输出统一中间格式。
6. **标注为主，调用图为辅**。入口、消费者、定时任务必须标注；调用图只用于推导下游和影响分析，不能替代标注。
7. **AI 不能自己确认自己的需求变更**。AC 内容变更、`verified.lock` 更新、`baseline` 变更必须人审。

---

## 2. 概念模型

```
领域 Domain                         TRADE
 └─ 模块 Module                     ORDER
     └─ 特性 Feature                F-TRADE-ORDER-012     订单取消
         ├─ 验收标准 AC             AC-ORDER-012-01       未支付订单可直接取消
         ├─ 验收标准 AC             AC-ORDER-012-02       已支付订单取消触发退款
         └─ 待澄清问题 Question     Q-ORDER-012-01        部分发货能否取消？

代码符号  ──@trace-feature 标注──▶  特性       多对多
测试      ──测试名/标签──────────▶  验收标准   多对多，通常一对一
提交/PR   ──标题前缀────────────▶  特性
```

---

## 3. 编号规范

### 3.1 格式

| 类型 | 格式 | 示例 |
|---|---|---|
| 特性 | `F-<领域>-<模块>-<3位序号>` | `F-TRADE-ORDER-012` |
| 验收标准 | `AC-<领域>-<模块>-<3位序号>-<2位序号>` | `AC-TRADE-ORDER-012-02` |
| 待澄清问题 | `Q-<领域>-<模块>-<3位序号>-<2位序号>` | `Q-TRADE-ORDER-012-01` |

```text
特性      ^F-[A-Z][A-Z0-9]*-[A-Z][A-Z0-9]*-\d{3}$
验收标准  ^AC-[A-Z][A-Z0-9]*-[A-Z][A-Z0-9]*-\d{3}-\d{2}$
问题      ^Q-[A-Z][A-Z0-9]*-[A-Z][A-Z0-9]*-\d{3}-\d{2}$
```

**AC 编号独立于特性编号**：AC 编号中的模块序号是分配时的位置，不是永久归属。AC 迁移到其他特性时**不强制重编号**，台账中用 `feature_id` 表达归属，迁移记录 `moved_from`。这样测试名、提交历史、报告不会断裂。

### 3.2 规则

- 领域和模块代码必须先在 `requirements/registry.yaml` 登记再使用。
- **编号是身份，不是位置**。特性一经编号，不因内容变化或模块调整而改变。
- **编号永不复用**。废弃标记 `deprecated`，不删除。
- 一个模块特性超过 999 个，说明模块过大，应拆分。
- `depends_on` 必须无环，工具做循环检测。

### 3.3 分配

编号统一由工具分配，AI 和人都不手工编写：

```bash
trace new feature TRADE ORDER
trace new ac F-TRADE-ORDER-012
trace new question F-TRADE-ORDER-012
```

多分支并行推荐**需求先行**：台账变更作为独立小 PR 先合入主干，编号在主干确定，实现分支再引用。并行分支真的撞号时用 `trace renumber` 机械重编号；编号只出现在台账、标注、测试名和提交里，重编号可完全自动化。

---

## 4. 需求台账

### 4.1 目录结构

```
requirements/
  registry.yaml
  trade/
    order.yaml
    payment.yaml
  user/
    account.yaml
trace/
  trace.config.yaml
  verified.lock
  baseline.txt
```

### 4.2 文件结构

```yaml
# requirements/trade/order.yaml
domain: TRADE
module: ORDER
title: 订单管理

features:
  - id: F-TRADE-ORDER-012
    title: 订单取消
    description: |
      用户可以在订单发货前取消订单。已支付订单取消后原路退款。
    lifecycle: approved            # proposed / approved / deprecated
    priority: P1
    owner: team-trade-order        # 团队/角色，不是个人
    backup_owner: team-trade-platform
    epic: 售后体验优化
    depends_on: [F-TRADE-REFUND-003]

    acceptance:
      - id: AC-TRADE-ORDER-012-01
        feature_id: F-TRADE-ORDER-012
        type: functional           # functional / performance / security / availability / compliance
        verification: automated    # automated / manual
        given: 订单状态为"待支付"
        when: 用户发起取消
        then: 订单状态变为"已取消"，锁定的库存被释放

      - id: AC-TRADE-ORDER-012-02
        feature_id: F-TRADE-ORDER-012
        type: functional
        verification: automated
        given: 订单状态为"已支付、未发货"
        when: 用户发起取消
        then: 订单状态变为"已取消"，并创建一笔原路退款单

      - id: AC-TRADE-ORDER-012-03
        feature_id: F-TRADE-ORDER-012
        type: functional
        verification: automated
        given: 订单状态为"已发货"
        when: 用户发起取消
        then: 取消被拒绝，返回错误码 ORDER_ALREADY_SHIPPED

    open_questions:
      - id: Q-TRADE-ORDER-012-01
        question: 部分发货的订单能否取消未发货部分？
        assumption: 暂按"已发货"处理，整单不可取消
        blocking: false
        status: open
```

### 4.3 非功能 AC 的写法

`type` 不是 `functional` 时，不强制 Given/When/Then，改用可度量字段：

```yaml
- id: AC-TRADE-ORDER-012-04
  feature_id: F-TRADE-ORDER-012
  type: performance
  verification: automated
  metric: p99_latency_ms
  threshold: 200
  method: benchmark

- id: AC-TRADE-ORDER-012-05
  feature_id: F-TRADE-ORDER-012
  type: security
  verification: automated
  given: 用户 A 尝试取消用户 B 的订单
  when: 调用取消接口
  then: 返回 403，订单状态不变

- id: AC-TRADE-ORDER-012-06
  feature_id: F-TRADE-ORDER-012
  type: compliance
  verification: manual
  requirement: 取消操作审计日志保留 180 天
  evidence_required: 审计配置截图 + 审批人
```

### 4.4 手动验证 AC

`verification: manual` 的 AC 不进入自动化测试门禁，但必须有验证证据：

- `trace confirm <AC> --evidence <路径或链接> --by <人>`。
- 无证据的 manual AC 状态为"未验证"，特性不能算"已实现"。

### 4.5 字段维护方

| 字段 | 维护方 | 说明 |
|---|---|---|
| `id` | 工具分配 | 永久不变 |
| `lifecycle` | 人 | 需求生命周期，废弃可加 `superseded_by` |
| `owner` / `backup_owner` | 人 | 团队或角色 |
| `depends_on` | 人或 AI 提议，人确认 | 用于规划和影响分析 |
| `acceptance` | 人或 AI 提议，**人确认** | 见第 8 节门禁 |
| `open_questions` | AI 记录，人解决 | 见 9.5 |
| 实现状态 | 不写台账 | 工具计算 |
| 变更历史 | 不写台账 | git 历史 + 内容哈希 |

### 4.6 台账变更权限

- **`lifecycle: proposed → approved`**：必须人审。
- **AC 新增、修改、删除**：AI 可提议，必须人审合入。
- **AC 变更合并后**：对应特性进入"待复核"，`verified.lock` 不自动更新。
- **`trace confirm`**：只能由人在 PR 批准后执行，或 CI 在人工批准后自动执行。AI 不得执行。
- **`baseline.txt` 变更**：只允许删除条目，新增条目由 CI 直接拒绝。

---

## 5. 代码标注

### 5.1 标注范围

| 必须标注 | 不标注 |
|---|---|
| 对外入口：HTTP/RPC 处理函数、命令行命令、消息消费者、定时任务 | 工具函数、通用组件 |
| 领域类型：承载业务规则的实体、聚合、值对象 | 基础设施适配：数据库、缓存、外部客户端 |
| 领域逻辑的公开函数和方法 | 序列化结构、DTO、生成代码 |
| 事件发布者和消息消费者 | 私有实现 |

**标注是主，调用图为辅。** 未标注下游与特性的关系通过调用图推导，但动态调用、反射、事件驱动、消息队列、配置驱动会让调用图漏边。因此：

- 入口、消费者、定时任务**必须标注**，不能依赖调用图。
- 事件/消息的发布订阅关系单独建模，不靠静态调用图。
- 影响分析结果标注"可能不完整"，不能作为唯一回归依据。

### 5.2 标注语法

**默认写法：文档注释中加 `@trace-feature` 标签。**

```
@trace-feature <特性编号>[, <特性编号>...]
```

用 `@trace-feature` 而非 `@feature`，避免与已有注解或标签冲突。

| 语言 | 写法 |
|---|---|
| Java/Kotlin | Javadoc/KDoc `@trace-feature ...`；或自定义注解 `@TraceFeature("...")` |
| C# | XML 文档 `<trace-feature>...</trace-feature>`；或 `[TraceFeature("...")]` |
| TypeScript/JavaScript | JSDoc `@trace-feature ...` |
| Python | docstring `@trace-feature ...` |
| Go | 函数上方注释 `// @trace-feature ...` |
| Rust/Swift/MoonBit | `///` 文档注释 `@trace-feature ...` |

同一项目内统一一种写法；支持注解的语言可改用注解，提取器同时识别两种。

### 5.3 作用域规则

- 类型级标注作用于该类型所有公开成员。
- 成员级标注与类型级**合并**，不覆盖。
- 包级/模块级"负责哪些特性"只用于导航，不参与精确映射；代码目录与台账模块的对应在 `trace.config.yaml` 配置。

### 5.4 写法要求

- 标签写在紧挨符号的文档注释里，一个标签一行。
- 一个符号关联特性超过 3 个，通常说明职责过多，应考虑拆分。
- 允许跨模块标注，索引识别为跨模块关联。
- 提取器只扫描文档注释块，排除字符串、测试 fixture 和生成代码，避免误判。

---

## 6. 测试映射

### 6.1 规则

- 每条 `automated` AC 至少对应一个测试。
- 测试名以 AC 编号开头：`<AC编号>: <描述>`。
- 框架测试名不能含连字符时，改用标签或 marker。
- AC 测试**优先通过公开接口验证**；验证内部实现细节的单元测试不挂 AC。
- 参数化测试一个方法对应多个 AC 时，提取规则解析参数化显示名；解析不了就拆测试或加标签，不允许模糊匹配。

### 6.2 各框架写法

| 框架 | 写法 |
|---|---|
| JUnit 5 | `@DisplayName("AC-TRADE-ORDER-012-02: ...")` + 报告插件输出 display name |
| pytest | `@pytest.mark.ac("AC-TRADE-ORDER-012-02")` + 报告插件写入 marker |
| Jest/Vitest | `test("AC-TRADE-ORDER-012-02: ...", ...)` |
| Go | `t.Run("AC-TRADE-ORDER-012-02 ...", ...)` |
| 字符串测试名语言 | `test "AC-TRADE-ORDER-012-02: ..." { ... }` |

### 6.3 测试报告要求

测试运行必须输出机器可读报告（JUnit XML 或 JSON），且**报告必须包含 AC 编号字段**。这是硬性工程要求：

- JUnit 需确认报告包含 display name 或自定义字段；否则配置插件。
- pytest 需插件把 marker 写入报告。
- 报告路径在 `trace.config.yaml` 配置。
- CI 解析报告时，AC 编号缺失的测试视为"未关联"，不参与 AC 通过计算，并告警。

### 6.4 Flaky 测试

- 允许隔离（quarantine）flaky 测试，标记后不计入 AC 通过状态。
- 隔离必须有**到期时间和责任人**，到期未修复转错误级。
- 重试策略明确且有限，不能无限重试掩盖问题。

---

## 7. 追溯索引与状态计算

### 7.1 生成流程

```
台账 YAML ─────────┐
代码标注 ──提取器──┤
测试名称 ──提取器──┼──▶ 合并 ──▶ trace-index（SQLite）──▶ 查询工具/报告/PR 摘要
测试报告 ──────────┤
调用图（可选）─────┤
git 历史 ──────────┘
```

- 提取器按语言实现；起步可用正则，长期基于语法树或语言服务。
- 索引是构建产物，不入库，可随时重建；日常增量提取，每天全量重建。
- 跨语言符号 ID 统一定义为 `repo://path#symbol`，各语言提取器按规范化规则输出，保证合并索引时符号对得上。

### 7.2 统一中间格式

```json
{
  "language": "go",
  "symbols": [
    {
      "symbolId": "repo://services/trade/order/service.go#(*OrderService).Cancel",
      "kind": "method",
      "file": "services/trade/order/service.go",
      "line": 42,
      "features": ["F-TRADE-ORDER-012", "F-TRADE-REFUND-003"],
      "inherited_from": null
    }
  ],
  "tests": [
    {
      "name": "AC-TRADE-ORDER-012-02 已支付订单取消触发退款",
      "file": "services/trade/order/cancel_test.go",
      "line": 88,
      "acs": ["AC-TRADE-ORDER-012-02"]
    }
  ],
  "calls": [
    {
      "from": "repo://services/trade/order/service.go#(*OrderService).Cancel",
      "to": "repo://services/trade/refund/service.go#Create"
    }
  ]
}
```

### 7.3 特性状态（计算得出）

| 状态 | 条件 |
|---|---|
| 未开始 | 没有代码标注，也没有 AC 测试 |
| 进行中 | 有代码标注或部分 AC 有测试，但未全部通过 |
| 阻塞 | 存在 `blocking: true` 且未解决的待澄清问题 |
| 已实现 | 每条 `automated` AC 至少一个测试且全部通过；`manual` AC 有验证证据；无阻塞问题 |
| 待复核 | 曾经已实现，但有 AC 内容在上次确认后变化 |
| 已废弃 | `lifecycle: deprecated` |

### 7.4 AC 复核快照

`trace/verified.lock` 记录每条 AC 最近确认时的**语义哈希**：

- 只哈希语义字段（`type`、`verification`、`given/when/then`、`metric/threshold/method` 等），规范化排序，不哈希 YAML 格式、换行、注释。
- AC 内容变化 → 哈希与快照不一致 → 特性"待复核"。
- 更新测试并通过后，**由人**执行 `trace confirm <AC>` 刷新快照。
- **AI 不得执行 `trace confirm`**；CI 仅在人工批准 PR 后自动执行。

---

## 8. 一致性校验与门禁

### 8.1 错误级（不通过不能合入）

| 编号 | 检查内容 |
|---|---|
| E1 | 编号格式不符合 3.1 |
| E2 | 代码、测试或提交引用的编号在台账不存在 |
| E3 | 引用了已废弃编号（宽限期内可降为告警，到期转错误） |
| E4 | 台账不符合 Schema，或存在重复编号 |
| E5 | AC 的 `feature_id` 与所属特性不一致 |
| E6 | AC 测试失败（flaky 隔离且未到期除外） |
| E7 | 代码或测试引用了 `lifecycle: proposed` 的特性 |
| E8 | `approved` 特性没有任何 AC |
| E9 | 曾标记"已实现"的特性存在无测试的 `automated` AC |
| E10 | `baseline.txt` 新增了条目（只允许删除） |
| E11 | `depends_on` 存在循环 |
| E12 | AC 变更未人审，或 `verified.lock` 被 AI 更新 |
| E13 | `manual` AC 标记已确认但无证据 |

### 8.2 报告级（PR 展示，供审查）

- `approved` 特性没有任何代码标注
- AC 没有对应测试（非 E9 场景）
- 特性处于"待复核"
- 规定路径下存在未标注公开符号
- 提交未关联任何特性
- 跨模块标注数量明显增加
- 测试报告中有 AC 编号缺失的测试
- flaky 隔离测试临近到期

### 8.3 规则配置

```yaml
# trace/trace.config.yaml
ledger: requirements/

annotate:
  tag: "@trace-feature"
  require:
    - "services/*/*/api/**"
    - "services/*/*/domain/**"
    - "services/*/*/jobs/**"
    - "services/*/*/consumers/**"
  exempt:
    - "**/common/**"
    - "**/dto/**"
    - "**/generated/**"

modules:
  "services/trade/order/**":   TRADE-ORDER
  "services/trade/payment/**": TRADE-PAY
  "services/trade/refund/**":  TRADE-REFUND

tests:
  reports:
    - "build/test-results/**/*.xml"
  flaky:
    quarantine_file: "trace/flaky.yaml"
    max_days: 14

baseline:
  file: "trace/baseline.txt"
  allow_add: false
```

---

## 9. AI 开发工作流

### 9.1 新特性开发

```
1. trace show F-TRADE-ORDER-012       读特性、AC、依赖、待澄清问题
2. trace context F-TRADE-ORDER-012    获取相关代码、测试、依赖特性接口
3. 需拆分或补 AC 时用 trace new 分配编号，提交台账变更（人审）
4. 按 AC 先写测试，再写实现
5. 入口和核心符号标注 @trace-feature
6. 格式化 → 构建 → 测试 → trace check
7. 状态"已实现"后提交；AC 确认由人执行
```

### 9.2 需求变更

```
1. 修改台账 AC（新增/修改/删除）—— AI 可提议，人审合入
2. trace stale                    列出待复核 AC 及关联测试
3. 逐条更新测试
4. trace context <特性>           定位实现并修改
5. 测试通过后，由人 trace confirm <AC>
```

### 9.3 特性废弃

```
1. lifecycle: deprecated，填写 superseded_by
2. trace refs F-TRADE-ORDER-007   列出所有引用
3. 删除或迁移代码和测试
4. trace check 确认无引用
```

### 9.4 修改现有代码和修缺陷

```
1. trace who <文件或符号>          查关联特性
2. trace impact --diff main        计算受影响特性和回归测试
3. 修改并运行受影响 AC 测试
4. 缺陷暴露的行为台账未描述时，补 AC 和测试（人审 AC）
```

### 9.5 需求不明确

AI 不在代码留 TODO，而是记录到 `open_questions`：

- 有合理默认：写 `assumption`，按假设继续，`blocking: false`。
- 无合理默认：`blocking: true`，特性"阻塞"，AI 转其他任务。
- 人解决后转正式 AC，标记 `resolved`；结论与假设不同按 9.2 处理。

### 9.6 提交与 PR

- 提交信息以 `[F-编号]` 开头，多特性依次列出。
- PR 描述由 `trace pr-summary` 生成，**必须显式列出 AC 变更、测试变更、`verified.lock` 变更、baseline 变更**，不能藏在摘要里。
- AC 变更和 `verified.lock` 变更的 PR 必须标记 `requires-human-approval`。

### 9.7 完成定义（DoD）

- [ ] 台账有特性和全部 AC，`lifecycle: approved`
- [ ] 入口和核心符号已标注 `@trace-feature`
- [ ] 每条 `automated` AC 至少一个测试且通过
- [ ] `manual` AC 有验证证据
- [ ] 格式化、构建、`trace check` 通过
- [ ] 状态"已实现"，无阻塞问题
- [ ] 提交和 PR 描述含特性编号
- [ ] AC 变更和 `verified.lock` 已人审

---

## 10. 查询工具

索引以命令行和 MCP Server 提供，AI 只通过查询获取追溯信息。

| 工具 | 输入 | 返回 |
|---|---|---|
| `get_feature` | 特性编号 | 描述、AC、依赖、问题、计算状态 |
| `search_features` | 关键词 | 匹配特性列表 |
| `get_context` | 特性编号 | 相关符号（位置+签名+摘要）、AC 测试、依赖接口 |
| `find_features_by_code` | 文件或符号 | 关联特性，含调用图推导 |
| `find_tests_by_ac` | AC 编号 | 测试及最近运行结果 |
| `impact_analysis` | 改动文件或符号 | 受影响特性、回归 AC 测试、**不完整警告** |
| `coverage_report` | 领域或模块 | 状态统计、缺测试 AC、跨模块关联 |
| `list_stale` | 范围 | 待复核 AC |
| `list_questions` | 范围 | 未解决问题 |
| `next_id` | 类型+领域+模块 | 下一个可用编号 |

返回结果精简，只给符号名、位置、摘要；需要时 AI 再读文件。

影响分析算法：

```
改动符号
  → 沿调用图向上找带 @trace-feature 的符号
  → 得到受影响特性
  → 加上 depends_on 的其他特性
  → 得到回归 AC 测试集合
  → 标注"调用图可能漏边，事件/消息关系单独建模"
```

---

## 11. 大型系统扩展

### 11.1 台账分片

- 一模块一文件，单文件控制在 AI 一次可读范围，经验值 50 特性以内；超过拆模块。
- 规划用 `epic` 分组，不单独设编号体系。

### 11.2 代码模块与需求领域对齐

- 代码目录尽量与台账领域、模块一致，大部分追溯关系在模块内部。
- 跨领域特性归属主责领域，其他领域代码可标注，台账用 `depends_on` 表达依赖。
- 特性散落很多模块通常说明模块边界有问题，`coverage_report` 的跨模块统计可帮助发现。

### 11.3 多仓库

| 方式 | 做法 |
|---|---|
| monorepo | 台账和代码同仓，最简单 |
| 多仓库 | 台账独立仓库，代码仓引用；各仓 CI 输出中间格式，汇总中央索引 |

编号带领域前缀，全局唯一，汇总不冲突。

### 11.4 索引存储

- 单仓中等规模：SQLite。
- 多仓或深度调用链：图数据库，"特性—符号—调用—测试"天然是图。

### 11.5 多 Agent 并行

- 按模块划分任务边界，一个 Agent 负责一个模块内的特性。
- 编号统一通过主干或分配服务获取。
- 依赖其他模块时通过 `get_context` 只取公开接口，不读对方实现。

---

## 12. 落地路线

### 12.1 分阶段

| 阶段 | 内容 | 能力 |
|---|---|---|
| **1. 起步** | 编号、台账、标注约定、正则提取、错误级校验、baseline 冻结 | 回答"特性在哪实现" |
| **2. 闭环** | 测试报告关联 AC、状态计算、`verified.lock`、人审 confirm、PR 摘要 | 回答"特性做完没有" |
| **3. 分析** | 语法树提取、调用图、影响分析、MCP 查询、事件关系建模 | 回答"改这里影响什么" |
| **4. 规模化** | 多仓汇总、图数据库、度量看板、flaky 治理 | 全局视图 |

### 12.2 存量项目

- 只对新增和被修改代码执行标注要求。
- `trace baseline` 生成 `baseline.txt`，未标注入口列入；**只减不增**，CI 拒绝新增。
- AI 反向整理台账：按模块读代码和测试 → 归纳特性和 AC 草稿 → 人确认 → AI 补标注、按 AC 重命名测试。这是存量接入成本最低的方式。

### 12.3 度量

看趋势，不设硬阈值：

- 需求覆盖率：已实现 ÷ 已批准
- AC 测试覆盖率：有测试 AC ÷ 总数
- 待复核 AC 数、未解决问题数
- baseline 剩余条目数（应单调递减）
- 特性从批准到实现的周期
- flaky 隔离数量与到期未修复数

---

## 附录 A：AI 规则模板（写入 AGENTS.md 或系统提示）

```markdown
## 需求追溯规则

1. 开始任务前用 trace show / trace context 获取特性、AC 和相关代码，不靠全仓搜索猜测。
2. 编号只能通过 trace new 分配，不使用台账中不存在的编号。
3. 在对外入口、领域类型、核心业务函数、消息消费者、定时任务的文档注释中写 `@trace-feature <编号>`。
   工具函数、基础设施、传输结构不标注。
4. 先按 AC 写测试，再写实现。测试名以 "<AC编号>: " 开头，优先通过公开接口验证。
5. 需求有歧义时在台账 open_questions 记录问题和假设；无合理假设设 blocking: true，转其他任务。
6. 修改代码前用 trace who 查关联特性，修改后用 trace impact 确定回归测试。
7. AC 内容变化后更新对应测试；测试通过后由人执行 trace confirm，AI 不得执行。
8. 修复缺陷时，若暴露行为台账未描述，补 AC 和测试（AC 变更需人审）。
9. 提交前依次运行：格式化 → 构建 → 测试 → trace check。
10. 提交信息以 [F-编号] 开头，PR 描述用 trace pr-summary 生成。
11. 不得修改 baseline.txt 新增条目；不得自行更新 verified.lock；不得把 proposed 特性写进代码。
```

## 附录 B：与人审和安全流程的接口点

| 接口点 | 要求 |
|---|---|
| AC 变更 | 人审 PR，标记 `requires-human-approval` |
| `trace confirm` | 人执行，或 CI 在人工批准后执行 |
| `verified.lock` 变更 | 人审，AI 不得直接提交 |
| `baseline.txt` 变更 | 只允许删除，CI 拒绝新增 |
| `lifecycle: proposed → approved` | 人审 |
| `manual` AC 证据 | 人提供并确认 |
| 生产部署 | 不在本规范范围，另行规定；本规范只要求发布 PR 关联特性编号 |
