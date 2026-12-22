# 2026-12-22-2005 erp 定制面普查（WI3）

> Roadmap: `docs/roadmaps/erp-customization-qa-roadmap.md` M0-C0 WI3。
> 被分析对象：`/Volumes/data2/app/nop-app-erp`（HEAD 快照 2026-12-22 普查时点，工作区含其他会话未提交改动，普查只读）。
> 用途：C1–C4 各工作项的需求输入；所有计数可按 §1 重跑。

## 1. 重跑命令

```bash
cd /Volumes/data2/app/nop-app-erp
# config keys（唯一字符串字面量，下界口径——常量间接引用不计入）
grep -rhoE '"erp-[a-z0-9.-]+"' --include="*.java" module-*/ app-erp-all/ src/ 2>/dev/null \
  | grep -v target | sort -u > _tmp/keys.txt; wc -l < _tmp/keys.txt
# 字典
find . -name "*.dict.yaml" -not -path "*/target/*" -not -path "*_dump*" | wc -l
# delta / tenant / xlib / task / beans / fsm（均 -not -path "*/target/*"）
find . -type f -path "*_vfs/_delta/*" -not -path "*/target/*" | wc -l
find . -type f -path "*_vfs/_tenant/*" -not -path "*/target/*" | wc -l
find . -name "*.xlib" -not -path "*/target/*" -not -path "*_dump*" | wc -l
find . -name "task.xml" -not -path "*/target/*" | wc -l
find . -name "*.beans.xml" -not -path "*/target/*" -not -path "*_dump*" | wc -l
find . -name "*.fsm.xml" -not -path "*/target/*" | wc -l
# biz actions（xbiz 真实文件，剔除 _dump 影子）
grep -rhoE '<(mutation|query) name="[^"]*"' --include="*.xbiz" . 2>/dev/null | grep -v _dump | sort -u
# @BizLoader 业务使用
grep -rl "@BizLoader" --include="*.java" module-*/ | grep -v target | grep -cv "_gen"
```

中间产物：`_tmp/wi3-customization/`（config-keys.txt 429 行、constants-files.txt 40 行、dict-yamls.txt、delta-files.txt 32 行、biz-actions-unique.txt）。

## 2. 普查结果

| 定制面 | 数量（实测口径） | 载体 | 样例路径 | 可定制性判定 |
|---|---|---|---|---|
| 业务开关 config key | **429** 个唯一字面量（下界；经 Constants 常量间接引用的键不含在内） | Java 常量 + application.yaml / NopSysVariable | `erp-sal.credit-check-level`、`erp-inv.allow-negative-stock` | ✅ 配置可定制；C1 需按"常量定义 + 消费方"建全量索引 |
| Constants 声明文件 | **40** 个 `Erp*Constants.java` | 各域 service | `module-inventory/erp-inv-service/.../ErpInvConstants.java` | 索引锚点（默认值/注释出处） |
| 字典 yaml | **300** 个真实文件（另 553 个 `_dump` 影子） | `erp-*-meta/src/main/resources/_vfs/dict/` | `module-purchase/erp-pur-meta/.../dict/erp-pur/receive-type.dict.yaml` | ✅ 配置可定制；分布：fin 41、hr 38、crm 23、md 21、mfg 20、qa 18、cs 17、ast 17、inv 14、ct 14 |
| `ext:dict` 声明点 | **138** 个 ORM 文件、**312** 个唯一 dict 引用 | `*.orm.xml` | `ext:dict` 于实体列声明 | ✅ |
| delta 点 | **32** 个文件（运行时 + 测试级；`_tenant/` = 0） | `_vfs/_delta/{default,test-*}/` | `app-erp-all/.../_delta/default/nop/auth/pages/NopAuthOpLog/NopAuthOpLog.view.xml` | △ 平台层实证；C1 建 delta-override 图 |
| xlib | **3** 个真实（另 65 个 `_dump` 影子） | `_vfs/**/xlib/` | `erp/xlib/control.xlib`、delta 版 `erp-page-lib.xlib` | 可覆盖面 |
| task.xml 编排 | **0** | — | — | ⚠️ 本项目未启用（编排走 Processor） |
| beans 装配文件 | **103** 个真实（另 407 个 `_dump` 影子） | `_vfs/erp/*/beans/` | `erp/fin/beans/app-service.beans.xml` | 可 delta 同名覆盖 |
| 状态机 | **107** 个 `.fsm.xml` | `state-machines/` | `fin-voucher.fsm.xml`（守卫即定制面） | ✅ 证明内核已覆盖 P1–P4+S |
| biz actions | **1376** 个 mutation/query 声明、**736** 个 xbiz 真实文件 | `_vfs/erp/*/model/*/​*.xbiz` | 标准五动作：approve/reject 各 254、submitForApproval/withdrawApproval/reverseApprove 各 242 | ✅ 全量清单已存 `_tmp/wi3-customization/biz-actions-unique.txt`（27 唯一规范化行） |
| @BizLoader 派生字段 | **18** 个非生成 Java 文件 | BizModel 方法 | `MaskHelper.java`（E3.1 响应脱敏） | ✅ **已业务启用（见 §3 漂移一）** |
| 凭证模板 | DB 实体（2 张表） | `ErpFinVoucherTemplate(Head/Line)` | `module-finance/erp-fin-dao/.../ErpFinVoucherTemplate.java` | ✅ 数据配置面 |

## 3. 漂移发现（文档主张 vs 仓库实测）

1. **BizLoader 实证注记失真**：`docs/architecture/customization-capabilities.md` §能力六称"本项目未使用 `@BizLoader`（19 service 模块零业务使用）"。实测 **18 个非生成 Java 文件**真实使用（contract 7、hr 6、manufacturing 1、master-data 1+测试、purchase 1、common MaskHelper 1），典型为 E3.1 后端响应层脱敏（`@BizLoader("totalAmount")` + 角色打码，fail-closed）。该注记已按实测修正（同变更）。
2. **字典 yaml 计数过时**：同文档总览表写"279 字典 yaml"，实测非影子文件 **300** 个（`_dump` 影子 553 个另计）。已修正为实测口径。
3. **config key 计数口径提醒**（非漂移）：429 为字面量 grep 下界；C1 WI5 建 ingest 时必须解析 Constants 定义 + 消费方引用，得到全量键表。

## 4. 对下游工作项的输入结论

- WI4（delta-override 图）：delta 输入共 32 文件，样例充分；`_tenant` 为空属预期（未启用）。
- WI5（config ingest）：输入 = 40 个 Constants 文件 + 429 字面量下界 + application.yaml（19 份）；产出需含默认值、注释出处、消费方 Processor。
- WI6（装配面 ingest）：beans 103、xlib 3、task 0、biz action 1376 声明（action→entity 映射由 736 文件路径即得）。
- WI9/WI10（数学校验）：fsm 107、ORM 138 文件 312 dict 引用（ORM↔FSM 值域交叉比对的数据基础）；凭证模板 2 实体为静态平衡校验对象。
