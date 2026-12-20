import { request } from "./api";
import { wasHiddenSince } from "./resume";
import type { QueueItem } from "./types";

/**
 * A log of what a session showed and what was answered, task by task, kept on the server so
 * Claude can read it (MCP get_session_log) when something in a session went wrong. Nothing of it
 * is shown in the app: a long press on the progress bar or the summary heading copies the
 * session's short id to paste to Claude.
 *
 * The screen running the session opens a log, says which task is on screen (`logShown`) and how it
 * ended (`logOutcome`); the cards themselves add what was given (`logAnswer`), since only they see it.
 * Cards used outside a session log nothing.
 */

export interface LoggedAnswer {
  /** What the user typed, picked, built or said; "" for "Don't know". */
  given?: string;
  expected?: string;
  options?: string[];
  ok?: boolean;
  /** Speech: the scorer's score and what it heard wrong. */
  score?: number;
  heard?: string;
  note?: string;
}

interface Task {
  n: number;
  at: string;
  phase: "main" | "fix" | "extra";
  card: { id: number; korean: string; meaning: string };
  mode: string;
  task: string;
  learn?: string;
  prompt?: string;
  answers: LoggedAnswer[];
  result?: "right" | "wrong" | "skipped";
  rating?: string;
  ms?: number;
  server?: string;
  /** The page froze while the task was on screen: the longest freeze and all of them, in ms (over 100 ms only). */
  stall?: { max: number; total: number };
}

interface Log {
  id: string;
  startedAt: string;
  screen: string;
  client: string;
  tasks: Task[];
  events: Record<string, unknown>[];
  /**
   * What the server has: tasks before `dirty` haven't changed since they were sent, nor the first
   * `sentEvents` events (events only ever come at the end). A save sends only the rest.
   */
  dirty: number;
  sentEvents: number;
}

// No 0/O or 1/I/L, so it reads and types back without doubt (the server checks the same set).
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const SAVE_AFTER_MS = 1500;
const MAX_TASKS = 600;

let log: Log | undefined;
let current: { task: Task; key: number; shownAt: number } | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

// Freezes of the page, for "the app lags": a timer that should tick every TICK_MS and comes late
// tells how long the main thread was busy. Off screen timers stop, so that time doesn't count.
const TICK_MS = 250;
const STALL_MS = 100;
let ticker: ReturnType<typeof setInterval> | undefined;
let lastTick = 0;
let lastTickAt = 0;
let stall = { max: 0, total: 0 };

function tick() {
  const now = performance.now();
  const late = now - lastTick - TICK_MS;
  const away = wasHiddenSince(lastTickAt);
  lastTick = now;
  lastTickAt = Date.now();
  if (away || late < STALL_MS) return;
  stall.max = Math.max(stall.max, Math.round(late));
  stall.total += Math.round(late);
}

function watchStalls(on: boolean) {
  clearInterval(ticker);
  ticker = undefined;
  stall = { max: 0, total: 0 };
  if (!on) return;
  lastTick = performance.now();
  lastTickAt = Date.now();
  ticker = setInterval(tick, TICK_MS);
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}

/** A new session log; returns its id. */
export function startLog(screen: string): string {
  void flushLog();
  log = { id: newId(), startedAt: new Date().toISOString(), screen, client: navigator.userAgent.slice(0, 300), tasks: [], events: [], dirty: 0, sentEvents: 0 };
  current = undefined;
  watchStalls(true);
  logEvent("start");
  return log.id;
}

/** The session's screen is gone: what is left goes out. */
export function endLog(): void {
  if (!log) return;
  if (current && !current.task.result) logOutcome({ result: "skipped", note: "on screen when the session was left" });
  logEvent("left");
  void flushLog();
  log = undefined;
  current = undefined;
  watchStalls(false);
}

export const currentLogId = (): string | undefined => log?.id;

/**
 * A task is on screen: how it is asked (`task`), from which item. `key` tells one showing from the
 * next (the screen's step), so the same showing told twice is one task.
 */
export function logShown(key: number, item: QueueItem, task: string, phase: "main" | "fix" | "extra", prompt?: string): void {
  if (!log || current?.key === key) return;
  if (current && !current.task.result) logOutcome({ result: "skipped", note: "left without an answer" });
  const entry: Task = {
    n: log.tasks.length + 1,
    at: new Date().toISOString(),
    phase,
    card: { id: item.card.id, korean: item.card.korean, meaning: item.card.meaning },
    mode: item.mode,
    task,
    ...(item.learn ? { learn: item.learn.check ? "check" : item.learn.kind } : {}),
    ...(prompt ? { prompt } : {}),
    answers: [],
  };
  if (log.tasks.length < MAX_TASKS) log.tasks.push(entry);
  current = { task: entry, key, shownAt: performance.now() };
  stall = { max: 0, total: 0 };
  if (entry.learn === "intro" && phase === "main") tellMet(item.card.id, log.id);
}

/**
 * A new word is on screen as new: the server counts it towards this session's new words (the rule
 * of at most two in two sessions in a row, apps/api newCards.ts). Sent at once and on its own, not
 * with the log, which may reach the server late or not at all.
 */
function tellMet(cardId: number, session: string): void {
  void request("POST", `/cards/${cardId}/learning/met`, { body: { session }, resend: true, fallback: () => ({ ok: true }) }).catch(() => undefined);
}

/**
 * "No new words this session" on a word as it was met: it no longer counts towards this session's
 * new words, so the next session may meet it (and another) as new.
 */
export function logNotMet(cardId: number): void {
  if (!log) return;
  void request("POST", `/cards/${cardId}/learning/unmet`, { body: { session: log.id }, resend: true, fallback: () => ({ ok: true }) }).catch(() => undefined);
}

/** Task `task` of the current log changed: the next save sends it again. */
function touched(task: Task): void {
  if (log) log.dirty = Math.min(log.dirty, task.n - 1);
}

/** What the user gave on the task on screen; each try adds one. */
export function logAnswer(answer: LoggedAnswer): void {
  if (!log || !current) return;
  current.task.answers.push(Object.fromEntries(Object.entries(answer).filter(([, v]) => v !== undefined)));
  touched(current.task);
}

/** How the task on screen ended; returns its number, for what the server says about it later. */
export function logOutcome(outcome: { result?: Task["result"]; ok?: boolean; rating?: string; note?: string }): number | undefined {
  if (!log || !current) return undefined;
  const { task } = current;
  task.result = outcome.result ?? (outcome.ok === false || outcome.rating === "again" ? "wrong" : "right");
  if (outcome.rating) task.rating = outcome.rating;
  if (outcome.note) task.answers.push({ note: outcome.note });
  task.ms = Math.round(performance.now() - current.shownAt);
  if (stall.max) task.stall = { ...stall };
  touched(task);
  save();
  return task.n;
}

/** Where a new word stands after the answer to task `n`, as the server said. */
export function logServer(n: number | undefined, status: string): void {
  const task = n === undefined ? undefined : log?.tasks[n - 1];
  if (!task) return;
  task.server = task.server ? `${task.server}, ${status}` : status;
  touched(task);
  save();
}

export function logEvent(what: string, detail?: Record<string, unknown>): void {
  if (!log) return;
  if (log.events.length < MAX_TASKS) log.events.push({ at: new Date().toISOString(), what, ...(detail ?? {}) });
  save();
}

function save(): void {
  clearTimeout(timer);
  timer = setTimeout(() => void flushLog(), SAVE_AFTER_MS);
}

// One save at a time, in order: a later part must not reach the server before the one it follows.
let saving: Promise<void> | undefined;

/**
 * Sends what changed in the log since its last save; a failure is let go, the next save sends it
 * again. A session left before its first answer isn't kept, unless its id was just copied (`force`).
 * Resolves once every save asked for so far is done.
 */
export function flushLog(force = false): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  const target = log;
  if (!target || (!force && !target.tasks.some((t) => t.result))) return saving ?? Promise.resolve();
  const run = () => sendPart(target, force);
  const next = saving ? saving.then(run) : run();
  saving = next;
  void next.finally(() => {
    if (saving === next) saving = undefined;
  });
  return next;
}

type SaveAnswer = { ok?: boolean; error?: string; tasks?: number; events?: number };

async function sendPart(target: Log, force: boolean, again = false): Promise<void> {
  const from = target.dirty;
  const eventsFrom = target.sentEvents;
  if (!force && from >= target.tasks.length && eventsFrom >= target.events.length) return;
  target.dirty = target.tasks.length;
  target.sentEvents = target.events.length;
  const { id, startedAt, screen, client } = target;
  const body = { startedAt, screen, client, tasks: target.tasks.slice(from), events: target.events.slice(eventsFrom), from, eventsFrom };
  const res = await request<SaveAnswer>("PUT", `/session-logs/${id}`, { body, accept: [409], resend: true, fallback: () => ({ ok: true }) }).catch(
    () => undefined,
  );
  if (res?.ok) return;
  // Not saved: the part goes again next time, from where the server stands if it said so.
  const has = res?.error === "gap" ? { tasks: res.tasks ?? 0, events: res.events ?? 0 } : { tasks: from, events: eventsFrom };
  target.dirty = Math.min(target.dirty, has.tasks);
  target.sentEvents = Math.min(target.sentEvents, has.events);
  if (res?.error === "gap" && !again) await sendPart(target, force, true);
}

// Leaving the app is often the end of a session: what it has goes out before iOS freezes the page.
if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && timer) void flushLog();
  });
