/**
 * Days in the owner's time zone. Every "today", day number and streak is counted from here, so the
 * Today screen, Statistics and the connector agree (bugs.md, group 6).
 *
 * One model: the IANA zone the server is configured with (TIME_ZONE, the owner's). A day number is
 * days since 1970-01-01 in that zone.
 */

export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The wall clock in `timeZone` at `at`, to the second. */
function wallClock(at: Date, timeZone: string) {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, format);
  }
  const parts: Record<string, number> = {};
  for (const p of format.formatToParts(at)) if (p.type !== "literal") parts[p.type] = Number(p.value);
  return { year: parts.year!, month: parts.month!, day: parts.day!, hour: parts.hour!, minute: parts.minute!, second: parts.second! };
}

/** Minutes east of UTC of `timeZone` at `at` (540 for Asia/Seoul). */
export function zoneOffset(timeZone: string, at = new Date()): number {
  const w = wallClock(at, timeZone);
  const local = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/**
 * The day number of `at` in `timeZone`. With `startsAtHour` a day begins that many hours after
 * midnight (the FSRS optimizer counts days from 4 am, as Anki does).
 */
export function dayNumber(at: Date, timeZone: string, startsAtHour = 0): number {
  const w = wallClock(at, timeZone);
  return Math.floor(Date.UTC(w.year, w.month - 1, w.day) / DAY_MS) - (w.hour < startsAtHour ? 1 : 0);
}

/** Midnight of `now`'s day in `timeZone`. */
export function startOfDay(now: Date, timeZone: string): Date {
  const w = wallClock(now, timeZone);
  const offset = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(w.year, w.month - 1, w.day) - offset);
}

/** The next midnight after `now` in `timeZone`. */
export function nextMidnight(now: Date, timeZone: string): Date {
  const tomorrow = new Date(startOfDay(now, timeZone).getTime() + 24 * HOUR_MS);
  // DST can make a day 23 or 25 hours long; the next midnight is what matters.
  return startOfDay(new Date(tomorrow.getTime() + 2 * HOUR_MS), timeZone);
}

/** YYYY-MM-DD of a day number. */
export function dateOfDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Days for counting over many rows at once, in SQL too: today's offset of the zone applied to every
 * instant. Off by an hour only around a DST change, and only for rows from before it.
 */
export type DayGrid = {
  /** Milliseconds to add to a UTC instant to get local wall-clock time. */
  shift: number;
  today: number;
  dayOf: (ms: number) => number;
  startOf: (day: number) => Date;
  dateOf: (day: number) => string;
};

export function dayGrid(now: Date, timeZone: string): DayGrid {
  const shift = zoneOffset(timeZone, now) * 60_000;
  const dayOf = (ms: number) => Math.floor((ms + shift) / DAY_MS);
  return {
    shift,
    today: dayOf(now.getTime()),
    dayOf,
    startOf: (day) => new Date(day * DAY_MS - shift),
    dateOf: dateOfDay,
  };
}
