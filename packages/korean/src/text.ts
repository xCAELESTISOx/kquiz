// Text helpers shared by the app and the server, so checking an answer (web) and spotting a
// duplicate card (api) agree on what counts. services/scorer/app/g2p.py keeps the same set.

import { split } from "./hangul.js";

/** Spacing and the punctuation that doesn't make a different word: 안녕하세요! = 안녕 하세요. */
export const IGNORED = /[\s.,!?~…'"·-]/g;
const KOREAN_ONLY = /^[\p{Script=Hangul}\s.,!?~…'"·-]+$/u;
const HAS_HANGUL = /\p{Script=Hangul}/u;

/** Hangul (syllables or letters), spacing and common punctuation, nothing else. */
export function isKoreanOnly(text: string): boolean {
  return KOREAN_ONLY.test(text);
}

export function hasHangul(text: string): boolean {
  return HAS_HANGUL.test(text);
}

/** NFC, trimmed, runs of spacing made one space. */
export function normalizeKorean(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/g, " ");
}

/** The text without spacing and punctuation: what an answer or a duplicate is compared by. */
export function koreanKey(text: string): string {
  return text.normalize("NFC").replace(IGNORED, "");
}

/** The letters of a word, syllable by syllable, finals included: 사과 → ㅅㅏㄱㅘ. Anything but syllables is left out. */
export function jamo(word: string): string[] {
  return [...word].flatMap((ch) => {
    const s = split(ch);
    return s ? [s.initial, s.vowel, s.final].filter(Boolean) : [];
  });
}

/** A shuffled copy (Fisher–Yates). */
export function shuffled<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
