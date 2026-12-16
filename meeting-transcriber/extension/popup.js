import { getSettings, fmtTime } from "./settings.js";

const $ = (id) => document.getElementById(id);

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

async function render() {
  const { state = {}, segments = [] } = await chrome.storage.local.get(["state", "segments"]);
  const settings = await getSettings();
  $("start").hidden = !!state.recording;
  $("stop").hidden = !state.recording;
  if (state.recording) {
    $("status").innerHTML = "";
    const dot = document.createElement("span");
    dot.className = "dot";
    $("status").append(dot, `錄製中 ${fmtTime(Date.now() - state.startedAt)}・${segments.length} 段`);
  } else if (!settings.sttApiKey) {
    $("status").textContent = "尚未設定語音辨識 API key，請先按「設定」。";
  } else {
    $("status").textContent = "在會議分頁按「開始」即可擷取該分頁聲音。";
  }
  $("error").textContent = state.error || "";
}

$("start").onclick = async () => {
  $("error").textContent = "";
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || /^(chrome|edge|about|chrome-extension):/.test(tab.url || "")) {
    $("error").textContent = "請先切到會議所在的網頁分頁（Meet / Teams / Zoom 網頁版 / YouTube 等）。";
    return;
  }
  const res = await chrome.runtime.sendMessage({ target: "background", type: "start", tab: { id: tab.id, title: tab.title } });
  if (!res?.ok) { $("error").textContent = res?.error || "無法開始擷取"; return; }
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
