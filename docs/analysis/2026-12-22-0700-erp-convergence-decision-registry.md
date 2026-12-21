# 2026-12-22-0700 erp 收敛决策登记表

> 目的：把 erp-analysis-convergence 目标中的口径裁决登记为**稳定 id、可查询、可扩展**的记录。
> 用户授权：「按照你认为最合适的方式进行，但是登记决策结果，后续要查询这些决策，并且可能需要进一步系统化完善」。
> 证据权威：`docs/analysis/2026-12-21-2307-erp-analysis-baseline-inventory.md`（§12–§16）与 `docs/analysis/2026-12-21-2318-erp-deep-question-benchmark.md`。

## 查询方式

- 按 id：`grep -n "D-02" docs/analysis/2026-12-22-0700-erp-convergence-decision-registry.md`。
- 按状态：`grep -n "| decided |"` / `| implemented |` / `| superseded |`。
- 机器可读副本：本文件末尾的 `decisions-json` 代码块（每项含 id/status/decision/evidence/alternatives/query）。
- 登记规则：新决策只追加，不改旧行；被取代的决策把状态改为 `superseded` 并在 `superseded-by` 写新 id（一个事实一个面）。

## 决策表

| id | 日期 | 议题 | 决策 | 状态 | 证据 | 备选（被否原因） | 查询词 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D-01 | 2026-12-22 | 绕过状态机的直接状态写入 | 迁移到状态机调用：为 SM 增加显式迁移方法并由调用方使用（APS `plan`、MFG kit 状态、EdiDoc 入站接收）；无法集中守卫的纯算法保留但必须有 SM 方法承载 | decided | inventory §15 | 保持现状（与用户「必须迁移」相悖） | bypass, setStatus, SM call, APS, MFG, EdiDoc |
| D-02 | 2026-12-22 | P3「终态封闭」对 final 状态的反向边 | 把 leaking 面降为 **measured**（非阻塞、可见）；P3 不再因 final 带出边而 FAIL。依据：nop 运行时只在 `onDone` 用 `isFinal()`，erp 测试断言这些 terminal statuses | implemented | inventory §12 | 改 erp 模型去掉 final（会改变 terminalStatuses 语义与大量测试） | P3, final, reverseApprove, measured |
| D-03 | 2026-12-22 | 死枚举状态（ON_HOLD/ACTIVE/REJECTED 等） | 在**模型层排除**：提取器把「无入边且不在 transitions() 声明集中」的状态标记为 declared-only，P1 对其记 `NOT-APPLICABLE(declared-only)`（可见不阻塞）；不删除跨模块共享的枚举常量 | decided | inventory §13、§16 | 删除枚举常量（REJECTED 被 Settlement 使用，风险高） | declared-only, dead enum, ON_HOLD, ACTIVE, REJECTED |

## 状态说明

- `decided`：口径已定，实施未完成。
- `implemented`：代码/文档已落地并有验证记录。
- `superseded`：被新决策取代（`superseded-by` 指新 id）。
- `deferred`：口径已定但移交给具名 successor。

## decisions-json

```json
[
  {
    "id": "D-01",
    "date": "2026-12-22",
    "topic": "bypass-status-writes",
    "decision": "migrate direct status writes to state-machine methods; add explicit SM transition methods and use them from callers",
    "status": "decided",
    "evidence": ["docs/analysis/2026-12-21-2307-erp-analysis-baseline-inventory.md#15"],
    "alternatives": ["keep the documented algorithmic write (rejected: user requires migration)"],
    "query": ["bypass", "setStatus", "SM call", "APS", "MFG", "EdiDoc"]
  },
  {
    "id": "D-02",
    "date": "2026-12-22",
    "topic": "P3-terminal-closure",
    "decision": "demote the leaking面 to measured (visible, non-blocking); P3 no longer FAILs because a final state has out-edges",
    "status": "implemented",
    "evidence": ["docs/analysis/2026-12-21-2307-erp-analysis-baseline-inventory.md#12"],
    "alternatives": ["remove final=true in erp (rejected: changes terminalStatuses semantics and many tests)"],
    "query": ["P3", "final", "reverseApprove", "measured"]
  },
  {
    "id": "D-03",
    "date": "2026-12-22",
    "topic": "declared-only-states",
    "decision": "exclude at the model layer: mark states with no in-edge and not in transitions() as declared-only; P1 reports NOT-APPLICABLE(declared-only); do not delete shared enum constants",
    "status": "decided",
    "evidence": ["docs/analysis/2026-12-21-2307-erp-analysis-baseline-inventory.md#13", "docs/analysis/2026-12-21-2307-erp-analysis-baseline-inventory.md#16"],
    "alternatives": ["delete enum constants (rejected: REJECTED is used by the settlement SM)"],
    "query": ["declared-only", "dead enum", "ON_HOLD", "ACTIVE", "REJECTED"]
  }
]
```

## 进展（append-only）

- 2026-12-22：**D-02 implemented**（`0d0b906`：P3 leaking → present `final-out-edge` measured fact；owner doc §6 已登记）。
- 2026-12-22：**D-03 提取器半已落地**（erp `7e57b2b90`：coverage 记录 15 个 bean 的 declared-only 状态，与 §13 的分型一致）。剩余 P1 排除面需 xdef `state` 新属性 + `_dump` 重生成 + vendored `graph-proofs` 对齐，登记为 successor。
- **D-01 未开始**：APS/MFG/EdiDoc 的 SM 迁移方法属 erp 设计变更，需逐案实现并跑各模块 Maven 测试。
