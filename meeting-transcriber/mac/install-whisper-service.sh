#!/bin/bash
# 把語音辨識伺服器（whisper.cpp）裝成 Mac 的背景服務：
# 登入後自動啟動、當掉自動重開，不需要開著終端機視窗。
# 安裝：bash install-whisper-service.sh [模型]     例如 large-v3-turbo
# 移除：bash install-whisper-service.sh --uninstall
set -euo pipefail

LABEL="com.meeting-transcriber.whisper"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG="${HOME}/Library/Logs/meeting-transcriber-whisper.log"
PORT=8178
HERE="$(cd "$(dirname "$0")" && pwd)"

stop_service() {
  launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
}

if [[ "${1:-}" == "--uninstall" ]]; then
  stop_service
  rm -f "${PLIST}"
  echo "✅ 已移除背景服務。之後要用語音辨識，請手動執行 start-whisper.sh。"
  exit 0
fi

MODEL="${1:-large-v3-turbo}"

# 1. 準備好 whisper-server 與模型（沿用 start-whisper.sh 的安裝與下載）
TMP="$(mktemp)"
WHISPER_PREPARE_ONLY="${TMP}" bash "${HERE}/start-whisper.sh" "${MODEL}"
SERVER="$(sed -n 1p "${TMP}")"
FILE="$(sed -n 2p "${TMP}")"
rm -f "${TMP}"

# 2. 先停掉舊的背景服務；如果還有手動開的伺服器佔著埠號，請使用者先關掉
stop_service
sleep 1
if lsof -nP -iTCP:${PORT} -sTCP:LISTEN >/dev/null 2>&1; then
  echo "❌ 埠號 ${PORT} 已被另一個程式使用（可能是手動開的 start-whisper.sh 視窗）。"
  echo "   請在那個視窗按 Control + C 關掉，再執行一次這個腳本。"
  exit 1
fi

# 3. 寫入 LaunchAgent：登入時啟動（RunAtLoad），結束了就重開（KeepAlive）
# whisper-server writes ffmpeg temp files in its working directory; launchd's default is "/" (read-only).
WORKDIR="${HOME}/Library/Application Support/meeting-transcriber/tmp"
mkdir -p "$(dirname "${PLIST}")" "$(dirname "${LOG}")" "${WORKDIR}"
cat > "${PLIST}" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${SERVER}</string>
    <string>-m</string><string>${FILE}</string>
    <string>-l</string><string>en</string>
    <string>--host</string><string>127.0.0.1</string>
    <string>--port</string><string>${PORT}</string>
    <string>--inference-path</string><string>/v1/audio/transcriptions</string>
    <string>--convert</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>WorkingDirectory</key><string>${WORKDIR}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${LOG}</string>
  <key>StandardErrorPath</key><string>${LOG}</string>
</dict>
</plist>
PLIST
plutil -lint "${PLIST}" >/dev/null

launchctl bootstrap "gui/$(id -u)" "${PLIST}"

# 4. 等它開始接收請求（第一次載入模型可能要一點時間）
echo "▶ 啟動中，等待伺服器就緒…"
for i in $(seq 1 60); do
  if lsof -nP -iTCP:${PORT} -sTCP:LISTEN >/dev/null 2>&1; then
    echo
    echo "✅ 已安裝背景服務：語音辨識伺服器在 http://localhost:${PORT}/v1 （模型：${MODEL}）"
    echo "   現在可以關掉這個終端機視窗；之後每次登入 Mac 都會自動啟動，當掉也會自動重開。"
    echo "   紀錄檔：${LOG}"
    echo "   移除：bash \"${HERE}/install-whisper-service.sh\" --uninstall"
    exit 0
  fi
  sleep 1
done
echo "⚠️ 60 秒內伺服器沒有開始接收請求。請看紀錄檔最後幾行："
tail -n 20 "${LOG}"
exit 1
