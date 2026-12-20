import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { sessionLogs, taskAnswers } from "./db/schema.js";
import { answeredTasks, backfillTaskAnswers } from "./taskStats.js";
import { testApp } from "./testing.js";

const at = (minutes: number) => new Date(Date.UTC(2026, 9, 19, 9, minutes)).toISOString();

function task(n: number, cardId: number, kind: string, result: "right" | "wrong", extra: Record<string, unknown> = {}) {
  return { n, at: at(n), phase: "main", card: { id: cardId, korean: "?", meaning: "?" }, mode: "speech", task: kind, answers: [], result, ...extra };
}

const log = (tasks: Record<string, unknown>[]) => ({ startedAt: at(0), screen: "learn", tasks, events: [] });

describe("answeredTasks", () => {
  it("counts a wrong first try as missed, keeps the phase and leaves out meetings and unanswered tasks", () => {
    const rows = answeredTasks([
      task(1, 5, "write", "right", { answers: [{ ok: false }, { ok: true }] }),
      task(2, 5, "write", "right", { answers: [{ note: "similar word" }, { ok: true }] }),
      task(3, 5, "say", "wrong"),
      task(4, 5, "intro", "right"),
      task(5, 5, "write", "wrong", { phase: "fix" }),
      { ...task(6, 5, "recall", "right"), result: "skipped" },
      { n: 7, task: "write", result: "right", phase: "main" },
    ]);
    expect(rows.map((r) => [r.n, r.task, r.phase, r.missed, r.soft, r.recovered])).toEqual([
      [1, "write", "main", true, false, true],
      [2, "write", "main", false, true, false],
      [3, "say", "main", true, false, false],
      [5, "write", "fix", true, false, false],
    ]);
  });
});

describe("skills and trouble words in GET /stats", () => {
  it("tallies first tries per skill and ranks the words missed most often", async () => {
    const t = testApp();
    await t.signIn();
    const ids: number[] = [];
    for (const korean of ["물", "불", "꽃"]) ids.push((await t.request("/cards", { body: { korean, meaning: `м-${korean}` } })).json.card.id);
    const [water, fire, flower] = ids as [number, number, number];
    const tasks = [
      task(1, water, "write", "wrong"),
      task(2, water, "dictation", "right", { answers: [{ ok: false }, { ok: true }] }),
      task(3, water, "write", "right", { answers: [{ ok: true }] }),
      task(4, fire, "say", "wrong"),
      task(5, fire, "choice", "right"),
      task(6, flower, "recall", "right"),
      task(7, flower, "cloze", "right"),
    ];
    // Saved as the session grows: the second save sends only from the task that changed (task 2 was
    // still open the first time), and its answers replace the first save's from there.
    await t.request("/session-logs/ABC234", { method: "PUT", body: log([tasks[0]!, { ...tasks[1]!, result: undefined, answers: [] }]) });
    await t.request("/session-logs/ABC234", { method: "PUT", body: { ...log(tasks.slice(1)), from: 1, eventsFrom: 0 } });

    const stats = (await t.request("/stats")).json;
    expect(stats.skills).toEqual([
      { skill: "recall", answers: 2, missed: 0, recent: { answers: 2, missed: 0 } },
      { skill: "choose", answers: 1, missed: 0, recent: { answers: 1, missed: 0 } },
      { skill: "write", answers: 2, missed: 1, recent: { answers: 2, missed: 1 } },
      { skill: "dictation", answers: 1, missed: 1, recent: { answers: 1, missed: 1 } },
      { skill: "speak", answers: 1, missed: 1, recent: { answers: 1, missed: 1 } },
    ]);
    expect(stats.trouble).toEqual([
      { card: { id: water, korean: "물", meaning: "м-물" }, answers: 3, missed: 2, skills: ["write", "dictation"] },
      { card: { id: fire, korean: "불", meaning: "м-불" }, answers: 2, missed: 1, skills: ["speak"] },
    ]);

    // Answers outlive the log, and a deleted card takes its answers with it.
    t.db.delete(sessionLogs).run();
    expect((await t.request(`/cards/${fire}`, { method: "DELETE" })).status).toBeLessThan(500);
    const after = (await t.request("/stats")).json;
    expect(after.trouble[0].card.id).toBe(water);
  });

  it("fills in answers from logs saved before the table existed, once", async () => {
    const t = testApp();
    await t.signIn();
    const id = (await t.request("/cards", { body: { korean: "물", meaning: "вода" } })).json.card.id;
    await t.request("/session-logs/ABC234", { method: "PUT", body: log([task(1, id, "write", "wrong")]) });
    t.db.delete(taskAnswers).run();
    expect(backfillTaskAnswers(t.db)).toBe(1);
    expect(backfillTaskAnswers(t.db)).toBe(0);
    expect(t.db.select().from(taskAnswers).all()).toEqual([expect.objectContaining({ logId: "ABC234", cardId: id, missed: true })]);
  });

  it("fills them in again once rows are older than their phase, keeping those whose log is gone", async () => {
    const t = testApp();
    await t.signIn();
    const id = (await t.request("/cards", { body: { korean: "물", meaning: "вода" } })).json.card.id;
    await t.request("/session-logs/ABC234", { method: "PUT", body: log([task(1, id, "write", "right"), task(2, id, "write", "wrong", { phase: "fix" })]) });
    t.db.update(taskAnswers).set({ phase: null }).run();
    t.db.delete(taskAnswers).where(eq(taskAnswers.n, 2)).run();
    t.db.insert(taskAnswers).values({ logId: "GONE22", n: 1, userId: t.db.select().from(taskAnswers).get()!.userId, cardId: id, task: "say", missed: false, answeredAt: new Date() }).run();
    expect(backfillTaskAnswers(t.db)).toBe(1);
    expect(backfillTaskAnswers(t.db)).toBe(0);
    const rows = t.db.select().from(taskAnswers).all().map((r) => [r.logId, r.n, r.phase]);
    expect(rows.sort()).toEqual([
      ["ABC234", 1, "main"],
      ["ABC234", 2, "fix"],
      ["GONE22", 1, "main"],
    ]);
  });
});

describe("GET /reviews/word-skills", () => {
  it("gives each word's answers per skill, fresh ones weighing more", async () => {
    const t = testApp();
    await t.signIn();
    const id = (await t.request("/cards", { body: { korean: "물", meaning: "вода" } })).json.card.id;
    const old = { ...task(1, id, "write", "wrong"), at: new Date(Date.UTC(2026, 8, 28, 10)).toISOString() }; // 21 days before
    await t.request("/session-logs/ABC234", { method: "PUT", body: log([old, task(2, id, "say", "right"), task(3, id, "aloud", "wrong")]) });
    const res = await t.request(`/reviews/word-skills?cardIds=${id},999`);
    expect(res.json.skills).toEqual({ [id]: { write: { answers: 0.5, missed: 0.5 }, speak: { answers: 2, missed: 1 } } });
  });
});
