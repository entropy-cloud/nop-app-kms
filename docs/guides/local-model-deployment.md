# 本地模型部署（本机 Mac Studio）

本项目（`nop-app-kms`）依赖若干**本机常驻的本地模型服务**。本文档说明：
Hugging Face 直连被阻断后如何走镜像下载、每个模型装在哪、监听哪个端口、如何安装部署与验证。

> **路径约定**：文档内不写机器绝对路径，统一用 `${VAR}` 占位；实际值放在仓库外
> `.env`（已 gitignore，模板 `.env.example`）或环境变量里，按机器挂载点不同而不同：
> `${LLM_SERVERS_ROOT}`（脚本/日志/token 根）、`${MODELS_ROOT}`（GGUF 等权重）、
> `${OMLX_MODELS_ROOT}`（omlx 模型目录）、`${KMS_SHARED_ROOT}`（MinerU 共享区）、
> `${DATA_ROOT}`（`${DATA_ROOT}/ai`、`${DATA_ROOT}/tools` 等机器级工具）。
> 具体路径清单的唯一权威见 `docs/context/public-tool-locations.md`。

> 脚本副本：真正被 cron/手工启停的脚本在 `${LLM_SERVERS_ROOT}/bin/`（机器级目录，
> 不在 git 内）。机器级服务的完整背景（内存/吞吐/缓存实测）见 `${LLM_SERVERS_ROOT}/README.md`。

> **选型与性能口径**（哪个模型干什么活、各档实测数字、任务-模型匹配边界）见
> `docs/architecture/llm-config-decision.md`。一句话分工：**StartLux = 判别**
> （预填充主导、output≈0 的分类/门禁，勿跑长生成）；**oMLX Qwen3.8-27B = 生成主力**
> （agent 循环/摘要/理解等生成密集任务一律走 :8091）；**Flash-Next :11234 = 临时高能力
> 通道**（125B MoE，6B 激活，262K 原生上下文，75GB 常驻，适合偶发的长文档/复杂 agent
> 任务）。**Flash-Next 缺省不启动**，仅需要时手动拉起；运行前须先停 oMLX 与 StartLux
> 以释放内存（详见 §4.1）。

## 1. Hugging Face 直连阻断，必须走镜像

实测（2026-10-19）：

| 端点 | 结果 |
|---|---|
| `https://huggingface.co` | **不可达**（HTTP 000，连接被阻断） |
| `https://hf-mirror.com` | 可达（200），完整镜像 Hub API 与文件 |
| `https://github.com` / `raw.githubusercontent.com` | 可达（推理引擎源码从 GitHub 拉，不需要镜像） |

因此所有 Hub 下载必须：

```bash
export HF_ENDPOINT=https://hf-mirror.com   # 镜像端点
export HF_HUB_DISABLE_XET=1                # Xet CAS 后端与镜像不兼容，不关会 401
hf download <repo-id> --local-dir <dir>    # hf = huggingface_hub 的 CLI
```

ModelScope（`modelscope download StartLuxAI/<repo>`）是备选通道，本机未装 SDK。

## 2. 服务清单（模型 / 路径 / 端口）

机器：Mac Studio M4 Max，128 GB 统一内存，macOS + Homebrew `llama.cpp`。

| 服务 | 模型 | 权重路径 | 端口 | 协议 | 消费方（本项目） |
|---|---|---|---|---|---|
| **StartLux 决策层**（v1.1 引擎 `startlux-decide`，**备选 profile，缺省不启动**） | `StartLux-Decision-v1.1-27B-AutoThink`（Q8_0 28.6 GB + mmproj 0.93 GB） | `${MODELS_ROOT}/StartLux-Decision-v1.1-27B-AutoThink-GGUF/`（权重）+ `${MODELS_ROOT}/StartLux-Decision-v1.1-27B-AutoThink/`（tokenizer/config 副仓） | **:8090** | `POST /v1/systemone`（TypeSafe typed decisions） | classifier 切 `adapter: startlux` 时使用（S1 分类 / S6 门禁）；默认不用 |
| **StartLux llama-server**（权重推理，决策层的后端） | 同上 GGUF | 同上 | **:8081** | llama.cpp 原生（`/v1/models`、`/health`、`/props`） | 仅决策层直连，项目不直接调用 |
| **oMLX**（生成主力） | `Jundot--Qwen3.8-27B-oQ4e-mtp`（oQ4e 4-bit，16.6 GB，Apache-2.0） | `${OMLX_MODELS_ROOT}/Jundot--Qwen3.8-27B-oQ4e-mtp/` | **:8091** | OpenAI 兼容 `/v1`（+ Anthropic `/v1/messages`） | `models.arbiter / summarizer / vision / namer`、`tools/knowledge-query`（embedding + deepsearch LLM） |
| **oMLX d3 决策**（DecisionEngine，**按需加载，与 Qwen3.8 同池互斥**） | `vllm-sr--d3`（27B BF16，49 GB，Apache-2.0）与 `vllm-sr--d3-flash`（8.4B BF16，16.8 GB，Apache-2.0） | `${OMLX_MODELS_ROOT}/vllm-sr--d3/`、`${OMLX_MODELS_ROOT}/vllm-sr--d3-flash/` | **:8091** | `POST /v1/systemone`（TypeSafe typed decisions；**无 Box/Track**，schema 只收 noul/choice/score/text；**请求体必须带 `model` 字段**） | **默认判别通道**：`models.classifier` 用 `adapter: systemone` + `model: vllm-sr--d3-flash`（S1 分类 / S6 门禁）；详见 §3.7 与 `docs/design/decision-model-adapter-design.md` |
| **Flash-Next**（临时高能力通道，**缺省不启动**） | `Qwen3.8-Flash-Next-MLX-Serve-iQ-MLX-4.7bpw`（125B MoE / 6B 激活，iQ-MLX 4.7bpw，100 GB 权重 + 30 GB n-gram 表） | `${MODELS_ROOT}/Qwen3.8-Flash-Next-MLX-Serve-iQ-MLX-4.7bpw/` | **:11234** | OpenAI 兼容 `/v1`（+ Anthropic `/v1/messages`） | 偶发长文档/复杂 agent 任务（手动临时启动，非默认链路） |
| MinerU 转换器 | MinerU 4.0.12 / Python 3.14.3 | CLI：`tools/ingest-pipeline/vendor/mineru-venv/bin/mineru（repo 内 venv，`MINERU_CLI` 默认值）`（用 `MINERU_CLI` 传给管线）；公共 home：`${KMS_SHARED_ROOT}/mineru-home`（`MINERU_HOME`）；解析输出：`${KMS_SHARED_ROOT}/mineru-output/` | —（CLI） | `mineru` CLI | `engines.converter`（S2） |

> MinerU 的 doclib/缓存/输出统一放在外置盘公共位置 `${KMS_SHARED_ROOT}/`；`~/.mineru` 只保留原始模型缓存（由 `kms-shared/mineru-home/models` 软链引用）。完整路径清单与启动方式见 `docs/context/public-tool-locations.md`。

### 2.1 直接调用（curl）

```bash
TOKEN=$(cat ${LLM_SERVERS_ROOT}/.llm-token)
```

**oMLX（对话/生成，OpenAI 兼容）**

```bash
curl -s http://127.0.0.1:8091/v1/chat/completions \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "model": "Jundot--Qwen3.8-27B-oQ4e-mtp",
    "messages": [{"role": "user", "content": "reply with exactly: ok"}],
    "temperature": 0, "max_tokens": 32,
    "chat_template_kwargs": {"enable_thinking": false}
  }'
```

`enable_thinking: false` 必须放在 `chat_template_kwargs`（oMLX 按 vLLM 风格识别）；不带时模型
可能把思考文本写进 `message.content`。Claude Code 走 Anthropic 协议，同样带 Bearer：

```bash
curl -s http://127.0.0.1:8091/v1/messages \
  -H "Authorization: Bearer $TOKEN" -H 'anthropic-version: 2023-06-01' \
  -H 'Content-Type: application/json' \
  -d '{"model":"Jundot--Qwen3.8-27B-oQ4e-mtp","max_tokens":32,
       "messages":[{"role":"user","content":"reply with exactly: ok"}]}'
```

**StartLux（类型化决策，必须走 `/v1/systemone`；`/v1/decisions` 同义）**

```bash
curl -s http://127.0.0.1:8090/v1/systemone \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "state": {"ticket": "the status page shows an error after the latest update."},
    "questions": {
      "team":   {"type": "choice", "instructions": "Which team should handle this ticket?",
                 "criteria": {"accounts": "invoices, orders, subscriptions",
                              "logistics": "delivery and fulfillment",
                              "technical": "app, login, account issues"}},
      "urgent": {"type": "noul", "instructions": "Must this be answered today?"}
    }
  }'
```

响应（实测，概率随输入变化）：

```json
{
  "answers": {
    "team":   {"type": "choice", "choice": "technical", "confidence": 0.993,
               "probabilities": {"billing": 0.004, "shipping": 0.0003, "technical": 0.996},
               "none_probability": 0.003},
    "urgent": {"type": "noul", "noul": 0.616}
  },
  "usage": {"input_tokens": 185, "output_tokens": 0},
  "model": "StartLux-Decision-v1.1-27B-AutoThink"
}
```

- 请求可选控制字段：`think_mode`（`auto`|`never`|`always`）、`gate`（0–1）、`think_budget`、
  `mix`（0–1）、`return_details` / `return_thought`；缺省值见带鉴权的 `/health` 的 `defaults`。
- 错误：缺/错 token 401；非法字段或模型拒绝的请求 422；并发超限 429；引擎失败 502。
- `:8081` 是 llama-server 权重后端，只供 `:8090` 调用；直接问它拿不到概率化决策。

**oMLX d3-flash（默认判别通道，`:8091` `/v1/systemone`）**

与 StartLux 同协议，但请求体**必须带 `model`**（oMLX `SystemOneRequest.model` 必填）：

```bash
curl -s http://127.0.0.1:8091/v1/systemone \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "model": "vllm-sr--d3-flash",
    "state": {"ticket": "the status page shows an error after the latest update."},
    "questions": {
      "team":   {"type": "choice", "instructions": "Which team should handle this ticket?",
                 "criteria": {"accounts": "invoices, orders, subscriptions",
                              "logistics": "delivery and fulfillment",
                              "technical": "app, login, account issues"}},
      "urgent": {"type": "noul", "instructions": "Must this be answered today?"}
    }
  }'
```

响应结构与 StartLux 一致（`answers.<q>.{choice|noul, confidence, probabilities}`）。
`d3` 27B 调用方式相同，只把 `model` 换为 `vllm-sr--d3`（与 Qwen3.8 同池互斥）。

非模型但同机常驻（Docker，供其他子系统用，本项目不直接依赖）：Milvus `:19530`、Postgres `:5432`、
Redis `:6379`、Neo4j `:7474`、MinIO `:9000`、sandbox provisioner `:8002`。

可选未常驻：Ollama `:11434`。本地 LLM 通道为 oMLX `:8091`（生成/嵌入主力）与
Flash-Next `:11234`（临时高能力，缺省不启动）。

### 版本与许可证

- **StartLux-Decision 权重是 CC BY-NC 4.0（禁止商用）**；推理代码（`startlux_decision/`、
  `startlux-decide`）是 Apache-2.0。商用需向 StartLux Labs 单独授权。
- v1 与 v1.1 底座同为 `qwen3_5`（Qwen3.5-27B 系）混合 Gated DeltaNet 架构。
- v1.1 分两档：**Instant**（单遍出答案，最快）与 **AutoThink**（首遍置信度低于 gate 0.90
  时才写 ≤4096 tokens 的思考再读一遍，0.25×首读 + 0.75×二读）——**本机部署的是 AutoThink（最强档）**。
- v1.1 的权重/配置/HF 仓库以 2026-10-14 发布为准；v1 仓库保留作为回滚。

## 3. StartLux-Decision 安装部署（v1.1 AutoThink）

### 3.1 下载模型文件（走镜像）

```bash
# 约 30 GB：Q8_0 权重 28.60 GB + mmproj（视觉）0.93 GB + BF16 副仓（几 MB，无 safetensors）
export HF_ENDPOINT=https://hf-mirror.com HF_HUB_DISABLE_XET=1
hf download StartLuxAI/StartLux-Decision-v1.1-27B-AutoThink-GGUF --local-dir ${MODELS_ROOT}/StartLux-Decision-v1.1-27B-AutoThink-GGUF/
hf download StartLuxAI/StartLux-Decision-v1.1-27B-AutoThink --local-dir ${MODELS_ROOT}/StartLux-Decision-v1.1-27B-AutoThink/
```

产物目录：

```
${MODELS_ROOT}/StartLux-Decision-v1.1-27B-AutoThink-GGUF/   # 权重 + mmproj + 仓库 README
    StartLux-Decision-v1.1-27B-AutoThink-Q8_0.gguf
    mmproj-StartLux-Decision-v1.1-27B-AutoThink-F16.gguf
${MODELS_ROOT}/StartLux-Decision-v1.1-27B-AutoThink/        # 决策服务器要读的副仓
    config.json  decision_config.json  tokenizer.json  chat_template.jinja ...
```

> 决策逻辑（option-letter readout、per-type 温度、AutoThink 的 gate/思考循环）**不在权重里**，
> 在推理引擎包里；引擎从 BF16 副仓读 tokenizer 与 `decision_config.json`。直接用 llama.cpp
> 的 chat 接口问这个模型拿不到带概率的决策，必须走 `/v1/systemone`。

### 3.2 安装推理引擎（GitHub 直连可用，不需要镜像）

```bash
git clone https://github.com/StartLuxLabs/StartLux-Decision \
        ${LLM_SERVERS_ROOT}/src/startlux-decide
python3 -m venv ${LLM_SERVERS_ROOT}/startlux-decide-venv
${LLM_SERVERS_ROOT}/startlux-decide-venv/bin/pip install -U pip
${LLM_SERVERS_ROOT}/startlux-decide-venv/bin/pip install \
        -e ${LLM_SERVERS_ROOT}/src/startlux-decide        # 只需 aiohttp + transformers，不需要 torch/vllm
${LLM_SERVERS_ROOT}/startlux-decide-venv/bin/pip install jinja2 pillow
        # ⚠️ pyproject 漏列的两个运行时依赖：缺 jinja2 → 启动即崩（chat template），
        #    缺 pillow → 视觉请求 422 “install Pillow”
```

引擎版本与 CLI：`startlux-decide` 1.1.0（`pyproject.toml` version）。llamacpp 后端只是把
`llama-server` 包在前面，权重推理仍由 llama.cpp 完成。

### 3.3 启停（脚本在机器级目录）

```bash
startlux start|stop|restart|status|logs|test      # = ${LLM_SERVERS_ROOT}/bin/startlux.sh
llmctl                                            # = bin/llmctl.sh，总览（omlx + startlux）
```

`startlux.sh` 当前要点（v1.1）：

| 项 | 值 | 原因 |
|---|---|---|
| llama-server | `-m <Q8_0.gguf> --mmproj <mmproj-F16.gguf> -ngl 99 -c 65536 --parallel 1 --port 8081` | `-c` 是所有 slot 共享；AutoThink 思考需要长上下文，`--parallel 1` 避免每 slot 只剩 1/4 上下文（长输入会触发 Metal 断言崩溃，实测） |
| 视觉参数 | `--image-min-tokens 64 --image-max-tokens 1024` | 与引擎的图片像素边界对齐，否则图片请求后 token 计数校验失败 |
| 决策服务 | `startlux-decide serve --model <BF16 副仓> --backend llamacpp --llamacpp-url http://127.0.0.1:8081 --port 8090 --host 0.0.0.0 --api-keys-file $TOKEN_FILE` | v1.1 的统一入口。非回环绑定必须带 `--api-keys-file`，否则局域网裸奔（见 §5） |
| llama.cpp 版本 | 本机 Homebrew 0.6.0（build 11429）；官方在 b11549 验证 | AutoThink 是 causal，不需要 Instant 的 patch；readout 异常时先 `brew upgrade llama.cpp` |

环境变量：`STARTLUX_RELEASE`（v1.1|v1）、`STARTLUX_VARIANT`、`STARTLUX_PRECISION`（Q8_0|Q4_K_M）、
`STARTLUX_CTX`、`STARTLUX_PARALLEL`（见脚本头注释）。

**精度选型（本机实测 2026-10-19，同 6 题批 ×3 次，AutoThink 开）**：

| | Q8_0（默认，26.6 GiB） | Q4_K_M（15.4 GiB） |
|---|---:|---:|
| 6 题批耗时 | 23.7 s | **18.2 s**（快 ~23%） |
| top 选项 | 一致 | 一致 |
| 概率漂移 | 基准 | severity/urgent 概率轻微漂移 |

结论：**保持 Q8_0** —— 官方口径 Q8_0 与原权重 100% 决策一致、Q4_K_M 掉 1.6–3.8 分；本机 128 GB
内存没有省权重的理由，速度差异不足以抵消标定损失。要临时用 Q4 做对比：
`STARTLUX_PRECISION=Q4_K_M startlux restart`。

### 3.4 验证

```bash
TOKEN=$(cat ${LLM_SERVERS_ROOT}/.llm-token)
startlux status          # 两个端口都 ready
curl -s -H "Authorization: Bearer $TOKEN" localhost:8090/health   # 应含 "images": true（mmproj 已加载）
startlux test            # 文本 typed decision smoke（choice + noul）
startlux test-image      # 视觉 smoke（Pillow 生成红图 → noul(red) ≈ 0.99）
```

开了 `--api-keys-file` 后，匿名 `/health` 只返回 `status/model/kind`（不含引擎与图片信息）；
必须带 Bearer 才返回 `images`、`engine`、`defaults`。

本项目的离线测试与 live smoke：

```bash
cd tools/ingest-pipeline && pnpm test                          # offline（fake fetch，不打网络）
node cli.mjs --input <some.pdf> --output /tmp/out --until S1   # live（需 :8090）
```

### 3.5 视觉（图像）判定

- 模型本体（v1.1 全系）都带 vision tower，`state + questions + images` 可以
  把图片作为证据一起判定，最多 8 张/请求。
- **GGUF 部署必须由 llama-server 加载 mmproj 文件**（`--mmproj mmproj-*-F16.gguf`）：
  不带 mmproj 时带 `images` 的请求返回 422。
- 升级到 v1.1 + mmproj 后，带 Bearer 请求 `:8090/health` 返回的 `images`（及 `engine.images`）
  为 true，视觉通路才真正可用；匿名请求看不到该字段（见 §3.4）。
- 本项目当前把 `models.vision` 角色 `inherit:summarizer`（走 oMLX `:8091`）；StartLux 视觉
  通路是新增能力，尚未接入 pipeline。

### 3.6 回滚

旧版文件与目录**不删除**。回滚 = 恢复 `startlux.sh` 的上一版备份
（`${LLM_SERVERS_ROOT}/bin/startlux.sh.bak-*`）再 `startlux restart`。

### 3.7 d3 决策模型（oMLX :8091 `/v1/systemone`，DecisionEngine）

Decision 3.0（vllm-sr）决策模型与 StartLux 同协议（`/v1/systemone`，typed decisions）但
**由 oMLX 内置 DecisionEngine 原生服务**，无需启动第二个引擎栈。2026-12-15 已下载：

| 模型 | 底座 / 体积 | 运行时内存 | 证据与说明 |
| --- | --- | --- | --- |
| `vllm-sr--d3`（27B） | Qwen3.8-27B BF16，49 GB（`${OMLX_MODELS_ROOT}/vllm-sr--d3/`） | 实测 **50.7 GB**（峰值 81.1 GB） | 格式 `d3-code-readout-v1`（`decision_config.json` + `readout.safetensors`）；与 Qwen3.8 同池，**同时加载会撞内存**（50.7+16.6 > 余量），按需换载 |
| `vllm-sr--d3-flash`（8.4B） | Qwen3.5-9B BF16，16.8 GB（`${OMLX_MODELS_ROOT}/vllm-sr--d3-flash/`） | ~17 GB | 可与 Qwen3.8 常驻共存 |

- **权重下载**（走镜像我，2026-12-15 实测 49 GB / 16.8 GB 全部可下）：
  `HF_ENDPOINT=https://hf-mirror.com HF_HUB_DISABLE_XET=1 hf download vllm-sr/d3 --local-dir ${OMLX_MODELS_ROOT}/vllm-sr--d3/`（`vllm-sr/d3-flash` 同理）。
- **加载**：omlx 启动后如有 `/admin/api/reload`（admin 路由）需 `POST /admin/api/reload -H "Authorization: Bearer $TOKEN"` 重扫模型目录，随后 `/v1/models` 可见 `vllm-sr--d3`；首次请求按需加载。
- **调用**：`curl -s http://127.0.0.1:8091/v1/systemone -H "Authorization: Bearer $TOKEN" -d '{"model":"vllm-sr--d3-flash","state":"...","questions":{"q":{"type":"noul","instructions":"..."}}}'`（choice 用 `criteria: {key: 描述}`，score 用 `criteria: [levels...]`）。
- **精度对比**（2026-12-15，同一 23 题集，noul/choice/score）：d3 27B、d3-flash、StartLux
  **三者完全打平**（noul 10/10、choice 7/8、score 5/5）；时延 d3 **0.60 s/题**、d3-flash **0.28 s/题**、
  StartLux 中位 0.59 s 但 2 题触发 AutoThink 思考 244/303 s；官方 Jev Decision Index 差距
  （66.3 vs 55.8）在难推理/多跳题上。**d3-flash 是性价比档**，d3 27B 留给难推理（与 Qwen3.8 互斥）。
- **Box/Track 不可用（本机）**：omlx `/v1/systemone` schema 只收 `noul|choice|score|text`，
  box 请求直接 400（"Input should be 'noul', 'choice', 'score' or 'text'"）；且 d3-flash/mini
  本身不声明 Box（仅 27B 有）。要用 Box 需官方 vllm-sr/d3q 运行时。
- **量化版本（没有 Q4/Q8）**：d3 家族无 GGUF；官方量化只覆盖 27B：`d3-ultra-INT4`（17.6 GB，
  非对称 int4，mlx-vlm 只支持对称 pack-quantized → **omlx 直接加载会解错**）、`d3-ultra-FP8`
  （31.9 GB，FP8 需 FP8 矩阵单元，Apple Silicon 无 → 反量化回 BF16 不省内存）。本机省内存
  选 **d3-flash**（原生 BF16）。



## 4. oMLX（:8091，生成/嵌入主力）

安装、内核重建、前缀缓存、实测吞吐等全部维护在机器级目录
`${LLM_SERVERS_ROOT}/README.md`，本文不复制。项目侧只需知道：

- 端点 `http://127.0.0.1:8091/v1`（OpenAI 兼容），模型 ID `Jundot--Qwen3.8-27B-oQ4e-mtp`；
  **所有 `/v1/*` 请求必须带 `Authorization: Bearer <token>`**（token 见 §5，`/health` 除外）；
  对话与 Anthropic 协议的 curl 示例见 §2.1；
- `ingest-pipeline` 的 `arbiter/summarizer/vision/namer` 与 `knowledge-query` 的
  embedding（`OMLX_URL`）都指向它（各包 `config.default.yaml` 里 `${OMLX_URL:-http://127.0.0.1:8091}`），
  客户端会按 §5.1 的顺序自动取 token；
- 启停：`omlx start|stop|restart|status|logs`（同目录脚本）。

## 4.1 Flash-Next（:11234，临时高能力通道，缺省不启动）

**默认不运行**；oMLX（:8091）始终是生成/嵌入主力。仅在偶发的长文档、复杂 agent
任务需要更强能力时手动临时启动，用完即停。由 `${DATA_ROOT}/ai/flash-next-start.sh`
管理（独立于 `llmctl`，因 75 GB 常驻无法与前两者共驻）。

- 引擎：mlx-serve 26.11.3（原生 arm64 二进制 `${DATA_ROOT}/tools/mlx-serve/mlx-serve`），
  OpenAI 兼容 `/v1` + Anthropic `/v1/messages`，浏览器 `:11234` 有 Web 控制台。
- 权重：`${MODELS_ROOT}/Qwen3.8-Flash-Next-MLX-Serve-iQ-MLX-4.7bpw/`（100 GB；
  其中 `ngram_table.bin` 30 GB 走 mmap 不占常驻内存）。模型 ID 用 `/v1/models` 列出的完整名。
- 临时启停完整流程（**先停主力腾内存 → 用 → 停 → 恢复主力**）：

```bash
omlx.sh stop && startlux stop                            # 1. 先停 oMLX + StartLux 释放内存
nohup ${DATA_ROOT}/ai/flash-next-start.sh \
  > ${DATA_ROOT}/ai/flash-next-server.log 2>&1 < /dev/null &   # 2. 后台启动 Flash-Next
# ... 按需使用 :11234 ...
kill $(pgrep -f "mlx-serve --model ${MODELS_ROOT}/Qwen3.8-Flash")   # 3. 用完停止
startlux start && omlx.sh start                          # 4. 恢复主力服务
```

- 加载约 40–50 秒（首次编译内核更久）；启动脚本已带 `--ctx-size 262144` 和
  `--prefix-cache-disk 20GB`（SSD 前缀缓存，重启后复用，缓存落在 `~/.mlx-serve/kv-cache`）。
- 验证（**回环无鉴权**，与 :8091/:8090 不同）：

```bash
curl -s http://127.0.0.1:11234/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"Qwen3.8-Flash-Next-MLX-Serve-iQ-MLX-4.7bpw",
       "messages":[{"role":"user","content":"用一句话介绍你自己"}],
       "max_tokens":64,"temperature":0.7}'
```

- 实测（M4 Max 128 GB）：解码 ~25–54 tok/s（随 prompt 长度/样本波动）；
  8.4K token 长 prompt 冷预填充 ~30 s（约 280 tok/s），命中前缀缓存后 ~0.14 s（约 200×）。
- **100K 上下文实测对比（同 prompt 同机，2026-11-23）**：98,729 tokens 冷预填充，
  Flash-Next **175.5 s（562 tok/s）** vs oMLX 27B **478 s（189 tok/s）**——
  **Flash-Next 快 2.7×**，因 QSA 稀疏注意力在长上下文下开销近恒定；
  解码则相反（oMLX ~32 tok/s 略快于 Flash-Next ~25 tok/s）。
  结论：**prompt 超过 ~30K tokens 时，Flash-Next 的预填充优势可抵消切换开销**，值得临时切换。
- 前缀缓存收益要求前缀逐字不变（改开头即失效）。
- 显存口径：常驻 ~75 GB + KV cache；**无法与 oMLX（~17 GB）+ StartLux（~29 GB）共驻**，
  必须按上面的流程先停主力再启动，用完恢复。

## 5. 局域网访问与 token 鉴权

oMLX（:8091）与 StartLux 决策（:8090）的脚本**默认绑 `0.0.0.0` 并启用 token 鉴权**，
供局域网内其他机器调用（可用 `OMLX_BIND_HOST=127.0.0.1` / `STARTLUX_BIND_HOST=127.0.0.1`
改为只回本机）。本机局域网 IP 为 `192.168.31.253`（`en1`；脚本状态行里若显示
`192.168.31.216` 是旧值，以 `ipconfig getifaddr en1` 为准）。`llama-server`（:8081，权重后端）
永远只绑 `127.0.0.1`，不对外。

- **Token 文件**：`${LLM_SERVERS_ROOT}/.llm-token`（mode 600，单行）——当前值即局域网调用的
  Bearer token，不在此文档记录明文。同一 token 既是 oMLX 的 `OMLX_API_KEY`，也作为
  StartLux 的 `--api-keys-file`。局域网客户端把 `127.0.0.1` 换成 `192.168.31.253` 即可。
- **oMLX 规则**：非回环绑定**强制**要求 API key，否则拒绝启动。
  设了 key 之后**回环请求也必须带 key**（无回环豁免）；`/health` 无鉴权可用。
- **StartLux 规则**：`--api-keys-file` 生效后，除 `/health` 外所有路由都要
  `Authorization: Bearer <key>`，否则 401。

### 5.1 本机客户端如何取 token

解析顺序（`tools/ingest-pipeline/src/core/http.mjs` 与 `tools/knowledge-query/src/config.ts` 一致）：

1. 配置里的 `api-key` 字段（非空）；
2. 环境变量 `NOP_LLM_TOKEN` / `OMLX_API_KEY` / `STARTLUX_API_KEY`（kqs 另认 `DS_LLM_API_KEY`）；
3. token 文件**仅当 endpoint 是本机**（loopback / 私网 IP / `.local`）才回退读取——远端
   endpoint 绝不携带本机 token。

token 文件路径可用 `NOP_LLM_TOKEN_FILE` 覆盖（默认 `${LLM_SERVERS_ROOT}/.llm-token`）；
指向不存在或不可读的路径等价于关闭文件回退（测试用它隔离本机 token）。

已接入：`ingest-pipeline` 的 openai-compat、startlux 与 systemone provider（`systemone`
为 oMLX 决策端点注入 `model` 字段）、`knowledge-query` 的 embedding 与 deepsearch LLM。

### 5.2 验证

```bash
TOKEN=$(cat ${LLM_SERVERS_ROOT}/.llm-token)   # 本机/局域网共用，勿在文档或配置里写明文
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8091/v1/models              # 401（无 key）
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $TOKEN" \
  http://192.168.31.253:8091/v1/models                                                # 200（局域网 + key）
curl -s http://192.168.31.253:8091/health                                             # 200（无鉴权）
# 默认判别（d3-flash）：局域网 typed decision，请求体见 §2.1（带 model 字段）
curl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  http://192.168.31.253:8091/v1/systemone \
  -d '{"model":"vllm-sr--d3-flash","state":"x","questions":{"q":{"type":"noul","instructions":"ok?"}}}'
# 备选 StartLux（仅在 startlux 启动后）：局域网 401（无 key），带 key 返回 typed answers
curl -s -o /dev/null -w '%{http_code}\n' http://192.168.31.253:8090/v1/systemone      # 401
```

> knowledge-query 服务（:8120）有独立的 `auth-token`，写在运行时生成的临时 config
  （`_tmp` 目录下，不入 git；由 knowledge-query 包内 `tools/knowledge-query/scripts/kqs-ctl.mjs`
  写入），与本 token 无关。

## 6. 故障排查

| 症状 | 处置 |
|---|---|
| `hf download` 报连接失败 / 超时 | 确认 `HF_ENDPOINT=https://hf-mirror.com` |
| 镜像下载 401 | `HF_HUB_DISABLE_XET=1`（Xet CAS 与镜像不兼容） |
| `/v1/systemone` 带 images 返回 422 | llama-server 未加 `--mmproj`，或决策服务连的不是带 mmproj 的实例 |
| 图片请求 token 计数校验报错 | `--image-min-tokens 64 --image-max-tokens 1024` 未加，或图片过大 |
| 决策延迟异常变大 | AutoThink 对低置信问题会思考（≤4096 tokens）；请求可带 `think_mode: never` 关闭 |
| llama-server 启动即崩 / Metal 断言 | `--parallel` 过大瓜分上下文；长输入用 `STARTLUX_PARALLEL=1`、`STARTLUX_CTX=65536` |
| oMLX 解码掉到 ~8 tok/s | 与 StartLux 同跑抢内存；跑长上下文时 `startlux stop` |
| readout 概率异常 | llama.cpp 版本过旧（官方验证 b11549）→ `brew upgrade llama.cpp` 后重启 |
| 局域网调用 oMLX/StartLux 返回 401 | 未带 `Authorization: Bearer <token>`，或 token 与 `.llm-token` 不一致（见 §5） |
| oMLX 拒绝启动并提示 network_auth_error | 非回环绑定但 token 文件缺失/为空 → 检查 `${LLM_SERVERS_ROOT}/.llm-token`（600，单行） |
| 本机脚本/pipeline 突然对 oMLX 401 | oMLX 设了 API key 后回环请求也必须带 key；确认客户端已更新到含 token 解析逻辑的版本 |

## 7. 变更纪律

- 升级/切换模型后：更新本文档 §2 清单与 §3 参数表，
  `tools/ingest-pipeline/config.default.yaml` 的 `models.classifier.model` 名同步改，
  跑 `startlux test` + pipeline 离线测试，记日志 `docs/logs/YYYY/MM-DD.md`。
