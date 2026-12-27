# 变更集召回基准答案记录（E-8）

> 对应基准：`docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`
> 机械证据：`_tmp/change-set-recall-benchmark-replay.json`（`benchmark-replay-v1`）
> 检查器：`node tools/check-answer-record.mjs --answers docs/analysis/2026-12-27-1145-change-set-recall-benchmark-answers.md --replay _tmp/change-set-recall-benchmark-replay.json --benchmark docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`

### Q1 [召回基准] 加持久化字段的三提交分开计分

Joins: P=`tools/data/change-patterns`, C=`tools/data/change-recall-calibration.json`, T=`tools/change-plan.mjs`, E=`tools/change-recall-benchmark.mjs`

Tool: `Q1 add-persisted-field: dRecall=21/30=70% handEditRecall=6/37=16% residual=31`

Answer: `7b064d98b` / `ErpMdPartner`：D 7/10=70%，手改 2/7=29%，residual=5；`23b08d0ea` / `ErpMdSubject`：D 7/10=70%，手改 2/4=50%，residual=2；`2944f25ce` / `ErpCsSurvey`：D 7/10=70%，手改 2/26=8%，residual=24。权威 ORM 声明 P 命中 1/1。每提交真值 D=10（9 个 codegen 派生件 + 3 个手改同步 SQL 共 10 条提交文件命中，其中 `_ErpMdPartner.java`、`_app.orm.xml`、`_templates`、`_ErpMdPartner.xmeta`、两处 i18n、`_gen` view 命中 7 条；3 个 `deploy/sql/*/_create_*.sql` 因 `change-plan.mjs` 预测存在性核对对 `{module}` 解析为 `module-master-data/…` 与实际 `deploy/sql/*` 路径模板未对齐而 `missedD`；实际 WI6 `--calibration` 用 commit 快照核到 9/9 codegen 派生件，本基准 D 定义把 3 个 SQL 并入 D，揭示 SQL 规则的确定性缺口）。两个 Input/OutputBean 被预测为 `regenerate: always` 却落在真值 `handEdit`：同一预测文件在两口径下同时贡献 `falsePositives=2` 与 `handEditHit=2`，按固定规则归类为手改而非派生，归因由模式 `attribution` 标为 `independent-hand-edit`。「AI 需要补的那部分」= 各提交 `residual` 清单：`IErpMdMaterialSkuBiz.java`、`dao/dto/ResolvedPrice.java`、`spi/IErpMdCustomerPriceResolver.java`、`ErpMdConstants.java`、`ErpMdMaterialSkuBizModel.java`、`_init-data/erp_md_subject.csv`、`ErpCsConfigs.java`、`ErpCsSurveySendJob.java`、`app-service.beans.xml`、`ErpPrjProjectBizModel.java` 等 SPI/DTO/BizModel/Constants/Job/测试与 `_cases` 语义文件，工具按路径规则无法预测，必须读代码。

Evidence: `tools/data/change-patterns`, `tools/data/change-recall-calibration.json`, `tools/change-plan.mjs`, `tools/change-recall-benchmark.mjs`, `Q1 add-persisted-field: dRecall=21/30=70% handEditRecall=6/37=16% residual=31`, `module-master-data/erp-md-dao/src/main/java/app/erp/md/biz/IErpMdMaterialSkuBiz.java`

### Q2 [召回基准] 加状态迁移 / 审批规则的三提交分开计分

Joins: P=`tools/data/change-patterns`, C=`tools/data/change-recall-calibration.json`, T=`tools/change-plan.mjs`, E=`tools/change-recall-benchmark.mjs`

Tool: `Q2 add-state-transition-policy: dRecall=0/2=0% handEditRecall=0/412=0% residual=412`

Answer: `b2a2e71e1` / `ErpCtContract`：真值 D=0（dRecall `n/a`，不记 100%），手改 0/23=0%，residual=23；`60ccdd636` / `ErpAstAsset`：真值 D=0（dRecall `n/a`），手改 0/369=0%，residual=369（其中 347 个 `_cases`）；`9b3a1b952` / `ErpMfgSubcontractOrder`：D 0/2=0%（`missedD`: `_app.orm.xml`、`_erp-mfg.i18n.yaml`），手改 0/20=0%，residual=20。该模式的 `D` 仅声明条件式 `state-dict`（`regenerate: conditional`，无确定性路径模板），只输出 `rule-only`，而 `P` 的三条规则只产出 `analyzed/*` 证据面路径，故 `falsePositives=2`。聚合 D 0/2=0% 低于 100%，replay 仍 exit 0，标为待修模式规则，不放宽 D 定义。「AI 需要补的那部分」= 412 个手改文件：状态机 Bean（如 `ErpCtContractStateMachine.java`、`ErpAstAssetStateMachine.java`）、BizModel、Processor、Biz 接口、Errors/Constants、`app-service.beans.xml`、矩阵测试与 `_cases`；`9b3a1b952` 的那 2 个派生件因状态规则未覆盖 dict/i18n 而漏报，须补规则后方可升级 `measured`。

Evidence: `tools/data/change-patterns`, `tools/data/change-recall-calibration.json`, `tools/change-plan.mjs`, `tools/change-recall-benchmark.mjs`, `Q2 add-state-transition-policy: dRecall=0/2=0% handEditRecall=0/412=0% residual=412`, `module-contract/erp-ct-dao/src/main/java/app/erp/ct/biz/IErpCtContractBiz.java`

### Q3 [召回基准] 新增动作 + Processor 的三提交分开计分

Joins: P=`tools/data/change-patterns`, C=`tools/data/change-recall-calibration.json`, T=`tools/change-plan.mjs`, E=`tools/change-recall-benchmark.mjs`

Tool: `Q3 add-action-processor: dRecall=0/2=0% handEditRecall=0/55=0% residual=55`

Answer: `9b3a1b952` / `ErpMfgSubcontractOrder`：D 0/2=0%（`missedD`: `_app.orm.xml`、`_erp-mfg.i18n.yaml`），手改 0/20=0%，residual=20；`24f270d82` / `ErpHrSalary`：真值 D=0（dRecall `n/a`），手改 0/12=0%，residual=12；`b2a2e71e1` / `ErpCtContract`：真值 D=0（dRecall `n/a`），手改 0/23=0%，residual=23。该模式 `D` 只有条件式 `auth-label`（无路径模板），`P` 两条规则仅产出 `analyzed/*` 证据面路径，故三提交 `falsePositives=2`、手改命中 0。D 0/2=0% 如实上报（`--replay Q3` exit 0），待修模式规则包括 `xbiz`/dict/i18n 的条件派生判定。「AI 需要补的那部分」= 55 个手改文件：`*Processor.java`、`*BizModel.java`、`IErp*Biz.java`、`Erp*Constants.java`、`Erp*Errors.java`、`ErpHrSalaryApprovalGuard.java`、状态机、`app-service.beans.xml`、`ErpMfgSubcontractOrder.xbiz`、Posting/Dispatcher/AcctDocProvider、测试与 `_cases`；这些行为性落点无法由文件名规则机械给出。

Evidence: `tools/data/change-patterns`, `tools/data/change-recall-calibration.json`, `tools/change-plan.mjs`, `tools/change-recall-benchmark.mjs`, `Q3 add-action-processor: dRecall=0/2=0% handEditRecall=0/55=0% residual=55`, `module-manufacturing/erp-mfg-dao/src/main/java/app/erp/mfg/biz/IErpMfgMrpPlanLineBiz.java`

### Q4 [召回基准] Delta 覆写 bean 的三提交分开计分

Joins: P=`tools/data/change-patterns`, C=`tools/data/change-recall-calibration.json`, T=`tools/change-plan.mjs`, E=`tools/change-recall-benchmark.mjs`

Tool: `Q4 override-delta-bean: dRecall=0/0=n/a handEditRecall=0/30=0% residual=30`

Answer: 三提交真值 D 均为 0，故 D 召回记 `n/a`（不粉饰为 100%）。`31add582d` / `ErpCsTicket`：手改 0/16=0%，residual=16；`c4fe1859f` / `NopAuthOpLog`：手改 0/11=0%，residual=11；`c460a2df6` / `application.yaml:SoDGuard`：手改 0/3=0%，residual=3。模式 `D` 只有 `regenerate: never` 的 VFS 平台规则说明（无路径模板）、`P` 两条 name-match 规则仅产出 `analyzed/*` 证据面路径，因此 `falsePositives=2`、`handEditHit=0`。「AI 需要补的那部分」= 30 个手改文件：delta `app-service.beans.xml` 与 `test/resources/_vfs/_delta/test-cs-delta/…`、`ErpCsTicketStateMachineDelta.java`、手写 view 的 `_delta/default/nop/auth/pages/*`、`tools/analyze-view-buttons.mjs`、`application.yaml`、`SoDGuard.java`、`action-denied.smoke.spec.ts` 及相关 `_cases`；delta 覆写是层叠语义，需要人/AI 读 bean id 与继承链。

Evidence: `tools/data/change-patterns`, `tools/data/change-recall-calibration.json`, `tools/change-plan.mjs`, `tools/change-recall-benchmark.mjs`, `Q4 override-delta-bean: dRecall=0/0=n/a handEditRecall=0/30=0% residual=30`, `module-cs/erp-cs-service/_cases/app/erp/cs/service/statemachine/TestErpCsTicketStateMachineBaselineIoC/testBaselineAssignAllowsOnlyNew/autotest.yaml`

### Q5 [召回基准] 加配置键 / 业务开关的三提交分开计分

Joins: P=`tools/data/change-patterns`, C=`tools/data/change-recall-calibration.json`, T=`tools/change-plan.mjs`, E=`tools/change-recall-benchmark.mjs`

Tool: `Q5 add-config-key-switch: dRecall=0/0=n/a handEditRecall=0/25=0% residual=25`

Answer: 三提交真值 D 均为 0，故 D 召回记 `n/a`。`bc8de22d3` / `erp-pur.settle-recheck-three-way-match`：手改 0/8=0%，residual=8；`cd7136755` / `erp-prj.strict-project-start-precheck`：手改 0/14=0%，residual=14；`c460a2df6` / `erp-common.sod-enabled`：手改 0/3=0%，residual=3。模式 `D` 只有条件式 `strict-mode-error`，`P` 两条规则按 `analyzed/erp-config/config-keys.json` 的 `declarations`/`consumers` 解析，但 `change-plan.mjs` 的 `resolvePLocation` 对 `config-keys.json` 分支只返回 `face` 路径而不返回命中文件的 ERP 相对路径（`hits` 字段含记录，`evidence` 为数据面路径），故 `falsePositives=1`、手改命中 0。「AI 需要补的那部分」= 25 个手改文件：`ErpPurConstants.java` / `ErpPrjConstants.java` / `SoDGuard.java` 声明、`ErpPurErrors.java` / `ErpPrjErrors.java` 错误码、`PaymentSettler.java` / `ErpPrjConfigs.java` / `ErpPrjProjectBizModel.java` 消费与使用点、`application.yaml`、`settle-recheck-test.yaml`、E2E `action-denied.smoke.spec.ts` 与 `_cases`；声明与消费的机械命中规则可补，业务使用点仍需语义判读。

Evidence: `tools/data/change-patterns`, `tools/data/change-recall-calibration.json`, `tools/change-plan.mjs`, `tools/change-recall-benchmark.mjs`, `Q5 add-config-key-switch: dRecall=0/0=n/a handEditRecall=0/25=0% residual=25`, `module-purchase/erp-pur-service/_cases/app/erp/pur/service/TestErpPurSettleThreeWayMatchRecheck/testSettlePassesWhenMatchWithinTolerance/autotest.yaml`
