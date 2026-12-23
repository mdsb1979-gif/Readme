import { getSettings, fmtTime } from "./settings.js";
import { summarizeLocal, describeLocalError } from "./local-llm.js";

// The Claude bundle (~450 KB) is loaded only when Claude is selected.
const loadClaude = () => import("./lib/summarize.js");

const $ = (id) => document.getElementById(id);
let segments = [];
let state = {};
let summary = { text: "", mode: "" };
let controller = null;

// ---------- rendering ----------
function transcriptText() {
  return segments.map((s) => `[${fmtTime(s.t)}] ${s.text}`).join("\n");
}

function renderTranscript() {
  const box = $("transcript");
  if (!segments.length) {
    box.innerHTML = `<p class="empty">${state.recording ? "正在聆聽，第一段文字約在 20–30 秒後出現…" : "尚無逐字稿。到會議分頁點擴充功能圖示 →「開始擷取此分頁」。"}</p>`;
    return;
  }
  box.replaceChildren(
    ...segments.map((s) => {
      const p = document.createElement("p");
      p.className = "seg";
      const time = document.createElement("time");
      time.textContent = fmtTime(s.t);
      p.append(time, s.text);
      return p;
    }),
  );
  if ($("autoscroll").checked && !$("transcriptPane").hidden) {
    document.querySelector("main").scrollTop = 1e9;
  }
}

function renderStatus() {
  $("title").textContent = state.tabTitle || "會議逐字稿";
  const p = state.progress;
  const work = $("work");
  if (!p || !state.startedAt) { work.hidden = true; $("summaryNote").hidden = true; return; }
  work.hidden = false;
  const phase = p.phase || (state.recording ? "recording" : "done");
  work.dataset.phase = phase;
  const now = Date.now();
  const elapsed = (phase === "recording" ? now : state.recordingEndedAt || state.stoppedAt || now) - state.startedAt;
  const processed = p.done + p.failed;
  const remaining = p.remaining || 0;
  const words = segments.reduce((n, s) => n + s.text.split(/\s+/).length, 0);

  const titles = {
    recording: `● 錄音中 ${fmtTime(elapsed)}`,
    finishing: `⏳ 已停止錄音，正在轉換剩餘 ${remaining} 段，請稍候…`,
    attention: `⚠️ 轉換結束，但有 ${p.failed} 段失敗`,
    done: `✅ 全部完成：錄音 ${fmtTime(elapsed)}，共 ${segments.length} 段逐字稿・約 ${words} 字`,
  };
  $("phase").textContent = titles[phase];
  if (phase === "recording") {
    const lv = document.createElement("span");
    lv.className = "level";
    lv.title = "目前分頁音量";
    lv.innerHTML = `<div style="width:${Math.min(100, Math.round((p.level || 0) * 600))}%"></div>`;
    $("phase").append(lv);
  }

  const pct = phase === "done" ? 100 : processed + remaining ? Math.round((processed / (processed + remaining)) * 100) : 0;
  $("meter").style.width = `${pct}%`;

  const parts = [];
  if (phase === "recording" && p.recordingIndex != null) parts.push(`正在錄第 ${p.recordingIndex + 1} 段`);
  parts.push(`已錄完 ${p.recorded} 段`, `已轉換 ${p.done} 段`);
  if (p.queued) parts.push(`排隊中 ${p.queued} 段`);
  if (p.current) parts.push(`正在轉換第 ${p.current.index + 1} 段（${Math.round((now - p.current.sentAt) / 1000)} 秒）`);
  if (p.silent) parts.push(`靜音略過 ${p.silent} 段`);
  if (p.failed) parts.push(`失敗 ${p.failed} 段`);
  $("counts").textContent = parts.join("・");

  if (phase === "recording" || phase === "finishing") {
    const lag = Math.max(0, elapsed - (p.doneUntilMs || 0));
    $("lag").textContent = `逐字稿已轉換到 ${fmtTime(p.doneUntilMs || 0)}` +
      (phase === "recording" ? `（落後即時約 ${Math.round(lag / 1000)} 秒，正常約為一段的長度）` : "");
  } else if (phase === "done") {
    $("lag").textContent = "可以安全地整理或下載了。";
  } else {
    $("lag").textContent = "可以重試失敗的段落（例如語音伺服器重新啟動後），或略過它們。";
  }

  const sw = state.warnings || [];
  $("startWarn").hidden = !sw.length || phase === "done";
  $("startWarn").textContent = sw.map((x) => `⚠️ ${x}`).join("\n");

  const w = p.waiting;
  $("waitWarn").hidden = !w;
  if (w) {
    $("waitWarn").textContent =
      `⚠️ 語音辨識伺服器沒有回應（已 ${Math.round((now - w.since) / 1000)} 秒，第 ${w.attempt} 次重試），會持續重試約 3 分鐘，後面的段落會先排隊、不會遺失。` +
      `請檢查 whisper.cpp 的終端機視窗是否還開著、是否出現錯誤；伺服器恢復後會自動繼續。`;
  }

  const fl = p.failedList || [];
  $("failedList").hidden = !fl.length;
  $("failedList").replaceChildren(...fl.map((f) => {
    const li = document.createElement("li");
    li.textContent = `第 ${f.index + 1} 段（${fmtTime(f.startMs)}–${fmtTime(f.endMs)}）：${f.error || "失敗"}`;
    return li;
  }));

  $("stop").hidden = phase !== "recording";
  $("abort").hidden = phase !== "finishing";
  $("retry").hidden = phase !== "attention";
  $("skip").hidden = phase !== "attention";
  $("clear").disabled = !!state.recording;
  $("error").textContent = phase === "done" ? "" : state.error || "";

  // Warn when summarizing before the transcript is complete.
  const note = $("summaryNote");
  note.hidden = phase === "done";
  note.textContent = phase === "recording"
    ? "錄音還在進行中：現在整理只會包含目前已轉換的部分。"
    : phase === "finishing"
      ? "逐字稿還在轉換中：建議等上方顯示「全部完成」後再整理。"
      : "有段落轉換失敗：整理結果會缺少那些時間的內容。";
}

// Small, safe Markdown renderer (headings, lists, bold, paragraphs) — text is escaped first.
function mdToHtml(md) {
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
  let html = "", inList = false;
  for (const line of md.split("\n")) {
    const li = line.match(/^\s*(?:[-*]|\d+\.)\s+(.*)/);
    if (li) { if (!inList) { html += "<ul>"; inList = true; } html += `<li>${inline(li[1])}</li>`; continue; }
    if (inList) { html += "</ul>"; inList = false; }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) html += `<h${Math.min(h[1].length + 1, 4)}>${inline(h[2])}</h${Math.min(h[1].length + 1, 4)}>`;
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  return html + (inList ? "</ul>" : "");
}

function renderSummary() {
  $("summary").innerHTML = summary.text ? mdToHtml(summary.text) : '<p class="empty">按上方按鈕整理目前的逐字稿（錄製中也可以先整理一次）。</p>';
}

async function load() {
  const data = await chrome.storage.local.get(["state", "segments", "summary"]);
  state = data.state || {};
  segments = data.segments || [];
  if (!controller) summary = data.summary || summary;
  renderStatus();
  renderTranscript();
  if (!controller) renderSummary();
}

chrome.storage.onChanged.addListener(load);
setInterval(renderStatus, 1000);
load();

// ---------- tabs ----------
document.querySelectorAll(".tabs button").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
    $("transcriptPane").hidden = b.dataset.tab !== "transcript";
    $("summaryPane").hidden = b.dataset.tab !== "summary";
  };
});

// ---------- actions ----------
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function baseName() {
  const d = new Date(state.startedAt || Date.now());
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
  const title = (state.tabTitle || "meeting").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 60);
  return `${stamp} ${title}`;
}
async function flash(btn, text) {
  const old = btn.textContent; btn.textContent = text; setTimeout(() => (btn.textContent = old), 1200);
}

const bg = (type) => chrome.runtime.sendMessage({ target: "background", type });
$("stop").onclick = () => bg("stop");
$("retry").onclick = () => bg("retry");
$("skip").onclick = () => bg("finish");
$("abort").onclick = () => {
  if (confirm("確定放棄還沒轉換的段落？那些時間的內容將不會出現在逐字稿中。")) bg("abort");
};
$("copy").onclick = async () => { await navigator.clipboard.writeText(transcriptText()); flash($("copy"), "已複製 ✓"); };
$("dlTxt").onclick = () => download(`${baseName()} transcript.txt`, transcriptText(), "text/plain");
$("dlMd").onclick = () => {
  const d = new Date(state.startedAt || Date.now());
  let md = `# ${state.tabTitle || "Meeting"}\n\n日期：${d.toLocaleString()}\n\n`;
  if (summary.text) md += `${summary.text}\n\n---\n\n`;
  md += `## English transcript\n\n${segments.map((s) => `**[${fmtTime(s.t)}]** ${s.text}`).join("\n\n")}\n`;
  download(`${baseName()}.md`, md, "text/markdown");
};
$("clear").onclick = async () => {
  if (state.recording) return alert("請等錄音與轉換全部完成後再清除。");
  if (!confirm("確定清除目前的逐字稿與整理結果？（建議先下載）")) return;
  await chrome.storage.local.set({ segments: [], summary: { text: "", mode: "" }, state: { recording: false } });
};
$("copySummary").onclick = async () => { await navigator.clipboard.writeText(summary.text || ""); flash($("copySummary"), "已複製 ✓"); };
$("cancel").onclick = () => controller?.abort();

async function run(mode) {
  const settings = await getSettings();
  const local = settings.llmProvider !== "claude";
  if (local && !settings.localModel) { $("summaryStatus").textContent = "請先到設定選擇本機模型。"; return; }
  if (!local && !settings.anthropicApiKey) { $("summaryStatus").textContent = "請先到設定填入 Anthropic API key。"; return; }
  if (!segments.length) { $("summaryStatus").textContent = "目前沒有逐字稿可整理。"; return; }
  controller = new AbortController();
  summary = { text: "", mode };
  ["runSummary", "runClean"].forEach((id) => ($(id).disabled = true));
  $("cancel").hidden = false;
  const modelName = local ? settings.localModel : settings.claudeModel;
  $("summaryStatus").textContent = `整理中（${modelName}）${local ? "，本機模型速度取決於你的電腦，長會議可能要數分鐘" : ""}…`;
  renderSummary();
  const common = {
    language: settings.summaryLanguage,
    mode,
    title: state.tabTitle,
    transcript: transcriptText(),
    signal: controller.signal,
    onText: (delta) => { summary.text += delta; renderSummary(); },
  };
  let describe = describeLocalError;
  try {
    let result;
    if (local) {
      result = await summarizeLocal({
        ...common,
        baseUrl: settings.localBaseUrl,
        apiKey: settings.localApiKey,
        model: settings.localModel,
        chunkChars: settings.localChunkChars,
        onReset: () => { summary.text = ""; renderSummary(); },
        onStatus: (t) => ($("summaryStatus").textContent = t),
      });
    } else {
      const claude = await loadClaude();
      describe = claude.describeError;
      result = await claude.summarize({ ...common, apiKey: settings.anthropicApiKey, model: settings.claudeModel });
    }
    $("summaryStatus").textContent =
      `完成（${result.model}，依據 ${segments.length} 段逐字稿${result.parts > 1 ? `，分 ${result.parts} 部分處理` : ""}` +
      `${result.contextTokens ? `，模型 context ${result.contextTokens} tokens` : ""}）` +
      (result.truncated ? "・有輸出達到長度上限，內容可能不完整" : "");
    await chrome.storage.local.set({ summary: { ...summary, updatedAt: Date.now() } });
  } catch (e) {
    $("summaryStatus").textContent = describe(e);
  } finally {
    controller = null;
    ["runSummary", "runClean"].forEach((id) => ($(id).disabled = false));
    $("cancel").hidden = true;
  }
}
$("runSummary").onclick = () => run("summary");
$("runClean").onclick = () => run("clean");
