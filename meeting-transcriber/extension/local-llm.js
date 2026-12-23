// Local LLM backend: any OpenAI-compatible /chat/completions server
// (Ollama, LM Studio, llama.cpp llama-server, vLLM, LocalAI, Jan …).
import { SYSTEM, SUMMARY_TASK, CLEAN_TASK, NOTES_TASK, MERGE_INTRO, MERGE_NOTES_TASK, userPrompt } from "./prompts.js";

class LocalLLMError extends Error {}

// Messages servers use when the prompt doesn't fit the loaded context window
// (LM Studio: "The number of tokens to keep from the initial prompt is greater than the context length").
const CONTEXT_ERROR = /context (length|window|size)|tokens to keep|n_ctx|maximum context|too many tokens|prompt is too long|exceeds? (the )?(available )?context/i;
export const isContextError = (e) => CONTEXT_ERROR.test(e?.message || "");

function headers(apiKey) {
  const h = { "Content-Type": "application/json" };
  if (apiKey) h.Authorization = `Bearer ${apiKey}`;
  return h;
}

function explainHttp(status, body, baseUrl) {
  if (status === 403 && /11434/.test(baseUrl)) {
    return "Ollama 拒絕了來自擴充功能的請求（403）。請設定環境變數 OLLAMA_ORIGINS=chrome-extension://* 後重新啟動 Ollama（見 README）。";
  }
  if (/File Not Found/i.test(body) || /:8178\b/.test(baseUrl)) {
    return "這個位址是語音辨識（whisper.cpp）伺服器，不是整理用的 LLM。請在「2. 整理逐字稿」區塊按「LM Studio」快速套用（位址會變成 http://localhost:1234/v1）。";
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
    let hint = "請確認本機模型伺服器已啟動、位址與埠號正確。";
    if (/:1234\b/.test(baseUrl)) hint = "請打開 LM Studio → 左側 Developer 分頁 → 把伺服器開關切到 Running（Status: Running），並載入一個語言模型。";
    else if (/:11434\b/.test(baseUrl)) hint = "這是 Ollama 的位址；如果你用的是 LM Studio，請按上方「LM Studio」快速套用。若用 Ollama，請確認 Ollama 已開啟。";
    else if (/:8178\b/.test(baseUrl)) hint = "8178 是語音辨識（whisper.cpp）的位址，不是整理用的 LLM；請按上方「LM Studio」快速套用。";
    throw new LocalLLMError(`無法連到 ${url}。${hint}`);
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
function splitText(text, maxChars) {
  if (!maxChars || text.length <= maxChars) return [text];
  const parts = [];
  let cur = "";
  for (let line of text.split("\n")) {
    // A single line longer than the limit is cut at word boundaries.
    while (line.length > maxChars) {
      const cut = line.lastIndexOf(" ", maxChars) > maxChars / 2 ? line.lastIndexOf(" ", maxChars) : maxChars;
      if (cur) { parts.push(cur); cur = ""; }
      parts.push(line.slice(0, cut));
      line = line.slice(cut).trimStart();
    }
    if (cur && cur.length + line.length + 1 > maxChars) { parts.push(cur); cur = ""; }
    cur += (cur ? "\n" : "") + line;
  }
  if (cur) parts.push(cur);
  return parts;
}

/**
 * Context window (tokens) the model is currently loaded with, if the server tells us.
 * LM Studio: /api/v0/models/{id} (loaded_context_length) or /api/v1/models (loaded_instances[].config.context_length).
 * Ollama: /api/ps (context_length of the running model). Returns null when unknown.
 */
export async function getContextLength({ baseUrl, apiKey, model }) {
  const origin = baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  const get = async (path) => {
    try {
      const res = await fetch(origin + path, { headers: headers(apiKey), signal: AbortSignal.timeout(4000) });
      return res.ok ? await res.json() : null;
    } catch { return null; }
  };
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

  const v0 = await get(`/api/v0/models/${encodeURIComponent(model)}`);
  if (v0) {
    const n = num(v0.loaded_context_length) ?? num(v0.context_length);
    if (n) return { tokens: n, source: "LM Studio" };
  }
  const v1 = await get("/api/v1/models");
  const list = v1?.models || v1?.data;
  if (Array.isArray(list)) {
    const m = list.find((x) => [x.key, x.id, x.model].includes(model) || (x.loaded_instances || []).some((i) => i.id === model));
    const inst = m?.loaded_instances?.[0];
    const n = num(inst?.config?.context_length) ?? num(m?.loaded_context_length);
    if (n) return { tokens: n, source: "LM Studio" };
  }
  const ps = await get("/api/ps");
  if (Array.isArray(ps?.models)) {
    const m = ps.models.find((x) => x.name === model || x.model === model);
    const n = num(m?.context_length);
    if (n) return { tokens: n, source: "Ollama" };
  }
  return null;
}

// How many transcript characters fit in one request. English ASR text is ~4 chars/token; use 3.2
// to be safe (timestamps, numbers). Keep ~45% of the window free for instructions and the answer;
// cleaning roughly echoes its input, so it gets a smaller share.
export function charsForContext(tokens, mode = "summary") {
  const share = mode === "clean" ? 0.4 : 0.55;
  return Math.max(1500, Math.floor((tokens * share - 700) * 3.2));
}

/**
 * Same contract as the Claude summarize(). Long transcripts are processed in parts that fit the
 * model's context window; if the server still reports the prompt is too long, the parts are
 * halved and the run restarts (onReset clears the partial output).
 */
export async function summarizeLocal({ baseUrl, apiKey, model, language, mode, title, transcript, chunkChars, onText, onReset, onStatus, signal }) {
  const ctx = await getContextLength({ baseUrl, apiKey, model });
  const manual = Number(chunkChars) || 0; // 0 = automatic
  let limit = ctx ? charsForContext(ctx.tokens, mode) : 12000;
  if (manual > 0) limit = Math.min(limit, manual);
  const ctxNote = ctx ? `（模型 context ${ctx.tokens} tokens）` : "";

  for (let attempt = 0; ; attempt++) {
    try {
      const r = await runOnce({ baseUrl, apiKey, model, language, mode, title, transcript, limit, onText, onStatus, signal, ctxNote });
      return { ...r, contextTokens: ctx?.tokens ?? null, chunkChars: limit };
    } catch (e) {
      if (!isContextError(e) || limit <= 1500 || attempt >= 5) {
        if (isContextError(e)) {
          throw new LocalLLMError(
            `模型的 context 太小，連最短的分段都放不下${ctxNote}。請在 LM Studio 的 Developer 分頁把這個模型的 Context Length 調大（建議 16384 以上）後重新載入模型，再試一次。`);
        }
        throw e;
      }
      limit = Math.max(1500, Math.floor(limit / 2));
      onReset?.();
      onStatus?.(`模型 context 不足${ctxNote}，改用較小的分段（每段 ${limit} 字元）重新整理…`);
    }
  }
}

async function runOnce({ baseUrl, apiKey, model, language, mode, title, transcript, limit, onText, onStatus, signal, ctxNote }) {
  const parts = splitText(transcript, limit);
  let truncated = false;
  const track = (r) => { if (r.finishReason === "length") truncated = true; return r; };
  const base = { baseUrl, apiKey, model, signal };

  if (mode === "clean") {
    for (let i = 0; i < parts.length; i++) {
      if (parts.length > 1) onStatus?.(`清理第 ${i + 1}/${parts.length} 部分${ctxNote}…`);
      if (i > 0) onText("\n\n");
      track(await chat({ ...base, prompt: userPrompt({ title, body: parts[i], task: CLEAN_TASK }), onText }));
    }
    return { truncated, model, parts: parts.length };
  }

  if (parts.length === 1) {
    onStatus?.(`整理中${ctxNote}…`);
    track(await chat({ ...base, prompt: userPrompt({ title, body: transcript, task: SUMMARY_TASK, language }), onText }));
    return { truncated, model, parts: 1 };
  }

  // Map: notes per part.
  let notes = [];
  for (let i = 0; i < parts.length; i++) {
    onStatus?.(`逐字稿較長，分段整理中：第 ${i + 1}/${parts.length} 部分${ctxNote}…`);
    const r = track(await chat({ ...base, prompt: userPrompt({ title, body: parts[i], task: NOTES_TASK }) }));
    notes.push(`### Part ${i + 1}\n${r.text.trim()}`);
  }
  // Reduce: while all notes together are still too long, merge neighbouring notes in batches.
  for (let round = 1; notes.join("\n\n").length > limit && notes.length > 1; round++) {
    const batches = [];
    let cur = [];
    for (const n of notes) {
      if (cur.length && (cur.join("\n\n") + n).length > limit) { batches.push(cur); cur = []; }
      cur.push(n);
    }
    if (cur.length) batches.push(cur);
    if (batches.length === notes.length) {
      // Every note is near the limit on its own; merging pairs keeps the process moving.
      batches.splice(0, batches.length, ...Array.from({ length: Math.ceil(notes.length / 2) }, (_, k) => notes.slice(k * 2, k * 2 + 2)));
    }
    const merged = [];
    for (let i = 0; i < batches.length; i++) {
      onStatus?.(`合併筆記（第 ${round} 輪，${i + 1}/${batches.length}）${ctxNote}…`);
      const r = track(await chat({ ...base, prompt: userPrompt({ title, body: batches[i].join("\n\n"), task: MERGE_NOTES_TASK, tag: "notes" }) }));
      merged.push(`### Part ${i + 1}\n${r.text.trim()}`);
    }
    notes = merged;
  }
  onStatus?.(`合併各部分，產生最終整理${ctxNote}…`);
  const prompt = `${MERGE_INTRO}\n\n` + userPrompt({ title, body: notes.join("\n\n"), task: SUMMARY_TASK, language, tag: "notes" });
  track(await chat({ ...base, prompt, onText }));
  return { truncated, model, parts: parts.length };
}

export function describeLocalError(e) {
  if (e?.name === "AbortError") return "已取消。";
  return e?.message || String(e);
}
