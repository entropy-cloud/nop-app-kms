# 2026-12-24-1200-impl-guide-evidence-review erp-impl-guide 逐条证据化复核记录（G2-WI4）

> Plan: `docs/plans/erp-guide-authoring/2026-12-24-1100-wi4-impl-guide-review-plan.md`（Phase 1–2；Draft Review Record 的三条 non-blocking（82/58、18/19、279/300）已带入执行并逐条 reconcile）
> 方法依据：`docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`（registry decision-row 只是排序面；每行回读 `requirementCategory` 语义 + erp live 源交叉，不以行号命中当真值）。
> 复核目标（STRICTLY READ-ONLY，全程未修改）：`/Volumes/data2/app/nop-app-erp/docs/age-guides/erp-impl-guide/`（README + 6 配置面文件 + recipes 10 行）、`docs/architecture/customization-capabilities.md`、erp 源/配置。
> **Epistemic 纪律**：`measured` 仅用于可机械核查的声明（命令退出码、git ls-files 计数、file:line 存在性）；凡语义判断一律标 `judged` 并给出 actor（executor-wi4）与理由。每面单列「offline 已核 / not-run-offline」行（WI2 Step-4 先例）。

## Verify keys 实跑汇总

| Key | Command | Exit |
| --- | --- | --- |
| `doc-refs` | `node tools/check-doc-references.mjs` | 0（92 active docs; classifications {local:875, external:22, example:138, source:1}） |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` | 0（78 docs; no configured syntax-pattern findings） |
| `registry-verify` | `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-customization-registry --verify` | 0（87 entries, measured 73 / heuristic 14, evidencePaths 143, diagnostics 14; `[verify] ok`——87 门守住 10 条 recipes decision-row + 13 条 config-surface 的 pin） |

## 10-row pin 与 36-decision-row 映射（measured）

- recipes.md 速查表 10 行（`:9-18`）；registry `decision-row` 共 36 条，按 `source.file` 机械分组：11 ← `docs/architecture/customization-capabilities.md:214-224`、15 ← `docs/age-guides/erp-dev-guide/decision-matrix.md:7-21`、**10 ← `docs/age-guides/erp-impl-guide/recipes.md:9-18`**。11+15+10=36；本复核只消费 recipes 的 10 条，与 36 不构成失配（口径与 WI3 记录一致）。
- 行数交叉：`registry-verify` 的 87-entry 总量门（含 10 条 recipes decision-row + 13 条 config-surface）exit 0 即守住 10-row pin；判定见文末。
- registry `config-surface` 13 条 = README 整体 1（`cp-aac11b3e0560`，source `README.md:1`）+ README 六面行 6（`README.md:35-40`）+ 6 surface 文件行 6（各 `*.md:1`）——机械可复算。

## Phase 1 — recipes 10 行逐行复核表

稳定列：row id（recipes 行号）/ verdict / registry id(s) / evidence paths。语义回读 = 打开 registry entry 的 `requirementCategory` 与行文逐字比对（lesson 09 步骤，judged 部分）；live 交叉为 erp 源 file:line 或实测计数。

| Row | 行文（节选） | Verdict | Registry id(s) | Evidence paths |
|---|---|---|---|---|
| R9 (:9) | 允许/禁止负库存、收紧效期管控 → `erp-inv.*` 开关 | consistent | `cp-d8481c621003`（requirementCategory 逐字同文，means=config） | code：`module-inventory/erp-inv-service/.../ErpInvConstants.java:16`（`erp-inv.allow-negative-stock`）、`:33`（batch-expiry-check-enabled）；live：config-keys.json 28/28 抽查键全存在（erp-inv 域 31 keys） |
| R10 (:10) | 信用超额只提醒不拦截 → `erp-sal.credit-check-level` + 挂接点开关 | consistent | `cp-d793a5388985`（逐字同文） | code：`ErpSalConstants.java:39`（CONFIG_CREDIT_CHECK_LEVEL，默认 SOFT_WARNING）、`:52/:56`（on-delivery/on-invoice）；消费方 `CreditLimitChecker`（resolveLevel，WI2 实测） |
| R11 (:11) | 换成本核算方法 → `erp-inv.default-cost-method` + 物料/账套级覆盖（三级解析：物料→账套→全局） | consistent | `cp-6827236ca7ff`（逐字同文） | code：`CostMethodResolver.java:33-47`（resolve 顺序 = material → acctSchema → default，与「三级解析」逐级吻合；`:43` 注释确认 7 种方法全实现）；`ErpInvConstants.java:39` |
| R12 (:12) | 行业科目表 / 凭证口径调整 → 凭证模板数据（借贷必须配平） | consistent | `cp-00e77ec8f9ec`（逐字同文） | code：`app-erp-finance.orm.xml:594`（acctSchemaId「账套(空表示所有账套通用)」）、`:595`（businessType ext:dict `erp-fin/business-type`）；`state-machines/fin-voucher.fsm.xml:11`（`ctx.debitTotal == ctx.creditTotal && periodStatus != CLOSED…`）；`analyzed/erp-config/voucher-templates.json`（entity=ErpFinVoucherTemplate）。注：本行与 voucher-templates.md 同样未提 acctSchemaId（I3 处置） |
| R13 (:13) | 给单据状态加一个自定义选项 → 字典加选项值 | consistent | `cp-02829901b2d5`（逐字同文） | measured：`git ls-files '*.dict.yaml'` = 300（0 个在 `_gen/`）；19/19 源 ORM 声明 `ext:dict`（dictionaries.md:7 的「19 个」✓）；live：`app-erp-finance.orm.xml:595` ext:dict 绑定实例 |
| R14 (:14) | 单据编号规则调整 → 编码规则配置 | consistent | `cp-91656517bb29`（逐字同文） | code：`module-cs/.../CsTicketMonthSeqCodeRuleVariable.java:27`（`ICodeRuleVariable` 实现，nop `io.nop.dao.coderule` 契约）；`app-erp-all/src/main/resources/_vfs/_init-data/nop_sys_code_rule.csv`（编码规则=数据/初始化数据面，非代码） |
| R15 (:15) | 按岗位收窄审批/过账/查询权限 → 角色与授权数据 | consistent | `cp-bfa370c3f4e7`（逐字同文） | measured：`git ls-files '*.action-auth.xml'` = 58（= 19 web×2 + 19 app×1 + `app-erp-all` 平台 app.action-auth.xml×1；无任何现行口径得 82，见 F-7）；`app-erp-all/.../application.yaml:10`（static-config-path 注册） |
| R16 (:16) | VMI / 代管业务启用 → `erp-inv.ownership-tracking-enabled` + `vmi-auto-generate-ap` | consistent | `cp-ffec8494ac6b`（逐字同文） | code：`ErpInvConstants.java:51/:53`（两键逐字同文声明）；live：两键均在 config-keys.json |
| R17 (:17) | 账龄/核销口径按客户制度 → `erp-fin.*` 开关 | consistent | `cp-c824cee7f6eb`（逐字同文） | code：`ErpFinConstants.java:16/:18/:22/:28`（ar/ap-aging-base、allow-over-reconcile、ar-ap-auto-recon-cron）；live：erp-fin 域 90 keys；注记：`erp-fin.cost-adjust-approval` 声明在 `ErpInvConstants.java:46`（跨域声明形态，非缺陷，judged：与 feature-flags.md 财务域表条目语义一致） |
| R18 (:18) | 裁剪/引入业务域（贸易版不要制造）→ 模块化组装——超出配置范围 | consistent | `cp-55a7e691c9d6`（逐字同文，means=module-assembly 与「超出配置范围」自洽） | 与 `customization-capabilities.md:222` 同构行双确认；recipes 边界清单第 5 条（模块裁剪/组装 → 转 dev-guide）同向 |

**行判定统计（measured）**：10 consistent / 0 guide-stale / 0 tool-false-positive / 0 erp-defect candidate。每行 registry decision-row 的 upgradeImpact 均为 `{basis: absent, level: unknown}`，而 recipes.md 通用验证口径节自身带验证要求——该缺口已由 WI3 D1 细化覆盖（registry 提取口径不进 recipes 表行），本项不重复立新 finding。

**offline 已核（本表全部行）**：key/路径存在性、常量声明行、解析顺序代码、fsm 守卫表达式、各类文件计数——均为静态可机械核查项。
**not-run-offline（如实声明）**：所有「验证」列引用的运行时行为（超发放行/拦截、软提醒通知触发、出库成本取值、过账守卫实际拦截、下拉生效、编码规则出号、授权后按钮可见性）依赖运行时 DB/服务状态，本项未运行，标注 not-run-offline。

## Phase 2 — 6 配置面文件逐文件复核

每面覆盖：面/key 路径、部署方式、升级影响段、负例边界（cannot absorb → escalate）；负例边界每面至少 1 个 live key/定义源 file:line。

| 文件 | Verdict | 面/key 路径 | 部署方式 | 升级影响段 | 负例边界（cannot absorb → escalate） | Registry entry |
|---|---|---|---|---|---|---|
| feature-flags.md | consistent | `ErpXxxConstants.java` 常量 + config key（:7 机制段）；速查表 28 键抽查全存在（measured） | application.yaml / NopSysVariable 设值（:14）✓ 与 README:35「config key」同 | :61-63「无 + 参数改名对账」与 registry `cp-0727d4014efd`（declared/none）逐字同 ✓ | 配置键只控强度分级/开关，不能表达新逻辑分支——如信用等级规则化需 dev 手段（WI2 演练已判）；live：`ErpSalConstants.java:39`（键存在但语义仅为三档分级） | `cp-0727d4014efd` |
| dictionaries.md | **guide-stale（F-9 计数失真；其余一致）** | `ext:dict` ORM 声明（19/19 源 ORM ✓，:7）+ nop-sys 字典 yaml | 字典 yaml/表数据 + 缓存刷新（:19）✓ | :29-30「无 + code 命名空间隔离前缀」与 `cp-2acc6161c296`（declared/none）逐字同 ✓ | :13「选项值参与 Java 硬编码分支 → 转 model-first/delta」——live 反证实存：成本方法枚举由 `CostMethodResolver.java:42-49` `isSupported` 硬编码消费，非字典 | `cp-2acc6161c296` |
| voucher-templates.md | **guide-stale（F-10 缺 acctSchemaId；机制/边界一致）** | DB 实体 `ErpFinVoucherTemplate(Head/Line)`（orm `app-erp-finance.orm.xml:587-603`，voucher-templates.json 实测同源） | 数据维护（模板头/行）✓ | :29-31 对账口径与 `cp-a5d7cf612d09`（inferred/medium）逐字同 ✓ | 非账套组织维度路由模板 / 新增科目维度 → ORM 结构变更转 dev（orm :587-603 字段清单无 org 键，measured）；live：`orm:594` acctSchemaId 即账套级现成 key（文未提，F-10） | `cp-a5d7cf612d09` |
| master-data-config.md | consistent | 组织/多公司/账套/仓库/单位/定价/编码规则（:11-31）；`ErpMdAcctSchema` 实体实测存在（module-master-data/erp-md-api beans/api 多文件） | 数据维护 ✓ | :38-40「无 + 按发布说明补录」与 `cp-dd69b042f77d`（declared/none）逐字同 ✓ | 主数据结构（新增字段/实体）配置做不到 → dev；live：`ErpMdConstants.java:18`（erp-md.* 键面）+ `CostMethodResolver.java:67-72`（账套级口径消费 `ErpMdAcctSchema`） | `cp-dd69b042f77d` |
| permissions-config.md | **guide-stale（F-7 计数 82→58；机制一致）** | `.action-auth.xml` 模型 + 角色授权数据 + data-auth + profile 开关（:7-10） | 数据维护 + 模型只读消费 ✓（README:39 同） | :31-33 与 `cp-3543a78a3dfc`（inferred/medium「升级新增动作时对账」）逐字同 ✓ | 新增动作/权限点属模型变更，配置只能对账授权不能造权限点 → dev；live：`app-erp-all/.../application.yaml:10`（action-auth 模型注册路径）+ `:66-67/:78-79/:105-106`（%dev off / %test on / prod on 的 profile 三段实测） | `cp-3543a78a3dfc` |
| deployment-config.md | **guide-stale（F-8 计数 18→19；边界声明一致）** | `app-erp-all` 主配置 + `module-*/erp-*-app` 模块配置 + bootstrap.yaml + nop-ib.config.json（:7-9） | 部署配置随环境 ✓（README:40 同） | :23-25 与 `cp-5385d2f33be9`（inferred/unknown）逐字同；README 行 `cp-d90205ea99fe`（declared/unknown）双条目并存（I1 同型，见处置节） | 业务语义开关不进部署配置（:3 边界声明）；live：`app-erp-all/.../application.yaml:17`（`nop.orm.init-database-schema: true` 环境级行为实例）、`:25`（introspection） | `cp-5385d2f33be9` |

README.md（上下文复核，不占 6 席）：决策入口 5 步（:23-27）与 recipes 边界清单同向；六面表（:35-40）与 6 文件 + registry config-surface 行一一对应；判定 consistent（其 :39 权限行 upgradeImpact 与 surface 文件行构成 declared/inferred 双条目，归 I1 处置，不单独降级）。

### Per-surface offline 已核 / not-run-offline 声明

- **feature-flags**：offline 已核 = 28 键存在性、常量 file:line、CostMethodResolver 解析顺序；not-run-offline = 设值后运行时行为（拦截/放行、定价带出、OCR 管道）与 NopSysVariable 运行时调参——运行时 DB/服务状态，未跑。
- **dictionaries**：offline 已核 = 19/19 ORM `ext:dict` 声明、300 个 `*.dict.yaml` 计数、ext:dict 绑定实例；not-run-offline = 字典缓存刷新后下拉生效、租户差异化选项集——运行时状态，未跑。
- **voucher-templates**：offline 已核 = orm 字段清单/行号、fsm 守卫表达式、voucher-templates.json 同源；not-run-offline = 过账链路渲染分录与守卫实际拦截、模板覆盖对账——运行时 DB/过账引擎，未跑。
- **master-data-config**：offline 已核 = ErpMdAcctSchema 实体存在性、账套级成本口径消费点、erp-md 键面；not-run-offline = 多账套并行入账、账套变更后 acctSchemaId 分布核对——运行时 DB，未跑。
- **permissions-config**：offline 已核 = 58 个 action-auth.xml 计数与分布、profile 三段开关 yaml 行、static-config-path 注册；not-run-offline = 角色授权后按钮可见/调用被拒、生产 profile 实际生效态——运行时 DB/部署态，未跑。
- **deployment-config**：offline 已核 = application.yaml 清单与计数、主配置关键项（jwt/init-database-schema/introspection/actuator、action-auth profile 段）；not-run-offline = 启动后 `/health` 冒烟、生产 profile 下 introspection/actuator 关闭态——运行时环境，未跑。

## Reviewer measured leads 的 reconcile（Draft Review Record non-blocking 三条）

| Lead | Guide 原文 | 复核口径（measured） | 结论 |
|---|---|---|---|
| permissions 82 vs 58 | permissions-config.md:7「全仓 82 个文件」 | `git ls-files '*.action-auth.xml'` = 58；构成 = 19×erp-*-web（各 2：`erp-x.action-auth.xml` + `_erp-x.action-auth.xml`）+ 19×erp-*-app（app.action-auth.xml）+ 1×app-erp-all 平台；`*auth.xml`（含 data-auth 等）= 97，亦非 82；工作区无未跟踪新增（其余口径未发现 82 来源） | **guide-stale 成立（F-7）**：58 为现行唯一自洽口径；82 疑为历史计数，无口径可复现 |
| deployment 18 vs 19 | deployment-config.md:8「各 module-*/erp-*-app/.../application.yaml（18 份）」 | `git ls-files 'module-*/erp-*-app/src/main/resources/application.yaml'` = 19（aps,ast,b2b,ct,crm,cs,drp,fin,hr,inv,log,mnt,mfg,md,notify,prj,pur,qa,sal）；全仓 `*application.yaml` = 20（+app-erp-all 主配置） | **guide-stale 成立（F-8）**：模块 app 主配置为 19 份；18 疑为 b2b 或 ct 增补前的历史计数 |
| dictionaries 279 vs 300 | dictionaries.md:8「全仓 279 个」 | `git ls-files '*.dict.yaml'` = 300（按 20 个 module-* 目录求和=300 可复算；0 个在 `_gen/`；registry 约束与 `customization-capabilities.md:27` 均记「300 字典 yaml」） | **guide-stale 成立（F-9）**：300 为现行口径且与能力权威一致；279 为历史计数 |

## Findings 汇总（按三型分组；**本项只登记，不实施任何修订**）

### guide-stale（建议动作：WI5 guide 增补修订）

- **F-7** permissions-config.md:7「全仓 82 个文件」→ 实测 58（构成见 reconcile 表）。建议 WI5 改 58 并写明构成口径（19 web×2 + 19 app + 1 平台），避免再次漂移。证据：同前。
- **F-8** deployment-config.md:8「（18 份）」→ 实测 19 份模块 app 主配置。建议 WI5 改 19（或改用「19 个 erp-*-app 模块 + app-erp-all 主配置」口径）。
- **F-9** dictionaries.md:8「全仓 279 个」→ 实测 300，且能力权威 `customization-capabilities.md:27` 同记 300。建议 WI5 改 300 并加「以 `git ls-files '*.dict.yaml'` 为口径」一句。
- **F-10** voucher-templates.md（步骤/适用节）未提 `acctSchemaId` 账套维度现成 key；recipes.md:12 同样未提。建议 WI5 在步骤节补「按账套差异化：模板头 acctSchemaId 指向对应 ErpMdAcctSchema」一句（I3 落点）。
- **F-11**（注记级，不单独计型）recipes 各行 registry decision-row upgradeImpact 全为 absent/unknown，而行级升级影响实散落在 6 配置面文件的升级影响段——与 WI3 D1 细化同源（registry 提取口径应纳入 surface 文件段落），此处仅确认该模式在 impl 面同样成立。

### tool-false-positive（建议动作：工具口径登记，WI5/WI6 消费；本项不登记进工具）

- **F-12**（I1 确认并泛化）registry 对同一面存在 README 行（declared）与 surface 文件行（inferred）双条目、upgradeImpact 措辞几乎相同：凭证模板 `cp-14014383658d`/`cp-a5d7cf612d09`（medium 同文）、部署运行 `cp-d90205ea99fe`（declared/unknown）/`cp-5385d2f33be9`（inferred/unknown）。非误分类（两级来源均真实），但提取口径应标注「来源层级」；建议 WI5 修订时统一口径标注。judged（actor=executor-wi4）。
- **F-13**（I2 确认）能力权威 `customization-capabilities.md:63` 将「凭证模板按行业调整借贷科目」归 Delta xbiz/beans，impl-guide 将同一面归 config 数据。两类均真实（结构定制 vs 数据配置）但互不引用；建议 WI5 在 voucher-templates.md 加边界句（结构级 → dev，数据级 → config）。judged（actor=executor-wi4）。

### erp-defect candidate

- 0 条。10 行 recipes 与 6 配置面文件的全部机制声明、key/路径、解析顺序、fsm 守卫、profile 开关均与 erp 源/配置实测一致；三处计数失真（F-7/F-8/F-9）均为 guide 侧历史计数，erp 源侧无缺陷。（capability 权威文档在 erp 仓，若 WI5 选择同步其计数措辞，属 erp 上游诉求——本项只读，不实施。）

## I1–I3 处置小节（WI6 消费追踪）

来源：`docs/analysis/2026-12-24-0900-guide-authoring-prompt-drill.md` impl 组。

- **I1（voucher 模板 upgradeImpact declared/inferred 双条目）— 确认并泛化。** 确认对象：recipes R12 + voucher-templates.md 复核（两 registry 条目实测并存、措辞几乎相同）。泛化：部署运行面同型双条目（`cp-d90205ea99fe` vs `cp-5385d2f33be9`），六面中 README 行与 surface 行 upgradeImpact basis 不一致的共 2 面（凭证模板、部署运行），其余 4 面 README 与 surface 行 basis 一致（none/none 或权限 medium/inferred 唯一条目）。落 F-12，WI5 统一口径。
- **I2（权威文档 Delta vs impl-guide config 口径张力）— 确认。** 确认对象：recipes R12 语义回读（means=config）对照 `customization-capabilities.md:63`（Delta xbiz/beans）——两口径并存且互不引用。落 F-13，WI5 加边界句。
- **I3（voucher-templates.md 未提 acctSchemaId）— 确认并收敛靶面。** measured：`grep -c acctSchemaId` voucher-templates.md=0、recipes.md=0、master-data-config.md=2；orm `:594` 字段实存。靶面为 voucher-templates.md 步骤/适用节 + recipes R12 行注；master-data-config.md 多账套节已有正确表述，无需改。落 F-10。

## 结论

- 10/10 行有判定与证据（10 consistent，无「未核对」行）；6/6 配置面文件有判定与证据（2 consistent + 3 guide-stale 计数/缺注型 + 1 guide-stale 缺注型；其中 feature-flags、master-data-config 判 consistent，dictionaries/permissions/deployment/voucher-templates 判 guide-stale）。
- 汇总口径（跨 10 行 + 6 文件 + README 上下文）：**11 consistent / 4 guide-stale / 0 erp-defect candidate**；tool-false-positive 现存 0 条，另有 2 条口径注记（F-12/F-13）与 1 条 registry 口径确认（F-11）。三条 reviewer leads 全部 reconcile 为 guide-stale（58 / 19 / 300）。
- 全部 findings 仅登记，本工作项不实施任何修订（WI5/WI6 消费）；erp 仓全程只读。

## Epistemic 汇总声明

- measured：三条 verify key 退出码；58/19/19/300/20/97/36/13/87/10 等全部计数及其口径；所有 file:line 引用（ErpInvConstants:16/33/51/53、ErpSalConstants:39/52/56/115/117/127、ErpFinConstants:16/18/22/28/362、CostMethodResolver:33-47、orm:587-603（acctSchemaId :594）、fsm:11、application.yaml:10/17/25/66-67/78-79/105-106、CsTicketMonthSeqCodeRuleVariable:27、nop_sys_code_rule.csv、customization-capabilities.md:27/63/214-224）；28 键抽查存在性；19/19 ORM ext:dict；registry entryType 分布（capability-row 8 / decision-row 36 / upgrade-path 5 / means-surface 12 / verification-item 13 / config-surface 13）。
- judged（actor=executor-wi4，理由随文）：10 行语义回读匹配判定、6 文件 verdict 定级（计数失真不降机制段）、跨域声明键（erp-fin.cost-adjust-approval 在 ErpInvConstants）非缺陷判定、F-11~F-13 口径归因、I1–I3 处置归因、各面 offline/not-run-offline 划分。
- 未跑项：全部运行时行为（见各面 not-run-offline 行）；无任何「green 未实跑」声明。
