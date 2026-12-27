# Analysis Capability Benchmark — Answer Record

### Q1 分母守恒与覆盖门

Joins: D=`tools/analysis-denominator.mjs`, G=`tools/check-coverage.mjs`

Tool: `conservation=ok` `sourceHeadKeys=6` `denominatorRows=15` `dispositions=100865` `modeled=18871` `unknown=52965` `strictGate=fail` `gateStatus=violations-recorded` `assertion=truthful-violation-recording-only` `violations=unknown:52965`

Answer: 当次实测 15 行分母、100865 条处置全部满足七值求和守恒，sourceHead 含 6 项输入目录哈希；modeled=18871、unknown=52965。check-coverage 以 --gate-status 诚实录制 strictGate=fail、gateStatus=violations-recorded、violations=unknown:52965，exit 0 仅表示状态录制成功，不代表覆盖门通过；unknown 是合法结论，不得猜测或伪报覆盖绿。

Evidence: `tools/analysis-denominator.mjs`, `tools/check-coverage.mjs`, `conservation=ok`, `unknown=52965`, `strictGate=fail`, `gateStatus=violations-recorded`

### Q2 语义四值与 MUS

Joins: S=`tools/semantic-core/cli.mjs`, E=`tools/tests/fixtures/semantic-core/solvers.json`, C=`tools/tests/fixtures/semantic-core/conflict.json`

Tool: `schema=semantic-verdict-v1` `engine=enum` `proved=2` `violated=6` `unprovable=0` `skipped=0` `witnessCount=6` `verdicts=C-01:violated,C-02:violated,C-03:proved,C-04:proved,V-01:proved,V-02:skipped` `musSize=1` `mus=C-02:5a737a8c84bdad7eeb70be971fdcf8c6cc5cb630e4be8c01c70549b1b5a8de8c`

Answer: enum 求解器给出四值分布 proved=2、violated=6、unprovable=0、skipped=0 与 6 个 witness；冲突组装给出 proved=3、violated=2、skipped=1，跳过项 V-02 为 non-projectable。最小不可满足子集大小 1，MUS 身份为 C-02:5a737a8c84bdad7eeb70be971fdcf8c6cc5cb630e4be8c01c70549b1b5a8de8c；unprovable 与 skipped 是合法结论，不转写为 PASS。

Evidence: `tools/semantic-core/cli.mjs`, `tools/tests/fixtures/semantic-core/solvers.json`, `tools/tests/fixtures/semantic-core/conflict.json`, `proved=2`, `violated=6`, `musSize=1`, `mus=C-02:5a737a8c84bdad7eeb70be971fdcf8c6cc5cb630e4be8c01c70549b1b5a8de8c`

### Q3 六态变更与召回

Joins: A=`tools/semantic-core/cli.mjs`, F=`tools/tests/fixtures/semantic-core/change.json`, P=`tools/data/change-patterns`, M=`tools/data/change-recall-calibration.json`, R=`tools/change-recall-benchmark.mjs`

Tool: `status=compatible-with-switch` `added=1` `planPattern=add-persisted-field` `planEpistemic=heuristic` `Q1 add-persisted-field: dRecall=21/30=70% handEditRecall=6/37=16% residual=31` `7b064d98b ErpMdPartner files=18 dRecall=7/10=70% handEditRecall=2/7=29% residual=5 falsePositives=2 missedD=3`

Answer: 六态变更判定按 model-gap→contradiction→covered→compatible-with-switch→narrowing→incompatible 优先序取 compatible-with-switch（verdict=proved、added=1、musSize=0）。change-plan 对 add-persisted-field 产出 P=1、D=12 且 epistemic=heuristic，不充当证明。校准召回按分母分别计分：dRecall=21/30=70%、handEditRecall=6/37=16%、residual=31；单提交 7b064d98b 的 missedD=3 与残差 5 逐字保留，零真值 D 须记 n/a 而非 100%。

Evidence: `tools/semantic-core/cli.mjs`, `tools/tests/fixtures/semantic-core/change.json`, `tools/data/change-patterns`, `tools/data/change-recall-calibration.json`, `tools/change-plan.mjs`, `tools/change-recall-benchmark.mjs`, `status=compatible-with-switch`, `planEpistemic=heuristic`, `Q1 add-persisted-field: dRecall=21/30=70% handEditRecall=6/37=16% residual=31`

### Q4 字段否定门与合成隔离

Joins: F=`tools/tests/fixtures/field-observability/negation-reject.json`, V=`tools/tests/fixtures/field-observability/valid.json`, Y=`tools/tests/fixtures/field-observability/synthetic-valid.json`, G=`tools/field-observability/cli.mjs`, R=`tools/tests/fixtures/field-observability/replay`

Tool: `gate=fail failed=channelSetComplete,zeroHitsConsistent` `coverage=unknown` `verdict=unknown` `cert=refuted gate=true coverage=not-covered epistemic=proved` `declaredState=absent` `calibration=not-rated` `channels=7 valid=true` `replayFixtures=3 byteIdentical=3`

Answer: 否定命题在 channelSetComplete 与 zeroHitsConsistent 未通过时强制降级为 coverage=unknown、verdict=unknown，no-hit/not-observed/hitCount=0 不得转述为 absent 或 unused。七通道全集且 14 字段证据与摘要一致时，否定命题可得 cert=refuted、coverage=not-covered（epistemic=proved）；合成探针声明 state=absent、calibration=not-rated，隔离于真实数据面；3 份回放夹具 byteIdentical=3。

Evidence: `tools/field-observability/cli.mjs`, `tools/tests/fixtures/field-observability/negation-reject.json`, `tools/tests/fixtures/field-observability/valid.json`, `tools/tests/fixtures/field-observability/synthetic-valid.json`, `tools/tests/fixtures/field-observability/replay`, `gate=fail failed=channelSetComplete,zeroHitsConsistent`, `verdict=unknown`, `cert=refuted gate=true coverage=not-covered epistemic=proved`, `calibration=not-rated`, `replayFixtures=3 byteIdentical=3`

### Q5 AI 草稿八类拒绝与工具 trustStamp

Joins: D=`tools/validate-draft.mjs`, F=`tools/tests/fixtures/validate-draft/failures.json`, V=`tools/tests/fixtures/validate-draft/valid.json`

Tool: `schema=draft-gate-v1` `accepted=false totalErrors=13` `codes=E_AI_SELF_APPROVAL,E_BUDGET_AS_PROOF,E_CONFIG_AS_BEHAVIOR,E_HALLUCINATED_FIELD,E_ILLEGAL_CONSTRAINT,E_MISSING_EVIDENCE,E_MONEY_ROUNDING,E_WRONG_QUANTIFIER` `trustStamp=null` `accepted=true totalErrors=0` `trustStamp=validate-draft.mjs:dg-0b9501201a0dfa6f`

Answer: 八类封闭失败码在失败草稿中全部命中，totalErrors=13、accepted=false、trustStamp=null；AI 写入的 signoff: approved 与 trustStamp 先触发 E_AI_SELF_APPROVAL 再从输出擦除。零错误草稿由确定性工具产出 accepted=true 与 trustStamp=validate-draft.mjs:dg-0b9501201a0dfa6f；该工具戳不是人类 judged 裁决，八类谓词权威见 `docs/skills/semantic-model/ai-draft-failure-modes.md`。

Evidence: `tools/validate-draft.mjs`, `tools/tests/fixtures/validate-draft/failures.json`, `tools/tests/fixtures/validate-draft/valid.json`, `docs/skills/semantic-model/ai-draft-failure-modes.md`, `accepted=false totalErrors=13`, `trustStamp=null`, `trustStamp=validate-draft.mjs:dg-0b9501201a0dfa6f`
