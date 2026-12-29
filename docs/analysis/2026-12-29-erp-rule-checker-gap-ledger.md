# ERP 开发文档规则 → KMS 检查器缺口台账（2026-12-29）

> 目的：落实用户指令「erp 开发文档中需工具检查的规则，统一在 nop-app-kms 写检查工具」。
> 方法：4 个只读盘点代理通读规范面（erp docs/architecture 39 条 · erp docs/context+age-guides+design 29 条 · nop-entropy docs-for-ai 02-core-guides 35 条 · 03-runbooks+04-reference+erp e2e-runbook 33 条），原始清单存 `_tmp/2026-12-29-surveys/*.ndjson`（139 条）。本台账合并去重后逐条判定覆盖归属。
>
> 三档判定口径：
> - **A 档 = kms 已覆盖**：tools/ 既有检查器实际覆盖（头注释/检查项实测核对，非凭名推断）。
> - **B 档 = erp/entropy 侧已有工具**：erp tools/ 29 个 check-*（头注释逐一实测）或 entropy ai-dev/tools 既有同型工具。按用户指令不迁移，登记归属。
> - **C 档 = 缺口**：三侧皆无 → 待建 kms 工具（本台账核心产出）。
> - **待复核**：归属证据不足或含人工裁定面，判定暂缓。

## 统计

| 档 | 规则簇数（去重后） | 说明 |
|---|---|---|
| 原始条目 | 139 | 4 份盘点合计 |
| 去重后唯一规则簇 | 96 | 跨清单重复 43 条归并（时间 API×3、@Inject private×4、裸异常×3、跨域注入×3、I*Biz 注解×2、public 同步 IBiz×2、Map 返回×2、生成文件禁手改×3、dao 直取×2、*Service/*Controller×2、StringHelper×2、JsonTool×2、i18nEn×2、错误码族×3 等） |
| A 档（kms 已覆盖） | 17 | 含 `--strict`/增量口径注明 |
| B 档（erp/entropy 已有） | 24 | 登记归属，不迁移 |
| C 档（缺口 → 待建） | 43 | 归并到 5 个新工具，见 §C |
| 待复核 | 12 | 见 §待复核 |

## A/B 档归并表（重复规则已合并，注明多来源）

### A 档：kms 既有检查器

| 规则簇（含来源 id） | 归属 kms 工具 |
|---|---|
| Map 返回值（no-map-string-object-return + BIZ-RETURN-MAP） | `check-biz-param-contract` PARAM-02（warn 面；`--strict` 升 FAIL——已核） |
| BizModel raw Map 入参 | `check-biz-param-contract` PARAM-01（已核） |
| processor-per-mutation / 跨域 Biz / Engine 组件豁免 | `check-arch-patterns` PROC-01/02/03（已核） |
| MC-01 view⊆xmeta | `check-model-consistency` MC-01 |
| MC-02 xmeta⊆ORM | MC-02 |
| MC-03 xbiz 动作参数⊆xmeta | MC-03 |
| MC-04 dict 引用存在性 | MC-04 |
| MC-05 CRUD 矛盾（mandatory vs insertable/updatable） | MC-05 |
| MC-06 FSM 状态值域 vs dict | MC-06 |
| 模块依赖 DAG / pom 边界（orm-no-cyclic-ref、module-meta-deps-dag、pom-dag-boundary） | MC-07（pom + IErp*Biz 跨模块引用 → 环检测） |
| BOM 环（seed-deploy-aggregate 相关面） | MC-08 |
| 凭证模板静态平衡（seed-ref-integrity-static 部分） | MC-09 |
| 计划 frontmatter schema / 手写 completed（plan-frontmatter-schema） | `plan-status --check`（+erp `check-plan-gates` 双保险） |
| roadmap WI 语法（wi-checkbox-grammar） | `plan-status --roadmap`（图标/status 后缀正则为增量，归 C-工具5 补） |
| 规范文档时效（normative-no-history） | `check-doc-timeliness`（kms+erp 双侧）+ 文档引用（check-doc-references 双侧） |
| 文档登记表（orphan-doc-registry） | `check-doc-registry`（erp） |
| ISSUE 载体/生命周期（issue-carrier-rule） | `check-issues`（erp） |

### B 档：erp / entropy 侧既有工具（不迁移，登记归属）

| 规则簇 | 归属工具（实测头注释） |
|---|---|
| BIGINT 主键/外键 stdDataType="string"（bigint-pk-stddatatype-string） | erp `check-bigint-id-types.mjs`（即该规则本体） |
| CJK 硬编码族（log-no-cjk、exception-param-no-cjk-prose、runtime-str-cjk-whitelist） | erp `check-hardcoded-cjk.mjs`（main-runtime Java/XML 扫描 + cjk-baseline 白名单，已核） |
| 特性 ID 前缀/墓碑/生命周期（feature-id-prefix-table、id-no-reuse-tombstone） | erp `check-id-lifecycle.mjs` + `check-feature-registry.mjs` |
| xbiz featId 实现标注（feat-anno-refs、feat-anno-no-gen-file、feat-attr-ns） | erp `check-feat-annotations.mjs` + `check-ai-annotations.mjs` |
| 特性覆盖三向对账 | erp `check-feature-coverage.mjs` |
| flux 页面结构 / E2E 页面结构断言 | erp `check-e2e-page-structure.mjs` + `check-xdsl-invariants.mjs` + `check-flux-baseline.mjs`（spec 选择器纪律**不在**其内，见 C） |
| view 列 ⊆ xmeta | erp `check-view-cols.mjs` |
| 状态机业务完备性证明 | erp `check-state-machine-proofs.mjs`（st-machine-* 规则待复核，见 §待复核） |
| ORM 关联完整性（FK↔to-one/to-many 反向） | erp `check-orm-relations.mjs` |
| 错误码重复（errorcode-unique-id 的唯一性半边） | entropy `ai-dev/tools/check-duplicate-error-codes.mjs`（作用 entropy 自身；erp 侧未跑 → 唯一性检查随 C-工具1 落地，逻辑可复用） |
| catch 静默吞异常（catch-must-rethrow-or-log） | entropy `check-silent-swallow.mjs`（同上，逻辑复用 → C-工具1） |
| ORM unique-key constraint（unique-key-needs-constraint） | entropy `check-orm-unique-key-constraint.mjs`（逻辑复用 → C-工具3） |
| page i18nEn（XML 面） | entropy `check-i18n-en-xml.mjs`（仅 XML；page.yaml 面待复核） |
| Java import 顺序 | entropy `check-import-order.mjs` |
| beans.xml bean id 命名（st-bean-registry-fqn 部分） | entropy `check-bean-naming.mjs` |
| 大文件/重复检测 | erp `check-oversized-code-files.mjs` / `check-duplicates.mjs` |
| 构建输出指令注入门禁 | erp `check-build-output-hygiene.mjs` |
| 测试元数据/TC 登记表 | erp `check-test-metadata.mjs` / `check-test-registry.mjs` |
| UC/US crosswalk | erp `check-use-case-refs.mjs` |
| 计划门禁（GATE-02） | erp `check-plan-gates.mjs` |

## C 档缺口清单 → 5 个新 kms 工具（核心产出）

### 工具 1：`check-java-platform-style.mjs`（数据面：src/main/java 直扫，排除 _gen/test/target；13 簇）

Java 平台风格与异常/错误码族。high 优先、数据面现成、零依赖，**建议首批实施**。

| id | 规则 | priority |
|---|---|---|
| time-coremetrics（coremetrics-time-api + time-use-coremetrics + HELPER-COREMETRICS） | 禁 System.currentTimeMillis()/LocalDate(Time).now()，须 CoreMetrics | high |
| helper-stringhelper（string-use-stringhelper + HELPER-STRINGHELPER） | 禁 Apache Commons lang3 / Spring StringUtils import | high |
| helper-jsontool（json-use-jsontool + HELPER-JSONTOOL） | 禁 new ObjectMapper/Gson/Fastjson | high |
| helper-utf8-getbytes（HELPER-UTF8-GETBYTES） | 禁裸 getBytes() | high |
| no-system-out（no-system-out-logging） | 禁 System.out/err/printStackTrace | high |
| no-spring-annotations（no-spring-component-annotations） | 禁 @Component/@Service/@Repository/@Value/@Aspect | high |
| no-controller-service（no-controller-service-naming + no-service-controller-classes） | 禁 *Controller/*Service 类名 | high |
| txn-import-nop（ORM-TXN-IMPORT） | 禁 jakarta.transaction.Transactional（须 io.nop） | high |
| exception-extends-nop（exception-extend-nopexception） | 业务异常类须继承 NopException | high |
| no-raw-runtime-throw（no-raw-runtime-exception + ERR-NOP-EXCEPTION + nopexception-errors 裸抛半边） | 禁 throw new RuntimeException/IllegalState* | high |
| errors-locale-zh（errors-locale-zh + nopexception-errors @Locale 半边） | *Errors.java 须 @Locale("zh-CN") | mid |
| errorcode-location-unique（ERR-CODE-LOCATION + errorcode-unique-id；唯一性复用 entropy check-duplicate-error-codes 逻辑） | ErrorCode 集中定义于 *Errors 接口 + 全局唯一 | mid |
| catch-no-swallow（catch-must-rethrow-or-log；复用 entropy check-silent-swallow 逻辑） | catch 须 rethrow 或带 throwable 记日志 | mid |
| iohelper-safe-close（iohelper-safe-close） | Closeable 关闭须 IoHelper.safeClose | mid |
| utf8 之外杂项（apiclient-clientrequestid） | ApiClient 调用须带 clientRequestId | low |

### 工具 2：`check-biz-structure.mjs`（数据面：Java 结构解析（BizModel/I*Biz/Processor/beans.xml），实体清单可复用 analyzed/erp-orm；20 簇）

BizModel/I*Biz/Processor 结构纪律族。**建议首批实施**（与 check-arch-patterns、check-biz-param-contract 同域互补）。

| id | 规则 | priority |
|---|---|---|
| inject-not-private（4 源合并：inject-not-private / inject-not-private-erp / inject-not-private-st / BIZ-INJECT-NONPRIVATE） | @Inject 字段禁 private | high |
| bizmutation-no-txn（bizmutation-no-transactional + BIZ-TXN-REDUNDANT） | @BizMutation 禁叠加 @Transactional | high |
| new-entity-forbidden（new-entity-forbidden + BIZ-NEW-ENTITY） | 禁 new Entity()，须 newEntity()/xxxBiz.newEntity() | high |
| save-entity-action（BIZ-SAVE-ENTITY） | saveEntity/updateEntity 须带 action+context，禁 dao() 旁路 | high |
| dao-bypass（BIZ-DAO-BYPASS + FLOW-PROCESSOR-DAO） | BizModel/Processor 禁 daoProvider().daoFor 直取 | high |
| cross-inject-ibiz（cross-entity-inject-ibiz + BIZ-CROSS-INJECT-IBIZ + no-cross-domain-processor-inject） | 跨实体/跨域须注入 I*Biz，禁注入 BizModel/Processor 实现类 | high |
| ibiz-annotation（ibiz-method-needs-biz-annotation + BIZ-IBIZ-ANNOT） | I*Biz 方法须 @BizQuery/@BizMutation/@BizAction | high |
| ibiz-sync-public（bizmodel-public-sync-ibiz + BIZ-IBIZ-SYNC） | BizModel public 方法须同步 I*Biz 声明 | high |
| biz-param-name（BIZ-PARAM-NAME） | 业务参数须 @Name 或整体 @RequestBean | mid |
| custom-bean-registry（BIZ-CUSTOM-BEAN-REG） | 自定义 BizModel 注册 app-service.beans.xml，禁重复进 _service.beans.xml | high |
| bizmodel-real-entity（bizmodel-requires-real-entity） | @BizModel 须对应真实实体 | high |
| no-action-clash（no-action-name-clash） | 自定义动作名禁与 CRUD 标准动作重名 | mid |
| ibiz-context-last（ibiz-context-last-param） | 自定义方法末参 IServiceContext | mid |
| hook-super-call（HOOK-SUPER-CALL） | 覆盖 defaultPrepare* 须调 super | mid |
| scheduled-session（ORM-SCHEDULED-SESSION） | @Scheduled DAO 访问须 @SingleSession | high |
| scheduled-no-findall（ORM-NO-FINDALL-BATCH） | 定时任务禁 findAll() 全量 | high |
| aftercommit-txn（FLOW-SIDE-EFFECT-AFTERCOMMIT + aftercommit-only-in-txn） | 提交后副作用须 afterCommit 包装且在事务上下文 | mid |
| processor-step-protected（FLOW-PROC-PROTECTED） | Processor 可覆盖 step 为 protected | low |
| dto-no-success-flag（no-success-flag-in-dto + api-success-no-msg） | DTO 禁内嵌 success/errorCode 表达失败 | high |
| dto-placement（dto-placement-rule） | 内部 DTO 禁放 *-api 模块 | mid |
| 杂项 low：ORM-AUDIT-BUILTIN（审计禁自写拦截器）、ORM-NO-DB-TRIGGER（禁 DB trigger，sql 扫描）、reverse-semantics/action-id-string/rpc-vs-graphql-channel（动作动词/id 类型/RPC 通道）、biz-status-no-inline-matrix | low |

### 工具 3：`check-orm-model-rules.mjs`（数据面：module-*/model/*.orm.xml 直扫（或复用 analyzed/erp-orm 摄入面）+ 模块 *.sql；9 簇）

ORM 模型纪律族（与 check-model-consistency 互补：MC 管跨面一致性，本工具管单模型写法纪律）。

| id | 规则 | priority |
|---|---|---|
| money-decimal（bigdecimal-for-money） | 金额/数量字段 DECIMAL + domain 标注，Java 侧禁 double/float | high |
| unique-key-constraint（unique-key-needs-constraint；复用 entropy check-orm-unique-key-constraint 逻辑） | unique-key 须显式 constraint | high |
| logical-delete-scheme（logical-delete-delversion + no-manual-deleted-filter Java 半边归工具2） | 逻辑删除方案 A 配置一致性 | mid |
| notgencode-stub（notgencode-entity-stub） | 跨域实体引用须 notGenCode 桩 + pom 依赖；to-one 禁 notGenCode | high |
| stub-biz-module-id（stub-bizmoduleid-required） | 桩实体须 biz:moduleId + tableName 与源域一致 | high |
| dict-option-code-style（dict-option-code-nodash + std-datatype-string-for-new-dicts） | option code UPPER_SNAKE_CASE；新实体 dict valueType 优先 string | mid |
| singleton-four-fields（doc-singleton-four-fields） | 单据头实体须 orgId/businessDate/posted/多币种公共字段 | high |
| idempotency-natural-key + index-naming-uk | 幂等自然键唯一索引表达 / 索引命名 | mid（待复核语义细节） |
| no-db-trigger-sql（ORM-NO-DB-TRIGGER） | 模块 sql 资源禁 CREATE TRIGGER | mid |

### 工具 4：`check-test-e2e-rules.mjs`（数据面：src/test Java + tests/e2e/*.spec.ts；7 簇）

测试纪律族。

| id | 规则 | priority |
|---|---|---|
| test-graphql-engine（TEST-GRAPHQL-ENGINE） | BizModel 方法测试须经 IGraphQLEngine/executeRpc | mid |
| test-nop-test-config（TEST-AUTOTEST-CONFIG） | JunitAutoTestCase 子类须 @NopTestConfig | mid |
| test-request-mapclass（TEST-REQUEST-MAPCLASS） | executeRpc request bodyType 禁 ApiRequest.class | mid |
| test-var-passthrough（TEST-VAR-PASSTHROUGH） | 多步测试用 @var: 而非手动提取 | low |
| e2e-selector-discipline（E2E-SELECTOR-IN-SPEC） | spec 禁框架选择器（data-slot/.cxd-/data-testid/page.locator） | high |
| e2e-no-graphql-assert（E2E-GRAPHQL-ASSERT） | flux E2E 禁断言 GraphQL 请求，只断言 /r/ | mid |
| e2e-cleanup-artifacts（E2E-CLEANUP-ARTIFACTS） | spec 须清理自建产物 | mid |

### 工具 5：`check-repo-process-rules.mjs`（数据面：docs/ 文本 + git diff/路径；10 簇）

仓库卫生与流程文档增量（与 plan-status/check-doc-* 互补，只做它们不覆盖的正则/结构增量）。

| id | 规则 | priority |
|---|---|---|
| gen-no-handedit（gen-files-no-handedit + no-manual-gen-code + gen-i18n-no-edit） | git diff 面：_gen/、_ 前缀生成文件禁手改 | high |
| plan-no-slack-words（plan-no-slack-words） | 计划 in-scope 禁 optional/maybe/if time permits 等 | mid |
| tmp-log-discipline + workspace-hygiene | 长输出落盘规范、_tmp 唯一临时区、根目录卫生 | mid |
| log-file-placement（log-file-placement） | 变更日期须有当日日志且路径正确 | mid |
| verification-command-real（verification-command-real） | 计划 verify 命令须在 project-context 清单 | high |
| doc-placement-increment（doc-placement-category 增量） | 目录命名模式增量校验 | mid |
| one-fact-one-owner（one-fact-one-owner） | 平行状态台账检测 | low（自动化程度有限） |
| input-header-convention | docs/input 文件头枚举校验 | low |
| requirement-impl-ready-gate | 需求文件骨架章节存在性 | low |
| cross-ref-section-renumber + audit-frozen-report + protected-area-dual-agent | 章节重编号引用修复 / 审计冻结 / 保护区双代理（人工面） | low |

## 待复核（12 项，判定暂缓理由）

1. **page-yaml-i18n-en / i18n-en-required**：erp `check-flux-baseline` 冻结页宇宙含 i18nEn 收缩语义，但是否等价于「用户可见文案必须补 i18nEn」全量强制未证实；entropy `check-i18n-en-xml` 仅 XML 面。page.yaml 面归属待实测 flux-baseline 报告字段。
2. **wi-checkbox-grammar 增量**：`plan-status --roadmap` 已查部分语法；图标/状态后缀正则增量归 C-工具5，但重叠面未逐条比对。
3. **module-meta-consistency / module-meta-feature-keys**：与 kms ingest-orm/MC 家族重叠度未逐项比对。
4. **seed-deploy-aggregate / seed-ref-integrity-static**：与 MC-08/09 + ingest-config seed 面重叠度未比对。
5. **registry-envelope / tombstone-schema**：疑归 erp `tools/lib/registry.mjs` + check-doc-registry/id-lifecycle 信封校验，未实测覆盖范围。
6. **st-machine-stateless / st-machine-throws-domain-code / st-bean-registry-fqn**：与 erp `check-state-machine-proofs`、entropy `check-bean-naming` 的分工未实测。
7. **E2E-SELECTOR-IN-SPEC vs check-e2e-page-structure**：后者为 flux 页面源结构断言，spec 选择器纪律疑未覆盖（已按 C-工具4 列入，若实测发现已覆盖则移 B）。
8. **check-bizmodel-annotations**（erp）：`nop-check: allow` 标记校验器的豁免面与本台账多条规则的白名单机制可能冲突/互补，未读全。
9. **posted-no-delete / crud-status-lock / posted-not-configurable**：删除/修改守卫的存在性静态可查（delete 动作前 posted 条件扫描），但误报率未评估；暂列 C-low 工具2 候选，未入清单。
10. **task-xml-vfs-path / task-name-path-mutex**：job XML 规则，数据面存在性（模块 job xml）未盘点。
11. **intercompany-config-gated / intercompany-not-in-enum**：多公司配置语义规则，静态判定弱，暂不建工具。
12. **entropy 侧工具复用边界**：check-duplicate-error-codes / check-silent-swallow / check-orm-unique-key-constraint 作用 entropy 自身仓库；「复用逻辑在 kms 重写」与「直接对 erp 路径跑 entropy 工具」两种落地方式未裁决（涉及跨仓库依赖方向，建议 kms 重写以守住工具自包含原则）。

## 首跑结果（2026-12-29，5 工具全部落地后对 erp 只读首跑）

| 工具 | 测试 | erp 首跑 FAIL | 大簇 | 真实小簇（高置信） | 待人工裁定面 |
|---|---|---|---|---|---|
| check-java-platform-style | 4/4 | 150 | CATCH-SWALLOW×119（正则面误报大：recordFailure 显式消费/ignore 形态，建议白名单或降 warn） | STYLE-TIME×2、STYLE-EXCEPTION×15、CTRL-SVC-NAMING×12（疑真 11）、ERRORCODE×2（非 *Errors 内联 define） | IErpApsAtpCtpService 接口名尾缀是否属禁命名；ErpFinPostingException 生成基类链是否豁免 |
| check-biz-structure | 4/4 | 1277 | STRUCT-04×678（416 处 xxDao().saveEntity 平台标准 API 属豁免候选）、STRUCT-05×100（看板/批量 daoFor）、STRUCT-08×129（75 处 over 近似：Dashboard/Report 无配对 IBiz）、STRUCT-11×27（Dashboard/Report/Meta 有意设计） | STRUCT-03×10（inventory 条码链 new Entity）、STRUCT-13×6、STRUCT-14×5、STRUCT-19×6、STRUCT-09×2、STRUCT-07×1 | STRUCT-04 DAO 通道分层；STRUCT-19 外部 SPI 响应模型豁免 |
| check-orm-model-rules | 6/6 | 287 | ORM-02 unique-key 缺 constraint×192（全仓普遍真实差距，仅 4 处带 constraint）、ORM-07 单据头四字段×50、ORM-01 金额词干×43（rate 类启发式误报面，approx=over 已声明） | ORM-08×1（uk_config_org 小写）、ORM-06×1（hr "360" 数字 code） | ORM-07 aps 扩展域「单据头」口径；ORM-01 rate 语义 |
| check-test-e2e-rules | 4/4 | 178 | TEST-GRAPHQL-ENGINE×38（全部确认真直调）、E2E-SELECTOR×62、VAR-PASSTHROUGH×48、E2E-CLEANUP×14（under-approx，共享 teardown 口径） | TEST-AUTOTEST-CONFIG×3（1 条为 support 基类可疑）、E2E-GRAPHQL-ASSERT×13 | _cases 录制与 Java 黄金链并存的语义；diag/dbg 调试 spec 灰区 |
| check-repo-process-rules | 5/5 | 137 | GEN-01×135（19 域 ORM 重生成产物面——diff 面无法区分手改/regen，预期噪声待人工归因） | LOG-01×2（12-29 缺当日日志；2026/2026-12-22.md 路径违式） | regen 批次确认后 GEN-01 应归零口径 |

总计 FAIL=2029。判定口径：全部正则/结构面 approx（over/exact/under 见各报告 JSON）；首跑产物 _tmp/2026-12-29-*.txt|.json。npm scripts：test:erp-rules / check:java-style / check:biz-structure / check:orm-rules / check:test-e2e / check:repo-process。

## 实施顺序建议

1. **首批（数据面现成、high 密度最高）**：工具 1（Java 风格直扫，零依赖可即跑）→ 工具 2（BizModel 结构，与既有 codegraph/orm 数据面互补）。
2. **第二批**：工具 3（orm.xml 直扫）、工具 4（测试/E2E）。
3. **第三批**：工具 5（流程文档增量，与既有 doc/plan 工具去重后实施）。
4. 待复核 12 项逐条实测后归档（预计部分移 A/B，部分进 C 补充清单）。
5. 每工具照例：check-report-v1 封闭键 + 合成 fixture 测试 + npm scripts + 在 erp 真实语料首跑并在台账回填首跑数字。

## WI3 重导出复跑结果（2026-12-29）

erp-codegraph 数据面按 `tools/ingest-code-export.mjs` 头注释链路重导出：nop-code.jar（`/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-code/nop-code-cli/target/nop-code.jar`，禁用 quarkus-run.jar）H2 直连 URL → `index --project nop-app-erp --index-id nop-app-erp`（exit 0，fileCount=5457）→ `export --split`（exit 0，artifact `nop-app-erp-1798519296619`）→ ingest 到新目录校验通过后原子替换：旧数据面保留为 `analyzed/erp-codegraph-prev-2026-12-29`，新数据面就位 `analyzed/erp-codegraph`（symbols=158,543 / calls=60,423 / BizMutation(main)=941）。注意：index 读 erp 工作树，当轮存在并行会话脏文件（非本任务产物），数字反映工作树实况。

| 检查器 | 模型 | 旧（prev-2026-12-29 前基线） | 新（WI3 重导出后） | 变化 |
|---|---|---|---|---|
| check-biz-param-contract | PARAM-01 biz-param-no-raw-map FAIL | 33 | 30 | −3（remediation 修 4 方法后净降 3，余 30 FAIL 集中在 *ReportBizModel renderHtml/download 与模板渲染类 Map 入参，见 `_tmp/2026-12-29-wi3/biz-param-new.json`） |
| check-biz-param-contract | PARAM-02 | PASS 1 / NA 38 | 不变 | — |
| check-arch-patterns | PROC-01 processor-per-mutation FAIL | 85 | 85 | 持平 |
| check-arch-patterns | PROC-02 / PROC-03 | PASS 1 / FAIL 1 | 不变 | — |

复跑产物：`_tmp/2026-12-29-wi3/{biz-param,arch}-{old,new}.json`。`analyzed/` 按 gitignore 约定不入库（`git check-ignore` 实证），本节回填仅提交台账文档。

## WI2 重跑（2026-12-29，checker 判罚口径修正后）

执行者 exec-wi2-refine；裁定权威 erp `docs/architecture/checker-exemption-registry.md`（§1-§22）。数据面：erp 工作树只读扫描（`--repo ../nop-app-erp`；`analyzed/erp-orm` 为 12-21 导出面，本轮未重导，与本计划 Prereqs 一致）。重跑报告：`_tmp/erp-rules/*.json`（after）；before 侧 `_tmp/erp-rules/before/*.json`（同日改造前重跑，逐簇数字与首跑登记一致）。checker 命令 exit=1 属工具预期（豁免外 FAIL 簇仍在，归 WI5-WI8 修复批次）。

### 逐簇 before/after 对照表（FAIL + warn；登记三档对照）

| 登记节 | 簇 | before（首跑登记） | after（WI2 改造后） | 变化与三档对照 |
|---|---|---|---|---|
| §1 | CATCH-SWALLOW | FAIL 119 | FAIL 0 / warn 104 | 豁免 119 全消解（三形态豁免 15 + 残余降 warn 104）；登记「119/0/0」一致 |
| §2 | CTRL-SVC-NAMING | FAIL 12 | FAIL 1 | 豁免 11 消解（族 A/U20 注释 + service/ 子包无注解）；剩 `IErpApsAtpCtpService` 待用户裁定维持 FAIL |
| §3 | STYLE-EXCEPTION 残留 | FAIL 7 | FAIL 0 | 豁免 7 消解（*-dao entity 包 + module-common-test 排除） |
| §4 | STRUCT-04 | FAIL 678 | FAIL 16 | 方案 B 分层：组件面 662 豁免；**BizModel 内单参写 16 处/8 文件 = 方案 B 须修少数面**（棘轮前置：用户对方案 A/B 拍板，拍板前整簇不进棘轮/修复批次） |
| §5 | STRUCT-05 | FAIL 100 | FAIL 6 | 豁免面消解（自有实体 daoFor + 族 A/U20 注释 + Dashboard/Report 路径）；残 6 处待复核（见下「残留第四形态」） |
| §6 | STRUCT-08 | FAIL 129 | FAIL 54 | 配对接口先判：75 处 over 伪报消解；**须修 54 与登记完全一致**（22 文件清单 `_tmp/erp-rules/struct08-remediation-list.json`，归修复批次，可与 WI7 并行） |
| §7 | STRUCT-11 | FAIL 27 | FAIL 0 | 登记表驱动豁免名单（`tools/data/bizmodel-real-entity-exemptions.json`，27 简名）消解 |
| §8 | STRUCT-14 hr | FAIL 2 | FAIL 0 | 「跳过 super」注释识别（P1-CK-hr-001）消解 |
| §9 | STRUCT-19 | FAIL 6 | FAIL 0 | `**/spi/**/model/**` 路径白名单消解 |
| §10 | ORM-01 | FAIL 43 | FAIL 33 | 词干细化后豁免 10 消解（KPI 率词干 + 非财务 rate）；**须修面精确化为 33**（登记预判 34，以重跑为准）：exchangeRate×11（1 处已带 domain PASS）、conversionRate×3、vatRate/vatAmount/dutyAmount×3、amount/price/quantity 词干面 16——归 **WI6** |
| §11 | ORM-02 | FAIL 192 | FAIL 192 | 维持 FAIL（WI5） |
| §12 | ORM-06 | FAIL 1 | FAIL 1 | 维持 FAIL（「360」待用户裁定） |
| §13 | ORM-07 | FAIL 50 | FAIL 50 | 维持 FAIL（「单据头」口径 ≈15 待裁定；实体登记名单机制随 WI6 落地） |
| §14 | ORM-08 | FAIL 1 | FAIL 1 | 维持 FAIL（须修 1 归 WI5 顺带） |
| §15 | TEST-GRAPHQL-ENGINE | FAIL 38 | FAIL 38 | 维持 FAIL（WI7） |
| §16 | TEST-AUTOTEST-CONFIG | FAIL 1 | FAIL 0 | abstract 基类排除（PeriodCloseTestSupport）消解 |
| §17 | TEST-VAR | FAIL 48 | FAIL 48 | 维持 FAIL（WI7 @var: 化；reason 已写 ≤1 处单步断言 PASS 边界降噪） |
| §18 | E2E-SELECTOR | FAIL 62 | FAIL 38 / warn 24 | 业务面 38 维持 FAIL（归 **WI8** 下沉 adapter）；diag*/dbg*/_exploration/visual 快照面降 warn。**偏差注记**：登记抽样口径待裁定面 12，按机制口径（diag*/dbg*/_exploration/*.visual.spec.ts）实测全量为 24——登记 50 须修面相应精确化为 38，归 WI8 时以本表为准 |
| §19 | E2E-GRAPHQL-ASSERT | FAIL 13 | FAIL 12 | examples/ 模板白名单 PASS（豁免 1 消解）；剩 12 = 须修 8（业务/flux 归 WI8）+ diag×4 待用户裁定维持 FAIL |
| §20 | E2E-CLEANUP | FAIL 14 | FAIL 0 | helper 识别（cleanup*/runP2pChain/deleteBy* 导入、文件内 cleanup* 函数、callMutation 'delete'）后豁免 14 全消解；残余 under 面收窄至 0 |
| §21 | LOG-01 | FAIL 1 | FAIL 1 | 维持（真实违规，erp 侧改名修复，不在本计划） |
| §22 | GEN-01 | FAIL 135 | FAIL 135 | 维持（口径面归 WI18 regen 批次登记机制） |

**改造后 5 工具 FAIL 总计 626**（首跑 2029；净降 1403，其中豁免面消解 ~507 + STRUCT-04 组件面 662 + 待裁定面降 warn 104+24 等）。

### STRUCT-04 方案 B 须修清单（拍板前置）

登记 §4 默认方案 B 判罚口径已落地，但**整簇在用户对方案 A/B 拍板前不进棘轮、不进修复批次**；若用户改选方案 A，仅调整豁免边界（BizModel 面亦转豁免）。须修面（BizModel 方法体内单参写，16 处/8 文件，逐行清单 `_tmp/erp-rules/struct04-planb-remediation-list.json`）：

- module-b2b：ErpB2bEdiDocBizModel
- module-contract：ErpCtInvoicePlanBizModel、ErpCtRebateSettlementBizModel
- module-hr：ErpHrSalarySimulationBizModel、ErpHrShiftBizModel、ErpHrShiftRotationPatternBizModel
- module-purchase：ErpPurOrderBizModel
- module-sales：ErpSalOrderBizModel

### 残留第四形态待复核（STRUCT-05 ×6）

自有实体/注释/看板报表路径三形态均不命中的 daoFor 直取：ErpCtRebateSettlementBizModel:203、ErpFinPostingExceptionBizModel:241、ErpHrEmployeeBizModel:116/139、ErpHrSalarySimulationBizModel:681/701。登记 §5 抽样未覆盖该形态（「全量归因待 WI2 重跑确认无第四形态」——实测有 6 处），维持 FAIL 待人工归因后归入对应修复批次。

### 归修复批次清单（WI2 精确化后）

- WI5：ORM-02×192、ORM-08×1（uk_config_org）
- WI6：ORM-01×33（词干细化后精确化面）、ORM-07×50（其中 ≈15 待「单据头」口径裁定）
- WI7：TEST-GRAPHQL-ENGINE×38、TEST-VAR×48
- WI8：E2E-SELECTOR×38（业务面；+24 warn 待裁定）、E2E-GRAPHQL-ASSERT×8（+diag×4 待裁定）
- STRUCT-08×54（22 文件，可与 WI7 并行排期）
- 待用户裁定 8 项：IErpApsAtpCtpService、STRUCT-04 棘轮前置（方案 A/B）、ORM-06「360」、ORM-07 单据头口径、E2E diag 灰区（SELECTOR warn 24 + GRAPHQL-ASSERT diag 4）、TEST-VAR 并存语义

## WI11 裁定（2026-12-29，规约试点收口评审）

> 评审档：`docs/analysis/2026-12-29-wi11-pilot-adjudication.md`（评审者 exec-wi11-gate；closure 待 coordinator 派独立 auditor 复核）。本节只承载裁定建议摘要，不重复评审档证据。

- **试点证据**：finance 7 条规约三分类落位 7/7——4 条真实 trace SATISFIED、1 条聚合面合成判定+静态锚定、2 漂移如实登记、hardening（E_GATE_CYCLE）闭环、WAIVED 演练 1 条（STRUCT-19 ×6，schema v1 无 disposition 键，文档演示）。缺口清单扩至 5 条（补⑤ SourceRef 行语义校验缺失）。
- **M4 建议：GO-with-conditions**——C1 锚定纪律门（实读核对+弱锚加注）；C2 事实承载先行（先确认投影事实真实承载源再写规约）；C3 WAIVED 承载键随 schema v2 落地；C4 WI14 并行。
- **M5 建议：暂缓 WI16 求解器本体，有条件启动前置件**——(a) erp-runtime-capture 聚合 fact 采集最小切片（消解缺口①）；(b) WI18 CI 对账门接线。触发条件（转「推进静态证明」）：T1 fact harness ≥1 域真实产出被 judge 消费；T2 合规/审计明确需静态证明面；T3 对账门 CI 稳定一个迭代。
- **schema v2 候选 5 项**：行语义校验 / 域级编排序列形态 / 聚合 fact 真实捕获 / disposition 键 / trace guardEvalResult 采集键。
- **锚修正**：audit-8 off-by-one 全链修正 `:20→:21`（两 fixture + WI10 结论档 + 本台账引用面）；fin-post-* `:29` 重锚 `:21`（弱锚加注）、fin-close-sequence 维持 `:13`（域级弱锚）。`npm run test:spec` 36/36 + trace-reconcile 4/4 复跑绿。

## WI18 棘轮 baseline（2026-12-29，CI 对账门落地）

> 计划：`docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-2130-wi18-ci-gate-plan.md`。语义权威：`tools/lib/ratchet-baseline.mjs`（invariant-guards 模式 b 移植：对账键 = file|rule|归一化命中文本，无行号；计数版子集 ⊆，超/新键红，减少绿）。

- **快照路径**：`tools/data/erp-rules-baseline/`（五文件 + README；README 声明收缩纪律：只能随 WI5-WI8 修复落地 / 裁定终态 / GEN-01 regen 批次登记收缩且须可追溯，禁止无依据扩张）。
- **门语义**：「baseline 之上无新增须修命中即绿」，不要求全绿——存量 FAIL 合法驻留。聚合入口 `npm run check:ci-gate`（test:erp-rules → 五 checker `--baseline` 对账 → test:spec → check:proofs + check:docs）；CI 承载 = kms `.github/workflows/proof-checks.yml` `erp-rules-ci-gate` job（双仓 checkout，非零即红）。
- **初始快照实测分层（执行时现场重跑，与上文历史首跑数字的差 = 并行会话已修面）**：java-style 1（STYLE-CTRL-SVC-NAMING 待裁定）+ biz-structure 76（STRUCT-08×54/04×16/05×6）+ orm-rules 36（ORM-07×31/01×4/06×1）+ test-e2e 12（ENGINE×7/ASSERT×5）+ repo-process 86（GEN-01×85 + LOG-01×1）= **合计 211 hits / 205 keys**（历史首跑 502——ORM-02×192 等面已被并行修复批次消解，快照以执行时实测为准）。
- **落本台账意义**：本台账 §C 档修复批次清单的逐项收敛，今后以快照收缩（重跑 `--emit-baseline` + 可追溯引用）在门上显形——收缩即进度，扩张即倒退。
