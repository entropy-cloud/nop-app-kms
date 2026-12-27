---
status: active
mission: dsl-semantic-analysis
work-item: M1-WI1
verify: [xdef-tests, xdef-authority-load, xdef-std-domain-catalog, doc-checks, plan-status-check]
---

# 2026-12-27-1915-wi1-xdef-metamodel-plan xdef 元模型加载器与 std domain 注册表（M1-WI1）

> Source: `docs/design/nop-dsl-semantic-analysis.md` §2.1/§4.1；`docs/roadmaps/dsl-semantic-analysis-roadmap.md` M1-WI1
> Related: `tools/xdsl-loader.mjs`（子集原型）、`tools/xml-loose.mjs`、`docs/analysis/2026-12-27-1030-xdef-param-return-normalization-analysis.md` 附录 A（117 `.xdef` 实测命令）

## Current Baseline

- 权威元模型：entropy `/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema/` 实测 **117 个 `.xdef`**（排除 `_dump`/`_tmp`/`target`，复算命令见前述分析附录 A）；`xdef.xdef` 顶层声明见 :27-70（`xdef:version`、`xdef:default-extends`、`xdef:transform`、`xdef:transformer-class`、`xdef:bean-package`、`xdef:parser-class`、`xdef:check-ns`、`xdef:prop-ns`、`xdef:allow-unknown-std-domain`、`xdef:base`、`xdef:model-name-prop`、`xdef:model-version-prop`、`xdef:parse-for-html`、`xdef:parse-keep-comment`），`XDefNode` 片段声明 :46-70（`xdef:id`/`name`/`ref`/`value`/`body-type`/`unique-attr`/`key-attr`/`order-attr`/`mandatory`/`ref-resolved`/`allow-multiple`/`support-extends`/`default-override`/`internal`/`deprecated`/`unknown-attr`/`bean-*`/`xdef:check-*`）。
- **现有 `tools/xdsl-loader.mjs` 是子集原型**：`loadXdefModel` (:126) 仅支持 `xdef:define`/`xdef:ref` 子集与 11 个 `TYPE_SPECS` (:29-32)；`IGNORED_ATTR_PREFIX = ['x:', 'xmlns', 'xdef:']` (:27) 与 `isIgnoredAttr` (:34-36) 忽略全部 `x:*` 与多数 `xdef:*` 元属性；无 std domain 注册表、无 `xdef:default-extends`、无 `x:validated`/`x:dump` 识别。
- 本 WI **新建独立 xdef 元模型加载器**，不破坏 `xdsl-loader.mjs` 既有子集行为（既有 `tools/tests/*` 回归绿）。
- 基线验证（真实）：`npm run check:docs` 绿；`pnpm -C packages/kms-search test` 808/797 pass/11 skip/0 fail；`node tools/plan-status.mjs --check <plan>` receipt integrity PASS。

## Goals

1. 新建 `tools/xdef-metamodel.mjs`：只读加载 117 权威 `.xdef`，产出确定性 `XDefinition` / `XDefNode` 元模型（含根属性、`xdef:define` 命名片段、`xdef:ref` 声明、std domain 声明、解析选项与 `file:line`），封闭键集、键排序、无时钟戳。
2. 新建 std domain 注册表：从 `XplStdDomainHandlers` / `StdDomainRegistry` 概念导出受支持的 domain 清单与分类（primitive / enum / xpl / struct / custom），并记录未知 domain 的 `UNMODELED(unknown-std-domain)` 处理，不猜型。
3. 识别 `x:validated` / `x:dump` 预合并快速通道输入（登记，不做合并；合并归 WI2），并在元模型输出中标注 `xdef:transform`/`xdef:parser-class`/`x:post-parse`/`x:config` 为 `UNMODELED(platform-java-extension)`。
4. 117/117 全量加载与确定性测试，产出 `tools/data/dsl-semantic-view/xdef-catalog.json`（键排序、无时间戳、pipeline 测试随 WI）；不写 `analyzed/`。

## Non-Goals

- 不实现 `x:extends`/`x:override`/`_delta` 合并（WI2）；不实现 P1–P8 原语绑定（WI3）；不改 `xdsl-loader.mjs` 既有行为；不改 `packages/kms-search`；不写 `analyzed/`；ERP/entropy 只读。

## Task Route

- Type: `implementation-only change`（新建只读元模型工具 + 确定性目录）
- Owner Docs: `docs/design/nop-dsl-semantic-analysis.md` §2.1（若发现权威 xdef 属性遗漏则同步更新，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读 entropy `/Users/abc/app/nop-entropy-wt/nop-entropy-master`；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`。
- verify 键 → 真实命令绑定：
  - `xdef-tests` = `node --test tools/tests/xdef-metamodel.test.mjs`
  - `xdef-authority-load` = `node tools/xdef-metamodel.mjs --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/xdef-catalog.json`（断言 117/117 加载、`parseErrors=0`、两次重跑逐字节一致）
  - `xdef-std-domain-catalog` = `node tools/xdef-metamodel.mjs --std-domains`（输出封闭 domain 分类与未知域 `UNMODELED` 计数）
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-27-1915-wi1-xdef-metamodel-plan.md`

## Phase 1 — XDefinition / XDefNode 元模型加载

Targets: `tools/xdef-metamodel.mjs`, `tools/tests/xdef-metamodel.test.mjs`
Skill: none

- [x] Add: `tools/xdef-metamodel.mjs` 只读解析 117 `.xdef`（复用 `tools/xml-loose.mjs`），产出封闭 `XDefinition` 结构（根属性、解析选项、`xdef:define` 命名片段、`xdef:ref` 声明、`file:line`、`sourcePath`）；`xdef:transform`/`xdef:parser-class`/`x:post-parse`/`x:config` 标 `UNMODELED(platform-java-extension)`；确定性排序与无时间戳。
- [x] Proof: `xdef-tests` 夹具断言 `xdef.xdef` 根 14 个 `xdef:*` 属性与 `XDefNode` 片段关键属性解析正确；`xdef-authority-load` 117/117 全量 exit 0、`parseErrors=0`、重跑字节一致。
Exit Criteria:
- [x] 117/117 权威 xdef 可加载且确定性；未实现扩展显式 `UNMODELED`。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 2 — std domain 注册表与预合并输入识别

Targets: `tools/xdef-metamodel.mjs`, `tools/tests/xdef-metamodel.test.mjs`
Skill: none

- [x] Add: std domain 注册表（从权威 xdef 中实际声明的 domain 与已知平台 domain 分类导出：primitive/enum/xpl/struct/custom），未知域标 `UNMODELED(unknown-std-domain)` 不猜型；识别 `x:validated`/`x:dump` 预合并快速通道标记（不做合并，交 WI2）。
- [x] Proof: `xdef-tests` 断言已知域分类、未知域拒绝/标注、`x:validated`/`x:dump` 登记；`xdef-std-domain-catalog` exit 0。
Exit Criteria:
- [x] domain 分类封闭且可复算；预合并快速通道仅登记不合并。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 3 — 输出目录与回归

Targets: `tools/data/dsl-semantic-view/xdef-catalog.json`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: 落确定性 `tools/data/dsl-semantic-view/xdef-catalog.json`（含 sourceHead/117 计数/runId 内容哈希），并附 pipeline 测试。
- [x] Fix: owner doc §2.1 若实测发现 xdef 根属性或 domain 清单遗漏则同步（现在时）；当日 log 追加含 record-note 评估。
Exit Criteria:
- [x] `xdef-tests` / `xdef-authority-load` / `xdef-std-domain-catalog` / `doc-checks` / `plan-status-check` 全 exit 0；`analyzed/` 与 `xdsl-loader.mjs` 既有行为零改动。
- [x] 目录文件确定性、owner doc 与日志对齐。

## Execution

- Executor: exe-wi1-b

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1915-wi1-xdef-metamodel-plan-1-3f8a1c2e to rev-wi1-a
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1915-wi1-xdef-metamodel-plan-1-3f8a1c2e
  - 冷启动核验：117 权威 xdef、`xdef.xdef:27-40` 根 14 个 `xdef:*` 属性、`xdsl-loader.mjs` 子集事实、5 个 verify 键真实命令绑定、`npm run check:docs` 与 `pnpm -C packages/kms-search test`（808 pass/11 skip/0 fail）均与计划一致；WI1 范围未泄漏 WI2/WI3，3 阶段单一结果面，Anti-Slacking 与 `tools/data/dsl-semantic-view/` + pipeline 测试要求符合 `ai-autonomy-policy.md`。

## Verification

- pass xdef-tests wi1-phase1 exit=0
- pass xdef-authority-load wi1-phase1 exit=0
- pass xdef-std-domain-catalog wi1-phase2 exit=0
- pass doc-checks wi1-phase3 exit=0
- pass plan-status-check wi1-phase3 exit=0

## Closure

- dispatch audit #audit-r1-2026-12-27-1915-wi1-xdef-metamodel-plan-1-7c1d9a4e to aud-wi1-a
- accepted #audit-r1-2026-12-27-1915-wi1-xdef-metamodel-plan-1-7c1d9a4e: pass by aud-wi1-a — 独立复跑 5/5 verify exit 0（117/117、parseErrors=0、重跑 sha256 `817407f7…` 逐字节一致、8/8 tests、五类封闭 std domain + unknownCount=5 UNMODELED、doc-checks、receipt integrity PASS）；交付物无 WI2/WI3 泄漏、`--out analyzed` 拒绝 exit 2；`analyzed/`、`tools/xdsl-loader.mjs`、`docs/roadmaps/` 零改动（`packages/kms-*` 改动均为当日早于本 WI 的其他 plan 既有未交付变更，非本 executor 所为）；exe-wi1-a→exe-wi1-b 双写事故经 lead 仲裁后合并态自洽且 5 命令全绿，归属清晰。
## Deferred But Adjudicated

### x:gen-extends / x:post-extends XPL 生成宏的有效父节点

- Classification: `watch-only residual`
- Why Not Blocking Closure: WI1 只建立 xdef 元模型与 std domain；XPL 宏生成父节点属 WI2 xtend 合并引擎的显式 `UNMODELED(xpl-generation)` 边界，WI11 平台侧事实导出可进一步收敛。
- Successor Required: `yes`（WI2 显式登记 UNMODELED，WI11 可选收敛）
