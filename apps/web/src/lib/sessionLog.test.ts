import { beforeEach, describe, expect, it, vi } from "vitest";

type Body = { tasks: Record<string, unknown>[]; events: { what: string }[]; from?: number; eventsFrom?: number; session?: string };
const sent: { path: string; body: Body }[] = [];
// What the server answers a save; by default it takes it.
let answer: (body: Body) => unknown = () => ({ ok: true });
vi.mock("./api", () => ({
  request: async (_method: string, path: string, opts: { body: Body }) => {
    sent.push({ path, body: structuredClone(opts.body) });
    return answer(opts.body);
  },
}));

const { endLog, flushLog, logAnswer, logOutcome, logServer, logShown, startLog } = await import("./sessionLog");
import type { Card, QueueItem } from "./types";

const item = (id: number, learn?: QueueItem["learn"]): QueueItem => ({
  card: { id, korean: `단어${id}`, meaning: `слово ${id}` } as Card,
  mode: "speech",
  due: "",
  state: 0,
  reps: 1,
  lapses: 0,
  ...(learn ? { learn } : {}),
});

describe("session log", () => {
  beforeEach(() => {
    sent.length = 0;
    answer = () => ({ ok: true });
  });

  it("sends only what changed since the last save, and again from where the server stands after a lost one", async () => {
    startLog("learn");
    logShown(1, item(1), "choice", "main");
    logOutcome({ rating: "good" });
    logShown(2, item(2), "choice", "main");
    await flushLog();
    expect(sent.at(-1)!.body).toMatchObject({ from: 0, eventsFrom: 0, tasks: [{ n: 1 }, { n: 2 }] });
    // Task 2 is answered and the server's word on task 1 comes: both go again, task 1 first.
    logOutcome({ rating: "good" });
    logServer(1, "ok");
    logShown(3, item(3), "choice", "main");
    await flushLog();
    expect(sent.at(-1)!.body).toMatchObject({ from: 0, eventsFrom: 1, tasks: [{ n: 1 }, { n: 2 }, { n: 3 }], events: [] });
    logOutcome({ rating: "good" });
    await flushLog();
    expect(sent.at(-1)!.body).toMatchObject({ from: 2, tasks: [{ n: 3, result: "right" }] });
    // A save lost on the way: the next one starts where the server says it stands.
    logShown(4, item(4), "choice", "main");
    logOutcome({ rating: "good" });
    answer = (body) => (body.from === 3 ? { error: "gap", tasks: 2, events: 1 } : { ok: true });
    const before = sent.length;
    await flushLog();
    expect(sent.slice(before).map((r) => r.body.from)).toEqual([3, 2]);
    expect(sent.at(-1)!.body.tasks.map((t) => t.n)).toEqual([3, 4]);
    // Nothing new, nothing sent.
    await flushLog();
    expect(sent.length).toBe(before + 2);
    endLog();
    await flushLog();
  });

  it("tells the server at once that a new word was shown as new in this session", async () => {
    const id = startLog("learn");
    logShown(1, item(7, { kind: "intro" }), "intro", "main");
    expect(sent).toEqual([{ path: "/cards/7/learning/met", body: { session: id } }]);
    logShown(2, item(8, { kind: "build" }), "build", "main");
    expect(sent).toHaveLength(1);
    endLog();
  });

  it("logs each task with what was given and how it ended, and sends it under the session's id", async () => {
    const id = startLog("learn");
    expect(id).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    const word = item(1, { kind: "write" });
    logShown(1, word, "write", "main");
    logShown(1, word, "write", "main");
    logAnswer({ given: "단어", expected: "단어1", ok: false });
    const n = logOutcome({ ok: false });
    logShown(2, item(2), "choice", "main");
    // The server's answer comes once the next task is on screen.
    logServer(n, "missed step 1");
    logOutcome({ rating: "good" });
    // The same word again later is a task of its own.
    logShown(3, word, "write", "fix");
    endLog();
    await Promise.resolve();

    expect(sent).toHaveLength(1);
    const { path, body } = sent[0]!;
    expect(path).toBe(`/session-logs/${id}`);
    expect(body.tasks).toEqual([
      expect.objectContaining({ n: 1, task: "write", learn: "write", answers: [{ given: "단어", expected: "단어1", ok: false }], result: "wrong", server: "missed step 1" }),
      expect.objectContaining({ n: 2, task: "choice", result: "right", rating: "good" }),
      expect.objectContaining({ n: 3, phase: "fix", result: "skipped" }),
    ]);
    expect(body.events.map((e) => e.what)).toEqual(["start", "left"]);
  });

  it("doesn't keep a session left before its first answer, unless its id was asked for", async () => {
    startLog("learn");
    await flushLog();
    expect(sent).toHaveLength(0);
    await flushLog(true);
    expect(sent).toHaveLength(1);
    endLog();
  });

  it("notes how long the page froze while a task was on screen", async () => {
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    startLog("learn");
    logShown(1, item(1), "choice", "main");
    // Ticks on time, then one 600 ms late: the main thread was busy.
    for (const step of [250, 250, 850, 250]) {
      now += step;
      vi.advanceTimersByTime(250);
    }
    logOutcome({ rating: "good" });
    logShown(2, item(2), "choice", "main");
    now += 250;
    vi.advanceTimersByTime(250);
    logOutcome({ rating: "good" });
    endLog();
    await flushLog();
    const tasks = sent.at(-1)!.body.tasks;
    expect(tasks[0]!.stall).toEqual({ max: 600, total: 600 });
    expect(tasks[1]!.stall).toBeUndefined();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});
