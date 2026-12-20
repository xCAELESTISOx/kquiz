import { describe, expect, it } from "vitest";
import { inBatches, MAX_IDS } from "./api";

describe("inBatches", () => {
  it("asks once when the ids fit into one request", async () => {
    const asked: number[][] = [];
    const out = await inBatches([3, 1, 3], async (part) => {
      asked.push(part);
      return Object.fromEntries(part.map((id) => [id, id * 10]));
    });
    expect(asked).toEqual([[3, 1]]);
    expect(out).toEqual({ 1: 10, 3: 30 });
  });

  it("splits more ids than the server takes and joins the answers", async () => {
    const ids = Array.from({ length: MAX_IDS * 2 + 15 }, (_, i) => i + 1);
    const asked: number[][] = [];
    const out = await inBatches(ids, async (part) => {
      asked.push(part);
      return Object.fromEntries(part.map((id) => [id, id]));
    });
    expect(asked.map((part) => part.length)).toEqual([MAX_IDS, MAX_IDS, 15]);
    expect(Object.keys(out)).toHaveLength(ids.length);
  });
});
