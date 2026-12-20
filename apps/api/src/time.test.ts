import { describe, expect, it } from "vitest";
import { dateOfDay, dayGrid, dayNumber, nextMidnight, startOfDay, zoneOffset } from "./time.js";

describe("time", () => {
  it("finds the offset of a zone", () => {
    expect(zoneOffset("Asia/Seoul")).toBe(540);
    expect(zoneOffset("UTC")).toBe(0);
    expect(zoneOffset("America/New_York", new Date("2026-01-15T12:00:00Z"))).toBe(-300);
    expect(zoneOffset("America/New_York", new Date("2026-07-15T12:00:00Z"))).toBe(-240);
  });

  it("starts a day at local midnight", () => {
    expect(startOfDay(new Date("2026-10-19T16:30:00Z"), "Asia/Seoul").toISOString()).toBe("2026-10-19T15:00:00.000Z");
    expect(startOfDay(new Date("2026-10-19T14:59:59Z"), "Asia/Seoul").toISOString()).toBe("2026-10-18T15:00:00.000Z");
    expect(nextMidnight(new Date("2026-10-19T14:59:59Z"), "Asia/Seoul").toISOString()).toBe("2026-10-19T15:00:00.000Z");
    // A 25-hour day in New York.
    expect(nextMidnight(new Date("2026-11-01T12:00:00Z"), "America/New_York").toISOString()).toBe("2026-11-02T05:00:00.000Z");
  });

  it("numbers days in the zone, not in UTC", () => {
    // 01:00 in Seoul is still the previous day in UTC.
    const lateNight = new Date("2026-10-19T16:00:00Z");
    expect(dateOfDay(dayNumber(lateNight, "Asia/Seoul"))).toBe("2026-10-20");
    expect(dateOfDay(dayNumber(lateNight, "UTC"))).toBe("2026-10-19");
    expect(dayNumber(lateNight, "Asia/Seoul", 4)).toBe(dayNumber(lateNight, "Asia/Seoul") - 1);
  });

  it("puts the same day on the grid as dayNumber", () => {
    const now = new Date("2026-10-19T16:00:00Z");
    const grid = dayGrid(now, "Asia/Seoul");
    expect(grid.today).toBe(dayNumber(now, "Asia/Seoul"));
    expect(grid.startOf(grid.today).toISOString()).toBe(startOfDay(now, "Asia/Seoul").toISOString());
  });
});
