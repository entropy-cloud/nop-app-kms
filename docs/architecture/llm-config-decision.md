# 本地 LLM 配置决策——ingest 流水线的判别/仲裁栈

> 依据：本机同硬件实测基准（Mac Studio M4 Max / 128GB，下称"性能文档"，
> 机器级目录 `${LLM_SERVERS_ROOT}/README.md` 汇总）× 本项目 ingest 流水线实测
> （批量分类运行记录）。路径占位见 `docs/references/local-model-deployment.md` 顶部"路径约定"。
> 服务管理统一走 `${LLM_SERVERS_ROOT}/bin/`（llmctl.sh / startlux.sh / omlx.sh），
> **禁止手工 nohup 起服务**（手工启动与该基建并存，是决策服务午夜崩溃的共因之一）。

## 结论（最佳配置组合）

| 角色 | 模型 + 运行时 | 配置 | 理由（实测数据） |
|------|--------------|------|-----------------|
| **判别主模型**（S1 分类、S6 裁定复核） | `vllm-sr--d3-flash`（8.4B BF16）/ oMLX `:8091` 原生 DecisionEngine，`/v1/systemone` | classifier 默认 `adapter: systemone`、`model: vllm-sr--d3-flash`（见 `config.default.yaml`） | 与 StartLux 同 23 题集实测打平（noul 10/10、choice 7/8、score 5/5），时延 0.28 s/题；可与 Qwen3.8 共驻；Apache-2.0 权重。按需加载/空闲 TTL 卸载 |
| **备选判别**（operator `--config` 覆盖） | StartLux-Decision-v1.1-**27B** Q8_0 / llama.cpp build 11429 Metal | **`STARTLUX_PARALLEL=1`、`STARTLUX_CTX=65536`**，经 `startlux.sh start`；classifier 改 `adapter: startlux`、endpoint `${STARTLUX_URL:-…:8090}` | 概率校准同样可阈值化（27B 置信跨度 0.05–0.97）；延迟=输入长度线性（240 tok/s 等效预填充），典型请求 ~300 tok → ~1.3s/判断。权重 CC BY-NC 4.0（禁商用） |
| **仲裁 + 编码/理解**（S1 低置信复核、内容理解/摘要） | Qwen3.8-27B **oQ4e-mtp** / oMLX 0.7.1（**非 LM Studio**） | `omlx.sh start`，MTP k=3 + ANE prefill + SSD KV 缓存 | 短上下文 74.4 tok/s（LM Studio 同模型 3.6×）；仲裁调用短（<1K tok），与 StartLux 共驻可接受 |
| **否决**：0.8B 判别 | — | — | 性能文档 20 例实测：准确率同 27B 但概率全部挤在 0.29–0.63，无法做阈值路由；冒烟亦复现（0.8B 以 0.48 置信选错） |
| **否决**：LM Studio 常驻 | — | — | MLX 引擎无法启用 MTP，且第三套栈常驻正是资源争抢源；临时高能力任务由 Flash-Next :11234 承担（缺省不启动，需先停主力） |

## 关键配置依据

1. **`PARALLEL=1` 覆盖默认值 4**：性能文档实测 `parallel=4` 把 16K 上下文瓜分成每 slot
   4096，5.3K 输入触发 Metal 命令缓冲断言崩溃。S1 请求 ~300 tok 安全，但
   **S6-verdict 的 state 携带多轮差距摘要，会超 4K**——必须 parallel=1。吞吐损失仅 24%
   （0.91 vs 1.13 req/s），而批量作业的瓶颈是 PDF 文本抽取（~4–5s/文档，CPU），
   模型侧 24% 完全被掩盖。
2. **共驻策略**：llama-server（~29GB）+ omlx（~17.5GB）两栈共驻对本项目工作负载安全
   （仲裁调用短）；但**任何 Qwen 128K 长上下文任务启动前必须 `startlux.sh stop`**
   （实测共驻把 Qwen 解码从 30–34 打到 8.4 tok/s）。
3. **抽取/理解类任务不在 StartLux 上做**：StartLux 是"预填充+单次读出"（output=0），
   无生成能力；理解/生成走 Qwen3.8 或 agent API 模型。
4. **Q4_K_M（16.55GB）留作后续实测项**：96.5% 同决策、省 12GB——仅当需要三栈共驻或
   内存吃紧时再验证其概率校准是否保持（性能文档 Open Question）。
5. **许可边界**：StartLux 权重 CC BY-NC 4.0（**禁商用**，推理代码 Apache-2.0）——
   内部知识库处理可用；若产物商用，改用 Apache-2.0 的 Qwen3.8-27B 自行微调判别头。
6. **d3（Decision 3.0，vLLM Semantic Router）备选决策通道**（2026-12-15 实测，Apache-2.0 权重）：
   oMLX :8091 `/v1/systemone` 原生 DecisionEngine，按需加载/卸载，与 Qwen 同池。
   `vllm-sr--d3`（27B，49 GB，运行时 50.7 GB——**与 Qwen3.8 互斥**）与 `vllm-sr--d3-flash`
   （8.4B，16.8 GB，可与 Qwen 共驻）。同一 23 题集实测：**d3、d3-flash、StartLux 完全打平**
   （noul 10/10、choice 7/8、score 5/5）；时延 d3 0.60 s/题、d3-flash **0.28 s/题**（StartLux
   中位 0.59 s 但 AutoThink 两题 244/303 s）。d3 无 AutoThink 式思考循环、时延平坦；**无 Box**
   （omlx schema 不收 box）。**S1/S6 判别已迁到 d3-flash**（classifier 默认 `systemone`
   adapter + `:8091`）；StartLux 作为备选通过 operator `--config` 覆盖保留。
   adapter 契约与双 profile 见 `docs/design/decision-model-adapter-design.md`。

## 本项目流水线的服务接线

- 判别（默认）：`http://127.0.0.1:8091/v1/systemone`，`model: vllm-sr--d3-flash`；
  仲裁/生成/嵌入同为 oMLX `:8091`（OpenAI 兼容 `/v1`）。
- 判别（备选 StartLux）：`http://127.0.0.1:8090/v1/systemone`，需 classifier 切
  `adapter: startlux` 并先 `startlux.sh start`。
- 启动：默认仅需 `omlx.sh start`；StartLux 仅在切备选 profile 时启动。
- 批量作业前置检查：`llmctl.sh status` + `curl -H "Authorization: Bearer <token>" http://127.0.0.1:8091/v1/models`
  （备选 StartLux 时再加 `startlux.sh test`）。
- 健康自愈：ingest 编排器（LangGraph / sequential fallback）的判别调用失败按
  "阶段 failed + 图终止"处理（不静默回退），重跑前先 `llmctl.sh status` 排障。
- 部署/端口/token/故障排查的操作权威：`docs/references/local-model-deployment.md`。
