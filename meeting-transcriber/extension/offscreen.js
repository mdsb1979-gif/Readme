// Runs in the offscreen document: records tab audio in chunks and sends each chunk to
// a speech-to-text endpoint (OpenAI-compatible /audio/transcriptions).
// Offscreen documents only have chrome.runtime, so results go to the service worker.

let stream = null;
let audioCtx = null;
let analyser = null;
let levelTimer = null;
let chunkTimer = null;
let current = null; // { recorder, parts, startMs, peak }
let running = false;
let settings = null;
let startedAt = 0;
let chunkIndex = 0;
let lastText = "";
const queue = [];
let working = false;

const send = (type, payload = {}) =>
  chrome.runtime.sendMessage({ target: "background", type, ...payload }).catch(() => {});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== "offscreen") return;
  if (msg.type === "start") start(msg).catch((e) => fail(e));
  if (msg.type === "stop") stop();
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
    current.peak = Math.max(current.peak, Math.sqrt(sum / buf.length));
  }, 200);

  stream.getAudioTracks()[0].addEventListener("ended", () => stop());
  running = true;
  nextChunk();
}

function nextChunk() {
  if (!running) return;
  const prev = current;
  current = makeRecorder();
  // Start the new recorder before stopping the old one so no audio falls between chunks.
  if (prev) prev.recorder.stop();
  chunkTimer = setTimeout(nextChunk, Math.max(5, Number(settings.chunkSeconds) || 20) * 1000);
}

function makeRecorder() {
  const recorder = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
  const chunk = { recorder, parts: [], startMs: Date.now() - startedAt, peak: 0, index: chunkIndex++ };
  recorder.ondataavailable = (e) => e.data.size && chunk.parts.push(e.data);
  recorder.onstop = () => {
    const blob = new Blob(chunk.parts, { type: "audio/webm" });
    const threshold = Number(settings.silenceThreshold) || 0;
    // Skip silent chunks: speech models tend to invent text ("Thank you.") on silence.
    if (blob.size > 0 && chunk.peak >= threshold) {
      queue.push({ blob, startMs: chunk.startMs, index: chunk.index });
      pump();
    } else {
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
    send("pending", { pending: queue.length });
    const item = queue.shift();
    try {
      const text = await transcribeWithRetry(item.blob);
      if (text) {
        lastText = text;
        send("segment", { segment: { index: item.index, t: item.startMs, text } });
      }
    } catch (e) {
      send("error", { error: `第 ${item.index + 1} 段辨識失敗：${e.message}` });
    }
  }
  send("pending", { pending: 0 });
  working = false;
  maybeFinish();
}

async function transcribeWithRetry(blob) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await transcribe(blob);
    } catch (e) {
      lastErr = e;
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
  let res;
  try {
    res = await fetch(`${base}/audio/transcriptions`, {
    method: "POST",
    headers: settings.sttApiKey ? { Authorization: `Bearer ${settings.sttApiKey}` } : {},
    body: fd,
    });
  } catch {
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
  if (current && current.recorder.state !== "inactive") current.recorder.stop();
  current = null;
  clearInterval(levelTimer);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  audioCtx?.close();
  audioCtx = null;
}

function maybeFinish() {
  if (running || working || queue.length) return;
  send("stopped");
}
