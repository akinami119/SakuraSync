import { normalizeTitle, titleSimilarity } from "@contracts/nimbus";

/**
 * AI autonomy policy. SmolVLM2-2.2B reads Cyrillic crops unreliably
 * (≈50% hit rate in real tests), so the AI is strictly a suggestion layer:
 * every plausible fix (≥50% similarity) is shown as a badge the user must
 * confirm, nothing is applied silently. The AI never invents data on its own.
 */
export type AiTitleAction =
  | { type: "ignore" }
  | { type: "suggest"; title: string };

export function decideTitleAction(original: string, suggestion: string): AiTitleAction {
  const fixed = suggestion.trim().replace(/\s+/g, " ");
  if (!fixed || fixed === original.trim()) return { type: "ignore" };
  // Same normalized form means the AI only stripped punctuation/case noise —
  // still worth a suggestion, the user decides whether to apply it.
  const similarity = titleSimilarity(original, fixed);
  if (normalizeTitle(fixed) === normalizeTitle(original)) return { type: "suggest", title: fixed };
  if (similarity >= 0.5) return { type: "suggest", title: fixed };
  return { type: "ignore" };
}

/** One entry's AI suggestion pending user confirmation. */
export type AiFix = { title: string; via: "text" | "vision" };
export type AiFixes = Record<string, AiFix>;
