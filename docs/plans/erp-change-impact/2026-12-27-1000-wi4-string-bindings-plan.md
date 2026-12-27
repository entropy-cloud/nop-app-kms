---
status: active
mission: erp-change-impact
work-item: M2-WI4
verify: [binding-tests, binding-report, binding-dangling, binding-determinism, doc-checks]
---

# 2026-12-27-1000-wi4-string-bindings-plan xbiz `<source>` / view url 字符串绑定边

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §1.3 M5/M6、§6 E-4；裁决 `docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md`（allow-with-conditions）
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M2-WI4；owner doc `docs/architecture/knowledge-query.md` §String-Binding Edges

## Current Baseline

- 裁决已落文（2026-12-27，双 agent 共识 allow-with-conditions）：仅字面量级提取、unresolved 显式、additive 派生边表、逻辑只在离线摄取工具、不进 `packages/kms-search`、不重建 nop-code 能力、xlib `<source>` 不在范围。
- `analyzed/erp-assembly/`（只读输入）：`actions.json`（xbiz 声明 220：name/kind/permissions/argCount/line，**不含 `<source>`**）、`beans.json`（103 文件、1,678 声明、bean id）。
- `analyzed/erp-feature-registry/`（只读输入）：`bindings.json` 已含 54 处 xbiz `feat:featId` 绑定（per-file，action 字段可为 null）——本 plan **不重扫** feat 属性，feature→action 边由既有 bindings join 生成（裁决「不重复建边」的单一事实原则）。
- `analyzed/erp-codegraph/`（只读输入）：symbols/calls/inheritances 供 bean id → class → 方法（继承上溯，声明类型口径 = upper）解析。
- 审计实测口径（committed HEAD）：xbiz `inject(` 141 处 / 122 个不同目标（全部为已注册 bean id）；view 引用的审计口径为**全部 xml**（含 `_gen`）：`@mutation:` 2,121 处、`@query:` 1,884 处（`@query:` 口径排除一个 test fixture：`app-erp-all/src/test/.../test-flux-complex.view.xml`）；本工具提取范围为**手写 view（非 `_gen`）**，draft review 实测非 `_gen` 口径为 `@mutation:` 281 / `@query:` 45——两套口径并行：审计全 xml 数字仅作交叉核对，提取与悬空验收以非 `_gen` 口径为准；`ErpSalOrder.xbiz#approve` 的 `<source>` 链：`inject('…ErpSalOrderApproveProcessor')` → bean → `approve` → `validateTransitionForApprove` → `assertCanApprove`（Java 图最后一跳）。
- erp 工作树有 126 项未提交改动：计数验收一律采用 committed HEAD 口径（`git grep` 于 HEAD），工作树实测差异按 WI11 先例入回执。

## Goals

1. 新只读工具 `tools/ingest-string-bindings.mjs` 产出 `analyzed/erp-string-bindings/`：四类边（action→bean、action→action、view-control→action、feature→action），逐边带来源 file:line、`provenance`、`epistemic`，unresolved 显式。
2. join 解析层：action→bean（经 `beans.json` bean id）与 bean→class→方法（经 codegraph + inheritances 上溯，upper 口径），使 §3 S2 入口链可由工具完整打印。
3. 验收数字：inject 解析率报告 + 未解析清单；手写 view（非 `_gen`）`@mutation:` 悬空数 = 0（committed HEAD 口径；全 xml 审计数字 2,121/1,884 仅作交叉核对）；ErpSalOrder approve 链贯通输出。

## Non-Goals

- 不解析 XPL/Java 语义；不做启发式补边；不改既有 analyzed/ 包 schema；不进 `packages/kms-search`。
- 不做统一工件图（WI5）、不做查询服务接线（WI9）；不重扫 `feat:featId`（join erp-feature-registry）。
- 不读 xlib `<source>`（裁决明示不在范围）。

## Task Route

- Owner docs: `docs/architecture/knowledge-query.md` §String-Binding Edges（已落裁决；数据面清单在本 plan 内补充 erp-string-bindings 包一行，同一改动）。
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`。
- Audit anchor: 同 Source（附录 A-18）。

## Infrastructure And Config Prereqs

- Node >= 25，无新依赖（XML 用既有解析方式对齐 ingest-assembly；YAML 不涉及）。
- 输入数据面在位：`analyzed/erp-assembly/`、`analyzed/erp-feature-registry/`、`analyzed/erp-codegraph/`；erp checkout 只读（字符串提取直接读 erp 文件，committed HEAD 口径计数用 `git grep`/`git show` 于 HEAD）。
- verify 键 → 真实命令绑定：binding-tests=`node --test tools/tests/string-bindings.test.mjs`；binding-report=`node tools/ingest-string-bindings.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-string-bindings --recipe entry-chain --id ErpSalOrder`（exit 0 且链输出贯通；工具 CLI 以 Phase 1 实现为准并在 prereq 修正）；binding-dangling=`node tools/ingest-string-bindings.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-string-bindings --check-dangling`（prereq 修正落地：工具实现 `--check-dangling` 模式——重扫手写 view（非 `_gen`）的 `@mutation:`/`@query:` 引用并对 actions.json 断言悬空数 = 0，悬空 > 0 时 exit 1 并逐条打印）；binding-determinism=`node tools/ingest-string-bindings.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/wi4-det-1 && node tools/ingest-string-bindings.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/wi4-det-2 && diff -r _tmp/wi4-det-1 _tmp/wi4-det-2`（prereq 修正落地：同输入双次落盘后 `diff -r` 断言字节一致，exit 0）；doc-checks=`node tools/check-doc-references.mjs`。
- Protected area note：`analyzed/erp-string-bindings/` 为本 plan 新 pipeline 产物（工具自带确定性输出 + 测试），符合 Protected Areas（owner doc + pipeline tests 随 plan 交付）。

## Phase 1 — 摄取工具与四类边

- [x] Add: `tools/ingest-string-bindings.mjs`（只读，`--input <erp-root> --output <dir> [--analyzed <dir>] [--recipe <name> --id <id>] [--check-dangling] [--verify]`，形态对齐 ingest-knowledge-export / ingest-feature-registry）：解析 erp xbiz（`<mutation>`/`<action>` 的 name/kind、`<source>` 存在性、`inject('X')`、`thisObj.invoke("X")` 字面量、行号）；解析手写 view（非 `_gen`）的 `@mutation:`/`@query:` 引用（file:line）；feature→action 边 join `analyzed/erp-feature-registry/bindings.json`（不重扫）。确定性输出（键排序、无时钟戳）+ manifest（per-file sha256）+ gap-registry（watch-only 四类：unresolved inject 目标、悬空 view 引用、invoke 目标不在 beans、feature-join-unmatched）。（执行注：view 引用解析三级平台规则闭集 `resolutionTier`——`xbiz-declared` / `bizmodel-annotation`（`<Entity>BizModel` codegen 命名约定 × codegraph `@BizMutation`/`@BizQuery` 导出）/ `codegen-crud`（biz-gen 闭集，以 `_<E>.xbiz` 含 `DefaultBizGenExtends`+`forEntity="true"` 字面量为门）——逐边标注可过滤，未落入任一级才记悬空；x actions.json 仅 220 条手写动作（M5 三处声明的 BizModel 一腿与 M7 继承 CRUD 不在其中），单级解析不可能达到悬空 0 验收。）
- [x] Decision: feature→action 边由 `bindings.json` join 生成——54 条中 `action` 非空的 35 条直接成边（per featureId 55 条边）；`action: null` 的 per-file 绑定（实测 19/54）按 file/entity 对 `actions.json` 的同文件声明动作**确定性展开**为多条 feature→action 边，`via:'feat-attr-file-expanded'`（区别于直接边的 `'feat-attr'`），展开不中的入 gap-registry 第四类 `feature-join-unmatched`（实测 15 条——其动作面在 BizModel 侧，不在 actions.json 同文件声明内，不启发式补边，裁决条件 2）。
- [x] Decision: 边 schema 每条 `{type, from, to, via, file, line, provenance:'string-binding', epistemic:'measured', unresolved?:true}`——provenance 恒 string-binding（裁决条件 5）；`epistemic` 对实测提取边为 measured，join 生成的 feature→action 继承 bindings 来源口径。替代方案（并入 erp-assembly 包新增字段）被否：裁决要求 additive 独立边表、不改既有包 schema。
- [x] Proof: 对 committed HEAD 产出计数双口径核对：inject 141/122（xbiz 全量，工作树实测 = HEAD，Δ0/0）；`@mutation:` 281（Δ0）/ `@query:` 44（工具 src/main 源树口径；committed HEAD 非 `_gen` 45 行含 1 行 test fixture `app-erp-all/src/test/.../test-flux-complex.view.xml:42`，在工具扫描面之外，Δ-1 已入 report.json.drift 并逐字解释，全 xml 交叉核对 2,121 / 1,884）；二次重跑字节一致（binding-determinism）。
- Skill: none

## Phase 2 — join 解析与验收链

- [x] Add: 解析层：action→bean join `beans.json`（bean id 精确匹配）；bean.id→class（codegen 约定 FQCN）→ 该类方法及父类方法（codegraph symbols + inheritances 上溯，`approx: upper`）；`--recipe entry-chain --id <entity>` 输出「view 按钮 → xbiz action → `<source>` → inject bean → Processor 方法 → 守卫方法」的贯通链（闭包内同名方法虚分派上界展开，claims 守卫首达即记）。
- [x] Proof: `--recipe entry-chain --id ErpSalOrder` 打印 approve 完整链至 `assertCanApprove`（`module-sales/erp-sal-service/.../ErpSalOrderApprovalStateMachine.java:55`，complete=true；5 个审批族动作全链贯通——submitForApproval/withdrawApproval 守卫为缩短命名 `assertCanSubmit`/`assertCanWithdraw`，命中名如实记录）。
- [x] Proof: inject 解析率报告：141 行 / 122 目标，121 解析（beans.json 1,646 app bean id）；unresolved 1 个目标 `nopWorkflowManager`（4 条边）——平台层 bean（entropy nop-wf-core wf-core.beans.xml 注册），不在 erp app bean 索引内，按裁决条件 2 逐条入 gap-registry（watch-only），不猜；手写 view（非 `_gen`）`@mutation:`/`@query:` 悬空数 = 0（325 条 view-action 边三级解析全命中；`--check-dangling` exit 0）。
- Skill: none

## Phase 3 — 测试、owner doc 与收尾

- [x] Add: `tools/tests/string-bindings.test.mjs`：夹具覆盖五模式提取、gap 四类、view 引用（三级解析 + `_gen` 排除）、feature join（直接边 / file-expanded 展开 / unmatched）、`--verify` 防篡改、确定性输出、schema 违规 exit 1、`--check-dangling` 悬空 exit 1、entry-chain 贯通（5/5 绿）。
- [x] Fix: `docs/architecture/knowledge-query.md` 数据面清单补「ERP String-Bindings Data Plane (erp-change-impact WI4)」节（现在时：来源、边类型、三级解析口径、与 erp-feature-registry 的 join 关系）。
- [x] Proof: binding-tests / doc-checks 绿（exit 0 ×5，见 Verification 回执）；`node tools/plan-status.mjs --check` receipt integrity PASS；log 记录 + record-note 评估（见 docs/logs/2026/12-27.md）。
- Skill: none

## Execution

- dispatch (execution) to exec-wi4
- Executor: exec-wi4

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1000-wi4-string-bindings-plan-2-4515a0e3 to review-wi4
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-1000-wi4-string-bindings-plan-2-4515a0e3

## Verification

- (键→命令绑定见 Infrastructure And Config Prereqs；本节仅追加 pass/dispatch 回执)
- pass binding-tests wi4-1 exit=0
  - `node --test tools/tests/string-bindings.test.mjs` 5/5：五模式提取、gap 四类、view 三级解析、feature join 三形态、entry-chain 贯通、确定性双跑字节一致、--verify 防篡改 + schema 违规 exit 1、--check-dangling 悬空 exit 1
- pass binding-report wi4-2 exit=0
  - `node tools/ingest-string-bindings.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-string-bindings --recipe entry-chain --id ErpSalOrder`；approve 链贯通 `assertCanApprove` @ ErpSalOrderApprovalStateMachine.java:55，5/5 动作 complete=true；包 636 边 = action-bean 141 + action-action 90 + view-action 325 + feature-action 80
- pass binding-dangling wi4-3 exit=0
  - `node tools/ingest-string-bindings.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-string-bindings --check-dangling`；danglingViewRefs=0；325 条 view 引用三级解析全命中：xbiz-declared 144 / bizmodel-annotation 126 / codegen-crud 55
- pass binding-determinism wi4-4 exit=0
  - `… --output _tmp/wi4-det-1 && … --output _tmp/wi4-det-2 && diff -r _tmp/wi4-det-1 _tmp/wi4-det-2` 双次落盘 diff -r 字节一致；`--verify` 对落地包 exit=0
- pass doc-checks wi4-5 exit=0
  - `node tools/check-doc-references.mjs` 357 active docs（含新增 owner doc 节的引用面）；check-doc-timeliness exit=0

## Closure Findings

## Closure

- dispatch audit #audit-r1-2026-12-27-1000-wi4-string-bindings-plan-1-6f0f25b6 to audit-wi4
- accepted #audit-r1-2026-12-27-1000-wi4-string-bindings-plan-1-6f0f25b6: independent closure audit PASS — all five verify keys re-run green (tests 5/5, entry-chain reaches assertCanApprove @ErpSalOrderApprovalStateMachine.java:55, danglingViewRefs=0, double-run diff -r byte-identical + --verify ok, doc checks exit 0); package facts re-measured at erp HEAD c889aab2f (636 edges = action-bean 141 / action-action 90 / view-action 325 / feature-action 80, gap-registry 109 = unresolved-inject 4 + invoke-target-missing 90 + feature-join-unmatched 15 + dangling-view-ref 0, tiers 144/126/55 per-edge labeled, manifest sha256 ok); ruling conditions verified against tool source (literal-only, no XPL eval/Java parsing, unresolved never guessed, xlib and packages/kms-search untouched); the plan-unspecified three-tier view-action resolution is a recorded deviation (plan Phase 1 note, binding-dangling receipt, log, owner doc) and is judged acceptable — every view ref literal is measured, tier-2/3 consume only existing data faces (actions.json, nop-code annotation export, literal codegen gate), each edge carries a distinct filterable resolutionTier and is never presented as xbiz-declared (minor residual: epistemic stays uniformly 'measured'; tier differentiation rests on resolutionTier, which satisfies the ruling's epistemic/matchKind filterability condition).

## Deferred But Adjudicated

- 计数漂移：erp 工作树未提交改动可能使实测计数 ≠ committed HEAD 审计口径 → 以 committed HEAD 为验收口径，工作树差异双口径入回执（WI11 先例）——reopening event: erp HEAD 变更后重跑即得新口径。
