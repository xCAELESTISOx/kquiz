import { and, desc, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { attempts, cards, phoneStats, reviewLog, reviewStates } from "./db/schema.js";
import { getFsrsSetup, schedulerFor } from "./fsrs.js";
import { newCards } from "./newCards.js";
import { fromStateRow, ratings, type ReviewMode } from "./review.js";
import { reviewable } from "./reviewStore.js";
import { taskStats, type TaskStats } from "./taskStats.js";
import { levelCounts, type Level } from "./wordScore.js";
import { dayGrid, type DayGrid } from "./time.js";

const DAY = 86_400_000;
export const ACTIVITY_DAYS = 7 * 17;
export const FORECAST_DAYS = 30;
/** Past days shown before today on the forecast chart: half of its month. */
export const HISTORY_DAYS = 15;
const RETENTION_DAYS = 30;
const SPEECH_WEEKS = 8;
const TREND_DAYS = 14;
// Reviews closer than this to the previous one are learning steps, not a test of memory.
const MIN_RECALL_GAP = 12 * 3_600_000;
// FSRS calls a card mature at three weeks between reviews, as Anki does.
const MATURE_DAYS = 21;
const MIN_SOUND_ATTEMPTS = 3;
/** Days of learning the pace of new words is taken over (fewer when the owner started later). */
export const PACE_DAYS = 14;
// A guard for the forecast's simulation: no state is reviewed more often than this in a month.
const MAX_STEPS = 60;

/**
 * Counts per mode. Keys are whatever modes `review_states` holds, so a new mode shows up without
 * changing this file; the client labels the ones it knows.
 */
type ByMode<T> = Record<string, T>;

export type StatsOverview = {
  /** Local date (YYYY-MM-DD) in the client's time zone. */
  today: string;
  streak: { current: number; best: number; reviewedToday: boolean };
  /** Reviews per local day, oldest first, ending today. */
  activity: { day: string; reviews: number }[];
  /**
   * Words to go over per local day, today first; today includes everything overdue. Simulated with
   * FSRS: each word is assumed reviewed on the day it is due and remembered ("good"), so it comes
   * back as often as it really would, not only once. `due` counts reviews per mode (a word due for
   * meaning and by ear is two), `words` counts each word once. Words not learned yet are left out.
   */
  forecast: { day: string; due: ByMode<number>; words: number }[];
  /** Words gone over per local day before today, oldest first, ending yesterday (any mode counts once). */
  history: { day: string; words: number }[];
  /** Words (cards) already learned: past the new-word pool and not paused, as on Today. */
  learned: number;
  /** New words taken into "Learn" and not learned yet: they join the forecast once learned. */
  learning: number;
  /** Words not learned yet: those in "Learn" and those still waiting in the pool. */
  toLearn: number;
  /** Words learned over the last `days` days, today included (days start with the first word learned). */
  pace: { days: number; learned: number };
  /** New words learned (passed "Learn") per local day, oldest first, the last HISTORY_DAYS days and today. */
  learnedDays: { day: string; words: number }[];
  /** Share of reviews in the last 30 days not rated "again", leaving out first sightings and learning steps. */
  retention: ByMode<{ reviews: number; recalled: number }>;
  /** Retention FSRS schedules for, per mode (set on the FSRS settings screen). */
  targetRetention: ByMode<number>;
  cards: { total: number; byMode: ByMode<{ new: number; learning: number; young: number; mature: number }> };
  speech: {
    /** Pronunciation attempts per week, oldest first, the last one ending today. */
    weeks: { start: string; attempts: number; avgScore: number | null }[];
    /** Sounds with the highest error rate overall, with the last two weeks against the two before. */
    sounds: {
      phone: string;
      attempts: number;
      errors: number;
      recent: { attempts: number; errors: number };
      previous: { attempts: number; errors: number };
    }[];
  };
  /** First-try results per kind of task, and the words missed most often (taskStats.ts). */
  skills: TaskStats["skills"];
  trouble: TaskStats["trouble"];
  /** How many words stand at each level of their score (wordScore.ts). */
  levels: Record<Level, number>;
};

/** The local day of each review, in SQL, on `grid`. */
function reviewDayIn(grid: DayGrid) {
  return sql<number>`cast((${reviewLog.reviewedAt} + ${grid.shift}) / ${DAY} as integer)`;
}

export type Streak = StatsOverview["streak"];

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
export function reviewActivity(db: Db, userId: number, grid: DayGrid, days: number): StatsOverview["activity"] {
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

/** Days start at midnight in `timeZone`, the owner's (TIME_ZONE). */
export function statsOverview(db: Db, userId: number, now: Date, timeZone: string): StatsOverview {
  const grid = dayGrid(now, timeZone);
  const { shift, dayOf, dateOf, startOf, today } = grid;
  const localDay = reviewDayIn(grid);
  const mine = eq(cards.userId, userId);

  const streak = reviewStreak(db, userId, grid);
  const activity = reviewActivity(db, userId, grid, ACTIVITY_DAYS);

  const wordsPerDay = new Map(
    db
      .select({ day: localDay, n: sql<number>`count(distinct ${reviewLog.cardId})` })
      .from(reviewLog)
      .innerJoin(cards, eq(cards.id, reviewLog.cardId))
      .where(and(mine, gte(reviewLog.reviewedAt, startOf(today - HISTORY_DAYS)), lt(reviewLog.reviewedAt, startOf(today))))
      .groupBy(localDay)
      .all()
      .map((r) => [r.day, r.n]),
  );
  const history = Array.from({ length: HISTORY_DAYS }, (_, i) => {
    const day = today - HISTORY_DAYS + i;
    return { day: dateOf(day), words: wordsPerDay.get(day) ?? 0 };
  });

  const learned =
    db
      .select({ n: sql<number>`count(distinct ${reviewStates.cardId})` })
      .from(reviewStates)
      .innerJoin(cards, sql`${cards.id} = ${reviewStates.cardId}`)
      .where(and(mine, reviewable))
      .get()?.n ?? 0;
  const modes = new Set<string>();
  const stateRows = db
    .select({
      mode: reviewStates.mode,
      state: reviewStates.state,
      mature: sql<number>`${reviewStates.scheduledDays} >= ${MATURE_DAYS}`,
      n: sql<number>`count(*)`,
    })
    .from(reviewStates)
    .innerJoin(cards, sql`${cards.id} = ${reviewStates.cardId}`)
    .where(and(mine, reviewable))
    .groupBy(reviewStates.mode, reviewStates.state, sql`3`)
    .all();
  const byMode: StatsOverview["cards"]["byMode"] = {};
  for (const { mode, state, mature, n } of stateRows) {
    modes.add(mode);
    const counts = (byMode[mode] ??= { new: 0, learning: 0, young: 0, mature: 0 });
    // ts-fsrs states: 0 new, 1 learning, 2 review, 3 relearning.
    if (state === 0) counts.new += n;
    else if (state === 2) counts[mature ? "mature" : "young"] += n;
    else counts.learning += n;
  }

  const pending = newCards(db, userId, now);

  return {
    today: dateOf(today),
    streak,
    activity,
    forecast: forecastDays(db, userId, now, grid, modes),
    history,
    learned,
    learning: pending.learning,
    toLearn: pending.queued,
    pace: learnPace(db, userId, today, startOf, dayOf),
    learnedDays: learnedPerDay(db, userId, today, startOf, dateOf, shift),
    retention: retentionByMode(db, userId, now, modes),
    targetRetention: Object.fromEntries([...modes].map((mode) => [mode, getFsrsSetup(db, userId, mode as ReviewMode).desiredRetention])),
    cards: { total: db.select({ n: sql<number>`count(*)` }).from(cards).where(mine).get()?.n ?? 0, byMode },
    speech: speechStats(db, userId, today, startOf, dateOf, dayOf),
    ...taskStats(db, userId, now),
    levels: levelCounts(db, userId, now),
  };
}

/**
 * See StatsOverview.forecast. `modes` are the modes with learned words (each day lists them all,
 * with 0 when nothing is due); left out, they are looked up.
 */
export function forecastDays(db: Db, userId: number, now: Date, grid: DayGrid, modes?: Set<string>): StatsOverview["forecast"] {
  modes ??= modesInUse(db, userId);
  const forecast = Array.from({ length: FORECAST_DAYS }, (_, i) => ({
    day: grid.dateOf(grid.today + i),
    due: Object.fromEntries([...modes].map((mode) => [mode, 0])) as ByMode<number>,
    words: 0,
  }));
  for (const [day, byCard] of simulateReviews(db, userId, now, grid.today, grid.dayOf)) {
    const entry = forecast[day - grid.today]!;
    entry.words = byCard.size;
    for (const cardModes of byCard.values()) for (const mode of cardModes) entry.due[mode] = (entry.due[mode] ?? 0) + 1;
  }
  return forecast;
}

/** See StatsOverview.retention. */
export function retentionByMode(db: Db, userId: number, now: Date, modes?: Set<string>): StatsOverview["retention"] {
  const retention: StatsOverview["retention"] = {};
  for (const mode of modes ?? modesInUse(db, userId)) retention[mode] = { reviews: 0, recalled: 0 };
  // Spelled out: drizzle leaves single-table columns unqualified, which would bind them to `p`.
  const previous = sql<number | null>`(
    select max(p.reviewed_at) from review_log p
    where p.card_id = review_log.card_id and p.mode = review_log.mode and p.reviewed_at < review_log.reviewed_at
  )`;
  const recallRows = db
    .select({ mode: reviewLog.mode, rating: reviewLog.rating, at: reviewLog.reviewedAt, previous })
    .from(reviewLog)
    .innerJoin(cards, eq(cards.id, reviewLog.cardId))
    .where(and(eq(cards.userId, userId), gte(reviewLog.reviewedAt, new Date(now.getTime() - RETENTION_DAYS * DAY))))
    .all();
  for (const { mode, rating, at, previous: prev } of recallRows) {
    if (prev === null || at.getTime() - prev < MIN_RECALL_GAP) continue;
    const r = (retention[mode] ??= { reviews: 0, recalled: 0 });
    r.reviews += 1;
    if (rating !== "again") r.recalled += 1;
  }
  return retention;
}

/** Modes that have learned words. */
function modesInUse(db: Db, userId: number): Set<string> {
  const rows = db
    .selectDistinct({ mode: reviewStates.mode })
    .from(reviewStates)
    .innerJoin(cards, sql`${cards.id} = ${reviewStates.cardId}`)
    .where(and(eq(cards.userId, userId), reviewable))
    .all();
  return new Set(rows.map((r) => r.mode));
}

function speechStats(
  db: Db,
  userId: number,
  today: number,
  startOf: (day: number) => Date,
  dateOf: (day: number) => string,
  dayOf: (ms: number) => number,
): StatsOverview["speech"] {
  const firstWeekDay = today - SPEECH_WEEKS * 7 + 1;
  const rows = db
    .select({ at: attempts.createdAt, score: attempts.score, targetPhones: attempts.targetPhones, errors: attempts.errors })
    .from(attempts)
    .innerJoin(cards, eq(cards.id, attempts.cardId))
    .where(and(eq(cards.userId, userId), gte(attempts.createdAt, startOf(firstWeekDay))))
    .all();

  const weeks = Array.from({ length: SPEECH_WEEKS }, (_, i) => ({
    start: dateOf(firstWeekDay + i * 7),
    attempts: 0,
    total: 0,
  }));
  type Window = { attempts: number; errors: number };
  const recent = new Map<string, Window>();
  const previous = new Map<string, Window>();
  for (const row of rows) {
    const day = dayOf(row.at.getTime());
    const week = weeks[Math.floor((day - firstWeekDay) / 7)];
    if (week) {
      week.attempts += 1;
      week.total += row.score;
    }
    const age = today - day;
    const window = age < TREND_DAYS ? recent : age < 2 * TREND_DAYS ? previous : undefined;
    if (window) countPhones(window, row.targetPhones, row.errors);
  }

  // The same rule as recordAttempt: only "wrong" sounds are errors.
  const overall = db
    .select({ phone: phoneStats.phone, attempts: phoneStats.attempts, errors: phoneStats.errors })
    .from(phoneStats)
    .where(and(eq(phoneStats.userId, userId), gte(phoneStats.attempts, MIN_SOUND_ATTEMPTS), sql`${phoneStats.errors} > 0`))
    .orderBy(desc(sql`cast(${phoneStats.errors} as real) / ${phoneStats.attempts}`), desc(phoneStats.attempts))
    .limit(8)
    .all();

  return {
    weeks: weeks.map(({ start, attempts: n, total }) => ({
      start,
      attempts: n,
      avgScore: n ? Math.round(total / n) : null,
    })),
    sounds: overall.map((s) => ({
      ...s,
      recent: recent.get(s.phone) ?? { attempts: 0, errors: 0 },
      previous: previous.get(s.phone) ?? { attempts: 0, errors: 0 },
    })),
  };
}

function countPhones(into: Map<string, { attempts: number; errors: number }>, targetPhones: string[], errors: unknown[]) {
  const wrong = new Map<string, number>();
  for (const e of errors as { status?: string; expected?: { ipa?: string } | null }[]) {
    const ipa = e.status === "wrong" ? e.expected?.ipa : undefined;
    if (ipa) wrong.set(ipa, (wrong.get(ipa) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  for (const phone of targetPhones) seen.set(phone, (seen.get(phone) ?? 0) + 1);
  for (const [phone, n] of seen) {
    const w = (into.get(phone) ?? { attempts: 0, errors: 0 }) as { attempts: number; errors: number };
    w.attempts += n;
    w.errors += Math.min(wrong.get(phone) ?? 0, n);
    into.set(phone, w);
  }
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

/**
 * The reviews of the coming FORECAST_DAYS, day → card → modes: every state of a learned word is
 * reviewed when due (overdue ones today) and rated "good", again and again, with its mode's FSRS
 * setup. No fuzz, so the screen doesn't change between two loads.
 */
function simulateReviews(db: Db, userId: number, now: Date, today: number, dayOf: (ms: number) => number) {
  const rows = db
    .select({ cardId: reviewStates.cardId, mode: reviewStates.mode, state: reviewStates })
    .from(reviewStates)
    .innerJoin(cards, sql`${cards.id} = ${reviewStates.cardId}`)
    .where(and(eq(cards.userId, userId), reviewable))
    .all();
  const schedulers = new Map<string, ReturnType<typeof schedulerFor>>();
  const out = new Map<number, Map<number, Set<string>>>();
  const end = today + FORECAST_DAYS;
  for (const { cardId, mode, state } of rows) {
    let scheduler = schedulers.get(mode);
    if (!scheduler) schedulers.set(mode, (scheduler = schedulerFor(getFsrsSetup(db, userId, mode), false)));
    let card = fromStateRow(state);
    for (let step = 0; step < MAX_STEPS; step++) {
      const at = new Date(Math.max(card.due.getTime(), now.getTime()));
      const day = dayOf(at.getTime());
      if (day >= end) break;
      let byCard = out.get(day);
      if (!byCard) out.set(day, (byCard = new Map()));
      let modes = byCard.get(cardId);
      if (!modes) byCard.set(cardId, (modes = new Set()));
      modes.add(mode);
      card = scheduler.next(card, at, ratings.good).card;
    }
  }
  return out;
}

/** How many words were learned lately, for "at this pace": see StatsOverview.pace. */
function learnPace(db: Db, userId: number, today: number, startOf: (day: number) => Date, dayOf: (ms: number) => number): StatsOverview["pace"] {
  const learnedAt = and(eq(cards.userId, userId), eq(cards.introduction, "learned"), isNotNull(cards.introducedAt));
  const first = db
    .select({ at: sql<number | null>`min(${cards.introducedAt})` })
    .from(cards)
    .where(and(learnedAt, gte(cards.introducedAt, startOf(today - PACE_DAYS + 1))))
    .get()?.at;
  if (first == null) return { days: PACE_DAYS, learned: 0 };
  const firstDay = Math.max(today - PACE_DAYS + 1, dayOf(first));
  const learned =
    db
      .select({ n: sql<number>`count(*)` })
      .from(cards)
      .where(and(learnedAt, gte(cards.introducedAt, startOf(firstDay))))
      .get()?.n ?? 0;
  return { days: today - firstDay + 1, learned };
}

/** See StatsOverview.learnedDays. */
function learnedPerDay(
  db: Db,
  userId: number,
  today: number,
  startOf: (day: number) => Date,
  dateOf: (day: number) => string,
  shift: number,
): StatsOverview["learnedDays"] {
  const localDay = sql<number>`cast((${cards.introducedAt} + ${shift}) / ${DAY} as integer)`;
  const counts = new Map(
    db
      .select({ day: localDay, n: sql<number>`count(*)` })
      .from(cards)
      .where(and(eq(cards.userId, userId), eq(cards.introduction, "learned"), gte(cards.introducedAt, startOf(today - HISTORY_DAYS))))
      .groupBy(localDay)
      .all()
      .map((r) => [r.day, r.n]),
  );
  return Array.from({ length: HISTORY_DAYS + 1 }, (_, i) => {
    const day = today - HISTORY_DAYS + i;
    return { day: dateOf(day), words: counts.get(day) ?? 0 };
  });
}
