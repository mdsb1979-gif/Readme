import { DEFAULT_SETTINGS, getSettings } from "./settings.js";
import { listModels, getContextLength, charsForContext } from "./local-llm.js";
import { testWav, transcribeClip } from "./stt.js";

const fields = Object.keys(DEFAULT_SETTINGS);
const $ = (id) => document.getElementById(id);
$("ver").textContent = `v${chrome.runtime.getManifest().version}`;

const STT_PRESETS = {
  speaches: { sttBaseUrl: "http://localhost:8000/v1", sttModel: "Systran/faster-distil-whisper-small.en", sttApiKey: "" },
  whispercpp: { sttBaseUrl: "http://localhost:8178/v1", sttModel: "whisper-1", sttApiKey: "" },
  lmstudio: { sttBaseUrl: "http://localhost:1234/v1", sttModel: "", sttApiKey: "" },
  openai: { sttBaseUrl: "https://api.openai.com/v1", sttModel: "gpt-4o-transcribe" },
};
const LLM_PRESETS = {
  ollama: { localBaseUrl: "http://localhost:11434/v1" },
  lmstudio: { localBaseUrl: "http://localhost:1234/v1" },
  llamacpp: { localBaseUrl: "http://localhost:8080/v1" },
};

function fill(obj) { for (const [k, v] of Object.entries(obj)) $(k).value = v; }
function toggleProvider() {
  $("localBox").hidden = $("llmProvider").value !== "local";
  $("claudeBox").hidden = $("llmProvider").value !== "claude";
}

let savedLocalModel = "";
(async () => {
  const settings = await getSettings();
  savedLocalModel = settings.localModel;
  populateLocalModels([], savedLocalModel);
  fill(settings);
  toggleProvider();
  if (settings.llmProvider === "local") refreshLocalModels(false);
})();

$("llmProvider").onchange = toggleProvider;
document.querySelectorAll("[data-stt]").forEach((b) => (b.onclick = () => fill(STT_PRESETS[b.dataset.stt])));
document.querySelectorAll("[data-llm]").forEach((b) => (b.onclick = () => { fill(LLM_PRESETS[b.dataset.llm]); refreshLocalModels(); }));

async function ensureHostPermission(url) {
  const origin = new URL(url).origin + "/*";
  if (await chrome.permissions.contains({ origins: [origin] })) return true;
  return chrome.permissions.request({ origins: [origin] });
}

$("loadSttModels").onclick = async () => {
  const baseUrl = $("sttBaseUrl").value.trim();
  $("sttTest").textContent = "連線中…";
  try {
    if (!(await ensureHostPermission(baseUrl))) throw new Error("未授權存取該位址。");
    const models = await listModels({ baseUrl, apiKey: $("sttApiKey").value.trim() });
    $("sttModels").replaceChildren(...models.map((id) => Object.assign(document.createElement("option"), { value: id })));
    const speech = models.filter((id) => /whisper|parakeet|transcri|canary/i.test(id));
    if (!$("sttModel").value && speech.length) $("sttModel").value = speech[0];
    $("sttTest").textContent = `✓ 連線成功：${models.join("、") || "（沒有回報模型）"}。注意：能列出模型不代表支援語音辨識，請用 mac/test-stt.sh 實測。`;
  } catch (e) {
    $("sttTest").textContent = /:8178\b/.test(baseUrl)
      ? "whisper.cpp 不提供模型清單，也不需要選模型（模型在啟動腳本時已指定）。請直接按「🎤 測試語音辨識」。"
      : `✗ ${e.message}`;
  }
};

// Speech / embedding models can't summarize; list them separately so they aren't picked by mistake.
const NOT_CHAT = /whisper|parakeet|canary|transcri|embed|tts|rerank/i;

function populateLocalModels(models, selected, errorText) {
  const sel = $("localModel");
  const opts = [];
  const chat = models.filter((m) => !NOT_CHAT.test(m));
  const other = models.filter((m) => NOT_CHAT.test(m));
  const opt = (value, label = value) => Object.assign(document.createElement("option"), { value, textContent: label });
  if (!models.length) opts.push(opt("", errorText ? "（無法讀取模型清單）" : "（伺服器上沒有模型）"));
  else if (!selected) opts.push(opt("", "— 請選擇模型 —"));
  if (selected && !models.includes(selected)) opts.push(opt(selected, `${selected}（目前設定，伺服器上找不到）`));
  if (chat.length) {
    const g = Object.assign(document.createElement("optgroup"), { label: "語言模型" });
    g.append(...chat.map((m) => opt(m)));
    opts.push(g);
  }
  if (other.length) {
    const g = Object.assign(document.createElement("optgroup"), { label: "語音／嵌入模型（不能用來整理）" });
    g.append(...other.map((m) => { const o = opt(m); o.disabled = true; return o; }));
    opts.push(g);
  }
  sel.replaceChildren(...opts);
  sel.value = selected || "";
}

// interactive=false on page load: Chrome only lets us ask for a new site permission after a click.
async function refreshLocalModels(interactive = true) {
  const baseUrl = $("localBaseUrl").value.trim();
  const selected = $("localModel").value || savedLocalModel;
  if (baseUrl && baseUrl.replace(/\/+$/, "") === $("sttBaseUrl").value.trim().replace(/\/+$/, "")) {
    populateLocalModels([], selected, true);
    $("localTest").textContent = "✗ 整理用的位址和語音辨識的位址一樣。整理要連到 LM Studio：請按上方「LM Studio」快速套用（http://localhost:1234/v1）。";
    return;
  }
  if (!baseUrl) { populateLocalModels([], selected, true); return; }
  $("localTest").textContent = "讀取模型清單中…";
  try {
    const origin = new URL(baseUrl).origin + "/*";
    const allowed = interactive === false
      ? await chrome.permissions.contains({ origins: [origin] })
      : await ensureHostPermission(baseUrl);
    if (!allowed) throw new Error("尚未授權存取該位址，請按「↻ 重新整理」。");
    const models = await listModels({ baseUrl, apiKey: $("localApiKey").value.trim() });
    populateLocalModels(models, selected);
    const n = models.filter((m) => !NOT_CHAT.test(m)).length;
    $("localTest").textContent = n ? `✓ 已連線，${n} 個語言模型可選。` : "✓ 已連線，但沒有可用的語言模型（請先在 LM Studio／Ollama 下載）。";
    showContext();
  } catch (e) {
    populateLocalModels([], selected, true);
    $("localTest").textContent = `✗ ${e.message}`;
  }
}

// Shows the context window the selected model is loaded with, and what that means for chunking.
async function showContext() {
  const model = $("localModel").value;
  const el = $("localCtx");
  if (!model) { el.textContent = ""; return; }
  const ctx = await getContextLength({ baseUrl: $("localBaseUrl").value.trim(), apiKey: $("localApiKey").value.trim(), model });
  if (!ctx) {
    el.textContent = "讀不到這個模型目前載入的 context 長度（模型可能尚未載入）。整理時若遇到 context 不足，會自動縮小分段重試。";
    return;
  }
  const chars = charsForContext(ctx.tokens);
  const minutes = Math.max(1, Math.round(chars / 900)); // ~150 words/min × ~6 chars/word
  el.textContent = `目前載入的 context：${ctx.tokens} tokens（${ctx.source}）→ 每段約 ${chars} 字元，約 ${minutes} 分鐘的會議。` +
    (ctx.tokens < 16384 ? " 建議在 LM Studio 載入模型時把 Context Length 調到 16384 以上，分段較少、整理品質較好。" : "");
}

// Sends a short test clip with the settings currently on the form (saved or not).
$("testStt").onclick = async () => {
  const out = $("sttResult");
  const settings = {
    sttBaseUrl: $("sttBaseUrl").value.trim(),
    sttModel: $("sttModel").value.trim(),
    sttApiKey: $("sttApiKey").value.trim(),
  };
  out.textContent = "測試中…（本機模型第一次可能需要載入，請稍候）";
  try {
    if (!(await ensureHostPermission(settings.sttBaseUrl))) throw new Error("未授權存取該位址。");
    let blob = testWav(), filename = "test.wav";
    if ($("sttFormat").value === "webm") {
      blob = await recordWebm(blob);
      filename = "test.webm";
    }
    const t0 = Date.now();
    const text = await transcribeClip({ settings, blob, filename, signal: AbortSignal.timeout(120000) });
    out.textContent = `✓ 語音辨識可以使用（${((Date.now() - t0) / 1000).toFixed(1)} 秒）。測試音是一段純音，伺服器回應：「${text || "（空白，正常）"}」。記得按「儲存」。`;
  } catch (e) {
    out.textContent = e.name === "TimeoutError" ? "✗ 等了 2 分鐘沒有回應。" : `✗ ${e.message}`;
  }
};

// Re-encode the WAV test clip as webm/opus, the format MediaRecorder produces.
async function recordWebm(wav) {
  const ctx = new AudioContext();
  const buf = await ctx.decodeAudioData(await wav.arrayBuffer());
  const dest = ctx.createMediaStreamDestination();
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(dest);
  const rec = new MediaRecorder(dest.stream, { mimeType: "audio/webm;codecs=opus" });
  const parts = [];
  rec.ondataavailable = (e) => parts.push(e.data);
  const done = new Promise((r) => (rec.onstop = r));
  rec.start();
  src.start();
  src.onended = () => rec.stop();
  await done;
  ctx.close();
  return new Blob(parts, { type: "audio/webm" });
}

$("loadModels").onclick = refreshLocalModels;
$("localModel").addEventListener("change", showContext);
$("localBaseUrl").addEventListener("change", refreshLocalModels);
$("localApiKey").addEventListener("change", refreshLocalModels);
$("llmProvider").addEventListener("change", () => { if ($("llmProvider").value === "local") refreshLocalModels(); });

let dirty = false;
document.querySelectorAll("input, select").forEach((el) => el.addEventListener("change", () => {
  dirty = true;
  $("saved").textContent = "有尚未儲存的變更";
}));
document.querySelectorAll("[data-stt], [data-llm]").forEach((b) => b.addEventListener("click", () => {
  dirty = true;
  $("saved").textContent = "有尚未儲存的變更";
}));
window.addEventListener("beforeunload", (e) => { if (dirty) e.preventDefault(); });

$("save").onclick = async () => {
  const settings = {};
  for (const f of fields) {
    const v = $(f).value.trim();
    settings[f] = typeof DEFAULT_SETTINGS[f] === "number" ? Number(v) : v;
  }
  try {
    for (const url of [settings.sttBaseUrl, settings.llmProvider === "local" && settings.localBaseUrl].filter(Boolean)) {
      if (!(await ensureHostPermission(url))) { $("saved").textContent = `未授權存取 ${url}，未儲存。`; return; }
    }
  } catch {
    $("saved").textContent = "API 位址格式不正確。";
    return;
  }
  await chrome.storage.local.set({ settings });
  dirty = false;
  $("saved").textContent = "已儲存 ✓";
  setTimeout(() => ($("saved").textContent = ""), 2000);
};
