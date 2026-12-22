# 定制问答基准答案记录（C2-WI8）

> 对应基准：`docs/analysis/2026-12-23-0121-customization-question-benchmark.json`
> 机械证据：`_tmp/customization-benchmark-replay.json`（`benchmark-replay-v1`，由 `tools/benchmark-verify.mjs --record` 生成）
> 检查器：`node tools/check-answer-record.mjs --answers docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md --replay _tmp/customization-benchmark-replay.json --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json`

本节只回答“证据面覆盖与可追溯性”，不声称答案语义已被评分。每题的 `Tool:` 行引用 replay 的关键 stdout，`Evidence:` 引用仓库相对路径与该题的 expect token。

### Q1 信用超额只提醒不拦截（需求归类）

Joins: K=`analyzed/erp-customization-registry/registry.json`, C=`analyzed/erp-config/config-keys.json`

Tool: `registry-means=config credit-keys=9 sample=erp-ast.maintenance-linked-credit-clearing`

Answer: registry 把该需求归到配置面（means=config）；config 面有 9 个 `/credit/` 命中，其中 8 个是信用检查/额度开关（`erp-fin.credit-check-on-issue`、`erp-sal.credit-check-*` 等），另 1 个是资产维护关联贷记清理。实施时先收口 `erp-sal.credit-check-*` 与 `erp-fin.credit-*`，再确认是否需要模型或 Delta。

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-config/config-keys.json`, `registry-means=config`

### Q2 按客户改多步骤审核流（需求归类）

Joins: K=`analyzed/erp-customization-registry/registry.json`, S=`analyzed/erp-assembly/beans.json`

Tool: `registry-means=delta alts=delta|reserved-layer delta-beans=29 task-entries=0`

Answer: registry 推荐 Delta（备选 Delta、保留层）；assembly 面已有 28 个 delta bean 文件 / 29 个 delta bean 声明，可承载覆盖，但 task.xml 的业务编排条目为 0，说明多步骤编排要先补 task.xml（或改用 Delta bean 覆写），不能假设编排已启用。

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-assembly/beans.json`, `analyzed/erp-assembly/tasks.json`, `registry-means=delta`

### Q3 只展示不入库的计算字段（需求归类）

Joins: K=`analyzed/erp-customization-registry/registry.json`, M=`analyzed/erp-model/indexes.json`, O=`analyzed/erp-orm/indexes.json`

Tool: `registry-means=bizloader meta-fields=31 view-fields=27 orm-fields=23 view-only=5`

Answer: registry 归到 BizLoader；以 ErpFinVoucher 为例，model/orm 索引给出 31 个 meta 字段、27 个 view 字段、23 个 ORM 字段，5 个 view-only 字段（如 `previewBody`、`balanceBadge`、`quickTemplate`）正是展示但不持久化的派生面，与 BizLoader 的职责一致。

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-model/indexes.json`, `analyzed/erp-orm/indexes.json`, `registry-means=bizloader`

### Q4 负库存开关（定制点定位）

Joins: C=`analyzed/erp-config/config-keys.json`, K=`analyzed/erp-customization-registry/registry.json`

Tool: `key=erp-inv.allow-negative-stock decl=ErpInvConstants.java:16 consumers=12 registry-means=config registry-epistemic=measured`

Answer: `erp-inv.allow-negative-stock` 由 `ErpInvConstants.java:16` 声明，有 12 个消费方（含测试）；registry 对“允许/禁止负库存”推荐 config 手段，且该条目 epistemic=measured，可直接按配置面实施。

Evidence: `analyzed/erp-config/config-keys.json`, `analyzed/erp-customization-registry/registry.json`, `key=erp-inv.allow-negative-stock`

### Q5 Delta 定制点（定制点定位）

Joins: K=`analyzed/erp-customization-registry/registry.json`, S=`analyzed/erp-assembly/beans.json`

Tool: `delta-entries=16 delta-bean-files=28 delta-beans=29 first=app-service.beans.xml`

Answer: registry 有 16 条推荐手段为 delta 的条目；assembly 面有 28 个 `_delta` bean 文件、29 个 bean 声明，首个文件是 `app-service.beans.xml`。定位 Delta 定制点时同时看 registry 条目与这些装配文件，避免只引用文档而漏掉实际覆盖点。

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-assembly/beans.json`, `delta-bean-files=28`

### Q6 ErpFinVoucher 的 BizModel 装配点（定制点定位）

Joins: S=`analyzed/erp-assembly/indexes.json`, M=`analyzed/erp-model/indexes.json`

Tool: `beans=4 measured=1 biz-model=app.erp.fin.service.entity.ErpFinVoucherBizModel biz-path=module-finance/`

Answer: assembly 索引给 ErpFinVoucher 关联 4 个 bean，但只有 1 个是 measured（`biz_ErpFinVoucher`，按 biz-obj-name 匹配）；BizModel 类是 `app.erp.fin.service.entity.ErpFinVoucherBizModel`，model 面记录的 biz 工件根目录是 `module-finance/`。其余 3 条是 heuristic，引用时要标注置信度。

Evidence: `analyzed/erp-assembly/indexes.json`, `analyzed/erp-model/indexes.json`, `measured=1`

### Q7 改字段属性：totalDebit 必填/换标签（定制步骤）

Joins: K=`analyzed/erp-customization-registry/registry.json`, M=`analyzed/erp-model/indexes.json`

Tool: `registry-means=model-first alt=delta field=totalDebit meta-entities=2 view-entities=2`

Answer: registry 推荐 model-first（备选 Delta）；`totalDebit` 在 xmeta 与 view 各被 2 个实体声明（ErpFinVoucher、ErpFinBankStatement）。步骤是先改源模型/xmeta（或保留层 view），升级兼容需要时再用 Delta 覆盖，不要直接改生成物。

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-model/indexes.json`, `meta-entities=2`

### Q8 新增领域独有业务表（定制步骤）

Joins: K=`analyzed/erp-customization-registry/registry.json`, X=`analyzed/erp-model/consistency-report.json`

Tool: `registry-means=eav-dyn alt=unmapped orm-entities=481 full-triple=368 meta-less=113`

Answer: registry 推荐 eav-dyn（备选 unmapped，即没有现成定制点）；一致性报告显示 481 个 ORM 实体中只有 368 个有完整三件套，113 个 ORM 实体缺 meta。新增表的步骤是补 ORM 实体 + xmeta/xbiz/view 三件套（或走 nop-dyn 动态实体），再重跑一致性检查，避免制造新的 meta-less 实体。

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-model/consistency-report.json`, `meta-less=113`

### Q9 Delta 自动合并的升级影响（升级影响）

Joins: K=`analyzed/erp-customization-registry/registry.json`, S=`analyzed/erp-assembly/beans.json`

Tool: `impact=medium basis=inferred delta-bean-files=28 delta-beans=29`

Answer: registry 的“Delta 自动合并”升级路径给 impact=medium、basis=inferred（机制可推断但业务级未实证）；assembly 面当前 28 个 delta bean 文件 / 29 个声明要经受升级再合并。升级前应对这些 Delta 做一次再合并验证，而不是假设自动合并万无一失。

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-assembly/beans.json`, `impact=medium`

### Q10 改源模型 + codegen 的升级影响（升级影响）

Joins: K=`analyzed/erp-customization-registry/registry.json`, S=`analyzed/erp-assembly/indexes.json`

Tool: `impact=high gen-extends-standard=368 total-entities=368`

Answer: registry 对 model-first 路径给 impact=high；assembly 的 entityGeneration 显示 368/368 实体都是 `gen-extends-standard`，即整个实体层是生成物。升级 codegen 会刷新全部生成层，源模型改动必须能重新生成，客户专属字段不要走这条路。

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-assembly/indexes.json`, `impact=high`

### Q11 状态机证明与模型一致性能支持什么主张（完备性证明引用）

Joins: F=`analyzed/erp-orm/check-reports/state-machine-proofs.json`, X=`analyzed/erp-model/consistency-report.json`

Tool: `fsm-models=107 fsm-fail=64 mc-total=4064 mc-errors=38`

Answer: fsm 报告覆盖 107 个状态机、64 个 FAIL；模型一致性报告 MC-01..09 累计 4064 个检查项、error 级 finding 为 38（全部来自 MC-06 的 ORM↔FSM 值域交叉）。可引用“状态机已逐模型检查并固化 FAIL 基线”，不可引用“全部状态机通过”；38 条 error 未裁定前也不可引用“模型一致性无 error 级结论”。

Evidence: `analyzed/erp-orm/check-reports/state-machine-proofs.json`, `analyzed/erp-model/consistency-report.json`, `mc-errors=38`

### Q12 模型一致性验证项的引用（完备性证明引用）

Joins: K=`analyzed/erp-customization-registry/registry.json`, X=`analyzed/erp-model/consistency-report.json`

Tool: `verification-means=verification source=verification-checklist.md biz-obj=368 full-triple=368 orm=481 meta-less=113`

Answer: registry 的“模型一致性”验证项归到 verification 手段，来源是 `verification-checklist.md`；consistency-report 的覆盖数为 368 bizObj 实体、368 完整三件套、481 ORM 实体、113 meta-less ORM 实体。引用时可声称“三件套全覆盖”，但必须同时说明 ORM 多出的 113 个实体。

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-model/consistency-report.json`, `full-triple=368`

### Q13 [负例] 给所有客户加一个持久化字段

Joins: K=`analyzed/erp-customization-registry/registry.json`, C=`analyzed/erp-config/config-keys.json`

Tool: `registry-rows=2 config-capable=0 config-key-hits=0 means=model-first NO-CONFIG-PATH`

Answer: registry 中该类需求的 2 条记录都推荐 model-first，没有任何 config 备选；config key 名字扫描也 0 命中。配置无法吸收该需求，必须转开发走源模型 + codegen（并评估升级影响）。

Verdict: config cannot absorb it → model-first

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-config/config-keys.json`, `config-capable=0`

### Q14 [负例] 替换实体状态迁移矩阵

Joins: K=`analyzed/erp-customization-registry/registry.json`, C=`analyzed/erp-config/config-keys.json`

Tool: `registry-rows=2 config-capable=0 config-key-hits=0 means=delta NO-CONFIG-PATH`

Answer: registry 中“状态迁移矩阵”类需求的 2 条记录都推荐 Delta，没有 config 备选；config key 名字扫描 0 命中（`config-key-hits` 是名字模式启发式，不是配置语义证明）。配置无法吸收该需求，必须转开发用 Delta 同名状态机 bean 覆盖。

Verdict: config cannot absorb it → delta

Evidence: `analyzed/erp-customization-registry/registry.json`, `analyzed/erp-config/config-keys.json`, `config-capable=0`
