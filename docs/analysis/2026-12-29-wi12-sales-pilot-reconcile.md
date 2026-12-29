# 2026-12-29 WI12 sales 规约试点——C2 承载源实测结论 + 对账记录

> 计划：`docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-1930-wi12-sales-pilot-plan.md`（review pass，active）。
> 约束权威：`docs/analysis/2026-12-29-wi11-pilot-adjudication.md` §6.1 C1-C4。本文是 WI12 Phase 1-4 的实测证据档。

## 1. 承载源结论（Phase 1，C2 先于规约）

### 1.1 sales trace 面实测（经 `runtime-trace-manifest.mjs` 只读 reader 加载 `_tmp/wi23/manifest.json`）

- **逐面承载档表**（manifest 校验通过：schema `wi23-trace-manifest-v1`，entropy pin / sha256 / corpus 全复算一致）：

  | 面（13 面） | steps | steps 键集 | 业务金额字段 | config 键投影 | 承载档 |
  | --- | --- | --- | --- | --- | --- |
  | ErpSal{Quotation,Order,Delivery,Invoice,Receipt,Return} × {Approval,Document} 状态机 ×12 | 7-25 步/面 | `{state,event,expectedKind,transitionId?}` | 无 | 无 | 拓扑面（真实，finance 已验同构形态，无增量不重复立项） |
  | sal-approval.fsm.xml | 24 步 | 同上 | 无 | 无 | 拓扑面（同上） |

- 抽验 ≥3 面实测（Order Approval 25 步 / Receipt Document 7 步 / sal-approval 24 步 / Invoice Document 7 步）：topKeys 均为 `{schema,xdefPath,modelPath,snapshots,steps}`；stepKeys 封闭五键内（实测无 `guardEvalResult` 键，同 WI10 finance 结论）；`projectTraceFacts()` 投影面仅 `{步计数聚合, lastState, lastEvent, hasGuardFailure}`。
- **全 13 面 grep `amount|creditLimit|settle|receiptRemaining|receivedAmount` 与 `config|erp-sal` 均零命中**（实测命令记录，2026-12-29）。
- **触发链位置**：`CreditLimitChecker.check()` 由 `ErpSalOrderProcessor.java:181`（Java processor）调用，不在 FSM 迁移边/守卫上 → 配置门控分支不可从 trace 侧证。

### 1.2 erp 运行数据面核查

erp 仓（sibling checkout）无 runtime fact capture 面：仓内无 `*.trace.json` 数据面、`_tmp/` 无 sales 业务金额数据源。聚合面（信用占用/核销守恒）真实承载不存在。

### 1.3 C2 裁定：实测与 D1 预判**一致**（无方向性偏差）

- D1 预判的 4 条依据（trace 无金额/config 投影、erp 无 capture 面、触发链在 Java、拓扑面无增量）逐条实测复核成立。
- 唯一计数偏差：计划基线写「sales 15 面」，实测 **13 面**（6 单据 × Approval/Document ×2 = 12 + sal-approval = 13；初查 17 系 grep 模式误匹配 `ErpAstDisposal`/`ErpHrSalary` 的 "sal" 子串）。纯计数勘误，不影响 D1 结论与条目选型。
- 降级口径钉死：sales-pilot 5 条全部 `synthetic`（无 `wi23-manifest` 承载条目）；`sales-reconcile` 降级为「reader 加载 + 承载档一致性断言 + 范围有限声明」（测试文件头注释落档）。

## 2. erp 静态锚实读核对记录（C1，Phase 2）

全部行号于 2026-12-29 实读核对行内容（erp 仓 HEAD b2496bfb5，补行后）：

| 锚 | 行 | 实读行内容（摘要） | 判定 |
| --- | --- | --- | --- |
| erp `docs/requirements/product-baseline.md` | :22 | 「订单/出库/发票审核时按客户信用额度做信用检查（可用额 = 信用额度 − 跨单据未核销占用…三级策略…）」（本计划 D4 新增，erp commit b2496bfb5） | 强锚（credit 三条目） |
| 同上 | :32 | 「5. 付款与核销」——P2P 首循环序列项，字面承载核销语义（原 :31，插入信用行后顺移 +1） | 弱锚（序列项非规则句，settle 三条目加注） |
| `CreditLimitChecker.java` | :109-133 | `check()`：no-limit 短路（:118-121）、`outstanding=sumOutstanding`（:122）、`available=creditLimit.subtract(outstanding)`（:123）、`available < orderAmountFunctional` 超额判定（:126） | 强锚 |
| `ErpSalConstants.java` | :39-42 | `CONFIG_CREDIT_CHECK_LEVEL` + 三级常量 SOFT_WARNING/SPECIAL_APPROVAL/HARD_BLOCK | 强锚 |
| `ErpSalOrderProcessor.java` | :181 | `creditLimitChecker.check(order.getCustomerId(), order.getTotalAmountWithTax(), order.getExchangeRate(), ...)` | 强锚（触发链 Java 面） |
| `ReceiptSettler.java` | :57-114 | `settle()`：APPROVED 守卫（:58-63）+ 循环分配，发票余额守卫抛 `ERR_SETTLE_OVER_INVOICE_BALANCE`（:88-92）、收款余额守卫抛 `ERR_SETTLE_OVER_RECEIPT_BALANCE`（:93-97）、`receiptRemaining` 递减（:107）、循环后 recompute 回写（:110-113） | 强锚（守卫实测点 :88-97；计划 D2 草拟 :99-113 为未实读预估值，已按实读修正） |
| `ReceiptSettler.java` | :120-140 | `reverseSettlement()`：幂等（`settled.signum()==0` 返回，:126-128）、负金额反向行 `settled.negate()`（:134） | 强锚（计划 D2 草拟 :136-169 系预估，实读为 :120-140） |

零 off-by-one：锚行号全部以插入后/实读行内容复核回填。

## 3. 规约入库与判定记录（Phase 3）

- `tools/data/spec/sales-pilot.json`：D2 表 5 条主规约逐字落地 + 6 条 helper judgment（gate 分支载体，judgment gate 分支仅接受 judgment 引用的 schema 约束所致）；factsShape 16 字段；无 `traceFacts` 侧信道（synthetic 降级一致性）。
- fixture 双向覆盖（`tools/tests/spec-obligations.test.mjs` sales-pilot-tests 分节，8 用例）：额度充足 SATISFIED；超额 VIOLATED（HARD_BLOCK 与 SOFT_WARNING 两级各 ≥1，witness 可重放）；OFF 级 else 放行支 SATISFIED；越发票余额守卫 VIOLATED（越界分配未拒绝的真实反例）；越收款余额 then 支拒绝语义 SATISFIED；冲销幂等/恢复两支各 ≥1；UNPROVABLE（gate-unreachable-branch）+ E_FACT_SHAPE_MISMATCH 拒绝边界。
- 配置门控分支形态（「谓词=配置键取值 `creditCheckLevel != 'OFF'`，分支=strict 拒绝 vs pass 放行」）正反 fixture 双向覆盖达成。

## 4. sales-reconcile 对账记录（降级形态，Phase 3/4）

`tools/tests/sales-trace-reconcile.test.mjs`（3 用例绿）：

1. 真实 manifest 只读 reader 加载 + 13 面 sales 全在位（fail-loud：E_MANIFEST_MISSING 反样本）。
2. 全 13 面 projectTraceFacts 投影键封闭性断言（无业务金额/越界键）。
3. sales-pilot 承载档一致性断言：fixture 无 traceFacts、聚合字段全为 factsShape bigint 数组且不遮蔽 trace 投影键、Receipt Document 面实测投影（7 步、≥1 transition、无金额键）与承载档表一致。

**对账范围有限声明**：本测试不承载聚合金额面真实验证（真实承载不存在，见 §1.3）；拓扑面 finance 已验同构形态。缺口归 §6 缺口清单 #1。

## 5. nop-rule 决策矩阵接入面评估档（Phase 4，D3）

- **形态可行性：可表达。** nop-entropy `nop-rule/nop-rule-core` `io.nop.rule.core.model.RuleDecisionMatrixModel`（决策矩阵模型）+ 决策矩阵 xlsx 消费用例（`_vfs/nop/rule/test/test-matrix.rule.xlsx`，TestRuleExcelParser/TestRuleTableModelParser）在位。决策矩阵「谓词列（credit-check-level / available < orderAmount）+ 策略列（SOFT_WARNING→告警放行 / SPECIAL_APPROVAL→权限门 / HARD_BLOCK→拒绝）」与 `sal-credit-check-gate` judgment gate 同构。
- **erp 接入点实测：无。** `module-sales/*/pom.xml` 与 `app-erp-all/pom.xml` grep `nop-rule` 0 命中；无 beans/代码接线点。
- **裁定：不接线（缺口登记）。** 引入 nop-rule 运行时依赖属 erp 架构变更（跨保护域），超出 WI12「规约试点 + 接入面评估」范围；接入前置条件 = erp 决策规则需要运行时可配置/热更新，当前三级策略经 AppConfig（`ErpSalConstants.java:39`）已满足，无接入动力。落 WI12 计划 Deferred（`nop-rule 实际接线`，Successor Required: no，重开事件已写明）。

## 6. WI12 sales 试点覆盖缺口清单（§4.4 已追加同内容）

四类缺口（聚合面无真实捕获 → M5 前置件 (a)；循环/跨单据聚合/汇率折算不在表达面 → schema v2 候选 #2；触发链在 Java 非 FSM → 配置门控不可侧证；nop-rule 不接线 → erp 架构面）逐条影响与降级口径已落 `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4「WI12 sales 试点覆盖缺口清单」表。

## 7. sales 弱锚清单（C1 → WI13 runbook 输入）

| 弱锚条目 | 锚 | 弱因 | 加注处置 |
| --- | --- | --- | --- |
| sal-settle-conservation-invariant / sal-settle-over-balance-guard / sal-reverse-settlement-judgment | erp product-baseline.md:32「5. 付款与核销」 | 序列步骤项而非规则句：只点名核销动作，不含守恒语义本身（守恒语义无专属需求行） | 保留锚 + 本清单加注；如 WI13 需要，可在 erp 补核销守恒语义规则行后重锚 |
| 全部 5 条主规约 | 静态锚 Java 行 | 静态锚非需求锚（C1 语义：表达「实现与规约一致」侧账，不表达需求出处） | 每条目双锚（需求行 + Java 实现行），分析档 §2 留实读记录 |

credit-check 面经 D4 补行后为强锚（:22 实读承载三级策略语义），不入弱锚清单。

## 8. 豁免登记（C3/D5）

sales 规约编写中出现 1 处豁免冲动并按「UNPROVABLE/降级 + 登记文档链接」通路处理：**no-limit 短路放行**（`creditLimit==null` 直接 return，`CreditLimitChecker.java:118-121`）未单列规约条目（属配置门控谓词的边界输入，非独立义务），登记于本文档链接 + `ErpSalConstants` 静态侧账。数量：**1 处**，无 disposition/WAIVED 键实现（C3：schema v2 候选 #4，本计划零 schema 改动）。

## 9. Verification（实测记录）

- `node --test tools/tests/spec-obligations.test.mjs`：44/44 绿（既有 36 用例零回归 + sales-pilot-tests 新 8 用例）。
- `node --test tools/tests/sales-trace-reconcile.test.mjs`：3/3 绿（降级形态判据 = §4 三断言全过 + 范围声明落档；命令 exit 0 如实）。
