import { getSettings } from "./settings.js";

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

function setBadge(on) {
  chrome.action.setBadgeText({ text: on ? "REC" : "" });
  chrome.action.setBadgeBackgroundColor({ color: "#d93025" });
}

async function startCapture(tab) {
  const settings = await getSettings();
  if (!settings.sttBaseUrl) throw new Error("請先到「設定」填入語音辨識 API 位址。");
  if (/api\.openai\.com/.test(settings.sttBaseUrl) && !settings.sttApiKey) {
    throw new Error("使用 OpenAI 語音辨識需要 API key，請到「設定」填入。");
  }
  const { state } = await chrome.storage.local.get("state");
  if (state?.recording) throw new Error("已經在錄製中。");

  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  await ensureOffscreen();

  const startedAt = Date.now();
  await update(() => ({
    state: { recording: true, tabId: tab.id, tabTitle: tab.title || "", startedAt, pending: 0, error: "" },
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
    await update(({ state }) => ({ state: { ...state, recording: false, pending: 0 } }));
    setBadge(false);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== "background") return;
  (async () => {
    switch (msg.type) {
      case "start":
        await startCapture(msg.tab);
        return { ok: true };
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
      case "pending":
        await update(({ state }) => ({ state: { ...state, pending: msg.pending } }));
        return { ok: true };
      case "error":
        await update(({ state }) => ({ state: { ...state, error: msg.error } }));
        return { ok: true };
      case "stopped":
        await update(({ state }) => ({ state: { ...state, recording: false, pending: 0, stoppedAt: Date.now() } }));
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
    await update(({ state }) => ({ state: { ...state, recording: false, pending: 0 } }));
    setBadge(false);
  }
});
