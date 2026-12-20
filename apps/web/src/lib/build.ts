import { shuffled } from "@kquiz/korean";
import type { Card, ChoiceOption } from "./types";

// Common syllables for decoys when the user has few look-alike words yet.
const FILLER = [..."이가는다요하고서지기도나리사어아주로"];

/**
 * The word's syllables with a few decoys, shuffled: taken from the look-alike words first, so the
 * decoys are ones that could be mixed up with it.
 */
export function buildTiles(card: Card, options: ChoiceOption[], random = Math.random): string[] {
  const own = [...card.korean.replace(/\s/g, "")];
  const decoys: string[] = [];
  const pool = [...options.flatMap((o) => [...o.korean.replace(/\s/g, "")]), ...shuffled(FILLER, random)];
  for (const s of pool) {
    if (decoys.length >= Math.min(3, Math.max(2, Math.ceil(own.length / 2)))) break;
    if (!own.includes(s) && !decoys.includes(s)) decoys.push(s);
  }
  return shuffled([...own, ...decoys], random);
}
