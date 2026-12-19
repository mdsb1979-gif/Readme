// Runs in the offscreen document: records tab audio in chunks and sends each chunk to
// a speech-to-text endpoint (OpenAI-compatible /audio/transcriptions).
// Offscreen documents only have chrome.runtime, so results and progress go to the service worker.
//
// Phases reported to the UI:
//   recording  – capturing audio; finished chunks are transcribed in the background
//   finishing  – recording stopped, remaining chunks are still being transcribed
//   attention  – everything processed, but some chunks failed (user can retry or skip)
//   (then "stopped" is sent and the document is closed)

let stream = null;
let audioCtx = null;
let analyser = null;
let levelTimer = null;
let chunkTimer = null;
let current = null; // chunk being recorded: { recorder, parts, startMs, peak, index }
let running = false;
let settings = null;
let startedAt = 0;
let chunkIndex = 0;
let lastText = "";
let fetchCtl = null;
const queue = [];
const failedItems = [];
let working = false;
let finished = false;
let level = 0;
let stopping = 0; // recorders told to stop whose final data has not arrived yet

const stats = { recorded: 0, silent: 0, done: 0, failed: 0, doneUntilMs: 0, current: null };

const send = (type, payload = {}) =>
  chrome.runtime.sendMessage({ target: "background", type, ...payload }).catch(() => {});

function phase() {
  if (running) return "recording";
  if (working || queue.length || stopping) return "finishing";
  if (failedItems.length) return "attention";
  return "done";
}

function report() {
  send("progress", {
    progress: {
      phase: phase(),
      recorded: stats.recorded,
      silent: stats.silent,
      done: stats.done,
      failed: failedItems.length,
      queued: queue.length,
      // chunks not yet transcribed: waiting + in flight + recorded but data not yet delivered
      remaining: queue.length + (stats.current ? 1 : 0) + stopping,
      current: stats.current, // { index, startMs, endMs, sentAt } while a chunk is being transcribed
      recordingIndex: running && current ? current.index : null,
      recordingSince: running && current ? current.startMs : null,
      doneUntilMs: stats.doneUntilMs,
      failedList: failedItems.map((f) => ({ index: f.index, startMs: f.startMs, endMs: f.endMs, error: f.error })),
      level,
      updatedAt: Date.now(),
    },
  });
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== "offscreen") return;
  if (msg.type === "start") start(msg).catch((e) => fail(e));
  if (msg.type === "stop") stop();
  if (msg.type === "retry") retryFailed();
  if (msg.type === "abort") abortRemaining();
  if (msg.type === "finish") { failedItems.length = 0; maybeFinish(); }
});

function fail(e) {
  console.error(e);
  send("error", { error: e.message || String(e) });
  stop();
}

async function start(msg) {
  settings = msg.settings;
  startedAt = msg.startedAt;
  chunkIndex = 0;
  lastText = "";
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: msg.streamId } },
    video: false,
  });

  // Capturing mutes the tab; route the audio back to the speakers so the user still hears it.
  audioCtx = new AudioContext();
  const source = audioCtx.createMediaStreamSource(stream);
  source.connect(audioCtx.destination);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  levelTimer = setInterval(() => {
    if (!current) return;
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    level = Math.sqrt(sum / buf.length);
    current.peak = Math.max(current.peak, level);
  }, 200);

  stream.getAudioTracks()[0].addEventListener("ended", () => stop());
  running = true;
  nextChunk();
  // Heartbeat so the UI shows elapsed time and the input level even when nothing else changes.
  setInterval(report, 1000);
}

function nextChunk() {
  if (!running) return;
  const prev = current;
  current = makeRecorder();
  // Start the new recorder before stopping the old one so no audio falls between chunks.
  if (prev) stopRecorder(prev);
  chunkTimer = setTimeout(nextChunk, Math.max(5, Number(settings.chunkSeconds) || 20) * 1000);
  report();
}

function stopRecorder(chunk) {
  if (chunk.recorder.state === "inactive") return;
  stopping++;
  chunk.recorder.stop();
}

function makeRecorder() {
  const recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
  const chunk = { recorder, parts: [], startMs: Date.now() - startedAt, peak: 0, index: chunkIndex++ };
  recorder.ondataavailable = (e) => e.data.size && chunk.parts.push(e.data);
  recorder.onstop = () => {
    stopping--;
    const blob = new Blob(chunk.parts, { type: "audio/webm" });
    const endMs = Date.now() - startedAt;
    stats.recorded++;
    const threshold = Number(settings.silenceThreshold) || 0;
    // Skip silent chunks: speech models tend to invent text ("Thank you.") on silence.
    if (blob.size > 0 && chunk.peak >= threshold) {
      queue.push({ blob, startMs: chunk.startMs, endMs, index: chunk.index });
      pump();
    } else {
      stats.silent++;
      stats.doneUntilMs = Math.max(stats.doneUntilMs, endMs);
      report();
      maybeFinish();
    }
  };
  recorder.start();
  return chunk;
}

async function pump() {
  if (working) return;
  working = true;
  while (queue.length) {
    const item = queue.shift();
    stats.current = { index: item.index, startMs: item.startMs, endMs: item.endMs, sentAt: Date.now() };
    report();
    try {
      const text = await transcribeWithRetry(item.blob);
      stats.done++;
      stats.doneUntilMs = Math.max(stats.doneUntilMs, item.endMs);
      if (text) {
        lastText = text;
        send("segment", { segment: { index: item.index, t: item.startMs, text } });
      }
    } catch (e) {
      if (e.name === "AbortError") break;
      item.error = e.message;
      failedItems.push(item);
      send("error", { error: `第 ${item.index + 1} 段辨識失敗：${e.message}` });
    }
    stats.current = null;
    report();
  }
  stats.current = null;
  working = false;
  report();
  maybeFinish();
}

async function transcribeWithRetry(blob) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await transcribe(blob);
    } catch (e) {
      lastErr = e;
      if (e.name === "AbortError") throw e;
      if (e.status && e.status < 500 && e.status !== 429) break; // bad key etc.: don't retry
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function transcribe(blob) {
  const fd = new FormData();
  fd.append("file", blob, "chunk.webm");
  fd.append("model", settings.sttModel);
  fd.append("language", "en");
  fd.append("response_format", "json");
  // The tail of the previous chunk helps the model continue sentences cut at the boundary.
  if (lastText) fd.append("prompt", lastText.slice(-300));
  const base = settings.sttBaseUrl.replace(/\/+$/, "");
  fetchCtl = new AbortController();
  let res;
  try {
    res = await fetch(`${base}/audio/transcriptions`, {
      method: "POST",
      headers: settings.sttApiKey ? { Authorization: `Bearer ${settings.sttApiKey}` } : {},
      body: fd,
      signal: fetchCtl.signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    const err = new Error(`無法連到語音辨識伺服器 ${base}，請確認已啟動。`);
    err.status = 0;
    throw err;
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const err = new Error(`HTTP ${res.status} ${body.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return (data.text || "").trim();
}

function stop() {
  if (!running && !stream) return maybeFinish();
  running = false;
  clearTimeout(chunkTimer);
  // The last chunk is queued by its onstop handler, then transcribed like the others.
  if (current) stopRecorder(current);
  clearInterval(levelTimer);
  level = 0;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  audioCtx?.close();
  audioCtx = null;
  report();
}

function retryFailed() {
  if (!failedItems.length) return;
  queue.push(...failedItems.splice(0).sort((a, b) => a.index - b.index));
  pump();
}

function abortRemaining() {
  queue.length = 0;
  failedItems.length = 0;
  fetchCtl?.abort();
  if (running) stop();
  report();
  maybeFinish();
}

function maybeFinish() {
  if (finished || phase() !== "done") { report(); return; }
  finished = true;
  report();
  send("stopped");
}
