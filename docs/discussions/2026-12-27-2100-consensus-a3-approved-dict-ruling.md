# Consensus A3 独立裁定：`erp-prj/project-status` 补 `APPROVED` 选项

- 日期：2026-12-27 21:00 (Asia/Shanghai)
- 裁定人：独立共识 agent A3（fresh session，未读取 A1/A2 结论后作出本判断前独立取证）
- 授权：用户已明确批准该业务裁决可由双 agent 共识落地，修改不评估影响面、无保护区延期
- 对象：nop-app-erp 唯一残留 `MC-06/fsm-state-value-not-in-dict` warn

## 1. 裁定：Option A —— 向共享字典 `erp-prj/project-status` 追加 `APPROVED` 选项

**结论：Option A。** 一行纯加性修改；拒绝 Option B 与 Option C。

## 2. 独立取证（全部实读）

1. `module-projects/model/app-erp-projects.orm.xml:30-37`：`erp-prj/project-status` 内联字典仅有 `DRAFT/OPEN/ON_HOLD/COMPLETED/CANCELLED`，无 `APPROVED`。该字典被 6 列引用（`ErpPrjProject.status` ~103、`ErpPrjBudget.docStatus` ~403、`ErpPrjCostCollection.docStatus` ~500、`ErpPrjBilling.docStatus` ~644、`ErpPrjProjectPnl.docStatus` ~767、`ErpPrjProjectSettlement.docStatus` ~826）。
2. `state-machines/generated/ErpPrjProjectSettlementDocumentStateMachine.fsm.xml`：`<state id="APPROVED">` 存在（含 `cancel_APPROVED_to_CANCELLED` 边），`stateProp="docStatus"`。
3. `module-projects/erp-prj-service/.../ErpPrjProjectSettlementDocumentStateMachine.java`：`approveTargetStatus()` 返回 `ErpPrjConstants.DOC_STATUS_APPROVED="APPROVED"`；Javadoc 显式登记 dict-value drift 并写明「dict 补全/rebind 列 successor」——即上游早已把本修法定为 successor 工作。
4. `docs/design/projects/state-machine.md:155,161-162,245,308-309`：drift 是登记在案的既有事实，且 §适用对象三（`ErpPrjCostCollection`）先例同为写 `APPROVED`；设计文档口径 = 字典如实覆盖既有写入。
5. `docs/architecture/entity-state-machine-bean.md`：契约明确 Bean 只建模既有 writer（不改变行为），故修字典而非改 Bean。
6. KMS `tools/check-model-consistency.mjs` MC-06（:816-825）：逐 state value 对照 **ingest 自 ORM 内联 `<dicts>` 的选项集**（`analyzed/erp-orm/projects.json:22` 即该字典），`APPROVED` 不在集合即产 warn。因此只改 `module-projects/model/app-erp-projects.orm.xml` 并重跑 ingest 即可消除该条。
7. **补充发现（Option A 之外的第二落点，须一并处理）**：运行期物理字典 `module-projects/erp-prj-meta/src/main/resources/_vfs/dict/erp-prj/project-status.dict.yaml`（`__XGEN_FORCE_OVERRIDE__` 生成物，`analyzed/erp-orm/dict-inventory.json:1849-1852` 指向）同样缺 `APPROVED`。MC-06 不读它，但不补则 UI 字典筛选层对 `APPROVED` 依旧失效（设计文档 §适用对象三所述「按 dict 筛选层失效」）。mvn 重生成按 `__XGEN_FORCE_OVERRIDE__` 语义应同步该文件；regen 后必须 diff 验证，若生成器未覆盖则手工同步一行（同样纯加性）。

## 3. 精确修改

**主修改** `module-projects/model/app-erp-projects.orm.xml`（当前 ：37 为 `CANCELLED` option 行，:38 为 `</dict>`）：

```xml
            <option code="CANCELLED" label="已取消" value="CANCELLED" i18n-en:label='Cancelled'/>
            <option code="APPROVED" label="已审批" value="APPROVED" i18n-en:label='Approved'/>
        </dict>
```

**派生验证** `module-projects/erp-prj-meta/src/main/resources/_vfs/dict/erp-prj/project-status.dict.yaml`：regen 后确认追加

```yaml
  - label: 已审批
    value: APPROVED
    description:
```

## 4. Option B / C 拒绝理由

- **Option B（新建 `erp-prj/settlement-status` 并 rebind :826）拒绝**：写入值 `APPROVED` 并非结算单私有语义，`ErpPrjCostCollection.docStatus`（:500）经同一共享字典写同一值（§适用对象三先例），同一漂移；rebind 只治标、把一个真实共享域拆成两个字典、还要改列绑定与 meta，违反「一个事实一个面」。且 Java Bean Javadoc 已把 dict 建模锚在 `erp-prj/project-status` 上，rebind 会让 Bean 头注失真。
- **Option C（改 FSM/Java writer）拒绝**：把 `APPROVED` 改成 `COMPLETED` 或删除 FSM 态是伪装通过的行为篡改，与已实现 `doApprove` 双轴同动语义（过账+转固）相悖；FSM XML 是 `tools/extract-state-machines.mjs` 的生成物，改它会破坏 provenance 校验。

## 5. 再生成与验证命令

```bash
cd /Volumes/data2/app/nop-app-erp
mvn clean install -DskipTests        # 增量可 -pl module-projects/model,module-projects/erp-prj-meta,module-projects/erp-prj-dao,module-projects/erp-prj-service -am
# 验证生成的 dict yaml 已含 APPROVED（未生成则手工同步，见 §3）
diff module-projects/erp-prj-meta/src/main/resources/_vfs/dict/erp-prj/project-status.dict.yaml module-projects/erp-prj-meta/target/classes/_vfs/dict/erp-prj/project-status.dict.yaml
npm run extract:state-machines
npm run check:state-machine-proofs
npm run check:flow-report

cd /Volumes/data2/app/nop-app-kms
node tools/ingest-orm.mjs            # 重 ingest erp-orm（projects.json 字典选项集更新）
node tools/check-model-consistency.mjs   # 期望 MC-06 fsm-state-value-not-in-dict = 0
node tools/convergence.mjs           # 期望 error=0 warn=0 unexplained=0 problems=0，exit 0，无 --attributed
node tools/check-coverage.mjs        # 预期仍 strictGate=fail（unknown≈52963 不因本修变化）
```

## 6. 下游预期效果与 WI10 判定

- KMS：MC-06 最后 1 条 warn 消除 → `check-model-consistency` warn=0；`convergence.mjs` 首次达成 `problems=0` 且无需任何 `--attributed` 名单；归因台账 `tools/data/convergence-attribution.json` 的 1 条 `erp-defect-awaiting-fix` 闭环，rebaseline 至 **0 findings**。
- **WI10 保持未勾选 —— 我同意。** WI10 要求「深度问题集全部通过 + 零未解释问题」，勾选前置是 `judge()` 的 `strictGate=pass`，而 `check:coverage` 的 `unknown≈52963` 与本缺陷无关、本修不改变 unknown 计数 → strictGate 仍 fail。删除 attribution 台账条目也不改变这一点。WI10 只能待 coverage unknown 消化后关闭。
- 文档同改（Hard Rule 7）：`docs/design/projects/state-machine.md:308` 的 drift 段与 Java Bean Javadoc 的 drift 注记应随修更新为已裁决；`docs/roadmaps/erp-analysis-convergence-roadmap.md:58` WI10 描述中的 warn=1 现况文字应刷新（checkbox 本身保持未勾）。

## 7. sidecar `tools/state-machine-axis-map.json` 是否需改

**需要。** :12 的 residual 注记 `"ErpPrjProjectSettlementDocumentStateMachine": "documented APPROVED dict-value drift (…); 1 residual business ruling left untouched"` 在裁决落地后即为失实陈述，应随修更新（如改为记录「2026-12-27 dual-agent 共识裁决：共享字典补 APPROVED，drift 已消除」或直接移除该 residual 条目）。:424-427 的 bean/entity/axis/dict 结构性条目本身不变。更新后重跑 `npm run check:state-machine-proofs` + `npm run check:flow-report` 确认 sidecar 一致。

## 8. 一句话结论

**Option A**：`app-erp-projects.orm.xml` 字典 `erp-prj/project-status` 追加一行 `<option code="APPROVED" label="已审批" value="APPROVED" i18n-en:label='Approved'/>`（:37 后），regen 验证生成的 `.dict.yaml` 同步，ingest + check-model-consistency + convergence 收敛至 0，axis-map :12 注记同步刷新；WI10 因 strictGate=unknown 未变而**保持未勾选**。
