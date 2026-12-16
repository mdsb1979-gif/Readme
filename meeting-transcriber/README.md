# Meeting Transcriber 會議逐字稿（Chrome 擴充功能）

擷取 **Chrome 分頁裡的聲音**（Google Meet、Microsoft Teams 網頁版、Zoom 網頁版、Webex、YouTube、線上課程錄影都可以），
即時轉成**英文逐字稿**，會後一鍵用 **Claude** 整理成會議重點。

## 功能

- 擷取目前分頁的聲音，你自己仍然聽得到聲音
- 每 20 秒（可調）產生一段英文逐字稿，每段都有時間戳 `[mm:ss]`，在獨立的小視窗中即時顯示
- 靜音片段會自動略過（避免語音模型在沒聲音時亂寫「Thank you.」）
- **Claude 整理**：概要、分主題重點（保留數據與時間點）、決議、待辦、Q&A、專有名詞表、可能的辨識錯誤
- **清理逐字稿**：修正標點與明顯的辨識錯誤、重新分段，內容不刪減
- 整理語言可選：繁體中文（專有名詞保留英文）／English／中英對照
- 匯出 `.txt`（逐字稿）或 `.md`（整理＋逐字稿）

## 需要準備的兩組 API key

| 用途 | 服務 | 說明 |
|---|---|---|
| 聲音 → 英文逐字稿 | OpenAI（預設 `gpt-4o-transcribe`） | Claude API 不接受音訊輸入，所以語音辨識要用另外的服務。任何 OpenAI 相容的 `/audio/transcriptions` 服務都可以（例如 Groq 的 `whisper-large-v3`，在設定裡改 API 位址與模型）。 |
| 逐字稿 → 整理 | Anthropic（預設 Claude Opus 5.5） | 到 console.anthropic.com → API Keys 建立。 |

key 只存在你這台電腦的 Chrome 裡，只會送到對應的 API。

## 安裝（開發人員模式載入）

1. 下載這個資料夾（`meeting-transcriber/`）。
2. Chrome 網址列輸入 `chrome://extensions`，打開右上角「開發人員模式」。
3. 按「載入未封裝項目」，選擇 **`meeting-transcriber/extension`** 資料夾。
4. 點擴充功能圖示 →「設定」，填入兩組 API key，按「儲存」。

需要 Chrome 116 以上。

## 使用方式

1. 打開會議所在的分頁（例如 Google Meet）。
2. 點擴充功能圖示 → **開始擷取此分頁**。會跳出「逐字稿面板」小視窗，工具列圖示顯示紅色 `REC`。
3. 第一段文字大約 20–30 秒後出現，之後持續累積。
4. 結束時按 **停止**（或直接關掉會議分頁，也會自動停止）。
5. 在面板切到「Claude 整理」→ **產生會議整理** 或 **清理逐字稿**。錄製中途也可以先整理一次。
6. 用「下載全部 .md」保存。下次開始新錄製時會清掉上一場的內容，記得先下載。

## 注意事項與限制

- **只抓分頁聲音**：桌面版 Zoom / Teams App 的聲音抓不到，請改用網頁版加入會議。
- **你自己麥克風的聲音不會被收錄**（只錄分頁播出的聲音，也就是其他人的發言）。
- 沒有講者辨識（不會標出誰說的話）。
- 語音辨識是分段處理，句子偶爾會在段落交界被切開；「清理逐字稿」可以把它們接回去。
- 錄音前請確認符合會議主辦方與參與者的規範，必要時先取得同意。
- 費用：語音辨識依音訊長度計費；Claude 依逐字稿長度計費，一小時會議大約一萬多英文字。若想省錢，可在設定換成 `gpt-4o-mini-transcribe` 與 Claude Sonnet 5.5 / Haiku 5.5。

## 運作方式（給開發者）

```
popup ──start──▶ background (service worker)
                   │ chrome.tabCapture.getMediaStreamId
                   ▼
                 offscreen.html  ── MediaRecorder 每 N 秒一段 ──▶ /audio/transcriptions
                   │ segment
                   ▼
                 chrome.storage.local ──▶ viewer.html（即時顯示、Claude 整理）
```

- `extension/lib/summarize.js` 是用 esbuild 把 `src/summarize.js` 和官方 `@anthropic-ai/sdk` 打包而成，已包含在專案中，直接載入即可使用。
- 修改 `src/summarize.js` 後重新打包：

  ```bash
  cd meeting-transcriber
  npm install
  npm run build
  ```
