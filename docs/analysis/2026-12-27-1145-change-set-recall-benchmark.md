# 变更集召回基准（git 历史校准，E-8）

> 基准：`docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`（`analysis-benchmark-v1`，5 题）
> 答案记录：`docs/analysis/2026-12-27-1145-change-set-recall-benchmark-answers.md`
> 校准矩阵：`tools/data/change-recall-calibration.json`（15 个固定三元组）
> 测量工具：`tools/change-recall-benchmark.mjs`；预测器：`tools/change-plan.mjs`（WI6，不带 `--calibration`）
> ERP 基线：`/Volumes/data2/app/nop-app-erp` HEAD `c889aab2f`（只读；仅 `git show --name-status --format=` / `git cat-file -e` 读取 committed HEAD 对象）

## 目的

审计 E-8 要求「影响范围有多大」可证伪：输入只给「变更模式 + 主工件名」，由 `change-plan.mjs` 预测 P/D/F，与 erp 真实提交文件集比较，**分别计** D 的召回率（规则决定）与手改文件的召回率（上界受语义限制），并把工具给不出、需要人或 AI 读代码的文件作为残差清单单独输出。两个召回率分母不同，**绝不合并成单一通过率**。

## 15 个校准三元组

来自审计 §1.2 的实测存在集，五类模式各恰好 3 个；跨模式复用同一提交（如 `9b3a1b952`、`b2a2e71e1`、`c460a2df6`）是审计 §1.2 已知事实，每类以不同模式与主工件提问，预测输入与提交内容无耦合。

| 题 | 模式 | commit | 主工件（预测输入） | 提交文件数 |
| --- | --- | --- | --- | --- |
| Q1 | `add-persisted-field` | `7b064d98b` | `ErpMdPartner` | 18 |
| Q1 | `add-persisted-field` | `23b08d0ea` | `ErpMdSubject` | 15 |
| Q1 | `add-persisted-field` | `2944f25ce` | `ErpCsSurvey` | 37 |
| Q2 | `add-state-transition-policy` | `b2a2e71e1` | `ErpCtContract` | 23 |
| Q2 | `add-state-transition-policy` | `60ccdd636` | `ErpAstAsset` | 369（347 `_cases`） |
| Q2 | `add-state-transition-policy` | `9b3a1b952` | `ErpMfgSubcontractOrder` | 23 |
| Q3 | `add-action-processor` | `9b3a1b952` | `ErpMfgSubcontractOrder` | 23 |
| Q3 | `add-action-processor` | `24f270d82` | `ErpHrSalary` | 12 |
| Q3 | `add-action-processor` | `b2a2e71e1` | `ErpCtContract` | 23 |
| Q4 | `override-delta-bean` | `31add582d` | `ErpCsTicket` | 16 |
| Q4 | `override-delta-bean` | `c4fe1859f` | `NopAuthOpLog` | 11 |
| Q4 | `override-delta-bean` | `c460a2df6` | `application.yaml:SoDGuard` | 3 |
| Q5 | `add-config-key-switch` | `bc8de22d3` | `erp-pur.settle-recheck-three-way-match` | 8 |
| Q5 | `add-config-key-switch` | `cd7136755` | `erp-prj.strict-project-start-precheck` | 14 |
| Q5 | `add-config-key-switch` | `c460a2df6` | `erp-common.sod-enabled` | 3 |

## 真值分类规则（确定性、统一、无特例）

对 `git show --name-status --format= <commit>` 的每个文件（排除 `_dump/`、`target/`、`_tmp/`、`node_modules/`、`.git/`），按路径互斥分为三类：

- `D`：含 `/_gen/`；或以 `.xmeta` / `.i18n.yaml` 结尾；或含 `/_templates/` 且以 `.json` 结尾；或以 `/orm/_app.orm.xml` 结尾；或含 `/deploy/sql/` 且含 `/_create_` 且位于 `/mysql/` / `/oracle/` / `/postgresql/` 之一。
- `P`：权威 ORM 声明，basename 匹配 `^model/app-erp-[a-z-]+\.orm\.xml$`。
- `handEdit`：其余全部文件。

`git show --name-status` 的 A/M/D 状态逐文件保留（矩阵值为 `A`/`M`/`D`），分类只看路径，不对任何单个提交调整规则。每提交满足 `P ∪ D ∪ handEdit =` 提交文件全集且互斥。

## 计分口径

- `dRecall = |predictedD ∩ truthD| / |truthD|`；`truthD = 0` 时记 `n/a`，不记 100%。
- `handEditRecall = |(predictedP ∪ predictedD) ∩ truthHandEdit| / |truthHandEdit|`（工具机械预测覆盖到的手改文件占比）。
- `handEditResidual = truthHandEdit \ (predictedP ∪ predictedD)`：必须靠人或 AI 读代码才能知道的文件清单。
- `falsePositives = (predictedP ∪ predictedD) \ (truthP ∪ truthD)`：逐条沿用模式 `attribution` 归因；`predictedP` 中的 `analyzed/*` 证据面路径是预测面引用而非 ERP 文件路径。
- `handSyncedSqlRecall` 单列；`missedD` 逐条列出。
- `--replay Q<n>` 恒 exit 0（数据不可得时如实 `unresolved`），不继承 `change-plan.mjs` 在 `dRecall < 1` 时的 exit 1；不得放宽 D 定义或硬编码提交文件名以提高分数。

## 逐类 `heuristic → measured` 升级判定

模式 `epistemic` 保持 `heuristic`；以下证据供后续独立裁决（owner doc `docs/architecture/analysis-benchmark.md` §`heuristic → measured` Upgrade Evidence 同口径）：

- `add-persisted-field`：D 21/30=70%、手改 6/37=16%。仅 codegen 派生核心具备规则可校准基础（WI6 commit 快照核到 9/9），但 3 个手改同步 SQL 因 `{module}` 路径模板未对齐而漏报、Input/OutputBean 归类待修；暂不升级。
- `add-state-transition-policy`：D 0/2=0%（两提交真值 D=0 记 n/a）、手改 0/412=0%。条件式 `state-dict` 无路径模板，漏 `_app.orm.xml` / `_erp-mfg.i18n.yaml`；不升级。
- `add-action-processor`：D 0/2=0%、手改 0/55=0%。条件式 `auth-label` 无路径模板，行为性落点在 Processor / xbiz `<source>` / 权限 / 测试；不升级。
- `override-delta-bean`：D 0/0=n/a、手改 0/30=0%。无派生家族，delta 层叠属 VFS/IoC 语义；不升级。
- `add-config-key-switch`：D 0/0=n/a、手改 0/25=0%。无派生家族，P 仅返回 `config-keys.json` 证据面路径而非 ERP 声明/消费路径；不升级。

已校准面仅 `add-persisted-field` 的 codegen D 与权威 ORM P（1/1）；553 个手改残差（361 `/_cases` + Processor/BizModel/状态机/Constants/Errors/手写 view/delta XML/SQL 同步/测试）仍属需要人或 AI 读代码的语义面。

## 重基线留痕规则

校准矩阵、模式文件或 `expect` 变更时，按 `docs/architecture/analysis-benchmark.md`「Aggregate Questions And Re-Baselining」：先重跑 replay，再同步更新本记录、基准 JSON 的 `expect`、答案记录的 `Tool` / `Evidence` / `Answer`，并在本文件追加 dated 决策与理由；不得靠缩小分母或复制旧数字粉饰。
