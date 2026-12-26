[Unit]
Description=PDF pipeline service (asynchronous PDF ingestion over REST)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User={{USER}}
WorkingDirectory={{REPO_ROOT}}
EnvironmentFile={{ENV_FILE}}
ExecStart={{NODE}} {{REPO_ROOT}}/packages/kms-ingest/server.mjs serve
Restart=on-failure
RestartSec=5
TimeoutStopSec=60
KillSignal=SIGTERM
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
