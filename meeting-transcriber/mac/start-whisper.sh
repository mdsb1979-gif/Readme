#!/bin/bash
# 啟動本機語音辨識伺服器（whisper.cpp），給「會議逐字稿」擴充功能使用。
# 用法：bash start-whisper.sh [模型]     模型可用 base.en / small.en / medium.en / large-v3-turbo，預設依你的 Mac 自動選擇
# 停止：在這個終端機視窗按 Control + C
set -euo pipefail

PORT=8178
DATA="$HOME/Library/Application Support/meeting-transcriber"
MODELS="$DATA/models"
mkdir -p "$MODELS"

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
if [[ -z "$SERVER" ]]; then
  echo "▶ 安裝 whisper.cpp…"
  brew install whisper-cpp || true
  SERVER="$(command -v whisper-server || true)"
fi
if [[ -z "$SERVER" && -x "$DATA/whisper.cpp/build/bin/whisper-server" ]]; then
  SERVER="$DATA/whisper.cpp/build/bin/whisper-server"
fi
if [[ -z "$SERVER" ]]; then
  # Homebrew 版沒有附 whisper-server 時，從原始碼編譯（約 2–5 分鐘）。
  echo "▶ 從原始碼編譯 whisper.cpp…"
  command -v cmake >/dev/null 2>&1 || brew install cmake
  rm -rf "$DATA/whisper.cpp"
  git clone --depth 1 https://github.com/ggml-org/whisper.cpp "$DATA/whisper.cpp"
  cmake -S "$DATA/whisper.cpp" -B "$DATA/whisper.cpp/build" -DCMAKE_BUILD_TYPE=Release
  cmake --build "$DATA/whisper.cpp/build" -j --config Release --target whisper-server
  SERVER="$DATA/whisper.cpp/build/bin/whisper-server"
fi

FILE="$MODELS/ggml-$MODEL.bin"
if [[ ! -s "$FILE" ]]; then
  echo "▶ 下載語音模型 $MODEL（只需第一次）…"
  curl -L --fail -o "$FILE.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$MODEL.bin"
  mv "$FILE.part" "$FILE"
fi

echo
echo "✅ 語音辨識伺服器啟動中：http://localhost:$PORT/v1   （模型：$MODEL）"
echo "   使用期間請保持這個視窗開著；按 Control + C 停止。"
echo
exec "$SERVER" -m "$FILE" -l en --host 127.0.0.1 --port "$PORT" \
  --inference-path /v1/audio/transcriptions --convert
