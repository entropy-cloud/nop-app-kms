---
status: active
mission: erp-customization-qa
work-item: C1-WI6
verify: [test, typecheck, ingest-selftest, ingest-test, ingest-erp, doc-refs, doc-timeliness]
---

# 2026-12-22-2246-wi6-assembly-surface-ingest-plan 装配面 ingest（C1-WI6）

> Source: `docs/roadmaps/erp-customization-qa-roadmap.md` C1-WI6；定制面普查 `docs/analysis/2026-12-22-2005-erp-customization-surface-census.md` §2/§4
> Related: `docs/plans/erp-customization-qa/2026-12-22-2125-wi5-config-surface-ingest-plan.md`（同 roadmap 上一交付，工具/包/收据约定沿用）；`docs/design/knowledge-surface-epistemics.md`（结论类别的封闭集）

## Current Baseline

- 装配面来源（erp checkout `/Volumes/data2/app/nop-app-erp`，2026-12-22 只读实测，`ERP_DIR` 可覆盖；checkout 有并发未提交条目，计数是运行时刻事实）：
  - beans：**103** 个 `*.beans.xml`（非 `_dump`/非 `target`；**59 main + 44 test**）。**递归**遍历 `<beans>` 全部后代得 **1678** 个 `<bean>`、**430** 个 `<property>`；仅直接子元素则为 1673 / 418（差值是 5 个匿名嵌套 bean，见 `module-finance/erp-fin-service/src/test/resources/_vfs/erp/fin/beans/test-gl-distribution.beans.xml:16,21,25,32,37`）。另有 **38** 个 `<import>`（19 个 `_dao.beans.xml` + 19 个 `_service.beans.xml`，相对引用在 VFS 命名空间解析后 38/38 命中；按物理目录会误判 19 个 missing，因为同一 `_vfs` 树由多个 Maven 模块拼成）、**772** 个 `ioc:type`（其中 **394** 个是 `@bean:id` 之类表达式，非表达式唯一值 368 个）、**38** 个根 `x:extends`（19 个 `super` + 19 个 `/nop/biz/defaults/service-base.beans.xml`；`grep` 原始计数为 50，多出的 12 个出现在 XML 注释中，注释不是声明）、**19** 个文件含 `bizObjName` property（368 个唯一值）。
  - beans 结构：`_vfs/<module>/beans/{_dao,_service,app-service}.beans.xml`；`_service` 里每个实体一对 bean：`<FQCN>BizModel`（`ioc:type="@bean:id"`）与 `biz_<Entity>`（`class=io.nop.biz.proxy.BizProxyFactoryBean`、`ioc:type=<I…Biz>`、`<property name="bizObjName" value="<Entity>"/>`）。实测唯一 `biz_` bean **368** 个、唯一 `bizObjName` **368** 个、非表达式 `ioc:type` 唯一值 **368** 个；class 以 `Impl` 结尾的 bean 2 个（2 个唯一 id，其中 1 个 id 本身以 `Impl` 结尾），因此 `interfaceToImpls` 在真实数据上实质为空。
  - xlib：**3** 个（`app-erp-all/.../_vfs/erp/xlib/control.xlib` 9 tag、`_delta/default/erp/xlib/erp-page-lib.xlib` 1 tag、`_delta/default/nop/web/xlib/flux-control.xlib` 5 tag，共 **15** tag，实测 0 个 `<description>` 元素），结构为 `<lib><tags><tagName …>`。
  - task.xml：**0** 个（全 checkout find 实测）→ 本项目未启用 task 编排（编排走 Processor）。
  - biz action：**736** 个源 xbiz 文件（全部在 `module-*/erp-*-service/src/_vfs`；每个实体目录一对：`_<Entity>.xbiz` 带 `x:gen-extends DefaultBizGenExtends … entityName="app.erp.X.dao.entity.<Entity>"`，`<Entity>.xbiz` 通常带 `x:extends="_<Entity>.xbiz"`，其 `<actions>` 可空也可声明动作）。显式 `<mutation|query name=…>` 声明 **220** 条，源内唯一 `(kind,name)` **24** 种；普查记录的 27 是**含 `_dump` 影子**的唯一值（多出 mutation:publish/unpublish、query:active_findPage），而普查命令带 `sort -u` 只打印 27 行，1376 是不排序的出现次数总和。有声明动作的实体 **44** 个。多数实体经 `DefaultBizGenExtends forEntity="true"` 在运行时生成标准动作，源码不可见。
- 现有摄入：`tools/ingest-model.mjs` 已把 xbiz 动作规范化为 `actions[]` 并通过 `bizObjToEntity` 回填 `source.entity`（`analyzed/erp-model/`：368 实体、220 声明动作）；但**没有** beans/xlib/task 数据，也没有 action→装配点的联接索引。
- 消费侧：`tools/knowledge-query/index.ts` 的 packageKind 分派现有 `annotations`/`orm`/`model`/`config`；`src/kinds.ts` 不登记包 chunk kind；`/search` kind 过滤是既有缺口（WI5 owner doc 已记录）。
- 结论类别封闭集（`docs/design/knowledge-surface-epistemics.md:18`）：`proved | measured | heuristic | judged`。本工具只用 `measured`（显式声明属性/结构）与 `heuristic`（命名约定推断）。
- 验证基线：`pnpm -C tools/knowledge-query test` = 775 tests / 764 pass / 0 fail / 11 skipped，`pnpm -C tools/knowledge-query run typecheck` exit=0（C1-WI5 交付后实测）。

## Goals

- 新增 `tools/ingest-assembly.mjs`：把 beans、xlib、task 清单与 biz action→entity 全量映射摄入为 `analyzed/erp-assembly/`（`pipeline: model-package-v1`、`packageKind: assembly`），并产出“改这个动作会碰到哪些装配点”的联接索引（action → BizModel/proxy bean → 接口/依赖 bean）。
- 把 `erp-assembly` 接入 knowledge-query（`packageKind === 'assembly'` 的 chunk 投影、分派、stale 清理），联接结果以带类别的文本/关键词进入 chunk。
- 确定性、可验证：`--verify` 自校验包内回链与哈希，`--self-test` 故障注入，`ingest-test` 覆盖 fixture。
- 如实记录空面与派生面：task.xml 0 个；运行时生成的标准动作只记 derived marker，不冒充 measured。

## Non-Goals

- 不做 IoC 容器求值/字节码解析：bean 的 `x:extends`、import、property 注入只记录**声明关系**，不解析 Java 类层次。
- 不把 xlib tag 展开成 view 渲染结果（view 面归 `ingest-model.mjs`）。
- 不从 `DefaultBizGenExtends` 生成运行时动作清单：只记录“该实体启用 forEntity 生成器”的派生标记。
- 不扩展 `/search` 的 kind 白名单（与 annotation/orm/model/config chunk 同属既有缺口，登记为 watch-only residual）。
- 不分析 nop-entropy 平台的 beans/xlib，只分析 erp checkout；不读 `_dump` 影子。
- 不修复 411 个既有 lint 错误；不重建完整 analyzed 语料；不写 erp checkout。

## Task Route

- Type: `implementation-only change`（新增 ingest 工具 + knowledge-query 包投影；无公共 REST 契约变化）
- Owner Docs: `docs/architecture/knowledge-query.md`（§Model Package Walker 与新增 §Assembly Surface Package，Phase 5 更新）
- Skill Selection Basis: 无专门技能适用；标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25（v25.3.0 实测）+ pnpm；零新增 npm 依赖（YAML 用 `tools/vendor/js-yaml.mjs`，XML 用 `tools/xml-loose.mjs`）。
- 只读依赖：erp checkout `/Volumes/data2/app/nop-app-erp`（`ERP_DIR` 覆盖）；Phase 5 的 `ingest-erp` 需要它存在。
- 无需端口、数据库、模型端；不启动服务。
- Verification-key bindings：

| Key | Command |
| --- | --- |
| `test` | `pnpm -C tools/knowledge-query test` |
| `typecheck` | `pnpm -C tools/knowledge-query run typecheck` |
| `ingest-selftest` | `node tools/ingest-assembly.mjs --self-test` |
| `ingest-test` | `node --test tools/tests/ingest-assembly.test.mjs` |
| `ingest-erp` | `node tools/ingest-assembly.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/erp-assembly-check --verify` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — 工具骨架与 beans 装配图

Targets: `tools/ingest-assembly.mjs`, `tools/tests/ingest-assembly.test.mjs`
Skill: none

- [x] (Add) `tools/ingest-assembly.mjs` 骨架（沿用 `ingest-config.mjs` 约定）：`TOOL={name:'ingest-assembly',version:'1.0.0'}`、`PIPELINE_ID='model-package-v1'`、`DEFAULT_INPUT='/Volumes/data2/app/nop-app-erp'`、`DEFAULT_OUTPUT='analyzed/erp-assembly'`；CLI `--input/--output/--self-test/--verify`；退出码见 Phase 2 严重级表；确定性写盘（键排序、仅 manifest.generatedAt 一个时间戳），固定 6 个文件原地覆盖。
- [x] (Add) beans 解析（`tools/xml-loose.mjs`，只读 `*.beans.xml`，排除 `_dump`/`target`）：**递归**遍历 `<beans>` 全部后代 `<bean>`。每个文件记录 `{file, xextends?, imports:[{resource,resolution}], beans:[…], sourceScope}`；每个 bean 记录 `{id, anonymous, class, iocType, iocTypeExpression, primary, lazyInit, parent?, properties:[{name, value?, ref?, injectType?}], line}`。匿名嵌套 bean 用合成 id `anonymous:<file>:<line>` 且 `anonymous: true`（不丢弃、不冒充有 id 的 bean）。
- [x] (Add) 引用解析（钉死，替代“看 /nop/ 前缀”）：对每个 import/xextends 目标字符串分类 `resolution`：`super` → `base-layer`；以 `/nop/` 开头 → `platform`；相对路径 → 以声明文件所在 VFS 目录解析，若目标在同批 beans 文件集合中 → `resolved`（记 target file），否则 `missing` diagnostic；其他绝对路径 → `external` diagnostic。只有 `missing` 是问题，`base-layer`/`platform` 不是。
- [x] (Decision) bean 关系是**声明级**：`class` 是实现名，`ioc:type` 是接口名；不推断 Java 继承/注解注入。`ioc:type` 以 `@` 开头时记 `iocTypeExpression: true`，**永不**作为接口边（实测 394/772 是表达式）。结论类别只用 `measured`（显式 id/property/属性精确匹配）与 `heuristic`（按命名约定推断），与 `docs/design/knowledge-surface-epistemics.md` 的封闭集一致。
- [x] (Add) 同一 `id` 在多文件出现时保留**全部**声明并记 `duplicate-bean-id` diagnostic（每条含 file:line；实测最多 10 处，不假设只有两处），不静默取一。
- [x] (Add) `--self-test` fixture：beans 文件含 import、x:extends `super`、普通 bean、匿名嵌套 bean、`ioc:type`（含表达式）、property 注入与跨文件重复 id；断言字段、解析分类、diagnostic 与匿名 id。`tools/tests/ingest-assembly.test.mjs` 只用 fixture 断言 CLI 退出码、`--self-test`、确定性字节与计数（真实 checkout 断言留给 `ingest-erp`）。
- [x] (Proof) `node tools/ingest-assembly.mjs --self-test` 与 `node --test tools/tests/ingest-assembly.test.mjs` 通过。

Exit Criteria:

- [x] 真实 erp 输入的 beans 计数可复现：103 文件（59 main/44 test）、递归 1678 bean（含 5 匿名）、430 property、38 import、38 根 x:extends（grep 原始 50 含 12 个注释）、772 ioc:type（394 表达式）；`duplicate-bean-id` 有诊断，`missing` 分支由 `--self-test` 证明（真实数据 0 个 missing，全部 VFS 解析命中）。Coordinator adjudication 2026-12-22：baseline 的 31 super 是 grep 含注释口径，实测 19 super + 19 platform。
- [x] 同一输入重复运行输出逐字节相同（除 manifest.generatedAt），由测试证明。
- [x] No owner-doc update required at this phase（Phase 5 统一更新）。
- [x] No log entry required。

## Phase 2 — 包契约、xlib 与 task 清单

Targets: `tools/ingest-assembly.mjs`, `tools/tests/ingest-assembly.test.mjs`
Skill: none

- [x] (Decision) **包契约钉死**：固定 6 个文件 `manifest.json`、`beans.json`、`xlib.json`、`tasks.json`、`actions.json`、`indexes.json`。manifest schema：`{ pipeline:'model-package-v1', packageKind:'assembly', tool:{name,version}, input, generatedAt, status:'complete'|'violations', files:[{path,sha256,bytes}], totals:{…}, diagnostics:[{severity:'error'|'diagnostic'|'info', code, message, file?, line?}] }`。`--verify` 只读 `--output` 的 6 个文件：校验 manifest 文件/哈希、JSON schema 形状、以及 indexes 的包内引用完整性（`entityToBeans` 的 bean id 存在于 beans.json；`actionToBeans` 的键 `<entity>.<action>` 存在于 actions.json 且 bean id 存在；`beanToDependents` 的 from/to 存在；`interfaceToImpls` 的 impl 存在于 beans.json；`beanIdToDeclarations` 的 id 存在；`entityGeneration` 的键存在于 actions.json 的 `byEntity`（368 个实体））。不重读 erp 源。退出码 0 = 无 error、1 = 有 error、2 = 用法/IO。
- [x] (Decision) **严重级（钉死）**：`error`（退出码 1，仍写包，manifest.status=violations）= JSON 不可解析、缺必需字段、同一文件内重复记录 id、manifest 哈希不符、indexes 指向包内不存在的记录。`diagnostic`（退出码 0）= 跨文件重复 bean id、匿名 bean、`missing` 相对引用、`platform`/`base-layer`/`external` 引用、action entity 为空、entity 身份冲突、外部 xbiz extends、heuristic 联接未命中。`info`（退出码 0）= 计数摘要与空面说明。真实 erp 数据因此 `ingest-erp` exit 0。
- [x] (Add) xlib 解析（3 个文件）：`<lib>` 的 `x:extends` 与 `<tags>` 下每个 tag：`{name, description?, attrs:[{name, mandatory}], file, line}`；tag 内 `<source>` 脚本内容**不读**（sentinel fixture 断言不泄漏）。基线：15 tag、0 description。
- [x] (Add) task 清单：遍历 `task.xml`（排除 `target`/`_dump`）→ `tasks.json {files:[], entries:[], note:'task-orchestration-absent'}`；实测 0 时写空数组 + info diagnostic，不是静默省略。self-test 用 fixture `task.xml` 证明收集分支有效。
- [x] (Add) self-test 扩展：xlib 含 tag/attr/x:extends（含 source sentinel）、有/无 task.xml 两种、`--verify` 对注入的包内断链返回 1、对完整包返回 0。
- [x] (Proof) `node tools/ingest-assembly.mjs --self-test` 与 `node --test tools/tests/ingest-assembly.test.mjs` 通过。

Exit Criteria:

- [x] xlib tag 数（15）与 task 文件数（0）在真实 erp 输入上被记录；task.xml 存在时能被收集（fixture 证明）。
- [x] `--verify` 对人为注入的包内断链返回 1、对完整包返回 0；外部/平台引用只产生 diagnostic。
- [x] No owner-doc update required at this phase（Phase 5 统一更新）。
- [x] No log entry required。

## Phase 3 — biz action 全量映射与装配点联接

Targets: `tools/ingest-assembly.mjs`, `tools/tests/ingest-assembly.test.mjs`
Skill: none

- [x] (Add) 实体身份（钉死）：canonical `entity` = xbiz 路径 `.../model/<Entity>/<file>.xbiz` 的 `<Entity>`（结构位置，永远可得）；`entityFqcn` = 同目录任意文件 `entityName="app.erp.X.dao.entity.<Entity>"` 的完整值。两者短名不一致 → `entity-identity-conflict` diagnostic， canonical 仍取路径值。xbiz `x:extends` 在已收集 xbiz 集合内按相对路径跟随（递归、带环检测）以寻找元数据；目标不在集合内 → `external-xbiz-extends` diagnostic（不停止）。
- [x] (Add) `actions.json` 形状钉死为 `{ actions:[…], byEntity:{ <E>:{ actions:[names], generation:'gen-extends-standard'|null } } }`，368 个实体全部出现，使 `--verify` 的 entityGeneration 规则不会悬空。
- [x] (Add) 全量 action 摄入：遍历 736 个源 xbiz（`module-*/erp-*-service/src/_vfs`，排除 `_dump`/`target`），解析 `<actions>` 下 `mutation|query|transaction`：`{entity, bizObj, name, kind, permissions, argCount, file, line, sourceScope, presence:'declared'}`。bizObj = 文件名去 `_` 前缀；每个声明动作必须落到 entity（或显式 `entity: null` + diagnostic），不允许静默丢失。
- [x] (Add) 派生标记：实体目录中任一文件含 `DefaultBizGenExtends … forEntity="true"` → `entityGeneration[entity]='gen-extends-standard'`（`heuristic` 类别；只表示标准动作集由生成器提供，不列举动作名）。
- [x] (Add) 装配点联接索引（全部**精确锚定**，禁止无边界的子串匹配）：
  - `entityToBeans`：对 entity E：`bizObjName` property 值 === E（`biz-obj-name`，`measured`）；bean id === `biz_${E}`（`proxy-bean-id`，`heuristic`）；bean id 或 class 以 `.${E}BizModel` 结尾（`biz-model-class`，`heuristic`）；非表达式 `ioc:type` 以 `.I${E}Biz` 结尾（`biz-interface`，`heuristic`，值是声明该接口的 bean id）。值一律是 bean id；前缀对（如 ErpAstAsset/ErpAstAssetCategory）由点边界排除。
  - `actionToBeans`：键 `<entity>.<action>` → `entityToBeans[entity]` 的 direct bean（每条继承该 bean 的 `measured`/`heuristic` 类别，不是一律 measured）+ 这些 bean 的接口/依赖一环（`heuristic`）。
  - `beanToDependents`：bean A 的 property ref/injectType/ioc:type 精确等于 bean B id → A→B（`measured`）；等于接口名则连到非表达式 `ioc:type` 声明该接口的 bean（`heuristic`）。
  - `interfaceToImpls`：仅非表达式 `ioc:type`；实现 = class 简单名以 `Impl` 结尾且去 `Impl` 后等于接口简单名去前导 `I`（`heuristic`）。真实数据只有 2 个 `Impl` class / 1 个唯一 id，索引实质为空是如实结果，不作导航承诺。
  - `beanIdToDeclarations`：bean id → 全部 file:line。
- [x] (Decision) 联接是名字/声明属性驱动的启发式（无字节码），每条边带 `epistemic: measured|heuristic` 与 `matchKind`；查询方必须能看到类别，不能把 heuristic 当 measured。备选“只做精确匹配”被拒：`@bean:id` 与约定命名占多数，纯精确图几乎为空，失去 WI6 的“可查询”价值。
- [x] (Add) self-test fixture：entity + xbiz action + BizModel bean + proxy bean（bizObjName）+ 接口 bean + Impl bean，断言 `actionToBeans` 的 direct 与 one-hop 边、前缀实体不误连、类别标注。
- [x] (Proof) `node tools/ingest-assembly.mjs --self-test` 与 `node --test tools/tests/ingest-assembly.test.mjs` 通过。

Exit Criteria:

- [x] 真实 erp 输入：220 条声明动作全部有 entity（或显式 null + 诊断计数）；`entityToBeans` 对 368 个 proxy 实体全部命中（`biz_<E>` 与 `bizObjName` 精确匹配的下限），44 个有动作实体的 `actionToBeans` 全部非空（direct >= 1）；未达标即失败并列诊断。
- [x] 所有 heuristic 边带 `epistemic` 标签并由测试固定；不把名字猜测写成 measured。
- [x] No owner-doc update required at this phase（Phase 5 统一更新）。
- [x] No log entry required。

## Phase 4 — knowledge-query 接入（assembly package 投影）

Targets: `tools/knowledge-query/src/assembly-corpus.ts`（新增）, `tools/knowledge-query/index.ts`, `tools/knowledge-query/tests/assembly-corpus.test.ts`
Skill: none

- [x] (Add) `src/assembly-corpus.ts`：`ASSEMBLY_PACKAGE_KIND = 'assembly'`；`assemblyPackageChunks(dir, manifest)` 读取 `beans/xlib/actions/indexes` JSON，生成确定性 chunk：
  - 每个 bean 声明（含重复 id 的多条声明，以 `ord` 区分）一个 `kind:'assembly-bean'`：text 含 class、非表达式 ioc:type、property 名、依赖 bean、关联 action；keywords `bean=<id>`、`class=<cls>`、`interface=<iocType>`、`file=<path>`、`depends-on=<beanId>`、`action=<entity>.<name>`（多值全部保留、排序）。
  - 每个 xlib tag 一个 `kind:'xlib-tag'`：keywords `xlib=<tag>`、`file=<path>`、`attr=<name>`。
  - 每个 action 一个 `kind:'biz-action'`：text 含 kind、permissions、file:line、装配点（每个带 measured/heuristic）；keywords `entity=<e>`、`action=<name>`、`kind=<mutation|query|transaction>`、`file=<path>`、`assembly=<beanId>`。
  - task 不生成 chunk（0 文件，在 owner doc 说明）。必需 JSON 缺失/损坏时抛错（沿用包失败约定）。
- [x] (Add) `index.ts` 分派：`packageKind === 'assembly'` → `assemblyPackageChunks`；`docClass='assembly'`；stale 清理 class 列表加入 `'assembly'`。现有 annotations/orm/model/config 行为逐字节不变。
- [x] (Add) `tests/assembly-corpus.test.ts`：fixture 包断言 chunk 数量/kind/keywords（含 confidence 文本）/确定性；缺文件抛错；`indexMain` 集成断言 assembly 包被索引且 stale 清理覆盖 `class='assembly'`。
- [x] (Decision) 检索面口径与 WI5 相同：chunk 进入索引，但 `/search` 的 kind 过滤当前只默认 `[text,image-text]` 且拒绝未登记 kind；owner doc 写明实际可达路径（WI7 也可按路径直接读 `analyzed/erp-assembly/indexes.json`），kind 面扩展保持 watch-only residual。
- [x] (Proof) `pnpm -C tools/knowledge-query test`（scoped: assembly-corpus）与 `pnpm -C tools/knowledge-query run typecheck` 通过。

Exit Criteria:

- [x] `analyzed/erp-assembly/` 被 knowledge-query 发现并投影为索引 chunk，包消失时 stale 清理生效（测试证明）。
- [x] 未知 packageKind 仍按失败处理；既有包类型测试全绿不改断言；owner doc 不声称 `/search` 可直接检索 assembly chunk。
- [x] No owner-doc update required at this phase（Phase 5 统一更新）。
- [x] No log entry required。

## Phase 5 — 真实 erp 运行、Owner docs、全量验证与闭环准备

Targets: `docs/architecture/knowledge-query.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-22.md`, `docs/roadmaps/erp-customization-qa-roadmap.md`
Skill: none

- [x] (Proof) 真实运行 `node tools/ingest-assembly.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-assembly --verify`（数据面，gitignored），记录 beans/xlib/task/action/联接边/诊断计数；再运行到 `_tmp/erp-assembly-rerun` 并 diff（除 generatedAt 外逐字节相同）。
- [x] (Add) 更新 `docs/architecture/knowledge-query.md`：Model Package Walker 的 packageKind 列表加入 `assembly`；新增小节说明 `erp-assembly` 包结构（6 文件）、chunk 种类/关键词过滤面、可检索性边界、来源与重跑命令、联接的 `measured|heuristic` 口径、task.xml 空面。当前时态。
- [x] (Add) 更新 `docs/context/codebase-map.md` 的路由行：装配面 ingest → `tools/ingest-assembly.mjs` + `tools/knowledge-query/src/assembly-corpus.ts`。
- [x] (Decision) 交付 payload 路径集固定为：本 plan、`docs/roadmaps/erp-customization-qa-roadmap.md`（C1-WI6 tick）、`docs/architecture/knowledge-query.md`、`docs/context/codebase-map.md`、`tools/ingest-assembly.mjs`、`tools/tests/ingest-assembly.test.mjs`、`tools/knowledge-query/src/assembly-corpus.ts`、`tools/knowledge-query/index.ts`、`tools/knowledge-query/tests/assembly-corpus.test.ts`。`docs/logs/2026/12-22.md` 不进入 payload（共享面含其他会话未提交条目，沿用 C1-WI4/WI5 先例）。顺序：closure audit 通过 → coordinator tick roadmap → 最终 `--snapshot`。
- [x] (Proof) 快照前完成全部 payload 内容，然后按 `commit-plan.mjs --snapshot` 固定点流程记录 payload 行；运行全部 verify keys 并在 `## Verification` 记录 pass 行。
- [x] (Proof) `node tools/plan-status.mjs --check <plan>` 与 `node tools/plan-status.mjs --roadmap docs/roadmaps/erp-customization-qa-roadmap.md` 通过。

Exit Criteria:

- [x] 七个 verify key 全部 exit=0（scoped 运行必须标注并写残留风险；不得把未运行命令报绿）。
- [x] owner doc 与 codebase-map 与交付行为一致；真实 erp 运行计数记录在 plan 与 log。
- [x] `docs/logs/` 写有一条聚合闭环条目（决策性内容，不重复 plan 进度）。

## Execution

- Executor: executor-wi6

## Draft Review Record

- dispatch review #review-20261222-wi6-assembly-1-f2d47a90 to review-wi6
- 2026-12-22：iteration 1，共识 rejected #review-20261222-wi6-assembly-1-f2d47a90
- Reviewer findings (round 1, blocking): baseline mixed source-only and _dump counts (24 vs 27 unique actions); bean inventory assumed recursive walk without pinning recursion or anonymous-bean ids; external-resource rule misclassified `super` and sibling imports; entity identity unpinned across base/override xbiz and FQCN vs short names; entityToBeans used unanchored substrings with 143 prefix pairs; package/manifest/verify contract unpinned; severity/exit-code table missing; join indexes were never projected into retrievable chunks. Non-blocking items folded in: xlib tag baseline (15 tags, 0 descriptions), 59 main/44 test beans split, measurable acceptance floor (368 proxy entities, 44 action entities), `@bean:id` expressions excluded from interface edges, empty interfaceToImpls on real data, duplicate ids recorded in full, epistemics vocabulary mapped to measured|heuristic, tasks not chunked, /search residual consistency, xlib-tag keywords.
- dispatch review #review-20261222-wi6-assembly-2-8b31d5c2 to review-wi6
- 2026-12-22：iteration 2，共识 accepted #review-20261222-wi6-assembly-2-8b31d5c2
- Reviewer commentary (non-blocking): the "`*Impl` bean 0 个" baseline (Current Baseline and the `interfaceToImpls` item) is not reproducible — one bean id ends with `Impl` (`app.erp.fin.service.spi.ErpMdEmployeeReferenceCheckerImpl`, `module-finance/erp-fin-service/src/main/resources/_vfs/erp/fin/beans/app-service.beans.xml:264-265`) and two bean classes end with `Impl`. `interfaceToImpls` still resolves empty because neither interface appears as a non-expression `ioc:type`, but the count should be corrected.
- Reviewer commentary (non-blocking): pin `actions.json`'s top-level shape so the `--verify` rule "`entityGeneration` keys exist in actions.json's entity set" cannot dangle — `entityGeneration` covers all 368 xbiz entities while declared actions cover 44, so either `actions.json` carries the full entity set or verify checks against `entityToBeans` keys.
- Reviewer commentary (non-blocking): `entityToBeans` values must be bean ids (the `--verify` rule assumes it); for the `biz-interface` matchKind record the declaring bean, not the interface string.
- Reviewer commentary (non-blocking): naming-based `entityToBeans` match kinds (`biz-model-class`, `biz-interface`) are labeled `measured` although the plan's own category rule defines naming-convention inference as `heuristic`; justify or relabel.
- Reviewer commentary (non-blocking): `<Entity>.xbiz` carries `x:extends` and, when actions are declared, a non-empty `<actions>` block — it is not always `<actions/>`.

## Verification

- measured (erp checkout, read-only): 103 beans files (59 main/44 test), 1678 bean declarations (5 anonymous nested), 430 properties, 38 imports (38/38 VFS-resolved), 38 root x:extends (19 base-layer + 19 platform), 772 ioc:type (394 expressions), 3 xlib files / 15 tags / 0 descriptions, 0 task.xml, 736 xbiz files / 368 entities / 220 declared actions over 44 entities, 1479 entity→bean edges, 220 action keys each with direct assembly points (458 edges), 15 dependency edges, interfaceToImpls 0, 94 diagnostics / 0 errors. Package `analyzed/erp-assembly` verifies ok; rerun is byte-identical for all five JSONs and for manifest except generatedAt.

- payload 8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1 base=a696de0e1437648bdc3643383be6558ce6724bfb paths=["docs/architecture/knowledge-query.md","docs/context/codebase-map.md","docs/plans/erp-customization-qa/2026-12-22-2246-wi6-assembly-surface-ingest-plan.md","docs/roadmaps/erp-customization-qa-roadmap.md","tools/ingest-assembly.mjs","tools/knowledge-query/index.ts","tools/knowledge-query/src/assembly-corpus.ts","tools/knowledge-query/tests/assembly-corpus.test.ts","tools/tests/ingest-assembly.test.mjs"]
- pass test 20261222-wi6-lead-test-1 exit=0 payload=8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1
- pass typecheck 20261222-wi6-lead-tc-1 exit=0 payload=8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1
- pass ingest-selftest 20261222-wi6-lead-selftest-1 exit=0 payload=8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1
- pass ingest-test 20261222-wi6-lead-ingesttest-1 exit=0 payload=8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1
- pass ingest-erp 20261222-wi6-lead-ingesterp-1 exit=0 payload=8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1
- pass doc-refs 20261222-wi6-lead-docrefs-1 exit=0 payload=8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1
- pass doc-timeliness 20261222-wi6-lead-doctime-1 exit=0 payload=8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1
## Closure

- dispatch audit #audit-r1-20261222-wi6-assembly-1-7d20c4b9 to audit-wi6
- accepted #audit-r1-20261222-wi6-assembly-1-7d20c4b9: 独立复审通过。七键重跑全 exit=0（kqs test 778/767/0/11、typecheck、self-test、ingest test 9/9、erp ingest --verify、doc-refs、doc-timeliness）；真实 erp 计数独立复现（103 beans 59/44、1678 bean/5 匿名、430 property、38 import 全 resolved、38 x:extends=19+19（grep 50 含 12 条注释，errata 诚实）、772/394 ioc:type、3 xlib/15 tag、0 task.xml、736 xbiz/368 entity/220 action/44 有动作实体/24 唯一 kind:name、1479 entity→bean、220 action key/458 边、15 依赖边、interfaceToImpls 0、94 diagnostic/0 error），两次运行除 generatedAt 外逐字节一致，analyzed/erp-assembly 亦 verify ok；payload 按计划精确路径集重算一致，9 条路径均为 WI6 工作、无混入；owner doc/codebase-map 当前时态且与实测一致；roadmap 未动、共享 log 排除可接受。P3（非阻塞）：plan L17“唯一 id 1 个”实为 2 个唯一 bean id（仅 1 个 id 以 Impl 结尾）；L115 将 actionToBeans direct 点统称 measured，实测含 238 个 heuristic direct（owner doc 正确）；“每 bean 一个 chunk”实为每声明一个（重复 id 全部保留）。 payload=8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1 ownership=whole-files
- dispatch audit #audit-r2-20261222-wi6-assembly-1-3f9b62d0 to audit-wi6
- accepted #audit-r2-20261222-wi6-assembly-1-3f9b62d0: round-2 复核通过：精确路径集两次 snapshot 均为 8d4e6a01… base=a696de0…（fixed point）；delta 独立证明——仅 plan/roadmap 的 mtime 晚于 round 1，roadmap diff 只有 C1-WI6 一行 tick，把三处 P3 修正回退、删除 r2 dispatch 并用 HEAD 的 pre-tick roadmap blob 重算恰得 round-1 的 6a16dc33…，故其余 7 条路径逐字节未变；七键重跑全部 exit=0（kqs test 778/767/0/11、typecheck、self-test 46/46、ingest test 9/9、erp ingest --verify 计数不变、doc-refs、doc-timeliness）；P3（非阻塞）：L117 仍写“2 个 Impl class / 1 个唯一 id”，与已修正的 L17（2 个唯一 id）不一致，建议 successor 统一措辞；r1 accepted 行的 payload token 已 re-key 为 8d4e6a01（仅 token，结论未变）。 payload=8d4e6a01e86745da3760f7bfd0f59021310a10ce25c89f687d2f50f2014f22c1 ownership=whole-files

## Deferred But Adjudicated

### 运行时生成的标准 biz action 清单

- Classification: `watch-only residual`
- Why Not Blocking Closure: `DefaultBizGenExtends forEntity="true"` 在运行时生成标准动作，源码不可见；本包只记 `gen-extends-standard` 标记，不伪造动作名。显式声明的 220 条已全量映射。
- Successor Required: `no`
- Reopening event: nop-code 导出或运行实例的 action dump 进入 kms 数据面时，增量补 `generatedActions`（标注 measured 来源）。

### xlib tag → view 消费点

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: view.xml 的 xlib 使用点属 `ingest-model.mjs` 的 view 面；本计划只交付 xlib 声明面。跨包 join 需要 WI7 的 registry 设计。
- Successor Required: `yes`（WI7）
- Reopening event: WI7 建定制点 registry 需要“改这个 xlib tag 会影响哪些页面”时，在 view 包中补引用索引。

### `/search` 的 kind 白名单未覆盖 package chunk

- Classification: `watch-only residual`
- Why Not Blocking Closure: 与 C1-WI5 同一既有缺口；扩展 kind 注册面会改变公共检索契约，超出 WI6 的“接入索引”范围。owner doc 如实记录。
- Successor Required: `no`
- Reopening event: 需要按 assembly/package kind 过滤检索时，按 `src/kinds.ts` 单一注册表扩展并补 `/search` 契约测试。
