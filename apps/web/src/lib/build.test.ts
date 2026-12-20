import { expect, it } from "vitest";
import { buildTiles } from "./build";
import type { Card } from "./types";

const card = { id: 7, korean: "먹다", meaning: "есть", examples: [] as Card["examples"] } as Card;

it("mixes the word's syllables with decoys from look-alikes", () => {
  const tiles = buildTiles(card, [{ id: 2, korean: "먹이", meaning: "корм" }, { id: 3, korean: "막다", meaning: "закрывать" }]);
  expect(tiles.sort()).toEqual(["다", "막", "먹", "이"].sort());
});
