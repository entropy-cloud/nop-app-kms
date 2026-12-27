# 共识裁决 B3：ErpPrjProjectSettlement docStatus `APPROVED` dict 漂移的最后业务裁决

- 日期：2026-12-27 21:00（Asia/Shanghai）
- 裁决人：独立共识 agent B3（fresh session，未读取 A3 裁决文件，仅依据双方仓库证据独立推理）
- 授权：pending business ruling 已获明确授权裁决并实施（双 agent 共识），修改不 weighs impact scope，无保护区 deferral。
- 上游仓库：`/Volumes/data2/app/nop-app-erp`；KMS 仓库：`/Volumes/data2/app/nop-app-kms`

## 1. 缺陷事实（复核）

- `state-machines/generated/ErpPrjProjectSettlementDocumentStateMachine.fsm.xml:3` 声明 state `APPROVED`（`approve_DRAFT_to_APPROVED` 边），`stateProp="docStatus"`、`stateValueType="string"`。
- `module-projects/model/app-erp-projects.orm.xml:31-37`：dict `erp-prj/project-status` 仅有 DRAFT/OPEN/ON_HOLD/COMPLETED/CANCELLED。
- 写入方：`ErpPrjProjectSettlementProcessor.doApprove`（:151-152，双轴同动 docStatus→APPROVED），常量 `ErpPrjConstants.DOC_STATUS_APPROVED="APPROVED"`；Bean `ErpPrjProjectSettlementDocumentStateMachine` 按既有 writer 建模该边。
- 同 dict 另有 5 列引用：`ErpPrjProject.status:103`、`ErpPrjBudget.docStatus:403`、`ErpPrjCostCollection.docStatus:500`、`ErpPrjBilling.docStatus:644`、`ErpPrjProjectPnl.docStatus:767`；其中 Budget/CostCollection/Pnl 亦由聚合器/doApprove 写 `APPROVED`（`docs/design/projects/state-machine.md:161-162`）。
- 种子数据：ERP 仓库内无任何 prj project/settlement/Budget/CostCollection/Pnl 种子行携带 `APPROVED`（`db`、`app-erp-test-data` 均无）；e2e spec `tests/e2e/business-actions/projects-pnl-settlement.action.spec.ts:88,96` 用 `docStatus:'OPEN'` 规避该漂移（仅注释记载「__save 传 APPROVED 抛非法字典项」，无运行时断言依赖该报错）。
- 下游消费：amis 页面按 dict 选项渲染下拉/筛选（`_dump/nop-app/erp/prj/pages/...`），dict 选项由 orm.xml `<dicts>` 经 XGEN 生成到 `module-projects/erp-prj-meta/src/main/resources/_vfs/dict/erp-prj/project-status.dict.yaml`（`__XGEN_FORCE_OVERRIDE__`）及 i18n `en/_erp-prj.i18n.yaml`；DAO 侧合并 orm 副本 `erp-prj-dao/src/main/resources/_vfs/erp/prj/orm/_app.orm.xml` 亦为构建产物。

## 2. 候选方案评估

### 方案 A（选定）：向共享 dict `erp-prj/project-status` 追加 `APPROVED` 选项

- 一次编辑修复全部 6 列的漂移类（settlement + Budget/CostCollection/Pnl 的聚合器写入同源 `DOC_STATUS_APPROVED`），与「不 weigh impact scope、彻底消缺」的授权一致。
- 纯增量：现有 5 个选项值与全部种子行不变；`APPROVED` 是被写入的真实业务态（`docs/design/projects/state-machine.md:185`：业务终态（可逆），触发成本归集+业财过账），补全字典使 dict 筛选层恢复有效。
- 死状态不对称性已被既有先例接受：Bean Javadoc（:40-43）明确 OPEN/ON_HOLD/COMPLETED 对结算单是「保留为预留语义入口」的死状态；反向为 project.status 增加一个暂无 writer 的 `APPROVED` 预留项，符合「保留死状态先例」，不破坏任何行为。
- 代码零改动：writer（doApprove）与 fsm 已按正确业务行为建模；状态机/Java/Processor 均无需动。

### 方案 B（否决）：新建专属 settlement dict（如 `erp-prj/settlement-doc-status`）并仅改绑 `ErpPrjProjectSettlement.docStatus`

- 只消除 6 列中的 1 列；Budget/CostCollection/Pnl 的同一 `APPROVED` 写入漂移仍在（MC-06 只对 fsm 状态报 warn，聚合器写入不报，但 dict 筛选层失效依旧），缺陷类未收敛，需再开 3-4 个 dict + 4 处 `ext:dict` 改绑，改动面更大且引入后续裁决。
- 改绑 `ext:dict` 触发 DAO/元数据再生成、amis 下拉数据源切换，风险高于补一个选项。
- Bean/sidecar 的 `dict: "erp-prj/project-status"` 绑定（`tools/state-machine-axis-map.json:424-427`）需同步改，证明其不是零成本方案。

### 方案 C（否决）：改状态机/Java writer/Processor

- `approve → docStatus=APPROVED` 是已定业务行为（设计文档 §结算单三轴 + posting dispatcher/转固均挂在 APPROVED 上）；改写入值（如写 COMPLETED）会改变凭证/归集过滤语义并违反「按既有 writer 建模」共识；删 fsm 的 APPROVED 态则与 live code 写入值矛盾，属制造新漂移。行为正确、字典缺项，改行为方向错误。

## 3. 裁决

**采用方案 A**：向 dict `erp-prj/project-status` 追加 `APPROVED` 选项；状态机、Java Bean、Processor 一律不动。

### 精确编辑（唯一必改的源文件）

`module-projects/model/app-erp-projects.orm.xml`，在 :35（COMPLETED）与 :36（CANCELLED）之间插入一行（新 :36，原 :36-37 顺延）：

```xml
            <option code="APPROVED" label="已审批" value="APPROVED" i18n-en:label='Approved'/>
```

即 dict 块变为：

```xml
        <dict label="项目状态" name="erp-prj/project-status" valueType="string" i18n-en:label='Project Status'>
            <option code="DRAFT" label="草稿" value="DRAFT" i18n-en:label='Draft'/>
            <option code="OPEN" label="进行中" value="OPEN" i18n-en:label='In Progress'/>
            <option code="ON_HOLD" label="暂停" value="ON_HOLD" i18n-en:label='Suspended'/>
            <option code="COMPLETED" label="已完成" value="COMPLETED" i18n-en:label='Completed'/>
            <option code="APPROVED" label="已审批" value="APPROVED" i18n-en:label='Approved'/>
            <option code="CANCELLED" label="已取消" value="CANCELLED" i18n-en:label='Cancelled'/>
        </dict>
```

（顺序：业务终态 `APPROVED` 置于真终态 `CANCELLED` 之前，与 fsm 的可逆终态语义一致。）

### 同步修订（漂移登记退役，防止反向 fail-loud）

1. `tools/extract-state-machines.mjs:116`：`KNOWN_DRIFT` 清空 —— `const KNOWN_DRIFT = new Set([]);`（该 set 的两处消费 :144/:168 在字典补全后不再命中；保留空 set 使机制可复用）。其上方 :114-115 的 drift 注释一并删除或改写为「已裁决：2026-12-27 dict 补全 APPROVED」。
2. `tools/state-machine-axis-map.json:12`：删除 `overrides` 中 `"ErpPrjProjectSettlementDocumentStateMachine"` 条目（:12 行；`overrides` 若因此为空对象可保留空 `{}`）。**entries 无需改**：:424-427 的 `bean/entity/stateProp/dict` 绑定不变。

### 同步文档修订（同一变更内，非行为性）

- `docs/design/projects/state-machine.md:155,162,308` 及 §适用对象三：drift 段改写为「已裁决补全」。
- `module-projects/erp-prj-service/.../ErpPrjProjectSettlementDocumentStateMachine.java:35-43` Javadoc：漂移登记段改为已裁决说明。
- `module-projects/erp-prj-service/src/test/.../TestErpPrjTimesheetAndSettlementStateMachines.java:47-53,340-359` 注释：同上（断言本身不受影响，仍应通过）。
- e2e spec `tests/e2e/business-actions/projects-pnl-settlement.action.spec.ts:44-47` 与 flux 版 :47-50 注释：「__save 传 APPROVED 抛非法字典项」已不再成立，改为 OPEN 工作区的历史说明或改用 APPROVED。

## 4. 是否需要 codegen/再生成

**需要**，两处生成面：

1. **Maven 全量构建**：`mvn clean install -DskipTests`（或仓库 `./codegen.sh` + `./build.sh` 流程）。生成物须刷新：
   - `module-projects/erp-prj-meta/src/main/resources/_vfs/dict/erp-prj/project-status.dict.yaml`（新增 `- label: 已审批 / value: APPROVED` 选项块）；
   - `module-projects/erp-prj-meta/src/main/resources/_vfs/i18n/en/_erp-prj.i18n.yaml`（APPROVED 英文标签，来自 i18n-en 属性）；
   - `module-projects/erp-prj-dao/src/main/resources/_vfs/erp/prj/orm/_app.orm.xml`（合并 orm 副本，含新选项）。
   验收点：三个文件中出现 `APPROVED`。
2. **状态机再生成**：`npm run extract:state-machines` 会重写 `state-machines/generated/*.fsm.xml` 头部 provenance sha256（dict 选项集变化 → D.json/校验和变化），`ErpPrjProjectSettlementDocumentStateMachine.fsm.xml` 的 state 集不变（APPROVED 本已声明），仅 provenance 注释更新；`coverage-report.json` 同步刷新。

**sidecar 是否需要更新：需要** —— 仅 `overrides` 的 drift 条目（见上第 2 点）；`entries` 的 settlement 绑定行不动。若不删 overrides，extract 在字典补全后仍会通过（overrides 只是注释性登记，不参与 fail-loud 判定），但会留下「1 residual business ruling left untouched」的过期陈述，违背 one fact one surface，必须删。

## 5. 验证序列与预期

上游（nop-app-erp）：

1. `npm run extract:state-machines` → exit 0；axis-map 校验通过（无 KNOWN_DRIFT 依赖）；fsm.xml provenance 刷新。
2. `npm run check:state-machine-proofs` → exit 0。
3. `npm run check:flow-report` → exit 0。
4. `mvn clean install -DskipTests` → exit 0（BUILD SUCCESS）；dict.yaml / i18n / _app.orm.xml 含 APPROVED。
5. 定向测试：`mvn -pl module-projects/erp-prj-service surefire:test -Dtest=TestErpPrjTimesheetAndSettlementStateMachines`（或全量 test）→ 全绿（现有断言校验 APPROVED 可达/非终态，字典补全后继续成立）。
6. e2e（可选，行为面）：`projects-pnl-settlement` spec 保持通过（其用 OPEN，不受新增选项影响）。

KMS（nop-app-kms）：

7. `node tools/ingest-orm.mjs`（ERP_DIR 指向上游）→ 重建 `analyzed/erp-orm/indexes.json`，`erp-prj/project-status` options 变 6 项，无 dangling dict ref。
8. `node tools/check-model-consistency.mjs` → **error=0 warn=0**（MC-06 `fsm-state-value-not-in-dict` 消失），info 计数与基线一致（~3954，允许因字典选项变化产生 info 级微差，但不得新增 warn/error）。
9. `node tools/convergence.mjs --attributed`（或等价收敛命令）→ **problems=0 / keys=0 / attributed=0 / unexplained=0**，exit 0。

## 6. 台账与路线图处置

### `tools/data/convergence-attribution.json` → 必须归零

重写为 **0 findings / 0 keys**：`counts` 全 0（error/warn/problems/keys/attributed/unexplained/erpDefectsAwaitingFix/toolFalsePositive/strategy/declaredPolicy 均 0），`keys: []`、`findings: []`；换新 `runId` 与重算的 `attributionHash`，`schema: convergence-attribution-v1` 不变。该文件是 1:1 台账，上游缺陷消除后唯一 key 失去对应物，必须同步清空，否则与 check-model-consistency 实测（warn=0）失配。

### `docs/roadmaps/erp-analysis-convergence-roadmap.md` WI10 → **保持未勾选**

- 本次裁决消除的是最后一个 `erpDefectsAwaitingFix`，使「问题定义逐类计数为 0」这一半达成（check-model-consistency error=0 warn=0、attribution 0/0）。
- 但 WI10 的 judge() 要求 `strictGate=pass` 且 `unknown=0`，而 `npm run check:coverage` 当前实况 `unknown=52963`、`coverage-check-v1 strictGate=fail`（`node tools/check-coverage.mjs` exit 1）——该门与本缺陷**独立**，本裁决不改变它。
- 处置：更新 :58 的重开原因注记（改为「上游 dict 漂移已于 2026-12-27 裁决补全，MC-06 warn=0，剩 coverage strictGate unknown 归零一项」），checkbox 保持 `- [ ]`，引用本讨论文件；不得勾选。

## 7. 遗留说明

- 本文件为裁决记录（discussion），落地实施与 owner doc（`docs/design/projects/state-machine.md`）同步修订由实施 agent 按本文件 §3/§4/§5/§6 执行。
- A3 裁决文件按隔离要求未读取；若两 agent 结论不一致，以双方证据链提交 lead 仲裁。
