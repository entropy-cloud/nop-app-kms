# knowledge-query 独立部署 Runbook（裸机口径，WI-O1）

> 设计：[`docs/architecture/knowledge-query-deployment-design.md`](../../../docs/architecture/knowledge-query-deployment-design.md) §4。
> Docker deferred（决策 #6）。目标形态：单进程 `node server.ts serve`，索引只读。

## 0. 前置

| 项           | 要求                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| Node         | ≥ 25（原生 type-stripping）                                                                                     |
| pnpm         | ≥ 9（仅安装依赖用）                                                                                             |
| 索引工件     | `index-data/kb.sqlite`（+ `vectors.kqvpack` 如启用向量通道）——由仓库内 `node index.ts` 预构建，部署步骤不含重建 |
| LLM/嵌入端点 | 本机 oMLX（或任何 openai-compat 端点，host 必须是 IP 字面量：`allow-remote-endpoint: false`）                   |

## 1. 构建 bundle（仓库侧）

```bash
cd tools/knowledge-query
node scripts/build-bundle.mjs            # -> dist/kqs-bundle-<ts>/
node scripts/verify-bundle.mjs --bundle dist/kqs-bundle-<ts>
```

## 2. 主机侧部署

```bash
scp -r dist/kqs-bundle-<ts> host:/srv/kqs && ssh host
cd /srv/kqs
node scripts/verify-bundle.mjs --bundle .        # 传输完整性（sha256 对账 MANIFEST.json）
pnpm install --prod --ignore-scripts
mkdir -p index-data logs extracted
# 放置索引工件：cp <from-repo>/index-data/kb.sqlite index-data/
# 放置领域工件：cp <from-repo>/extracted/domain/*.yaml extracted/domain/
cp deploy/config.example.yaml config.yaml && $EDITOR config.yaml   # 填 DS_LLM_MODEL 等
KQS_LOG_DIR=/srv/kqs/logs DS_LLM_MODEL=<model> node server.ts serve --config config.yaml
```

日志：`KQS_LOG_DIR`（或 config `server.log-dir`）开启按天轮转
`logs/server.log-YYYY-MM-DD`（UTC 天），stderr 始终镜像全部行（launchd/systemd 可再采集）。

## 3. 健康语义（就绪判据）

| 读数                         | 含义                       | 部署口径                                    |
| ---------------------------- | -------------------------- | ------------------------------------------- |
| `/health` `ok:true`          | 进程在服务                 | 存活                                        |
| `index.present:true`         | 索引已打开可检索           | **就绪 = `ok && index.present`**            |
| `embedding.active:false`     | 向量通道降级（FTS5-only）  | 降级事实，非故障；`degrade reason` 在同对象 |
| `deepsearch.available:false` | LLM 探测失败，深检索面 404 | 功能性缺失，search/domain 不受影响          |

```bash
curl -s http://127.0.0.1:8120/health | jq -e '.ok and .index.present'   # readiness gate
```

## 4. 优雅停机

`SIGTERM`/`SIGINT` → 停止接单 → 在飞请求排空（上限 10s，`server.closeIdleConnections` 清
空闲 keep-alive）→ 关闭句柄 → exit 0。systemd `KillSignal=SIGTERM`（默认）即语义正确；
第二次信号立即退出。

## 5. 进程管理样例

### launchd（macOS）`~/Library/LaunchAgents/io.zcode.kqs.plist`

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>io.zcode.kqs</string>
  <key>ProgramArguments</key><array>
    <string>/opt/homebrew/bin/node</string>
    <string>/srv/kqs/server.ts</string>
    <string>serve</string>
    <string>--config</string><string>/srv/kqs/config.yaml</string>
  </array>
  <key>WorkingDirectory</key><string>/srv/kqs</string>
  <key>EnvironmentVariables</key><dict>
    <key>KQS_LOG_DIR</key><string>/srv/kqs/logs</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/srv/kqs/logs/launchd-stdout.log</string>
  <key>StandardErrorPath</key><string>/srv/kqs/logs/launchd-stderr.log</string>
</dict></plist>
```

`launchctl load ~/Library/LaunchAgents/io.zcode.kqs.plist`；
`launchctl kickstart -k gui/$UID/io.zcode.kqs`（重启）。

### systemd（Linux）`/etc/systemd/system/kqs.service`

```ini
[Unit]
Description=knowledge-query retrieval service
After=network.target

[Service]
Type=simple
WorkingDirectory=/srv/kqs
ExecStart=/usr/bin/node /srv/kqs/server.ts serve --config /srv/kqs/config.yaml
Environment=KQS_LOG_DIR=/srv/kqs/logs
Environment=DS_LLM_MODEL=your-model-id
Restart=on-failure
RestartSec=5
# SIGTERM -> graceful drain (runbook §4); hard kill after that is systemd's job
KillSignal=SIGTERM
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
```

`systemctl daemon-reload && systemctl enable --now kqs`。

## 6. 演练记录（完成条件：干净目录两次可复现）

### 演练一（2026-10-18）

- [x] bundle → verify（93 文件 sha256 对账）→ 干净目录（空 node_modules）`pnpm install --prod`（12.1s）
- [x] `/health` ready（`ok && index.present`，glossary 725 loaded，deepsearch available）
- [x] 场景 smoke 10 条全绿（9 域 + 1 诚实探针；smoke 集 = 上方 --ids 清单）
- 结果：**PASS** — `test-results/scenarios-all-20261018-022458.json`（10/10）

### 演练二（2026-10-18）

- [x] 全新干净目录重跑全步骤（build → verify → install → artifacts → serve）
- [x] `/health` ready（同上全绿读数）
- [x] 场景 smoke 10 条全绿
- 结果：**PASS（可复现）** — `test-results/scenarios-all-20261018-022645.json`（10/10）
