#!/bin/bash
# 啟動本機語音辨識伺服器（whisper.cpp），給「會議逐字稿」擴充功能使用。
# 用法：bash start-whisper.sh [模型]     模型可用 base.en / small.en / medium.en / large-v3-turbo，預設依你的 Mac 自動選擇
# 停止：在這個終端機視窗按 Control + C
set -euo pipefail

PORT=8178
DATA="${HOME}/Library/Application Support/meeting-transcriber"
MODELS="${DATA}/models"
mkdir -p "${MODELS}"

# Apple Silicon（M1/M2/M3/M4…）可以跑較大的模型；Intel Mac 用小一點的。
if [[ $# -ge 1 ]]; then
  MODEL="$1"
elif [[ "$(uname -m)" == "arm64" ]]; then
  MODEL="small.en"
else
  MODEL="base.en"
fi

if ! command -v brew >/dev/null 2>&1; then
  echo "❌ 找不到 Homebrew。請先依照 INSTALL-mac.md 的步驟 1 安裝 Homebrew。"; exit 1
fi
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "▶ 安裝 ffmpeg（轉換音訊格式用）…"; brew install ffmpeg
fi

SERVER="$(command -v whisper-server || true)"
if [[ -z "${SERVER}" ]]; then
  echo "▶ 安裝 whisper.cpp…"
  brew install whisper-cpp || true
  SERVER="$(command -v whisper-server || true)"
fi
if [[ -z "${SERVER}" && -x "${DATA}/whisper.cpp/build/bin/whisper-server" ]]; then
  SERVER="${DATA}/whisper.cpp/build/bin/whisper-server"
fi
if [[ -z "${SERVER}" ]]; then
  # Homebrew 版沒有附 whisper-server 時，從原始碼編譯（約 2–5 分鐘）。
  echo "▶ 從原始碼編譯 whisper.cpp…"
  command -v cmake >/dev/null 2>&1 || brew install cmake
  rm -rf "${DATA}/whisper.cpp"
  git clone --depth 1 https://github.com/ggml-org/whisper.cpp "${DATA}/whisper.cpp"
  cmake -S "${DATA}/whisper.cpp" -B "${DATA}/whisper.cpp/build" -DCMAKE_BUILD_TYPE=Release
  cmake --build "${DATA}/whisper.cpp/build" -j --config Release --target whisper-server
  SERVER="${DATA}/whisper.cpp/build/bin/whisper-server"
fi

FILE="${MODELS}/ggml-${MODEL}.bin"
if [[ ! -s "${FILE}" ]]; then
  echo "▶ 下載語音模型 ${MODEL}（只需第一次）…"
  curl -L --fail -o "${FILE}.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${MODEL}.bin"
  mv "${FILE}.part" "${FILE}"
fi

# install-whisper-service.sh only needs the server and model ready, not a running server.
if [[ -n "${WHISPER_PREPARE_ONLY:-}" ]]; then
  printf '%s\n%s\n' "${SERVER}" "${FILE}" > "${WHISPER_PREPARE_ONLY}"
  exit 0
fi

LOG="${HOME}/Library/Logs/meeting-transcriber-whisper.log"
mkdir -p "$(dirname "${LOG}")"

if lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "✅ 語音辨識伺服器已經在執行中（http://localhost:${PORT}/v1），不需要再啟動。"
  echo "   如果你安裝了背景服務（install-whisper-service.sh），它會自己維持運作。"
  exit 0
fi

echo
echo "✅ 語音辨識伺服器啟動中：http://localhost:${PORT}/v1   （模型：${MODEL}）"
echo "   使用期間請保持這個視窗開著；按 Control + C 停止。"
echo "   紀錄檔：${LOG}"
echo

# whisper-server writes ffmpeg temp files in the current directory, so run it somewhere writable.
mkdir -p "${DATA}/tmp" && cd "${DATA}/tmp"

# If the server stops unexpectedly, start it again; the extension waits and retries meanwhile.
trap 'echo; echo "已停止。"; exit 0' INT TERM
set +e  # the server exiting must not end this script
quick_fails=0
while true; do
  started=$(date +%s)
  echo "=== $(date '+%F %T') 啟動 whisper-server" >> "${LOG}"
  "${SERVER}" -m "${FILE}" -l en --host 127.0.0.1 --port "${PORT}" \
    --inference-path /v1/audio/transcriptions --convert 2>&1 | tee -a "${LOG}"
  code=${PIPESTATUS[0]}
  echo "=== $(date '+%F %T') whisper-server 結束（代碼 ${code}）" >> "${LOG}"
  # Crashing right at startup again and again (port in use, broken model…) won't fix itself.
  if (( $(date +%s) - started < 10 )); then quick_fails=$((quick_fails + 1)); else quick_fails=0; fi
  if (( quick_fails >= 3 )); then
    echo
    echo "❌ whisper-server 連續 3 次一啟動就結束，停止重試。請看上方的錯誤訊息。"
    echo "   常見原因：埠號 ${PORT} 已被佔用（另一個視窗已在執行這個腳本？）或模型檔損壞（刪除 ${FILE} 後重跑）。"
    exit 1
  fi
  echo
  echo "⚠️ whisper-server 意外結束（代碼 ${code}），3 秒後自動重新啟動…（原因請看上方訊息或 ${LOG}）"
  sleep 3
done
