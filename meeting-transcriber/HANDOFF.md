# Handoff：在使用者的 Mac 上繼續測試與調整

> 給接手的 Claude Code session（在使用者 Mac 上執行）：先讀完這份，再讀 `INSTALL-mac.md`。
> 使用者偏好繁體中文。之前的工作在雲端 Linux 容器完成，以下是現況。

## 目標
Chrome 擴充功能：擷取分頁中視訊會議的聲音 → 英文逐字稿 → 用 LLM 整理成會議重點。
使用者要求**全部本機執行**（醫療相關內容，隱私考量）。

## 使用者環境（已知）
- MacBook Pro（Apple Silicon，M5 Max）
- LM Studio 已安裝，裡面已有 **Parakeet TDT** 與 **Whisper large-v3-turbo**
- 尚未確認：LM Studio 是否提供 `/v1/audio/transcriptions`（語音辨識 API）

## 程式結構
| 檔案 | 作用 |
|---|---|
| `extension/manifest.json` | MV3；tabCapture + offscreen |
| `extension/background.js` | service worker：取得 tab stream id、建立 offscreen、把逐字稿段落寫入 `chrome.storage.local` |
| `extension/offscreen.js` | 錄音：MediaRecorder 每 N 秒一段 webm/opus → POST `{sttBaseUrl}/audio/transcriptions`（multipart: file, model, language=en, response_format=json, prompt=上一段結尾）；靜音段略過 |
| `extension/viewer.*` | 逐字稿面板（即時顯示、匯出、AI 整理） |
| `extension/local-llm.js` | 本機 LLM：OpenAI 相容 `/chat/completions` 串流；長逐字稿先分段做筆記再合併；隱藏 `<think>` |
| `extension/prompts.js` | 兩種後端共用的提示詞 |
| `extension/lib/summarize.js` | Claude 後端（`src/summarize.js` 用 esbuild 打包，`npm run build`） |
| `extension/options.*` | 設定頁（快速套用：LM Studio / whisper.cpp / Speaches / Ollama / llama.cpp） |
| `mac/test-stt.sh` | 測語音辨識伺服器（WAV 與 webm 兩種格式） |
| `mac/start-whisper.sh` | 安裝／編譯 whisper.cpp、下載模型、在 8178 埠啟動 |
| `mac/setup-ollama.sh` | Ollama 的 OLLAMA_ORIGINS / context 設定與模型下載 |

## 已驗證（雲端 Linux + Chromium）
- 擴充功能載入、各頁面無錯誤
- **分頁錄音完整流程**：用有視窗的 Chromium（xvfb）＋測試網頁播放英文語音，擷取到真實音訊（約 -20 dB），每段 webm 正確送到 `/audio/transcriptions`，第二段起帶 `prompt`，段落寫回面板；停止後狀態正確；會議分頁聲音持續播放
  - 注意：headless Chromium 擷取到的是靜音（-91 dB），會被靜音門檻全部略過——這是 headless 的限制，不是 bug
- 本機 LLM 整理：用模擬 OpenAI 相容伺服器測過模型清單、串流、分段→合併、`<think>` 隱藏
- `test-stt.sh` 的判斷邏輯（用模擬伺服器測過成功／404 兩種情況）
- Claude 後端：SDK 打包後可正常呼叫 API（用假 key 得到正確的驗證錯誤）

- 設定頁「本機 LLM 模型」為下拉式選單（自動從 `/v1/models` 讀取；語音／嵌入模型列在停用的群組）
- 工作狀態面板：錄音中 → 轉換剩餘 → 失敗可重試／略過 → 全部完成（模擬伺服器＋xvfb Chromium 實測，截圖在 `docs/`）
  - 「停止錄音」後 offscreen 會把最後一段轉換完才關閉；`progress.remaining` = 排隊 + 轉換中 + 剛停止尚未交出資料的錄音段

## 尚未驗證（要在 Mac 上做）
1. **LM Studio 是否支援語音辨識 API**：執行 `bash mac/test-stt.sh http://localhost:1234/v1 <模型名稱>`。
   能列出模型不代表支援；webm 測試通過才算數。
2. 不支援的話：`bash mac/start-whisper.sh large-v3-turbo`（Homebrew whisper-cpp 是否附 `whisper-server` 未確認，腳本會退回從原始碼編譯）。
   也可考慮 Apple Silicon 上的 MLX 方案跑 Parakeet（需找一個提供 OpenAI 相容 `/v1/audio/transcriptions` 的伺服器）。
3. 真實語音模型的辨識品質、速度：每段 20 秒，看「辨識中（N）」是否持續累積。
4. LM Studio 的 LLM 整理：繁中品質、Context Length 與設定頁「每次送給模型的逐字稿長度」的搭配（16384 tokens → 約 30000 字元）。
5. 實際會議（Google Meet / Teams / Zoom 網頁版）中 tabCapture 從工具列圖示啟動是否順利。
6. `mac/*.sh` 三個腳本在 macOS 上實際執行（`say`、`launchctl`、Homebrew 路徑）。

## 建議的接手順序
1. 在 Chrome 載入 `extension/`（`chrome://extensions` → 開發人員模式 → 載入未封裝項目）。
2. LM Studio 開伺服器、載入 Whisper large-v3-turbo，跑 `mac/test-stt.sh`。
3. 依結果設定擴充功能，開一個有英文語音的 YouTube 影片當作會議測試。
4. 載入 LLM 測整理；依結果調整 `extension/prompts.js`、預設值（`extension/settings.js`）。
5. 修改後在 `chrome://extensions` 按擴充功能的「重新載入」；改 `src/summarize.js` 要 `npm install && npm run build`。

## 已知限制
- 只擷取分頁聲音（桌面版 Zoom/Teams 不行）；不含使用者自己的麥克風；沒有講者辨識。
- 開始新錄製會清除上一場內容。

Git 分支：`claude/gracious-bell-05pvnd`（尚未合併到 main）。
