# 现有产物归类审计（M0-WI2）

- 日期：2026-12-21
- 计划：`docs/plans/knowledge-surface/2026-12-21-1236-wi2-classification-audit-plan.md`
- 归类权威：`docs/design/knowledge-surface-epistemics.md` §2–§3（本记录只取证，不改判据）
- 登记面：`docs/design/knowledge-surface-epistemics.md` §5（门禁消费面）与 §6（现有产物归类）
- 性质：审计记录。只读观测既有工具与工件，不改任何工具行为、阈值、severity 策略或退出码。

## 0. 方法与图例

每条输出一行，六个字段齐全：

| 字段 | 含义 |
| --- | --- |
| producer | 产出位置（源码 file:line；工件路径） |
| shape | 输出形态（字段/封闭集/文本行） |
| consumer | 仓内可核实的消费方；外部消费方（CI、erp 仓、KMS 摄取）在 blocks 或证据中注明 |
| blocks | 是否进入阻塞面（gate / exit / halt），以及依据位置 |
| class | `proved \| measured \| heuristic \| judged` 之一（§2 封闭集） |
| evidence | 可复核证据：源码位置、真实样本字段、测试断言名、运行命令结果 |

规则：

- **`unprovable` 不是类别**：它只作为 `measured` 的 `state` 限定，或 check 的 `NOT-APPLICABLE` / `VACUOUS-BY-CONSTRUCTION` verdict 加 `reason`（§2）。本记录中它只出现在 class 的 `state:` 限定与 verdict 列。
- 归类按 §3 程序：从 `proved` 开始逐条测 §2.1 四准入，第一个通过即停；否则有确定算法 → `measured`；否则可解释、可校准的排序/模式识别 → `heuristic`；否则 `judged`。每个非显然结论都在 §12 Decisions 记录 choice / alternatives / residual risk。
- 一行一个类别。同一产物的多面拆成多行；不把 severity、verdict、原生 status 混进 class。
- class 描述**陈述本身**的认识论性质，不描述 severity 或通道。`judged` 的 severity 政策可以消费一个 `measured` finding，这两件事分属不同行。
- `blocks` 只记录是否进入阻塞面。门禁合规性（非 `proved ∧ exact` 是否阻塞）统一登记在 owner doc §5 的消费面登记，不在每行重复裁决；本记录 §13 只给合规摘要。
- scope：类别随 scope 变化时必填（§3）。本记录中 fsm-check 的 control 层与 extended 层分别标 scope。

## 1. 观测记录（真实运行）

全部命令在仓库根执行（golden 在其包目录），Node v25.3.0，pnpm 10.28.2。未运行任何 `KQS_GOLDEN_UPDATE=1`。

| # | 命令 | 实测输出 |
| --- | --- | --- |
| O1 | `pnpm -C tools/wiki-gen test` | exit=0；`tests 155 / pass 155 / fail 0 / cancelled 0 / skipped 0`，duration 11243 ms |
| O2 | `pnpm -C tools/ingest-pipeline test` | exit=0；`tests 115 / pass 115 / fail 0`，duration 8831 ms |
| O3 | `node --test tools/tests/census.test.mjs` | exit=0；`tests 11 / pass 11 / fail 0`，含 `CLI: 空语料 exit 1（零输出即失败）` 与 `CLI: 参数错误 exit 2` |
| O4 | `node tools/check-model-consistency.mjs --self-test` | exit=0；`self-test: 35/35 assertions passed` |
| O5 | `cd tools/knowledge-query && node --test tests/golden.test.ts` | **exit=1**；`tests 2 / pass 1 / fail 1`；失败断言 `legacy routes match the frozen golden contract` → `legacy contract drift on health`（详见 §9） |
| O6 | `node tools/fsm-check.mjs <entropy state-machine.xdef> /Volumes/data2/app/nop-app-erp/state-machines/ct-contract.fsm.xml` | exit=0；C0s/S/C0/C0b/P0/P1/P2/P3/P4 PASS 或 NOT-APPLICABLE，`P5 NOT-APPLICABLE(no-shadow-candidates)`，`总计失败项: 0` |
| O7 | `node tools/fsm-check.mjs --extended <xdef> /Volumes/data2/app/nop-app-erp/state-machines/sal-approval.fsm.xml` | exit=0；E1–E5 全部 `NOT-APPLICABLE(nondomain:ctx)`，`warns=11`，`总计失败项: 0` |

O6 的完整判定行：

```text
== /Volumes/data2/app/nop-app-erp/state-machines/ct-contract.fsm.xml
PASS  C0s stateValueType 已声明
NOT-APPLICABLE(no-expressions)  S 表达式解析+语义（AST 级）
PASS  C0 initial 指向已声明状态
PASS  C0b 迁移目标指向已声明状态
PASS  P0 迁移 id 全局唯一
PASS  P1 可达性
PASS  P2 无死锁
PASS  P3 终态封闭
PASS  P4 无困局（可终结）
NOT-APPLICABLE(no-shadow-candidates)  P5 确定性（守卫遮蔽）

总计失败项: 0
```

O7 的 WARN 行（逐字，注意渲染层出现了 `WARN  WARN` 双前缀）：

```text
WARN  UNSUBMITTED#submit_SUBMITTED.invoke: 非白名单方法 .submit()
WARN  WARN  E1 守卫完全（extended，析取恒真或显式吞没）: unprovable(nondomain:ctx) — declared ApprovalContext
WARN  WARN  E1 守卫完全（extended，析取恒真或显式吞没）: unprovable(nondomain:entity) — declared ErpSalOrder
...（E2–E5 同形，ctx/entity 各一条）
warns=11
```

已提交判定报告样本（`analyzed/erp-orm/check-reports/state-machine-proofs.json`，gitignored 数据平面）实测：`models 107 / checks 1070 / PASS 787 / FAIL 64 / NOT-APPLICABLE 213 / VACUOUS-BY-CONSTRUCTION 6 / uniqueIds 10 / subjects 107`；`summary = {total:107, pass:787, fail:64, na:213, vacuous:6, loadFailures:0}`。与 plan Baseline 一致。

## 2. fsm-check 判定家族

producer：`tools/fsm-check.mjs`、`tools/fsm-lib/report.mjs`、`tools/graph-proofs.mjs`、`tools/fsm-lib/evaluator.mjs`、`tools/fsm-lib/semantics.mjs`。

| id | 输出 | producer | shape | consumer | blocks | class | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F1.1 | C0s `stateValueType 已声明` | `tools/fsm-check.mjs:122-130` | check `{id, verdict: PASS\|FAIL, approx: exact, polarity: safety, message, assumptions:[...]}`，经 `tools/fsm-lib/report.mjs:33-76` 收纳 | `renderReport`、`summary.fail`、退出码 | 是：FAIL → `summary.fail` → exit 1（`fsm-check.mjs:346-350`） | `proved` | 源码；假设「stateValueType 由调用方 xdef 声明钉死」写在 assumptions；反例 = 无该声明的模型；O6 PASS |
| F1.2 | S 表达式解析+语义（S1 守卫类型 / S2 标识符 / S3 方法白名单 / S4 赋值目标 / S5 状态字面量） | `tools/fsm-check.mjs:53-90,132-172` | 单条 check：`PASS` / `FAIL`（message = 前 6 条 finding）/ `NOT-APPLICABLE(no-expressions)` | `renderReport`、`summary.fail`、退出码 | 是：FAIL → exit 1 | `measured` | 非 proved 的理由：`isBoolTyped` 把任意 ident/member/call 当布尔（`fsm-check.mjs:45-51`），白名单是调用方策略（`:96-98`），AST 子集解析器的假设未机器可读枚举，好坏依赖策略。O6 `NOT-APPLICABLE(no-expressions)`；O7 PASS |
| F1.3 | C0 / C0b / P0–P5 control 图性质 | `tools/graph-proofs.mjs:46-193`，经 `tools/fsm-check.mjs:178-185` 装配 | check 四态 + `approx`（exact/over/under）+ `polarity` + `witness`；assumptions 折进 message（`report.mjs:59-61`） | 同上 | 是：FAIL → exit 1 | `proved`，scope = control 层（给定归一化图） | `graph-proofs.mjs:1-28` 声明五性质对图精确；`docs/design/fsm-proof-toolchain.md` §6 control 层；P1 有守卫边时 `approx: over` 仍是 proved（§2.1：approx 是 proved 内部轴）；O6 全 PASS/NA |
| F1.4 | inferred-final 改标：P2/P3/P4 的 PASS → `VACUOUS-BY-CONSTRUCTION(inferred-final)` | `tools/fsm-check.mjs:195-207` | check，`verdict: VACUOUS-BY-CONSTRUCTION`，`reason: inferred-final`，`approx: under` | 同上 | 否：vacuous 不计 fail | `proved`（同一陈述的 under 近似；scope = inferred-final 模型） | 源码；`docs/design/fsm-proof-toolchain.md` §8 现行口径（WI4） |
| F1.5 | extended E1 守卫完全 / E2 死迁移 / E3 首匹配遮蔽 / E4 may-reachable / E5 终态吸收（含开边） | `tools/fsm-lib/evaluator.mjs:257-528`，经 `tools/fsm-check.mjs:187-191` 接线（`--extended`） | check 四态；`approx` exact（E1–E3/E5）或 over（E4）；`assumptions = EXT_ASSUMPTIONS`（`evaluator.mjs:194-198`） | 同上 | 是：E1/E2/E3/E5 FAIL → exit 1；E4 FAIL 同 | `proved`，scope = extended 层（显式有限域：boolean 或 `valueSet`） | 有限域显式枚举（`evaluator.mjs:227-240`）；`docs/design/fsm-proof-toolchain.md` §6：域内与显式状态判定一致；O7 因 `ctx/entity` 非域而全部 NA，不冒充 PASS |
| F1.6 | `unprovable` 分型：`nondomain:<var>`、`domain-too-large`、`no-transitions`、`no-final-state`、`no-shadow-candidates`、`guard-completeness-swallowed` | `tools/fsm-lib/evaluator.mjs:299-345,417-433`；`tools/graph-proofs.mjs:68,80,123,135,165,182` | `NOT-APPLICABLE(reason)` 或 `VACUOUS-BY-CONSTRUCTION(reason)`；**不是类别** | `renderReport`；不计 pass | 否 | `measured`（state: `unprovable`；check 形态时是 verdict + reason，按 §2 第一段） | owner doc §2；O6/O7 的 NA 行；`fsm-proof-toolchain.md` §8 unprovable 映射（WI9） |
| F1.7 | WARN 明细 + `warns=N` | `tools/fsm-check.mjs:335-344`；warns 来自 `fsm-check.mjs:71,75` 与 `evaluator.mjs:307,428,444` | 文本行 `WARN  ...`、`warns=N`；不在 report 封闭键内 | 人 / AI 读 stdout | 否 | `measured` | 白名单缺省降 WARN 是调用方策略（`fsm-proof-toolchain.md` §3 现行口径），finding 本身是确定计算；O7 `warns=11` |
| F1.8 | summary 对象 | `tools/fsm-lib/report.mjs:117-128,134-162` | `{models, pass, fail, notApplicable, vacuous, applicable, total}`；恒等式 `applicable = pass + fail` | `fsm-check.mjs` 退出码；`docs/reports/model-knowledge-ingestion/check-results-report.json` 类快照 | 间接（退出码） | `measured` | 源码；1070 条样本 summary 在 §1 |
| F1.9 | 进程退出码 | `tools/fsm-check.mjs:346-350`（另 `:19` 用法/IO exit 2） | `0` 全通过 / `1` 有 FAIL 或装载失败或零模型 / `2` 用法/IO | CI、`.githooks/pre-commit`、erp 侧 baseline 测试 | 是（门禁本身） | `measured`（派生控制值；门禁登记见 §5） | 源码；`fsm-proof-toolchain.md` §8「零输出即失败」；O6/O7 exit=0 |
| F1.10 | 装载面失败（0 字节 / 解析失败 / xdef 不合法） | fsm-check：`tools/fsm-check.mjs:310-328`（stderr + `loadFailures` 计数，无 check 条目）；wf/task-check：`tools/wf-check.mjs:449-455`、`tools/task-check.mjs:416-422`（`load-failure` FAIL 条目） | fsm-check：stderr 文本 + exit 1；wf/task：每模型一条 `FAIL  load-failure` check | 退出码 / summary.fail | 是 | `proved`（文件内容即证据：解析结果是确定的） | **范围更正**：计划把 `load-failure` 列在 fsm-check 名下，实测它只存在于 wf-check / task-check；fsm-check 走 stderr + 退出码。`fsm-proof-toolchain.md` §8 load-failure 形态（WI14）；`tools/tests/wf-task-checks.test.mjs:107,213` |
| F1.11 | `normalizeModel` findings / unsupported / stats（`duplicate-state-value`、`state-value-convert-error`、`unknown-stateValueType`、`composite-transition-invisible`；`always-semantics-unconfirmed`） | `tools/fsm-lib/semantics.mjs:89-91,93-251` | `findings[] = {code, where, message}`、`unsupported[]`、`stats` | **fsm-check CLI 只消费 `model`（`fsm-check.mjs:175`），findings/unsupported/stats 被丢弃**；测试消费（`tools/tests/semantics.test.mjs:20`） | 否（不进入报告/退出码） | `proved` | `semantics.mjs` 封闭码；`fsm-check.mjs:175` 只有 `normalizeModel(data)` 赋值；这是「产出但无生产消费方」的实测事实（只登记，不改行为） |
| F1.12 | `step()` 六类封闭结果（`transition / ignored / guard-error / error:no-transition-for-event / error:undefined-state / error:unknown-state-value`） | `tools/fsm-lib/semantics.mjs:253-315` | 封闭结果集 `{kind, from, to?, transitionId?}` | 仅测试（`tools/tests/semantics.test.mjs`） | 否 | `measured`（state: `unprovable` for runtime equivalence） | 语义模型来自 `StateMachine.java`（`fsm-proof-toolchain.md` §4），与运行时的等价尚未差分（§5 三层验收 harness-pending）；机械计算但正确性依赖未证的运行时等价 |
| F1.13 | `mergeDelta` 结果与 findings/operators | `tools/fsm-lib/semantics.mjs:364+`；消费 `tools/wf-check.mjs:143`（mergeFindings） | `{root, source, usedXextends, findings[], operators[]}` | wf-check | 间接（wf-check 渲染） | `proved`（scope: 声明式合并算法） | 合并语义按 `fsm-proof-toolchain.md` §1/§3 声明；运行时 Delta 合并的等价仍未差分（假定登记于 §5）；findings 封闭码见 `semantics.mjs` §3 头注 |

## 3. check-model-consistency（MC）

producer：`tools/check-model-consistency.mjs`。头部退出码契约在 `:25-26`。

| id | 输出 | producer | shape | consumer | blocks | class | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F2.1 | MC-01..05 finding 行（关系事实：view 字段⊆meta、meta 字段⊆ORM、API arg⊆meta、dict 引用存在、CRUD 矛盾） | `tools/check-model-consistency.mjs:178-428` | `{check, code, message, backlinks[], severity}`；按 check id 分组 | `consistency-report.json` → KMS 摄取（`docs/design/model-check-ingestion.md`）；人/AI 分诊 | 否：工具跑完即 exit 0，findings 是数据（`:25-26`） | `measured` | 非 proved：输入包是带损失投影（relation-prop 启发式豁免 `:262`、allowlist `:62-69`、ORM 多模块并集 `:121-137`），假定未机器可读枚举，"好坏"依赖 allowlist 上下文。committed 样本 `docs/reports/model-knowledge-ingestion/consistency-report.json`：MC-01 2505 / MC-02 1 / MC-03 0 / MC-04 0 / MC-05 1421 |
| F2.2 | severity 等级 `error \| warn \| info` | `tools/check-model-consistency.mjs:430-436`（registry）、`:442-458`（唯一赋值点） | 字段值 | 报告 / KMS status 原样 / 人工分诊 | 否（仓内无门禁；下游摄取全部 status，不改类） | `judged` | registry `severityPolicy` 是声明的策略判断；`docs/design/model-check-ingestion.md`「Honest status semantics」保持原生量纲；mk5c 日志记录 allowlist 校准 |
| F2.3 | severityPolicy registry + 声明 allowlist（`TYPE_MAPPING`、`AUDIT_SYSTEM_FIELDS`、`STATUS_WORKFLOW_FIELDS`、`ARG_EXEMPT_KINDS`） | `:38-69,430-436` | 代码常量 | `runChecks` | 间接（决定 severity） | `judged` | 声明规则，非推导；未登记 code 快速失败（`:450-453`） |
| F2.4 | coverage / checkCounts / 报告元数据 | `:464-484,831-844` | `{bizObjEntities, fullTriple, metaBacked, ormEntitiesTotal, metaLessOrmEntities}` + 每 check `{total, severity 计数, codes, coverage}` + `generatedAt` | 报告、README、AI | 否 | `measured` | 机械计数；样本 `368/368/368/481/113`；`generatedAt` 是时间戳，不参与知识对象身份（`model-check-ingestion.md` 身份规则） |
| F2.5 | 退出码 | `:25-26,820-828` | `0` 工具跑完（含 findings）/ `1` 工具错误 | CI / 操作者 | 仅工具错误 | `measured` | 源码；finding 不阻塞是登记策略，不是分类 |

## 4. wiki-gen gate

producer：`tools/wiki-gen/lib/check.mjs`（WG000–WG008）、`tools/wiki-gen/lib/gate.mjs`（WG009、合并、rework queue、exit 2）、`tools/wiki-gen/lib/claims.mjs`（证据侧）。severity 与退出码：`check.mjs:65-67`、`gate.mjs:116-119`。

| id | 输出 | producer | shape | consumer | blocks | class | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F3.1 | WG000 schema | `check.mjs:77-90` | finding `{code, severity: error, page, key, message}` | gate / `formatReport` / rework queue | 是：error → exit 2 | `proved`（scope: 声明 schema 的解析结果） | 解析失败是确定事实；反例 = 坏 YAML/缺字段；O1 测试含 schema fixture |
| F3.2 | WG001 broken relative link | `check.mjs:115-123` | 同上 | 同上 | 是 | `proved` | 文件存在性是封闭文件系统上的确定判定；`docs/design/wiki-generation-design.md` G4 |
| F3.3 | WG002 unpaired mermaid fence | `check.mjs:36-45,125-126` | 同上 | 同上 | 是 | `proved` | 纯字符串规则 |
| F3.4 | WG003 line anchor out of range | `check.mjs:22-23,47-55,128-130` | 同上 | 同上 | 是 | `proved` | 读文件行数后区间比较 |
| F3.5 | WG004 ghost page | `check.mjs:103-112` | 同上 | 同上 | 是 | `proved` | PLAN 与磁盘的集合差 |
| F3.6 | WG005 missing Sources section | `check.mjs:132-134` | 同上 | 同上 | 是 | `proved`（scope: 已声明的结构规则） | 正则判定；规则由 `wiki-generation-design.md` 声明 |
| F3.7 | WG006 compileKey drift | `check.mjs:92-94`；`state.mjs:17-19` | 同上 | 同上 | 是 | `measured` | 相等比较是确定的，但「漂移 = 页集失效」依赖 pipeline 版本与捕获时点；`expectedCompileKey` 只含 PIPELINE_VERSION + sourceKernel，不能由它必然推出页面错误 |
| F3.8 | WG007 recorded page deleted | `check.mjs:103-111` | 同上 | 同上 | 是 | `measured` | 检查只观测「记录在 state 的文件不存在」；消息「deleted after capture」是因果推断，不能由缺失必然推出（移动/改名同样产生缺失） |
| F3.9 | WG008 unplanned page | `check.mjs:137-149` | finding，severity warning | rework 队列（仅 error 入队） | 否：warning | `proved` | PLAN 与磁盘的集合差 |
| F3.10 | WG009 density | `gate.mjs:14-15,36-73` | finding，severity warning；`wordCount` 阈值 40 + anchor 正则 | gate 报告 | 否：warning 永不升级（`wiki-generation-design.md` Stable Rules） | `heuristic` | 词数确定但「无 anchor 即低质」是阈值型启发；缺 §2.3 的 `confidence`/`suggests[]` 字段（legacy 缺口，只登记） |
| F3.11 | severity 政策（error/warning） | `check.mjs:65-67`；`gate.mjs:26-34,116-118` | 字段值 | exit 2 | 是（error 才阻塞） | `judged` | 哪些 code 算 error 是声明的策略选择 |
| F3.12 | rework queue（`workitems/wiki-rework.yaml`） | `check.mjs:154-157`；`gate.mjs:75-90` | 按 (page,key,code,severity) 排序的数组 | 生成/修复循环、人 | 间接（publish 前阻断） | `measured` | 机械派生 + 原子写；`wiki-generation-design.md` Run Queue |
| F3.13 | 退出码 2 | `gate.mjs:116-119`；`cli.mjs:305` | `2` 有 error / `0` 否则 | CI、操作者 | 是（门禁本身） | `measured`（派生控制值；门禁登记见 §5） | 源码 |

## 5. ingest state

producer：`tools/ingest-pipeline/src/core/state.mjs`（`state.yaml` 的读写与顺序合法性）。

| id | 输出 | producer | shape | consumer | blocks | class | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F4.1 | `checkOrder` issue（`<stage>=done but <prev>=pending` 等） | `state.mjs:35-45`，由 `writeState` 调用 `:77-84` | 字符串数组 | `writeState` 抛 `StateError` → 编排器 halt | 是（写入被拒） | `proved` | 封闭 stage 集（`STAGES :16-25`）+ 机械规则；反例 = 逆序状态；O2 含 `checkOrder: done stage after pending/running/failed is illegal` |
| F4.2 | `StateError` 各分支：`missing stages section`、`missing stage <s>`、`bad status`、`illegal stage order`、`unknown stage` | `state.mjs:67,69,71,81,88,96` | 异常文本 | 调用方 / halt | 是 | `proved` | 每条都是对声明状态结构的封闭校验；反例可构造 |
| F4.3 | stage / status 封闭枚举 | `state.mjs:16-27` | 常量数组 | 同上 | 间接 | `proved`（scope: 声明枚举） | 结构常量 |
| F4.4 | `state.yaml` 持久化字段（`generated_at`、stage `at`、`reset-from`、`error`、`reason`） | `state.mjs:47-57,77-84,94-133` | YAML 快照 | 编排器恢复、人 | 否 | `measured` | 时间戳使快照非字节稳定；`reset-from` 是审计注记 |
| F4.5 | `nextPendingStage` / `stageStatus` 派生值 | `state.mjs:86-90,135-142` | 字符串 / 状态 | 编排器 | 间接 | `measured` | 机械派生 |

## 6. claims

两个拥有者：`tools/wiki-gen/lib/claims.mjs`（wiki 证据与裁决）与 `tools/ingest-pipeline/src/core/claims.mjs` + `s6-gate.mjs`（S6 前的证据复核）。

| id | 输出 | producer | shape | consumer | blocks | class | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F5.1 | 证据版本差异（stored vs current `textHash`/`contentHash`）与 relocation 状态 | `tools/wiki-gen/lib/claims.mjs:144-174`；ingest `claims.mjs:80-157` | `versionDifference {field, stored, current}`、`relocation: intact\|moved\|changed\|missing\|unverified` | rework queue、reviewer、S6 gate | 间接 | `measured` | 哈希比较是确定的；`docs/skills/common/evidence-matching.md` 是字节契约 |
| F5.2 | claim 的 `stale` / `conflict` 状态 | 数据字段（`claims.mjs:246-248`）+ 证据重算 | 字符串 status | 同上 | 间接 | `measured` | 状态由证据事实决定；是否接受是 F5.3 |
| F5.3 | ruling 五值 `accepted \| rejected \| confirm \| revise \| retract` | `tools/wiki-gen/lib/claims.mjs:18,194-210,263-269` | `decisions/claim-ruling-<key>.yaml` 的 `status` | outcome 计算 | 间接（决定 stale 是否解除） | `judged` | 人工裁决文件；`VALID_RULINGS` 五值。注：ingest S6 只认 `accepted\|rejected`（`s6-gate.mjs:52`），两处口径不同，见 §12 D6 |
| F5.4 | 每 claim outcome（`verified / ruled-accepted / ruled-rejected / ruled-confirmed / ruled-revised / ruled-retracted / stale-unruled`） | `claims.mjs:263-289` | 封闭字符串 | 报告、rework queue | 间接 | `measured`（输入含 F5.3 的 judged 裁决） | 源码；O1 测试 `confirm/revise/retract are settled rulings; an unknown status still exits 2` |
| F5.5 | `EV004` unruled + exit 2 | `claims.mjs:270-273,299` | finding severity error；进程 exit 2 | gate | 是 | `judged`（阻塞理由 = 缺失人工裁决；底层陈旧是 measured） | 源码；`wiki-generation-design.md`「without a ruling they block G5」 |
| F5.6 | 证据有效性警告：`EV001` summary evidence、`EV002` unsafe key、`EV003` invalid ruling status、`EV005` unsupported scheme | `claims.mjs:21-27,234-260` | finding severity warning | 报告 | 否 | `proved`（`EV001` 除外：summary 不是证据是 `docs/skills/common/evidence-matching.md` 的策略 → `measured`） | 源码；安全键正则是确定的路径安全事实 |
| F5.7 | S6 stale claim halt + `workitems/claim-rework.yaml` | `tools/ingest-pipeline/src/core/stages/s6-gate.mjs:24-81` | halt 文本 + YAML 队列 | 编排器、人 | 是 | `measured`（队列）/ `judged`（无 ruling 即阻塞） | 源码；队列按 page 排序 |
| F5.8 | S6 证据复核结果 `{present, claims, stale[]}` | `tools/ingest-pipeline/src/core/claims.mjs:80-157` | 对象 | `s6-gate.mjs` | 间接 | `measured` | 独立实现，不 import knowledge-query；字节契约同 F5.1 |

## 7. acceptance

producer：`tools/ingest-pipeline/src/core/stages/s6-gate.mjs` 与 `<workdir>/acceptance.yaml`。

| id | 输出 | producer | shape | consumer | blocks | class | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F6.1 | `acceptance.yaml` 的 `status: accepted` | 外部 acceptance agent（人/agent 写文件）；读取 `s6-gate.mjs:83-108` | YAML `{status, acceptance-agent, method, checks[], rounds[]}` | S6 gate | 是：非 accepted 即 halt | `judged` | 真实样本 `analyzed/guardian-programmers-guide/acceptance.yaml`、`analyzed/tcp-ip-programming-manual/acceptance.yaml`（均 `status: accepted`，带 agent/method/checks/rounds）；这是显式判断门，不是 proved |
| F6.2 | S6 halt（missing / unreadable / status≠accepted） | `s6-gate.mjs:83-108` | halt 文本 | 编排器 `--resume` | 是 | `judged`（谁判断：acceptance agent 写 status，模型复核只是输入） | 源码；`judged` 门是 §5 登记的合法例外候选 |
| F6.3 | S6 模型复核 `S6-model-verdict`（verdict + confidence） | `s6-gate.mjs:110-148` | decision 记录 `{agent-verdict, model-verdict, model-confidence, judged-by}` | 人、workitem | 否：分歧只记 workitem，agent verdict prevails；模型不可用不阻塞（`:145-148`） | `judged` | 源码；模型 confidence 未校准，不作 heuristic 门 |
| F6.4 | `S6-verdict-divergence` workitem | `s6-gate.mjs:135-141` | workitem 条目 | 人 | 否 | `measured`（分歧记录） | 源码 |

## 8. gap-registry / census / consistency-report

| id | 输出 | producer | shape | consumer | blocks | class | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F7.1 | census artifact 计数 / `dualCount` / `deltaLayers` | `tools/fsm-lib/census.mjs:197-215`；`tools/census.mjs` | `{kind, repo, count, deltaLayers, dualCount, provenance}` | AI、roadmap 基线 | 否（零语料 exit 1） | `measured` | O3 11/11；`fsm-proof-toolchain.md` §7；xwf 88 = erp 4 + entropy 84 |
| F7.2 | census hypotheses（`verified` bool；H6 = false） | `tools/fsm-lib/census.mjs:244-289` | `{id, statement, verified, evidence}` | AI | 否 | `measured`（H6 state: `unprovable`） | H6「手写 4 模型含 3 守卫模型」未逐文件核验，`verified:false` 即诚实的不可判定；其余由机械扫描或外部日志背书 |
| F7.3 | `businessCensus` 常量（18 域 / 495 实体 / 150 轴 / 105 Bean） | `tools/fsm-lib/census.mjs:50-59` | 常量对象 | AI | 否 | `measured` | 复用 nop-entropy 日志普查，不重扫；provenance 指向日志路径 |
| F7.4 | census exit 0/1/2 | `tools/census.mjs:78-97` | 进程码 | CI/操作者 | 是（零输出即失败） | `measured` | O3 覆盖三种退出 |
| F7.5 | gap-registry gap 行（覆盖缺口事实、backlinks） | `tools/ingest-orm.mjs`；committed 快照 `docs/reports/model-knowledge-ingestion/gap-registry.json` | `{id, dimension, description, ormBacklinks[]}` | AI、人 | 否 | `measured` | 快照实测 8 条：7 open + 1 `resolved-false-positive`（`GAP-dangling-dict-refs`）；`_generatedArtifact.note` 记录 mk5d 重摄 |
| F7.6 | gap-registry `status` / `resolvedBy` 裁决 | 同上 | 字段值 | AI、人 | 否 | `judged` | `resolved-false-positive` 是两人 approver 的裁决（README mk5d 段） |
| F7.7 | consistency-report 快照（MC findings + coverage + generatedAt） | `tools/check-model-consistency.mjs:839-847` | JSON | KMS 摄取、AI | 否 | `measured` | 见 F2.1；时间戳不参与身份 |
| F7.8 | check-results-report 快照（摄取计数、去重） | `tools/knowledge-query/src/ingest-check-results.ts`；`docs/reports/model-knowledge-ingestion/check-results-report.json` | JSON 计数 | AI、人 | 否 | `measured` | `model-check-ingestion.md`；README M-K6 段 2982 → mk5c 后 3761 |

## 9. golden fixtures

| id | 输出 | producer | shape | consumer | blocks | class | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F8.1 | 冻结 fixture 内容 `tools/knowledge-query/tests/fixtures/golden-legacy.json` | 由 `KQS_GOLDEN_UPDATE=1` 写入（`golden.test.ts:19,142-146`） | 11 个路由 shot `{status, body}`，归一化后的 JSON | golden 测试 | 间接（作为期望值） | `judged` | 它是被接受的契约快照，不是物理真理；更新即重新判断。`docs/context/ai-autonomy-policy.md` 把 golden wire contract 列为 `plan-first` 保护面 |
| F8.2 | 比较/匹配结果（`assert.deepEqual(shots[name], expected)`） | `golden.test.ts:139-159` | 断言通过/失败 + 首条漂移字段 | CI | 是（当前红：O5 exit 1） | `measured` | 归一化后逐字段比较是机械的；「好坏」取决于 F8.1/F8.3。O5 实测唯一差异：`health.body.knowledgeObjects.configured: true`（actual）vs `false`（fixture） |
| F8.3 | normalizer 易变字段掩蔽表（timings/uptime/path/service/... + 分数 4 位） | `golden.test.ts:64-105` | 代码列表 | F8.2 | 间接 | `judged` | 哪些字段非契约是声明的决定；表遗漏会制造假漂移，表过宽会掩盖真回归 |
| F8.4 | `KQS_GOLDEN_UPDATE=1` 重生成开关 | `golden.test.ts:19,142-146` | 环境变量分支，写 fixture | 操作者 | 否（**本计划未执行**） | `judged` | 重生成 = 重新接受契约；保护面要求有意 regen。计划与本次执行均未运行 |

### 9.1 golden 红的只读复现与归因

命令与结果（O5）：`cd tools/knowledge-query && node --test tests/golden.test.ts` → exit=1；失败断言名 `legacy routes match the frozen golden contract`；消息 `legacy contract drift on health`；diff 唯一字段：

```text
health.body.knowledgeObjects
+ configured: true      (actual)
- configured: false     (fixture)
  present: true         (both)
```

git 归因（只读，不改仓库状态）：

| 事实 | 命令 | 结果 |
| --- | --- | --- |
| fixture 最后改动 | `git log --oneline -1 -- tools/knowledge-query/tests/fixtures/golden-legacy.json` | `a196558 chore(format): apply prettier to knowledge-query`（2026-12-19 06:40，纯格式，diff 只重排缩进） |
| fixture 中 `configured` 的内容来源 | `git log -S 'configured' --oneline -- <fixture>` | `3e75b65 feat(kms): M3-WI8 traceability graph navigation API`（2026-12-18 20:29） |
| `/health` 的 `knowledgeObjects` 块 | `git blame -L 2894,2899 -- tools/knowledge-query/src/http.ts` | `3e75b650`（同 M3-WI8） |
| `knowledge-objects` 配置段进入默认配置 | `git log -S 'knowledge-objects' --oneline -- tools/knowledge-query/src/config.ts tools/knowledge-query/config.default.yaml` | `26271c8 feat(knowledge): register state-machine proof surface as knowledge objects...`（2026-12-21 01:40） |
| 默认配置段现值 | `tools/knowledge-query/config.default.yaml:180-186` | `knowledge-objects: { db: index-data/knowledge-objects.sqlite }` |
| http.ts 最近改动做了什么 | `git show b24ba71 -- tools/knowledge-query/src/http.ts` | M-K6 只加 `modelChecks` RPC 与 import，不涉及 health 的 `knowledgeObjects` |

**归因结论（修正 plan Baseline 的表述）**：漂移不是 `src/http.ts` 在 b24ba71 的行为变更。真实链条是：`config.default.yaml` 在 `26271c8`（2026-12-21）新增 `knowledge-objects` 配置段 → `loadConfig` 深合并默认值（`src/config.ts:504-516`）→ `/health` 的 `state.koConfigured`（`http.ts:307-309`）变为 true → fixture 仍是 `3e75b65`（2026-12-18）捕获的旧值 `false`，从未重生成。`http.ts` 的最近提交 b24ba71 只改 modelChecks 面，与该字段无关。fixture 中 `present: true` 与 `configured: false` 并存正是旧配置形态的自洽快照（默认 DB 文件存在、但没有配置段）。

## 10. vecpack identity 注释

对象：`tools/knowledge-query/src/vecpack.ts:17-25` 的 "Identity and validity" 注释（owner doc §6 第 10 行）。逐条核对实现与测试。

| id | 注释声称 | 实现 | 测试 | blocks | class | evidence |
| --- | --- | --- | --- | --- | --- | --- |
| F9.1 | `model + dim`：不同模型的向量即使同维也不可比 | `vecpack.ts`（CLI）`:197-203` 导入前比较 index pins 与 pack manifest，不一致即拒绝（`--force` 显式覆盖）；`writePackFile` `src/vecpack.ts:203-209` 跳过缺失/异维向量并计数 | `tests/vecpack.test.ts:378-418`（另一模型 pack 被 verify/import 拒绝，pins 不变）；`:130-133` 断言 manifest model/dim | 否（工具内拒绝） | `proved`（scope: pack 导入；假定 pins 权威、未用 `--force`） | 源码 + 测试 |
| F9.2 | `embed_key`：是嵌入输入（title+breadcrumb+summary+text[:2000]）的 sha256，不是 chunks.text_hash | `src/vecpack.ts:19-25,36-37`；导入 `vecpack.ts:220-226`：`key !== entry.embed_key` 即跳过，绝不猜 | `tests/vecpack.test.ts:166-172`（同 body 不同 title → 不同 key）；`:319-376`（章节被编辑 → 保持 pending） | 否 | `proved` | 源码 + 测试；`EMBED_TEXT_RECIPE` 版本化（`:36-37`） |
| F9.3 | `business key`：`(doc, chapter_file, kind, ord)` 定位 chunk 行 | `vecpack.ts:114-126,220` | 隐含于 `:219-317` 部署导入测试 | 否 | `proved` | 该键是 DB 唯一键：`tools/knowledge-query/src/store.ts:59` `UNIQUE(doc, chapter_file, kind, ord)`；因此定位无歧义 |

三条声称均有实现与测试背书，`--force` 是显式的判断逃逸口（不是恒等式的一部分）。

## 11. §6 旧行处置（10 行）

| 旧 §6 行 | disposition | 去向 / 理由 |
| --- | --- | --- |
| `tools/fsm-check.mjs` P1–P5 | `audited` | 新 §6 行 1（proved，control 层）；证据 F1.3 |
| fsm-check 语义 findings | `audited` | 新 §6 行 3（measured，单类；`unprovable` 是 state/verdict 不是类别）；证据 F1.2/F1.6 |
| `tools/check-model-consistency.mjs` MC findings | `audited`（拆行） | 新 §6 行 9–10：关系 = measured（F2.1），severity = judged（F2.2） |
| `tools/wiki-gen/lib/check.mjs` WG000–WG008 | `audited`（逐 code） | 新 §6 行 13–15：WG000–WG005/WG008 = proved，WG006/WG007 = measured，WG009 单列 heuristic；证据 F3.1–F3.10 |
| `tools/ingest-pipeline/src/core/state.mjs` checkOrder | `audited` | 新 §6 行 18（proved）；证据 F4.1 |
| claims stale | `audited`（拆行） | 新 §6 行 20–21：证据过期 = measured（F5.1/F5.2），ruling = judged（F5.3） |
| acceptance.yaml | `audited` | 新 §6 行 23（judged，合法门例外）；证据 F6.1/F6.2 |
| gap-registry / census / consistency-report | `audited`（拆行） | 新 §6 行 25–29：计数/快照 = measured，status 裁决 = judged；证据 F7.1–F7.8 |
| golden fixtures | `audited`（拆两面） | 新 §6 行 31–33：冻结内容 = judged，比较 = measured，normalizer = judged；证据 F8.1–F8.3 |
| `tools/knowledge-query/src/vecpack.ts` identity 注释 | `audited` | 新 §6 行 35–37（proved ×3）；证据 F9.1–F9.3 |

无 `deleted` 行：每行都能给出证据或已拆分为可审计行，没有需要静默删除的目标口号。无 `retained as successor-owned` 行：§6 的 10 行都在本计划可观测面内完成了审计；golden 的**未修漂移**由 `## Deferred But Adjudicated` 的 successor 承载，但那是漂移修复，不是 §6 分类行的所有权转移。

## 12. Decisions

### D1 按陈述而非 severity/verdict/通道归类

- choice：每行的 class 描述该输出**断言了什么**；severity、四态 verdict、原生 status 另立行或作为字段，不进入 class。
- alternatives：按 severity 归类（error → proved）或按通道归类（checks → proved）。
- residual risk：同一 finding 的事实面与策略面被拆到两行，读者必须同时看两行；已在 §6 用相邻行与 scope 列缓解。

### D2 fsm extended E1–E5 定为 proved（scope: extended 有限域），不改判为 measured

- choice：显式有限域枚举满足 §2.1 四准入（封闭域声明、assumptions 已列、精确枚举、反例 = 环境值），故 proved；E4 的 `approx: over` 是 proved 内部轴。`nondomain` / `domain-too-large` 时输出 NA+reason，不冒充。
- alternatives：把 extended 整体降为 measured（因为它依赖 domain-resolver 契约）。
- residual risk：domain-resolver 契约（只认显式 boolean / valueSet）是假定；若契约被推翻，条目按 §2.1 降级而非删除。

### D3 fsm S 检查定为 measured，而非 proved

- choice：S 检查混合了 AST 子集解析、白名单策略与 `isBoolTyped` 启发（ident/member/call 一律当布尔），假设未机器可读枚举，好坏依赖调用方策略 → measured。
- alternatives：把 S1–S5 拆成 proved（解析）/ heuristic（bool 类型）/ judged（白名单）。
- residual risk：更细的拆分能让门禁只保留解析类；本计划不改行为，登记给 WI4。

### D4 MC 关系事实 = measured，severity = judged

- choice：包投影含已登记损失与启发式豁免，关系比较不能宣称 proved；severity 是 registry 策略判断。
- alternatives：把 MC-02 的精确集合差单独升级为 proved。
- residual risk：§2.1 的假定面未机器可读，故整体保守为 measured；若将来包摄取给出 assumption 清单，可再按 §3 重测。

### D5 wiki-gen WG006/WG007 = measured，WG000–WG005/WG008 = proved，WG009 = heuristic

- choice：WG000–WG005 与 WG008 是封闭结构/文件系统上的确定判定；WG006 的相等是确定的但「漂移 = 失效」依赖 pipeline 版本与捕获时点；WG007 只观测到缺失，消息的因果措辞超出观测；WG009 是阈值 + anchor 模式的启发，且永不阻塞。
- alternatives：WG006 归 proved（compileKey 是纯函数恒等）；WG007 归 proved（状态记录与磁盘集合差）。
- residual risk：若把 compileKey 公式视为契约恒等，WG006 可升 proved；需要 owner doc 显式修订，不由本审计自行升级。

### D6 claims 两处 ruling 口径不同

- choice：wiki-gen `VALID_RULINGS` 五值（accepted/rejected/confirm/revise/retract）是 judged；ingest S6 只接受 accepted/rejected（`s6-gate.mjs:52`），也是 judged。两者都记录，不在本计划统一。
- alternatives：在 S6 接受五值（改行为，超出本计划 Non-Goals）。
- residual risk：同一 ruling 文件在 wiki 面可解除 stale、在 S6 面仍可能阻塞；登记为后续统一候选。

### D7 golden：内容 judged、比较 measured、normalizer judged

- choice：fixture 是被接受的契约快照（judged）；`deepEqual` 是机械比较（measured）；掩蔽表是契约决定（judged）。
- alternatives：把整个 golden 测试归 judged（它确实由判断驱动）。
- residual risk：normalizer 过宽会掩盖真回归；表本身没有独立审计，只在 `golden.test.ts:64-105` 可读。

### D8 census hypotheses 归 measured，H6 标 state: unprovable

- choice：`verified` 是机械/外部证据后的布尔值；H6 未核验即 false，是诚实的不可判定，不是新类别。
- alternatives：把 H6 视为 heuristic 猜测。
- residual risk：H2/H5 依赖外部日志与 `_tmp`，重跑数字可能变化（`_tmp` 未纳管）。

### D9 acceptance/S6 是 judged 门，登记为合法例外而不是 proved

- choice：`acceptance.yaml` 的 status 由 acceptance agent/人写，S6 模型复核只是输入且不阻塞；门禁登记在 §5，注明判断者。
- alternatives：把 acceptance 归 measured（基于 checks 列表可复核）。
- residual risk：`judged` 阻塞是 §5 的例外，例外资格由 owner doc 登记；本计划只登记不改规则。

### D10 vecpack identity 注释三条均 proved

- choice：三条恒等式均有实现 + 测试 +（business key）DB 唯一约束；`--force` 是显式逃逸口，不计入恒等式。
- alternatives：把 `model + dim` 归 measured（因为 `--force` 可绕过）。
- residual risk：`--force` 使用后可比性由操作者承担；导入路径只在 pins 存在时检查。

## 13. 门禁合规摘要（登记于 owner doc §5）

| 阻塞点 | 消费类别 | 合规性 |
| --- | --- | --- |
| fsm-check 退出码（`fsm-check.mjs:346-350`） | proved（control/extended）+ measured（S）+ proved（装载面，wf/task） | S 的 FAIL 阻塞是**分类错误**（measured 不得阻塞）；收窄归 WI4 |
| wiki gate exit 2（`gate.mjs:116-119`） | proved（WG000–005/008）+ measured（WG006/007）+ judged（severity 政策）+ judged（EV004 缺失裁决） | WG006/WG007 与 EV004 阻塞是**分类错误**（或需 owner doc 显式例外）；WG009 永不阻塞 |
| wiki publish G5（`wiki-generation-design.md`） | judged（人工 page/claim ruling） | 合法例外：人类 reviewer 判断 |
| claims exit 2（`claims.mjs:299`） | judged（ruling 缺失） | **分类错误或待登记例外**；底层陈旧是 measured |
| S6 acceptance halt（`s6-gate.mjs:99-108`） | judged（acceptance status） | 合法例外：acceptance agent 写 status，模型复核仅输入 |
| S6 stale claim halt（`s6-gate.mjs:24-81`） | measured（stale）+ judged（ruling） | 混合：无 accepted/rejected 裁决即阻塞 |
| ingest state 写入拒绝（`state.mjs:77-84`） | proved（非法顺序） | 合规 |
| golden 契约测试（`golden.test.ts:139-159`） | measured（比较）+ judged（fixture/normalizer） | 当前红；漂移交 `## Deferred But Adjudicated` successor |
| model-check-result KMS 摄取（`model-check-ingestion.md`） | proved/measured/judged 原样摄取 | 非门禁：全部 status 进入索引，不改类不丢弃 |

## 14. 未决与不可观测项

| 项 | 状态 | reason |
| --- | --- | --- |
| fsm `step()` 与真实 nop-fsm 运行时逐事件等价 | `state: unprovable` | 需要 Java harness 差分（`fsm-proof-toolchain.md` §5，harness-pending）；本仓只登记语义模型 |
| extended E1–E5 在真实 erp 语料上的可判定覆盖 | `state: unprovable` | 真实语料中 `ctx/entity` 等非域变量使 E1–E5 全部 NA（O7）；覆盖数需要 erp/entropy 运行时域声明，不在本计划范围 |
| MC severity 的下游消费 | `state: unprovable` | 仓内无门禁；KMS 只按 status 摄取。外部消费方不在本仓可观测面 |
| `mergeDelta` 与运行时 Delta 合并的等价 | `state: unprovable` | 运行时差分归 nop-entropy harness（§5） |

## 15. 与领域 owner doc 的交叉检查

| 领域 owner doc | 它登记的类别语义 | §6 裁决 | 结论 |
| --- | --- | --- | --- |
| `docs/design/fsm-proof-toolchain.md` §8 | verdict 四态、`approx`/`polarity`/`witness` 的领域含义；末段明文把 check 通道的 epistemic 类别归 knowledge-surface-epistemics | control/extended = `proved`；S = `measured` | 一致，无类别声明冲突 |
| `docs/design/wiki-generation-design.md` | WG code 语义、G4 gate、G4.5 review、G5 publish；不声明 epistemic 类别 | WG 逐 code 裁决；severity 政策 = `judged`；publish 的 `judged` 门登记为例外 | 一致，无类别声明冲突 |
| `docs/design/model-check-ingestion.md` | 保持原生 status 量纲（四态 + error/warn/info）；Purpose 末段明文把 epistemic 归类归 knowledge-surface-epistemics | MC 关系 = `measured`；severity = `judged`；摄取原样不改类 | 一致，无类别声明冲突 |

结论：**No owner-doc update required**。三个领域 owner doc 均无需改指针；本计划的 owner doc 修订只落在 `docs/design/knowledge-surface-epistemics.md` §5.1 / §6。

## 16. 已知混装 / 错误声明的 before → after

| 旧声明 | before | after | 依据 |
| --- | --- | --- | --- |
| fsm-check 语义 findings | `measured / unprovable`（把 `unprovable` 当第二类） | `measured` 单类；NA 时记 `state: unprovable`（check 形态为 verdict + reason） | D3；F1.2、F1.6 |
| MC findings | `measured（severity 是登记的策略判断）`（一行混装） | 关系事实 `measured` + severity 等级 `judged` 两行 | D4；F2.1、F2.2 |
| wiki-gen WG000–WG008 | `按 code 分：结构规则 proved，compileKey 漂移 measured`（无逐 code 结论，漏 WG009） | WG000–WG005/WG008 `proved`；WG006/WG007 `measured`；WG009 `heuristic` 单列 | D5；F3.1–F3.10 |
| claims stale | `measured（hash 是事实）；处置 judged` | 证据版本差异/陈旧 `measured` + ruling 五值 `judged` 两行 | F5.1–F5.3、D6 |
| golden fixtures | `judged`（一行） | 冻结内容 `judged` + 比较 `measured` + normalizer `judged` + 重生成开关 `judged` | D7；F8.1–F8.4 |
| acceptance.yaml | `judged` | 维持 `judged`；S6 halt 在 §5.1 登记为合法例外（判断者 = acceptance agent / 人类） | D9；F6.1–F6.2 |
| vecpack identity 注释 | `proved（若实现逐条检查）` | 逐条核对后三条均 `proved`（含 DB UNIQUE 证据） | D10；F9.1–F9.3 |
| gap-registry / census / consistency-report | `measured（含假设清单）` | 计数/快照 `measured` + gap status 裁决 `judged` 两行 | F7.1–F7.8 |

## 17. 指针

- 规范登记：`docs/design/knowledge-surface-epistemics.md` §5（门禁消费面）与 §6（逐输出族归类）。
- 本记录的证据行号以 2026-12-21 工作区（HEAD `bfc6960` + 未提交文档）为准；工具行为未改动。
