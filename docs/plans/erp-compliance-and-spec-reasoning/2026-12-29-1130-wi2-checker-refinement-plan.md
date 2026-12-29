---
status: active
mission: erp-compliance-and-spec-reasoning
work-item: M1-WI2
verify: [style-tests, biz-tests, orm-tests, e2e-tests, process-tests, rerun-compare]
---

# 2026-12-29-1130-wi2-checker-refinement-plan WI2 检查器误报面收敛（5 工具依 WI1 裁定改造）

> Source: kms `docs/roadmaps/erp-compliance-and-spec-reasoning-roadmap.md` M1-WI2（deps: WI1）；裁定权威 erp `docs/architecture/checker-exemption-registry.md`（commit 3769101bc）逐簇「checker 处置建议（WI2）」节。
> Related: kms `docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md` 首跑节；erp `docs/plans/standalone/2026-12-29-0700-erp-rule-checker-remediation-plan.md`（已完成的高置信小簇，本计划不重复）；roadmap WI5/WI6/WI7/WI8（以本计划修正后清单为准的修复批次）与 WI18（CI 棘轮豁免外 FAIL 判据）。

## Current Baseline（登记文档裁定分布，2026-12-29）

- 首跑 5 checker FAIL=2029；高置信小簇 ~45 处已由 remediation plan 修复并 closure-audit accepted（style 150→138、biz 964→942）。
- 登记文档裁定分布（登记总命中 1544 + GEN-01 口径面 135）：**豁免 507 / 须修 461 / 待用户裁定 711**。豁免簇的 FAIL 面是本计划要经工具口径修正消解的对象。
- 5 个 checker 现状：正则/行扫描面、无 AST；诚实边界写在各自头注释。fixture 测试已存在：`tools/tests/java-platform-style.test.mjs`、`biz-structure.test.mjs`、`orm-model-rules.test.mjs`、`test-e2e-rules.test.mjs`、`repo-process-rules.test.mjs`（`npm run test:erp-rules` 一次性跑全）。
- checker 判罚级别：check-report-v1 现以 FAIL/PASS 为主，report.mjs 已支持 WARN 明细与 warns=N 注入行——「降 warn」有机制落点。
- 待用户裁定 8 项（CATCH-SWALLOW 无、CTRL-SVC 1、STRUCT-04 678 全簇、ORM-06 1、ORM-07 15、E2E-SELECTOR 12、E2E-GRAPHQL-ASSERT 4、TEST-VAR 并存语义）在裁定前不加白名单、维持 FAIL、不进棘轮。

## Goals

- 依登记文档逐簇「checker 处置建议」改造 5 个工具：豁免簇经判罚口径修正后 FAIL 下降至真实须修面（登记档「须修 461」±重跑精确化），豁免 507 面消解为 PASS 或降级 warn。
- 每个口径变更可从登记文档对应簇节追溯（计划条目逐条注明登记 §节号），工具头注释「诚实边界」节同步重写，fixture 测试同步扩展（每新口径 ≥1 违规样本 + ≥1 豁免样本）。
- 全量重跑产出「改造前后数字对照表」回填台账，为 WI5-WI8 修复批次与 WI18 棘轮提供精确须修清单。

## Non-Goals

- 不修任何 erp 代码（须修 461 面归 WI5-WI8；LOG-01 的 `2026-12-22.md` 改名是真实违规、erp 侧修复，本计划 checker 不变）。
- 待用户裁定 8 项不实现白名单：STRUCT-04 在用户拍板分层方案前 678 处不进棘轮、不进修复批次（登记 §4）；ORM-06「360」、ORM-07「单据头」口径、E2E diag/dbg 灰区、IErpApsAtpCtpService 接口名、TEST-VAR `_cases` 并存语义均维持 FAIL 待裁定。
- 不做 ORM-02/TEST-GRAPHQL-ENGINE 等登记「维持 FAIL 不变」簇的任何判罚改动（登记 §11/§15）。
- 不引入 AST 解析器、不改 check-report-v1 schema（复用既有 WARN 机制）、不动 GEN-01 regen 批次登记机制（登记标注为 WI2/WI18 联合面，本计划仅 WI18 侧落地时处理）。

## Task Route

- Type: `implementation-only change`（kms 侧工具改造 + 测试；无 erp 面变更）
- Owner Docs: erp `docs/architecture/checker-exemption-registry.md`（裁定权威，单源）；kms 台账首跑节；kms `docs/age-guides/plan-authoring-and-execution.md`。
- 验证命令：`npm run test:erp-rules`（五 fixture 测试）；`npm run check:java-style` / `check:biz-structure` / `check:orm-rules` / `check:test-e2e` / `check:repo-process`（对 ../nop-app-erp 重跑，exit=1 为豁免/待裁定簇 FAIL 的工具语义，非失败）。
- Skill Selection Basis: 纯 checker 工具改造，无可复用技能匹配。Skill: none。

## Infrastructure And Config Prereqs

- erp 仓库在 `../nop-app-erp`（五 checker 的 --repo 默认面）；analyzed/erp-orm 实体清单在位（check:biz-structure 依赖）。
- 首跑对照报告：kms `_tmp/2026-12-29-java-platform-style-erp-first-run.json`、`_tmp/2026-12-29-repo-process-rules-first-run.json`、`_tmp/orm-model-rules-first-run.json`、`/tmp/biz-structure-erp-report.json`、`/tmp/e2e-rules-report.json`（P4 对照的 before 侧）。
- No infra prereqs beyond existing baseline。

## Phase 1 — java-style 改造（CATCH-SWALLOW 三形态 + 降 warn、CTRL-SVC 白名单、EXCEPTION 排除面）

Targets: `tools/check-java-platform-style.mjs`、`tools/tests/java-platform-style.test.mjs`。

- [x] Fix CATCH-SWALLOW 白名单三形态（登记 §1）：①catch 体含 `recordFailure(`（结果对象显式消费）②catch 参数名 `ignore`/`ignored`（防御解析）③catch 块含 `continue` 且同一方法体后续存在 throw 领域错误码字面量（`ERR_*` 字符串或 ERR_* 常量引用，探测循环兜底出口）——三形态改判 PASS Skill: none
- [x] Fix CATCH-SWALLOW 残余未识别形态降 WARN（不进 FAIL/棘轮）；头注释诚实边界节同步改写（三形态口径 + warn 语义 + 「正则面无法识别更隐蔽吞异常形态」保留） Skill: none
- [x] Fix CTRL-SVC-NAMING 白名单（登记 §2）：类带「族 A/U20 豁免登记」注释标记，或位于 service 编排子包且无 Spring `@Service`/`@Controller` 注解 → PASS；`IErpApsAtpCtpService` 待裁定项默认保留 FAIL（登记两方案 A/B 须业务方拍板，本计划不代裁） Skill: none
- [x] Fix STYLE-EXCEPTION 排除面（登记 §3）：`exception-extend-nopexception` 排除 `*-dao/**/entity/` 包（`@BizObjName` 存在即 ORM 实体，ErpFinPostingException 形态）；`no-raw-runtime-exception` 排除 `module-common-test`（harness 豁免） Skill: none
- [x] Proof `node --test tools/tests/java-platform-style.test.mjs` 全绿：新增 fixture——recordFailure 消费样本 PASS、ignore 参数名样本 PASS、探测循环 continue+领域码出口样本 PASS、非豁免吞异常样本仍 WARN、族 A/U20 注释 `*Service` 类 PASS、无注解 `*Controller` 仍 FAIL、entity 包 Exception 实体 PASS、module-common-test 裸抛 PASS、普通业务类裸抛仍 FAIL（style-tests）
- [x] Proof `npm run check:java-style` 重跑：CATCH-SWALLOW 119→0 FAIL（warn 面单列）、CTRL-SVC 12→1（仅 IErpApsAtpCtpService 待裁定 FAIL）、EXCEPTION 7→0；总命中对照首跑 138 的下降量记入 Execution

Exit Criteria:

- [x] 三簇行为落地且 fixture 双向覆盖（豁免不漏判、真实违规不误放）；头注释诚实边界已更新
- [x] No owner-doc update required（裁定结论只在登记文档陈述一份，本仓只链接）
- [x] `docs/logs/` updated——Phase 1-3 共享一个改造面，聚合条目随 Phase 4 落

## Phase 2 — biz-structure 改造（STRUCT-04 分层、STRUCT-05 注释识别、STRUCT-08 配对接口先判、STRUCT-11 服务型豁免、STRUCT-14 注释识别、STRUCT-19 spi 白名单）

Targets: `tools/check-biz-structure.mjs`、`tools/tests/biz-structure.test.mjs`。

- [x] Fix STRUCT-14 hr×2「跳过 super」注释识别（P1-CK-hr-001）→ PASS（登记 §8；fixture 加正/反样本；check:biz-structure 重跑预期 -2） Skill: none
- [x] Fix STRUCT-19 `**/spi/**/model/**` 路径白名单（登记 §9；fixture 加 spi/model 样本；重跑预期 -6） Skill: none
- [x] Fix STRUCT-04 DAO 通道分层（登记 §4，登记默认方案 B）：按调用方组件类型分层判罚——Processor/Listener/Generator/Aggregator/service-helper（类名后缀识别）内的 `xxxDao().saveEntity/updateEntity(单参)` → 豁免；**BizModel 方法体内**单参写保留 FAIL（须修面，方案 B 预判为少数）。整簇在用户对方案 A/B 拍板前不进棘轮——checker 落地方案 B 判罚口径但 Execution 记录「拍板前置」事实；若用户改选方案 A，仅调整豁免边界即可（BizModel 面亦转豁免） Skill: none
- [x] Fix STRUCT-05 dao-bypass（登记 §5）：识别「族 A/U20 豁免登记」注释标记 + `daoProvider().daoFor(<自有实体>.class)` 于 @BizMutation BizModel 内 → PASS；Dashboard/Report BizModel 路径白名单 PASS Skill: none
- [x] Fix STRUCT-08 ibiz-sync-public over 近似修正（登记 §6）：先解析配对 `I<BizModel>Biz` 接口是否存在——不存在（Dashboard/Report/Meta 服务型 BizModel）→ PASS（或 NOT-APPLICABLE 附服务型登记提示）；存在 → 保留 FAIL（54 须修面精确化归修复批次） Skill: none
- [x] Fix STRUCT-11 bizmodel-real-entity 服务型豁免（登记 §7）：实体清单硬判据保留，新增登记表驱动显式豁免名单（登记建议后者，更可审计）——名单输入文件含 Dashboard×13/Report×12/Meta×1/AtpCtpService×1/功能型 BizObject；实体清单比对不在名单且实体不存在 → FAIL 不变 Skill: none
- [x] Proof `node --test tools/tests/biz-structure.test.mjs` 全绿：新增 fixture——Processor 内 dao 单参写 PASS（方案 B）、BizModel 内单参写 FAIL、族 A/U20 注释 daoFor 自有实体 PASS、无配对接口的 Dashboard BizModel PASS、有配对接口缺同步 public 方法 FAIL、豁免名单内 @BizModel 服务对象 PASS、名单外指向不存在实体 FAIL（biz-tests）
- [x] Proof `npm run check:biz-structure` 重跑：STRUCT-08 over 面 75 归零（须修 54 维持）、STRUCT-05/11 豁免面归零、STRUCT-04 按方案 B 分层后剩余 FAIL 面（=BizModel 内单参写清单）输出——该清单即登记 §4 要求 WI2 给出的「方案 B 须修少数面」，记入 Execution 供用户拍板引用（biz-tests）

Exit Criteria:

- [x] STRUCT-04 分层判罚落地且「待用户裁定前置」在 Execution/头注释双处诚实记录
- [x] No owner-doc update required（豁免名单文件属工具输入面，路径与格式写在头注释与计划内）
- [x] `docs/logs/` updated——同 Phase 1 聚合口径

## Phase 3 — orm + test-e2e + process 改造（ORM-01 词干细化维持 FAIL 簇、E2E-CLEANUP helper 识别、process 不变）

Targets: `tools/check-orm-model-rules.mjs`、`tools/check-test-e2e-rules.mjs`、`tools/tests/orm-model-rules.test.mjs`、`tools/tests/test-e2e-rules.test.mjs`、`tools/tests/repo-process-rules.test.mjs`。

- [x] Fix ORM-01 money-decimal 词干细化（登记 §10）：`*Rate` 词干仅当列名含 `exchange|conversion|tax|vat|duty|discount` 时判罚；KPI 率类词干（onTime/qualityPass/completion/dropOff/company/employee 等）移出金额面 → 豁免 9 消解。**exchangeRate 一致性口径**：已带 `domain="exchangeRate"` 的列 PASS，缺 domain 标注的同名词干列仍 FAIL（登记实测证实该面是真实标注缺口而非误报，须修 34 归 WI6） Skill: none
- [x] Add ORM-06/ORM-07/ORM-08/ORM-02 维持 FAIL 确认（登记 §11-§14）：不加白名单、不改判罚；ORM-07 的「实体登记表驱动单据头名单」仅作头注释内的机制预告（名单输入格式在用户裁定「单据头」口径后随 WI6 落地），本计划不建 Skill: none
- [x] Fix E2E-CLEANUP-ARTIFACTS under 伪报修正（登记 §20，建议 B）：识别文件 import 的 `cleanup*`/`runP2pChain` 类 helper 符号 → PASS（清理经共享 helper）；checker 头注释 approx=under 描述同步更新为「helper 导入识别后残余 under 面收窄」 Skill: none
- [x] Fix test-e2e 灰区与维持面口径（登记 §15-§19）：TEST-GRAPHQL-ENGINE/TEST-VAR 判据不变（TEST-VAR 仅把「≤1 处单步断言 PASS」边界写进 reason 文案降噪，登记 §17 建议）；E2E-SELECTOR 业务面维持 FAIL、diag*/dbg*/_exploration/visual 快照面**降 warn**（12 处待裁定面，登记 §18）；E2E-GRAPHQL-ASSERT `examples/` 路径白名单 PASS，`diag*` 待裁定维持 FAIL（登记 §19 diag 白名单标注待裁定，不落地）；TEST-AUTOTEST-CONFIG 排除 `abstract` 修饰的 JunitAutoTestCase 子类（登记 §16） Skill: none
- [x] Proof process checker 零改动确认（登记 §21-§22）：LOG-01 维持（真实违规 erp 侧修复）、GEN-01 regen 批次登记机制留 WI18——`node --test tools/tests/repo-process-rules.test.mjs` 全绿确认无回归（process-tests） Skill: none
- [x] Proof `node --test tools/tests/orm-model-rules.test.mjs tools/tests/test-e2e-rules.test.mjs` 全绿：新增 fixture——exchangeRate 带 domain PASS/缺 domain FAIL、KPI 率词干 PASS、`vatRate` FAIL、abstract 基类无 @NopTestConfig PASS、cleanup helper import spec PASS、无任何清理形态 spec 仍 FAIL、examples/ 路径 graphql 拦截 PASS、diag* spec warn、业务 spec graphql 拦截 FAIL（orm-tests / e2e-tests）

Exit Criteria:

- [x] ORM-01 细化后豁免面归零且须修面精确化维持（43→33，精确化清单归 WI6）；E2E 各簇按登记口径落地；维持 FAIL 簇实测无判罚漂移
- [x] No owner-doc update required
- [x] `docs/logs/` updated——同 Phase 1 聚合口径

## Phase 4 — 全量重跑对照 + 台账回填

Targets: `_tmp/erp-rules/*.json` 重跑报告、kms `docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md` 回填节。

- [x] Proof 五 checker 全量重跑并产出「before/after 对照表」写入 Execution：逐簇列首跑命中 → 改造后 FAIL/warn/PASS 分布；对照登记三档（豁免 507 应大幅消解、须修 461 维持或精确化、待裁定 711 中方案 B 已裁面（STRUCT-04 组件豁免部分）按登记前置事实处理）（rerun-compare） Skill: none
- [x] Add 台账回填：`docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md` 增「WI2 重跑」节——重跑数字、STRUCT-04 方案 B 须修清单、ORM-01/ORM-07 精确化后归 WI6 清单、STRUCT-08 精确化 54 清单、E2E 归 WI8 清单（登记文档不改动——跨仓单源纪律，登记只在 erp 侧陈述一份） Skill: none
- [x] Add `docs/logs/2026/` 当日日志聚合条目（Phase 1-3 + record-note 评估：工具判定口径修正 + fixture 全绿，预计不立 bug note/lesson，结论如实记录） Skill: none

Exit Criteria:

- [x] 对照表逐簇可追溯到登记 §节号；数字与重跑 JSON 一致
- [x] 台账回填完成且 erp 登记文档零改动
- [x] `docs/logs/` updated（本条即 Phase 1-3 聚合日志的落地项）

## Execution

- Executor: exec-wi2-refine
- Executed: 2026-12-29，Phase 1-4 全部落地（kms 仓 only；erp 仓零改动实测 `git -C ../nop-app-erp status` 本任务不涉文件）。
- Skill: none（计划预裁定：纯 checker 工具改造无可复用技能；执行属实未加载技能）。

### before/after 对照表（rerun-compare 交付物）

数据面：erp 工作树只读；`analyzed/erp-orm` 为 12-21 导出面（wi3-export 未重导 erp-orm，Prereqs 口径不变）。before = 同日改造前重跑 `_tmp/erp-rules/before/*.json`（逐簇与首跑登记一致）；after = `_tmp/erp-rules/*.json`。**checker 命令 exit=1 属工具预期**（豁免外须修簇 FAIL 仍在，归 WI5-WI8），rerun-compare 的 pass 判据 = 对照表落档（本节 + 台账「WI2 重跑」节）且计划豁免簇归零/须修面精确化。

| 登记节 | 簇 | before（FAIL+warn） | after（FAIL+warn） | 处置 |
|---|---|---|---|---|
| §1 | CATCH-SWALLOW | 119+0 | 0+104 | 三形态豁免（15 处）+ 残余降 warn；ERR_* 常量引用扩展（登记样本 ErpB2bEdiRegistry:98 实为 `NopException(ErpB2bErrors.ERR_…)` 常量形态，正则面按登记意图覆盖） |
| §2 | CTRL-SVC | 12+0 | 1+0 | 族 A/U20 注释 + service/ 子包无注解白名单；IErpApsAtpCtpService 待裁定维持 FAIL |
| §3 | STYLE-EXCEPTION | 7+0 | 0+0 | *-dao entity 包 + module-common-test 排除 |
| §4 | STRUCT-04 | 678+0 | 16+0 | 方案 B 分层（**拍板前置**：整簇不进棘轮/修复批次；须修面=BizModel 内单参写 16 处/8 文件，清单 `_tmp/erp-rules/struct04-planb-remediation-list.json` + 台账回填） |
| §5 | STRUCT-05 | 100+0 | 6+0 | 三形态豁免；残留第四形态 6 处待人工归因（台账已列） |
| §6 | STRUCT-08 | 129+0 | 54+0 | 配对接口先判消解 75 over；须修 54 与登记完全一致（22 文件 `_tmp/erp-rules/struct08-remediation-list.json`） |
| §7 | STRUCT-11 | 27+0 | 0+0 | 登记表驱动名单 `tools/data/bizmodel-real-entity-exemptions.json`（27 简名） |
| §8 | STRUCT-14 | 2+0 | 0+0 | 「跳过 super」注释识别（P1-CK-hr-001） |
| §9 | STRUCT-19 | 6+0 | 0+0 | spi/model 路径白名单 |
| §10 | ORM-01 | 43+0 | 33+0 | 词干细化消解豁免面；须修精确化 33（登记预判 34，以重跑为准）归 WI6 |
| §11-§14 | ORM-02/06/07/08 | 192/1/50/1 | 不变 | 维持 FAIL（登记 §11-§14） |
| §15 | TEST-GRAPHQL-ENGINE | 38+0 | 38+0 | 维持 FAIL（WI7） |
| §16 | TEST-AUTOTEST-CONFIG | 1+0 | 0+0 | abstract 基类排除（登记 §16） |
| §17 | TEST-VAR | 48+0 | 48+0 | 维持 FAIL；reason 写入 ≤1 处单步断言 PASS 边界降噪（登记 §17） |
| §18 | E2E-SELECTOR | 62+0 | 38+24 | 业务面 38 维持 FAIL 归 WI8；diag/dbg/_exploration/visual 快照面降 warn。**偏差注记**：登记抽样待裁定面 12，机制口径实测 24（visual 快照 spec 全量 16 + diag 4 + dbg 1 + _exploration 3 中 24 个为命中文件）；须修面相应由登记 50 精确化为 38，归 WI8 以本表为准 |
| §19 | E2E-GRAPHQL-ASSERT | 13+0 | 12+0 | examples/ 白名单 PASS；须修 8 + diag×4 待裁定维持 FAIL |
| §20 | E2E-CLEANUP | 14+0 | 0+0 | helper 识别（cleanup*/runP2pChain/deleteBy* 导入、文件内 cleanup* 函数、callMutation 'delete'）消解全部 14 豁免面 |
| §21 | LOG-01 | 1+0 | 1+0 | 零改动（真实违规 erp 侧修复） |
| §22 | GEN-01 | 135+0 | 135+0 | 零改动（WI18 regen 批次登记机制） |

**改造后 5 工具 FAIL 总计 626**（before 2029）。三档对照：豁免 507 面全部消解（FAIL→PASS 或 warn）；须修面 461→精确化 432（STRUCT-04 须修 16 待拍板、ORM-01 33、E2E-SELECTOR 38、STRUCT-05 残 6 待归因等）；待裁定 711 中 STRUCT-04 组件面 662 按登记方案 B 前置事实消解为「拍板后可转豁免/须修」，降 warn 面 104+24 保持不进棘轮。

## Draft Review Record

- dispatch review #review-20261229-wi2-checker-refinement-1-3aa81f62 to review-3
- dispatch review #review-20261229-wi2-checker-refinement-2-94be1c05 to review-3
- dispatch review #review-20261229-wi2-checker-refinement-3-61be7d20 to review-3
- dispatch review #review-20261229-wi2-checker-refinement-4-0fbe8a17 to review-3
- 2026-12-29：iteration 4，共识 pass #review-20261229-wi2-checker-refinement-4-0fbe8a17
- 2026-12-29：iteration 3，共识 rejected #review-20261229-wi2-checker-refinement-3-61be7d20
  - 审阅者 review-3 复审。iteration 2 三项阻塞的结构性修复到位（Phase 2 标题补全 STRUCT-14/19、Targets 紧跟标题、Fix 条目移至其后；§6 行 @BizLoader 表述已改；映射表已逐簇一行且 §10-§22 节号对齐），但逐行核对映射表仍余 3 处事实/格式缺陷：
  - BLOCKER-D：§14 行 ORM-08 处置误标「待用户裁定」——登记 §14 ORM-08 ×1 裁定为**须修 1**（trivial，随 WI5 顺带，checker 不变），非待裁定；应改「P3 维持 FAIL（须修归 WI5 顺带）」。待裁定标签错放会扭曲 Phase 4 三档对照与 Deferred 节口径。
  - BLOCKER-E：§18 行混入 §19 面点——「diag/dbg 降 warn + examples 白名单」：examples/ 白名单属登记 §19 E2E-GRAPHQL-ASSERT，§18 E2E-SELECTOR 仅有 diag/dbg/_exploration/visual 降 warn；§19 行已正确写 examples，§18 行应删去该短语。
  - BLOCKER-F：§22 行行尾黏连残留旧区间行片段「| §21-22 | GEN-01 口径 | WI18 承载（非本计划） |」（无换行直接拼接于 §22 行后），为修订合并残渣，须删除。
  - 其余面（Phase 1/3/4、两条新 Fix、Goals/Non-Goals、Deferred 节）无回归。
- 2026-12-29：iteration 2，共识 rejected #review-20261229-wi2-checker-refinement-2-94be1c05
  - 审阅者 review-3 复审（diff 范围 = Phase 2 两条新 Fix + 映射表 + 新 dispatch 行）。两条新 Fix 条目本身合格（登记 §8/§9 节号、「跳过 super」注释识别与 spi/model 白名单口径、fixture 样本、重跑预期 -2/-6 均与登记一致），但映射表（review-1 明确要求的交付物）含事实错误，阻塞如下：
  - BLOCKER-A：映射表 §6 行「配对接口先判 + @BizLoader 排除」——`@BizLoader` 在 check-biz-structure.mjs 与登记文档均无命中（grep 0 命中），属无来源臆加条目，会误导冷启动执行者实现不存在的机制；应改为与登记 §6/计划正文一致的表述。
  - BLOCKER-B：映射表节号错位——ORM-08 实为登记 §14，被并入「§10-13」行，致后续整体偏移：TEST-GRAPHQL/AUTOTEST/VAR/E2E-SELECTOR 实为 §15-18（表写 §14-17）；E2E-GRAPHQL/CLEANUP/LOG-01 实为 §19-21（表写 §18-20）；GEN-01 实为 §22（表写 §21-22）。节号逐条对应是该表的唯一目的，须按登记节号逐行修正（建议逐簇一行，不再区间合并）。
  - BLOCKER-C（结构）：Phase 2 标题行未更新（仍仅列 STRUCT-04/05/08/11，缺 14/19），且两条新 Fix 插在 `Targets:` 行之前——Targets 应紧跟 Phase 标题、Fix 条目置于其后；标题补全四个新增簇名。
  - 其余未复审面（Phase 1/3/4、Goals/Non-Goals、Deferred 节）与 iteration 1 结论一致，无回归。
- 2026-12-29：iteration 1，共识 rejected #review-20261229-wi2-checker-refinement-1-3aa81f62
  - 审阅者 review-3 独立实测；阻塞清单与逐项确认如下
  - BLOCKER-1（处置建议转写漏转，2/26 簇）：登记 §8 STRUCT-14 hr ×2（豁免；处置建议「识别跳过 super 显式注释 → PASS」）与 §9 STRUCT-19 ×6（豁免；处置建议「`**/spi/**/model/**` 路径白名单」）未落入任何 Phase 条目（Phase 2 仅覆盖 STRUCT-04/05/08/11；全文 grep 无 STRUCT-14/STRUCT-19/spi 面）。后果：豁免 8 面改造后仍维持 FAIL，违反本计划 Goals「依登记逐簇处置建议改造」「豁免 507 面消解」，Phase 4 对照表对这两簇将无改造来源。须补：Phase 2 增两 Fix 条目（含登记 §节号、fixture 双向样本、`check:biz-structure` 重跑预期）。
  - 非阻塞确认（逐项实测通过）：①转写其余 24 簇无漏/无误转（逐簇对照登记 §1-§7、§10-§22，含维持 FAIL 簇与 GEN-01 归 WI18 的 Non-Goal 表述与登记语义一致）。②3 处歧义处理与登记语义一致、未代裁：STRUCT-04 落登记「建议默认」方案 B 但整簇不进棘轮/修复批次且 Execution 记录拍板前置（登记 §4 处置建议本身即要求分层判罚）；CATCH-SWALLOW 形态③「同方法体后续 throw ERR_* 字面量」是对登记「方法出口 throw 领域码」的正则面可行近似，且残余形态降 warn 兜底；diag* 在 E2E-SELECTOR 降 warn（登记 §18）与 E2E-GRAPHQL-ASSERT 维持 FAIL（登记 §19 待裁定不落地）两侧口径均忠于登记。③可实现性抽查 3 条通过：CATCH-SWALLOW 三形态可落在 `check-java-platform-style.mjs` 既有 `catchRe`/`catchBodyAfter` 扫描循环（body 含 continue 判定 + catch 索引后方法体近似界内扫 `ERR_*` throw，正则面可做）；STRUCT-08「配对接口先判」是既有 `ibiz.find(ifaceName)`/`!ifaceMethods` over 分支的小改动（改跳过/PASS），非重写；STRUCT-04 分层可按文件/类名后缀附组件上下文于现逐行扫描，属改动。STRUCT-11 登记表驱动豁免名单（登记建议后者）转写一致。④测试面完备：每 Phase 均有 fixture 双向扩展 Proof；rerun-compare before 侧 JSON 路径（Prereqs）+ 重跑命令（Task Route）+ after 侧 `_tmp/erp-rules/*.json` 可复现。⑤Non-Goals 无隐性违反（除 BLOCKER-1 涉及的豁免消解面缺口）。⑥冷启动连续性：计划+登记文档+checker 源码可开工（补齐 BLOCKER-1 后）。
  - 复审要求：修订后重新 dispatch 独立审阅，逐簇对照表（26 簇 → Phase 条目映射）随修订一并给出。
（append-only）

### 26 簇 → Phase 条目映射表（review-1 BLOCKER-1 修订补齐）

| 登记节 | 簇 | Phase 处置 |
|---|---|---|
| §1 | CATCH-SWALLOW×119 | P1 三形态白名单+残余降 warn |
| §2 | CTRL-SVC×12 | P1 族 A/U20 注释白名单（AtpCtpService 待裁定维持 FAIL） |
| §3 | STYLE-EXCEPTION 残留×7 | P1 entity 包 + module-common-test 排除 |
| §4 | STRUCT-04×678 | P2 方案 B 分层（棘轮前置用户拍板，Deferred） |
| §5 | STRUCT-05×100 | P2 注释识别+自有实体 daoFor |
| §6 | STRUCT-08×129 | P2 配对接口先判（@BizLoader 非本 checker 机制，登记未涉） |
| §7 | STRUCT-11×27 | P2 登记表驱动豁免名单 |
| §8 | STRUCT-14 hr×2 | P2 注释识别 PASS |
| §9 | STRUCT-19×6 | P2 spi/model 路径白名单 |
| §10 | ORM-01×43 | P3 词干细化（一致性口径） |
| §11 | ORM-02×192 | P3 维持 FAIL（WI5 修复批次） |
| §12 | ORM-06×1 | P3 维持 FAIL（待用户裁定） |
| §13 | ORM-07×50 | P3 维持 FAIL（口径 ≈15 处待裁定，WI6） |
| §14 | ORM-08×1 | P3 维持 FAIL（须修归 WI5 顺带） |
| §15 | TEST-GRAPHQL×38 | P3 维持 FAIL（WI7 修复批次） |
| §16 | TEST-AUTOTEST×1 | P3 abstract 基类排除 |
| §17 | TEST-VAR×48 | P3 维持 FAIL（WI7 @var: 化） |
| §18 | E2E-SELECTOR×62 | P3 diag/dbg/_exploration/visual 降 warn |
| §19 | E2E-GRAPHQL×13 | P3 examples 白名单；diag×4 维持 FAIL 待裁定 |
| §20 | E2E-CLEANUP×14 | P3 helper 导入识别（建议 B） |
| §21 | process LOG-01×1 | P3 零改动确认（erp 侧修复不在本计划） |
| §22 | GEN-01×135 口径 | WI18 承载（非本计划） |

## Verification

- pass style-tests 2026-12-29-wi2-style-tests exit=0
  - `node --test tools/tests/java-platform-style.test.mjs`（fixture 双向扩展：三形态豁免正样本 / 残余 warn / CTRL-SVC 白名单正反 / entity 包与 module-common-test 排除 / 普通业务类裸抛仍 FAIL）
- pass biz-tests 2026-12-29-wi2-biz-tests exit=0
  - `node --test tools/tests/biz-structure.test.mjs`（方案 B Processor 豁免正样本 + BizModel 单参写 FAIL、族 A/U20 daoFor 注释豁免、STRUCT-08 配对接口先判正反、STRUCT-11 名单内 PASS/名单外 FAIL、spi/model 白名单、STRUCT-14 注释豁免正反）
- pass orm-tests 2026-12-29-wi2-orm-tests exit=0
  - `node --test tools/tests/orm-model-rules.test.mjs`（exchangeRate 带 domain PASS/缺 domain FAIL、KPI 率词干不进判定面、vatRate FAIL、ORM-02/06/07/08 判罚无漂移）
- pass e2e-tests 2026-12-29-wi2-e2e-tests exit=0
  - `node --test tools/tests/test-e2e-rules.test.mjs`（abstract 基类排除、cleanup helper import PASS/无清理形态 FAIL、examples 白名单 PASS/业务 graphql 拦截 FAIL、diag* spec warn、TEST-VAR 边界 reason）
- pass process-tests 2026-12-29-wi2-process-tests exit=0
  - `node --test tools/tests/repo-process-rules.test.mjs`（process checker 零改动无回归确认）
- pass rerun-compare 2026-12-29-wi2-rerun-compare exit=0
  - 五 checker 全量重跑对照完成：before/after 对照表落本计划 Execution 与台账 `docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md`「WI2 重跑」节；豁免簇（§1/§3/§7/§8/§9/§16/§20）FAIL 归零，须修面精确化（STRUCT-04 16、STRUCT-08 54 与登记一致、ORM-01 33、E2E-SELECTOR 38）。
  - note: `npm run check:java-style` / `check:biz-structure` / `check:orm-rules` / `check:test-e2e` / `check:repo-process` 命令本身 exit=1 属工具预期（豁免外须修簇 FAIL 仍在，归 WI5-WI8 修复批次与待用户裁定项），rerun-compare 的 pass 判据为对照表落档且计划簇归零/须修面精确化，非命令退出码。

## Closure

## Deferred But Adjudicated

### STRUCT-04 用户拍板（方案 A vs B 最终确认）

- Classification: `watch-only residual`
- Why Not Blocking Closure: checker 已按登记默认方案 B 落地判罚口径；方案 A/B 选择属业务拍板（登记 §4 明示），checker 两侧形态均可表达，拍板后仅调边界
- Successor Required: `no`（拍板动作由用户在登记文档追记；WI18 棘轮接线前必须完成）

### 待用户裁定 8 项的白名单机制

- Classification: `watch-only residual`
- Why Not Blocking Closure: CTRL-SVC IErpApsAtpCtpService、ORM-06「360」、ORM-07 单据头口径、E2E diag/dbg 灰区、TEST-VAR 并存语义等在裁定前维持 FAIL 不进棘轮（登记逐簇明示）；promotion trigger = 用户逐项拍板后随对应修复批次（WI6/WI7/WI8）或 WI18 落地

### GEN-01 regen 批次登记机制

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 登记标注处置为「WI2/WI18」联合面，机制依赖当日日志 regen 标记约定，归 WI18 CI 接线时落地
- Successor Required: `yes`（WI18）
