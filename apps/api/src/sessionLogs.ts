import { and, desc, eq, notInArray } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db/client.js";
import { sessionLogs } from "./db/schema.js";
import { indexSessionTasks } from "./taskStats.js";

/** How many sessions are kept per user; older ones are dropped as new ones come in. */
export const KEEP_LOGS = 50;
/** Tasks kept per session; a session runs to about 40, so this only stops a runaway. */
export const MAX_TASKS = 600;

/** Short, unambiguous when read off a screen or typed: no 0/O, 1/I/L. */
export const LOG_ID = /^[2-9A-HJKMNP-Z]{6}$/;

// The app decides what goes in a task; the server keeps it as it came, within reason.
const loose = z.record(z.string(), z.unknown());

export const sessionLogSchema = z.object({
  startedAt: z.iso.datetime(),
  screen: z.string().max(40),
  client: z.string().max(300).optional(),
  tasks: z.array(loose).max(MAX_TASKS),
  events: z.array(loose).max(MAX_TASKS),
  /**
   * Where `tasks` and `events` start in the log: the app sends only what changed since its last save
   * (a task changes until it is answered and the server's word on it is in). Left out, from the start.
   */
  from: z.number().int().min(0).max(MAX_TASKS).optional(),
  eventsFrom: z.number().int().min(0).max(MAX_TASKS).optional(),
});

export type SessionLogInput = z.infer<typeof sessionLogSchema>;

export interface SessionLog extends Omit<SessionLogInput, "from" | "eventsFrom"> {
  id: string;
  updatedAt: string;
}

/**
 * `saved` with how many tasks and events the log holds now; `gap` when the part sent starts past
 * the end of what is kept (an earlier save was lost), with what is kept, for the app to send again
 * from there; `not_yours` when the id is someone else's.
 */
export type SaveResult = { status: "saved" | "gap"; tasks: number; events: number } | { status: "not_yours" };

/**
 * Saves a session's log as it stands so far: the app sends the part that changed since its last
 * save (`from`, `eventsFrom`), or all of it. Only the tasks sent are indexed again.
 */
export function saveSessionLog(db: Db, userId: number, id: string, log: SessionLogInput, now: Date): SaveResult {
  return db.transaction((tx): SaveResult => {
    const existing = tx.select({ userId: sessionLogs.userId, data: sessionLogs.data }).from(sessionLogs).where(eq(sessionLogs.id, id)).get();
    if (existing && existing.userId !== userId) return { status: "not_yours" };
    const kept = (existing?.data ?? {}) as { tasks?: unknown[]; events?: unknown[] };
    const keptTasks = kept.tasks ?? [];
    const keptEvents = kept.events ?? [];
    const from = log.from ?? 0;
    const eventsFrom = log.eventsFrom ?? 0;
    if (from > keptTasks.length || eventsFrom > keptEvents.length)
      return { status: "gap", tasks: keptTasks.length, events: keptEvents.length };
    const tasks = [...keptTasks.slice(0, from), ...log.tasks].slice(0, MAX_TASKS) as Record<string, unknown>[];
    const events = [...keptEvents.slice(0, eventsFrom), ...log.events].slice(0, MAX_TASKS) as Record<string, unknown>[];
    const data = { startedAt: log.startedAt, screen: log.screen, ...(log.client ? { client: log.client } : {}), tasks, events };
    const row = { startedAt: new Date(log.startedAt), updatedAt: now, data, screen: log.screen, tasks: tasks.length };
    tx.insert(sessionLogs)
      .values({ id, userId, ...row })
      .onConflictDoUpdate({ target: sessionLogs.id, set: row })
      .run();
    // Kept on after the log itself is dropped below, for the stats.
    indexSessionTasks(tx, userId, id, tasks.slice(from), from);
    const keep = tx
      .select({ id: sessionLogs.id })
      .from(sessionLogs)
      .where(eq(sessionLogs.userId, userId))
      .orderBy(desc(sessionLogs.startedAt))
      .limit(KEEP_LOGS)
      .all()
      .map((r) => r.id);
    tx.delete(sessionLogs)
      .where(and(eq(sessionLogs.userId, userId), notInArray(sessionLogs.id, keep)))
      .run();
    return { status: "saved", tasks: tasks.length, events: events.length };
  });
}

/** One of the user's sessions by its id, or their latest ones (`back` skips the most recent few). */
export function sessionLog(db: Db, userId: number, id: string): SessionLog | undefined {
  const row = db
    .select()
    .from(sessionLogs)
    .where(and(eq(sessionLogs.userId, userId), eq(sessionLogs.id, id.trim().toUpperCase())))
    .get();
  return row && toLog(row);
}

export function recentSessionLogs(db: Db, userId: number, limit: number, back = 0): SessionLog[] {
  return db
    .select()
    .from(sessionLogs)
    .where(eq(sessionLogs.userId, userId))
    .orderBy(desc(sessionLogs.startedAt))
    .limit(limit)
    .offset(back)
    .all()
    .map(toLog);
}

/** Session ids with their start and size, newest first, for picking one. */
export function listSessionLogs(db: Db, userId: number, limit: number) {
  return recentSessionLogs(db, userId, limit).map(({ id, startedAt, updatedAt, screen, tasks }) => ({
    id,
    startedAt,
    updatedAt,
    screen,
    tasks: tasks.length,
    mistakes: tasks.filter((t) => t.result === "wrong").length,
  }));
}

function toLog(row: typeof sessionLogs.$inferSelect): SessionLog {
  const data = row.data as unknown as SessionLogInput;
  return { id: row.id, ...data, startedAt: row.startedAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

