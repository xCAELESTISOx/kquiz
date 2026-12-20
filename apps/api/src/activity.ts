import { desc, and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { cards, reviewLog } from "./db/schema.js";
import { DAY_MS as DAY, type DayGrid } from "./time.js";

/**
 * Days with reviews: the streak and reviews per day. One count for Today, Statistics and the
 * connector, in the owner's days (time.ts).
 */

export type Streak = { current: number; best: number; reviewedToday: boolean };

/** The local day of each review, in SQL, on `grid`. */
export function reviewDayIn(grid: DayGrid) {
  return sql<number>`cast((${reviewLog.reviewedAt} + ${grid.shift}) / ${DAY} as integer)`;
}

/**
 * Days in a row with at least one review, in the owner's time zone; still alive today until the
 * day is over. The one count of the streak for every screen and the connector.
 */
export function reviewStreak(db: Db, userId: number, grid: DayGrid): Streak {
  const localDay = reviewDayIn(grid);
  const days = db
    .selectDistinct({ day: localDay })
    .from(reviewLog)
    .innerJoin(cards, eq(cards.id, reviewLog.cardId))
    .where(eq(cards.userId, userId))
    .orderBy(desc(localDay))
    .limit(3660)
    .all()
    .map((r) => r.day);
  return { ...streaks(days, grid.today), reviewedToday: days[0] === grid.today };
}

/** Reviews per local day, oldest first, the last `days` days ending today. */
export function reviewActivity(db: Db, userId: number, grid: DayGrid, days: number): { day: string; reviews: number }[] {
  const localDay = reviewDayIn(grid);
  const perDay = new Map(
    db
      .select({ day: localDay, n: sql<number>`count(*)` })
      .from(reviewLog)
      .innerJoin(cards, eq(cards.id, reviewLog.cardId))
      .where(and(eq(cards.userId, userId), gte(reviewLog.reviewedAt, grid.startOf(grid.today - days + 1))))
      .groupBy(localDay)
      .all()
      .map((r) => [r.day, r.n]),
  );
  return Array.from({ length: days }, (_, i) => {
    const day = grid.today - days + 1 + i;
    return { day: grid.dateOf(day), reviews: perDay.get(day) ?? 0 };
  });
}

/** Current and longest runs of consecutive days; `days` is distinct and newest first. */
export function streaks(days: number[], today: number): { current: number; best: number } {
  let current = 0;
  let expected = days[0] === today ? today : today - 1;
  for (const day of days) {
    if (day !== expected) break;
    current += 1;
    expected -= 1;
  }
  let best = 0;
  let run = 0;
  for (let i = 0; i < days.length; i++) {
    run = i > 0 && days[i - 1]! - days[i]! === 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return { current, best };
}
