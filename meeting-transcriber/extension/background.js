import { getSettings } from "./settings.js";
import { testWav, transcribeClip } from "./stt.js";

const OFFSCREEN_URL = "offscreen.html";

// Serialize storage writes so segments from quick successive messages don't clobber each other.
let writeChain = Promise.resolve();
function update(fn) {
  writeChain = writeChain.then(async () => {
    const data = await chrome.storage.local.get(["state", "segments"]);
    const patch = await fn({ state: data.state || {}, segments: data.segments || [] });
    if (patch) await chrome.storage.local.set(patch);
  }).catch((e) => console.error(e));
  return writeChain;
}

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["USER_MEDIA"],
    justification: "Record tab audio for meeting transcription",
  });
}

async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument();
}

function setBadge(on, finishing = false) {
  chrome.action.setBadgeText({ text: on ? (finishing ? "…" : "REC") : "" });
  chrome.action.setBadgeBackgroundColor({ color: finishing ? "#e37400" : "#d93025" });
}

/**
 * Pre-flight check before recording: sends a short test clip to the speech-to-text server
 * (proves it is running, has the transcription API, knows the model and accepts the audio).
 * The local LLM is only checked for a warning, since it isn't needed until summarizing.
 */
const LOCAL_SPEECH_SERVERS = [
  { name: "whisper.cpp", patch: { sttBaseUrl: "http://localhost:8178/v1", sttModel: "whisper-1", sttApiKey: "" } },
  { name: "Speaches", patch: { sttBaseUrl: "http://localhost:8000/v1", sttApiKey: "" } },
];

async function findLocalSpeechServer(settings) {
  const current = (settings.sttBaseUrl || "").replace(/\/+$/, "");
  for (const c of LOCAL_SPEECH_SERVERS) {
    if (c.patch.sttBaseUrl === current) continue;
    try {
      await transcribeClip({ settings: { ...settings, ...c.patch }, blob: testWav(1), filename: "check.wav", signal: AbortSignal.timeout(60000) });
      return { name: c.name, sttBaseUrl: c.patch.sttBaseUrl, patch: c.patch };
    } catch {
      // not running / not a speech server: try the next one
    }
  }
  return null;
}

async function preflight(settings) {
  const warnings = [];
  try {
    try {
      await transcribeClip({ settings, blob: testWav(1), filename: "check.wav", signal: AbortSignal.timeout(90000) });
    } catch (e) {
      // Saved address unreachable: try the local speech servers this project sets up, and
      // switch to the first one that works (saved, so the settings page shows it too).
      if (e.status !== 0) throw e;
      const found = await findLocalSpeechServer(settings);
      if (!found) throw e;
      warnings.push(`語音辨識原本設定的 ${settings.sttBaseUrl} 連不上，已自動改用 ${found.sttBaseUrl}（${found.name}），並存入設定。`);
      Object.assign(settings, found.patch);
      const { settings: saved = {} } = await chrome.storage.local.get("settings");
      await chrome.storage.local.set({ settings: { ...saved, ...found.patch } });
    }
  } catch (e) {
    const msg = e.name === "TimeoutError"
      ? "語音辨識伺服器 90 秒內沒有回應。可能正在載入模型，請稍後再按一次「開始」。"
      : e.message;
    return { ok: false, error: `錄音前檢查：語音辨識無法使用，尚未開始錄音。\n${msg}` };
  }
  if (settings.llmProvider === "local" && settings.localBaseUrl) {
    try {
      const base = settings.localBaseUrl.replace(/\/+$/, "");
      const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(4000) });
      const ids = res.ok ? ((await res.json()).data || []).map((m) => m.id) : [];
      if (!res.ok) warnings.push(`整理用的本機 LLM 回應 HTTP ${res.status}。`);
      else if (settings.localModel && !ids.includes(settings.localModel)) {
        warnings.push(`整理用的模型「${settings.localModel}」不在伺服器上，整理前請到設定重新選擇。`);
      }
    } catch {
      warnings.push(`整理用的本機 LLM（${settings.localBaseUrl}）目前連不上；錄音不受影響，整理前請啟動它。`);
    }
  }
  return { ok: true, warnings };
}

async function startCapture(tab) {
  const settings = await getSettings();
  if (!settings.sttBaseUrl) throw new Error("請先到「設定」填入語音辨識 API 位址。");
  if (/api\.openai\.com/.test(settings.sttBaseUrl) && !settings.sttApiKey) {
    throw new Error("使用 OpenAI 語音辨識需要 API key，請到「設定」填入。");
  }
  const { state } = await chrome.storage.local.get("state");
  if (state?.recording || (await hasOffscreen())) {
    throw new Error(state?.progress?.phase === "recording" ? "已經在錄製中。" : "上一場還在轉換逐字稿，請等「全部完成」後再開始。");
  }

  // Check first: a tab-capture stream id is only valid for a few seconds.
  const check = await preflight(settings);
  if (!check.ok) throw new Error(check.error);

  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  await ensureOffscreen();

  const startedAt = Date.now();
  await update(() => ({
    state: { recording: true, tabId: tab.id, tabTitle: tab.title || "", startedAt, error: "",
             warnings: check.warnings,
             progress: { phase: "recording", recorded: 0, silent: 0, done: 0, failed: 0, queued: 0, doneUntilMs: 0 } },
    segments: [],
    summary: { text: "", mode: "", updatedAt: 0 },
  }));
  setBadge(true);
  await chrome.runtime.sendMessage({ target: "offscreen", type: "start", streamId, settings, startedAt });
}

async function stopCapture() {
  if (await hasOffscreen()) {
    await chrome.runtime.sendMessage({ target: "offscreen", type: "stop" });
  } else {
    await update(({ state }) => ({ state: { ...state, recording: false, progress: { ...(state.progress || {}), phase: "done" } } }));
    setBadge(false);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== "background") return;
  (async () => {
    switch (msg.type) {
      case "start":
        await startCapture(msg.tab);
        return { ok: true, warnings: (await chrome.storage.local.get("state")).state?.warnings || [] };
      case "stop":
        await stopCapture();
        return { ok: true };
      case "segment":
        await update(({ segments }) => {
          segments.push(msg.segment);
          segments.sort((a, b) => a.index - b.index);
          return { segments };
        });
        return { ok: true };
      case "progress":
        await update(({ state }) => ({
          state: {
            ...state,
            progress: msg.progress,
            // when recording ended (transcription may keep going after this)
            recordingEndedAt: msg.progress.phase !== "recording" ? state.recordingEndedAt || Date.now() : undefined,
          },
        }));
        if (msg.progress.phase !== "done") setBadge(true, msg.progress.phase !== "recording");
        return { ok: true };
      case "retry":
      case "abort":
      case "finish":
        if (await hasOffscreen()) await chrome.runtime.sendMessage({ target: "offscreen", type: msg.type });
        return { ok: true };
      case "error":
        await update(({ state }) => ({ state: { ...state, error: msg.error } }));
        return { ok: true };
      case "stopped":
        await update(({ state }) => ({ state: { ...state, recording: false, stoppedAt: Date.now(), recordingEndedAt: state.recordingEndedAt || Date.now(),
                   progress: { ...(state.progress || {}), phase: "done", queued: 0, current: null, failedList: [] } } }));
        setBadge(false);
        await closeOffscreen();
        return { ok: true };
    }
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: e.message || String(e) }));
  return true;
});

// If the service worker restarted after Chrome was closed mid-recording, clear the stale flag.
chrome.runtime.onStartup.addListener(async () => {
  if (!(await hasOffscreen())) {
    await update(({ state }) => ({ state: { ...state, recording: false, progress: { ...(state.progress || {}), phase: "done" } } }));
    setBadge(false);
  }
});
