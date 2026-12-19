# Meeting Transcriber 會議逐字稿（Chrome 擴充功能）

擷取 **Chrome 分頁裡的聲音**（Google Meet、Microsoft Teams 網頁版、Zoom 網頁版、Webex、YouTube、線上課程錄影都可以），
轉成**英文逐字稿**，再用 **本機 LLM**（Ollama / LM Studio / llama.cpp）或 **Claude** 整理成會議重點。

兩個步驟都可以完全在本機執行：聲音與逐字稿不會離開你的電腦，也不需要任何雲端 API key。

## 功能

- 擷取目前分頁的聲音，你自己仍然聽得到聲音
- 每 20 秒（可調）產生一段英文逐字稿，每段都有時間戳 `[mm:ss]`，在獨立的小視窗中即時顯示
- 靜音片段會自動略過（避免語音模型在沒聲音時亂寫「Thank you.」）
- **工作狀態面板**：錄音中 → 已停止錄音、轉換剩餘段落 → ✅ 全部完成；顯示已錄／已轉換／排隊中／正在轉換第幾段、逐字稿落後即時多少秒。有段落失敗時可以「重試」或「略過」（見 `docs/status-*.png`）
- **產生會議整理**：概要、分主題重點（保留數據與時間點）、決議、待辦、Q&A、專有名詞表、可能的辨識錯誤
- **清理逐字稿**：修正標點與明顯的辨識錯誤、重新分段，內容不刪減
- 長會議會自動分段處理（先分段做筆記、再合併），適合 context 較小的本機模型
- 自動隱藏 Qwen3、DeepSeek-R1 等模型輸出的 `<think>` 推理內容
- 整理語言可選：繁體中文（專有名詞保留英文）／English／中英對照
- 匯出 `.txt`（逐字稿）或 `.md`（整理＋逐字稿）

> **Mac 使用者請直接看 [INSTALL-mac.md](INSTALL-mac.md)**：一步一步的安裝說明與輔助腳本（`mac/`）。

## 架構：兩個本機伺服器

| 步驟 | 本機選項 | 預設位址 | 雲端選項 |
|---|---|---|---|
| 聲音 → 英文逐字稿 | Speaches（faster-whisper）或 whisper.cpp | `http://localhost:8000/v1` | OpenAI `gpt-4o-transcribe` |
| 逐字稿 → 整理 | Ollama、LM Studio、llama.cpp（任何 OpenAI 相容的 `/chat/completions`） | `http://localhost:11434/v1`（Ollama） | Claude（Anthropic API） |

設定頁每一項都有「快速套用」按鈕；伺服器不在本機（例如區網內另一台有 GPU 的電腦）也可以，填它的位址即可，Chrome 會詢問一次存取權限。

### A. 本機語音辨識（擇一）

以下指令僅供參考，版本更新時請以各專案文件為準。

**Speaches（faster-whisper，Docker，最簡單）**

```bash
docker run --rm -p 8000:8000 ghcr.io/speaches-ai/speaches:latest-cpu   # 有 NVIDIA GPU 用 latest-cuda
# 第一次使用前下載模型（英文小模型，CPU 也跑得動）：
curl -X POST http://localhost:8000/v1/models/Systran/faster-distil-whisper-small.en
```

設定頁按「本機 Speaches」。想要更準可改用 `Systran/faster-whisper-medium.en` 或 `Systran/faster-distil-whisper-large-v3`（需要較強的電腦或 GPU）。

**whisper.cpp（不需要 Docker，Mac 上很快）**

需要先安裝 `ffmpeg`（擴充功能送出的是 webm 音訊，`--convert` 會用 ffmpeg 轉檔）。

```bash
./build/bin/whisper-server -m models/ggml-base.en.bin --port 8178 \
  --inference-path /v1/audio/transcriptions --convert
```

設定頁按「本機 whisper.cpp」。

> 電腦太慢、辨識跟不上時，面板會顯示「辨識中（N）」持續增加。可改用較小的模型，或把「每段長度」調長。

### B. 本機 LLM（擇一）

**Ollama**

```bash
ollama pull qwen3:14b           # 或 gemma3:12b、qwen3:8b 等，依顯示卡記憶體選擇
```

Ollama 預設會拒絕瀏覽器擴充功能的請求（HTTP 403），需要允許：

- macOS：`launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"`，然後重新開啟 Ollama
- Windows：系統環境變數新增 `OLLAMA_ORIGINS` = `chrome-extension://*`，然後重新開啟 Ollama
- Linux（systemd）：`sudo systemctl edit ollama`，加入 `Environment="OLLAMA_ORIGINS=chrome-extension://*"`，再 `sudo systemctl restart ollama`

建議同時把 context 加大（例如 `OLLAMA_CONTEXT_LENGTH=16384`，設定方式同上），這樣可以把設定裡「每次送給模型的逐字稿長度」調高、分段次數變少、整理品質較好。

**LM Studio**：Developer 分頁 → 啟動伺服器（預設 `http://localhost:1234/v1`），載入模型；若連不上，打開伺服器設定裡的 CORS。

**llama.cpp**：`llama-server -m 模型.gguf -c 16384 --port 8080`

設定頁選「本機 LLM」，按對應的快速套用，再按「讀取模型清單」確認連線並選模型。

**模型選擇**：整理成繁體中文時，Qwen 系列與 Gemma 3 的中文能力較好；8B 以下的模型容易漏掉細節或混入簡體字，盡量用 12B–14B 以上。逐字稿「清理」只需要英文，小模型也可以。

### C. 改用雲端（選用）

- 語音辨識：按「OpenAI 雲端」，填 OpenAI API key。
- 整理：選「Claude」，填 Anthropic API key（console.anthropic.com → API Keys），預設 Claude Opus 5.5。

## 安裝（開發人員模式載入）

1. 下載這個資料夾（`meeting-transcriber/`）。
2. Chrome 網址列輸入 `chrome://extensions`，打開右上角「開發人員模式」。
3. 按「載入未封裝項目」，選擇 **`meeting-transcriber/extension`** 資料夾。
4. 先啟動上面的本機伺服器，再點擴充功能圖示 →「設定」，用快速套用填好位址、選模型，按「儲存」。

需要 Chrome 116 以上。

## 使用方式

1. 打開會議所在的分頁（例如 Google Meet）。
2. 點擴充功能圖示 → **開始擷取此分頁**。會跳出「逐字稿面板」小視窗，工具列圖示顯示紅色 `REC`。
3. 第一段文字大約 20–30 秒後出現，之後持續累積。
4. 結束時按 **停止**（或直接關掉會議分頁，也會自動停止）。
5. 在面板切到「AI 整理」→ **產生會議整理** 或 **清理逐字稿**。錄製中途也可以先整理一次。
6. 用「下載全部 .md」保存。下次開始新錄製時會清掉上一場的內容，記得先下載。

## 注意事項與限制

- **只抓分頁聲音**：桌面版 Zoom / Teams App 的聲音抓不到，請改用網頁版加入會議。
- **你自己麥克風的聲音不會被收錄**（只錄分頁播出的聲音，也就是其他人的發言）。
- 沒有講者辨識（不會標出誰說的話）。
- 語音辨識是分段處理，句子偶爾會在段落交界被切開；「清理逐字稿」可以把它們接回去。
- 錄音前請確認符合會議主辦方與參與者的規範，必要時先取得同意。
- 一小時會議大約一萬多英文字。本機模型整理一小時會議可能需要數分鐘，視電腦而定。
- 使用雲端服務時：語音辨識依音訊長度計費、Claude 依逐字稿長度計費。

## 運作方式（給開發者）

```
popup ──start──▶ background (service worker)
                   │ chrome.tabCapture.getMediaStreamId
                   ▼
                 offscreen.html  ── MediaRecorder 每 N 秒一段 ──▶ 本機或雲端 /audio/transcriptions
                   │ segment
                   ▼
                 chrome.storage.local ──▶ viewer.html（即時顯示、整理）
                                              ├─ local-llm.js → 本機 /chat/completions
                                              └─ lib/summarize.js → Claude
```

- 本機 LLM 的程式（`extension/local-llm.js`）不需要打包。整理用的提示詞在 `extension/prompts.js`，兩種後端共用。
- `extension/lib/summarize.js` 是用 esbuild 把 `src/summarize.js` 和官方 `@anthropic-ai/sdk` 打包而成，已包含在專案中，直接載入即可使用。
- 修改 `src/summarize.js` 後重新打包：

  ```bash
  cd meeting-transcriber
  npm install
  npm run build
  ```
