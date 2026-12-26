---
status: active
mission: erp-change-impact
work-item: M1-WI3
verify: [config-tests, config-no-consumer-report, config-yaml-defaults, doc-checks]
---

# 2026-12-27-0720-wi3-config-surface-fixes-plan 配置面修补（E-11）

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §2.3、§6 E-11
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M1-WI3

## Current Baseline

- `tools/ingest-config.mjs`（正则扫 Java + YAML，`buildConfigSurface`）产出 433 键 / 995 消费方（constant 963 / use 27 / literal 5）/ 50 候选 / 861 错误码（audit 实测；`analyzed/erp-config/config-keys.json` 为只读现行包）。
- 三个缺口（audit §2.3）：(a) 56 个键零消费方，数据面里有这个事实但没有任何报告把它当 finding（抽验 3 个为真死键，其余未裁定）；(b) `applicationDefaults` 对全部 433 键为空——YAML 通道存在（`applicationYamls` 收集、`yamlKeys` leaf 解析，`tools/ingest-config.mjs:133-134,466-476`）但没接进键记录；(c) 消费方只有 `file:line:symbol`，无调用上下文。
- 消费 `analyzed/erp-config/` 的报告面：`tools/convergence.mjs` 等只读 MC 族，无 config 专项检查。
- 基线测试：`node --test tools/tests/`（config 相关夹具在 `tools/tests/fixtures/`）绿。

## Goals

1. 新增 `config-key-no-consumer` 检查：零消费键逐条输出，先排除「内联声明即读取点」的工具口径情形，产出 `check-report-v1` 形态的报告（不写 `analyzed/`）。
2. 修 YAML 默认值通道：`applicationDefaults` 能读 `application.yaml`（区分「应用默认值」与「测试覆写」，测试 yaml 不进 defaults）。
3. 消费方附调用上下文：每个 consumer 标注所在方法名与角色分类（Processor / Job / 配置访问器 accessor / 其他），纯文本行定位，不解析 Java 语义。

## Non-Goals

- 不重写 `analyzed/erp-config/` 现行包（protected；检查工具只读消费）。
- 不解析 Java 语义、不引入代码图以外的源码解析；不动键 schema 的既有字段含义（只 additive）。
- 不做 E-2/E-3（另 WI）。

## Task Route

- Owner docs: `docs/architecture/knowledge-query.md`（配置面描述若提及 defaults/消费方口径，需同步）。
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`。
- Audit anchor: 同 Source（附录 A-16、A-19）。

## Infrastructure And Config Prereqs

- Node >= 25，无新依赖。
- 数据面在位：`analyzed/erp-config/`（只读）；检查若需源码上下文，直接对 erp checkout 只读 grep（`/Volumes/data2/app/nop-app-erp`）。
- 夹具沿用 `tools/tests/fixtures/` 形态。

## Phase 1 — config-key-no-consumer 检查工具

Targets: `tools/check-config-keys.mjs`（新增）, `tools/tests/`（config 相关测试文件）
- [x] Add: `tools/check-config-keys.mjs`（只读，输入 `--data analyzed/erp-config [--source <erp-root>] [--json] [--report <file>]`）：列出零消费键；对每键可选地以源码 grep 复核「声明行 = 唯一行」情形并标注裁定候选（dead-key / inline-read / non-java-consumer 三分类，人裁定的 finding 不自动判死）。
- [x] Decision: 检查对 56 个键不自动判「死」——输出三分类候选 + 证据行，裁定归 convergence attributed 名单（与既有归因纪律一致）。
Exit criteria:
- [x] Proof: 对现行数据面跑出 56 键清单，其中 audit 抽验的 3 键（`erp-ast.depreciation-cron`、`erp-aps.default-scheduling-mode`、`erp-b2b.asn.auto-match-retry-interval`）在「源码仅声明处」复核下归 dead-key 候选。
- [x] Proof: 报告过 `check-report-v1` schema 校验。
- Skill: none

## Phase 2 — YAML 默认值通道修复 + 消费方上下文

Targets: `tools/ingest-config.mjs`, `tools/tests/`（config 相关测试文件）
- [x] Fix: `buildConfigSurface` 的 yaml 合并段：application yaml 的 leaf 值在键形匹配时写入 `applicationDefaults`；`src/test/` 下的 yaml 只记 `testOverrides`，不进 defaults；`config-keys.json` 字段含义在工具头注更新（schema additive）。
- [x] Fix: consumer 记录 additive 增加 `method`（所在方法签名行首）与 `role`（Processor/Job/accessor/other，按类名/方法名后缀与包路径分类，标注 `heuristic`）。
Exit criteria:
- [x] Proof: 夹具测试覆盖 application/test yaml 分流与 role 标注且全绿。
- [x] Proof: 对真实数据面验证 defaults 非空键数与 erp 的 `application.yaml` 实测一致——显式 `node tools/ingest-config.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/erp-config-wi3 --verify`（真实 CLI 需显式 `--input` 才会同时写入并 verify；`--output` 显式指向 `_tmp`，未写 `analyzed/`），统计取自 `_tmp` 后即弃。
- Skill: none

## Phase 3 — 测试与文档同步

Targets: `tools/tests/config-keys-check.test.mjs`（新增或并入既有）, owner docs（grep 后确定）
- [x] Add: `tools/tests/config-keys-check.test.mjs`（或并入既有 config 夹具测试）覆盖零消费清单、三分类、yaml 分流、role 标注、环与边界（键无声明、多声明）。
- [x] Fix: owner doc 同步（同 Phase 2；若无引用则记录 No owner-doc update required 于回执）。
Exit criteria:
- [x] Proof: `node --test tools/tests/`（config 相关文件）绿。
- [x] Proof: `node tools/check-doc-references.mjs` 无新增失败。
- Skill: none

## Execution

- dispatch (execution) to exec-wi3
- Executor: exec-wi3

## Draft Review Record

- dispatch review #review-r1-2026-12-27-0720-wi3-config-surface-fixes-plan-2-7fd36c3d to review-wi3
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-0720-wi3-config-surface-fixes-plan-2-7fd36c3d

## Verification

- (verify 键 → 真实命令：config-tests=`node --test tools/tests/`（以 Phase 3 实际测试文件集合为准）；config-no-consumer-report=`node tools/check-config-keys.mjs --data analyzed/erp-config --json`（exit 0，finding 候选清单入报告）；config-yaml-defaults=Phase 2 dry-run 命令（`node tools/ingest-config.mjs` 以其实际 CLI 为准，输出到 `_tmp`，不写 `analyzed/`）；doc-checks=`node tools/check-doc-references.mjs`)

- pass config-tests exec-wi3-20261227-a1 exit=0
  - 实际命令：`node --test tools/tests/ingest-config.test.mjs tools/tests/config-keys-check.test.mjs tools/tests/report-schema.test.mjs`（config 相关集合，24 pass / 0 fail）。注：`tools/tests/` 全量套件在本 checkout 有 13 个与 config 无关的既有失败（缺 analyzed 数据面/夹具，stash 对照确认与本 WI 无关），按计划的 config 相关口径计。
- pass config-no-consumer-report exec-wi3-20261227-a2 exit=0
  - 实际命令：`node tools/check-config-keys.mjs --data analyzed/erp-config --source /Volumes/data2/app/nop-app-erp --json`（exit 0；56 键全部三分类候选：dead-key=46 inline-read=9 non-java-consumer=1；报告落 `_tmp/wi3-config-no-consumer.json`，schema=check-report-v1）。audit 抽验 3 键（erp-ast.depreciation-cron / erp-aps.default-scheduling-mode / erp-b2b.asn.auto-match-retry-interval）在源码复核下均为 dead-key 候选（仅声明行命中）。
- pass config-yaml-defaults exec-wi3-20261227-a3 exit=0
  - 实际命令：`node tools/ingest-config.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/erp-config-wi3 --verify`（exit 0，status=complete；totals.keys=433 与现行包一致、yamlKeys=0、yamlTestOverrides=0）。erp checkout 20 个 main `application.yaml` 实测 KEY_RE leaf = 0（无 `src/test/` application.yaml）→ defaults 非空键数 0 = 实测 0，一致；yaml 通道行为由夹具证明（defaults=1、testOverrides=2）。`_tmp/erp-config-wi3` 统计后已弃。
- pass doc-checks exec-wi3-20261227-a4 exit=0
  - 实际命令：`node tools/check-doc-references.mjs`（exit 0，349 active docs）+ `node --test tools/tests/check-doc-references.test.mjs`（0 fail）。

## Closure Findings

## Closure

- dispatch audit #audit-r1-2026-12-27-0720-wi3-config-surface-fixes-plan-1-9c41bd7e to audit-wi3
- accepted #audit-r1-2026-12-27-0720-wi3-config-surface-fixes-plan-1-9c41bd7e: closure audit PASS (audit-wi3, independent of exec-wi3/exec-wi3b/review-wi3) — verify keys re-run live: config-tests 24/0 绿；config-no-consumer-report exit 0，56 零消费键全部三分类（dead-key=46 inline-read=9 non-java-consumer=1，报告落 `_tmp/wi3-audit-no-consumer.json`，schema=check-report-v1），3 个抽验键均为 dead-key 候选；config-yaml-defaults exit 0（`--output _tmp/wi3-audit-config --verify`，未写 `analyzed/`）；doc-checks exit 0。行为抽验：`--report` 拒绝 `analyzed/`（exit 2）；工具仅输出候选不判死（CLASSIFICATIONS + candidate:* reason）；yaml 分流与 method/role/roleBasis:heuristic 由 `tools/tests/ingest-config.test.mjs` 夹具证明；`git status -- analyzed/` 干净（数据面未动）。owner-doc `knowledge-query.md` :143-145 与实现对齐（yaml main 源域限定 + testOverrides、consumer method/role heuristic、check-config-keys 零消费三分类检查面，current-tense）；Deferred owner-doc 条目 adjudicated landed、Phase 3 owner-doc 项已勾选；全计划无未勾选在scope项；log 条目在 `docs/logs/2026/12-27.md`；`plan-status --check` receipt integrity PASS。

## Deferred But Adjudicated

- 56 键的逐条最终裁定（dead vs 口径）归 convergence attributed 流程——reopening event: 本 WI 报告落地后人裁。

### owner doc 同步（Phase 3 owner-doc 项）— 已落地（adjudicated: landed 2026-12-27）

- Classification: `out-of-scope improvement`（当时本会话被禁止编辑该文件；后续由独立执行会话按下列清单补写完毕）
- Resolution: `docs/architecture/knowledge-query.md` 已按下述三条清单落地（yaml 通道 main 源域限定 + `testOverrides[]`、consumer 行 additive `method`/`role`（heuristic）、`tools/check-config-keys.mjs` 只读零消费三分类候选检查面），全部 current-tense；Successor 义务已解除。
- 原 Successor Required: `yes` — reopening event（已满足）：`knowledge-query.md` 编辑权释放后按下述清单补写：
  1. §Declarations and consumers（约 :144）：consumer 行新增 additive 字段描述——`method`（最近方法签名名，无方法体时省略）与 `role`（Processor/Job/accessor/other，`roleBasis: 'heuristic'`，按类名/方法名后缀与包路径分类，非 Java 语义解析）。
  2. §Config key grammar（约 :143）：yaml 通道限定 main 源域——`src/test/` application.yaml 的 leaf 只进 `testOverrides[]`（不进 defaults、不进键数）；无键匹配的 test-yaml leaf 计入 `totals.yamlTestOverrides` 并诊断 `test-yaml-override-without-key`。
  3. 新增检查面一行：`tools/check-config-keys.mjs`（只读，`--data analyzed/erp-config [--source <erp-root>] [--json] [--report <file>]`），输出 check-report-v1 零消费键三分类候选（dead-key/inline-read/non-java-consumer），不自动判死，裁定归 convergence attributed；`--report` 拒绝写 `analyzed/`。
