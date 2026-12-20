import { describe, expect, it } from "vitest";
import { hasHangul, isKoreanOnly, jamo, koreanKey, normalizeKorean, shuffled } from "./text.js";

describe("text", () => {
  it("compares Korean without spacing and punctuation", () => {
    expect(koreanKey(" 안녕 하세요! ")).toBe("안녕하세요");
    expect(koreanKey("어-서 오세요…")).toBe("어서오세요");
    expect(normalizeKorean("  안녕   하세요 ")).toBe("안녕 하세요");
  });

  it("tells Korean-only text", () => {
    expect(isKoreanOnly("안녕하세요?")).toBe(true);
    expect(isKoreanOnly("ㅋㅋ")).toBe(true);
    expect(isKoreanOnly("hi 안녕")).toBe(false);
    expect(hasHangul("hi 안녕")).toBe(true);
    expect(hasHangul("hi")).toBe(false);
  });

  it("takes words apart into letters", () => {
    expect(jamo("사과").join("")).toBe("ㅅㅏㄱㅘ");
    expect(jamo("닭 a").join("")).toBe("ㄷㅏㄺ");
  });

  it("shuffles, keeping every item", () => {
    const values = [0, 0, 0];
    expect(shuffled([1, 2, 3, 4], () => values.shift()!)).toEqual([2, 3, 4, 1]);
    const many = Array.from({ length: 50 }, (_, i) => i);
    const mixed = shuffled(many);
    expect([...mixed].sort((a, b) => a - b)).toEqual(many);
    expect(mixed).not.toEqual(many);
  });
});
