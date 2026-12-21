---
status: active
mission: knowledge-surface
work-item: M3-WI10
verify: [test, doc-hygiene]
---

# 2026-12-21-1930-wi10-decision-records-plan M3-WI10 决策记录：AI 裁决记录所消费的 facts/signals，类别不可改写，保留人工复核入口

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M3-WI10（deps: WI9）
> Related: `docs/design/knowledge-surface-epistemics.md` §5（消费规则）、`docs/design/nop-platform-knowledge-governance-design.md`（知识对象生命周期）

## Current Baseline

- 规范（WI1，owner doc §5）：AI MUST 读 facts/signals；MAY 引用 judgments 作输入；MUST NOT 改写 judgments 的类别、理由或 actor；AI 自己的结论 MUST 落为 `judgment`（带 actor/rationale/inputs）；人拥有 judgments 与假定复核。
- KMS 已有：知识对象类型 `decision`（`KNOWLEDGE_OBJECT_TYPES`）、对象生命周期 `draft|accepted|superseded|deprecated` 与 `setStatus`（`knowledge-objects.ts:438`）、`put()` 内容身份幂等、WI8 的 `derived-knowledge` 摄取、WI9 的只读查询面。
- 缺口：没有「决策记录」的写入面（把裁决与它所消费的 facts/signals 固化为对象），没有复核查询入口，也没有任何机制保证消费方不改写被消费条目的类别。
- 当前 `pnpm -C tools/knowledge-query run typecheck` 为红，仅来自并发在途未跟踪 `tests/runtime-corpus.test.ts`；不属于本计划，不作 verify key。
- 工作区：main checkout，HEAD `0acf0ce`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 新增 `src/decision-records.ts`：把一条裁决（question/verdict/actor/rationale/observedAt/consumed）写成 `decision` 知识对象；被消费条目的 `epistemic` 逐条**原样**记录，并以 `derived-from` 链接指向它们（缺失目标走既有 unresolvedLinks 诚实通道）。
- 提供人工复核入口：按状态列出待复核决策（含输入与类别快照），并允许人对决策做状态转移（`setStatus`）；复核**不得**改写决策 body、被消费条目的类别或理由。
- 新增 CLI `src/record-decision.ts`：记录、复核列表、状态转移；输出诚实 envelope。
- 用真实摄取数据留证：记录一条消费 `measured` fact 与 `proved` check 的决策，复核列表显示类别原样，状态转移后 body 不变，重复记录幂等。

## Non-Goals

- 不做校准（WI12）、不做全链路演练（WI14）。
- 不新增 HTTP/MCP 操作（本 WI 是记录与复核的 CLI 面；WI9 的查询面只读 `derived-knowledge`，不覆盖 decision 对象；若后续需要 HTTP/MCP 再开 WI）。
- 不改 `derived-knowledge` 摄取格式、不改 `derived-knowledge` 查询契约。
- 不修 `tests/runtime-corpus.test.ts` 造成的 typecheck 红。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §5、`docs/design/nop-platform-knowledge-governance-design.md`（对象生命周期）
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25（原生 TS type stripping）；SQLite 经 `node:sqlite`；无外部服务、无 LLM。
- 临时 DB 落 `_tmp/wi10/`（gitignored）。
- 无数据迁移；rollback = 删除新模块/CLI/测试。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/decision-records.test.ts tools/knowledge-query/tests/decision-records-cli.test.ts`（完整包套件含当前红的 golden test，不属本计划）
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 决策记录与复核模块

Targets: `tools/knowledge-query/src/decision-records.ts`、`tools/knowledge-query/tests/decision-records.test.ts`
Skill: none

- [x] Add：`src/decision-records.ts` 导出：
  - `DECISION_TYPE = 'decision'`、`REVIEW_STATUSES = ['draft','accepted','superseded','deprecated']`。
  - `parseDecisionBody(body)`：逐行 `<key>: <JSON>` 解析（与 WI8 body 编码同一规则），返回 `{format, fields, malformed}`；`format` 取自 `record-format`，缺省 `'other'`（不属于本命名空间）。
  - `recordDecision(store, { question, verdict, actor, rationale, observedAt, consumed = [], status = 'draft' })`：
    - `consumed` 只接受知识对象 id（`^ko_[0-9a-f]{32}$`；`put()` 的链接目标语法只认 `ko_...`/`nop-code:`/`vfs:`），非法 id 抛错。对每个 id `store.get(id)`；存在则把其 body 的 `epistemic`（无则 `null`）与 `channel` 原样快照；不存在则记 `resolved: false`（不伪造类别）。获取 ko id 的命令写在 Phase 3 留证里。
    - `observedAt` 必须是 ISO 8601 字符串（`Date.parse` 可解析且含 `T`），否则抛错。
    - `KnowledgeObjectInput`：`type: 'decision'`、`title: 'decision :: <question>'`、`status`（默认 `draft`）、`provenance`（sourcePath `decision-record:<actor>`、contentHash = `sha256(JSON.stringify({question,verdict,actor,rationale,observedAt,consumed: sortedUniqueIds}))`（键序固定如上）、capturedAt = observedAt、producer = actor）。body 每行 `<key>: <JSON>`：`record-format: "decision-record-v1"`（命名空间标记）、`question`、`verdict`、`actor`、`rationale`、`observedAt`，以及**一行** `inputs: [{"id","epistemic","channel","resolved"},...]`（按 id 去重升序）。`links: [{type:'derived-from', to: <ko id>}]`（去重）。
    - 返回 `{object, created}`（`put()` 幂等）。
  - `decisionReviewFor(store, { status, actor } = {})`：只取 `provenance.sourcePath` 以 `decision-record:` 开头**且** body `record-format === 'decision-record-v1'` 的 `decision` 对象（governance 转移记录 `ko:<id>` 与 ADR 的 `decision` 对象不进本命名空间、不被计为 malformed）；解析 body、按 status/actor 过滤、稳定排序（`(observedAt, objectId)`），返回 `{filters, decisions: [{objectId, status, question, verdict, actor, rationale, observedAt, inputs:[{id, epistemic, channel, resolved}]}], counts: {byStatus, byActor}（过滤后）, malformed, total}`；只读。
  - `reviewDecision(store, { koId, to, actor, rationale, capturedAt })`：委托 `governance.ts` 的 `transitionObject`（`ALLOWED_TRANSITIONS` 是唯一转移表；`reason = '<actor>: <rationale>'` 非空；`capturedAt` 注入），返回 `{object, record, recordCreated}`；不触碰决策 body。人工复核因此留下带 actor/rationale 的 governance decision 记录，koId 即被复核对象。
- [x] Decision：复核入口复用 `governance.transitionObject` 而不是裸 `setStatus`：后者允许任意状态互转、无 reason/actor、无历史记录，会绕开治理设计 §4；前者校验 `ALLOWED_TRANSITIONS`、强制 reason、并追加 decision 记录。备选是自定义转移表（被否：第二份治理规则）。复核不改决策 body（§5）。
- [x] Decision：`consumed` 的类别取被消费对象 body 的 `epistemic` 原文；对象不是 derived-knowledge 或无该字段时为 `null`（诚实缺失），绝不按通道推断。
- [x] Proof：单测（内存 SQLite）：记录一条消费 2 个对象（一个 measured fact、一个 proved check）的决策 → body 快照与链接正确、`created: true`；重复记录同内容 → `created: false`；consumed 含不存在 id → `resolved:false` 且 epistemic null；`decisionReviewFor` 按 status/actor 过滤、counts、排序；`reviewDecision` 合法转移成功、非法转移抛错、转移后决策 body 与链接不变，且**被消费对象的 body/epistemic 在记录与复核前后逐字节不变**；坏 body（本命名空间内）→ malformed 计数，非本命名空间对象不被计入。
- [x] Proof：`node --test tools/knowledge-query/tests/decision-records.test.ts` 全绿。

Exit Criteria:

- [x] 决策对象记录 question/verdict/actor/rationale/observedAt 与逐条输入快照；类别原样、缺失为 null。
- [x] 复核面只读列表 + 状态转移；无任何改 body/类别的入口（有测试证明）。
- [x] 幂等去重由 `put()` 证明。
- [x] 单测 exit=0。

## Phase 2 — CLI：记录、复核、状态转移

Targets: `tools/knowledge-query/src/record-decision.ts`、`tools/knowledge-query/tests/decision-records-cli.test.ts`
Skill: none

- [x] Add：CLI `node tools/knowledge-query/src/record-decision.ts`：
  - 记录：`--question <s> --verdict <s> --actor <s> --rationale <s> --observed-at <iso> [--consumed <ko_id[,ko_id...]>] [--initial-status <draft|accepted>]`。
  - 复核列表：`--review [--review-status <s>] [--review-actor <s>]`（只读；`--review` 在 `flagNames` 中声明为布尔）。
  - 状态转移：`--transition <ko_id> --to <status> --actor <s> --rationale <s>`。
  - 公共：`--db <p> --blob-root <d> --repo-root <d> --help`；三个动作必须恰好出现一个，否则用法 exit 2。
  - 退出码与诊断：`--to` 非法/同状态、未知 ko id、DB 打不开、参数缺失 → exit 1，stderr 前缀 `[record-decision] <message>`；`--help` 与成功 exit 0。
  - stdout JSON envelope（键稳定）：`{schema:'decision-record-v1', action, objectId?, created?, review?, transition?}`；review 为 `decisionReviewFor` 的结果，transition 为 `{recordId, koId, from, to, reason, capturedAt}`。
- [x] Proof：CLI 测试（临时 DB）：记录 → envelope `created:true`；重跑 → `created:false`；`--review` 输出含输入类别；`--transition` 后 `--review --review-status accepted` 可见且决策 body 未变、governance 记录带 actor/rationale；非法转移（对 `deprecated` 再 `accepted`）exit 1；未知 id exit 1；缺参数/坏 DB 的退出码与前缀；`--help` exit 0。
- [x] Proof：`node --test tools/knowledge-query/tests/decision-records-cli.test.ts` 全绿。

Exit Criteria:

- [x] 三个动作（记录/复核/转移）都有测试；退出码与 stderr 前缀固定。
- [x] envelope 键稳定且不含时间戳以外的易变值（observedAt 来自输入）。
- [x] 单测 exit=0。

## Phase 3 — 文档、真实留证与收尾

Targets: `docs/design/knowledge-surface-epistemics.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：owner doc §5 增一句实现指针：决策记录与复核入口的实现位置（`tools/knowledge-query/src/decision-records.ts` + `record-decision.ts`），规则仍只在 §5。
- [x] Proof：真实端到端（`_tmp/wi10/`）：
  - `mkdir -p _tmp/wi10`
  - 用 WI8 CLI 摄取 **committed** 四通道 fixture `tools/knowledge-query/tests/fixtures/derived-knowledge-report.json`（含 1 proved check + 1 measured fact）到 `_tmp/wi10/ko.sqlite`：`node tools/knowledge-query/src/ingest-knowledge-report.ts --report tools/knowledge-query/tests/fixtures/derived-knowledge-report.json --db _tmp/wi10/ko.sqlite --blob-root _tmp/wi10/blobs`。
  - 取 ko id：`node -e` 调 `derivedKnowledgeFor(store,{})` 打印 `items[].objectId`（checks/facts 各取一个），把真实 id 写进下一条命令。
  - 可选：再摄取 `_tmp/wi9/all-facts.json`（428 facts）作真实规模数据。
  - `node tools/knowledge-query/src/record-decision.ts --question ... --verdict accept --actor ai:maintainer --rationale ... --observed-at 2026-12-21T11:00:00Z --consumed <factId>,<checkId> --db _tmp/wi10/ko.sqlite --blob-root _tmp/wi10/blobs`
  - 重跑去重、`--review --review-status draft` 打印输入类别、`--transition <decisionId> --to accepted --actor human:maintainer --rationale ...` 后复核、再次读取 body 确认未变。
  - 记录实际 id 与计数。
- [x] Proof：`test` 与 `doc-hygiene` 绑定命令实测 exit=0，结果写入 `## Verification`；记录 typecheck scoped 状态（只允许 runtime-corpus.test.ts 的既有错误）。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] owner doc 只有实现指针，无规则复制。
- [x] 真实留证包含记录、去重、复核列表、状态转移、body 不变。
- [x] `test` 与 `doc-hygiene` 全绿并记录；typecheck scoped 结论有记录。
- [x] 日志条目落地。
- [x] Roadmap WI10 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI10）。

## Execution

- Executor: wi10-executor

## Draft Review Record

- dispatch review #review-wi10-20261221-1-c9e4a7b2 to wi10-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi10-20261221-1-c9e4a7b2
  - 被消费 id 的口径不可执行：`recordDecision` 对每个 consumed id 调 `store.get(id)`，又把同一字符串写成 `derived-from` 链接；但 `KnowledgeObjectStore.put` 的链接校验只接受 `ko_...` 或 `nop-code:`/`vfs:` 目标（`knowledge-objects.ts:223-237`），而 Phase 3 要取的 “fact id / check id” 是报告条目 id（如 `fact-7ec...`、`C1`）。按字面执行：`get` 恒为 null，`put` 随即抛 “must be a ko_ id or a nop-code:/vfs: anchor ref”，真实留证跑不通。请把 consumed 钉死为 `ko_...` 知识对象 id（先用 `isKoId` 校验，非 ko id 直接报错），并给出取得这些 id 的确切命令。
  - Phase 3 的真实输入不满足证明目标且不可冷启动重放：`_tmp/wi9/all-facts.json` 实测 `checks: 0`（428 facts），无法取得 “proved check”；该文件在 `.gitignore` 的 `_tmp/` 下，计划只写 “或按 WI7 命令重放” 而没有命令。请改用已提交的四通道 fixture `tools/knowledge-query/tests/fixtures/derived-knowledge-report.json`（各通道 1 条），或写出完整的 fsm-check 生成命令；并写出 `correlate.mjs` 重建与 `ingest-knowledge-report` 摄取的确切命令行（WI9 计划已有前者）。
  - 复核状态转移绕过了既有生命周期治理：`reviewDecision` 委托 `setStatus`（`knowledge-objects.ts:438`），后者只校验状态属于四值集合，任意状态可转任意状态，且不记录 reason/actor、不写追加日志、superseded 不回链；而 `governance.ts` 已有 `ALLOWED_TRANSITIONS` 与 `transitionObject`（校验转移表、必填 reason、追加 decision 记录、superseded 写 supersedes 回链），正是 `nop-platform-knowledge-governance-design.md` §4 的「status 变迁记录在 decisions 风格的追加日志中；superseded 对象保留并回链」。请复用 `transitionObject`（CLI 增 `--reason`/`--from`）或显式定义自己的转移表与审计记录，并说明与既有 decision body 格式如何共存；Phase 1 的 “非法状态抛错” 必须测非法转移（如 accepted→draft），不只是集合外状态。
  - 人工复核没有留下判断记录：计划把复核限定为 “只做状态转移”，但 owner doc §5 规定人的裁决 MUST 记录为 judgment，且人拥有 judgments 与假定复核；只翻 status 不记录 actor/rationale/inputs，无法复审。请让复核动作至少写一条带 actor/rationale/inputs 的 judgment/decision 记录，或留下裁决理由的等价审计，并保留只读复核列表。
  - 复核列表没有命名空间过滤，会混入外来 decision 对象：`decisionReviewFor` 计划 “列出 decision 对象” 并用 `parseDecisionBody` 解析，但 decision 类型已有别的生产者与 body 约定：`governance.ts` 的转移记录（producer `wi3-governance`，body 为 `{koId, from, to, reason, capturedAt}` 的 JSON）与 `producers.ts` 的 ADR 采集（body 为 markdown）。它们会被计成 malformed 并以缺失字段进入 decisions。请按 producer/sourcePath（如 `decision-record:` 前缀）限定读取范围，或定义显式格式判别与外来 body 的跳过/投影规则，并在测试中放一条 governance 转移记录验证不会混入。
  - body 契约未钉死：每条 consumed 写一行 `input: {...}`，但 “与 WI8 body 编码同一规则” 的 `parseDerivedBody` 对重复键是后者覆盖，复核时只剩最后一条输入，与 Phase 1 期望的两条输入矛盾；consumed 的顺序/去重也未规定（同一集合换序会得到不同对象 id）。请改为单行 `inputs: [...]` 或明确累积规则与顺序，定义 `parseDecisionBody` 的返回形状、malformed 对象是包含还是跳过、counts 在过滤前还是过滤后；把 `contentHash = canonical 输入` 写成具体的规范函数（字段、排序、哈希），并规定 `observedAt` 的 ISO 校验。
  - CLI 契约不完整且与 `parseArgs` 不符：`--set-status <id> <status>` 实测解析为 `{'set-status':'ko_abc', _:['accepted']}`，照 usage 实现会丢 status；`--review` 未列入布尔 flagNames 时会吞掉下一个 `--status`；`--status` 在记录动作是对象状态、在复核动作是过滤条件，`--actor`/`--review-actor` 也不一致；envelope 的 `action` 取值、`--db`/`--blob-root` 默认值（无默认值时 `--repo-root` 何用）、多动作并用的行为、非法状态/未知 id/坏 DB 的退出码均未定义。另需规定 `--status accepted` 对已存在的 draft 对象会因 `put()` 短路而静默无效。请逐条固定并补测试。
  - 类别不可改写的证明只覆盖决策对象：测试只断言转移后 decision 的 body/链接不变，没有断言被消费对象的 `epistemic`/body 在 record 与 review 前后不变。请对每个 consumed 对象做前后快照比对，并断言该模块不调用 `put`/`setStatus`/`addLink`/`addAnchor` 写它们。

- dispatch review #review-wi10-20261221-2-5b8e2c74 to wi10-reviewer
- 2026-12-21：iteration 2，共识 pass #review-wi10-20261221-2-5b8e2c74
  - 逐条复核 iteration 1 的 8 个阻塞项：consumed 已限定为 `ko_...` 并在模块内校验；Phase 3 改用 committed 四通道 fixture 并给出确切摄取命令；复核转移改为委托 `governance.transitionObject`（`ALLOWED_TRANSITIONS` + 必填 reason + 追加 decision 记录）；reason 携带 `<actor>: <rationale>`；复核列表按 `decision-record:` 前缀 + `record-format` 命名空间过滤；body 固定单行 `inputs`、contentHash、ISO observedAt、过滤后 counts、命名空间内 malformed；CLI 使用布尔 `--review`、`--review-status`、`--transition/--to`、单动作与退出码；不可改写证明覆盖被消费对象的 body/epistemic。
  - 实测证据：`node tools/knowledge-query/src/ingest-knowledge-report.ts --report tools/knowledge-query/tests/fixtures/derived-knowledge-report.json --db <tmp>/ko.sqlite --blob-root <tmp>/blobs` exit=0，四通道各 1 个对象；`derivedKnowledgeFor(store, {})` 返回 proved check `ko_5dddb5647dc2945f97a2ee98b2b66dfb` 与 measured fact `ko_d87a4062dde34ed78090700bc56e20be`，Phase 3 取 id 的步骤可执行；fixture 的 check 为 `proved`、fact 为 `measured`。
  - 复核 `transitionObject`：`ALLOWED_TRANSITIONS` 为 draft→accepted/superseded/deprecated、accepted→superseded/deprecated、superseded→deprecated、deprecated 终态；`TransitionInput` 要求 `from`，`to: superseded` 时要求 `successorId`；计划只测 accepted 与 deprecated→accepted 的非法转移，覆盖了转移表的主路径。
  - typecheck 实测 exit=2，仅 `tests/runtime-corpus.test.ts` 两条既有错误；golden test 实测 exit=1（红），scoped `test` 的理由成立；HEAD `0acf0ce` 与计划一致。
  - 非阻断残余（执行时可顺手钉死，不影响 WI10 结果）：`reviewDecision` 的入参未写 `from`，实现应显式从 `store.get(koId).status` 读取（或 CLI 增 `--from`）；CLI 未提供 `--successor`，因此 `--to superseded` 必然以缺参 exit 1；`--initial-status` 对已存在对象是 `put()` 短路（状态不更新），应在 usage 注明只在创建时生效；`--db`/`--blob-root`/`--repo-root` 是必填还是默认值、envelope `action` 的取值集，以及命名空间内坏 body 是否进入 `decisions[]`/`total` 的口径未写。

## Verification

- pass test wi10-executor-20261221-1 exit=0 payload=c2a3a52f3fdc1cdc2a9ba8e374f27bc8cbbfde7a5447dd39ec2052f8606f6c0f
- pass doc-hygiene wi10-executor-20261221-2 exit=0 payload=c2a3a52f3fdc1cdc2a9ba8e374f27bc8cbbfde7a5447dd39ec2052f8606f6c0f
- evidence typecheck scoped: `pnpm -C tools/knowledge-query run typecheck` exit=2, only the two pre-existing `tests/runtime-corpus.test.ts` errors (in-flight work outside this plan); zero errors in the new files.
- evidence record/review (`_tmp/wi10/`): committed four-channel fixture ingested (4 minted); decision `ko_74a09189c0cc7f97f150645685617f09` consumed `ko_d87a4062dde34ed78090700bc56e20be` (measured fact) + `ko_5dddb5647dc2945f97a2ee98b2b66dfb` (proved check); re-run `created:false`; human review draft→accepted appended governance record `ko_83e5160826e2e13c02aa429c7e5fe14e` (reason carries actor+rationale); decision body hash `56943625ad82c59096250e89d075aa3a9d2c04a750b8cf467520c7711d6dfc3f` unchanged before/after, 2 `derived-from` links unchanged, review list counts byStatus draft=1→accepted=1.
- payload c2a3a52f3fdc1cdc2a9ba8e374f27bc8cbbfde7a5447dd39ec2052f8606f6c0f base=0acf0ce059ec80457c4e9ba92d25e8632337295a paths=["docs/design/knowledge-surface-epistemics.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-1930-wi10-decision-records-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/knowledge-query/src/decision-records.ts","tools/knowledge-query/src/record-decision.ts","tools/knowledge-query/tests/decision-records-cli.test.ts","tools/knowledge-query/tests/decision-records.test.ts"]

## Closure

- dispatch audit #audit-wi10-20261221-1-2f9c6b13 to wi10-auditor
- accepted #audit-wi10-20261221-1-2f9c6b13: independent closure audit passed; all Phase/Exit items re-verified against the repo and the 8 declared paths delivered payload=c2a3a52f3fdc1cdc2a9ba8e374f27bc8cbbfde7a5447dd39ec2052f8606f6c0f ownership=whole-files
  - verify `test` re-run: `node --test tools/knowledge-query/tests/decision-records.test.ts tools/knowledge-query/tests/decision-records-cli.test.ts` exit=0 (15 tests, 15 pass, 0 fail); `doc-hygiene` re-run: check-doc-references + check-doc-timeliness + check-docs-garbled exit=0 (garbled diagnostic: 205 scanned, 5 candidates, 4 likely garbled, 1 needs review, none of them in this payload).
  - e2e replay in a fresh `_tmp/wi10-audit` DB: committed four-channel fixture ingested (4 minted); decision `ko_22d8135932061b0cc1dc576e35ac85d3` consumed proved check `ko_5dddb5647dc2945f97a2ee98b2b66dfb` + measured fact `ko_d87a4062dde34ed78090700bc56e20be`; re-run `created:false`; `--review --review-status draft` showed the verbatim classes; CLI transition draft→accepted with actor/rationale; review then shows accepted; governance record `ko_0a3b9c7126e9cff262905cb93f7557a0` carries reason `human:auditor: rechecked the class snapshot independently`; decision body hash and its two `derived-from` links unchanged; both consumed objects byte-identical before/after.
  - namespace probe: governance (`ko:<id>` provenance) and ADR decision objects excluded from the review list and never counted malformed; a namespaced damaged body counted exactly once (malformed 0→1) while total stayed 3.
  - consumed ids: only `ko_...` accepted (`fact-1`, `C1`, `nop-code:Foo.bar`, `ko_xyz` all rejected exit 1); a missing target is recorded `resolved:false` with null epistemic/channel, never inferred.
  - CLI re-measured: same-status, unknown ko id, unknown `--to`, unopenable DB, missing required args and `--to superseded` without `--successor` all exit 1 with the `[record-decision]` prefix; `--review` + `--transition` exits 2; `--help` exits 0; `--review` is declared boolean and `--review-status` is not overloaded.
  - typecheck scoped: `pnpm -C tools/knowledge-query run typecheck` exit=2 with only the two pre-existing `tests/runtime-corpus.test.ts` errors (in-flight work outside this plan); zero errors in this plan's files.
  - ownership: snapshot re-run emitted payload=c2a3a52f3fdc1cdc2a9ba8e374f27bc8cbbfde7a5447dd39ec2052f8606f6c0f base=0acf0ce059ec80457c4e9ba92d25e8632337295a paths= the 8 declared paths; the roadmap diff is only the M3-WI10 checkbox and no other tracked file is modified.

## Deferred But Adjudicated
