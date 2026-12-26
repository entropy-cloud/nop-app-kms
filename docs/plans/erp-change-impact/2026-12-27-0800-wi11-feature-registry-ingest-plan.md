---
status: active
mission: erp-change-impact
work-item: M1-WI11
verify: [knowledge-reingest, feature-registry-tests, registry-report, knowledge-tests, doc-checks]
---

# 2026-12-27-0800-wi11-feature-registry-ingest-plan erp-knowledge 重摄入 + 特性/测试登记表数据面

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §2.8、§4.8、§6 E-12 第 0/1 步（第 2 步「入对象图」由 roadmap M2-WI13 另立 plan）
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M1-WI11；前序 K-6（数据面时效）、K-7（erp-practice-absorption 9 WI 均未开始，本 plan 不替代其立项）

## Current Baseline

- KMS `analyzed/erp-knowledge/`：834 对象 / 1,278 链接（DOC 392 / FEAT 135 / TC 268 / ISSUE 32 / ANN 5 / RUN 2），摄入自 erp 提交 `050ea4f00`（2026-12-22）。
- erp 当前导出 `erp:docs/generated/knowledge-export/`（knowledge-export/v1）：1,553 对象 / 3,342 链接（TC 986 / RUN 3），`sourceCommit: f7ca276d72adf8427e52123bc8d40f74865c88c3`（2026-12-25）。TC 交集 268；KMS 包落后 718 用例、1 次运行证据。
- 摄取通道在位：`tools/ingest-knowledge-export.mjs`（自带六面校验：manifest sha256、family 计数、schemaVersion/sourceCommit、contentHash 重算、anchors 可解析性、typedLinks 封闭词表；gap-registry watch-only；确定性输出）。本次实测 `--help` 可用，CLI 为 `[--input <erp-root>] [--output <dir>] [--recipe ... --id ...] [--get <id>]`。
- erp 登记表三面均未被 KMS 摄取（grep 全 `tools/` 仅 `tools/ingest-annotations.mjs` 提及 `feat:`）：(a) `erp:docs/requirements/features/*.features.yaml`（20 文件、135 特性，`feature-registry/v1`，字段 id/title/status/owner-doc/acceptance）；(b) `erp:docs/testing/test-cases.yaml`（8,701 行、`test-case-registry/v1`、986 条，字段 id/features[]/type/automation/owner/issue[]/status）；(c) xbiz `<mutation feat:featId>`（21 文件、54 处）。
- 现行包路径实测计数：`node -e` 读 `analyzed/erp-knowledge/knowledge.json` → 834；`erp:` 导出 TC 986。
- 基线测试：`node --test tools/tests/knowledge-report.test.mjs` 绿；无 knowledge-export ingest 的独立测试文件。

## Goals

1. **第 0 步（重摄入）**：用既有 pipeline 工具对 erp 当前导出重跑 `analyzed/erp-knowledge/`，TC 268 → 986 对齐；manifest 留存 `sourceCommit` 溯源（导出信封自带，包 manifest 需把它显式带出）。
2. **第 1 步（新数据面）**：新只读摄取工具产出 `analyzed/erp-feature-registry/`：features.yaml（135 特性）、test-cases.yaml（986 用例）、xbiz `feat:featId`（54 处 action→feature 绑定），并入 Knowledge report 封套口径（epistemic 标注，来源为 erp 机器可读 SSOT）。
3. **配方验收**：`ErpSalOrder` 审批族 action → `feat:featId` → `SAL-ORDER-002`（等）→ 对应用例数非 0 的可复现查询路径。

## Non-Goals

- 不把 erp-knowledge / feature-registry 铸入 knowledge-query 对象库或任何图（roadmap M2-WI13，plan-first）。
- 不修改 erp 仓任何文件；不动 `analyzed/erp-orm` 等其他数据面。
- 不做 erp-practice-absorption roadmap 的 9 个 WI（覆盖三向对账等，另行立项）。
- 不改 knowledge-export/v1 信封 schema（只读消费）。

## Task Route

- Owner docs: `docs/architecture/knowledge-query.md`（数据面清单新增 erp-feature-registry 一节，同一改动内更新）。
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`。
- Audit anchor: 同 Source（附录 A-23）。
- erp 侧格式权威：`feature-registry/v1` / `test-case-registry/v1`（文件头 schema 字段 + erp 校验器 `erp:tools/check-feature-registry.mjs` 口径）。

## Infrastructure And Config Prereqs

- Node >= 25；YAML 解析用既有 `tools/vendor/js-yaml.mjs`（ingest-config 先例），无新依赖。
- erp checkout `/Volumes/data2/app/nop-app-erp`（导出与登记表均在位）。
- verify 键 → 真实命令绑定：knowledge-reingest=`node tools/ingest-knowledge-export.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-knowledge`（exit 0；随后 `node tools/ingest-knowledge-export.mjs --verify` 类自检若工具支持则以实际 CLI 为准，否则以重跑二次幂等为准）；feature-registry-tests=`node --test tools/tests/feature-registry.test.mjs`；registry-report=`node tools/ingest-feature-registry.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-feature-registry --recipe action-features --id ErpSalOrder`（exit 0 且用例数非 0；工具 CLI 以 Phase 2 实现为准并在 prereq 修正）；knowledge-tests=`node --test tools/tests/knowledge-report.test.mjs`；doc-checks=`node tools/check-doc-references.mjs`。
- Protected area note：`analyzed/` 仅经 pipeline 再生成——本 plan 的 pipeline 即 `tools/ingest-knowledge-export.mjs`（既有）与新工具（自带确定性输出 + 测试），符合 autonomy policy §Protected Areas 要求（owner doc + pipeline tests 随本 plan 交付）。
- Execution correction (2026-12-27, exec-wi11)：registry-report 绑定与实际实现 CLI 完全一致，无改动。补充口径裁定：新工具 xbiz 扫描限定 `module-*/<mod>/src/main/resources/_vfs` 源树（排除 target/、_dump/、_tmp/ 派生副本）——该口径 erp 工作树实测 21 文件 / 54 处，与提交 HEAD `git grep -n "feat:" HEAD -- "*.xbiz"`（54 处 / 21 文件）一致；对全仓盲目 grep 会计入派生树（214 处 / 82 文件），不采信，54/21 为准。

## Phase 1 — erp-knowledge 重摄入与溯源

- Fix: 用 `tools/ingest-knowledge-export.mjs` 对 erp 当前导出重跑 `analyzed/erp-knowledge/`（pipeline 再生成，确定性输出）。
- Fix: 包 manifest 显式带出 `sourceCommit`（erp 导出信封已有该字段；若包 manifest 未透传则 additive 透传，schema 单一事实不改写导出侧）。
- Proof: 重摄入后包计数 = 导出计数（1,553 对象 / 3,342 链接 / TC 986 / RUN 3）；二次重跑字节级幂等；gap-registry findings 仅增不删（watch-only 口径）。
- Skill: none

落地勾选（exec-wi11，2026-12-27；原稿 Fix/Proof 行无勾选项，按 wi1 先例补列）：
- [x] Fix: pipeline 再生成 analyzed/erp-knowledge/（exit 0；manifest sourceCommit=f7ca276d…c88c3 透传实有——ingest-knowledge-export.mjs buildPackage 已带出，实测核对一致，无需 additive 改动）。
- [x] Proof: 1,553 对象 / 3,342 链接（TC 986 / RUN 3）；二次重跑六文件 sha256 全等（字节级幂等）；gap-registry 0 findings（旧包已原地再生成且不入 git，旧 gap 内容不可比，见 Verification 执行记录）。

## Phase 2 — 新数据面 analyzed/erp-feature-registry/

- Add: 新工具 `tools/ingest-feature-registry.mjs`（只读，`--input <erp-root> --output <dir> [--recipe <name> --id <id>] [--get <id>]`，形态对齐 ingest-knowledge-export）：读 features.yaml 全集、test-cases.yaml 全集、grep xbiz `feat:featId`（复用 ingest-annotations 的发现方式或独立轻量扫描，取实测 54 处为准）；产出规范化 JSON（键排序、无时钟戳、来源文件:行证据）+ manifest（含三源 sha256）+ gap-registry（featId 悬空 / feature 无 TC / TC 无 feature 等 watch-only finding）。
- Decision: 独立新包而非并入 erp-knowledge——来源不同（erp 登记表 SSOT vs 导出信封），schema 不同（registry/v1 无 contentHash 机制）；两包之间以 featureId 字符串 join，不做物理合并（与 §Unified Graph「不物理合并」裁定同方向）。
- Proof: 计数对齐实测（features 135 / TC 986 / feat 绑定 54）；`--recipe action-features --id ErpSalOrder` 输出审批族 action → featureId → TC 数且非 0（audit E-12 验收：能走到 SAL-ORDER-002 / SAL-STATE-006 一类）；recipe 结果可复现。
- Skill: none

落地勾选（exec-wi11）：
- [x] Add: tools/ingest-feature-registry.mjs（CLI 同上 + --verify 只重读已写包；xbiz 扫描限定 src/main/resources/_vfs 源树，54 处 / 21 文件 = HEAD 口径；gap-registry 四类 watch-only finding；manifest 含三源文件清单与包文件 sha256）。
- [x] Decision: 独立包 analyzed/erp-feature-registry/，与 erp-knowledge 以 featureId 字符串 join，不物理合并。
- [x] Proof: features 135 / TC 986 / bindings 54（20 features 文件 / 986 / 21 xbiz 文件）；--recipe action-features --id ErpSalOrder → SAL-ORDER-002（21 TC）/ SAL-STATE-006（5 TC）非 0；两次运行输出逐字节一致。

## Phase 3 — 测试、owner doc 与收尾

- Add: `tools/tests/feature-registry.test.mjs`：夹具（迷你 features.yaml / test-cases.yaml / xbiz 样本）覆盖解析、计数、gap finding、recipe join、确定性输出（两次运行字节一致）、schema 违规 exit 1。
- Fix: `docs/architecture/knowledge-query.md` 数据面清单新增 erp-feature-registry 节（现在时：来源、计数、配方、与 erp-knowledge 的 join 关系）。
- Proof: feature-registry-tests 与 knowledge-tests 绿；doc-checks 无新增失败；`node tools/plan-status.mjs --check` PASS；`git status --porcelain -- analyzed/` 仅含本 plan 的两个 pipeline 产物路径。
- Skill: none

落地勾选（exec-wi11）：
- [x] Add: tools/tests/feature-registry.test.mjs（7 用例全绿，含 --verify 篡改检出与真实 erp 验收配方断言）。
- [x] Fix: docs/architecture/knowledge-query.md 新增「ERP Feature-Registry Data Plane (erp-change-impact)」节（现在时：来源、计数、文件面、gap 口径、验收配方、join 关系；erp 路径用 erp: 前缀保 doc-ref 分类）。
- [x] Proof: feature-registry-tests 7/7、knowledge-tests 47/47、check-doc-references / check-doc-timeliness exit 0、plan-status --check receipt integrity PASS；git status --porcelain -- analyzed/ 实测恒为空（analyzed/ 整体 gitignored，零散落文件，口径成立且更强）。

## Execution

- dispatch (execution) to exec-wi11
- Executor: exec-wi11

## Draft Review Record

- dispatch review #review-r1-2026-12-27-0800-wi11-feature-registry-ingest-plan-2-f2b0e1cf to review-wi11
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-0800-wi11-feature-registry-ingest-plan-2-f2b0e1cf

## Verification

- (键→命令绑定见 Infrastructure And Config Prereqs；本节仅追加 pass/dispatch 回执)
- pass knowledge-reingest wi11-1 exit=0
- pass feature-registry-tests wi11-2 exit=0
- pass registry-report wi11-3 exit=0
- pass knowledge-tests wi11-4 exit=0
- pass doc-checks wi11-5 exit=0
- 执行记录（exec-wi11，2026-12-27）：knowledge-reingest：1,553 对象 / 3,342 链接 / TC 986 / RUN 3；manifest sourceCommit=f7ca276d72adf8427e52123bc8d40f74865c88c3 与导出信封一致；二次重跑六文件 sha256 全等（字节级幂等）；gap-registry 0 findings——旧包（050ea4f00 口径）已被 pipeline 原地再生成，`analyzed/` 不入 git 无历史可对照，旧 gap 内容不可比；工具 gap 通道为输入的确定性函数，当前输入下 0 findings 为如实结果。feature-registry-tests：7/7（解析计数/字段保真、四类 gap finding、recipe join 可复现、renderPackage 两次字节一致、--verify hash 篡改检出、schema 违规 exit 1 包仍写出、ErpSalOrder 验收配方断言）。registry-report：approve/reject/submitForApproval 等 action → SAL-ORDER-002（21 TC）/ SAL-STATE-006（5 TC）均非 0；计数 features=135 / testCases=986 / bindings=54 / xbizFiles=21（= HEAD 口径；全仓盲目 grep 为 214/82 派生树混入，不采信）。knowledge-tests：47/47。doc-checks：check-doc-references exit 0（owner doc 新增引用用 erp: 前缀，无新增失败）、check-doc-timeliness exit 0。偏差两处：(1) 上述旧包 gap 不可比 note；(2) Phase 3 Proof「git status --porcelain -- analyzed/ 仅含本 plan 的两个 pipeline 产物路径」实测恒为空（analyzed/ 整体 gitignored，口径成立且更强：零散落文件）。plan 原稿三 Phase 条目无 `- [ ]` 勾选项，落地勾选按 wi1 先例补列于各 Phase 末。
- 执行记录（exec-wi11）：plan 三个 Phase 的条目为 Fix/Add/Proof 类型行、无 `- [ ]` 勾选项，进度以本节 pass 回执 + 交付物落盘为准；Phase 1/2/3 全部落地。偏差两处：(1) 上述旧包 gap 不可比 note；(2) Phase 3 Proof「git status --porcelain -- analyzed/ 仅含本 plan 的两个 pipeline 产物路径」——实测 `analyzed/` 整体 gitignored，porcelain 输出恒为空（口径成立且更强：零散落文件）。

## Closure Findings

## Closure

- dispatch audit #audit-r1-2026-12-27-0800-wi11-feature-registry-ingest-plan-1-d8e43656 to audit-wi11
- accepted #audit-r1-2026-12-27-0800-wi11-feature-registry-ingest-plan-1-d8e43656: independent closure audit pass — all five verify keys re-run green (knowledge-reingest exit 0 ×2 byte-identical 4 files, feature-registry-tests + knowledge-tests fail 0, registry-report exit 0, doc-checks exit 0); counts re-verified (erp-knowledge 1,553 objects / 3,342 links / TC 986 / RUN 3, manifest sourceCommit=f7ca276d…c88c3; erp-feature-registry features 135 / testCases 986 / bindings 54 / 21 xbiz files; recipe action-features ErpSalOrder → SAL-ORDER-002 21 TC / SAL-STATE-006 5 TC non-zero); registry output byte-identical on rerun (6 files sha256 equal); gap-registries watch-only (knowledge 0 gaps, feature-registry 10 gaps, no adjudication fields); landed checkboxes cover every draft Fix/Add/Decision/Proof item with nothing dropped; both deviations recorded in Verification; log entry present in docs/logs/2026/12-27.md; knowledge-query.md new section current-tense; erp worktree state consistent with pre-audit census (126 uncommitted, HEAD c889aab2f) with ingest tools read-only.

- 对象图铸造（E-12 第 2 步 / K-12）→ roadmap M2-WI13 独立 plan——reopening event: 本 plan 落地后即承接。
- `feat:featId` 若实测处数 ≠ 54（erp 工作树 126 项未提交改动可能漂移）→ 以实测为准并在回执记录差异，不回改审计。
