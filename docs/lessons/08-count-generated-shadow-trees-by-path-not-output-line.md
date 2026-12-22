# 08 计数必须按路径过滤生成影子树，不能按输出行过滤

Status: durable · Sources: erp-customization-qa roadmap（C1-WI6、C4-WI11）

## Rule

统计一个 checkout 的真实面时，先按**路径**排除生成/影子目录（`target/`、`_dump/`、`node_modules/`），再计数；`grep ... | grep -v _dump` 过滤的是**行**，行里没有文件路径，所以影子文件的内容照样被计入。

## Why

普查记录 biz action 1376 条、唯一 27 种，来自 `grep -rhoE ... --include='*.xbiz' . | grep -v _dump | sort -u`。实际源侧（736 个非影子 xbiz）只有 **220** 条声明、**24** 种唯一 `(kind,name)`；1376 是含 `_dump` 影子的出现次数总和，27 是含影子的唯一值。后续计划把 220 当成基线，直到 WI6/WI11 的评审重新实测才发现口径矛盾。同类错误还包括用陈旧索引当证据：`index-data/kb.sqlite` 早于 WI4 时 `nop-delta-override` 计数返回 0，容易被写成“没有 delta”。

## Practice

- 用 `find ... -not -path '*/target/*' -not -path '*_dump*'` 先得到文件集，再对文件集跑 `grep`/解析。
- 报告计数时同时给出口径（命令原文 + 排除规则）和分母（文件数），并区分“出现次数 / 唯一值 / 去重后记录数”。
- 任何来自可重建索引的计数都要带索引时点或 mtime 检查；旧索引的 0 只能记 stale，不能记“不存在”。
- 文档里的旧计数与新实测冲突时，以可复现的实测为准，并在 owner doc 记漂移原因。
