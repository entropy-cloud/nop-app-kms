---
status: active
mission: erp-customization-qa
work-item: C2-WI7
verify: [test, typecheck, registry-selftest, registry-test, registry-erp, registry-ingest, doc-refs, doc-timeliness]
---

# 2026-12-23-0011-wi7-customization-registry-plan 定制点决策知识库与 report epistemics（C2-WI7）

> Source: `docs/roadmaps/erp-customization-qa-roadmap.md` C2-WI7；Owner: `docs/design/knowledge-surface-epistemics.md`
> Related: WI5 配置面包 `docs/plans/erp-customization-qa/2026-12-22-2125-wi5-config-surface-ingest-plan.md`、WI6 装配面包 `docs/plans/erp-customization-qa/2026-12-22-2246-wi6-assembly-surface-ingest-plan.md`（本 registry 的证据路径在查询期与它们对接）

## Current Baseline

- 知识源（erp checkout `/Volumes/data2/app/nop-app-erp`，只读；`ERP_DIR` 可覆盖）固定 **20** 份文档：
  - `docs/architecture/customization-capabilities.md`（260 行）：8 行能力总览表、Model→Delta→Java 决策顺序、**11 行定制场景决策矩阵**（约 208-224）、“升级路径保护”5 条编号项 + 每能力“实证状态注记”。
  - `docs/age-guides/erp-impl-guide/`：`README.md`（配置优先入口 + 六类配置面表，含“升级影响”列）、`feature-flags.md`、`dictionaries.md`、`voucher-templates.md`、`master-data-config.md`、`permissions-config.md`、`deployment-config.md`、`recipes.md`（10 行客户需求→配置映射表）。
  - `docs/age-guides/erp-dev-guide/`：`README.md`（决策链 + A–H 手段索引）、`decision-matrix.md`（**15 行**定制需求→首选手段/备选/关键约束）、`model-first.md`、`delta-customization.md`、`reserved-layer.md`、`processor-extension.md`、`derived-fields.md`、`dynamic-models.md`、`module-assembly.md`、`tenant-overlay.md`、`verification-checklist.md`（8 条交付前清单 + 5 条反模式）。
- 文档结构：Markdown；决策表是 GFM 表格；means/config 文件是 `# 标题` + `## 适用 / 位置 / 步骤 / 升级影响 / 已知陷阱 / 实证状态与升级影响` 等 H2 段落；全部人类叙事，无机器格式。
- 现有派生事实机制（`docs/design/knowledge-surface-epistemics.md` §2/§4）：
  - `tools/knowledge-report.mjs`：`knowledge-report-v1` 信封（通道即类别：`checks→proved`、`facts→measured`、`signals→heuristic`、`judgments→judged`；`buildKnowledgeReport` / `validateKnowledgeReport` / `serializeReport` / `makeFact` / `makeSignal`）。fact/signal 的 `id` 是**内容身份**（`fact-<hex16>` / `signal-<hex16>`），不接受外部指定。报告体禁止时间戳。
  - `tools/derived-facts.mjs`：`FACT_KINDS` 是派生事实输出面的封闭列表（8 类），新增 kind 需 owner doc 登记 + 计划靶点。
  - `tools/knowledge-query/src/ingest-knowledge-report.ts`：把报告条目投影为 `derived-knowledge` 知识对象（内容哈希去重，无效条目进 skipped）。
  - 查询面：`derived_knowledge` MCP 工具（`tools/knowledge-query/src/mcp.ts`）/ `GET /v1/knowledge/derived`（`tools/knowledge-query/src/http.ts` 路由，投影在 `src/derived-knowledge.ts`）。对象**不自动进入 FTS chunk 索引**（没有生产 `indexObject` 调用方）。
- 类别封闭集（epistemics §1）：`proved | measured | heuristic | judged`。roadmap 的 “derived” 不是类别名；本计划在 owner doc 给出映射。
- 验证基线：`pnpm -C tools/knowledge-query test` = 778 tests / 767 pass / 0 fail / 11 skipped，`typecheck` exit=0（C1-WI6 交付后实测）。

## Goals

- 新增 `tools/customization-registry.mjs`：把 20 份文档机械抽取为定制点 registry（`需求类别 → 推荐定制点 → 备选/约束 → 证据路径 → 升级影响`），每条带 epistemic 类别与理由，输出 `analyzed/erp-customization-registry/{registry.json,registry-report.json}`。
- `registry-report.json` 是合法的 `knowledge-report-v1`（`domain=customization-registry`）：measured 结论进 `facts`，heuristic 结论进 `signals`，`checks`/`judgments` 为空（无 proved 推导、无伪造 judged）。
- 在 `docs/design/knowledge-surface-epistemics.md` 登记该 envelope 的类别映射与查询面，并澄清 “derived” 术语。
- 报告经既有 `ingest-knowledge-report.ts` 摄入 KMS 知识对象库（`derived-knowledge`），重跑零新增对象。

## Non-Goals

- 不做 AI 归纳/改写：registry 是文档原文的机械结构化，不生成新业务结论。
- 不新增 `FACT_KINDS`；不修改 `knowledge-report.mjs` 的信封契约。
- 不建新的 knowledge-query package kind，不改 `/search` kind 白名单（对象走既有 derived-knowledge 摄取路径）。
- 不给 evidence path 做实时跨包解析（WI5/WI6 包是数据面，可能不存在）。
- 不修改 erp checkout；不修复 411 个既有 lint 错误；不重建 analyzed 语料。

## Task Route

- Type: `implementation-only change`（新增抽取工具 + 数据面输出；无公共 REST 契约变化）
- Owner Docs: `docs/design/knowledge-surface-epistemics.md`（类别映射与查询面，Phase 4 更新）；参考 `docs/architecture/knowledge-query.md` §Knowledge Objects（只读）
- Skill Selection Basis: 无专门技能适用；标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25（v25.3.0 实测）+ pnpm；零新增 npm 依赖。
- 只读依赖：erp checkout `/Volumes/data2/app/nop-app-erp`（`--input` 缺省取 `process.env.ERP_DIR ?? DEFAULT_INPUT`）。
- 知识对象库：verify 用 `_tmp/customization-registry-check/ko.sqlite`；Phase 4 实跑写真实库 `tools/knowledge-query/index-data/knowledge-objects.sqlite`（数据面）。
- Verification-key bindings（`registry-ingest` 依赖 `registry-erp` 的产物，Phase 4 按此顺序运行）：

| Key | Command |
| --- | --- |
| `test` | `pnpm -C tools/knowledge-query test` |
| `typecheck` | `pnpm -C tools/knowledge-query run typecheck` |
| `registry-selftest` | `node tools/customization-registry.mjs --self-test` |
| `registry-test` | `node --test tools/tests/customization-registry.test.mjs` |
| `registry-erp` | `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/customization-registry-check --verify` |
| `registry-ingest` | `node tools/knowledge-query/src/ingest-knowledge-report.ts --report _tmp/customization-registry-check/registry-report.json --db _tmp/customization-registry-check/ko.sqlite --blob-root _tmp/customization-registry-check/blobs` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — 抽取器骨架、源清单与表格抽取

Targets: `tools/customization-registry.mjs`, `tools/tests/customization-registry.test.mjs`
Skill: none

- [x] (Add) `tools/customization-registry.mjs` 骨架：`TOOL={name:'customization-registry',version:'1.0.0'}`、`DEFAULT_INPUT='/Volumes/data2/app/nop-app-erp'`、`DEFAULT_OUTPUT='analyzed/erp-customization-registry'`；CLI `--input/--output/--self-test/--verify`；退出码 0 完成、1 error 级（schema/必填源缺失/包内断链/任一首源 0 条目，产物仍写出供诊断）、2 用法/IO；确定性写盘（无时间戳，重复运行逐字节相同）。
- [x] (Add) 固定源集 `SOURCE_DOCS`（20 项，见 Current Baseline）；缺失任一源 = error；多余文档不读。
- [x] (Add) 受限 Markdown 模型（不引第三方 parser）：H1/H2、GFM 表格块（表头/分隔/数据行 + 每行起始行号）、blockquote、链接 `[text](path)`、inline code；无法解析的行进 diagnostics（行号+原因），不中断。
- [x] (Add) registry 条目 schema（钉死，所有数组按 `path`/`text` 排序）：
      `{ id, entryType, requirementCategory, recommendedPoint:{means,label,detail}, alternatives:[{label,means}], constraints:[{text,file,line}], upgradeImpact:{level,basis,text}, evidencePaths:[{path,file,line,kind}], source:{file,line,section}, epistemic, epistemicReason }`
      `entryType ∈ {decision-row, capability-row, means-surface, config-surface, verification-item, upgrade-path}`；`alternatives.means` 可为 `null`；`evidencePaths.kind ∈ {code,doc,external}`；`upgradeImpact.level ∈ {none,low,medium,high,unknown}`、`basis ∈ {declared,inferred,absent}`。
- [x] (Add) **id 身份（钉死，无循环）**：`id = 'cp-' + sha256(canonicalJson({sourceFile, sourceLine, entryType, requirementCategory, means})).slice(0,12)`；id 不参与自身输入。跨运行稳定，行移动则 id 改变（可接受，登记为残留）。
- [x] (Add) means 封闭词表与映射（钉死）：`config | model-first | delta | reserved-layer | processor | bizloader | eav-dyn | module-assembly | tenant | verification | unmapped`。匹配优先级：(1) 显式字母前缀 A–H（A→model-first、B→delta、C→reserved-layer、D→processor、E→bizloader、F→eav-dyn、G→module-assembly、H→tenant）；(2) 身份映射（means 文件 slug→同名 means；impl-guide README→config；dev-guide README→决策链；能力名：配置驱动→config、扩展字段（EAV）→eav-dyn、nop-dyn 动态实体→eav-dyn、Delta 定制→delta、task.xml 编排→delta、非下划线扩展层→reserved-layer、模块化组装→module-assembly、BizModel/Processor 手写→processor）；(3) 关键词表（首个命中，按此顺序）：model-first=`源模型|改 xmeta|改 ORM|重新生成|codegen`，delta=`Delta|差量|_delta|同名 Bean|task.xml`，reserved-layer=`保留层|非下划线`，processor=`Processor|派生覆盖|per-mutation`，bizloader=`BizLoader|gen-control`，eav-dyn=`EAV|扩展字段|nop-dyn|动态实体`，module-assembly=`模块化组装|组装|裁剪`，tenant=`租户|多租户|_tenant`，config=`配置|参数|字典|开关|科目映射|编码规则`，verification=`验证|清单|检查`。多个关键词命中时取表中顺序第一个并记 diagnostic；全部失败 → `means:'unmapped'` + diagnostic，label 原文保留。
- [x] (Add) 表格抽取（每表列映射钉死）：
      - `erp-dev-guide/decision-matrix.md`（15 行）：首列=requirementCategory，首选手段列=recommendedPoint，备选列=alternatives，关键约束列=constraints；`entryType:'decision-row'`。
      - `erp-impl-guide/recipes.md`（10 行）：客户需求列=requirementCategory，配置做法列=detail，详情列=evidencePaths；means 默认 config，配置做法含“超出配置范围”时按详情链接文件映射（无链接→unmapped+diagnostic）；`entryType:'decision-row'`。
      - `customization-capabilities.md` 能力总览（8 行）：能力列=requirementCategory，适用场景列=detail，改动成本/灵活度/实际启用/平台文档四列全部进 constraints（“实际启用”承载实证状态，不得丢弃），平台文档进 evidencePaths，`entryType:'capability-row'`，upgradeImpact basis=absent。
      - `customization-capabilities.md` 定制场景决策矩阵（11 行）：定制需求列=requirementCategory，首选能力列=recommendedPoint，备选列=alternatives；无约束列 → constraints=[]（不发明），`entryType:'decision-row'`，upgradeImpact basis=absent。
- [x] (Add) `--self-test` 内嵌 mini 语料（矩阵表、无首选行、坏表格行、链接、inline code），断言字段、means 映射、diagnostics、id 稳定性；`tools/tests/customization-registry.test.mjs` 用 fixture 断言 CLI 退出码、`--self-test`、确定性字节。
- [x] (Proof) `node tools/customization-registry.mjs --self-test` 与 `node --test tools/tests/customization-registry.test.mjs` 通过。

Exit Criteria:

- [x] 四张表按各自钉死的列映射全部数据行被抽取（无丢行；per-source 行数写入 totals），能力总览的“实际启用”实证状态进入 constraints，无约束列的表 constraints=[]（fixture 对照原文）。
- [x] 重复运行输出逐字节相同；坏行只产生 diagnostic。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 2 — 手段/配置/校验清单抽取、证据路径与 epistemic 赋值

Targets: `tools/customization-registry.mjs`, `tools/tests/customization-registry.test.mjs`
Skill: none

- [x] (Add) means 文件（A–H，8 个）：每文件一条 `means-surface`：requirementCategory=H1 去“手段 X：”前缀，means=该手段，constraints=`## 升级影响`/`## 已知陷阱`/`## 实证状态与升级影响` 段落原文（逐段，带 file:line），detail=“位置”段落首句，缺失取“步骤”段落首句，都没有取 H1 标题。
- [x] (Add) 配置面文件（6 个 + 1 个 impl README）：每文件一条 `config-surface`：means=config，requirementCategory=H1，constraints=边界/不适用段落；impl-guide README 的六类配置面表每行另生成一条 `config-surface`（requirementCategory=配置面列，upgradeImpact 取该行“升级影响”单元，`basis:'declared'`）。
- [x] (Add) dev-guide README：按决策链生成条目（第 1 步→model-first、第 2 步→delta、第 3 步→reserved-layer 与 processor 各一条），`entryType:'means-surface'`，constraints=硬规则 + 两层边界段落原文；不标成 config。
- [x] (Add) `verification-checklist.md`：8 条编号清单 + 5 条反模式各一条 `verification-item`：means 用 Phase 1 的封闭映射（关键词表），都未命名 → `verification`；constraints=条目原文；evidencePaths=条目里的路径；upgradeImpact basis=absent（清单本身无升级影响陈述）。
- [x] (Add) `customization-capabilities.md` 的“升级路径保护”5 条编号项各一条 `upgrade-path`：means 由条目文本映射（Delta→delta、EAV→eav-dyn、nop-dyn→eav-dyn、模块化→module-assembly、保留层→reserved-layer），constraints=条目原文含实证状态；upgradeImpact 由条目原文的关键词规则得出（basis=inferred，若显式级别词则 declared）。
- [x] (Add) 证据路径：表格单元与正文的 inline code / 链接目标中，保留形如 `_vfs/…`、`module-*`、`docs/…`、`*.md`、`*.xml`、`*.yaml` 的路径（`kind:'code'|'doc'`）；`http(s)` 外链记 `kind:'external'`（进 evidencePaths，不算错误）；每项带 source file:line。去重排序。
- [x] (Decision) **upgradeImpact 规则（钉死）**：先看文本首句——trim 后以 `无` 开头或首句含 `零影响` → `none`（否定优先，避免 `无（…对账…）` 被误判）。否则关键词分级按优先级 `high > medium > low > none > unknown`：high=`冲突|破坏|不兼容|需要迁移`、medium=`再合并|对账|重新生成`、low=`自动合并|重新合并|保留`、none=`无影响|零影响`；多级命中取最高并记 diagnostic。`basis:'declared'` 当表格列或段落显式给出级别词（`无/低/中/高`）或来自“升级影响”表格单元；`basis:'inferred'` 当有升级影响段落但级别只由关键词映射；`basis:'absent'` 当源无升级影响陈述（level=`unknown`，text=空）。
- [x] (Decision) **epistemic 赋值（封闭集，钉死）**：`measured` 当且仅当条目所有字段均来自显式表格单元/显式段落原文，且 `upgradeImpact.basis !== 'inferred'`；否则 `heuristic`。`proved` 不产生（无封闭结构推导）；`judged` 不产生（无 actor/rationale 来源）。每条必写 `epistemicReason`；means 规范化是机械映射，不计入推断。
- [x] (Decision) 术语去歧义：roadmap 的 “derived” = “由 owner 文档派生的 registry 条目”，不是类别；可机械抽取=`measured`，需推断=`heuristic`。写入 owner doc（Phase 4）。
- [x] (Add) self-test 扩展：means 段落、配置面表格（declared）、推断型 upgrade impact、外链、verification 条目；断言 measured/heuristic 分布与 `epistemicReason`。
- [x] (Proof) `node tools/customization-registry.mjs --self-test` 与 `node --test tools/tests/customization-registry.test.mjs` 通过。

Exit Criteria:

- [x] 20 份源文档每份至少产生一条条目（totals 记录 per-source 计数；0 条即 error 退出码 1）。
- [x] 每条条目 `epistemic ∈ {measured,heuristic}` 且有 `epistemicReason`；`upgradeImpact.basis` 三值各有测试覆盖。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 3 — report envelope 与 KMS 对象摄取

Targets: `tools/customization-registry.mjs`, `tools/tests/customization-registry.test.mjs`
Skill: none

- [x] (Add) 报告投影：`buildKnowledgeReport({domain:'customization-registry', checks:[], facts, signals, judgments:[]})`。measured 条目 → `makeFact({kind:'customization-point', subject:requirementCategory, value:{registryId:id, entry}, provenance:'customization-registry:<file>#L<line>', derivedFrom:[source file]})`。heuristic 条目 → `makeSignal({kind:'customization-point', subject:requirementCategory, score, confidence, reason:'<epistemicReason>；未校准的按来源类型固定分值', provenance, suggests:[id]})`；固定分值：表格映射 1.0、段落推断 0.6、关键词映射 0.4（未校准，登记 successor）。`serializeReport` 写出。
- [x] (Decision) `checks` 与 `judgments` 保持空数组：没有 `proved` 准入的判定，也不制造 judged 条目。备选“把升级影响写成 judgment”被拒：那是文档作者的判断，不是本工具的判断，伪造 actor 会污染类别。
- [x] (Add) **对应关系（钉死）**：report 的 fact id 是内容身份，无法与 `cp-*` 相等；`--verify` 改查“registry id 双射”：facts 的 `value.registryId` 集合 ∪ signals 的 `suggests[0]` 集合 === registry.json 的 id 集合，且每个 registry id 恰好出现一次（重复 = error）。
- [x] (Add) signal 身份冲突守卫：self-test 构造两个 `(kind,subject,score,confidence)` 相同但 `suggests`（cp id）不同的条目，断言 report id 唯一且 `validateKnowledgeReport` 通过；同 cp id 重复则 error。
- [x] (Add) `--verify` 契约（钉死）：必须给 `--output`；只读该目录的 `registry.json` 与 `registry-report.json`。给 `--input` 时先抽取再校验（write-then-verify，即 `registry-erp` 的语义）；只给 `--output` 时校验既有包。检查项：schema 形状、source 文件在固定源集内、per-source 计数全部 > 0、四张表数据行数等于钉死的 15/10/8/11（丢行即 error）、id 双射、summary 与通道重算一致、evidencePaths 形状、report 经 `validateKnowledgeReport`。退出码 0 = 无 error、1 = error、2 = 用法/IO。
- [x] (Add) 摄取接线：`node tools/knowledge-query/src/ingest-knowledge-report.ts --report <registry-report.json> --db <db> --blob-root <dir>`；重跑同一报告断言 `minted=0/deduped=<n>`。
- [x] (Add) self-test 扩展：通道绑定（facts 全 measured、signals 全 heuristic）、summary 重算、id 双射、重复 id 注入报错；摄取去重不在工具 self-test 内，由 `registry-ingest` 连跑两次（第二次 minted=0）证明。
- [x] (Proof) `node tools/customization-registry.mjs --self-test`、`node --test tools/tests/customization-registry.test.mjs` 通过；`registry-ingest` 在 `_tmp/customization-registry-check` 上 exit 0 且第二次运行 minted=0。

Exit Criteria:

- [x] `registry-report.json` 通过 `validateKnowledgeReport`：四通道齐全、facts 全 `measured`、signals 全 `heuristic`、checks/judgments 为空、summary 与重算一致。
- [x] 知识对象摄取成功且重跑去重（minted=0），对象类型为 `derived-knowledge`。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 4 — 真实运行、Owner docs、全量验证与闭环准备

Targets: `docs/design/knowledge-surface-epistemics.md`, `docs/logs/2026/12-23.md`, `docs/roadmaps/erp-customization-qa-roadmap.md`
Skill: none

- [x] (Proof) 真实运行 `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-customization-registry --verify`（数据面，gitignored），记录条目总数、measured/heuristic 分布、per-source 计数、evidencePaths 数；再运行到 `_tmp/customization-registry-rerun` 并 diff（逐字节相同）。
- [x] (Proof) 把真实报告摄入知识对象库（默认 `index-data/knowledge-objects.sqlite`）并记录 accepted/minted/deduped/skipped；重跑 minted=0。
- [x] (Add) 更新 `docs/design/knowledge-surface-epistemics.md`：新增“customization-registry 映射”小节——measured（表格单元/段落原文）、heuristic（推断型 upgrade impact、关键词映射）、不使用 proved/judged 的理由、“derived” 术语去歧义、查询面（`derived_knowledge` MCP 工具 / `GET /v1/knowledge/derived`，对象不自动进 FTS chunk 索引）。当前时态。
- [x] (Decision) 交付 payload 路径集固定为：本 plan、`docs/roadmaps/erp-customization-qa-roadmap.md`（C2-WI7 tick）、`docs/design/knowledge-surface-epistemics.md`、`tools/customization-registry.mjs`、`tools/tests/customization-registry.test.mjs`。`docs/logs/2026/12-23.md` 不进入 payload（共享面含其他会话未提交条目，沿用 C1-WI4/WI5/WI6 先例）。顺序：closure audit 通过 → coordinator tick roadmap → 最终 `--snapshot`。
- [x] (Proof) 快照前完成全部 payload 内容，然后按 `commit-plan.mjs --snapshot` 固定点流程记录 payload 行；按绑定表顺序运行全部 verify keys 并在 `## Verification` 记录 pass 行。
- [x] (Proof) `node tools/plan-status.mjs --check <plan>` 与 `node tools/plan-status.mjs --roadmap docs/roadmaps/erp-customization-qa-roadmap.md` 通过。

Exit Criteria:

- [x] 八个 verify key 全部 exit=0（scoped 运行必须标注并写残留风险；不得把未运行命令报绿）。
- [x] owner doc 与交付行为一致：读者能区分 measured/heuristic、知道 “derived” 不是类别、知道查询面、知道如何重跑与摄取。
- [x] `docs/logs/` 写有一条聚合闭环条目（决策性内容，不重复 plan 进度）。

## Execution

- Executor: executor-wi7

## Draft Review Record

- dispatch review #review-20261223-wi7-registry-1-b6e2f90a to review-wi7
- 2026-12-23：iteration 1，共识 rejected #review-20261223-wi7-registry-1-b6e2f90a
- Reviewer findings (round 1, blocking): two of the 20 sources had no extraction rule (customization-capabilities.md, verification-checklist.md); Phase 1 entries could not satisfy schema + measured rule + source truth at once (upgradeImpact had no source, recipes row 18 is not config); registry ids and report ids could not be set-equal (fact-/signal- are content identities); schema/identity/extraction still had hidden decisions. Non-blocking items folded in: query face named, signal suggests id, uncalibrated scores, signal identity guard, --verify/--input semantics, execution-day log file, ERP_DIR default, per-source proof in --verify, evidence path shape. All addressed in the revision above.
- dispatch review #review-20261223-wi7-registry-2-4a7c0e15 to review-wi7
- 2026-12-23：iteration 2，共识 rejected #review-20261223-wi7-registry-2-4a7c0e15
- Reviewer findings (round 2, blocking): capabilities tables lacked per-table column mappings (overview has no 首选 column, matrix has no 约束 column, 实际启用 unmapped); means were not derivable for capability/verification rows (no pinned keyword table); erp-dev-guide/README.md was misclassified as a config surface. Non-blocking items folded in: basis rule unification, means normalization explicitly not inference, negation-first upgrade impact, dedup proof moved to registry-ingest, requirementCategory field name, detail fallback, entryType per table, query-face citations. All addressed in the revision above.
- dispatch review #review-20261223-wi7-registry-3-d9f3a782 to review-wi7
- 2026-12-23：iteration 3，共识 accepted #review-20261223-wi7-registry-3-d9f3a782
  Non-blocking notes for execution: (a) Phase 1 的“无丢行”目前由 fixture 测试 + `--verify` 的 per-source>0 证明；建议把四张表的期望行数（15/10/8/11）也写进 `--verify`，防止真实语料丢行仍通过。(b) verification-item / upgrade-path 条目没有升级影响段落，建议显式写 `basis:'absent'` 或指明扫描哪段文本，避免 measured/heuristic 分歧。(c) `--input` 缺省为 `ERP_DIR ?? DEFAULT_INPUT`，但 verify 绑定命令显式传 `--input`；两者不冲突，执行时保持现状即可。

## Verification

- measured (erp docs, read-only): 87 registry entries (73 measured / 14 heuristic), 143 evidence paths, 14 diagnostics (all diagnostic-level), per-source counts 20/20 > 0 (capabilities 24, decision-matrix 15, recipes 10, verification-checklist 13, impl README 7, other guides 1-4), pinned table rows 15/10/8/11 exactly. Report: facts 73 / signals 14 / checks 0 / judgments 0, validateKnowledgeReport ok. Ingest: run 1 minted 87, run 2 minted 0 / deduped 87. Real run and rerun are byte-identical.
- payload 32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb base=166738f56b72d1a49729c72687d4437ba968512d paths=["docs/design/knowledge-surface-epistemics.md","docs/plans/erp-customization-qa/2026-12-23-0011-wi7-customization-registry-plan.md","docs/roadmaps/erp-customization-qa-roadmap.md","tools/customization-registry.mjs","tools/tests/customization-registry.test.mjs"]
- pass test 20261223-wi7-lead-test-1 exit=0 payload=32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb
- pass typecheck 20261223-wi7-lead-tc-1 exit=0 payload=32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb
- pass registry-selftest 20261223-wi7-lead-selftest-1 exit=0 payload=32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb
- pass registry-test 20261223-wi7-lead-regtest-1 exit=0 payload=32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb
- pass registry-erp 20261223-wi7-lead-reg-erp-1 exit=0 payload=32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb
- pass registry-ingest 20261223-wi7-lead-reg-ingest-1 exit=0 payload=32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb
- pass doc-refs 20261223-wi7-lead-docrefs-1 exit=0 payload=32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb
- pass doc-timeliness 20261223-wi7-lead-doctime-1 exit=0 payload=32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb
## Closure

- dispatch audit #audit-r1-20261223-wi7-registry-1-a4e91c07 to audit-wi7
- accepted #audit-r1-20261223-wi7-registry-1-a4e91c07: independently re-verified against the live repo, not the plan's claims. BEHAVIOR: the 5-path payload is WI7-only; tools/customization-registry.mjs pins exactly the 20 SOURCE_DOCS, extracts the four tables with their pinned column mappings (decision-matrix 15, recipes 10, capability overview 8 with 实际启用 kept in constraints, capability matrix 11 with constraints=[]), the closed means vocabulary/priority (A–H prefix → identity → keyword table → unmapped+diagnostic), id=cp-+sha256(canonicalJson({sourceFile,sourceLine,entryType,requirementCategory,means}))[0:12] (87/87 recompute), negation-first upgradeImpact with basis declared|inferred|absent, measured iff basis≠inferred, proved/judged never produced; registry-report.json is knowledge-report-v1 domain=customization-registry with checks/judgments [] (facts 73 all measured, signals 14 all heuristic, §4.3-sorted), registryId/suggests bijection 87/87; --verify enforces schema, source-set membership, per-source>0, pinned rows 15/10/8/11, id recompute/duplicates, totals/summary recomputation, channel binding and validateKnowledgeReport, and rejects injected corruption. PROOF: re-ran all eight gates: test exit=0 (778 tests / 767 pass / 0 fail / 11 skipped), typecheck exit=0, --self-test exit=0 (72/72), registry test exit=0 (8/8), real erp extract --verify exit=0 (87 entries: 73 measured / 14 heuristic, 143 evidence paths, 14 diagnostics all diagnostic-level, per-source 20/20: capabilities 24, decision-matrix 15, recipes 10, verification-checklist 13, impl README 7, others 1-4; table rows 15/10/8/11), ingest exit=0 with run1 minted 87 and run2 minted 0/deduped 87, doc-refs exit=0, doc-timeliness exit=0; two extraction runs are byte-identical and equal analyzed/erp-customization-registry; the real knowledge-object DB holds 87 derived-knowledge objects; erp-doc spot checks confirm the four table row counts and the 裁剪/引入业务域 recipe mapping to module-assembly. PAYLOAD: the exact 5-path snapshot reproduces 4d6eaec0eda215175b35c433ea929c4b26d42c5e32e7392b15e9150a0236f1d0 base=166738f56b72d1a49729c72687d4437ba968512d; ownership is whole-file: owner-doc diff is only §4.5 (11 added lines), tool/test/plan are new, roadmap has no pending unrelated edit and its C2-WI7 tick is digest-normalized; the shared docs/logs/2026/12-23.md exclusion is adjudicated acceptable (recorded decision, C1-WI4/WI5/WI6 precedent, log entry exists uncommitted). DOCS: §4.5 is current-tense, matches shipped behavior and the §2 closed set, and disambiguates "derived" from the four registered classes; roadmap deliberately unticked. CLOSURE GATES: plan-status --check fails only on this pending audit before acceptance and PASSes delivery-ready with the accepted line (probed on a copy); plan-status --roadmap exit=0. P2 (non-blocking, carrier WI8): 2 of 5 upgrade-path means normalize by first keyword hit to model-first (扩展字段独立存储 should be eav-dyn; 保留层不冲突 should be reserved-layer) with diagnostics recorded, contradicting the plan parenthetical. P2 (non-blocking, carrier WI8): the pinned upgrade-impact rule was extended with per-keyword negation filtering (documented in the tool header), so 保留层不冲突 grades low instead of the pinned high. P2 (non-blocking, carrier docs/logs/2026/12-23.md): the log entry omits the mandatory bug-note/lesson evaluation. P3: no external-link self-test assertion; the signal identity-conflict assertion is vacuous (no colliding pair); Phase 4 --check proof could only pass after closure acceptance; the log-exclusion rationale (other sessions' uncommitted entries) is not observable in the current 12-23 log. payload=4d6eaec0eda215175b35c433ea929c4b26d42c5e32e7392b15e9150a0236f1d0 ownership=whole-files
- dispatch audit #audit-r2-20261223-wi7-registry-1-8c5d02e6 to audit-wi7
- accepted #audit-r2-20261223-wi7-registry-1-8c5d02e6: round-2 fixed point independently reproduced at its recorded base: snapshot() with base=166738f gives 32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb; per-path digests show the only substantive delta from round 1 is the one-line C2-WI7 roadmap tick (substituting the pre-tick roadmap blob 648982a into the current entries recomputes round-1 4d6eaec0 exactly, so every other path, including the plan's normalized receipt-exempt text, is unchanged; the round-1 accepted receipt still carries payload=4d6eaec0 and is untouched, and all 8 pass lines plus the payload line were re-keyed to 32b3c994). Gates spot-checked green: test exit=0 (778/767 pass/0 fail/11 skipped), typecheck exit=0, --self-test 72/72, registry test 8/8, erp extract --verify exit=0 (87 entries, 73 measured/14 heuristic, 143 evidence paths, 14 diagnostics), ingest run1 minted 87 and run2 minted 0/deduped 87, doc-refs exit=0, doc-timeliness exit=0; plan-status --check PASSes delivery-ready with this receipt (probed on a copy) and --roadmap exit=0 at 7/11. The round-1 P2 log-record-note finding is fixed (bugs/lessons pass now present, log outside payload); P2 means/negation items remain WI8-carried and P3s remain nits. Note: HEAD advanced to d0ed115 (unrelated M0-WI4 delivery; no payload path touched), so a fresh HEAD snapshot is f0e87742 base=d0ed1157, while the recorded proof reproduces at its recorded base 166738f. Ownership whole-files: beyond the roadmap tick, the payload is WI7 work (owner-doc §4.5, new tool/test/plan). payload=32b3c994bd3a28db5148bf1f009c837be67c74632e096806fb7d99adcbba1acb ownership=whole-files

## Deferred But Adjudicated

### registry signal 的分值校准

- Classification: `optimization candidate`
- Why Not Blocking Closure: 固定分值（1.0/0.6/0.4）只是按来源类型的序，不是校准过的置信度；epistemics §2.3 要求 heuristic 可校准，当前 reason 已显式标注“未校准”。
- Successor Required: `yes`（WI8 回放时可校准）
- Reopening event: WI8 benchmark 有逐题判定结果后，用真实命中率替换固定分值。

### registry 条目的 evidence path 实时解析

- Classification: `watch-only residual`
- Why Not Blocking Closure: WI5/WI6 的 `analyzed/` 包是数据面且可能不存在；registry 只记录文档声明的路径字符串，查询期（WI8/WI11）再做存在性解析与跨包 join。
- Successor Required: `yes`（WI8）
- Reopening event: WI8 基准需要“证据路径是否可解析”的判定时，在回放 harness 里加 resolver，而不是改 registry。

### 配置/装配知识包与 registry 的机器 join

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI5/WI6 包与 registry 的联接键（config key、dict、bean、action）已在各自 indexes.json 中，但跨包 join 属查询期能力；本计划不引入新包或新 join 表。
- Successor Required: `yes`（WI8/WI11）
- Reopening event: WI11 问答技能需要同一问题同时命中 registry 决策与配置/装配证据时，在查询层实现 join。
