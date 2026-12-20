import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCards } from "./cardStore.js";
import { testApp } from "./testing.js";
import { OWNER_ID } from "./users.js";

async function signedIn() {
  const t = testApp();
  await t.signIn();
  return t;
}

/** Cards as Claude adds them through MCP. */
function fromClaude(t: Awaited<ReturnType<typeof signedIn>>, n: number) {
  const words = Array.from({ length: n }, (_, i) => ({ korean: `단어${String.fromCharCode(0xac00 + i)}`, meaning: `слово ${i}`, tags: [] }));
  return createCards(t.db, OWNER_ID, words, "claude", t.clock.now).created;
}

const HOUR = 3_600_000;

describe("new words", () => {
  it("wait in the pool, a few learned at a time, oldest first", async () => {
    const t = testApp({}, { learnNewWords: false });
    await t.signIn();
    const claude = fromClaude(t, 6);
    t.clock.now = new Date(t.clock.now.getTime() + HOUR);
    await t.request("/cards", { body: { korean: "물", meaning: "вода" } });

    const stats = (await t.request("/reviews/stats")).json;
    expect(stats.due).toEqual({ meaning: 0, speech: 0, listening: 0 });
    expect(stats.newCards).toMatchObject({ queued: 7, learning: 0, started: 0, fresh: 2, pool: 7 });
    // Today previews what "Учить" comes to: the first session meets two.
    expect(stats.newCards.next).toEqual(claude.slice(0, 2).map((c) => c.korean));
    expect((await t.request("/reviews/queue?mode=meaning")).json.items).toHaveLength(0);

    const learning = (await t.request("/cards/learning")).json;
    expect(learning.items.map((i: any) => i.card.id)).toEqual(claude.slice(0, 3).map((c) => c.id));
    expect(learning.items.every((i: any) => i.step === 0)).toBe(true);
    expect(learning.pool).toBe(4);
    // Today shows how many are in learning and which come first: those, then the pool. Not met yet, they are new to the next session.
    const after = (await t.request("/reviews/stats")).json.newCards;
    expect(after).toMatchObject({ learning: 3, started: 0, fresh: 2 });
    expect(after.next).toEqual(claude.slice(0, 3).map((c) => c.korean));
    // Asking again gives the same words.
    expect((await t.request("/cards/learning")).json.items.map((i: any) => i.card.id)).toEqual(learning.items.map((i: any) => i.card.id));
  });

  it("climb the ladder, a miss one step down, then wait for a check and enter reviews", async () => {
    const t = testApp({}, { learnNewWords: false });
    await t.signIn();
    const words = fromClaude(t, 6);
    const id = words[0]!.id;
    await t.request("/cards/learning");
    const answer = (ok: boolean, card = id) => t.request(`/cards/${card}/learning`, { body: { ok } }).then((r) => r.json);

    expect(await answer(true)).toEqual({ status: "climbed", step: 1 });
    expect(await answer(false)).toEqual({ status: "missed", step: 0 });
    // Back on step 0 it has been met already: it is built again next time, not met as a new word.
    let items = (await t.request("/cards/learning")).json.items;
    expect(items.find((i: any) => i.card.id === id)).toMatchObject({ step: 0, met: true });
    expect(items.find((i: any) => i.card.id === words[1]!.id).met).toBeUndefined();
    expect(await answer(false)).toEqual({ status: "missed", step: 0 });
    expect(await answer(true)).toEqual({ status: "climbed", step: 1 });
    expect(await answer(true)).toEqual({ status: "climbed", step: 2 });
    const passed = await answer(true);
    // At the top it makes room on the ladder: the fourth word comes in.
    expect(passed).toMatchObject({ status: "passed", next: { card: { id: words[3]!.id }, step: 0 } });
    let session = (await t.request("/cards/learning")).json;
    expect(session.items.map((i: any) => i.card.id)).not.toContain(id);
    expect(session.pool).toBe(2);

    // Three hours on, it is checked; a miss puts it back on the last step, not the bottom.
    t.clock.now = new Date(t.clock.now.getTime() + 3 * HOUR);
    session = (await t.request("/cards/learning")).json;
    expect(session.items[0]).toMatchObject({ card: { id }, step: "check" });
    expect(await answer(false)).toEqual({ status: "missed", step: 2 });
    expect((await t.request("/cards/learning")).json.items.find((i: any) => i.card.id === id).step).toBe(2);
    expect((await answer(true)).status).toBe("passed");
    t.clock.now = new Date(t.clock.now.getTime() + 3 * HOUR);
    // 01:00 in Seoul now: learned, it is due at the next midnight.
    expect(await answer(true)).toEqual({ status: "learned", due: "2026-10-20T15:00:00.000Z" });
    expect((await t.request(`/cards/${id}`)).json.card.queued).toBe(false);
    expect((await t.request("/reviews/stats")).json).toMatchObject({ learned: 1, learnedToday: 1 });
    // Statistics agree with Today, and the word is in tomorrow's forecast; three more are being learned.
    const overview = (await t.request("/stats?tz=540")).json;
    expect(overview).toMatchObject({ learned: 1, learning: 3 });
    expect(overview.forecast[1]).toMatchObject({ words: 1 });
    // Learned today, the first day of learning: the pace counts from it.
    expect(overview.pace).toEqual({ days: 1, learned: 1 });
    expect(overview.learnedDays.at(-1)).toEqual({ day: "2026-10-20", words: 1 });
    expect(overview.learnedDays.slice(0, -1).every((d: { words: number }) => d.words === 0)).toBe(true);
    expect(overview.toLearn).toBe((await t.request("/reviews/stats")).json.newCards.queued);
    expect((await answer(true)).status).toBeUndefined();
    expect((await t.request(`/cards/${id}/learning`, { body: { ok: true } })).status).toBe(409);
    expect((await t.request("/cards/999/learning", { body: { ok: true } })).status).toBe(404);
    expect((await t.request(`/cards/${id}/learning`, { body: {} })).status).toBe(400);
    t.clock.now = new Date("2026-10-20T15:00:00Z");
    expect((await t.request("/reviews/stats")).json.due.meaning).toBe(1);
  });

  it("keep coming with no daily cap: a word up the ladder makes room at once", async () => {
    const t = testApp({}, { learnNewWords: false });
    await t.signIn();
    const words = fromClaude(t, 10);
    await t.request("/cards/learning");
    const answer = (card: number) => t.request(`/cards/${card}/learning`, { body: { ok: true } }).then((r) => r.json);
    const climb = async (card: number) => {
      await answer(card);
      await answer(card);
      return answer(card);
    };
    // Three on the ladder; each one up it is replaced by the next from the pool, however many wait.
    for (let i = 0; i < 6; i++) expect((await climb(words[i]!.id)).next.card.id).toBe(words[i + 3]!.id);
    let session = (await t.request("/cards/learning")).json;
    expect(session.items.map((i: any) => i.card.id)).toEqual([words[6]!.id, words[7]!.id, words[8]!.id]);
    expect((await t.request("/reviews/stats")).json.newCards).toMatchObject({ started: 0, fresh: 2, pool: 1 });
    // Three on, the last one comes too; three hours later, the checks come first.
    expect((await climb(words[6]!.id)).next.card.id).toBe(words[9]!.id);
    t.clock.now = new Date(t.clock.now.getTime() + 3 * HOUR);
    session = (await t.request("/cards/learning")).json;
    expect(session.items.slice(0, 7).map((i: any) => i.step)).toEqual(Array(7).fill("check"));
  });

  it("meet no more than two new words in any two sessions in a row", async () => {
    const t = testApp({}, { learnNewWords: false });
    await t.signIn();
    const words = fromClaude(t, 8);
    // A session is known by its log; what it met, by the app saying so as each new word is shown.
    const task = (id: number) => ({ n: 1, card: { id }, task: "build", result: "right", answers: [] });
    const save = (id: string, minutes: number, tasks: unknown[], screen = "learn") =>
      t.request(`/session-logs/${id}`, {
        method: "PUT",
        body: { startedAt: new Date(t.clock.now.getTime() + minutes * 60_000).toISOString(), screen, tasks, events: [] },
      });
    const meet = (card: number, session: string) => t.request(`/cards/${card}/learning/met`, { body: { session } });
    const left = async (session?: string) => (await t.request(`/cards/learning${session ? `?session=${session}` : ""}`)).json.newLeft;
    const fresh = async () => (await t.request("/reviews/stats")).json.newCards.fresh;

    // No session before: two (Today says so before the words are taken onto the ladder).
    expect(await fresh()).toBe(2);
    expect(await left()).toBe(2);
    // The last session met one (told twice, still one): one is left for the next, and the asking session itself doesn't count.
    await save("AAAAA2", 1, [task(words[0]!.id)]);
    expect((await meet(words[0]!.id, "AAAAA2")).status).toBe(200);
    await meet(words[0]!.id, "AAAAA2");
    expect(await left("BBBBB2")).toBe(1);
    expect(await fresh()).toBe(1);
    await save("BBBBB2", 2, [task(words[1]!.id)]);
    await meet(words[1]!.id, "BBBBB2");
    expect(await left("BBBBB2")).toBe(1);
    // The next session sees only BBBBB2: one met, one left.
    expect(await left("CCCCC2")).toBe(1);
    // A word put off with "Not now" isn't met; a session left before its first task, or a review, is no session.
    await save("CCCCC2", 3, [task(words[2]!.id)]);
    await meet(words[2]!.id, "CCCCC2");
    t.clock.now = new Date(t.clock.now.getTime() + 60_000);
    expect((await t.request(`/cards/${words[2]!.id}/learning/skip`, { body: {} })).status).toBe(200);
    expect(await left("DDDDD2")).toBe(2);
    await save("DDDDD2", 4, []);
    await save("EEEEE2", 5, [{ n: 1, card: { id: 99 }, result: "right", answers: [] }], "meaning");
    expect(await left("FFFFF2")).toBe(2);
    // Words first answered on their ladder since the last session began count even if the word
    // shown as new was never told (the request lost with the end of the session).
    await save("FFFFF2", 6, [task(words[3]!.id)]);
    await meet(words[3]!.id, "FFFFF2");
    t.clock.now = new Date(t.clock.now.getTime() + 7 * 60_000);
    await t.request(`/cards/${words[4]!.id}/learning`, { body: { ok: true } });
    expect(await left("GGGGG2")).toBe(0);
    expect(await fresh()).toBe(0);
    // Only the user's own new words can be told as met, and only with a session id.
    expect((await meet(999, "GGGGG2")).status).toBe(404);
    expect((await meet(words[5]!.id, "nope")).status).toBe(400);
  });

  it("tell Today how many new words the next session meets, after the last one", async () => {
    const t = testApp({}, { learnNewWords: false });
    await t.signIn();
    const words = fromClaude(t, 5);
    await t.request("/session-logs/AAAAA2", {
      method: "PUT",
      body: { startedAt: t.clock.now.toISOString(), screen: "learn", tasks: [{ n: 1, card: { id: words[0]!.id }, learn: "intro", result: "right", answers: [] }], events: [] },
    });
    await t.request(`/cards/${words[0]!.id}/learning/met`, { body: { session: "AAAAA2" } });
    expect((await t.request("/reviews/stats")).json.newCards.fresh).toBe(1);
  });

  it("no new words this session: the word shown doesn't count, and stays first in line", async () => {
    const t = testApp({}, { learnNewWords: false });
    await t.signIn();
    const words = fromClaude(t, 5);
    const first = (await t.request("/cards/learning")).json.items[0].card.id;
    await t.request("/session-logs/AAAAA2", {
      method: "PUT",
      body: { startedAt: t.clock.now.toISOString(), screen: "learn", tasks: [{ n: 1, card: { id: first }, learn: "intro", result: "skipped", answers: [] }], events: [] },
    });
    await t.request(`/cards/${first}/learning/met`, { body: { session: "AAAAA2" } });
    expect((await t.request("/reviews/stats")).json.newCards.fresh).toBe(1);
    expect((await t.request(`/cards/${first}/learning/unmet`, { body: { session: "AAAAA2" } })).status).toBe(200);
    expect((await t.request("/reviews/stats")).json.newCards.fresh).toBe(2);
    expect((await t.request("/cards/learning?session=BBBBB2")).json.items[0].card.id).toBe(words[0]!.id);
    expect((await t.request(`/cards/${first}/learning/unmet`, { body: { session: "nope" } })).status).toBe(400);
  });

  it("can be skipped as met: to the back of the pool, the next word in its place", async () => {
    const t = testApp({}, { learnNewWords: false });
    await t.signIn();
    const words = fromClaude(t, 5);
    await t.request("/cards/learning");
    const skip = (card: number) => {
      t.clock.now = new Date(t.clock.now.getTime() + 60_000);
      return t.request(`/cards/${card}/learning/skip`, { body: {} });
    };
    const res = await skip(words[0]!.id);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: "skipped", next: { step: 0, card: { id: words[3]!.id } } });
    const session = (await t.request("/cards/learning")).json;
    expect(session.items.map((i: any) => i.card.id)).toEqual([words[1]!.id, words[2]!.id, words[3]!.id]);
    expect((await t.request("/reviews/stats")).json.newCards.pool).toBe(2);
    // A word added after the skip (the next lesson) waits behind the skipped one.
    t.clock.now = new Date(t.clock.now.getTime() + HOUR);
    const [later] = createCards(t.db, OWNER_ID, [{ korean: "물", meaning: "вода", tags: [] }], "claude", t.clock.now).created;
    expect((await skip(words[1]!.id)).json.next.card.id).toBe(words[4]!.id);
    expect((await skip(words[2]!.id)).json.next.card.id).toBe(words[0]!.id);
    expect((await skip(words[3]!.id)).json.next.card.id).toBe(later!.id);
    // Skipped words come round again, the one skipped first first.
    expect((await skip(later!.id)).json.next.card.id).toBe(words[1]!.id);
    // A word started up the ladder can't be skipped, nor one missed back to its bottom step.
    await t.request(`/cards/${words[0]!.id}/learning`, { body: { ok: false } });
    expect((await skip(words[0]!.id)).status).toBe(409);
    await t.request(`/cards/${words[4]!.id}/learning`, { body: { ok: true } });
    expect((await skip(words[4]!.id)).status).toBe(409);
    expect((await skip(999)).status).toBe(404);
  });

  it("learn just the words asked for, with a ladder of their own", async () => {
    const t = testApp({}, { learnNewWords: false });
    await t.signIn();
    const words = fromClaude(t, 7);
    const ids = (from: number, to: number) => words.slice(from, to).map((w) => w.id);
    // The day's session has the first three on the ladder.
    expect((await t.request("/cards/learning")).json.items.map((i: any) => i.card.id)).toEqual(ids(0, 3));
    // "Learn" on four later words: three of them, none of the others.
    const focus = ids(3, 7);
    const learning = (await t.request(`/cards/learning?focus=${focus.join(",")}`)).json;
    expect(learning.items.map((i: any) => i.card.id)).toEqual(ids(3, 6));
    expect(learning.pool).toBe(1);
    // Up the ladder, its place goes to the next of them.
    for (const _ of [1, 2]) await t.request(`/cards/${words[3]!.id}/learning`, { body: { ok: true, focus } });
    const passed = (await t.request(`/cards/${words[3]!.id}/learning`, { body: { ok: true, focus } })).json;
    expect(passed).toMatchObject({ status: "passed", next: { card: { id: words[6]!.id } } });
    // Not now: nothing of them is left to come instead.
    expect((await t.request(`/cards/${words[4]!.id}/learning/skip`, { body: { focus } })).json).toMatchObject({ status: "skipped", next: null });
    expect((await t.request("/cards/learning?focus=x")).status).toBe(400);
  });

  it("marks a word already known as learned: into reviews tomorrow, counted as learned today", async () => {
    const t = testApp({}, { learnNewWords: false });
    await t.signIn();
    const [a] = fromClaude(t, 2);
    const marked = await t.request(`/cards/${a!.id}/introduce`, { body: {} });
    expect(marked.json.card.queued).toBe(false);
    expect((await t.request(`/cards/${a!.id}/introduce`, { body: {} })).status).toBe(409);
    expect((await t.request("/reviews/stats")).json).toMatchObject({ due: { meaning: 0 }, learned: 1, learnedToday: 1, newCards: { queued: 1 } });
    expect((await t.request("/stats")).json).toMatchObject({ learned: 1 });
  });

  it("keeps paused cards out of reviews and the daily pick", async () => {
    const t = await signedIn();
    const { json } = await t.request("/cards", { body: { korean: "물", meaning: "вода" } });
    const paused = await t.request(`/cards/${json.card.id}`, { method: "PATCH", body: { suspended: true } });
    expect(paused.json.card.suspended).toBe(true);
    expect((await t.request("/reviews/queue?mode=meaning")).json.items).toHaveLength(0);
    expect((await t.request("/reviews/stats")).json.due).toEqual({ meaning: 0, speech: 0, listening: 0 });
    expect((await t.request("/cards?status=paused")).json.cards).toHaveLength(1);
    await t.request(`/cards/${json.card.id}`, { method: "PATCH", body: { suspended: false } });
    expect((await t.request("/reviews/queue?mode=meaning")).json.items).toHaveLength(1);
  });
});

describe("cards summary and export", () => {
  it("counts cards by status and tag", async () => {
    const t = await signedIn();
    await t.request("/cards/bulk", { body: { cards: [{ korean: "사과", meaning: "яблоко", tags: ["еда"] }, { korean: "배", meaning: "груша", tags: ["еда", "фрукты"] }] } });
    fromClaude(t, 1);
    const res = await t.request("/cards/summary");
    expect(res.json).toEqual({
      counts: { all: 3, queued: 1, paused: 0, phrases: 0 },
      tags: [
        { tag: "еда", count: 2 },
        { tag: "фрукты", count: 1 },
      ],
    });
  });

  it("exports cards, schedules and history as a download", async () => {
    const t = await signedIn();
    const { json } = await t.request("/cards", { body: { korean: "물", meaning: "вода" } });
    const review = { id: randomUUID(), cardId: json.card.id, mode: "meaning", rating: "good", reviewedAt: t.clock.now.toISOString() };
    await t.request("/reviews", { body: { reviews: [review] } });
    const res = await t.request("/export");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="kquiz-2026-10-19.json"');
    expect(res.json).toMatchObject({ app: "kquiz", version: 1, attempts: [] });
    expect(res.json).not.toHaveProperty("settings");
    expect(res.json.cards).toHaveLength(1);
    expect(res.json.cards[0].reviewStates.map((s: any) => s.mode).sort()).toEqual(["listening", "meaning", "speech"]);
    expect(res.json.reviewLog).toHaveLength(1);
  });

  it("requires a session for export", async () => {
    const t = testApp();
    expect((await t.request("/export")).status).toBe(401);
  });
});
