import { getSettings, fmtTime } from "./settings.js";

const $ = (id) => document.getElementById(id);
$("ver").textContent = `v${chrome.runtime.getManifest().version}`;

async function openViewer() {
  const url = chrome.runtime.getURL("viewer.html");
  const [existing] = await chrome.tabs.query({ url });
  if (existing) {
    await chrome.windows.update(existing.windowId, { focused: true });
    await chrome.tabs.update(existing.id, { active: true });
  } else {
    await chrome.windows.create({ url, type: "popup", width: 520, height: 760 });
  }
}

let checking = false;

async function render() {
  if (checking) return; // keep the "checking" message until the check finishes
  const { state = {}, segments = [] } = await chrome.storage.local.get(["state", "segments"]);
  const settings = await getSettings();
  const p = state.progress || {};
  const phase = state.recording ? p.phase || "recording" : "idle";
  $("start").hidden = state.recording;
  $("stop").hidden = phase !== "recording";
  $("status").replaceChildren();
  if (phase === "recording") {
    const dot = document.createElement("span");
    dot.className = "dot";
    $("status").append(dot, `錄音中 ${fmtTime(Date.now() - state.startedAt)}・已轉換 ${p.done || 0} 段` +
      (p.remaining ? `・待轉換 ${p.remaining} 段` : "") + (p.waiting ? "・⚠️ 語音伺服器沒有回應，重試中" : ""));
  } else if (phase === "finishing") {
    $("status").textContent = `⏳ 已停止錄音，正在轉換剩餘 ${p.remaining || 0} 段…` + (p.waiting ? "（⚠️ 語音伺服器沒有回應，重試中）" : "");
  } else if (phase === "attention") {
    $("status").textContent = `⚠️ 有 ${p.failed} 段轉換失敗，請到逐字稿面板處理。`;
  } else if (state.startedAt && state.stoppedAt) {
    $("status").textContent = `✅ 全部完成，共 ${segments.length} 段逐字稿。`;
  } else if (!settings.sttBaseUrl) {
    $("status").textContent = "尚未設定語音辨識伺服器，請先按「設定」。";
  } else {
    $("status").textContent = "在會議分頁按「開始」即可擷取該分頁聲音。";
  }
  $("error").textContent = phase === "idle" ? "" : state.error || "";
}

$("start").onclick = async () => {
  $("error").textContent = "";
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || /^(chrome|edge|about|chrome-extension):/.test(tab.url || "")) {
    $("error").textContent = "請先切到會議所在的網頁分頁（Meet / Teams / Zoom 網頁版 / YouTube 等）。";
    return;
  }
  checking = true;
  $("start").disabled = true;
  $("status").textContent = "🔍 正在檢查語音辨識伺服器…（模型第一次載入可能要等一下）";
  const res = await chrome.runtime.sendMessage({ target: "background", type: "start", tab: { id: tab.id, title: tab.title } });
  checking = false;
  $("start").disabled = false;
  if (!res?.ok) { render(); $("error").textContent = res?.error || "無法開始擷取"; return; }
  await openViewer();
  render();
};
$("stop").onclick = async () => {
  await chrome.runtime.sendMessage({ target: "background", type: "stop" });
  render();
};
$("viewer").onclick = openViewer;
$("options").onclick = () => chrome.runtime.openOptionsPage();

chrome.storage.onChanged.addListener(render);
setInterval(render, 1000);
render();
