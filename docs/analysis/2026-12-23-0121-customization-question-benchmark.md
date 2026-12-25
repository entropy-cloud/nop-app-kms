# 定制问答基准（erp customization questions）

> 机器可读副本：`docs/analysis/2026-12-23-0121-customization-question-benchmark.json`（`analysis-benchmark-v1`）
> 格式权威：`docs/architecture/analysis-benchmark.md`；定制点知识库：`analyzed/erp-customization-registry/registry.json`（C2-WI7）

本记录定义“定制问答”的五类问题与负例，并为每题钉死证据面、答案形态、只读 replay 与 expect token。基准面向 `nop-app-erp` 的定制性分析，所有 replay 都从仓库根执行，只读 `analyzed/` 下已生成的 JSON 数据面。

## 证据面代号

| 代号 | 数据面 | 工件路径 | 主要字段 |
| --- | --- | --- | --- |
| `C` | config 面 | `analyzed/erp-config/config-keys.json` | `keys[].{key,declarations,consumers,applicationDefaults}`、`candidates` |
| `S` | assembly 面 | `analyzed/erp-assembly/indexes.json`、`beans.json`、`xlib.json`、`tasks.json`、`actions.json` | `entityToBeans`、`actionToBeans`、`entityGeneration`、`files[].beans` |
| `K` | 定制点 registry | `analyzed/erp-customization-registry/registry.json` | `entries[].{requirementCategory,recommendedPoint,alternatives,upgradeImpact,epistemic}`、`totals` |
| `M` | model 面 | `analyzed/erp-model/indexes.json` | `entityToModule`、`metaFieldNames`、`viewFieldNames`、`entityArtifacts` |
| `O` | orm 面 | `analyzed/erp-orm/indexes.json` | `entityToModule`、`fieldNames`、`relations`、`dictToFields` |
| `F` | 状态机证明报告 | `analyzed/erp-orm/check-reports/state-machine-proofs.json` | `summary.{total,pass,fail,na,vacuous}`、`models[].checks[]` |
| `X` | 模型一致性报告 | `analyzed/erp-model/consistency-report.json` | `coverage`、`checkCounts`、`findings` |

`analyzed/` 是 gitignored 的本机数据面；缺失时对应 replay 直接报错（诚实失败），不得伪造 expect。K 面只读 registry JSON，不读多会话共享、计数不稳定的 `knowledge-objects.sqlite`。

## 五类问题的判定口径

| 类别 | 判定问题 | 基准前缀 |
| --- | --- | --- |
| 需求归类 | 给定一条自然语言需求，它落在哪个定制面（配置 / 模型 / Delta / 保留层 / 组装 / EAV / 验证），首选手段与备选是什么？ | `[需求归类]` |
| 定制点定位 | 该定制点的声明/装配/工件入口在哪里（config key 声明、bean、BizModel、delta 文件）？ | `[定制点定位]` |
| 定制步骤 | 按推荐手段执行时，先改哪层、要补哪些工件、顺序是什么？ | `[定制步骤]` |
| 升级影响 | 基线升级后该定制是否保留、哪层会被刷新、impact level 与依据是什么？ | `[升级影响]` |
| 完备性证明引用 | 某个“完备/正确”主张能引用哪份机器检查报告、覆盖多少、失败多少？ | `[完备性证明引用]` |
| 负例 | “配置能不能吸收这个需求？”当 registry 不推荐 config 且无 config 备选时，必须转开发。 | `[负例]` |

## 深度规则

- 每题必须通过 **>= 2 个 artifact 的 join** 才能回答业务问题；单个 artifact 的查表或**纯计数查询不算**深度问题。
- `Joins:` 逐题列出实际读取的 artifact（至少两条，代号与 benchmark 的 `evidence` 对应）；replay 命令文本必须真实包含这些 artifact 路径。
- 计数必须给分母或复算命令：expect token 同时钉住计数与关键取值（如 `config-capable=0` 与 `NO-CONFIG-PATH`）。

## 答案形态与验收规则

- 答案必须是可追溯的结构化答案（表格或字段清单），不能只有散文。
- 每条结论引用**仓库相对文件路径**与 **replay token**；token 必须来自该题 replay 的实际 stdout。
- 验收以 replay 为准：`exit=0` 且所有 `expect` token 出现在 stdout；`--record` 的逐题记录（`ok`/`exit`/`expect[].found`/完整 stdout/stderr）是机械证据。
- AI 答案记录（`docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md`）逐题给出 `Joins` / `Tool` / `Answer` / `Evidence`，负例题另给 `Verdict: config cannot absorb it → <means>`，`<means>` 必须等于 replay 输出的 `means=`。
- 负例的 `config-key-hits` 是 **config key 名字模式启发式**（不是配置语义证明）；否定结论由 registry 的推荐手段与备选共同支撑，名字扫描只是补充。

## 逐题定义

### Q1 [需求归类] 信用超额只提醒不拦截

需求：客户要求“信用超额只提醒不拦截”。这落在 config 面；registry 的推荐手段为 config，config 面现有 9 个 credit 相关 key。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[requirementCategory])
- `C=analyzed/erp-config/config-keys.json` (keys[key])

### Q2 [需求归类] 按客户改多步骤审核流

需求：客户要求“按客户改一个多步骤审核流”。registry 推荐 Delta（备选 Delta、保留层）；assembly 面有 28 个 delta bean 文件 / 29 个 delta bean，但 task.xml 业务编排条目为 0，说明首选手段是 Delta 而 task.xml 编排尚未启用。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[recommendedPoint,alternatives])
- `S=analyzed/erp-assembly/beans.json` (files[].beans[file=_delta])；同题也读 `analyzed/erp-assembly/tasks.json` (entries)

### Q3 [需求归类] 只展示不入库的计算字段

需求：客户要求“加一个只展示不入库的计算字段”。registry 归到 BizLoader；以 ErpFinVoucher 为例，model/orm 索引显示 31 个 meta 字段、27 个 view 字段、23 个 ORM 字段，其中 5 个是 view-only（展示但未持久化），与 BizLoader 的派生显示面一致。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[recommendedPoint])
- `M=analyzed/erp-model/indexes.json` (metaFieldNames, viewFieldNames)
- `O=analyzed/erp-orm/indexes.json` (fieldNames)

### Q4 [定制点定位] 负库存开关

`erp-inv.allow-negative-stock` 由 `ErpInvConstants.java:16` 声明，有 12 个消费方；registry 对“允许/禁止负库存”推荐 config 手段（epistemic=measured）。

Joins:
- `C=analyzed/erp-config/config-keys.json` (keys[declarations,consumers])
- `K=analyzed/erp-customization-registry/registry.json` (entries[requirementCategory])

### Q5 [定制点定位] Delta 定制点

registry 有 16 条推荐手段为 delta 的条目；assembly 面有 28 个 delta bean 文件、29 个 delta bean 声明，首个文件为 `app-service.beans.xml`。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[recommendedPoint.means])
- `S=analyzed/erp-assembly/beans.json` (files[file=_delta].beans)

### Q6 [定制点定位] ErpFinVoucher 的 BizModel 装配点

assembly 索引给 ErpFinVoucher 关联 4 个 bean，其中只有 1 个 measured（`biz_ErpFinVoucher`，biz-obj-name 匹配）；BizModel 类为 `app.erp.fin.service.entity.ErpFinVoucherBizModel`；model 面记录的 biz 工件根目录为 `module-finance/`。

Joins:
- `S=analyzed/erp-assembly/indexes.json` (entityToBeans)
- `M=analyzed/erp-model/indexes.json` (entityArtifacts)

### Q7 [定制步骤] 改字段属性（必填/标签）

需求：把 `totalDebit` 改成必填并换标签。registry 推荐 model-first（备选 Delta）；model 面该字段被 2 个实体在 xmeta 声明、2 个实体在 view 声明。步骤顺序：先改源模型/xmeta（或保留层 view），需要覆盖时再走 Delta。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[recommendedPoint,alternatives])
- `M=analyzed/erp-model/indexes.json` (metaFieldNames, viewFieldNames)

### Q8 [定制步骤] 新增领域独有业务表

需求：新增一张领域独有的业务表。registry 推荐 eav-dyn（备选 unmapped）；consistency-report 显示 481 个 ORM 实体、368 个完整三件套、113 个 meta-less ORM 实体，因此新增表必须同时补 ORM 实体与 xmeta/xbiz/view 三件套，并纳入一致性检查。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[recommendedPoint,alternatives])
- `X=analyzed/erp-model/consistency-report.json` (coverage)

### Q9 [升级影响] Delta 自动合并

registry 的“Delta 自动合并”升级路径 impact=medium、basis=inferred；assembly 面当前有 28 个 delta bean 文件 / 29 个 delta bean 声明要经受升级再合并。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[upgradeImpact])
- `S=analyzed/erp-assembly/beans.json` (files[file=_delta].beans)

### Q10 [升级影响] 改源模型 + codegen

registry 对 model-first 路径给出 impact=high；assembly 的 entityGeneration 显示 368/368 实体都是 `gen-extends-standard`，即整个实体层都是生成物，升级 codegen 会刷新全部生成层。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[upgradeImpact])
- `S=analyzed/erp-assembly/indexes.json` (entityGeneration)

### Q11 [完备性证明引用] 状态机证明与模型一致性

fsm 证明报告覆盖 107 个状态机、64 个 FAIL；模型一致性报告 MC-01..09 的检查项累计 4064、error 级 finding 为 38（全部来自 MC-06 的 ORM↔FSM 值域交叉）。可引用“状态机已逐模型证明并固化 FAIL 基线”，不可引用“全部状态机通过”；在 38 条 error 未逐条裁定前也不可引用“模型一致性无 error 级结论”。聚合值随检查器族变化，重基线规则见 `docs/architecture/analysis-benchmark.md`。

重基线裁定（2026-12-23）：WI9/WI10 合法地加入 MC-06..09，聚合值因此从 3920/0 变为 4064/38，本次按实测值更新基准与两份配套记录；备选“把 Q11 scope 到 MC-01..05”被拒，因为那会让题目不再反映当前报告、掩盖新增检查。

Joins:
- `F=analyzed/erp-orm/check-reports/state-machine-proofs.json` (summary)
- `X=analyzed/erp-model/consistency-report.json` (checkCounts)

### Q12 [完备性证明引用] 模型一致性验证项

registry 的“模型一致性”验证项归到 verification 手段，来源为 `verification-checklist.md`；consistency-report 的覆盖数为 368 bizObj 实体、368 完整三件套、481 ORM 实体、113 meta-less ORM 实体，可以支撑“三件套全覆盖、ORM 多出的 113 个实体需单独说明”的引用。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[source,recommendedPoint])
- `X=analyzed/erp-model/consistency-report.json` (coverage)

### Q13 [负例] 给所有客户加一个持久化字段

registry 中“加持久化字段（所有客户都要）”的 2 条记录都推荐 model-first，无 config 备选；config key 名字扫描 0 命中。配置不能吸收，必须转开发（`means=model-first`）。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[recommendedPoint,alternatives])
- `C=analyzed/erp-config/config-keys.json` (keys[key])

### Q14 [负例] 替换实体状态迁移矩阵

registry 中“状态迁移矩阵”类需求的 2 条记录都推荐 Delta，无 config 备选；config key 名字扫描 0 命中。配置不能吸收，必须转开发（`means=delta`）。

Joins:
- `K=analyzed/erp-customization-registry/registry.json` (entries[recommendedPoint,alternatives])
- `C=analyzed/erp-config/config-keys.json` (keys[key])

## 复算

```bash
node tools/benchmark-check.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json
node tools/benchmark-verify.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --record _tmp/customization-benchmark-replay.json
```
