import type { AiResponseFormat } from "./types";

/**
 * Format instructions are appended to the system prompt instead of using
 * `generateObject`, so every format keeps the same streaming behaviour and
 * works with any OpenAI-compatible provider.
 */
export const FORMAT_INSTRUCTIONS: Record<AiResponseFormat, string> = {
  text: [
    "Response format: plain prose.",
    "Answer in 1-4 short paragraphs. No markdown headings. Use short bullet points only when it genuinely improves readability.",
  ].join("\n"),
  list: [
    "Response format: markdown bullet list.",
    "Return a single flat list of short, self-contained items. Add a one-line intro only if needed for clarity.",
  ].join("\n"),
  table: [
    "Response format: GitHub-flavoured markdown table.",
    "Use concise column headers. One row per device/reading. Add at most one sentence before the table.",
  ].join("\n"),
  json: [
    "Response format: JSON only.",
    "Return exactly one valid JSON object. Do not wrap it in markdown code fences and do not add prose before or after it.",
    "Use the keys requested by the user. Always include `generatedAt` as an ISO-8601 UTC timestamp when you report readings.",
  ].join("\n"),
};
