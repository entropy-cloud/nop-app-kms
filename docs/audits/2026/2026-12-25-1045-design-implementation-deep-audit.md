# 2026-12-25 设计与实现深度审核报告

> 审核类型：multi-dimensional + open-ended（设计文档审核 `docs/skills/common/design-doc-audit-prompt.md`、代码质量审核 `docs/skills/common/code-quality-audit-prompt.md`、多维审核 `docs/skills/common/multi-dimensional-audit-prompt.md`、开放式审核 `docs/skills/common/open-ended-audit-prompt.md`）
>
> 报告为冻结证据面；处置状态只存在于 carrier（本轮统一为修复计划），不在本报告内二次维护。
>
> Verdict: **fail**（2 项 P0、4 项 P1、6 项 P2；0 项已裁决 P1 例外）

## Scope Reviewed

- 上下文与规范：`AGENTS.md`、`docs/index.md`、`docs/context/{project-context,ai-autonomy-policy,codebase-map,public-tool-locations}.md`、`docs/age-guides/{doc-organization,audit-execution,plan-authoring-and-execution,roadmap-authoring}.md`
- 需求/设计/架构：`docs/requirements/*`、`docs/design/{README,app-overview,feature-inventory,roles-and-permissions,library-registry-and-access-design}.md`、`docs/architecture/{README,project-vision,system-baseline,module-boundaries,knowledge-query,pdf-pipeline-service}.md`
- 路线图与计划：`docs/roadmaps/README.md`、`onboarding-roadmap.md`、`kms-improvement-roadmap.md`、`docs/plans/standalone/2026-12-18-1800-project-registry-access-plan.md`、`docs/plans/kms-improvement/2026-11-27-1930-wi12-wi13-lineage-plan.md`
- 实现：`tools/knowledge-query/src/{http,auth,search,embed,rerank-llm,registry-ops,walk,deepsearch/concurrency,deepsearch/netgate,deepsearch/llm,deepsearch/injection}.ts`、`tools/knowledge-query/scripts/{check-oversized-code-files,check-any-baseline}.mjs`、`tools/knowledge-query/{eslint.config.js,config.default.yaml,package.json}`、`tools/pdf-pipeline/src/{auth,router,guards,lock,publish}.mjs`、`tools/ingest-pipeline/src/core/{state,office-security}.mjs`、`tools/wiki-gen/lib/*`、`tools/{check-doc-references,check-doc-timeliness,check-docs-garbled,plan-status,consumer-ledger}.mjs`
- 历史去重：`docs/bugs/01..03`、`docs/lessons/01..09`、`docs/logs/2026/12-24.md`、`docs/logs/2026/12-25.md`、`docs/analysis/` 目录索引

### 实测验证证据（本轮真实执行）

| 命令 | 结果 |
| --- | --- |
| `npm run check:docs` | exit=0；`check-doc-references` 93 active docs；`check-doc-timeliness` 64 docs；`check-docs-garbled` 311 docs / 6 likely-garbled（诊断模式，不阻塞） |
| `npm run check:proofs` | exit=0（20/20 子测试） |
| `pnpm -C tools/knowledge-query run typecheck` | exit=0（伴随 `Unsupported engine: wanted >=25, current v22.23.4` 警告） |
| `pnpm -C tools/knowledge-query run lint` | exit=0（同上警告） |
| `pnpm -C tools/ingest-pipeline test` | **exit=1**：698 tests / 677 pass / **3 fail** / 18 skipped |
| `pnpm -C tools/knowledge-query test` | **exit=1**：781 tests / 763 pass / **1 fail** / 6 cancelled / 11 skipped |
| `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` | **exit=1**：524 tests / 499 pass / **1 fail** / 24 cancelled |
| `node tools/plan-status.mjs --unfinished` | 1 plan：`draft` / `standalone` / `local:project-registry-access` / `deliveryReady=false` |
| `node tools/plan-status.mjs --check <两份新建计划>` | 两份均 `receipt integrity: PASS` / `not delivery-ready`（draft 阶段预期） |

环境限制与补采说明：首次大输出测试后 shell 通道曾返回 `sandbox-exec: data object length 81379 exceeds maximum (65535)`；随后恢复并已通过重定向到 `_tmp/` 补采全部失败用例名称与调用栈（见 AUD-01）。`PDF_PIPELINE_ACCEPTANCE=1` 真实栈探针与 `npm run check:proofs:erp` 仍未执行，不作通过声明。

---

## Findings

### AUD-01 — P0：当前测试基线为红色（3 个套件共 5 个失败用例），且失败未被任何 carrier 跟踪

- **Severity + rationale**：`P0`。`AGENTS.md` 硬规则 8 要求 "nothing is reported green that was not run"，`docs/context/project-context.md` 的 `Documentation freshness: fresh` 与测试套件真实结果冲突；在 5 个失败用例未定位前，任何后续改动都无法区分新回归与既有回归。
- **Anchor**：`docs/context/project-context.md` §Verification Commands（"Unit tests" 与 "PDF pipeline service tests" 行）、`docs/context/ai-autonomy-policy.md` §Documentation Freshness Gating；实测三个测试套件。
- **Evidence**（补采自 `_tmp/audit-{ingest,kq,pdf}-test.log`）：
  - `pnpm -C tools/ingest-pipeline test` → 698 / 677 pass / **3 fail** / 18 skipped：`tools/ingest-pipeline/tests/backfill-genre.test.mjs:47` "backfill: startlux path writes genre fields into classify.yaml"（1 !== 2）、`:62` "backfill: llm path parses YAML reply; malformed reply counts as failure"（0 !== 1）、`:81` "backfill: dry-run leaves classify.yaml untouched"（0 !== 1）。
  - `pnpm -C tools/knowledge-query test` → 781 / 763 pass / **1 fail** / 6 cancelled / 11 skipped：`tools/knowledge-query/tests/ctl.test.ts:105` "start -> status -> ?token query -> logs -> stop"（`kqs: stale state: pid 22347 is not this service — dropping it` / `kqs: not running`，3 !== 0）。
  - `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` → 524 / 499 pass / **1 fail** / 24 cancelled：`tools/pdf-pipeline/tests/store.test.mjs:679` "lock: concurrent takeovers have exactly one winner (50 repetitions)"（iteration 12: 0 !== 1）；另有 `tools/pdf-pipeline/tests/client.test.mjs:492` 起的 24 个 `cancelledByParent`（`Promise resolution is still pending but the event loop has already resolved`）。
  - `docs/logs/2026/12-25.md` 与 `docs/logs/2026/12-24.md` 均未记录本轮测试红色。
- **Why-new**：`docs/bugs/01-baseline-suite-corpus-mismatch.md` 与 `docs/bugs/02-legacy-golden-glossary-count-drift.md` 记录的是 2026-12-18 的基线套件口径与 golden 词表漂移，未作为当前未关闭 carrier 覆盖本轮 5 个失败；`docs/lessons/06-timing-sensitive-tests-need-injected-nondeterminism.md` 记录的是通用时序测试方法，不覆盖本轮具体的 backfill/ctl/lock 失败；是否与旧 bug 同源需定位后判定。
- **Suggested carrier**：修复路线图 M1-WI1（已具名失败逐条修复并补齐回归测试；若确认与既有 bug note 同源，按 `docs/age-guides/bug-fix-note.md` 回链）。
- **Disposition: → `docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`**

### AUD-02 — P0：规范基线仍为未填写模板，却对外声明 `fresh`

- **Severity + rationale**：`P0`。`AGENTS.md` 硬规则 2（"Route before code"）、`docs/context/project-context.md` §AI Block Conditions（"no requirement or owner doc describes the intended behavior"）以及 `docs/age-guides/doc-organization.md` §Normative Docs 均把实现就绪的需求/基线视为硬门禁；模板占位 + `fresh` 声明形成"允许实现但无真源"的虚假授权。
- **Anchor**：
  - `docs/requirements/product-scope.md` §Fill In（"Product summary: / Users: / MVP scope: / Deferred scope: / Success metrics: / Constraints:" 全空）
  - `docs/requirements/mvp.md` §Fill In（五个 `-` 占位全空）
  - `docs/requirements/product-baseline.md` §Product Capabilities / §First Complete Loop（`<capability>`、`<step>`、`<other criterion>`）
  - `docs/context/codebase-map.md` §Common Change Routes 第二张表（`| Add page/screen | <path> | <path> | <command> | <YYYY-MM-DD> | <high | medium | low> |`）与 §Large Or Fragile Files（`| <path> | <risk> | <approach> |`）
  - `docs/context/project-context.md` §Project Identity（"Documentation freshness: fresh"）
- **Evidence**：上述文件正文逐字为模板占位；`npm run check:docs` 全部 exit=0，因 `tools/check-doc-references.mjs` §classifyReference 把含 `<`/`>` 的引用归为 `example` 跳过，且 `check-doc-timeliness.mjs` 只检日期/变更记录语法。
- **Why-new**：`docs/logs/2026/12-25.md` 与 `docs/roadmaps/onboarding-roadmap.md` 记录了 M1 填写 context 与 owner docs 的完成，但只补了 `project-context.md` / `ai-autonomy-policy.md` / 主要架构 doc，未覆盖 `docs/requirements/` 与 `codebase-map.md` 的模板表；无现存 bug/lesson/未关闭 WI 跟踪此缺口。
- **Suggested carrier**：修复计划 Phase 2（按当前真实基线填写或正式标注不适用并移除误导性模板；`freshness` 判定需人类确认，AI 不得自行把陈旧标为 fresh）。
- **Disposition: → `docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`**

### AUD-03 — P1：架构/设计 owner doc 与已交付实现多处漂移

- **Severity + rationale**：`P1`。`docs/age-guides/doc-organization.md` §Source-Of-Truth Precedence 规定 `docs/architecture/` 与 `docs/design/` 是当前结构/行为真源；关键入口缺失与"已交付仍写 planned"会让跨模块变更选错路由、重复设计或误判保护面。
- **Anchor**：
  - `docs/architecture/system-baseline.md` §Current Baseline（"two standalone Node.js ESM packages under `tools/`"）、§The Five Layers（"L3 Wiki collaboration ... planned"）
  - `docs/architecture/module-boundaries.md` §Module Families（仅 4 个族；`tools/` "forbidden dependencies: both tool packages' internals"）
  - `docs/design/app-overview.md` §Main Surfaces / §Integration Points（未列 PDF pipeline service、wiki-gen、模型/ORM/配置/装配摄取族）
  - `docs/design/feature-inventory.md` §Features（同名表格停在 18 行）
  - `docs/architecture/knowledge-query.md` §Architecture 第 39 行（"`__lineage` remains planned"）
- **Evidence**：
  - `docs/context/codebase-map.md` §Entry Points 列出 `tools/pdf-pipeline/server.mjs`、`tools/wiki-gen/cli.mjs`、`tools/ingest-orm.mjs`、`tools/ingest-config.mjs`、`tools/ingest-assembly.mjs`、`tools/full-chain-drill.mjs`、`tools/fsm-check.mjs` 等已交付入口；`docs/architecture/pdf-pipeline-service.md` 与 `docs/design/wiki-generation-design.md` 已是完整 owner doc。
  - `docs/roadmaps/kms-improvement-roadmap.md` `- [x] WI13 __lineage operation`；对应计划 `docs/plans/kms-improvement/2026-11-27-1930-wi12-wi13-lineage-plan.md` 已归档。
  - `docs/architecture/module-boundaries.md` §Rule 重复出现两次（第 50 行与第 54 行）。
- **Why-new**：`docs/logs/2026/12-25.md` 记录的是 AGE guides 布局迁移与需求追溯设计；`docs/context/codebase-map.md` 已随实现更新到 2026-12-23，但上述 starter 层基线文档未同步；`docs/bugs/`、`docs/lessons/` 无对应条目。
- **Suggested carrier**：修复计划 Phase 2（补齐模块族与入口、更正 `__lineage` 陈述、去重 `## Rule`，与 `docs/index.md` 路由保持引用而非复述）。
- **Disposition: → `docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`**

### AUD-04 — P1：数据外发（egress）门禁只覆盖 deepsearch provider，未覆盖 embedding / rerank 端点

- **Severity + rationale**：`P1`。`tools/knowledge-query/src/deepsearch/netgate.ts` 的设计语义是 `allow-remote-endpoint: false` 时禁止域名解析与未授权远程 egress；但配置中另有两条可把查询与文档正文发往任意 URL 的通道完全绕过该门禁，形成"策略宣称受控、实际存在未审计外发面"的安全契约缺口。
- **Anchor**：
  - `tools/knowledge-query/src/deepsearch/netgate.ts` §assertEgressPolicy（只读取 `config.deepsearch.provider['base-url']`）
  - `tools/knowledge-query/src/search.ts` §crossEncoderRerank（第 130–144 行：`fetchImpl(`${endpoint}/v1/rerank`, ... body: { query, documents: items.map(it => it.text || '') })`）
  - `tools/knowledge-query/config.default.yaml` `embedding.endpoint`（第 41 行）、`search.rerank.endpoint`（第 69 行）、`deepsearch.provider.allow-remote-endpoint`（第 144 行）
- **Evidence**：`assertEgressPolicy` 在 `http.ts` §ServiceState.open 与 `createLlmClient` 中均只针对 `deepsearch.provider`；`crossEncoderRerank` 与 `embed.ts` 的 `/v1/embeddings` 直接对 `endpoint` 发起 fetch，无 `isIpLiteralHost` 或 `allow-remote-endpoint` 检查；`config.default.yaml` 第 6–8 行与 `embed.ts` 头部注释明确支持"any /v1/embeddings endpoint (OpenAI API, ...)"。
- **Why-new**：`netgate.ts` 注释记录了 2026-10-19 audit P3-2 的 IPv4-mapped IPv6 绕过修复，但只修了 IP 字面量判定，未扩大到另外两条 endpoint；现有 `docs/bugs/`、`docs/lessons/` 无此发现。
- **Suggested carrier**：修复路线图 WI2（统一 egress 策略覆盖范围：把 embedding/rerank 纳入同一 IP-literal / 显式授权决策，或明确将三者拆成独立且不相矛盾的策略面并补测试；属于 `ask first` 外部集成行为变更，须先取得操作者批准，按 `ai-autonomy-policy.md` 需独立审核）。
- **Disposition: → `docs/roadmaps/audit-remediation-roadmap.md` M1-WI2**

### AUD-05 — P1：文档与计划门禁覆盖不足，迁移残留断链未被发现

- **Severity + rationale**：`P1`。`npm run check:docs` 绿灯是 `AGENTS.md` 与交付流程的核心证明面；排除高变更目录 + 把占位符当 `example` 跳过，使断链、漏登记和迁移残留长期存活，构成"假绿证明"。
- **Anchor**：
  - `tools/check-doc-references.mjs` §DOC_ROOTS（第 6 行）与 §classifyReference（第 38 行）
  - `docs/audits/README.md` 第 5 行、`docs/age-guides/README.md` §路由表、`docs/roadmaps/README.md` §Current Roadmaps
  - `tools/ingest-pipeline/src/core/state.mjs` 第 3 行注释
- **Evidence**：
  - `DOC_ROOTS` 不含 `docs/roadmaps`、`docs/plans`、`docs/logs`、`docs/audits`、`docs/analysis`、`docs/lessons`、`docs/bugs`、`docs/testing`；`classifyReference` 对含 `[{}<>*]` 或 `YYYY`/`HHmm` 的目标直接返回 `example` 并跳过存在性校验。
  - `docs/audits/README.md` 要求 "Start with `00-audit-execution-guide.md`"，该文件不存在（已迁至 `docs/age-guides/audit-execution.md`）。
  - `docs/age-guides/README.md` 仍把 15 个已迁往 `docs/age-guides/` 的指南列为本地文件（如 `doc-organization.md`、`roadmap-authoring.md`）；2026-12-25 日志确认迁移已完成。
  - `docs/roadmaps/README.md` 表内 13 行，目录实有 18 个路线图，缺 `requirements-traceability-roadmap.md`（12-25 新建）、`nop-platform-proof-completion-roadmap.md`、`model-knowledge-ingestion-roadmap.md`、`nop-dsl-proof-check-roadmap.md`、`nop-platform-knowledge-governance-roadmap.md`。
  - `tools/ingest-pipeline/src/core/state.mjs` 第 3 行称 "Semantics mirror tools/lib/analyzed-state.mjs (repo authority)"，该路径不存在（`tools/**/analyzed-state*` 无匹配）。
- **Why-new**：`docs/logs/2026/12-25.md` 第 37–40 行记录了 guides 迁移与 `check-doc-references` 通过，但未校对 `docs/age-guides/README.md` 与 `docs/audits/README.md`；`docs/lessons/04` 关注收据格式而非引用覆盖面；`docs/bugs/03` 关注 checker fixture 盲点，属不同工具。
- **Suggested carrier**：修复计划 Phase 3（修复迁移残留索引；扩展门禁覆盖 timeliness 目录并新增 normative 占位符检查；修正 `state.mjs` 注释）。
- **Disposition: → `docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`**

### AUD-06 — P1：工作项状态在多处二次表达且与勾选状态矛盾

- **Severity + rationale**：`P1`。`AGENTS.md` 硬规则 6 与 `docs/age-guides/doc-organization.md` §Bookkeeping 规定 "Work-item status lives only in the roadmap checkbox"；现状存在路线图 Current Baseline 叙述与 feature-inventory 状态列两套并行状态，且内容已与勾选事实相反。
- **Anchor**：
  - `docs/roadmaps/onboarding-roadmap.md` §Current Baseline（第 55–56 行）、M3–M7 未勾选项
  - `docs/roadmaps/kms-improvement-roadmap.md` §Current Baseline（第 58 行）、§Work Item Status（WI1–WI17 全 `[x]`）
  - `docs/design/feature-inventory.md` §Features（`Status` 列与 `roadmap M3/M4/M5/M6` 引用）
- **Evidence**：
  - `kms-improvement-roadmap.md` 第 58 行仍写 "Gaps for the subdomain target: no registry or per-library index, ... no config fingerprint"，而同文件第 16–44 行 WI1/WI3/WI7/WI8 等均已 `[x]`。
  - `onboarding-roadmap.md` 第 55 行写 "`tools/ingest-pipeline` green (106 tests)"、第 56 行写 "owner docs current as of 2026-11-21"，与实测 698 tests / 3 fail 及 `codebase-map.md` 2026-12-23 状态冲突；M3/M4/M5/M6 的 WI12–WI24 与已交付的 wiki-generation、kms-improvement 成果大面积重叠。
  - `feature-inventory.md` 的 `planned`/`owned` 状态列与 `docs/roadmaps/onboarding-roadmap.md` 第 3 行互相指定对方为状态权威。
- **Why-new**：`docs/lessons/02-cross-plan-counts-and-not-yet-implemented-operations.md` 涉及计划行数与未实现操作计数，不涉及路线图状态双写；`docs/bugs/01` 涉及基线套件语料不匹配，不覆盖 Current Baseline 叙述漂移。
- **Suggested carrier**：修复计划 Phase 2（删除/收敛路线图中的历史状态叙述，单一以 checkbox 为准；为 onboarding-roadmap 已交付项做显式裁决与 successor 拆分，feature-inventory 去掉并行 Status 列，仅保留 owner-doc 导航）。
- **Disposition: → `docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`**

### AUD-07 — P2：Node 引擎契约与现场运行时不一致

- **Severity + rationale**：`P2`。声明 `>=25` 而现场 v22.23.4 下所有 pnpm 命令产生 `Unsupported engine` 警告、依赖 `node:sqlite` 实验特性；当前测试可运行，但交付与排障的运行时前提未统一。
- **Anchor**：`docs/context/project-context.md` §Current Technical Baseline（"Node.js ESM >= 25"）、`docs/architecture/system-baseline.md` §Current Baseline；`tools/knowledge-query/package.json` `engines.node` 与 `tools/ingest-pipeline/package.json` `engines.node`；`docs/context/public-tool-locations.md` §Verification（实测 `node -v` → `v22.23.4`）。
- **Evidence**：`pnpm -C tools/knowledge-query run typecheck` 与 `run lint` 均输出 `WARN Unsupported engine: wanted: {"node":">=25"} (current: {"node":"v22.23.4","pnpm":"10.28.2"})` 且 `node:sqlite` 输出 `ExperimentalWarning`。
- **Why-new**：`docs/logs/2026/12-18.md` 中 Node 25.3.0 为当时环境；当前机器运行时与声明面不一致，无现存 WI 跟踪。
- **Suggested carrier**：修复计划 Phase 1（以真实支持的最低版本统一 `engines` 与 owner doc，或补齐 Node 25 运行时固定说明并对最低支持版本跑一次全量验证）。
- **Disposition: → `docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`**

### AUD-08 — P2：`llmListwiseRerank` 的 2s 竞速计时器未清理

- **Severity + rationale**：`P2`。每次调用创建一个未 `clearTimeout` 且未 `unref` 的 2000ms 定时器，长驻服务下累积计时器并可能延迟进程退出；同项目 `embed.ts` §probeEmbedder 已明确处理同类问题。
- **Anchor**：`tools/knowledge-query/src/rerank-llm.ts` §llmListwiseRerank（第 32–37 行）。
- **Evidence**：`const timer = new Promise<never>((_, rej) => setTimeout(() => { rej(new Error('rerank budget')); }, 2000)); const out = await Promise.race([call, timer]);` — 成功路径与 catch 路径均无 `clearTimeout`，也未 `.unref()`；对照 `tools/knowledge-query/src/embed.ts` 第 103–109 行显式 `unref()` 并 abort 底层请求。
- **Why-new**：`docs/bugs/03-proof-checker-fixture-blindspots.md` 与 `docs/lessons/06-timing-sensitive-tests-need-injected-nondeterminism.md` 涉及测试时序，不涉及该资源泄漏。
- **Suggested carrier**：修复路线图 WI2（清理 timer 并尽快取消底层 `call`；补一条泄漏/超时测试）。
- **Disposition: → `docs/roadmaps/audit-remediation-roadmap.md` M1-WI2**

### AUD-09 — P2：发布拷贝存在 `pathExists` → `rename` 的 TOCTOU，可能覆盖并发创建的空目标目录

- **Severity + rationale**：`P2`。模块头注释与 owner doc 均承诺 "never overwrites an existing target"；POSIX 目录 `rename` 到空目录会成功替换，且冲突后缀候选未原子保留，两个发布者并发时可竞态。
- **Anchor**：`tools/pdf-pipeline/src/publish.mjs` §copyToCorpus（第 84–116 行）、§pickSuffixedTarget（第 75–80 行）。
- **Evidence**：第 88 行先 `await pathExists(destination)`，第 96–101 行写 staging 后 `await rename(staging, destination)`；仅在 `EEXIST`/`ENOTEMPTY` 时返回 `target-exists`，未处理"检查后并发创建空目录"的成功覆盖。第 76–78 行先检查候选是否存在再使用，无原子预留。
- **Why-new**：现存 pdf-pipeline 测试覆盖常规冲突与 per-job mutex，但没有跨进程并发创建空目录的对抗性用例；`docs/bugs/`、`docs/lessons/` 无对应条目。
- **Suggested carrier**：修复路线图 WI2（用原子目录创建 `mkdir` / `link` 语义或把最终占位纳入原子 reserve，并补并发测试；只改发布算法与测试，不触碰 `analyzed/` 语料工作目录，符合 `research-only` 保护面要求）。
- **Disposition: → `docs/roadmaps/audit-remediation-roadmap.md` M1-WI2**

### AUD-10 — P2：一个计划出现"全勾选、无验收"的假完成态

- **Severity + rationale**：`P2`。`docs/age-guides/plan-authoring-and-execution.md` §Minimum Rules 11/12 要求完成由 active + 全勾选 + verification + 独立 closure 派生；该计划全部 Phase 勾选且写有 pass 行，却停在 `draft` 且完全缺少执行者与审核收据，并包含与现存代码不符的目标。
- **Anchor**：`docs/plans/standalone/2026-12-18-1800-project-registry-access-plan.md` frontmatter（第 1–5 行）、§Phase 1–4（第 52–102 行）、§Execution / §Draft Review Record / §Closure（第 104–112 行）、§Current Baseline（第 19–23 行）。
- **Evidence**：所有 Phase 复选框为 `[x]`，`## Verification` 有 `- pass test 20261218-1800-exec exit=0` 与 `- pass typecheck ... exit=0`；但 `status: draft`，`## Execution`、`## Draft Review Record`、`## Closure` 为空。Phase 2 的 `Targets: tools/knowledge-query/src/admin-api.ts` 不存在，` Infrastructure And Config Prereqs` 列出的 `hono`/`@hono/node-server` 未出现在 `tools/knowledge-query/package.json`；§Current Baseline 仍写 "`docs/design/roles-and-permissions.md` is an unfilled template"（现已填写）与 "Node 25.3.0"。`node tools/plan-status.mjs --unfinished` 持续把它列为唯一未完成计划。
- **Why-new**：`docs/lessons/04-plan-delivery-receipt-gotchas-recurring-across-closures.md` 记录的是收据格式陷阱，不是"全勾选 draft 计划未裁决"这一生命周期状态问题。
- **Suggested carrier**：修复计划 Phase 3（裁决为 `cancelled`/`superseded` 并记录原因，或按现存 `registry-db.ts`/`registry-ops.ts` 实际交付重开独立验收；同步修正 `plan-status --check` 对"draft + 全勾选"的提示）。
- **Disposition: → `docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`**

### AUD-11 — P2：体积门禁注释口径与实现不符，且关键质量门禁未纳入验证基线

- **Severity + rationale**：`P2`。门禁说明宣称按代码行数（去空行/注释），实现却按原始行数计数；同时 `pnpm run check` 中的 oversized / any-baseline / knip / duplicates 未列入 `project-context.md` 的验证命令，导致技术债（含 4363 行 `src/http.ts`）在默认验证链上不可见。
- **Anchor**：`tools/knowledge-query/scripts/check-oversized-code-files.mjs` §头部注释（第 2 行）与 §countLines（第 68–74 行）、§OVERSIZED_EXEMPTIONS（第 19–40 行）；`tools/knowledge-query/package.json` `scripts.check`；`docs/context/project-context.md` §Verification Commands。
- **Evidence**：注释写 "code lines = raw minus blank minus comment-only"，而 `countLines` 返回 `content.split(/\r?\n/).length`。`OVERSIZED_EXEMPTIONS` 豁免 `src/http.ts`（实测 4363 行）、`src/store.ts`、`src/registry-db.ts`、`src/registry-ops.ts`；`eslint.config.js` 第 93 行 `max-lines: 710`（skipBlankLines+skipComments）与豁免列表保持同步，但两套阈值口径不同（500/700 vs 710）。`project-context.md` 仅列 `typecheck`/`lint`/`test`，未列 `pnpm -C tools/knowledge-query run check`。
- **Why-new**：`docs/lessons/08-count-generated-shadow-trees-by-path-not-output-line.md` 关注生成树计数，不涉及代码行数门禁；无现存 WI 跟踪该口径修正。
- **Suggested carrier**：修复计划 Phase 3（统一计数口径与阈值说明，将可执行的 `pnpm -C tools/knowledge-query run check` 纳入验证基线或明确记录当前不通过项与豁免理由）。
- **Disposition: → `docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`**

### AUD-12 — P2：egress 启动顺序与注释相反

- **Severity + rationale**：`P2`。当前未造成实际外发，是因为 `createLlmClient` 内部二次检查兜底；但启动代码把 `probeLlm` 放在 `assertEgressPolicy` 之前，与紧邻注释矛盾，削弱 defense-in-depth，一旦注入的 client 变更即可能绕过。
- **Anchor**：`tools/knowledge-query/src/http.ts` §ServiceState.open（第 410–422 行）；`tools/knowledge-query/src/deepsearch/llm.ts` §createLlmClient（第 50–52 行）。
- **Evidence**：`http.ts` 第 411–415 行先 `createLlmClient` + `probeLlm`，第 416 行注释 "egress gate BEFORE any LLM traffic (deepsearch design §10.3, fail fast)"，第 417 行才 `assertEgressPolicy(config)`；`createLlmClient` 第 52 行内部亦有 `assertEgressPolicy(config)`，故当前无外发。
- **Why-new**：与 AUD-04 同属 egress 面但根因不同（本项是顺序/注释错误而非覆盖缺口）；无现存 bug/lesson。
- **Suggested carrier**：修复路线图 WI2（将 `assertEgressPolicy` 提至 `createLlmClient` 之前，并调整注释使其与执行顺序一致）。
- **Disposition: → `docs/roadmaps/audit-remediation-roadmap.md` M1-WI2**

---

## P3 / Residual Risks（无需 carrier）

- `docs/architecture/module-boundaries.md` 第 50–56 行 `## Rule` 重复两次；`docs/architecture/README.md` §Suggested Reading Order 编号从 3 跳到 5。
- `npm run check:docs` 输出的 6 个 "likely garbled" 经 `_tmp/docs-garbled-check/verdicts.json` 抽样核对为希腊字母（Σ/λ）、日文标题、数学符号等误报；`check-docs-garbled` 启发式噪声高，应调整字符集白名单而非当作编码损坏处理。
- `tools/knowledge-query/src/http.ts`（4363 行）等 4 个超限文件已有显式豁免记录与 `eslint.config.js` 同步，作为已裁决技术债保留；本轮不建议在审核修复计划中顺带拆分，以免扩大 result surface。
- `docs/context/project-context.md` §Optional Layers Currently In Use 全部未勾选，但 `docs/audits/`、`docs/skills/`、`docs/analysis/`、`docs/lessons/` 实际在用（`docs/audits/` 与本报告一起启用）。
- 本轮未运行 `PDF_PIPELINE_ACCEPTANCE=1` 真实栈探针（需要 MinerU 与模型端点），也未重跑 `npm run check:proofs:erp`（需兄弟 erp 仓）；这两项不在本轮结论内。

## Verdict & Summaries

- **Verdict: fail**（P0×2、P1×4、P2×6；全部 12 项已指定唯一 carrier，无未挂靠的 P0–P2 finding：AUD-01/02/03/05/06/07/10/11 → `audit-remediation-roadmap.md` M1-WI1，AUD-04/08/09/12 → M1-WI2）。
- **Requirement / design conflict classification**：AUD-02 属 `requirement gap`（基线未合成）；AUD-03/AUD-06 属 `design drift` 与 `owner-doc drift`；AUD-04/AUD-12 属 `policy/implementation mismatch`；AUD-01 属 `verification baseline defect`。
- **Owner-boundary summary**：`docs/architecture/` 与 `docs/design/` 的高层 starter 文件落后于专项 owner doc 与 `codebase-map.md`；状态与导航职责在 `feature-inventory.md`、路线图 README 与 Current Baseline 之间重复。
- **Verification adequacy**：文档语法门禁通过但覆盖面与占位检测不足；单测基线实际为红色；`pnpm run check` 与真实栈探针未纳入默认验证。
- **Skipped areas**：真实 MinerU/LLM 端到端链路、UI 控制台交互、兄弟 erp 仓证明对账（外部依赖未执行，未作通过声明）；`pdf-pipeline` 套件汇总已补采并计入 AUD-01。
