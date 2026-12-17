import { DEFAULT_SETTINGS, getSettings } from "./settings.js";
import { listModels } from "./local-llm.js";

const fields = Object.keys(DEFAULT_SETTINGS);
const $ = (id) => document.getElementById(id);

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

(async () => {
  fill(await getSettings());
  toggleProvider();
})();

$("llmProvider").onchange = toggleProvider;
document.querySelectorAll("[data-stt]").forEach((b) => (b.onclick = () => fill(STT_PRESETS[b.dataset.stt])));
document.querySelectorAll("[data-llm]").forEach((b) => (b.onclick = () => fill(LLM_PRESETS[b.dataset.llm])));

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
    $("sttTest").textContent = `✗ ${e.message}`;
  }
};

$("loadModels").onclick = async () => {
  const baseUrl = $("localBaseUrl").value.trim();
  $("localTest").textContent = "連線中…";
  try {
    if (!(await ensureHostPermission(baseUrl))) throw new Error("未授權存取該位址。");
    const models = await listModels({ baseUrl, apiKey: $("localApiKey").value.trim() });
    $("localModels").replaceChildren(...models.map((id) => Object.assign(document.createElement("option"), { value: id })));
    if (!$("localModel").value && models.length) $("localModel").value = models[0];
    $("localTest").textContent = models.length
      ? `✓ 連線成功，找到 ${models.length} 個模型：${models.join("、")}`
      : "✓ 連線成功，但伺服器沒有回報任何模型（請先下載／載入模型）。";
  } catch (e) {
    $("localTest").textContent = `✗ ${e.message}`;
  }
};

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
  $("saved").textContent = "已儲存 ✓";
  setTimeout(() => ($("saved").textContent = ""), 2000);
};
