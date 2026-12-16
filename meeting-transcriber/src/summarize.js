// Bundled by esbuild into extension/lib/summarize.js (npm run build).
import Anthropic from "@anthropic-ai/sdk";

const LANG = {
  "zh-TW": "以繁體中文（台灣用語）撰寫。專有名詞、藥名、技術名詞第一次出現時保留英文原文，例如「門檻值（threshold）」。",
  en: "Write in English.",
  bilingual: "每一個重點先寫英文，下一行再寫繁體中文翻譯（台灣用語）。",
};

const SYSTEM = `You organize transcripts of virtual meetings, webinars and online lectures.
The transcript was produced by automatic speech recognition from tab audio, in chunks of
about 20 seconds. Expect recognition errors (especially names, drug names, acronyms and
numbers), sentences cut at chunk boundaries, and no speaker labels.
Stay faithful to what was said. Do not add facts that are not in the transcript. When
something is unclear or possibly mis-recognised, say so instead of guessing.`;

const TASKS = {
  summary: `Organise this meeting into structured notes with these Markdown sections
(omit a section only if there is genuinely nothing for it):

## 會議概要 / Overview — 3–5 sentences: purpose, main conclusions.
## 重點內容 / Key points — grouped by topic with ### sub-headings; keep concrete numbers,
   data, dosages, dates, study names and the timestamps [mm:ss] where they were said.
## 決議事項 / Decisions
## 待辦事項 / Action items — who / what / by when, if stated.
## 問答與待釐清 / Q&A and open questions
## 專有名詞 / Glossary — English term — explanation.
## 可能的辨識錯誤 / Possible transcription errors — word in transcript → likely intended word.

Use the section names in the output language only.`,
  clean: `Rewrite this transcript into a clean, readable English transcript:
fix punctuation and capitalisation, join sentences split across chunks, split into
paragraphs by topic, and correct obvious recognition errors (mark each correction as
"corrected [original]"). Keep the [mm:ss] timestamp at the start of each paragraph.
Do not summarise, shorten or reorder the content. Ignore the output-language rule:
this output is always English.`,
};

/**
 * Stream a Claude summary of the transcript.
 * @param {{apiKey:string, model:string, language:string, mode:"summary"|"clean",
 *          title:string, transcript:string, onText:(delta:string)=>void, signal?:AbortSignal}} opts
 */
export async function summarize({ apiKey, model, language, mode, title, transcript, onText, signal }) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const stream = client.beta.messages.stream(
    {
      model,
      max_tokens: 64000,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      // If a safety classifier declines, the API retries on a suitable fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content:
            `<meeting_title>${title || "(untitled)"}</meeting_title>\n` +
            `<transcript>\n${transcript}\n</transcript>\n\n` +
            `${TASKS[mode] || TASKS.summary}\n\nOutput language: ${LANG[language] || LANG["zh-TW"]}`,
        },
      ],
    },
    { signal },
  );
  stream.on("text", (delta) => onText(delta));
  const message = await stream.finalMessage();
  if (message.stop_reason === "refusal") {
    throw new Error("Claude 拒絕處理這份內容（refusal）。");
  }
  return { truncated: message.stop_reason === "max_tokens", model: message.model };
}

export function describeError(e) {
  if (e instanceof Anthropic.AuthenticationError) return "Anthropic API key 無效，請到設定檢查。";
  if (e instanceof Anthropic.PermissionDeniedError) return "此 API key 沒有使用該模型的權限。";
  if (e instanceof Anthropic.RateLimitError) return "超過速率限制，請稍後再試。";
  if (e instanceof Anthropic.APIUserAbortError) return "已取消。";
  if (e instanceof Anthropic.APIConnectionError) return "無法連線到 Anthropic API，請檢查網路。";
  if (e instanceof Anthropic.APIError) return `Anthropic API 錯誤 ${e.status ?? ""}：${e.message}`;
  return e?.message || String(e);
}
