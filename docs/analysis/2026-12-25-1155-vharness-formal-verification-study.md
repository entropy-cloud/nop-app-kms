# vHarness / veriDSH 形式化验证调研与对 nop-app-kms 的启发

> 类型：调研分析（时效性文档，不构成 owner doc 或产品契约变更）。
> 来源：arXiv 2612.20556《vHarness: Formally Verifying AI Agent Harnesses via a Microkernel Architecture》（2026-12-13，上海交大 IPADS + 华为），仓库 https://github.com/vharness/veriDSH（分支 `veriDSH`，本地克隆于 `~/ai/veriDSH`，提交 `ddbd1481`）。

## 0. 一句话结论

vHarness 并不是"把 DeepSeek Harness 全量形式化"：它把 38.6 万行 TypeScript 中**控制异步安全的有状态核心**（约 1.4 万行 Rust）抽出来，编译成每会话一个进程内 WebAssembly 微内核，用 Verus 证明了跨中断、跨取消、跨崩溃、跨热重载的三层不变量，再用约 3% 的薄适配层把未验证的宿主 I/O 约束在四个关口上；证明产物以 SHA-256 摘要钉死在交付物中。对 nop-app-kms 的最大启发不是"上 Verus"，而是**把"什么算已证明、证明覆盖到哪一层、验证物与交付物如何绑定"这套纪律，从声明式 DSL 的离线判定延伸到异步运行期的控制面**。

## 1. 问题定义：async safety 与实证动机

论文把一个此前被当作"偶发并发 bug"的问题提升为 harness 的一等正确性属性 —— **async safety**，包含三条：

| 保证 | 含义 | 典型失效 |
| --- | --- | --- |
| G1 · Causal prompt integrity | 每个 ToolCall 必须唯一配对一个 ToolResult 或取消墓碑；提交历史是 append-only 前缀 | Ctrl-C 后旧工具回调把结果追加到新 turn 之后，模型 API 400 / 重复执行烧 token |
| G2 · Mediated tool execution | 只有 live turn 中通过 schema/path/hook 检查、持有已批准参数与预算的调用才能触发 OS 执行 | 取消后旧授权仍启动子进程；hook 改写参数绕过检查 |
| G3 · Quiescent plugin lifecycles | provider 在 active dependents 存活期间不得释放；热重载前必须排空 cleanup | 依赖插件 resume 时访问已释放 provider；清理泄漏 |

实证支持（论文 §2、§9）：

- 对 Pi v1.4.0 与 DSH v0.2.2-rc.1 的 22,346 个非合并提交审计：1,093 个核心 bug 修复中 88.8% 属于三类 async-safety 失效；剔除无状态修复后的 846 个有状态修复中，占比 99.4%。
- active turn 超过 99% 时间悬挂在 await 点上；即使 LLM 延迟为 0 仍有 88.7%–98.8%，说明"运行至完成"的同步直觉在真实 harness 中不成立。
- 外围 UI/模型/插件占 74.8%–88.9% 代码量与 74.2%–87.9% 日常改动；真正有状态的异步控制核心只有约 1.4 万行且相对稳定 —— 这是微内核切分的经验基础。

## 2. 做法：微内核切分与四类内核抽象

### 2.1 切分

- **未验证的 harness services**：终端 / Web UI、LLM 网络客户端、第三方插件、子进程执行器、配置与日志适配。它们**不得**直接持有或修改安全关键控制状态。
- **已验证的 per-session harness kernel**：所有安全关键状态私有存放于内核 arena；外部只能通过窄标量 ABI 传整数描述符，内核调用同步运行至完成，返回一个显式 action 描述下一步外部操作（request–action 模型，内核内不做 I/O、不回调 JS，避免重入竞争）。
- **split-kernel**：Common vHarness（任务调度、会话历史、工具中介、崩溃日志，用 typed policy modes 表达策略差异）+ 薄的应用特定内核（veriDSH 的 Cordis 依赖图 / staged hot-reload / 嵌套 worker；veriPi 的分支树与压缩）。

### 2.2 四个类 OS 抽象

| 抽象 | OS 类比 | 职责 |
| --- | --- | --- |
| `AgentTask` | 进程 | active run / child subagent 的 phase、层级 quota（turns/tokens/cost/calls/children）、单调递增 `epoch` |
| `ContextSpace` | 地址空间 | append-only 会话历史与 active prompt view 分离，分支/压缩/配对 |
| `ActionCap` | capability / fd | 单次使用、不可伪造 token，绑定 slot generation、task `birth_epoch`、批准参数字节 `approved_bytes` |
| `ExtensionDomain` | 内核模块 | 插件依赖图、hook 快照、cleanup、服务生命周期与代际隔离 |

**per-session 串行化**：每会话一个同步内核实例（类似 per-session Big Kernel Lock）。它让跨抽象转换（查 epoch → 注销 cap → 扣 quota → 提交配对 span）原子完成，无锁死锁，也把证明简化为顺序状态机精化（无需并发分离逻辑）；多会话通过独立 Wasm 实例水平扩展，论文测得 88 workers 下 6.14M ops/s。

### 2.3 宿主拦截的四个 choke points

`begin_turn`（启动 LLM turn）、`claim_cap`（OS 工具执行前 redeem 能力）、journal flush（不可逆转换前刷盘）、`stage_reload`（插件热重载）。论文把整个未验证 TypeScript host shim 的责任进一步收窄为 **13 条本地 adapter safety rules**：串行内核入口、同步交接（claim 与 spawn 之间不得 await）、fail-closed 错误与 epoch 刷新、物理 effect-plane 守卫（D1 disposer 超时隔离 / D2 带长度与校验和的日志帧 / D3 条件式 CAS 文件发布）。

## 3. 三大关键机制（为何异步下仍然安全）

1. **Epoch fencing（立即逻辑撤销，异步物理清理）**：Ctrl-C / 崩溃恢复推进 `epoch`（O(1)），原子提交已完成结果 + 未完成调用的 `CancelledTombstone`，传播到子任务；迟到的 `settle_tool` 发现 `birth_epoch < epoch` 即 no-op 丢弃，无需等待旧子进程退出。中途 steering 用 `queue_steer` 进私有 FIFO，等当前批次全部 settled 再 flush，不直接插队破坏配对。
2. **Staged hook continuation + 一次性 ActionCap**：`begin_admit` 分配私有 continuation slot 并状态置 `ParkedOnHook`，逐个 `settle_hook` 推进；全部通过后预留 quota，签发绑定 `(slot gen, birth_epoch, approved_bytes)` 的 `ActionCap`；宿主在 spawn 前 `claim_cap`，同时校验 epoch live 与出参字节全等，mark `Consumed`。hook 拒绝、epoch 过期、跳 hook、参数篡改、重复 redeem 一律拒绝。
3. **Generation / disposal + commit-gated journal**：描述符打包 slot index + kind + 8-bit generation（释放/消费递增，255 次后槽位永久退役，杜绝回绕复用）；插件依赖图无环、pipeline 启动时 pin 不可变 handler 快照、影子表 staged reload、reverse-order 排空 cleanup、超时 disposer 隔离（quarantine）；日志只在签发 Cap、预留子 quota、提交压缩、推进 epoch 等不可逆点前刷写长度+CRC32 帧，崩溃时回放最长完整前缀、清空 in-flight、推进 open task epoch。

**轻量边界优化**：原始对话文本留在宿主，内核只收整数 message ID（1 MiB 历史下加速 719–855×）；tool JSON schema 注册时编译成扁平查表；文件补丁由宿主启发式定位候选字节区间，内核验证精确 span 匹配后 splice；同目录私有暂存 + fdatasync + 比较 `(inode, SHA-256)` + 原子 rename + sync 父目录。

## 4. 到底如何"形式化验证"：三层 Verus 证明体系

### 4.1 三层结构

| 层 | 证明对象 | 手段与关键定义 |
| --- | --- | --- |
| L1 · Interrupt-safe causal refinement | 单次 run-to-completion 内核调用 `step(k,e)` 相对抽象规约 `AbsStep(σ,e)` 的前向精化 | 把抽象状态拆成 `σ = ⟨S_com, S_inflight, E⟩`：committed 状态在**每次**调用后都满足不变量；epoch tagged 的 in-flight 状态与 committed 隔离；禁止 AbsStep 的通配失败分支（避免静默丢状态） |
| L2 · Trace induction | 任意有限 request–reply trace 上的 G1–G3（`Tr_fin(C) ⊆ Tr_fin(A)`） | 单调推进的 epoch 与 generation 保证：一旦取消/turn 边界/崩溃在步骤 i 与 j 之间 supersede 了来源 `o_e`，则对所有未来 j 有 `o_e ≠ o(σ_j, t_e)`，迟到回调必被拒绝且状态不变；恢复后从 `α(k_r)` 继续归纳 |
| L3 · Compositional host verification | `Σ_sys = H ∥ AbsEndpoint ∥ W`（未验证 host shim H + 抽象内核端点 + OS world W） | 利用 JS 事件循环在两次 await 之间单线程：claim_cap 与 spawn 之间无 await ⇒ 可视为一个原子联合迁移（同时消费 live kernel authority 与 fresh receipt seal）。证明 4 条端到端属性：每次 OS launch 都消费 live authority + fresh seal；stale 回调不修改 committed 历史或 launch log；资源绑定与 live lease 一致、超时保持隔离；持久日志前缀确定性回放 |

定义 1（Async Safety）采用双向后条件（`<=>`），防止"全部拒绝请求"的平凡满足——合法请求必须有 forward progress。

### 4.2 证明规模与工程协同设计

- 可执行 Rust 14,320 行全部通过验证；单步 spec/proof 21,875 行（1.53×）；trace + host 组合定理 2,391 行；**1,989 个 Verus proof checks，348.6 s**；886/886 public postconditions；**zero admitted axioms**（Verus 0.2026.08.23、Z3 4.16.0、Rust 1.97.1）。配套 host shim 静态检查覆盖 86 个文件、151 ms。
- 为减轻 SMT 负担：integer-indexed arena 代替高阶回调闭包；扁平预编译 schema 表与 byte-slice 校验代替递归 AST 与字符串量词；模块边界用封闭 `spec fn` 可见性防火墙封装图可达性/quota 求和/wire codec；quantifier-free 引理；Wasm 内证明无算术溢出与越界 panic。
- 验证结果：veriPi + veriDSH 通过 17,719 个**未修改**上游测试；63/63 故障复现全部拦截；结构性防止 846 个历史有状态 bug 中的 440 个（52.0%，async 触发类 55.9%）；Node.js 中位额外轮次延迟 +1.01/+1.09 ms（端到端 <0.5%）。

### 4.3 信任边界（必须诚实说明的部分）

- **TCB**：Verus/Z3、Rust→Wasm 编译器、标量 ABI wrappers（72 trusted SLOC）、受检 host/OS 边界。
- **不保证**：恶意插件或子进程直接发起 OS syscall（由 OS sandbox 正交处理）；已下发给 OS 的操作可能仍完成；宿主、原生插件与 OS 被假设正确执行内核决策。
- **开源仓库的可核验边界**：`docs/sedsh/ARCHITECTURE.md` 明确写出"分发包含编译后的 JS、类型声明与 Wasm；内核与适配器源码是私有的。此 checkout 可校验 pinned artifacts，但**不能重跑证明**"。`vdsh --vh-verify` 只是比对内嵌内核与记录的 SHA-256 摘要，不是重新运行 Verus。
- 论文与仓库声明一致："Verus checks the Rust microkernel's control logic. The proofs rely on the host, native plugins and operating system to carry out the kernel's decisions."

## 5. 本地仓库实证核对（已实际执行）

克隆位置 `~/ai/veriDSH`（`~/ai` 为 `/Volumes/data2/ai` 软链，347 MB，分支 `veriDSH`，HEAD `ddbd1481`）。运行 `node -e "import('./scripts/sedsh/runtime.mjs')..."` 实测结果：

- `verifyRuntime()` 通过：`vendor/vharness-dist/runtime.json` 自身 SHA-256 被硬编码 pin（`d6754cef…`），其列出的 58 个目标路径逐一校验摘要、禁止多余文件、禁止内嵌 source map，且拒绝出现 SDK checkout 目录。
- Wasm 内核 240,571 字节，SHA-256 `4103c7928065dc27773b42233f013c89d9dd7a9775fdb740e01c7b454c4ff41e`，manifest 记录 `rust: 1.97.1`、`verus: 0.2026.08.23.fbbbbcf`；零 Wasm imports；导出仅 `vh_dsh_{input_clear,input_byte,execute,output_byte}` 四个标量 ABI 函数。
- 实际 ABI 形态可从适配器源码读出来：`vendor/vharness-dist/adapters/runtime.min.js` 中的 `DshRuntime` 以 2047 字（每字 64-bit）输入/输出缓冲交换 opcode + 字参数 + 可选字节段；`busy` 布尔量显式拒绝重入；`origin` 缓存只在 op 4/15/19/43（epoch 变更类）后刷新；`intern`/`value`/`release` 维护 7 类整数句柄（`payload/callback/cleanup/extension/key/toolToken/imageList`）；非零状态直接抛 `DshReplyError`（fail-closed）。
- 55 个 `*.min.js` 适配器合计约 147 KB，类型声明如 `approval-boundary.min.d.ts` 的 `dshApprovalAnswer` 返回 `"allowed-once" | "rejected" | "cancelled" | "unavailable"` 四态，与"一次性批准"机制严格对应；`verified-edit.min.d.ts`、`path-policy.min.d.ts`、`recovery.min.d.ts` 分别承载精确编辑、路径判定与中断尾修复。
- `scripts/sedsh/smoke.mjs` 展示验收方式：校验内核摘要与 CLI 输出、篡改一字节 Wasm 后必须失败、检查 Cordis cleanup 按 LIFO（`['second','first']`）执行。

即：论文描述的"窄标量 ABI + 整数描述符 + 一次性批准 + 摘要绑定 + fail-closed"，在开源交付物中是可以逐项对账的；但 Verus 证明源码与 63 个故障注入场景本身并未随 checkout 提供，不能把"本地摘要校验通过"表述成"证明被本地复现"。

## 6. 对 nop-app-kms 的启发

### 6.1 与今日审计发现的直接映射

docs/audits/2026/2026-12-25-1045-design-implementation-deep-audit.md（AUD-04/08/09/12，对应 audit-remediation-roadmap.md M1-WI2）中的问题，几乎逐条是 vHarness G1–G3 的具体实例：

| 本仓发现 | 对应 vHarness 机制 | 可借鉴的最小做法 |
| --- | --- | --- |
| AUD-09：`pathExists` → `rename` 的 TOCTOU，可能覆盖并发创建的空目标目录 | G2 + 物理守卫 D3（conditional CAS rename：同目录私有暂存、fdatasync、比较 `(inode, SHA-256)`、原子 rename、sync 父目录） | 把"检查 + 发布"收进单一原子预留/条件发布原语；跨进程对抗性并发用例纳入回归 |
| `docs/logs/2026/12-25.md` 记录的 `tools/pdf-pipeline/src/lock.mjs` stale-read → rename → `restoreLock`/`confirmed` 窗口导致 0 winner | G2 的 sequential admission mutual exclusion + receipt seal（消费前必须证明仍是当前 generation 的持有者） | 锁获取与确认形成单次原子交接；写方代际号在 rename 前后必须一致，否则拒绝并隔离过期写方 |
| AUD-08：`llmListwiseRerank` 2s 竞速计时器未清理/未取消底层请求 | G3 的 cleanup 排空与 D1 超时隔离 | 把超时、 abort、clearTimeout 作为同一生命周期契约登记，资源超时则 quarantine 而非静默悬挂 |
| AUD-04 / AUD-12：egress 门禁只覆盖 deepsearch provider、且 `probeLlm` 排在 `assertEgressPolicy` 之前 | G2 的单一 choke point 与 claim-before-effect（13 条规则中的"同步交接 + fail-closed"） | 所有外发（embedding / rerank / deepsearch / 回调）统一经一个授权关口，且关口调用与真正 fetch 之间不得插入可 await 的逻辑；违规即 fail-closed |
| docs/architecture/integration-and-transaction-patterns.md 的 Local-First / Idempotency / External-Result Ownership | commit-gated journaling、idempotent prefix recovery、stale callback fencing | 这些目前是散文规则；可对高风险路径配"取消/重复回调/崩溃重放"的故障注入用例，使规则具备可证伪性 |

### 6.2 与本仓既有证明体系的关系：互补而非替代

本仓已有的强项在 `docs/design/fsm-proof-toolchain.md` 与 `docs/design/knowledge-surface-epistemics.md`：

- 证明对象是**声明式 DSL 的语义模型**（xdef / fsm / task / wf），不是 Java 运行时；通过三层差分验收（装载一致性、XLang 求值语义表、Java harness 执行一致性）把语义结论与运行时对齐，未差分前一律 `harness-pending`。
- 认识论分类封闭为 `proved | measured | heuristic | judged`；`proved` 需四条准入（封闭世界起点、机器可读假定、精确判定、可构造反例），且只有 `proved ∧ exact ∧ 非空` 可作门禁；四态 verdict 含 `NOT-APPLICABLE` / `VACUOUS-BY-CONSTRUCTION`，绝不把空判定伪装成 PASS。
- 报告身份与内容哈希（如 `mkr-v1`、knowledge-report 的 canonical JSON sha256）已经实现"结果内容驱动身份、去时间戳去重"。

vHarness 补上的恰好是**运行期控制面**这块空白：本仓证明的是"模型定义的转移是否自洽、是否可达"，vHarness 证明的是"异步交错下，已发生的动作与对外效应是否仍受授权约束"。两者的共同方法论内核高度一致：

1. **明确证明范围与假定**，不越界宣称世界真理（kms 的"语义模型下" ↔ vHarness 的"证明依赖宿主/OS 正确执行决策"）；
2. **证明产物与运行产物绑定**（kms 的 contentHash ↔ vHarness 的 Wasm SHA-256 + runtime.json pin）；
3. **不可判定绝不冒充 PASS**（kms 的 `NOT-APPLICABLE`/`unprovable` ↔ vHarness 的零 admitted axioms、禁 wildcard catch-all、13 条 adapter rules 静态检查 + 故障注入）。

因此，kms 的认知论纪律是 vHarness 在"证明边界声明"上的同构物，且更细；vHarness 提供的是把这套纪律**机械化下沉到异步 I/O 控制面**的架构样板。

### 6.3 按投入产出排序的可落地建议

以下均为建议，不构成本轮代码变更；涉及 protected areas 需按 `docs/context/ai-autonomy-policy.md` 走 plan-first / ask-first。

1. **P0 · 单一授权关口 + 一次性凭证（不需要形式化工具）**：对 egress、publish、state.yaml 写入建立"先判定、后无 await 交接、立即消费凭证"的唯一关口；参考 `allowed-once` 四态把"拒绝 / 取消 / 不可用"建成显式类型而非布尔值。直接对应 AUD-04/12/09。
2. **P0 · 世代与取消墓碑**：给 pdf-pipeline 的异步作业、知识摄入会话与查询请求的 in-flight 操作加单调 epoch；取消或重启时推进 epoch 并写入墓碑，迟到回调按过期 no-op 处理；批量 gated steering，避免半途插入破坏状态配对。
3. **P1 · 摘要 pinning 与独立校验命令**：把 `runtime.json` + `--vh-verify` 模式移植到 kms 的关键验证物（checker 版本、内核/适配器摘要、golden 报告基线），提供一条只读自检命令；明确该命令只证明"交付物与验收基线的字节一致性"，不等于重跑形式化证明。
4. **P1 · 13 条 adapter rules 风格的静态检查 + 故障注入套件**：对"检查后 await 再执行"（TOCTOU）、"未 clearTimeout/未 abort"、"polling 重复触发"等写注入式测试，让 `docs/architecture/integration-and-transaction-patterns.md` 的散文规则可被机器证伪；与 lessons/skills 的升级阶梯衔接（重复 pattern → skill → check script，见 AGENTS.md 硬规则 9）。
5. **P2 · 若未来做 Java 版或高保障控制面**：先按 vHarness 的方法做**规模切口**——识别真正有状态的异步核心（预期远小于总量），用整数句柄 + 扁平规格表 + 同步 run-to-completion 设计降低验证成本，再选 Verus / TLA+ / model checking 工具；不要从全量运行时代码开始。kms 现有 TLC 差分通道正是此路线的现成资产。

### 6.4 需要显式避免的误读

- 不要把 `--vh-verify` 当成"本地重跑 Verus 证明"：它只做 SHA-256 摘要比对；Verus 源码与证明在私有仓库中。
- 不要把 vHarness 当成恶意插件/子进程的沙箱：它保证异步控制平面正确性，不限制已放行代码的 OS 行为；OS 隔离仍需单独做。
- 不要为本仓引入"全量形式化"目标：vHarness 成立的前提恰是**核心小且稳定、外围大且快变**，与本仓"不重建 nop-fsm 运行时语义权威、不重建 nop-code 代码索引"的非目标约束同向。
- 不要把 kms 的 `proved` 类别与 Verus 证明混为一谈：kms 的 `proved` 是"相对声明模型的精确推导"，vHarness 的 Verus 证明是"相对抽象状态机 + TCB 的实现精化"，两者范围与假定不同，报告里必须分别标注 scope。

## 7. 证据清单与局限

- 论文：arXiv 2612.20556（HTML 全文 §2/§5/§8/§9）；项目 README、README.zh、SAFETY.md、docs/sedsh/ARCHITECTURE.md、docs/SECURITY_DIFFERENCES.md、docs/UPSTREAM_SYNC.md、docs/UPSTREAM_SYNC.zh.md 在本地克隆中核对。
- 本地实测：`node -e "import('./scripts/sedsh/runtime.mjs')..."` 校验 runtime inventory 与内核摘要通过；未执行 `pnpm install` / `pnpm build` / `pnpm vdsh --vh-verify` / `pnpm test`（依赖与原生模块未安装），亦未复现论文 63 个故障场景与 17,719 个上游测试。
- 因此本报告的结论边界为"论文陈述 + 本地交付物可核验部分"，凡性能与故障拦截数字均引自论文，未在本机独立复测。
