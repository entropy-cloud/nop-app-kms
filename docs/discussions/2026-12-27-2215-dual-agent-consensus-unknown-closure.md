# 2026-12-27 — coverage unknown 归零双 agent 共识裁决（WI11）

> 用户授权：待确定的事情用两个独立子 agent 达成共识来决策，需要修改的就修改，不考虑影响范围。
> 独立决策：`2026-12-27-2200-consensus-c1-unknown-closure-strategy.md`（C1）、`2026-12-27-2200-consensus-c2-unknown-closure-strategy.md`（C2）；确认轮：C2 `CONCUR`、C1 `CONCUR-WITH-RESERVATION`（两条约束性补充已并入）。

## 共识结论

unknown=52,963 **可诚实归零**，主要靠真实建模而非豁免；新 plan-first **WI11** 落在 `erp-analysis-convergence-roadmap.md`（C1 定位获双方确认；analysis-capability-supremacy 保持 19/19 完结不重开）。`check-coverage.mjs` 门逻辑**零改动**、disposition 七值封闭集不变、WI1/WI2 已接受 plan 文件零改动。

1. **code-impact 50,832（最大头）**：采纳 C2 机制——`usages.ndjson`（194,498 条 CALL、symbolId 零空）取代仅凭 `calls.ndjson` caller 的启发式；三路计算规则逐方法带证据：(i) 零 call expression → 叶子、影响终止 → modeled；(ii) 调用 main-scope 方法 → in-repo caller → modeled；(iii) 仅调用 main 外 → modeled（带证据）。C1 约束性补充并入：**Phase 2 须一次性确认提取器语义**（unresolved call 是否入导出；若不入，reason 必须写 `"no call expressions in nop-code usages export"` 这种 artifact 引用式表述，禁止更强的 "calls nothing"）；**N=50 样本审计覆盖全部三路分支**；code-impact 引擎本身必须按该闭包计算（禁止只改 denominator 标签）；两 artifact 均无数据者保持 unknown、门保持红。
2. **MC-01 43**：协调者实证为**匹配 bug**——denominator 构建 `form:${formId}`（analysis-denominator.mjs:280）而 consistency-report backlinks 携带裸 `"surface": "form"`（consistency-report.json:1055+），命中过滤永不触发。修复 = denominator 命中过滤归一化两种 surface 形态；修后仍无 finding 者为真实缺陷（修或保持 unknown）。C2 的豁免规则撤回；C2 补充采纳：正例（真实 bare `form` finding 命中）+ 负例（无 finding 不翻 modeled）测试。
3. **MC-02 2,016**：`TYPE_MAPPING` 声明 `java.sql.Timestamp` + `stdSqlType→stdDataType` 回退表（双方一致）；禁止吞掉真实 missing-field 错误（显式断言测试）。
4. **config-keys 56**：逐键裁决台账落 `docs/analysis/`；46 dead → 上游清理或逐键带平台读取证据豁免（豁免标签在 Phase 1 owner doc 修订中**显式二选一**并说明理由——C1 保留意见）；9 inline-read + 1 non-java-consumer → 登记读取点为 consumer → modeled。
5. **MC-06 1 / MC-09 1**：`sal-approval.fsm.xml` approveStatus 补 dict 绑定（APPROVED 裁决先例）；voucher template:2 空模板按种子证据 → `exempt-legacy`（declared-empty legacy 语义，C1 标签获 C2 接受）或上游种子修复。
6. **customization-registry 14**：逐条对照显式 source → measured；KMS 自有输入不可核验者在源头修正（删或补 source），**不**留 unknown（协调者调解，双方接受）；需改 erp 侧事实的走第 5 点上游路径。
7. **WI10 勾选双前置**：`strictGate=pass` **且** `convergence.mjs --benchmark` 实跑 `deepQuestionsFailed=0`（null=从未跑过 ≠ 通过，C2 关键点）；WI11 四阶段（契约 → 工具+故障注入测试 → 上游/数据批次 + 台账 → 重算+验证+三方法审计）。

独立 recomputation 凭证：C1 `ad-c3f99df6c24621a9`、C2 `ad-440ac34d7cdfea3a`（均得 unknown=52,963）。
