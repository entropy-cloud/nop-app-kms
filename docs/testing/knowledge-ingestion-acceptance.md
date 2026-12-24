# ERP knowledge-export/v1 摄取与检索验收（WI19）

- Date: 2026-12-22
- Tool: `tools/ingest-knowledge-export.mjs` v1.0.0（本 WI 新增）
- Source: nop-app-erp `docs/generated/knowledge-export/`（WI18 导出物，schemaVersion `knowledge-export/v1`，sourceCommit `050ea4f00253b856f6fd9b54f77b31247ba255bc`）
- Output: `analyzed/erp-knowledge/`（knowledge.json + indexes.json + gap-registry.json + manifest.json）
- Related: erp `docs/plans/knowledge-evidence-traceability/2026-12-22-1210-1-wi19-kms-ingestion-acceptance.md` · erp `docs/architecture/knowledge-export-envelope.md` · KMS `docs/design/knowledge-surface-epistemics.md` §4.3

## 1. 摄取校验面（消费侧独立重算）

| 校验 | 结果 |
| --- | --- |
| manifest.files[].sha256 ↔ 实际字节（六族） | 6/6 一致 |
| manifest.families count ↔ 实际对象数 | DOC 392 · FEAT 135 · ISSUE 32 · RUN 2 · ANN 5 · TC 268（total 834，一致） |
| 每对象 schemaVersion == knowledge-export/v1 | 834/834 |
| sourceCommit ↔ manifest.sourceCommit | 834/834 |
| contentHash 重算（canonicalJson：键 UTF-8 字节序升序、无空白、sha256 hex64，KMS epistemics §4.3 同口径） | 834/834 一致 |
| 信封键封闭集（id/family/schemaVersion/sourceCommit/provenance/anchors/typedLinks/payload/contentHash） | 无越界键 |
| typedLinks：type ∈ 封闭八型词表；target ∈ 导出 id 全集 | 全部可解析，无 dangling |
| anchors（registry/path/ownerDoc/manifest/spec/sourceFile）→ erp 仓内文件存在性 | 全部存在 |
| anchors featureId → FEAT 全集；entity → analyzed/erp-orm 全集（短名口径） | 全部可解析 |

复跑命令与退出码：

```bash
node tools/ingest-knowledge-export.mjs    # exit 0，violations=0，gaps=0，total=834
```

字节确定性：连续两次摄取，`diff -r` 输出为空（键全排序、不落时钟时间戳）。

## 2. 查询配方实测（直接索引遍历，非 FTS5）

### (a) feature-coverage：按 FEAT id 查 TC / ISSUE / 证据

```
node tools/ingest-knowledge-export.mjs --recipe feature-coverage --id FIN-VOUCHER-001   # exit 0
```

- feature: FIN-VOUCHER-001「会计凭证录入」（status accepted，ownerDoc docs/design/finance/ui-patterns.md）
- testCases（9）: TC-FIN-0001, TC-FIN-0014, TC-FIN-0015, TC-FIN-0018, TC-FIN-0045, TC-FIN-0046, TC-FIN-0047, TC-FIN-0049, TC-FIN-0054
- issues（1）: ISSUE-FIN-0005
- evidenceRuns（1）: RUN-20261222T035614Z-flux

### (b) issue-regression：按 ISSUE id 查回归 TC + evidence RUN

```
node tools/ingest-knowledge-export.mjs --recipe issue-regression --id ISSUE-PUR-0001   # exit 0
```

- issue: ISSUE-PUR-0001（defect，open，critical，affectedFeatures PUR-ORDER-007）
- testCases（1）: TC-PUR-0011（回归用例）
- evidence: TC-PUR-0011 → RUN-20261222T035614Z-flux

### (c) run-evidence：按 RUN id 查归档/录屏指针

```
node tools/ingest-knowledge-export.mjs --recipe run-evidence --id RUN-20261222T035614Z-flux   # exit 0
```

- run: status recorded，commit 01bf2881…，startedAt 2026-12-22T03:56:14.299Z，summary {total 264, passed 242, failed 22, skipped 0}
- pointers: report `docs/testing/e2e-runs/RUN-20261222T035614Z-flux/report.json`；registry `docs/testing/e2e-runs/registry.yaml#RUN-20261222T035614Z-flux`
- evidencedTestCases: 264 条（TC-APS-0002…TC-SAL-0013，即本 run 覆盖的全部证据用例）

三条配方均返回非空合理结果。

## 3. gap-registry

`analyzed/erp-knowledge/gap-registry.json`：本轮 **0 条**未解析锚点/越界链接（八型链接全可解析、文件锚点全存在、featureId/entity 全可解析）。登记面已就位：后续导出若出现 dangling 锚点，将以 `GAPK-anchor-<hash8>` / `GAPK-link-<hash8>` 内容寻址条目进入该文件（watch-only，发现≠缺陷）。既有 `analyzed/erp-orm/gap-registry.json` 与 `docs/reports/model-knowledge-ingestion/gap-registry.json` 不受影响（本通道 gap 独立登记于产出包内）。

## 4. 结论

knowledge-export/v1 摄取通道落地：schema/provenance/hash/anchors/typedLinks 五面校验全绿，产出包确定性可复现，三条检索配方通过。未通过项：无。
