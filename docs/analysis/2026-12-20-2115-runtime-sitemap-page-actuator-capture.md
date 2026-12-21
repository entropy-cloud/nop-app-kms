# 运行时 sitemap / flux page / NopActuator 采集：以 nop-app-erp 为样本

- 日期：2026-12-20
- 方法：对一个正在运行的 nop-app-erp 实例（http://127.0.0.1:8011，quarkus test profile）做只读 REST 采集；平台契约以 nop-entropy 源码与 nop-actuator 设计文档核对。未修改任何被调研仓库。
- 性质：分析记录 + 工作目录约定。不是架构契约，不改变产品行为。

## 0. 结论摘要（TL;DR）

1. **不新建独立分析项目。** 运行时快照落在 KMS 的 `analyzed/erp-runtime/`（gitignored 机器工作目录），采集工具 `tools/ingest-runtime.mjs` 入库。理由见 §1。
2. **通用采集链成立**：登录 → `SiteMapApi__getSiteMap` → 逐页 `PageProvider__getPage`。nop-app-erp 实测 515 个去重资源节点、345 个 FLUX 页面链接，345/345 下载成功，0 个结构校验发现，页面 JSON 合计约 6.1 MB。
3. **NopActuator 是可选内省面，不是 sitemap 的替代。** 当前运行实例未暴露该内省面（返回 `nop.err.biz.unknown-biz-obj-name: NopActuator`，即模块不在 classpath 或端点全部关闭）。工具把「不可用及原因」写入 manifest，而不是让采集失败；模块启用后可追加 capabilities/config/models/vfs 快照。
4. **验证分三层**：KMS 侧只做结构 smoke（根类型、内嵌 `nop.err.*`、类型直方图）；flux 编译合法性归 nop-chaos-flux 的 `validate-pages.mjs`；浏览器渲染归 nop-app-erp 的 Playwright E2E。

## 1. 为什么是 KMS 子目录，而不是独立项目

候选方案：

| 方案 | 优点 | 代价 |
| --- | --- | --- |
| 独立 nop-app-erp 分析项目 | 与被分析仓物理相邻，数据量大时不挤占 KMS | 复制登录/采集/存储/校验工具链；知识面跨仓分裂；KMS 的检索与图谱消费还要再做一次导入 |
| KMS 子目录（选定） | 复用 KMS 既有 `analyzed/` 机器工作目录约定与工具族；采集、验证、检索在同一处；`analyzed/` 已 gitignore，不污染仓库 | 数据与被分析仓分离，需要显式记录来源 |

选定 KMS 子目录。它延续 `analyzed/erp-model`、`analyzed/erp-orm` 的既有形态：源数据在外部应用仓，KMS 只保存归一化后的机器工作目录，工具与 manifest 提供可重放性。真正需要入库的参考示例是**工具 + 方法 + manifest 契约**，而不是 16 MB 的运行时快照；快照可随时重放。

## 2. 运行时获取契约

所有请求都是 `POST`、`Content-Type: application/json`，错误既可能体现在 HTTP 状态，也可能以 HTTP 200 + `{code, msg, status:-1}` 返回，因此消费方必须检查响应体。

| 目的 | 端点 | 请求体 | 认证 |
| --- | --- | --- | --- |
| 登录 | `/r/LoginApi__login` | `{"loginType":1,"principalId":"...","principalSecret":"..."}` | 无 |
| 站点地图 | `/r/SiteMapApi__getSiteMap` | `{}`；可选 `siteId`、`locale` | Bearer |
| 页面 JSON | `/r/PageProvider__getPage` | `{"path":"/erp/md/pages/ErpMdMaterial/main.page.yaml"}` | Bearer |
| 内省（可选） | `/r/NopActuator__<endpoint>` | 依端点而定 | Bearer + admin 角色 |

成功响应的负载统一在 `data` 字段下。`PageProvider__getPage` 只接受 `path`；locale 通过请求上下文（`Accept-Language`）生效，不是方法参数。

## 3. sitemap 解析

`SiteMapBean` 的资源森林在同一响应里出现两次：根 `children` 与根 `resources`。按资源 `id` 去重后再统计，否则节点数会翻倍。

根因已核实：`SiteMapBean.getChildren()` 只是 `getResources()` 的别名，Jackson 把两个 getter 都序列化了。前台 nop-chaos-next 的 `menuMapper` 优先读 `payload.resources`（`children` 仅作 fallback），旧 nop-chaos 也读 `resources`。因此已在 nop-entropy 中给 `getChildren()` 加 `@JsonIgnore`，保留根 `resources` 与嵌套资源自身的 `children`。

nop-app-erp 实测：

- 515 个去重节点：FLUX 345、`layouts/default/index` 170。
- 资源类型：`SUBM` 494、`TOPM` 21。
- 21 个重复节点（即 `resources` 对 `children` 的重复序列化）。
- 345 个带 url 的资源，全部是 `.page.yaml` 页面路径，全部 `component=FLUX`；没有外部链接。

**sitemap 不是全部页面。** 它是当前登录主体可见的菜单/资源面，受角色与 `action-auth` 过滤；nop-app-erp 的静态导出面是 999 个页面 JSON（其中 `erp/*` 855 个），远大于本次菜单可达的 345 个。两者用途不同：sitemap 快照回答「这个主体实际能到达什么」，静态导出回答「应用里存在什么」。分析时必须注明口径。

页面 URL 直接映射到输出路径：去掉前导 `/`，`.page.yaml` 改写为 `.page.json`，其余路径原样保留。模块路径取 `/pages/` 之前的部分（如 `erp/md`），用于按域聚合。

## 4. 实测结果

采集命令（密码经环境变量传入，不落盘）：

```bash
node tools/ingest-runtime.mjs --base http://127.0.0.1:8011 \
  --user "$ERP_USER" --password "$ERP_PASSWORD" \
  --output analyzed/erp-runtime --actuator --page-source --concurrency 4
```

| 指标 | 值 |
| --- | --- |
| sitemap 节点 / 页面资源 | 515 / 345 |
| 下载成功 / 失败 | 345 / 0 |
| 结构校验发现 | 0（0 页含 `nop.err.*`，0 页根类型非 `page`） |
| 页面 JSON 字节数 | 6,098,689 |
| 页面源（未解析 i18n）成功 / 失败 | 336 / 9（8,259,499 字节） |
| NopActuator | 不可用：`nop.err.biz.unknown-biz-obj-name` |

结构直方图（启发式，按对象 `type` 字段计数）：`text` 11002、`flex` 8755、`button` 3921、`picker` 2191、`dynamic-renderer` 2178、`dialog` 2177、`input-text` 2095、`fieldset` 2039、`input-number` 1630、`page` 1344。页面顶层键：`type` 345、`body` 345、`name` 273、`title` 72、`i18nEn` 72、`aside` 37、`xui:js` 2。

`--page-source` 同时取 `PageProvider__getPageSource`：同一页面模型在 i18n 解析之前的状态（保留 `i18n:` 键），可与已解析 JSON 做源/渲染对照。345 页中 9 页的源接口返回 `nop.err.core.json.duplicate-key`（属性名 `then` 重复），而已解析的 `getPage` 路径正常。这是源模型 JSON 化时重复键被折叠的真实缺陷面，不是采集器错误；原始 YAML 可从源码仓对应文件补取。失败页集中在 dashboard/kanban 类页面（fin、ast、prj、mfg、mnt、qa 各 dashboard，prj/cs 的 kanban，cs 质量看板）。

## 5. NopActuator 接缝

nop-entropy 的 nop-dev-tools/nop-actuator 提供 `@BizModel("NopActuator")` 的只读内省面，端点包括：

`capabilities`、`models`、`model`、`beans`、`config`、`graphqlSchema`、`graphqlOperations`、`vfs`。

三层门控，全部默认关闭：

1. 模块在 classpath 上（L1）；
2. `nop.actuator.enabled=true`（L2）；
3. `nop.actuator.endpoint.<kebab-id>.enabled=true`（L3，例如 `nop.actuator.endpoint.vfs.enabled`）。

所有端点限 `admin` / `nop-admin` 角色，并在方法体内 fail-closed 守卫；输出有字节上限、分页、游标与结构化脱敏。它**不依赖** `nop.debug`，也不替代 `DevDoc`/`DevTool`。

对 KMS 的意义：sitemap 给出「用户面」，actuator 给出「模型/配置/VFS 面」。两者合并后，KMS 才能把「这个菜单页」关联到「它背后的 xmeta/view/orm 资源与 delta 层」。当前实例未启用，manifest 如实记录；启用后工具会把端点负载写入 `actuator/`，不改变 sitemap/page 采集语义。

## 6. 验证分层

| 层 | 工具 | 判定 |
| --- | --- | --- |
| L1 结构 smoke | `tools/ingest-runtime.mjs` | JSON 可解析、根 `type=page`、无内嵌 `nop.err.*`；只报告，不冒充编译器 |
| L2 flux 编译 | nop-chaos-flux `validate-pages.mjs` | renderer 类型存在、表达式可编译、schema 合法 |
| L3 浏览器 | nop-app-erp Playwright E2E | 真实交互与视觉结果 |

L1 通过不代表 L2/L3 通过。本次 0 发现只说明页面在服务端成功渲染为 flux JSON，并且没有把错误码塞进负载。

## 7. 局限与后续

- 运行时快照非确定：id、生成值、`fetchedAt` 每次不同；manifest 里逐页 sha256 是可追溯锚点，不是稳定指纹。
- 页面内容按登录主体做权限转换，sitemap 带角色/权限分配；工作目录按敏感数据处理。
- 后续可做：在测试实例启用 NopActuator 后补采 delta 层、模型注册表与 VFS；把 `analyzed/erp-runtime` 纳入 knowledge-query 语料；与静态导出面做页面级对账（sitemap 可达 vs VFS 存在）。

## 8. 第二轮：运行时分析交叉引用（2026-12-20 22:15）

第一轮的快照回答「运行中的应用返回了什么」；第二轮回答「这些页面在源码与模型里对应什么」。

工具：`tools/analyze-runtime.mjs`（只读；消费 `analyzed/erp-runtime`，可选输入 nop-app-erp 源码树、`analyzed/erp-model`、`analyzed/erp-orm`；输出 `runtime-analysis.json` 与 `runtime-analysis.md`）。

```bash
node tools/analyze-runtime.mjs --capture analyzed/erp-runtime \
  --source-root /Volumes/data2/app/nop-app-erp \
  --model-dir analyzed/erp-model --orm-dir analyzed/erp-orm
```

nop-app-erp 实测：

| 指标 | 值 |
| --- | --- |
| sitemap 页面 | 345（325 应用页 + 20 平台页） |
| 源码解析成功 | 325 / 325（114 个 `_vfs` 根，0 未解析，0 多重匹配） |
| `.flux.yaml` 孪生 | 31 |
| 页面名 → 实体 | 259 / 345 |
| 实体 → ORM 表 | 259 / 259 |
| 模块名不一致（归一后） | 0 |
| page-source 失败 | 9 |

未映射的 86 页并非缺陷：`report` 25、`dashboard` 20，其余是 wizard、kanban、看板与 `nop/*` 平台页；这些页面名本来就不是实体名。20 个平台页单独计数，因为它们的源码在 nop-entropy 而不在应用仓。

一个真实教训：页面 URL 里的模块短码（`md`/`pur`/`sal`）与 `erp-model` 的模块目录名（`master-data`/`purchase`/`sales`）不是同一命名空间。第一版直接比较得到 159 个「模块不一致」，全部是命名差异误报；改为从 `module-<name>/erp-<short>-*` 推断别名（19 个短码，0 冲突）并归一后比较，结果归零。别名来自源码树结构，不硬编码映射表。

9 个 page-source 失败（`nop.err.core.json.duplicate-key`，属性名 `then` 重复）在报告里保留源码文件回链，原始 YAML 可直接从对应源码文件读取。分析工具只证明源码文件存在，不编译也不渲染它；flux 编译合法性仍归 nop-chaos-flux。

## 9. 第三轮：快照差分（2026-12-20 22:25）

第三轮把「一次快照」变成「可比较的两次快照」。

工具：`tools/compare-runtime.mjs`（只读；`--baseline <dir>` + `--current <dir>`，默认 current 为 `analyzed/erp-runtime`；输出 `runtime-diff.json` 与 `runtime-diff.md`）。退出码：0 无差异、1 有差异、2 用法/输入错误。

比较面：页面清单（新增/删除）、逐页渲染 JSON 与未解析源的 sha256、采集状态（page/source）、sitemap 页面资源（按 id）、NopActuator 可用性。

真实数据验证：

| 场景 | 结果 |
| --- | --- |
| 全量快照 vs 自身 | 0 差异，exit 0 |
| 全量快照（345 页）vs 100 页子集 | 删除 245 页，共有 100 页中 0 页变化、0 状态变化、sitemap 0 变化，exit 1 |

这个过程又抓到一个真实缺陷：第一版 `loadCapture` 用 sitemap 资源补齐 manifest 缺失的页面，导致子集采集把「未采集」误报成 245 个「状态从 ok 变为 null」。修正为「有 manifest 时 manifest 就是权威采集集合，sitemap 只是清单」后，差分正确显示 245 个删除页。共有 100 页 sha 完全一致，说明该样本内页面渲染是确定的。

局限：只有两侧都带 sha256 的条目才会断言「变化」；运行时生成值或环境相关值仍可能造成假阳性，需要结合 sitemap 与源文件回链判断。
