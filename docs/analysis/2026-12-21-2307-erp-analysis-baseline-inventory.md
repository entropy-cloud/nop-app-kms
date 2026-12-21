# 2026-12-21-2307 erp 分析基线清单（WI1）

> Roadmap: `docs/roadmaps/erp-analysis-convergence-roadmap.md` E0-WI1。
> 用途：本 roadmap 的所有收敛计数以本记录为基线。重跑命令在 §1，数字在 §2–§7，归因队列在 §8。
> 被分析对象：`/Volumes/data2/app/nop-app-erp`，HEAD `4af084be3`（2026-12-21T22:47+08:00）。分析工具：本仓 HEAD `57b8514`。

## 1. 输入与重跑命令

```bash
cd /Volumes/data2/app/nop-app-kms
ERP=/Volumes/data2/app/nop-app-erp
node tools/ingest-orm.mjs --input "$ERP" --output analyzed/erp-orm
node tools/ingest-model.mjs --input "$ERP" --output analyzed/erp-model
node tools/ingest-annotations.mjs --input "$ERP" --output analyzed/erp-annotations --orm analyzed/erp-orm
node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --report analyzed/erp-model/consistency-report.json
XDEF=$ERP/_dump/nop-app/nop/schema/biz/state-machine.xdef
find $ERP/state-machines -name '*.fsm.xml' | sort > _tmp/wi1/models.txt
while read -r m; do node tools/fsm-check.mjs "$XDEF" "$m" 2>/dev/null | grep '^FAIL' | sed 's/  \[.*//'; done < _tmp/wi1/models.txt | sort | uniq -c | sort -rn
node tools/census.mjs --erp-dir "$ERP" --entropy-dir /Volumes/data2/app/nop-entropy --out _tmp/wi1/census.json
```

## 2. 产物规模（ingest 实测）

- **ORM**：19 modules、481 entities、7619 fields、293 dicts、1208 relations（`analyzed/erp-orm`）。
- **Model**：736 meta/view/biz 文件、368 entities（三面齐全）、9000 meta fields、7550 grid cols、17026 layout fields、2752 layout groups、220 declared actions、**0 diagnostics**（`analyzed/erp-model`）。
- **Annotations**：5 records，`status: violations`，2 条 dangling-anchor（见 §5）。

## 3. 一致性检查（check-model-consistency）

总计 **3920** findings：error **43**、warn **1360**、info **2517**。

| 数量 | severity | check/code |
| --- | --- | --- |
| 1250 | warn | MC-01/label-mismatch |
| 1170 | info | MC-01/label-substring-mismatch |
| 656 | info | MC-05/audit-insert-info |
| 655 | info | MC-05/audit-update-info |
| 110 | warn | MC-05/readonly-mandatory-conflict |
| 43 | error | MC-01/unknown-view-field |
| 36 | info | MC-01/custom-view-field |

上一轮（陈旧快照，2026-12-21 22:45 前后）为 3927，其中 1 条 `MC-02/missing-field`（`ErpAstCipProgressBilling.paymentDate`）。**重跑后该条消失**：erp 源 orm 中本就有 `PAYMENT_DATE` 列，旧快照落后于 erp HEAD。因此上一轮登记的 staleness 假设得到证实，该条不是 erp 缺陷。

## 4. fsm 判定（107 个状态机）

- 模型数 **107**，FAIL 行 **64**，退出码为 1 的模型 62。
- 按 check：`P3 终态封闭` 44、`P1 可达性` 18、`P4 无困局（可终结）` 1、`P2 无死锁` 1。
- 这些 FAIL 的类别分型（工具口径 vs 真实模型缺陷）是 E2-WI7 的工作，本记录只给计数。

## 5. annotations 违规

- `docs/annotations/ct.annotations.yaml:ANN-CT-001`：`dangling-anchor entity="ErpCtContract" not in erp-orm entity union`。
- `docs/annotations/fin.annotations.yaml:ANN-FIN-001`：`dangling-anchor entity="ErpFinVoucher" not in erp-orm entity union`。
- 另外 `review.status=pending share 1`（report-only，不阻塞）。
- 待归因：注释里用的是短名（`ErpCtContract`）而 ORM 实体并集是 FQ 名（`app.erp.ct.dao.entity.ErpCtContract`）——是 erp 注释数据的问题，还是工具应解析短名，需看 annotation schema 与 erp 约定后判（WI2 队列）。

## 6. 普查（census，nop-census-v1）

| repo | kind | count |
| --- | --- | --- |
| nop-app-erp | state-machine | 107 |
| nop-app-erp | task | 0 |
| nop-app-erp | wf | 4 |
| nop-app-erp | xbiz | 736 |
| nop-entropy | state-machine | 2 |
| nop-entropy | task | 163 |
| nop-entropy | wf | 84 |
| nop-entropy | xbiz | 446 |
| _tmp | state-machine | 2 |

hypotheses：H1–H5、H7 verified=true；**H6 verified=false**（不可判定，按设计登记）。

## 7. gap-registry（重跑后）

7 gaps：`GAP-retrieval`、`GAP-cross-consistency`、`GAP-dimension-xmeta-view-api`、`GAP-axis-acctSchemaId`、`GAP-axis-posted`、`GAP-axis-ui-visibility`、`GAP-axis-tenant`。

## 8. 基线结论与归因队列（下一轮起）

基线问题计数：**error 43**（14 个实体）、**annotations 违规 2**、**fsm FAIL 64**（待分型）、warn 1360（待分型）、info 2517（默认不是问题）。

43 条 unknown-view-field 按实体（entity: field1, field2, ...）：

```text
app.erp.cs.dao.entity.ErpCsTicket: autoResolve, batchInfo, defectDescription, materialId, quantity, resolution, severity
app.erp.fin.dao.entity.ErpFinAccountingPeriod: reason
app.erp.fin.dao.entity.ErpFinBudgetScenario: newFiscalYear, rule, strategy, targetScenarioId
app.erp.fin.dao.entity.ErpFinReconciliation: previewBody
app.erp.fin.dao.entity.ErpFinVoucher: balanceBadge, previewBody, quickTemplate
app.erp.fin.dao.entity.ErpFinVoucherTemplate: previewTemplate
app.erp.hr.dao.entity.ErpHrEmployee: effectiveDate, employeeId, handleContract, targetDepartmentId, targetPositionId, targetSuperiorId
app.erp.mfg.dao.entity.ErpMfgCostRollupLine: laborBand, materialBand, overheadBand, subcontractBand
app.erp.mfg.dao.entity.ErpMfgSubcontractOrder: destWarehouseId, receivedQty, sourceWarehouseId
app.erp.mfg.dao.entity.ErpMfgWorkOrder: completedQty, workOrderProgress
app.erp.pur.dao.entity.ErpPurInvoice: copyFromReceive
app.erp.pur.dao.entity.ErpPurReceive: copyFromOrder
app.erp.sal.dao.entity.ErpSalDelivery: copyFromOrder
app.erp.sal.dao.entity.ErpSalInvoice: copyFromDelivery
```

归因顺序（WI2）：先 annotations 2 条（源文件小、可直接对照 erp schema），再 43 条 view fields（每条判 `tool-false-positive` 或 `erp-defect` 并附源文件证据）。
