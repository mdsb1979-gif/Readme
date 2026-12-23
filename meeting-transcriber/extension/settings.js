// Shared defaults for every extension page.
export const DEFAULT_SETTINGS = {
  // Speech-to-text: any OpenAI-compatible /audio/transcriptions server (local or cloud).
  sttBaseUrl: "http://localhost:8178/v1", // whisper.cpp via mac/start-whisper.sh
  sttModel: "whisper-1",
  sttApiKey: "",
  sttFormat: "wav", // "wav" (converted, most compatible) or "webm" (as recorded)
  chunkSeconds: 20,
  silenceThreshold: 0.004,
  // Organizing: "local" = OpenAI-compatible chat server (Ollama, LM Studio, llama.cpp…), "claude" = Anthropic API.
  llmProvider: "local",
  localBaseUrl: "http://localhost:1234/v1", // LM Studio
  localModel: "",
  localApiKey: "",
  localChunkChars: 0, // 0 = automatic, from the model's loaded context length
  anthropicApiKey: "",
  claudeModel: "claude-opus-5-5",
  summaryLanguage: "zh-TW",
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

export function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}
