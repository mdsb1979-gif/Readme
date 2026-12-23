#!/bin/bash
# 設定 Ollama 讓「會議逐字稿」擴充功能可以使用，並下載適合這台 Mac 的模型。
# 用法：bash setup-ollama.sh [模型]   例如 bash setup-ollama.sh qwen3:14b
set -euo pipefail

ORIGINS="chrome-extension://*"
CONTEXT=16384
PLIST="${HOME}/Library/LaunchAgents/com.meeting-transcriber.ollama-env.plist"

if ! command -v ollama >/dev/null 2>&1; then
  echo "❌ 找不到 Ollama。請先從 https://ollama.com/download 下載安裝並開啟一次（見 INSTALL-mac.md 步驟 4）。"; exit 1
fi

# 1) 允許擴充功能呼叫 Ollama、加大 context。launchctl setenv 只在這次開機有效，
#    所以另外放一個登入時自動執行的 LaunchAgent。
launchctl setenv OLLAMA_ORIGINS "${ORIGINS}"
launchctl setenv OLLAMA_CONTEXT_LENGTH "${CONTEXT}"
mkdir -p "${HOME}/Library/LaunchAgents"
cat > "${PLIST}" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.meeting-transcriber.ollama-env</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string><string>-c</string>
    <string>launchctl setenv OLLAMA_ORIGINS '${ORIGINS}'; launchctl setenv OLLAMA_CONTEXT_LENGTH ${CONTEXT}</string>
  </array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
PLISTEOF
launchctl unload "${PLIST}" 2>/dev/null || true
launchctl load "${PLIST}"
echo "✅ 已設定 OLLAMA_ORIGINS 與 OLLAMA_CONTEXT_LENGTH=${CONTEXT}（重新開機後也有效）"

# 2) 重新啟動 Ollama 讓設定生效。
osascript -e 'quit app "Ollama"' 2>/dev/null || true
pkill -x ollama 2>/dev/null || true
sleep 2
open -a Ollama
echo "▶ 等待 Ollama 啟動…"
for _ in $(seq 1 30); do curl -s http://localhost:11434/api/version >/dev/null && break; sleep 1; done

# 3) 依記憶體大小選模型（可用參數覆寫）。
MEM_GB=$(( $(sysctl -n hw.memsize) / 1024 / 1024 / 1024 ))
if [[ $# -ge 1 ]]; then MODEL="$1"
elif (( MEM_GB >= 24 )); then MODEL="qwen3:14b"
elif (( MEM_GB >= 16 )); then MODEL="gemma3:12b"
else MODEL="gemma3:4b"
fi
echo "▶ 這台 Mac 有 ${MEM_GB} GB 記憶體，下載模型 ${MODEL}（只需第一次，可能要幾分鐘）…"
ollama pull "${MODEL}"

# 4) 確認擴充功能的來源會被接受（沒設定好時 Ollama 會回 403）。
CODE=$(curl -s -o /dev/null -w "%{http_code}" -H "Origin: chrome-extension://test" http://localhost:11434/v1/models)
if [[ "${CODE}" == "200" ]]; then
  echo "✅ Ollama 設定完成。到擴充功能設定選「本機 LLM」→「Ollama」→ 模型選 ${MODEL}"
else
  echo "⚠️ Ollama 仍拒絕擴充功能（HTTP ${CODE}）。請從選單列完全結束 Ollama 再重新打開，然後再執行一次這個腳本。"
fi
