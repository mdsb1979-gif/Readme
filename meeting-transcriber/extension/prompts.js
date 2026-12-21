// Prompts shared by the Claude and local-LLM backends.
export const LANG = {
  "zh-TW": "以繁體中文（台灣用語）撰寫，不要使用簡體字。專有名詞、藥名、技術名詞第一次出現時保留英文原文，例如「門檻值（threshold）」。",
  en: "Write in English.",
  bilingual: "每一個重點先寫英文，下一行再寫繁體中文翻譯（台灣用語，不要使用簡體字）。",
};

export const SYSTEM = `You organize transcripts of virtual meetings, webinars and online lectures.
The transcript was produced by automatic speech recognition from tab audio, in chunks of
about 20 seconds. Expect recognition errors (especially names, drug names, acronyms and
numbers), sentences cut at chunk boundaries, and no speaker labels.
Stay faithful to what was said. Do not add facts that are not in the transcript. When
something is unclear or possibly mis-recognised, say so instead of guessing.`;

export const SUMMARY_TASK = `Organise this meeting into structured notes with these Markdown sections
(omit a section only if there is genuinely nothing for it):

## 會議概要 / Overview — 3–5 sentences: purpose, main conclusions.
## 重點內容 / Key points — grouped by topic with ### sub-headings; keep concrete numbers,
   data, dosages, dates, study names and the timestamps [mm:ss] where they were said.
## 決議事項 / Decisions
## 待辦事項 / Action items — who / what / by when, if stated.
## 問答與待釐清 / Q&A and open questions
## 專有名詞 / Glossary — English term — explanation.
## 可能的辨識錯誤 / Possible transcription errors — word in transcript → likely intended word.

Use the section names in the output language only.`;

export const CLEAN_TASK = `Rewrite this transcript into a clean, readable English transcript:
fix punctuation and capitalisation, join sentences split across chunks, split into
paragraphs by topic, and correct obvious recognition errors (mark each correction as
"corrected [original]"). Keep the [mm:ss] timestamp at the start of each paragraph.
Do not summarise, shorten or reorder the content. Output only the transcript.
This output is always in English.`;

// Map step for long transcripts on small-context local models.
export const NOTES_TASK = `This is one part of a longer meeting transcript. Write detailed English
bullet-point notes of everything substantive in this part: topics, facts, numbers, dosages,
study names, decisions, action items, questions and answers, unusual terms, and words that
look mis-recognised. Keep the [mm:ss] timestamps. Do not add anything that was not said.
Output only the notes.`;

export const MERGE_INTRO = `Below are notes taken from consecutive parts of one meeting, in order.
Treat them as the full record of the meeting.`;

export function userPrompt({ title, body, task, language, tag = "transcript" }) {
  const lang = [CLEAN_TASK, NOTES_TASK, MERGE_NOTES_TASK].includes(task) ? "" : `\n\nOutput language: ${LANG[language] || LANG["zh-TW"]}`;
  return `<meeting_title>${title || "(untitled)"}</meeting_title>\n<${tag}>\n${body}\n</${tag}>\n\n${task}${lang}`;
}

// Extra reduce step when the notes of all parts are themselves too long for one request.
export const MERGE_NOTES_TASK = `These are notes from consecutive parts of one meeting. Combine them into a
single set of English bullet-point notes in chronological order. Keep every fact, number, dosage,
study name, decision, action item, question and [mm:ss] timestamp; only remove exact repetitions.
Output only the notes.`;
