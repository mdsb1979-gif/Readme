// Speech-to-text request shared by the recorder (offscreen.js) and the settings page test button.

const RATE = 16000;

// 16-bit PCM mono WAV: the format every Whisper-style server accepts
// (whisper.cpp without --convert reads only WAV).
export function encodeWav(samples, rate = RATE) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

// webm/opus chunk from MediaRecorder → 16 kHz mono WAV.
export async function toWav16k(blob) {
  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer());
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * RATE)), RATE);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination); // a 1-channel destination downmixes stereo
  src.start();
  const rendered = await off.startRendering();
  return encodeWav(rendered.getChannelData(0));
}

// Short test clip for the settings page (a soft tone; the server only has to accept it).
export function testWav(seconds = 1.5) {
  const n = Math.floor(seconds * RATE);
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / RATE);
  return encodeWav(s);
}

export class SttError extends Error {
  constructor(message, status, detail = "") { super(message); this.status = status; this.detail = detail; }
}

// Turns a server answer into a reason the user can act on.
export function explainSttError(status, body, base) {
  const b = (body || "").slice(0, 300);
  if (status === 0 && !/:8178\b/.test(base)) {
    return `無法連到語音辨識伺服器 ${base}。如果你用的是 whisper.cpp（mac/start-whisper.sh），它的位址是 http://localhost:8178/v1：請在「1. 語音辨識」區塊按「本機 whisper.cpp」，再按「儲存」。`;
  }
  if (status === 0) return `無法連到語音辨識伺服器 ${base}。請確認伺服器已啟動（LM Studio 的 Developer 分頁要是 Running；whisper.cpp 的終端機視窗要開著），位址與埠號正確。想讓它開機自動啟動、不必開著視窗，請在終端機執行一次 mac/install-whisper-service.sh（見 INSTALL-mac.md）。`;
  const noApi = /unexpected endpoint|cannot post|no route|unknown (endpoint|route)/i.test(b);
  const modelProblem = /model/i.test(b) && /not found|does not exist|not loaded|no model|unknown model/i.test(b);
  if (!noApi && modelProblem) {
    return `語音模型沒有載入或名稱不對（HTTP ${status}：${b}）。請在伺服器上載入語音模型，並到設定按「讀取模型清單」重新選擇。`;
  }
  if (noApi || status === 404 || status === 405) {
    return `這個伺服器沒有語音辨識 API（${base}/audio/transcriptions 回應 HTTP ${status}${b ? `：${b}` : ""}）。LM Studio 可能不提供語音辨識，請改用 whisper.cpp：在終端機執行 meeting-transcriber/mac/start-whisper.sh large-v3-turbo（見 INSTALL-mac.md 步驟 4B），然後到設定按「本機 whisper.cpp」。`;
  }
  if (/ffmpeg conversion failed/i.test(b)) {
    return `whisper.cpp 伺服器裡的 ffmpeg 轉檔失敗（HTTP ${status}：${b}）。這是伺服器端的問題：請在終端機執行 cd ~/Readme && git pull，再重新執行一次 bash ~/Readme/meeting-transcriber/mac/install-whisper-service.sh large-v3-turbo。`;
  }
  if (/wav|format|decode|unsupported|invalid (audio|file)|ffmpeg|riff/i.test(b) || status === 415) {
    return `伺服器無法讀取這種音訊格式（HTTP ${status}：${b}）。請到設定把「送出的音訊格式」設為 WAV。`;
  }
  if (status === 401 || status === 403) return `伺服器拒絕存取（HTTP ${status}）。若是雲端服務請檢查 API key；本機伺服器通常不需要 key。`;
  return `語音辨識伺服器回應 HTTP ${status}：${b || "（沒有內容）"}`;
}

/** POST one audio clip to {base}/audio/transcriptions; returns the text. */
export async function transcribeClip({ settings, blob, filename, prompt, signal }) {
  const fd = new FormData();
  fd.append("file", blob, filename);
  fd.append("model", settings.sttModel || "whisper-1");
  fd.append("language", "en");
  fd.append("response_format", "json");
  if (prompt) fd.append("prompt", prompt);
  const base = (settings.sttBaseUrl || "").replace(/\/+$/, "");
  let res;
  try {
    res = await fetch(`${base}/audio/transcriptions`, {
      method: "POST",
      headers: settings.sttApiKey ? { Authorization: `Bearer ${settings.sttApiKey}` } : {},
      body: fd,
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new SttError(explainSttError(0, "", base), 0);
  }
  const body = await res.text().catch(() => "");
  if (!res.ok) throw new SttError(explainSttError(res.status, body, base), res.status, body);
  let data;
  try { data = JSON.parse(body); } catch {
    // Some servers ignore response_format and answer with plain text.
    if (body && !/^\s*</.test(body)) return body.trim();
    throw new SttError(`語音辨識伺服器的回應不是 JSON：${body.slice(0, 200)}`, res.status, body);
  }
  if (data.error) throw new SttError(explainSttError(res.status, JSON.stringify(data.error), base), res.status, body);
  return (data.text ?? data.transcription ?? "").trim();
}
