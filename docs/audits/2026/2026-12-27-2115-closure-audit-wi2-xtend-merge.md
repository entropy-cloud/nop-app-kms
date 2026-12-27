# Closure Audit — M1-WI2 xtend 合并引擎与语义视图节点图（2026-12-27 21:15）

- Auditor: aud-wi2-a（独立 closure audit；非 executor exe-wi2-a、非 draft reviewer rev-wi2-a）
- Plan: `docs/plans/dsl-semantic-analysis/2026-12-27-2100-wi2-xtend-merge-plan.md`
- Receipt: `#audit-r1-2026-12-27-2100-wi2-xtend-merge-plan-1-c412d74a`
- Verdict: **pass**, findings=none（零 P0/P1/P2；仅记录性观察见 §6）

## 1. Verify 命令独立复跑（5/5 exit 0）

| key | 命令 | 结果 |
| --- | --- | --- |
| xtend-tests | `node --test tools/tests/xtend-merge.test.mjs` | 27/27 pass, fail 0, exit 0 |
| xtend-conformance | `node tools/xtend-merge.mjs --conformance --erp-root /Volumes/data2/app/nop-app-erp` | `ok:true`, 19/19 checks 全 ok, exit 0 |
| xtend-determinism | `--schema-root …/nop/schema --erp-root … --out tools/data/dsl-semantic-view/xtend-merged-view.json` ×2 | 两次 sha256 `48ef4635b93adfd579e8a1f564ecc59e2bcb1986f177e35aeedb1edcd24ed935` 逐字节一致; runId `73fcfad79a3fce9ebca49df53743f86c02dfb3d5fd2e91c5f136e7353844a5ac`; nodeCount 274; exit 0 |
| doc-checks | `npm run check:docs` | 3 pass / 0 fail, exit 0 |
| plan-status-check | `node tools/plan-status.mjs --check <plan>` | receipt integrity PASS（closure receipt 落笔后复跑 delivery-ready，见 §7） |

Conformance 声称事实逐项命中：erpCommit `c889aab2f`；any-replace 242 / layout-replace 241；唯一差集归因 `ErpMdMaterialCategory.view.xml` lines `71,87` elements `table,table`；delta 32（4 生产）；super-declared 22 = 1 重放 + 3 `UNMODELED(super-base-absent)` + 18 `UNMODELED(delta-layer-ambiguous)`；隐式影子 9；新资源 1；479 个 replace 节点存活重放；`2326/UNMODELED(xpl-generation)/evaluated=0`。

## 2. 交付物核验

- `tools/xtend-merge.mjs`（1006 行）：八算子封闭集与缺省 `merge`（:40-42）；组合表逐项取自 `io.nop.xlang.delta.OverrideHelper.s_mapping`（:8 `combinationSource` 留痕），组合为 null 即 fail-loud（:151）；remove/replace/prepend/append/merge/… 各 case 实现；XPL 生成段 `x:gen-extends`/`x:post-extends` → `UNMODELED(xpl-generation)`（:554-558），`x:post-parse`/`x:config` → `UNMODELED(platform-java-extension)`，无任何 XPL 求值路径；`x:inherit` 仅注释-only，输入携带即 fail-loud（:160-163）；循环/缺失/歧义 v-path、`x:final` 冲突均 fail-loud；`--out` 含 `analyzed` 路径段拒绝 exit 2（测试 `--out refuses any path containing analyzed segment with exit 2 and zero writes` 背书）。
- `tools/tests/xtend-merge.test.mjs`（343 行，27 用例）：覆盖八算子正反例、`<x:super>` 占位、bounded-merge 边界、循环/缺失拒绝、prototype 链、abstract/virtual 清除、key 子序、XPL 登记、determinism、analyzed 拒绝、conformance 形状封闭。
- `tools/data/dsl-semantic-view/xtend-merged-view.json`：单行键排序 JSON（顶层键字母序验证通过）；无任何 `202*- - *T` 时钟戳；节点 274 个，含 `subject`（`vfs:<vpath>` 形态 SubjectId）、`file:line`、`layerChain`、`origin`、`resolvedFrom` 合并链、`unmodeled` 清单；runId 为内容哈希（重跑不变形）。

## 3. WI1 期事实交叉对账

- 241 vs 242：conformance 输出与既有 `layout-override-report.json` 口径一致，唯一差集归因 `ErpMdMaterialCategory.view.xml:71,87` table×2 —— 与 roadmap Corpus Baseline 记载逐字一致。
- 32 `_delta` 拆分算术自洽：22 声明 super = 1 重放 + 3 基缺失 + 18 同层歧义；9 隐式影子 + 1 新资源 = 32 总数闭合（22+9+1=32）。
- 口径偏差裁定（非缺陷）：
  - `x:gen-extends` 2326 vs roadmap 1148：conformance `genExtendsByExtension` 按扩展名全树计数（yaml 779 / xml 406 / xbiz 368 / xjs 368 / xmeta 368 / md 35 / …），roadmap 1148 为起草期另一统计口径（主资源 XML 族）；两者皆真实测量，分母已在视图与 log 如实登记。
  - 22 super-declared vs roadmap「32 全 super」叙述：22 显式 + 9 隐式影子 + 1 新资源的拆分比 roadmap 措辞更精细，方向是收敛而非掩盖。
  - 两处偏差均已在 `docs/logs/2026/12-27.md` record-note 中裁定为口径/历史测量差异，并留 WI3 统一口径的 successor 指针 —— 处置合规。

## 4. 保护面

- `git status`：`analyzed/`、`tools/xdef-metamodel.mjs`、`tools/xdsl-loader.mjs`、`docs/roadmaps/dsl-semantic-analysis-roadmap.md` 零改动；roadmap M1-WI2 checkbox 仍为未勾选（正确：勾选属 roadmap 目标会话）。
- `packages/kms-*` 存在并行会话 diff，但 mtime 均早于本 plan（store.ts 09:54、server.mjs 09:12 vs 工具 21:04），归属并行 analysis-capability-supremacy 会话，非 exe-wi2-a 触碰。
- 未 commit（工作区保持 coordinator 交付语义）。

## 5. Plan 纪律

- 三 Phase 全部 checkbox `[x]`，与实际交付一致；`- Executor: exe-wi2-a` 在位。
- `## Verification` 恰 7 条 `- pass <key> wi2-<phase> exit=0`（5 个键：xtend-tests×3 为真实分相重跑，可接受）。
- Draft Review Record：dispatch `#review-r1-2026-12-27-2100-wi2-xtend-merge-plan-1-9e14c595 to rev-wi2-a` 与 `iteration 1，共识 pass #…9e14c595` 配对完整，审计者/执行者/评审者三方 id 互异。
- Design §2.1/§4.1 修正：`x:inherit` 移出实现清单、改「fail-loud 输入」表述，现在时、与实测一致（diff 仅该两处实质变更）。
- 当日 log 条目在位（含 record-note 三点评估：口径偏差、返工自纠、歧义 successor 裁决点）。

## 6. 观察记录（非 findings）

- `_delta` 同层歧义 18 文件登记为 `UNMODELED(delta-layer-ambiguous)` 属测试 classpath 多根语料固有形态；log 已留「WI3 按模块根分桶解析」裁决点，无需本 WI 处理。

## 7. Closure 后机械门

- 追加 dispatch + accepted 配对 receipt 后复跑 `node tools/plan-status.mjs --check` → receipt integrity PASS、delivery-ready（exit 0）。plan `status: active` 保持（completed 为派生，不写）。
