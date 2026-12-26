<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{{LABEL}}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>{{REPO_ROOT}}/packages/kms-ingest/deploy/run-pdf-pipeline.sh</string>
  </array>
  <key>WorkingDirectory</key>
  <string>{{REPO_ROOT}}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PDF_PIPELINE_ENV_FILE</key>
    <string>{{ENV_FILE}}</string>
    <key>PDF_PIPELINE_NODE</key>
    <string>{{NODE}}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>{{LOG_DIR}}/pdf-pipeline.out.log</string>
  <key>StandardErrorPath</key>
  <string>{{LOG_DIR}}/pdf-pipeline.err.log</string>
</dict>
</plist>
