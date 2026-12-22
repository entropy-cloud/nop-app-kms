---
status: active
mission: erp-customization-qa
work-item: C1-WI5
verify: [test, typecheck, ingest-selftest, ingest-test, ingest-erp, doc-refs, doc-timeliness]
---

# 2026-12-22-2125-wi5-config-surface-ingest-plan 配置面 ingest（C1-WI5）

> Source: `docs/roadmaps/erp-customization-qa-roadmap.md` C1-WI5；定制面普查 `docs/analysis/2026-12-22-2005-erp-customization-surface-census.md` §2/§4
> Related: `docs/plans/erp-customization-qa/2026-12-22-2024-wi4-delta-override-graph-plan.md`（同一 roadmap 的前一交付）；`docs/architecture/knowledge-query.md` §Model Package Walker

## Current Baseline

- 配置面来源（erp checkout `/Volumes/data2/app/nop-app-erp`，2026-12-22 只读实测，`ERP_DIR` 可覆盖；checkout 当时有 358 个未提交条目，计数是运行时刻事实）：
  - `Erp*Constants.java` **40** 个（`find . -name 'Erp*Constants.java' -not -path '*/target/*'`），形如 `String CONFIG_ALLOW_NEGATIVE_STOCK = "erp-inv.allow-negative-stock";`；效果注释以前置 Javadoc 为主（40 文件内 326 个 `CONFIG_` 声明实测：**240** 个前置 `/** ... */`、52 个 `//`、34 个无注释），默认值常在同文件以 `*_DEFAULT` 常量给出（例：`CONCURRENT_DEDUCT_MAX_RETRY_DEFAULT = 5`）。
  - holder 风格另见 `ErpCtConfigs.java`（`module-contract/erp-ct-service/...`）：**30** 个 `String CFG_* = "erp-ct...."` 键、**21** 个 `DEFAULT_*` 默认值常量，消费方形如 `AppConfig.var(ErpCtConfigs.CFG_APPROVAL_ENABLED, false)`（`ErpCtContractBizModel.java:147`）——键声明不总是 `CONFIG_` 前缀，读取也不总是 `getConfig`。
  - `"erp-*"` 形状的 Java 字面量唯一值 **476** 个（`grep -rhoE '"erp-[a-z0-9.-]+"' --include='*.java' module-*/ app-erp-all/ src/ | grep -v target | sort -u | wc -l`；普查时点记录 429，因并发未提交改动而变化）。放宽为 `"erp-[^"]*"` 得 616 个，其中混有日志文本（如 `erp-aps-auto-dispatch enabledHours parse failed ...`）——**476 只是候选字符串下界，不是配置键集合**。
  - `application.yaml` **20** 份（非 target/非 _dump）；实测其中 **0** 个 `erp-*` 配置键（唯一命中是 `app-erp-all/src/main/resources/application.yaml:87` 的 `erp-common:` YAML 段，不是配置键）。
  - 字典 `*.dict.yaml` **300** 个（非 target/非 _dump），结构为 `label/locale/valueType/description/options[{label,value,description}]`。
  - ORM XML：非 `_dump`/非 `target` 共 **58** 个 = `module-*/model/app-erp-*.orm.xml` **19** 个 + `_vfs/**/orm/*.orm.xml` **39** 个；`ext:dict` 唯一引用在 model 集上为 **296**，在全集上为 **314**。`tools/ingest-orm.mjs` 的既有约定是 **model 集为权威源**（`<input>/module-X/model/app-erp-X.orm.xml`）。
  - 凭证模板：`ErpFinVoucherTemplate`（head：code/name/acctSchemaId/businessType/voucherType/templateType/isActive/validFrom/validTo + `lines` to-many）与 `ErpFinVoucherTemplateLine`（line：lineNo/subjectCode「科目编码可含占位符」/dcDirection/amountExpression/accountKey/amountKey/memoTemplate）在 `module-finance/model/app-erp-finance.orm.xml:587` 与 `:623` 声明一次（`_vfs` 下有同名副本，见 Phase 2 的源集规则）。
- 消费侧：`tools/knowledge-query/src/walk.ts` 的 `walkPackages` 已按 `manifest.json` + `pipeline: model-package-v1` 发现包；`tools/knowledge-query/index.ts:226-285` 按 `manifest.packageKind` 分派（现有 `annotations`/`orm`/`model`，未知 kind 记为该包失败），stale 清理只覆盖 `['annotation','orm','model']`。`CHUNK_KINDS`（`src/kinds.ts:5-13`）是文档 chunk 注册表；包 chunk（如 `annotationChunk` 的 `kind: 'annotation'`）不经它登记，`/search` 的 kind 过滤默认 `[text, image-text]` 且拒绝未登记 kind（`src/search.ts:295-310`、`src/http.ts:2416-2418`）。
- 已有同类 ingest 工具与测试范式：`tools/ingest-model.mjs`、`tools/ingest-orm.mjs`、`tools/ingest-annotations.mjs`（`--self-test` 内嵌故障注入）与 `tools/tests/ingest-{model,orm,annotations}.test.mjs`；它们输出 `model-package-v1` 包（manifest.json + per-module JSON + indexes.json，确定性排序、单一时间戳）。`ingest-runtime.mjs` 走 `runtime-capture-v1`，不属该家族。
- 当前 `analyzed/erp-config/` 不存在；`analyzed/erp-{orm,model,annotations}` 已存在（gitignored 数据面）。`pnpm -C tools/knowledge-query test` 基线 771 tests / 760 pass / 0 fail / 11 skipped，`typecheck` exit=0。

## Goals

- 新增 `tools/ingest-config.mjs`：把 config key、字典、凭证模板结构摄入为 `analyzed/erp-config/`（`pipeline: model-package-v1`、`packageKind: config`），每条记录带参数名、默认值、声明出处（file:line）、效果注释、消费方、以及字典/模板的交叉索引。
- 把 `erp-config` 接入 knowledge-query：`packageKind === 'config'` 的 chunk 投影、索引分派、stale 清理与 owner doc；chunk 进入索引且可被检查工具读取（检索面 kind 过滤的既有缺口单独登记，见 Deferred）。
- 输出可重跑、可验证：确定性字节（除 manifest 单一 `generatedAt`）、`--verify` 对已写包做回链/哈希自校验、`--self-test` 故障注入。
- 保持与 erp 其他 ingest 相同的不变量：只读 erp checkout、缺失/损坏输入给诊断而不是假成功。

## Non-Goals

- 不判定配置项的运行时**取值**（NopSysVariable 的运行库值不在 checkout 内）；只记录声明默认值与 application.yaml 部署值（当前为 0）。
- 不生成业务语义真值：效果注释原样保留出处，不做 AI 归纳。
- 不摄入 beans/xlib/task/biz-action（WI6）、不做定制点决策 registry（WI7）、不做基准（WI8）。
- 不把 `analyzed/erp-config/` 产物提交进 git（数据面，gitignored；可重跑命令即证据）。
- 不实现凭证模板的借贷平衡检查本身（WI10 消费本包结构）。
- 不扩展 `/search` 的 kind 白名单（配置 chunk 与 annotation/orm/model package chunk 同属既有检索缺口；本计划只交付索引面并登记 successor）。
- 不修复 411 个既有 lint 错误；不重建完整 analyzed 语料。

## Task Route

- Type: `implementation-only change`（新增 ingest 工具 + knowledge-query 包投影；无公共 REST 契约变化）
- Owner Docs: `docs/architecture/knowledge-query.md`（§Model Package Walker 与新增 §Config Surface Package，Phase 4 更新）；输入契约参考 erp `docs/architecture/customization-capabilities.md`（只读）
- Skill Selection Basis: 无专门技能适用；标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25（v25.3.0 实测）+ pnpm；`tools/knowledge-query/node_modules` 已存在；零新增 npm 依赖（YAML 用 `tools/vendor/js-yaml.mjs`）。
- 只读依赖：erp checkout `/Volumes/data2/app/nop-app-erp`（`ERP_DIR` 覆盖）。Phase 4 的 `ingest-erp` 需要它存在。
- 无需端口、数据库、模型端；不启动服务。
- Verification-key bindings（`test`/`typecheck`/`doc-*` 来自 `docs/context/project-context.md`，其余为本计划定义）：

| Key | Command |
| --- | --- |
| `test` | `pnpm -C tools/knowledge-query test` |
| `typecheck` | `pnpm -C tools/knowledge-query run typecheck` |
| `ingest-selftest` | `node tools/ingest-config.mjs --self-test` |
| `ingest-test` | `node --test tools/tests/ingest-config.test.mjs` |
| `ingest-erp` | `node tools/ingest-config.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/erp-config-check --verify` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — 工具骨架与 config key 提取（Constants + 字面量 + application.yaml）

Targets: `tools/ingest-config.mjs`, `tools/tests/ingest-config.test.mjs`
Skill: none

- [x] (Add) `tools/ingest-config.mjs` 骨架（范式对齐 `ingest-model.mjs`）：`TOOL = { name: 'ingest-config', version: '1.0.0' }`、`PIPELINE_ID = 'model-package-v1'`、`DEFAULT_INPUT = '/Volumes/data2/app/nop-app-erp'`、`DEFAULT_OUTPUT = 'analyzed/erp-config'`；CLI `--input/--output/--self-test/--verify`（不提供 `--module`，避免未定义语义）；退出码 0 完成、1 error 级违规（包仍写出供诊断，manifest.status=violations）、2 用法/IO；确定性写盘（键排序、仅 manifest.generatedAt 一个时间戳），输出目录的 5 个固定文件原地覆盖写（文件集固定，无 stale 清理问题）。
- [x] (Add) **config key 语法与分类规则（钉死）**：形状正则 `KEY_RE = /^erp-[a-z0-9]+(?:[.-][a-z0-9]+)*$/`（与普查同一形状）。一个 `"erp-..."` 字符串只有属于下列至少一类才是 key：`constant`（任意 `String <FIELD> = "erp-..."` 字段声明，记录 holder 类与前缀 `CONFIG_`/`CFG_`/其他）、`config-read`（作为 `getConfig(...)`/`ConfigHelper.*`/`NopSysVariable*`/`AppConfig.var(...)`/`AppConfig.getConfigProvider()` 的实参，或经 `*Constants.CONFIG_<X>`/`*Configs.CFG_<X>` 引用）、`yaml`（application.yaml 的叶子键）。形状匹配但不属任何类的字面量记入 `candidates`（带 file:line），**不进入 keyCount**，日志文本因此不会污染键表。`keyCount = |constant ∪ config-read ∪ yaml|`；三个来源计数与 candidates 计数全部写入 manifest.totals。
- [x] (Fix) KEY_RE 扩展：接受 `erp.` 前缀（`/^erp[.-][a-z0-9]+(?:[.-][a-z0-9]+)*$/`），但 dot-form 的 `constant` 只认字段名前缀 `CONFIG_`/`CFG_`（`erp.err.*` 等错误码常量不得成为 key）。实测 5 个真实配置键因此前未摄入：`erp.audit.field-read.enabled`、`erp.data-auth.role-row-filter-enabled`、`erp.inv.costing.unit-cost-scale`、`erp.multi-company.org-isolation-enabled`、`erp.multi-company.org-isolation-fail-closed`。匹配 `^erp\.err\.` 的字符串归入独立的 error-code 桶（只计数，不逐个列入 candidates），其余未分类 dot-form 字符串才进 candidates；同步更新 self-test fixture 与计数。
- [x] (Decision) 语法扩展是执行期实测修正：旧 KEY_RE 只覆盖普查用的 `erp-` 形状，而 `erp.` 前缀同样是真实配置键命名空间（5 个 CONFIG_/CFG_ 常量）。守卫用字段名而非值形状，避免把 859 个 `erp.*` 字符串中的 `erp.err.*` 错误码摄入键表。残留风险：`erp.` 命名空间的非配置语义仍只作为 candidates 记录。
- [x] (Add) Java 提取（受限解析，非完整 parser）：递归 `module-*/`、`app-erp-all/`、`src/` 的 `*.java`（排除 `target/`），收集常量声明、字面量出现、holder 引用；每个 key 记录 `declarations: [{file,line,fieldName,holderClass,kind,defaultValue?,comment,commentStyle,sourceScope}]`。`comment` 取紧邻前置注释块原文（优先 Javadoc `/** ... */`，否则连续 `//` 行，记录起止行号）；默认值同时尝试 `<X>_DEFAULT`（去掉 `CONFIG_`/`CFG_` 前缀）与 `DEFAULT_<X>`，候选限定在同一 holder 类/文件内；同一命名有多个候选（即使值相同）也记 ambiguous diagnostic，不任选。
- [x] (Decision) Java 扫描包含 `src/test` 源码（与普查口径一致）：每条 declaration/consumer 记录 `sourceScope: 'main' | 'test'`（路径含 `/src/test/` 即 test）；`keyCount` 不区分 scope，indexes/查询可按 scope 过滤。备选“排除测试”被拒绝：测试里的覆盖点同样是“如何定制”的证据。
- [x] (Add) application.yaml 索引：解析 20 份 `application.yaml`（js-yaml），扁平化为**叶子 dotted key**（`erp-common:` 这类中间节点不当作配置键），只保留匹配 `KEY_RE` 的叶子；当前预期为空集并记录 `yamlKeys: 0`。同键多值时全部保留并诊断。
- [x] (Add) 消费方索引：常量字段引用与 key 字面量的非声明行 → `consumers: [{file,line,symbol}]`（symbol = 最接近的类/方法名，受限解析）；无法归属的行进 diagnostics，不静默丢弃。
- [x] (Decision) 计数口径：普查的 429/476 都是**候选字面量下界**；本工具的 `keyCount` 以三类来源并集为准并在 manifest 记录分项。残留风险：常量经 `getConfig(FIELD)` 间接消费时只能定位到常量声明（记 `via-constant`，不猜测调用链）。
- [x] (Add) `--self-test`：内嵌临时 fixture（Constants 文件含 Javadoc 注释+`_DEFAULT`、holder 文件含 `CFG_`+`DEFAULT_`+`AppConfig.var` 消费方、一份 application.yaml、一个仅形状匹配的日志字面量、一行坏输入）断言分类、两种默认值命名、Javadoc/`//` 注释风格、候选排除与诊断；`tools/tests/ingest-config.test.mjs` 只用 fixture 断言 CLI 退出码、`--self-test`、确定性字节与各来源计数（真实 checkout 断言留给 `ingest-erp` 键，保持 sibling 工具的 fixture-only 约定）。
- [x] (Proof) `node tools/ingest-config.mjs --self-test` 与 `node --test tools/tests/ingest-config.test.mjs` 通过。

Exit Criteria:

- [x] config key 表包含 name/default/declaration(file:line)/comment/consumers/applicationDefaults，三来源与 candidates 计数已记录，坏输入进 diagnostics 且退出码符合约定。
- [x] 语法规则由测试证明：日志文本形状的字面量进 candidates 而不进 keyCount；重复运行输出逐字节相同（除 manifest.generatedAt）。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 2 — 字典与凭证模板结构提取

Targets: `tools/ingest-config.mjs`, `tools/tests/ingest-config.test.mjs`
Skill: none

- [x] (Decision) **ORM 源集钉死**：只读 `module-*/model/app-erp-*.orm.xml`（19 个，与 `tools/ingest-orm.mjs` 的权威源约定一致）。`_vfs/**/orm/*.orm.xml`（39 个）不读，数量写入 manifest.diagnostics（`ormSourceExcluded`），避免同一实体被两份声明重复计数、也避免字典反链随文件读取顺序变化。残留风险：`_vfs` 副本若含 model 集没有的运行时字段，本包不覆盖（model 集是权威契约）。
- [x] (Add) 字典摄入：遍历 `*.dict.yaml`（排除 `_dump`/`target`），js-yaml 解析；字典名 = `_vfs/dict/` 之后相对路径去扩展名（如 `erp-inv/ownership-transfer-type`）；记录 `{name,label,locale,valueType,description,options:[{value,label,description}],module,source:{file,sha256}}`。坏 YAML → diagnostics + 该文件计入 failed，不中断其他文件。
- [x] (Add) `ext:dict` 交叉索引：从钉死的 model ORM 集提取 `ext:dict` → `dictName → [{file, entity, prop}]`，与字典记录互相回链。
- [x] (Add) 凭证模板结构：从 `module-finance/model/app-erp-finance.orm.xml` 提取 `ErpFinVoucherTemplate` 与 `ErpFinVoucherTemplateLine` 的字段（displayName/stdDataType/mandatory/defaultValue/ext:dict）与关系（`lines` to-many、`template` to-one），每字段带 file:line；显式标注 `balanceInputs: ['dcDirection','amountExpression','subjectCode']` 供 WI10 消费。
- [x] (Decision) **严重级分类（钉死，解决 exit-code 矛盾）**：
  - `error`（退出码 1，写包但 manifest.status=violations）：JSON 不可解析/缺必需字段/记录 id 重复、indexes.json 指向包内不存在的记录、manifest 记录的 sha256 与文件不符。
  - `diagnostic`（退出码 0，写入 manifest.diagnostics）：ORM `ext:dict` 目标不在 300 个字典中（grep 口径 4 个，其中 3 个是 XML 注释占位 `erp-ast/<dict-name>`、`erp-md/<dict-name>`、`erp-sal/<dict-name>`；XML 解析后真实外部字典 1 个：`wf/approve-status`）、字典无 ORM 引用（实测 8 个）、默认值关联歧义、无法归属的 Java 行、被排除的 `_vfs` ORM 副本。
  - `info`（退出码 0）：计数摘要。外部平台字典不设 allowlist、不伪造成包内记录。
- [x] (Decision) **`--verify` 契约（钉死）**：只读 `--output` 指向的已写包（5 个文件），重新解析并校验 manifest 文件/哈希、JSON schema 形状、indexes 的包内引用完整性；**不**重读 erp 源。退出码 0 = 无 error（diagnostic 允许）、1 = 有 error、2 = 用法/IO。因此真实 erp 数据下 `ingest-erp` 为 exit 0，而 self-test 注入的包内断链返回 1。
- [x] (Decision) 包内文件布局固定为 `manifest.json` + `config-keys.json` + `dictionaries.json` + `voucher-templates.json` + `indexes.json`；`indexes.json` 的基数为 `keyToFile: key → [file…]`、`dictToOrmRefs: dict → [{file,entity,prop}…]`、`entityToFields: entity → [field…]`、`consumerToKeys: file → [key…]`（全部排序）。备选“每模块一个 JSON”被拒：一个 key 的声明与消费方常跨模块，切分会破坏单一记录。
- [x] (Decision) **manifest schema 固定字段**：`{ pipeline, packageKind, tool:{name,version}, input, generatedAt, status:'complete'|'violations', files:[{path,sha256,bytes}], totals:{keys,constants,configReads,yamlKeys,candidates,dictionaries,ormDictRefs,templateEntities,templateFields}, diagnostics:[{severity:'error'|'diagnostic'|'info', code, message, file?, line?}] }`。`--verify` 即按此 schema + `files` 哈希 + indexes 包内引用校验；`keyToFile`/`dictToOrmRefs` 指向 erp 源码（包外），只校验为非空字符串，不做存在性检查；`consumerToKeys` 的 file 必须出现在 config-keys 的 consumer 集，`entityToFields` 的 entity 必须出现在 voucher-templates。
- [x] (Add) chunk 的 keyword 携带多值时全部保留（`module=<m>`、`source=<file>` 每个不同值各一个，排序），不是任选其一。
- [x] (Add) 扩展 `--self-test` 与工具测试：字典含 options/缺字段/坏 YAML、`ext:dict` 双向回链与外部 dangling、模板 head/line 字段与 `balanceInputs`、`--verify` 对包内断链返回 1。
- [x] (Proof) `node tools/ingest-config.mjs --self-test` 与 `node --test tools/tests/ingest-config.test.mjs` 通过。

Exit Criteria:

- [x] 字典数、model 集 `ext:dict` 引用数、凭证模板 head/line 字段数在真实 erp 输入上被记录；坏 YAML 只影响该文件并有诊断。
- [x] `--verify` 对人为注入的包内断链返回 1、对完整包返回 0；外部 dangling 字典引用只产生 diagnostic。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 3 — knowledge-query 接入（config package 投影）

Targets: `tools/knowledge-query/src/config-corpus.ts`（新增）, `tools/knowledge-query/index.ts`, `tools/knowledge-query/tests/config-corpus.test.ts`
Skill: none

- [x] (Add) `src/config-corpus.ts`：`CONFIG_PACKAGE_KIND = 'config'`；`configPackageChunks(dir, manifest)` 读取三个 JSON + indexes，生成确定性 chunk：
      - 每个 config key 一个 `kind: 'config-key'` chunk（title `config: <key>`；text 含 default/declaration/comment/consumers；keywords 含 `key=<key>`、全部 `module=<m>`、全部 `source=<file>`）；
      - 每个字典一个 `kind: 'dictionary'` chunk（title `dict: <name>`；text 含 label/valueType/options；keywords `dict=<name>`、ORM 引用数）；
      - 每个模板实体一个 `kind: 'voucher-template'` chunk（title `voucher-template: <entity>`；text 含 head/line 字段与 `balanceInputs`；keywords `entity=<name>`）。
      必需 JSON 缺失/损坏时抛错（沿用包失败约定），不做半包。
- [x] (Add) `index.ts` 分派：`packageKind === 'config'` → `configPackageChunks`；`docClass = 'config'`；stale 包清理的 class 列表加入 `'config'`。annotations/orm/model 的行为逐字节不变。
- [x] (Add) `tests/config-corpus.test.ts`：fixture 包断言 chunk 数量/kind/keywords/确定性；缺文件抛错；`indexMain` 集成（复用现有 package fixture 模式）断言 config 包被索引且 stale 清理覆盖 `class='config'`。
- [x] (Decision) 检索面口径收窄：配置 chunk 与既有 annotation/orm-entity/model-artifact chunk 一样**进入索引**，但 `/search` 的 kind 过滤当前只默认 `[text,image-text]` 且拒绝未登记 kind（`src/search.ts:295-310`、`src/http.ts:2416-2418`），本计划不扩展该白名单。owner doc 必须写明实际可达路径与这一既有缺口；扩展 kind 面登记为 successor（见 Deferred）。
- [x] (Proof) `pnpm -C tools/knowledge-query test`（scoped: config-corpus）与 `pnpm -C tools/knowledge-query run typecheck` 通过。
- [x] (Proof) `ingest-erp` 键的语义：同一次调用里写包后立刻 `--verify`（校验刚写出的包），不是对既有包的独立检查；单独 `--verify` 也支持只读既有包。

Exit Criteria:

- [x] `analyzed/erp-config/` 被 knowledge-query 发现并投影为索引 chunk，包消失时 stale 清理生效（测试证明）。
- [x] 未知 packageKind 仍按失败处理；annotations/orm/model 的既有测试全绿不改断言；owner doc 不声称 `/search` 可直接检索 config chunk。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 4 — 真实 erp 运行、Owner docs、全量验证与闭环准备

Targets: `docs/architecture/knowledge-query.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-22.md`, `docs/roadmaps/erp-customization-qa-roadmap.md`
Skill: none

- [x] (Proof) 真实运行 `node tools/ingest-config.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-config --verify`（数据面，gitignored），记录 key/字典/模板/诊断计数；再运行到 `_tmp/erp-config-rerun` 并 diff（除 generatedAt 外逐字节相同）。
- [x] (Add) 更新 `docs/architecture/knowledge-query.md`：Model Package Walker 的 packageKind 列表加入 `config`；新增小节说明 `erp-config` 包结构、chunk 种类/关键词过滤面、可检索性边界（kind 过滤缺口）、erp-config 来源与重跑命令、config key 三来源计数口径与外部字典 diagnostic。当前时态。
- [x] (Add) 更新 `docs/context/codebase-map.md` 的路由行：配置面 ingest 工具 → `tools/ingest-config.mjs` + `tools/knowledge-query/src/config-corpus.ts`。
- [x] (Decision) 交付 payload 路径集固定为：本 plan、`docs/roadmaps/erp-customization-qa-roadmap.md`（C1-WI5 tick）、`docs/architecture/knowledge-query.md`、`docs/context/codebase-map.md`、`tools/ingest-config.mjs`、`tools/tests/ingest-config.test.mjs`、`tools/knowledge-query/src/config-corpus.ts`、`tools/knowledge-query/index.ts`、`tools/knowledge-query/tests/config-corpus.test.ts`。**`docs/logs/2026/12-22.md` 不进入 payload**：快照时该文件已含其他会话未提交条目，按 `roadmap-goal-execution.md` shared-surface 规则排除（本计划的闭环条目保留在工作区，沿用 C1-WI4 先例）。顺序：closure audit 通过 → coordinator tick roadmap → 最终 `--snapshot`。
- [x] (Proof) 快照前完成全部 payload 内容，然后按 `commit-plan.mjs --snapshot` 固定点流程记录 payload 行；运行全部 verify keys 并在 `## Verification` 记录 pass 行。
- [x] (Proof) `node tools/plan-status.mjs --check <plan>` 与 `node tools/plan-status.mjs --roadmap docs/roadmaps/erp-customization-qa-roadmap.md` 通过。

Exit Criteria:

- [x] 七个 verify key 全部 exit=0（scoped 运行必须标注并写残留风险；不得把未运行命令报绿）。
- [x] owner doc 与 codebase-map 与交付行为一致；真实 erp 运行计数记录在 plan 与 log。
- [x] `docs/logs/` 写有一条聚合闭环条目（决策性内容，不重复 plan 进度）。

## Execution

- Executor: executor-wi5

## Draft Review Record

- dispatch review #review-20261222-wi5-config-1-a92e5b13 to review-wi5
- 2026-12-22：iteration 1，共识 rejected #review-20261222-wi5-config-1-a92e5b13
- Reviewer findings (round 1, blocking): ORM source set undefined and voucher-template source duplicated; --verify/backlink exit-code classification contradicted the ingest-erp key; config-key grammar unspecified (raw 476 literals vs key set); the "可检索" exit criterion had no retrieval path. Non-blocking items folded in: ingest-test verify key, fixture-only unit test, application.yaml measured 0 keys, --module removed, baseline test-file list, head field alignment, indexes cardinality, ambiguous defaults, dict-without-ORM severity, in-place output writing. All addressed in the revision above.
- dispatch review #review-20261222-wi5-config-2-5e0c7d19 to review-wi5
- 2026-12-22：iteration 2，共识 rejected #review-20261222-wi5-config-2-5e0c7d19
- Reviewer findings (round 2, blocking): key classification missed the `*Configs` holder convention (`CFG_` constants, `DEFAULT_` defaults, `AppConfig.var` reads); effect-comment extraction only read `//` while Javadoc is the dominant style (240/326). Non-blocking items folded in: /search successor ownership, indexes integrity maps, --verify validates the just-written package, manifest schema fields, test-source tagging. All addressed in the revision above.
- dispatch review #review-20261222-wi5-config-3-c6b1084e to review-wi5
- 2026-12-22：iteration 3，共识 accepted #review-20261222-wi5-config-3-c6b1084e
- Reviewer commentary (non-blocking): the Current Baseline ErpCtConfigs count is 21 `DEFAULT_*` constant declarations, not 23 (23 is the number of lines containing the token; two of those lines are `CFG_*_DEFAULT_*` key names). Consider also constraining default association to the same holder class/file and treating multiple same-convention candidates as ambiguous.

## Verification

- measured (erp checkout, read-only): 433 keys (constant 432 / config-read 376 / yaml 0), 48 candidates, 861 `erp.err.*` strings in the count-only error-code bucket, 300 dictionaries, 293 ext:dict targets, 2 voucher-template entities / 31 fields; diagnostics: 8 dicts without ORM ref, 1 external dict (wf/approve-status), 1 ambiguous-default, 54 unresolved-constant-ref, 39 excluded _vfs ORM copies. Package `analyzed/erp-config` verifies ok; determinism rerun byte-identical for all four JSONs, manifest identical except generatedAt.
- payload 685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5 base=8831356f7332b32596a919a1d53d1babe4e4b6b0 paths=["docs/architecture/knowledge-query.md","docs/context/codebase-map.md","docs/plans/erp-customization-qa/2026-12-22-2125-wi5-config-surface-ingest-plan.md","docs/roadmaps/erp-customization-qa-roadmap.md","tools/ingest-config.mjs","tools/knowledge-query/index.ts","tools/knowledge-query/src/config-corpus.ts","tools/knowledge-query/tests/config-corpus.test.ts","tools/tests/ingest-config.test.mjs"]
- pass test 20261222-wi5-lead-test-1 exit=0 payload=685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5
- pass typecheck 20261222-wi5-lead-tc-1 exit=0 payload=685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5
- pass ingest-selftest 20261222-wi5-lead-selftest-1 exit=0 payload=685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5
- pass ingest-test 20261222-wi5-lead-ingesttest-1 exit=0 payload=685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5
- pass ingest-erp 20261222-wi5-lead-ingesterp-1 exit=0 payload=685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5
- pass doc-refs 20261222-wi5-lead-docrefs-1 exit=0 payload=685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5
- pass doc-timeliness 20261222-wi5-lead-doctime-1 exit=0 payload=685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5

## Closure

- dispatch audit #audit-r1-20261222-wi5-config-1-e83a4f17 to audit-wi5
- accepted #audit-r1-20261222-wi5-config-1-e83a4f17: independently re-verified against the live repo, not the plan's claims. BEHAVIOR: the 9-path payload diff is WI5-only (whole-file ownership): tools/ingest-config.mjs (KEY_RE ^erp[.-]..., constant incl. CFG_ holders + dot-form guard, config-read spans incl. AppConfig.var, Javadoc-first comments, same-holder defaults with ambiguous-default instead of a pick, 300 dictionaries with ext:dict backlinks, voucher-template structure from the 19-file model ORM set only, error/diagnostic severity, read-only --verify, deterministic sorted output, 861-entry count-only erp.err bucket); src/config-corpus.ts projects 735 chunks (433 config-key / 300 dictionary / 2 voucher-template) and index.ts dispatches packageKind 'config' and drops stale class 'config'. PROOF: re-ran all seven gates: test exit=0 (775 tests / 764 pass / 0 fail / 11 skipped), typecheck exit=0, self-test exit=0 (29/29), ingest-config tests exit=0 (6/6), real erp ingest+verify exit=0, doc-refs exit=0, doc-timeliness exit=0; measured totals reproduce exactly (433 keys = union of 432 constant / 376 config-read / 0 yaml, 48 distinct candidates (50 rows), 861 error codes, 300 dicts, 293 ext:dict targets = 292 in-package + wf/approve-status, 2 templates / 31 fields, 8 dict-without-ref, 1 external dict, 1 ambiguous-default, 54 unresolved-constant-ref, 39 excluded _vfs ORM copies), and two reruns are byte-identical except manifest.generatedAt (analyzed/erp-config matches too). PAYLOAD: the exact 9-path snapshot reproduced 685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5 base=8831356f7332b32596a919a1d53d1babe4e4b6b0; docs/logs exclusion adjudicated acceptable (shared surface with other sessions' entries, recorded in the plan, WI4 precedent); roadmap deliberately unticked. DOCS: owner doc and codebase-map are current-tense and match shipped behavior including the honest /search kind-filter limitation; the aggregate log entry exists uncommitted; roadmap untouched. CLOSURE GATES: plan-status --check currently fails only on the pending audit (a copy with an accepted line probes PASS/delivery-ready), roadmap check exit=0 (4/11). P2 (non-blocking, carrier = coordinator delivery step / audit round 2): because C1-WI5 does not match commit-plan's M<n>-WI<n> roadmap-tick normalization, the mandated post-acceptance tick changes the payload to 9c1db04d85648a56ff09d5d23e8c302d1c310bc657a59269c7f31c080ca95386; re-snapshot and re-substitute receipt hashes, or run round 2 as WI4 did. P3 (non-blocking): profile-prefixed application.yaml erp leaves (%dev/%test/%prod) make yamlKeys=0 under the pinned leaf-path rule; Phase 2 still says 4 external dict targets while the measured value is 1 (corrected in Verification/log); totals.candidates=48 distinct values vs candidates[] 50 rows; declaration-level defaultValue described in the plan/owner doc is key-level. payload=685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5 ownership=whole-files
- dispatch audit #audit-r2-20261222-wi5-config-1-6b2d9e04 to audit-wi5
- accepted #audit-r2-20261222-wi5-config-1-6b2d9e04: re-snapshot at HEAD reproduced 685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5 base=8831356f7332b32596a919a1d53d1babe4e4b6b0 exactly; the deltas are confirmed to be only (1) the one-line C1-WI5 roadmap tick and (2) the Phase 2 ext:dict correction plus digest-normalized receipt tokens: the saved round-1 plan copy differs from the current plan only in the Phase 2 line and the payload/pass/accepted/dispatch receipt lines, the roadmap diff is exactly the WI5 checkbox, all other payload files are byte-identical (mtimes predate round 1; git diff 916eb17..8831356 is empty for them), and substituting the pre-tick roadmap blob plus the round-1 plan text into the current per-path digests at base 916eb17 recomputes the round-1 payload 6a08f201ef50af6c9b12dc35995078f47224e2fde1b14ad5a313154fdf742e85 exactly; gates re-checked green (test 775 tests / 764 pass / 0 fail / 11 skipped, typecheck exit 0, self-test exit 0, ingest-config tests 6/6, existing package --verify exit 0, doc-refs exit 0, doc-timeliness exit 0, roadmap --roadmap exit 0 at 5/11); plan-status --check fails only on this pending round-2 audit and a copy carrying this accepted line probes PASS/delivery-ready; the round-1 receipt's pre-tick prose and its 9c1d projection are historical and superseded by this round; remaining P3 residuals unchanged (profile-prefixed application.yaml leaves not ingested, totals.candidates=48 distinct vs candidates[] 50 rows, declaration defaultValue is key-level). payload=685fe74869fa3e1cb3f326154d50d78449f16f2f27b01bdfac03e5dd85d118e5 ownership=whole-files

## Deferred But Adjudicated

### NopSysVariable 运行时取值与配置项实际生效值

- Classification: `watch-only residual`
- Why Not Blocking Closure: 运行库值不在 checkout 内，WI5 只记录声明默认值与 application.yaml 部署值；查询“某开关当前值”属于部署面事实，需要运行实例或配置库。
- Successor Required: `no`
- Reopening event: 部署实例的可读配置快照（NopSysVariable dump 或运行环境配置）进入 kms 数据面时，按增量字段扩展。

### `/search` 的 kind 白名单未覆盖 package chunk

- Classification: `watch-only residual`
- Why Not Blocking Closure: `src/search.ts:295-310` 的 kind 过滤默认 `[text,image-text]`，`src/http.ts:2416-2418` 拒绝未登记 kind；annotation/orm-entity/model-artifact 与本次的 config-key/dictionary/voucher-template chunk 都只能“入索引”而不可经 `/search` 直接过滤检索。扩展 kind 注册面会改变公共检索契约，超出 WI5 的“接入索引”范围；owner doc 已如实记录。
- Successor Required: `no`
- Reopening event: 需要按 config/annotation 等 package kind 过滤检索时，按 `src/kinds.ts` 单一注册表扩展并补 `/search` 契约测试。

### 凭证模板种子数据（模板行实例）

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI5 摄入的是模板**结构**；具体模板行实例若来自数据库/初始化数据，需先确认其权威来源（DB 而非 checkout）。WI10 的借贷平衡校验可先对结构做静态恒等式。
- Successor Required: `yes`（WI10）
- Reopening event: WI10 落地时确认模板行实例来源，若为可读初始化数据则在本包增量加 `templateInstances`。
