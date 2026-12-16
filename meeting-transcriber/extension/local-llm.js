// Local LLM backend: any OpenAI-compatible /chat/completions server
// (Ollama, LM Studio, llama.cpp llama-server, vLLM, LocalAI, Jan …).
import { SYSTEM, SUMMARY_TASK, CLEAN_TASK, NOTES_TASK, MERGE_INTRO, userPrompt } from "./prompts.js";

class LocalLLMError extends Error {}

function headers(apiKey) {
  const h = { "Content-Type": "application/json" };
  if (apiKey) h.Authorization = `Bearer ${apiKey}`;
  return h;
}

function explainHttp(status, body, baseUrl) {
  if (status === 403 && /11434/.test(baseUrl)) {
    return "Ollama 拒絕了來自擴充功能的請求（403）。請設定環境變數 OLLAMA_ORIGINS=chrome-extension://* 後重新啟動 Ollama（見 README）。";
  }
  if (status === 404) return `找不到模型或 API 路徑（404）：${body.slice(0, 200)}。請確認模型名稱與 API 位址（通常結尾是 /v1）。`;
  return `本機模型伺服器回應 HTTP ${status}：${body.slice(0, 300)}`;
}

async function request(baseUrl, path, init) {
  const url = `${baseUrl.replace(/\/+$/, "")}${path}`;
  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new LocalLLMError(`無法連到 ${url}。請確認本機模型伺服器已啟動、位址與埠號正確。`);
  }
  if (!res.ok) throw new LocalLLMError(explainHttp(res.status, await res.text().catch(() => ""), baseUrl));
  return res;
}

export async function listModels({ baseUrl, apiKey }) {
  const res = await request(baseUrl, "/models", { headers: headers(apiKey) });
  const data = await res.json();
  return (data.data || []).map((m) => m.id).sort();
}

// Hides <think>…</think> reasoning that models such as Qwen3 / DeepSeek-R1 put in the content.
function thinkFilter(onText) {
  let raw = "";
  let shown = 0;
  return (delta) => {
    raw += delta;
    const visible = raw
      .replace(/<think>[\s\S]*?<\/think>\s*/g, "")
      .replace(/<think>[\s\S]*$/, "")
      .replace(/<(t(h(i(n(k)?)?)?)?)?$/, "") // a tag that is still arriving
      .replace(/^\s+/, "");
    if (visible.length > shown) {
      onText(visible.slice(shown));
      shown = visible.length;
    }
  };
}

/** Streams one chat completion; returns { text, finishReason }. */
async function chat({ baseUrl, apiKey, model, prompt, onText, signal }) {
  const res = await request(baseUrl, "/chat/completions", {
    method: "POST",
    headers: headers(apiKey),
    signal,
    body: JSON.stringify({
      model,
      stream: true,
      temperature: 0.3,
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: prompt },
      ],
    }),
  });
  let text = "";
  let finishReason = null;
  const emit = thinkFilter((d) => { text += d; onText?.(d); });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      const m = line.match(/^data:\s*(.*)$/);
      if (!m || m[1] === "[DONE]" || !m[1]) continue;
      let evt;
      try { evt = JSON.parse(m[1]); } catch { continue; }
      if (evt.error) throw new LocalLLMError(`本機模型錯誤：${evt.error.message || JSON.stringify(evt.error)}`);
      const choice = evt.choices?.[0];
      if (choice?.delta?.content) emit(choice.delta.content);
      if (choice?.finish_reason) finishReason = choice.finish_reason;
    }
  }
  return { text, finishReason };
}

// Split on line boundaries so each part stays under maxChars (timestamps stay with their text).
function splitTranscript(transcript, maxChars) {
  if (!maxChars || transcript.length <= maxChars) return [transcript];
  const parts = [];
  let cur = "";
  for (const line of transcript.split("\n")) {
    if (cur && cur.length + line.length + 1 > maxChars) { parts.push(cur); cur = ""; }
    cur += (cur ? "\n" : "") + line;
  }
  if (cur) parts.push(cur);
  return parts;
}

/**
 * Same contract as the Claude summarize(); long transcripts are processed in parts so they fit
 * the (often small) context window of a local model.
 */
export async function summarizeLocal({ baseUrl, apiKey, model, language, mode, title, transcript, chunkChars, onText, onStatus, signal }) {
  const parts = splitTranscript(transcript, Number(chunkChars) || 0);
  let truncated = false;
  const track = (r) => { if (r.finishReason === "length") truncated = true; return r; };
  const base = { baseUrl, apiKey, model, signal };

  if (mode === "clean") {
    for (let i = 0; i < parts.length; i++) {
      if (parts.length > 1) onStatus?.(`清理第 ${i + 1}/${parts.length} 部分…`);
      if (i > 0) onText("\n\n");
      track(await chat({ ...base, prompt: userPrompt({ title, body: parts[i], task: CLEAN_TASK }), onText }));
    }
    return { truncated, model, parts: parts.length };
  }

  if (parts.length === 1) {
    track(await chat({ ...base, prompt: userPrompt({ title, body: transcript, task: SUMMARY_TASK, language }), onText }));
    return { truncated, model, parts: 1 };
  }

  // Map: notes per part. Reduce: one structured summary from all notes.
  const notes = [];
  for (let i = 0; i < parts.length; i++) {
    onStatus?.(`逐字稿較長，分段整理中：第 ${i + 1}/${parts.length} 部分…`);
    const r = track(await chat({ ...base, prompt: userPrompt({ title, body: parts[i], task: NOTES_TASK }) }));
    notes.push(`### Part ${i + 1}\n${r.text.trim()}`);
  }
  onStatus?.("合併各部分，產生最終整理…");
  const prompt = `${MERGE_INTRO}\n\n` + userPrompt({ title, body: notes.join("\n\n"), task: SUMMARY_TASK, language, tag: "notes" });
  track(await chat({ ...base, prompt, onText }));
  return { truncated, model, parts: parts.length };
}

export function describeLocalError(e) {
  if (e?.name === "AbortError") return "已取消。";
  return e?.message || String(e);
}
