---
status: active
mission: knowledge-surface
work-item: M3-WI8
verify: [test, doc-hygiene]
---

# 2026-12-21-1750-wi8-knowledge-report-ingest-plan M3-WI8 知识对象摄取：checks/facts/signals/judgments 带 epistemic 进入 KMS 存储，幂等去重

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M3-WI8（deps: WI3）
> Related: `docs/design/model-check-ingestion.md`（本 WI 的 owner doc）、`docs/design/knowledge-surface-epistemics.md` §4、`docs/design/nop-platform-knowledge-governance-design.md` §2.1（知识对象信封）

## Current Baseline

- 规范（WI1）：`facts`/`signals`/`judgments` 各带通道类别（measured/heuristic/judged），`epistemic` 是对象体的一部分；KMS MUST 四类都摄取、可按类别过滤、摄取时不得改类（§5）。
- 信封内核与事实提取器已交付（WI3/WI6/WI7）：`tools/knowledge-report.mjs` 可构造/校验 v1 报告；`_tmp/wi7/all-facts.json` 是真实 428-fact 报告（facts 通道，checks/signals/judgments 为空）。
- KMS 摄取seam（main 上已有）：`tools/knowledge-query/src/knowledge-objects.ts` 的 `KNOWLEDGE_OBJECT_TYPES` 封闭集（含 `model-check-result`）、`KnowledgeObjectInput`（type/title/status/provenance/body/anchors?/links?）、`KnowledgeObjectStore.put()` 以 `ko-v1|<type>|<title>|<sourcePath>|<producer>|<contentHash>|<bodyHash>` 派生 id 并返回 `{object, created}`（created=false 即幂等去重）；`knowledge-store.ts` 的 `KnowledgeStore` 接口；`src/ingest-check-results.ts` 是既有摄取 CLI 先例（envelope JSON、minted/deduped 计数、exit 0/1）。
- `tools/knowledge-query/src/check-results.ts` 先例：stable logical `sourcePath`（`check-report:<tool>`）、内容身份哈希排除时间戳、body 为稳定行文本供查询面解析。
- 当前 `pnpm -C tools/knowledge-query run typecheck` 为红，且只来自并发在途未跟踪文件 `tests/runtime-corpus.test.ts`（`RUNTIME_PACKAGE_PIPELINE` 未导出、`pipelines` 选项不存在）；不属于本计划，不得触碰。因此 `typecheck` 不作为本计划的 verify key，只在证据行记录「错误不涉及本计划文件」。
- 工作区：main checkout，HEAD `988b877`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 在 KMS 对象模型新增一个专用类型 `derived-knowledge`，承载 v1 报告的四通道（`checks`/`facts`/`signals`/`judgments`）条目与它们的 `epistemic` 类别。
- 新增 `src/knowledge-report.ts`：解析并防御性校验 `knowledge-report-v1`，把每个条目投影为 `KnowledgeObjectInput`（稳定 title/body 行、逻辑 `sourcePath`、内容身份 `contentHash`、注入式 `capturedAt`），由 `put()` 实现幂等去重。
- 新增 `src/ingest-knowledge-report.ts` CLI：摄取一个或多个 v1 报告，输出诚实 envelope（每通道 accepted/minted/deduped/skipped，skipped 带 file/channel/id/reason），重复运行零新增。
- 在 owner doc 登记该摄取通道，并更新对象类型登记。

## Non-Goals

- 不做查询面/过滤 API（WI9）、不做决策记录（WI10）、不做校准（WI12）。
- 不改变既有 `ingest-check-results` 的 legacy 投影行为；v1 `checks` 与它并行进入 `derived-knowledge`，二者格式不同（v1 带 subject/assumptions/scope），不互相替代。
- 不改 `knowledge_objects` 表结构（复用统一 envelope；type 是过滤值）。
- 不修 `tests/runtime-corpus.test.ts` 造成的 typecheck 红（并发在途工作）。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/model-check-ingestion.md`（摄取契约）、`docs/design/knowledge-surface-epistemics.md` §4/§5（类别与消费）、`docs/design/nop-platform-knowledge-governance-design.md` §2.1（对象类型）
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25（原生 TS type stripping）；SQLite 经 `node:sqlite`；无外部服务、无 LLM。
- 输入只读；临时 DB 落 `_tmp/wi8/`（gitignored），不入库。
- 无数据迁移；rollback = 删除新模块/CLI/测试与类型行。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/knowledge-report.test.ts tools/knowledge-query/tests/knowledge-report-cli.test.ts tools/knowledge-query/tests/knowledge-objects.test.ts tools/knowledge-query/tests/check-results.test.ts tools/knowledge-query/tests/check-results-cli.test.ts`（含既有 check-results 两文件以证明「不受影响」；完整包套件含当前红的 golden test，不属本计划）
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 类型登记与条目投影模块

Targets: `tools/knowledge-query/src/knowledge-objects.ts`、`tools/knowledge-query/src/knowledge-report.ts`、`tools/knowledge-query/tests/knowledge-report.test.ts`
Skill: none

- [x] Add：`KNOWLEDGE_OBJECT_TYPES` 增 `derived-knowledge`（附注释指向 owner doc）。
- [x] Add：`src/knowledge-report.ts` 导出：
  - `KNOWLEDGE_REPORT_SCHEMA = 'knowledge-report-v1'`、`EPISTEMIC_CLASSES = ['proved','measured','heuristic','judged']`、`REPORT_CHANNELS = ['checks','facts','signals','judgments']`（§5 要求 KMS 四类都摄取；legacy check-report 的既有 `model-check-result` 投影不变，v1 checks 另带 subject/assumptions/scope 进入本通道）。
  - `parseKnowledgeReport(raw)`：校验 `schema` 常量、四通道均为数组、`summary` 存在；对每个待摄取条目按通道校验必填：`id` 与 `epistemic` 全通道；`subject` 对 checks/facts/signals 必填；`kind` 仅 facts/signals；judgments 不要求 subject/kind/scope，但要求 `question`/`verdict`/`actor`/`rationale`/`inputs`/`observedAt`。投影会读取的其余字段也按通道必填：checks 的 `verdict`/`message`；facts 的 `kind`/`value`；signals 的 `kind`/`score`/`confidence`/`reason`。任一必填缺失 → `{ok:false, reason}`。`epistemic` ∈ 封闭集且等于通道类别。非法条目返回 `{ok:false, reason}` 而不是抛错（由 CLI 计入 skipped）。这是**摄取侧的防御性子集校验**，不是替代 `tools/knowledge-report.mjs` 的 §4.4 全量校验（文档写清）。
  - `knowledgeEntryInput(entry, channel, { capturedAt, domain, producer })` → `KnowledgeObjectInput`：
    - `type: 'derived-knowledge'`、`status: 'accepted'`。
    - `title`：checks 为 `checks :: <id> :: <subject>`；facts/signals 为 `<channel> :: <kind> :: <subject>`；judgments 为 `judgments :: <question> :: <actor>`。
    - `provenance: { sourcePath: 'knowledge-report:<domain>', contentHash: sha256Hex(canonicalEntry), capturedAt, producer: producer ?? 'kms:knowledge-report-ingest' }`。
    - `body` 稳定行（查询面可解析，逐通道无损）：
      - 每行一个字段，格式固定为 `<key>: <JSON.stringify(value)>`：字符串带引号并转义、数组是 JSON 数组、数字/布尔原样。这是唯一编码规则；查询面按第一个 `: ` 切分后 `JSON.parse` 即可无损还原，逗号、换行、冒号都不再歧义。
      - 公共键序：`epistemic`、`channel`、`source-format`。
      - checks：`id`、`subject`、`verdict`、`scope`、`approx`、`polarity`、`witness`、`reason`、`assumptions`、`message`。
      - facts：`id`、`kind`、`subject`、`scope`、`unit`、`state`、`derivedFrom`、`provenance`、`reason`、`value`。
      - signals：`id`、`kind`、`subject`、`score`、`confidence`、`suggests`、`provenance`、`reason`。
      - judgments：`id`、`question`、`verdict`、`actor`、`observedAt`、`inputs`、`rationale`。
      - 可选字段缺失时省略该行（不写占位符，也不会出现 `JSON.stringify(undefined)`）；只有集合型字段（`derivedFrom`、`inputs`、`suggests`）在写入前去重升序，其余数组（`assumptions[]`、fact `value` 内的数组）按原样 JSON 编码，不排序不去重（`value` 的数组顺序可能就是测量本身）。
    - `anchors: []`、`links: []`（本 WI 不做图关联）。
  - `canonicalEntry(entry)`：对象键升序、无空白的 JSON（`JSON.stringify` 语义，不做集合数组归一化、不改数字表示）；只用于 `contentHash`，不是 v1 `canonicalJson` 的完整实现（文档写清差异）。
- [x] Decision：`derived-knowledge` 用单一类型而不是 fact/signal/judgment 三类型：对象类型是过滤维度，`epistemic` 与 `channel` 已在 body 行里可查，三类型会让同一摄取通道分裂且扩大公开类型集。备选是复用 `analysis-finding`/`decision`（被否：会把 PDF 分析产物与派生知识混在同一过滤桶）。
- [x] Decision：`capturedAt` 由调用方注入（CLI 传时钟，测试传固定值）；它不参与对象 id（`ko-v1` 身份串不含 capturedAt），因此不影响幂等。
- [x] Proof：单测：合法 fact/signal/judgment 各投影成功且 `epistemic` 保留在 body；未知 schema、缺通道、epistemic 与通道不符、id/subject 空 → `{ok:false, reason}`；同一 entry 两次投影 → `put()` 第二次 `created:false`；不同 epistemic → 不同 id；同一 entry 用不同 `capturedAt` 投影两次 → 同一 id（`capturedAt` 不参与身份的显式断言）。
- [x] Proof：`node --test tools/knowledge-query/tests/knowledge-report.test.ts` 全绿。

Exit Criteria:

- [x] `derived-knowledge` 类型登记，既有类型不变。
- [x] 投影不丢 `epistemic`/`channel`/`kind`/`subject`/`scope`，且 `capturedAt` 不入身份。
- [x] 非法条目有稳定 reason，不抛裸错。
- [x] 单测 exit=0。

## Phase 2 — 摄取 CLI、幂等与真实运行

Targets: `tools/knowledge-query/src/ingest-knowledge-report.ts`、`tools/knowledge-query/tests/knowledge-report-cli.test.ts`
Skill: none

- [x] Add：CLI `node tools/knowledge-query/src/ingest-knowledge-report.ts --report <file[,file...]> [--domain <name>] [--db <path>] [--blob-root <dir>] [--repo-root <dir>] [--captured-at <iso>] [--help]`：
  - `--report <file[,file...]>`：逗号分隔多文件（`parseArgs` 是 last-wins，不支持重复键；因此不提供重复 flag 形态），外加 `_` 位置参数作为额外报告文件。
  - `--domain <name>`：覆盖报告自身 `domain` 用于逻辑 `sourcePath`（优先级：显式 flag > 报告 `domain`）；不影响条目内容。
  - 默认 db：`tools/knowledge-query/index-data/knowledge-objects.sqlite`（与既有摄取一致），blob root 同其目录；相对默认值都按 `--repo-root`（缺省为模块位置上溯的仓库根，与 `ingest-check-results.ts` 同法）解析。
  - 两阶段：先对全部输入做报告级校验（JSON 可读、`schema` 正确、四通道为数组、`summary` 存在），任一失败 → stderr `[ingest-knowledge-report] <file>: <message>` 并 exit 1，**零写入**（不摄取任何文件）；再逐条目 `parseKnowledgeReport`，非法条目进 `skipped[{file, channel, id, reason}]` 并继续。
  - 每个合法条目 `store.put(input)`，`created` 计 `minted` 否则 `deduped`。
  - stdout 输出 JSON envelope（键稳定排序）：`{schema:'knowledge-ingest-v1', inputs:[{file, domain, accepted, skipped, channels:{checks:{accepted,skipped}, facts:{...}, signals:{...}, judgments:{...}}}], channels:{checks:{accepted,minted,deduped,skipped}, facts:{...}, signals:{...}, judgments:{...}}, totals:{accepted,minted,deduped,skipped}, skipped:[{file, channel, id, reason}]}`；`inputs[].channels` 只有 accepted/skipped（minted/deduped 是全局计数，不按文件重复计）。
  - 退出码：0 干净运行（空报告也是诚实 pass）；1 用法/配置错误（文件缺失、JSON 非法、非 v1 报告、DB 打不开等），stderr 前缀 `[ingest-knowledge-report] <message>`。
- [x] Add：测试（临时目录 DB + blob）：
  - 摄取一个含 1 check + 2 facts + 1 signal + 1 judgment 的 fixture → `minted 5`；再跑 → `minted 0, deduped 5`。
  - 两个报告文件（逗号分隔 `--report a.json,b.json`）与 `_` 位置参数各测一次，inputs 计数正确。
  - 同一报告内重复条目 → 第二次 deduped。
  - 非法条目（epistemic 与通道不符）→ skipped 且其余照常摄取。
  - 不存在文件 → exit 1；`--help` → exit 0。
  - `--domain` 覆盖报告 domain 并改变 `sourcePath`（同一报告不同 domain → 不同对象 id）；`--repo-root` 决定相对默认 db 路径；`--captured-at` 固定值进入 provenance 但不改变对象 id。
- [x] Proof：真实运行（`_tmp/wi8/` 临时 DB；输入为 WI7 的真实 428-fact 报告）：
  - `mkdir -p _tmp/wi8`（`_tmp/wi7/all-facts.json` 是 gitignored 运行产物，可由 `tools/correlate.mjs` 按 WI7 计划重放生成）
  - `node tools/knowledge-query/src/ingest-knowledge-report.ts --report _tmp/wi7/all-facts.json --db _tmp/wi8/ko.sqlite --blob-root _tmp/wi8/blobs`（首跑应 `minted 428`）
  - 同一命令再跑（应 `minted 0, deduped 428`）
  - 带 checks 的真实报告：`node tools/fsm-check.mjs --report _tmp/wi8/fsm.json /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef /Volumes/data2/app/nop-app-erp/state-machines/generated/ErpAstMaintenanceStateMachine.fsm.xml`（erp 只读，exit 1 属预期）→ `node tools/knowledge-query/src/ingest-knowledge-report.ts --report _tmp/wi8/fsm.json --db _tmp/wi8/ko.sqlite --blob-root _tmp/wi8/blobs`（实测该报告 checks 8 + facts 4 = 12 个对象；四通道摄取应首跑 `minted 12`、重跑 `deduped 12`）
  - 记录四次运行的 envelope（428 首跑、428 重跑、12 首跑、12 重跑），并说明 `capturedAt` 不参与身份。
- [x] Proof：`node --test tools/knowledge-query/tests/knowledge-report-cli.test.ts tools/knowledge-query/tests/knowledge-report.test.ts` 全绿。

Exit Criteria:

- [x] 首跑全量 minted、重跑全量 deduped（计数有记录）。
- [x] skipped 有稳定原因；坏文件 exit 1。
- [x] 既有 `ingest-check-results` 行为与测试不受影响。
- [x] 测试 exit=0。

## Phase 3 — owner doc 登记、验证与收尾

Targets: `docs/design/model-check-ingestion.md`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`docs/design/model-check-ingestion.md` 增一节「knowledge-report ingestion」：输入为 v1 报告、四通道全部摄取、对象类型 `derived-knowledge`、body 行约定、逻辑 `sourcePath`、幂等身份口径、`capturedAt` 不入身份、退出码。
- [x] Add：`docs/design/nop-platform-knowledge-governance-design.md` §2.1 的类型清单增一行 `derived-knowledge`（一句话职责 + 指向摄取契约）。
- [x] Proof：`test` 与 `doc-hygiene` 两个 key 的绑定命令实测 exit=0，结果写入 `## Verification`；同时记录 `pnpm -C tools/knowledge-query run typecheck` 的 scoped 状态（只允许存在 runtime-corpus.test.ts 的既有错误，不得出现本计划文件）。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] 摄取契约与类型登记各有唯一 owner 面，无规则复制。
- [x] `test` 与 `doc-hygiene` 全绿并记录；typecheck 的 scoped 结论有记录。
- [x] 日志条目落地。
- [x] Roadmap WI8 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI8）。

## Execution

- Executor: wi8-executor

## Draft Review Record

- dispatch review #review-wi8-20261221-1-c5a9e3f7 to wi8-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi8-20261221-1-c5a9e3f7
  - judgment 条目按现计划必然全部被跳过：`parseKnowledgeReport` 要求每个条目 `id`/`subject` 非空，但 v1 judgment 的契约字段是 `{id, question, verdict, epistemic, actor, rationale, inputs, observedAt}`（`docs/design/knowledge-surface-epistemics.md` §4.2），没有 `subject`/`kind`/`scope`；`title: '<channel> :: <kind|id> :: <subject>'` 与 body 的 `kind:`/`subject:` 行对 judgment 也没有定义。这与 Phase 2 测试「2 facts + 1 signal + 1 judgment → minted 4」直接矛盾。请按通道分别定义投影：judgment 不要求 `subject`，标题/body 用 judgment 自己的字段。
  - body 投影丢弃了通道必填证据，尤其 judgment 的 `actor`：计划 body 只写 `epistemic/channel/kind/subject/scope/source-format` 加 `value|reason|rationale`，judgment 的 `question/verdict/actor/inputs/observedAt`、signal 的 `score/confidence/suggests/provenance`、fact 的 `state/unit/derivedFrom/provenance` 都不入对象体。WI9 明确要求「`judgment` 只读且带 actor/rationale」，§5 禁止改写 `actor`，§2.2/§2.3/§2.4 又把 provenance/score 等列为机器可读证据；`contentHash` 不可读，不能替代 body。请为每个通道定义完整的稳定 body 行，或逐字段写明丢弃理由并证明 WI9 仍可满足。
  - `--report` 可重复的契约不可执行且未裁决：`parseArgs` 对重复键是后者覆盖前者（实测 `parseArgs(['--report','a.json','--report','b.json'])` → `{report:'b.json'}`），所以文档写的 `[--report <file>...]` 会静默只摄取最后一个文件；计划却把「改用逗号分隔」留给执行者按「若…则…」判断。`cli.ts` 不在 Targets 中，扩展 `parseArgs` 属未声明的范围。请现在裁决一种形式（逗号分隔，或扩展 `parseArgs` 累积并加 CLI 测试、同时把 `cli.ts` 列入 Targets），并补一个双报告测试。
  - 跳过 `checks` 与计划自己引用的 §5 MUST 矛盾，且「已由 model-check-result 通道拥有」不成立：`src/check-results.ts` 只摄取 legacy check-report 的 `models[].checks` 与 MC findings，`tools/knowledge-query` 中没有任何 knowledge-report-v1 `checks` 的适配器（grep `knowledge-report` 零命中）。因此 v1 的 `proved` 条目目前没有拥有者。WI8 的 roadmap 行只写三通道，可以延后，但必须显式登记为缺口/后继（带重开事件），不能以错误的所有权声明收口；或者在本通道一并摄取 checks。
  - CLI envelope 与 `--domain` 语义未定：`--domain` 与报告自带 `domain` 的优先级未写（`sourcePath` 用哪一个；覆盖是否会让同一报告在不同 `--domain` 下重复 mint），envelope 的 `inputs:[...]` 元素字段未定义，Goals 说每通道含 `skipped` 而 envelope 的 channels 只有 accepted/minted/deduped（skipped 只在全局），坏报告（非法 JSON/缺通道）是 exit 1 还是计入 skipped 也未裁决。请给出确定的 envelope schema、domain 优先级（或删除 `--domain`）与坏报告退出码。

- dispatch review #review-wi8-20261221-2-e7b1d4c9 to wi8-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi8-20261221-2-e7b1d4c9
  - checks 通道新增后仍未闭合：`title` 规则（行 63）对 checks 用 `<channel> :: <kind> :: <subject>`，但 check 条目契约没有 `kind`（§4.2 是 `{id, subject, verdict, message, epistemic, reason?, approx?, polarity?, witness?, scope?, assumptions?[]}`），标题会变成 `checks :: undefined :: <subject>` 或 `checks :: - :: <subject>`，同一 subject 的多个 check 无法区分；行 60 又写 `subject`/`kind` 仅 facts 与 signals 必填，而 checks 的 `subject` 是必填。且 Phase 1/Phase 2 的所有测试（行 76、100–103）与真实报告（428 facts，checks 为空）都没有一个 check 条目，新增通道完全无证明。请把 checks 的 title 定为 `checks :: <id> :: <subject>`、把 subject 列为 checks 必填，并补 check 投影/CLI 测试。
  - 通道范围自相矛盾：行 59 的 `REPORT_CHANNELS` 含 `checks`、行 32 也说 v1 checks 进入本通道，但 Goals（行 24）与计划标题（行 8）仍只写 facts/signals/judgments，Phase 3 的 owner doc 条目（行 123）还要求文档写「只摄取 facts/signals/judgments」。执行者会按行 123 写出与实现相反的契约。请统一为四通道（同步 Goals/标题/Phase 3 文档条目），或撤销 checks 摄取并显式登记缺口；若保留 checks，也需说明 roadmap WI8 行只写三通道、由谁更新。
  - 多报告机制没有测试且 usage 仍写重复 flag：行 91 的用法仍是 `[--report <file>...]`，而行 92 明确 `--report` 只接受逗号分隔（`parseArgs` last-wins），两处对同一 CLI 契约相反；`--report a,b` 与 `_` 位置参数是唯一的多文件入口（Goals 行 26 说「一个或多个」），但 Phase 2 测试（行 100–103）没有任何双报告/位置参数用例。请把 usage 改为 `--report <file[,file...]>`，补一个两文件测试（含 `_` 位置参数路径），并写明 `--repo-root` 对默认路径的作用（行 91 出现、行 92–98 未定义）。
  - `parseKnowledgeReport` 的失败契约与 envelope 的 `inputs[].channels` 仍未定义：行 60 只规定「非法条目」返回 `{ok:false, reason}`，schema/通道/summary 级别的失败返回什么没有写；若也返回 `{ok:false}`，CLI 无法按行 98 区分「非 v1 报告 → exit 1」与「条目 skipped → exit 0」。另外 inputs 项的 `channels:{checks,facts,signals,judgments}`（行 97）字段形状未写（计数对象？每通道哪些键？），执行者只能自造。请定义 parse 的结果类型（报告级致命错误 vs 条目级 skip）及 `inputs[].channels` 的精确字段。

- dispatch review #review-wi8-20261221-3-a2f5c8e1 to wi8-reviewer
- 2026-12-21：iteration 3，共识 reject #review-wi8-20261221-3-a2f5c8e1
  - 真实 fsm 运行的计数与真实产物不符/不完整：按行 109 的命令实测（exit 1，符合预期）生成的 `knowledge-report-v1` 是 `checks 8 / facts 4 / signals 0 / judgments 0`（`summary.facts=4`）。CLI 摄取四通道，所以该报告首跑总计 `minted 12`（checks 8 + facts 4）、重跑 `deduped 12`；计划只写「minted 8 checks，重跑 deduped 8」，没有交代 4 条 facts，按总计读就是错的。行 110 又说「记录两次 envelope」，实际是四次运行（428、428、fsm、fsm）。请按通道写清期望计数并记录四份 envelope。
  - body 行约定对合法 v1 自由文本不可逆：行 71 规定数组逗号连接、缺失写 `-`，而 check 的 `assumptions[]`、judgment 的 `inputs[]` 等是字符串数组（元素可含逗号），`message`/`witness`/`reason`/`rationale` 等自由文本也可含换行；把它们放进单行 `key: value` meta 区后，查询面无法无歧义还原，与行 65「逐通道无损」矛盾。请对数组与自由文本用 JSON 编码（或把自由文本放到空行后的块并给出明确解析规则），不要用逗号 join。

- dispatch review #review-wi8-20261221-4-b4e9f2a6 to wi8-reviewer
- 2026-12-21：iteration 4，共识 reject #review-wi8-20261221-4-b4e9f2a6
  - body 编码的数组规则过宽且与 §4.3 冲突：行 72 说「数组在写入前按集合规则去重升序」，但 §4.3 只把 `derivedFrom`/`inputs`/`suggests` 定义为集合型；`assumptions[]` 保持声明顺序，fact 的 `value` 是任意 JSON（数组的顺序与重复都可能是测量内容）。按字面执行会改写 assumptions 顺序，甚至把 `value: [3,1,3]` 变成 `[1,3]`，违反「不得改类/不得丢证据」。请只对三个集合型字段去重升序，其余数组（`value`、`assumptions` 等）原样 `JSON.stringify`。另外 parse 未把投影读取的必填字段（如 judgment 的 `rationale`/`inputs`/`observedAt`）全部列为必填，缺失时 `JSON.stringify(undefined)` 不是合法 JSON 行；请定义必填缺失是拒绝条目还是编码 `null`。
  - Phase 2 退出判据「既有 `ingest-check-results` 行为与测试不受影响」没有绑定命令：verify 的 scoped `test`（行 49）只跑 knowledge-report*/knowledge-objects，不含 `check-results.test.ts` / `check-results-cli.test.ts`（两者当前实测 12/12 pass）。执行者无法在不跑完整包套件（含当前红的 golden）的情况下证明该判据。请把这两个测试文件加进 scoped `test` 命令或给出单独的证据命令。

- dispatch review #review-wi8-20261221-5-c3d8b6e2 to wi8-reviewer
- 2026-12-21：iteration 5，共识 pass #review-wi8-20261221-5-c3d8b6e2
  - 逐项复核前四轮阻塞项：checks 的 title/subject/测试、四通道一致性、逗号列表 + `_` 位置参数 + `--repo-root`、两阶段失败契约与 `inputs[].channels`、集合型数组限定为 `derivedFrom`/`inputs`/`suggests`、`check-results` 两测试文件加入 scoped `test`，均已在计划正文落地。
  - fsm 真实报告命令实测：exit 1（预期），生成的 `knowledge-report-v1` 为 `checks 8 / facts 4 / signals 0 / judgments 0`，与计划的 `minted 12` / `deduped 12` 及四次 envelope 一致。
  - `_tmp/wi7/all-facts.json` 实测 428 facts、全部 `epistemic=measured` 且 id/kind/subject 齐全，`minted 428` / `deduped 428` 的期望有依据。
  - `parseArgs` 实测重复键 last-wins（`{report:'b.json'}`），逗号分隔是正确裁决；`canonicalIdentity` 不含 `capturedAt`，不同 capturedAt 同 id 的断言成立；`put()` 按内容 id 去重。
  - typecheck 红仅来自 `tests/runtime-corpus.test.ts`（实测两条既有错误）；`check-results.test.ts` + `check-results-cli.test.ts` 实测 12/12 pass；`doc-hygiene` 基线 exit 0。
  - 非阻塞残余：防御性子集未要求 fact 的 `provenance`/`derivedFrom` 与 signal 的 `provenance`/`suggests`（合法 v1 报告必带；owner doc 已声明这是子集，不是 §4.4 全量校验）；`value: null`/`score: 0` 是合法必填值，执行者需按键存在而不是 truthiness 判断。

## Verification

- pass test wi8-executor-20261221-1 exit=0 payload=9ca8efbb0f6e64ab6f613617cf9ceed80297b34f7cb8985bed8274fcb965d518
- pass doc-hygiene wi8-executor-20261221-2 exit=0 payload=9ca8efbb0f6e64ab6f613617cf9ceed80297b34f7cb8985bed8274fcb965d518
- evidence typecheck scoped (not a verify key): `pnpm -C tools/knowledge-query run typecheck` exit=2; only the two pre-existing errors of the in-flight `tests/runtime-corpus.test.ts` remain (`RUNTIME_PACKAGE_PIPELINE` not exported by `src/walk.ts`; unknown `pipelines` option). Zero errors in this plan's files.
- evidence scoped `test` command (5 files) 43 tests / 43 pass / 0 fail.
- evidence real ingest, 428-fact report (`_tmp/wi7/all-facts.json`, domain `correlation-facts`, db/blob under `_tmp/wi8/`): first run `totals {accepted:428, minted:428, deduped:0, skipped:0}`; re-run `{accepted:428, minted:0, deduped:428, skipped:0}`.
- evidence real ingest, fsm report (`_tmp/wi8/fsm.json`, checks 8 + facts 4 = 12, db/blob under `_tmp/wi8/`): first run `{accepted:12, minted:12, deduped:0, skipped:0}` (checks 8 / facts 4); re-run `{accepted:12, minted:0, deduped:12, skipped:0}`.
- evidence `capturedAt` is provenance only: a further re-run of each report with a different `--captured-at` (`2026-12-22T03:00:00Z` / `2026-12-22T03:05:00Z`) still deduped fully (`deduped 428` / `deduped 12`, `minted 0`); `knowledge-report.test.ts` asserts the same object id with different capturedAt explicitly.
- payload 9ca8efbb0f6e64ab6f613617cf9ceed80297b34f7cb8985bed8274fcb965d518 base=988b877526a9515e2ff7a8c46de8d0ed37bbffef paths=["docs/design/model-check-ingestion.md","docs/design/nop-platform-knowledge-governance-design.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-1750-wi8-knowledge-report-ingest-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/knowledge-query/src/ingest-knowledge-report.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/knowledge-report.ts","tools/knowledge-query/tests/knowledge-report-cli.test.ts","tools/knowledge-query/tests/knowledge-report.test.ts"]

## Closure

- dispatch audit #audit-wi8-20261221-1-6a4d9f27 to wi8-auditor
- accepted #audit-wi8-20261221-1-6a4d9f27: all Phase items and Exit Criteria landed; both verify bindings, ingest idempotence, body losslessness, scoped typecheck and 10-path ownership were independently re-measured with no blocking finding payload=9ca8efbb0f6e64ab6f613617cf9ceed80297b34f7cb8985bed8274fcb965d518 ownership=whole-files
  - verify: scoped `test` (5 files) 43/43 pass exit=0; doc-hygiene exit=0 (garbled heuristic reports 5 candidate / 4 likely-garbled files, none of them in the payload; heuristic, not encoding proof)
  - ingest (fresh DBs under `_tmp/wi8-audit*`): 428-fact report first run `minted 428`, re-run `0/428`, different `--captured-at` `0/428`; the fsm report regenerated from the erp inputs (fsm-check exit 1 as expected, identical entries to `_tmp/wi8/fsm.json`) is checks 8 + facts 4, first run `minted 12`, re-run `deduped 12`
  - envelope: `inputs[].channels` carries only accepted/skipped while minted/deduped/skipped are global; non-v1 and malformed reports exit 1 with no db/blob created; an invalid entry is skipped with file/channel/id/reason while the rest ingest (exit 0)
  - body: 12/12 stored fsm objects round-trip every field when split at the first `: ` and JSON.parsed; an own fixture round-trips comma/colon/newline free text, `assumptions` order+duplicates and fact `value` `[3,1,3]`; only `derivedFrom`/`inputs`/`suggests` are deduped+sorted
  - typecheck: `pnpm -C tools/knowledge-query run typecheck` exit=2 with exactly 2 errors, both in the untouched in-flight `tests/runtime-corpus.test.ts` (TS2724 `RUNTIME_PACKAGE_PIPELINE` not exported by `src/walk.ts`; TS2353 `pipelines` unknown option); 0 errors in this plan's files
  - ownership: snapshot digest matches (base `988b877`), paths are exactly the 10 declared files; `git diff --name-only` is exactly the 5 tracked payload files; the unrelated in-flight runtime-corpus / tools-*-runtime / docs files are absent from the payload and predate it (mtimes 09:42–10:12 vs 18:26–18:30); the roadmap diff changes only the M3-WI8 checkbox
  - non-blocking nits (P3, cosmetic, no carrier required): `model-check-ingestion.md`'s body-line comment says "§4.2 declaration order" while the projection uses the plan's documented per-channel order (parsing is key-based, order is not semantic), and its Purpose paragraph still scopes projection ownership to `model-check-result` only

## Deferred But Adjudicated
