#!/bin/bash
# 測試語音辨識伺服器能不能給擴充功能用。
# 用法：bash test-stt.sh <API 位址> <模型名稱>
#   例：bash test-stt.sh http://localhost:1234/v1 whisper-large-v3-turbo
#       bash test-stt.sh http://localhost:8178/v1 whisper-1
set -uo pipefail
BASE="${1:-http://localhost:1234/v1}"; BASE="${BASE%/}"
MODEL="${2:-whisper-1}"
TMP="$(mktemp -d)"; trap 'rm -rf "${TMP}"' EXIT

echo "▶ 伺服器上的模型（/models）："
curl -s "${BASE}/models" | grep -o '"id" *: *"[^"]*"' | sed -e 's/"id" *: *//' -e 's/"//g' -e 's/^/  /' || echo "  （讀不到）"
echo

# 用 macOS 內建語音產生一段英文測試音檔。
say -o "${TMP}/test.wav" --data-format=LEI16@16000 \
  "Good morning everyone. Today we will discuss the new hemophilia guidelines."

try() { # $1 = 檔案, $2 = 說明
  echo "▶ 測試 $2 …"
  local out code
  out=$(curl -s -w "\n%{http_code}" "${BASE}/audio/transcriptions" \
        -F "file=@$1" -F "model=${MODEL}" -F "language=en" -F "response_format=json")
  code="${out##*$'\n'}"; out="${out%$'\n'*}"
  if [[ "${code}" == "200" ]]; then echo "  ✅ 成功：${out}"; return 0; fi
  echo "  ❌ HTTP ${code}：${out:0:300}"; return 1
}

try "${TMP}/test.wav" "WAV 音檔"; WAV=$?
# 擴充功能實際送出的是 webm/opus，這一項通過才算可以用。
if command -v ffmpeg >/dev/null 2>&1; then
  if ffmpeg -loglevel error -i "${TMP}/test.wav" -c:a libopus "${TMP}/test.webm"; then
    try "${TMP}/test.webm" "webm 音檔（擴充功能實際使用的格式）"; WEBM=$?
  else
    echo "（ffmpeg 轉檔失敗，略過 webm 測試）"; WEBM=2
  fi
else
  echo "（沒有安裝 ffmpeg，略過 webm 測試：brew install ffmpeg）"; WEBM=2
fi

echo
if [[ ${WEBM} == 0 ]]; then
  echo "🎉 這個伺服器可以直接給擴充功能使用：API 位址 ${BASE}，模型 ${MODEL}"
elif [[ ${WAV} == 0 && ${WEBM} == 2 ]]; then
  echo "✅ WAV 測試成功，但無法測試 webm（擴充功能用的格式）。請先 brew install ffmpeg 再測一次。"
elif [[ ${WAV} == 0 ]]; then
  echo "⚠️ 伺服器能辨識 WAV，但不接受 webm。請改用 whisper.cpp（bash start-whisper.sh），它會自動轉檔。"
else
  echo "⚠️ 這個伺服器沒有可用的 /audio/transcriptions。請改用 whisper.cpp（bash start-whisper.sh large-v3-turbo）。"
fi
