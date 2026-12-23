# Mac 安裝步驟（全部在本機執行）

完成後：Chrome 擷取會議聲音 →（本機）語音辨識產生英文逐字稿 →（本機）LM Studio 的 LLM 整理成中文重點。
聲音和逐字稿都不會離開你的 Mac。

> 第一次安裝約 20–40 分鐘（大部分是下載模型）。之後每次使用只要做「每次開會前」那三步。

---

## 步驟 0：先確認你的 Mac

點左上角  →「關於這台 Mac」，記下兩件事：

- **晶片**：Apple M1／M2／M3／M4…（Apple Silicon）或 Intel
- **記憶體**：8／16／24／32 GB…

| 記憶體 | 建議整理用的 LLM | 建議語音模型 |
|---|---|---|
| 8 GB | Gemma 3 4B（品質普通） | Whisper base.en |
| 16 GB | Gemma 3 12B 或 Qwen3 8B | Whisper large-v3-turbo 或 Parakeet |
| 24 GB 以上 | Qwen3 14B 或 Gemma 3 12B | Whisper large-v3-turbo 或 Parakeet |
| 48 GB 以上 | Qwen3 30B-A3B 或 Gemma 3 27B | 同上 |

語音模型和 LLM 會同時佔用記憶體；記憶體吃緊時，LLM 選小一級。

---

## 步驟 1：打開「終端機」並安裝 Homebrew

1. 按 `⌘ + 空白鍵`，輸入「終端機」（Terminal），按 Enter。
2. 複製下面這行貼到終端機，按 Enter（會要求輸入你的 Mac 登入密碼，輸入時畫面不會顯示字，正常）：

   ```bash
   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
   ```

3. 安裝結束時，終端機最後會印出「Next steps」兩三行指令（`echo ... >> ~/.zprofile` 和 `eval ...`），**照著複製執行**。
4. 安裝 ffmpeg（轉換音訊格式用）：

   ```bash
   brew install ffmpeg
   ```

> 已經有 Homebrew 的話，只做第 4 點。

---

## 步驟 2：下載擴充功能

在終端機執行：

```bash
cd ~
git clone https://github.com/mdsb1979-gif/Readme.git
cd Readme
git checkout claude/gracious-bell-05pvnd
```

（第一次執行 `git` 時，Mac 可能會要求安裝「命令列開發者工具」，按「安裝」即可。）

**之後要更新**：在終端機執行 `cd ~/Readme && git pull`，再到 `chrome://extensions` 對擴充功能按「重新載入」（↻）。
擴充功能圖示的視窗標題旁會顯示版本號（例如 v1.3.0），可以確認更新成功。

> 這個資料夾載入 Chrome 後**不要搬移或刪除**，否則擴充功能會失效。

---

## 步驟 3：把擴充功能載入 Chrome

1. Chrome 網址列輸入 `chrome://extensions`，按 Enter。
2. 打開右上角「**開發人員模式**」。
3. 按「**載入未封裝項目**」，選 `~/Readme/meeting-transcriber/extension` 資料夾（是裡面的 `extension`，不是外層）。
4. 點 Chrome 右上角的拼圖圖示 🧩，把「Meeting Transcriber 會議逐字稿」**釘選**到工具列。

---

## 步驟 4：語音辨識（聲音 → 英文逐字稿）

你已經在 LM Studio 裡裝了 Parakeet TDT 和 Whisper large-v3-turbo。**LM Studio 的伺服器不一定提供語音辨識 API**（擴充功能需要 `/v1/audio/transcriptions`），所以先用測試腳本確認；不行的話改用 4B 的 whisper.cpp，一樣是本機、一樣可用 large-v3-turbo。

### 4A. 先試 LM Studio

1. 打開 LM Studio → 左側 **Developer（開發者）** 分頁 → 把伺服器開關打開（Status: Running，位址 `http://localhost:1234`）。
2. 在同一頁載入 Whisper large-v3-turbo（或 Parakeet）。
3. 到終端機執行（會列出伺服器上的模型名稱）：

   ```bash
   bash ~/Readme/meeting-transcriber/mac/test-stt.sh http://localhost:1234/v1 模型名稱
   ```

   「模型名稱」第一次可以隨便填，先看腳本列出的模型清單，再用清單裡 whisper 或 parakeet 那一個的名稱重跑一次。

4. 看最後一行：
   - 🎉 **可以直接使用** → 記下位址與模型名稱，跳到步驟 5。
   - ⚠️ → 做 4B。

### 4B. 改用 whisper.cpp（LM Studio 不行時）

在終端機執行：

```bash
bash ~/Readme/meeting-transcriber/mac/start-whisper.sh large-v3-turbo
```

- 第一次會自動安裝 whisper.cpp、下載模型（約 1.6 GB），之後就很快。
- 看到「✅ 語音辨識伺服器啟動中：http://localhost:8178/v1」就成功了。
- **使用期間這個終端機視窗要保持開著**；按 `Control + C` 停止。
- Intel Mac 或 8 GB 記憶體：把 `large-v3-turbo` 換成 `base.en`（較快、較不準）。

想確認的話，開另一個終端機視窗（`⌘ + N`）執行：

```bash
bash ~/Readme/meeting-transcriber/mac/test-stt.sh http://localhost:8178/v1 whisper-1
```

---

### 建議：裝成背景服務（不用再開著終端機視窗）

```bash
bash ~/Readme/meeting-transcriber/mac/install-whisper-service.sh large-v3-turbo
```

看到「✅ 已安裝背景服務」後就可以關掉終端機。之後每次登入 Mac 都會自動啟動語音辨識伺服器，當掉也會自動重開。
移除：`bash ~/Readme/meeting-transcriber/mac/install-whisper-service.sh --uninstall`

---

## 步驟 5：整理用的 LLM（用你已經有的 LM Studio）

1. LM Studio → 搜尋（🔍 Discover）下載一個 LLM，依步驟 0 的表格選，例如 **Qwen3 14B** 或 **Gemma 3 12B**。Apple Silicon 優先選 **MLX** 版本（較快）。
2. Developer 分頁 → 載入這個模型。載入時把 **Context Length 調到 16384**（或更大，記憶體夠的話 32768）。
3. 伺服器保持 Running（和步驟 4A 是同一個伺服器、同一個位址）。
4. 如果之後擴充功能說連不上，到 Developer 分頁的伺服器設定打開 **Enable CORS**。

> **改用 Ollama 也可以**：從 https://ollama.com/download 安裝並開啟一次，然後執行
> `bash ~/Readme/meeting-transcriber/mac/setup-ollama.sh`
> 它會自動完成 Ollama 必要的設定（允許擴充功能連線、加大 context）、重新啟動 Ollama，並依你的記憶體下載合適的模型。

---

## 步驟 6：設定擴充功能

點工具列的擴充功能圖示 →「**設定**」：

**1. 語音辨識**
- 步驟 4A 成功：按「本機 LM Studio」→ 按「讀取模型清單」→ 模型選 whisper 或 parakeet 那一個。
- 步驟 4B：按「本機 whisper.cpp」。

**2. 整理逐字稿**
- 「使用」選 **本機 LLM**。
- 按「**LM Studio**」→ 按「**讀取模型清單**」→ 選你在步驟 5 載入的 LLM（**不要選到語音模型**）。
- 「每次送給模型的逐字稿長度上限」：填 **0**（自動依模型載入的 context 長度分段）。設定頁會顯示目前讀到的 context。
- 整理語言選「繁體中文」。

按「**🎤 測試語音辨識**」確認出現 ✓，再按「**儲存**」。Chrome 若詢問是否允許存取 localhost，按允許。
「送出的音訊格式」保持 **WAV**（相容性最好）。

---

## 每次開會前

1. 打開 **LM Studio**，確認 Developer 分頁的伺服器是 Running、LLM（和 4A 的語音模型）已載入。
2. 如果用 4B：終端機執行 `bash ~/Readme/meeting-transcriber/mac/start-whisper.sh large-v3-turbo`，視窗保持開著。
3. 在 Chrome 打開會議（Meet / Teams / Zoom **網頁版**）→ 點擴充功能圖示 →「**開始擷取此分頁**」。
   擴充功能會先檢查語音辨識伺服器，通過才開始錄音；有問題會直接顯示原因。

會後在逐字稿面板 →「AI 整理」→「產生會議整理」，再按「下載全部 .md」保存。

---

## 疑難排解

**辨識失敗時，先到設定頁按「🎤 測試語音辨識」**，它會說明具體原因（伺服器沒開、沒有語音辨識 API、模型名稱不對、音訊格式不接受…）。面板上失敗段落的說明也是同樣的內容。

| 狀況 | 處理方式 |
|---|---|
| 面板顯示「無法連到語音辨識伺服器」 | 4A：LM Studio 伺服器沒開或模型沒載入。4B：`start-whisper.sh` 的終端機視窗被關掉了，重新執行。 |
| 語音辨識回 404 | 這個伺服器不支援語音辨識 API，改用 4B。 |
| 「辨識中（N）」數字一直增加 | 電腦跟不上：語音模型換小一點（`small.en`、`base.en`），或設定裡把「每段長度」調到 30 秒。 |
| 整理時「無法連到 http://localhost:1234」 | LM Studio 伺服器沒開；或打開 Enable CORS。 |
| 「The number of tokens to keep from the initial prompt is greater than the context length」 | 模型載入的 context 太小。新版會自動縮小分段重試；要更好的結果，在 LM Studio → Developer → 模型設定把 **Context Length** 調到 16384 或 32768，按重新載入（Reload）模型。 |
| 整理結果很短、漏東西或出現簡體字 | 換大一點的 LLM；或把 LM Studio 的 Context Length 調大，同時調高設定裡的逐字稿長度。 |
| 整理出現 404 / model not found | 設定裡的 LLM 名稱和 LM Studio 載入的不一樣，按「讀取模型清單」重選。 |
| 開始擷取後會議沒有聲音 | 按「停止」，重新整理會議分頁後再按「開始」。擷取期間的聲音是由擴充功能轉播給你的。 |
| 錄不到桌面版 Zoom / Teams | 只抓得到 Chrome 分頁的聲音，請用網頁版加入會議。 |
| Ollama 回 403 | 重新執行 `bash ~/Readme/meeting-transcriber/mac/setup-ollama.sh`。 |
