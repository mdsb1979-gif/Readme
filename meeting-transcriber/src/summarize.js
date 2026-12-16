// Bundled by esbuild into extension/lib/summarize.js (npm run build).
import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM, SUMMARY_TASK, CLEAN_TASK, userPrompt } from "../extension/prompts.js";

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
          content: userPrompt({ title, body: transcript, task: mode === "clean" ? CLEAN_TASK : SUMMARY_TASK, language }),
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
