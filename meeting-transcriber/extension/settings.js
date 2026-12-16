// Shared defaults for every extension page.
export const DEFAULT_SETTINGS = {
  sttApiKey: "",
  sttBaseUrl: "https://api.openai.com/v1",
  sttModel: "gpt-4o-transcribe",
  chunkSeconds: 20,
  silenceThreshold: 0.004,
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
