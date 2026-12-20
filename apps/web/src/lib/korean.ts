import { hasHangul, isKoreanOnly, normalizeKorean } from "@kquiz/korean";
import type { NewCard } from "./types";

// The same checks as the server (apps/api/src/cards.ts), so the Add screen can preview instantly; the server stays the authority.
export { hasHangul, isKoreanOnly, normalizeKorean } from "@kquiz/korean";

export interface BulkLine {
  line: number;
  raw: string;
  card?: NewCard;
  error?: string;
}

/**
 * Parses bulk input, one card per line: `한국어 — translation`.
 * Accepts an em dash, en dash, hyphen surrounded by spaces, or a tab as the separator.
 * Lines where the sides are swapped (`water — 물`) are flipped, since that is an easy slip when pasting.
 */
export function parseBulk(input: string): BulkLine[] {
  const result: BulkLine[] = [];
  input.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const match = line.match(/^(.+?)\s*(?:\t|\s[—–-]\s)\s*(.+)$/);
    if (!match) {
      result.push({ line: index + 1, raw: line, error: "No “—” separator" });
      return;
    }
    let korean = normalizeKorean(match[1]!);
    let meaning = match[2]!.trim();
    if (!hasHangul(korean) && hasHangul(meaning)) [korean, meaning] = [normalizeKorean(meaning), korean];
    if (!hasHangul(korean)) {
      result.push({ line: index + 1, raw: line, error: "No Korean word" });
      return;
    }
    if (korean.length > 200 || meaning.length > 500) {
      result.push({ line: index + 1, raw: line, error: "Line is too long" });
      return;
    }
    result.push({ line: index + 1, raw: line, card: { korean, meaning } });
  });
  return result;
}

/** A card's pronunciation to show in brackets, or nothing when it is just the spelling. Stored bare; brackets typed in are dropped. */
export function shownPronunciation(card: { korean: string; pronunciation?: string | null }): string | undefined {
  const bare = card.pronunciation?.replace(/^[\s[]+|[\s\]]+$/g, "");
  return bare && bare !== card.korean ? bare : undefined;
}
