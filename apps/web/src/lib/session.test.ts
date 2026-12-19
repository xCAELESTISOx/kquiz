import { describe, expect, it } from "vitest";
import { afterFix, afterIntro, buildable, firstTasks, taskKey, unseen, insertAfter, insertNext, interleave, learnTask, onward, toFront, unfinished, withMistake, withoutMistake, topUp, usableSpare, EXTRA_AT_ONCE, withoutListening } from "./session";
import type { Card, QueueItem } from "./types";

const card = (id: number) => ({ id, korean: `단어${id}`, meaning: `слово ${id}` }) as Card;
const review = (id: number): QueueItem => ({ card: card(id), mode: "meaning", due: "", state: 2, reps: 3, lapses: 0 });

describe("session", () => {
  it("meets a word first, then climbs its ladder, and checks it from the translation", () => {
    const [a, b, c] = firstTasks(
      [
        { card: card(1), step: 0 },
        { card: card(2), step: 1 },
        { card: card(3), step: "check" },
      ],
      true,
    );
    expect(a!.learn).toEqual({ kind: "intro" });
    expect(b!.learn).toEqual({ kind: "dictation" });
    expect(b!.mode).toBe("listening");
    expect(c!.learn).toEqual({ kind: "write", check: true });
    expect(learnTask(card(1), 0, true).learn?.kind).toBe("build");
    expect(learnTask(card(1), 2, true).learn?.kind).toBe("write");
    // Without sound the ear step is written instead.
    expect(learnTask(card(1), 1, false).learn?.kind).toBe("write");
  });

  it("meets two new words a session at most, and builds a met word missed back to step 0", () => {
    const tasks = firstTasks(
      [
        { card: card(1), step: "check" },
        { card: card(2), step: 0, met: true },
        { card: card(3), step: 0 },
        { card: card(4), step: 0 },
        { card: card(5), step: 0 },
        { card: card(6), step: 1 },
      ],
      true,
    );
    expect(tasks.map((i) => `${i.card.id}:${i.learn?.kind}`)).toEqual(["1:write", "2:build", "3:intro", "4:intro", "6:dictation"]);
    // One met already this session ("Another round"): one more.
    expect(firstTasks([{ card: card(3), step: 0 }, { card: card(4), step: 0 }], true, 1).map((i) => i.card.id)).toEqual([3]);
    expect(firstTasks([{ card: card(3), step: 0 }], true, 0)).toEqual([]);
  });

  it("spreads new words through the reviews and puts a step back a few cards later", () => {
    const learning = [introTaskOf(10), introTaskOf(11)];
    const mixed = interleave([review(1), review(2), review(3)], learning);
    expect(mixed.map((i) => i.card.id)).toEqual([10, 1, 2, 11, 3]);
    expect(interleave([], learning).map((i) => i.card.id)).toEqual([10, 11]);
    expect(insertAfter(mixed, review(9)).map((i) => i.card.id)).toEqual([10, 1, 2, 11, 9, 3]);
    expect(insertAfter([review(1)], review(9)).map((i) => i.card.id)).toEqual([1, 9]);
  });
});

function introTaskOf(id: number): QueueItem {
  return firstTasks([{ card: card(id), step: 0 }], true)[0]!;
}

describe("right after meeting a word", () => {
  const opts = [{ id: 2, korean: "단어2", meaning: "слово 2" }];
  const kinds = (c: Card, o = opts, say = true) => afterIntro(c, o, { hear: true, say }).map((i) => i.learn?.kind);

  it("picks the Korean, builds it, says it, in that order", () => {
    expect(kinds(card(1))).toEqual(["choose", "build", "aloud"]);
    expect(afterIntro(card(1), opts, { hear: true, say: true })[0]!.mode).toBe("speech");
  });

  it("leaves out what doesn't fit the word or the phone", () => {
    expect(kinds(card(1), [])).toEqual(["build", "aloud"]);
    expect(kinds(card(1), opts, false)).toEqual(["choose", "build"]);
    // One syllable: nothing to build.
    expect(kinds({ ...card(1), korean: "눈" })).toEqual(["choose", "aloud"]);
    expect(buildable({ ...card(1), korean: "눈" })).toBe(false);
    // A phrase is built, not said.
    expect(kinds({ ...card(1), kind: "phrase" })).toEqual(["choose", "build"]);
  });

  it("keeps each task missed once, and goes over them until each is right", () => {
    const pick: QueueItem = { ...review(5), learn: { kind: "choose" } };
    let mistakes = withMistake([], review(1));
    mistakes = withMistake(mistakes, pick);
    mistakes = withMistake(mistakes, { ...pick });
    mistakes = withMistake(mistakes, { ...review(5), learn: { kind: "intro" } });
    // The same word in another mode is another task.
    mistakes = withMistake(mistakes, { ...review(1), mode: "listening" });
    expect(mistakes.map((m) => [m.card.id, m.learn?.kind ?? m.mode])).toEqual([
      [1, "meaning"],
      [5, "choose"],
      [1, "listening"],
    ]);
    const again = afterFix(mistakes, false);
    expect(again[2]).toBe(mistakes[0]);
    expect(afterFix(again, true)).toEqual([mistakes[2], mistakes[0]]);
    expect(afterFix([mistakes[0]!], false)).toEqual([mistakes[0]]);
    expect(afterFix([], true)).toEqual([]);
  });

  it("drops a word's missed step once it is passed later in the stretch", () => {
    // 세탁소: check written wrong, then typing it again is the same task: one mistake, fixed by a right typing.
    const check = learnTask(card(74), "check", true);
    const ear = learnTask(card(74), 1, true);
    const other = learnTask(card(73), "check", true);
    let mistakes = withMistake(withMistake(withMistake([], check), other), ear);
    expect(mistakes).toEqual([check, other]);
    mistakes = withoutMistake(mistakes, learnTask(card(74), 2, true));
    expect(mistakes).toEqual([other]);
    // A review answered right elsewhere doesn't touch a word's other tasks.
    expect(withoutMistake(mistakes, review(73))).toEqual([other]);
  });
});

describe("typing right after", () => {
  it("comes after the word's own tasks ahead, or next after the card on screen", () => {
    const w = card(1);
    const [choose, , aloud] = afterIntro(w, [{ id: 2, korean: "x", meaning: "y" }], { hear: true, say: true });
    const typed = learnTask(w, 1, true);
    expect(insertNext([choose!, aloud!, review(5)], typed).map((i) => i.learn?.kind ?? "review")).toEqual(["choose", "aloud", "dictation", "review"]);
    expect(insertNext([aloud!, review(5)], typed).map((i) => i.learn?.kind ?? "review")).toEqual(["aloud", "dictation", "review"]);
    expect(insertNext([review(4), review(5)], typed).map((i) => i.card.id)).toEqual([4, 1, 5]);
    // A pick put back further on is not waited for.
    expect(insertNext([aloud!, review(5), choose!], typed).map((i) => i.learn?.kind ?? "review")).toEqual(["aloud", "dictation", "review", "choose"]);
  });
});

describe("finishing words past the goal", () => {
  it("finds the next step of a word begun in this stretch, not new words or reviews", () => {
    const review = { card: card(9), mode: "meaning", due: "", state: 2, reps: 3, lapses: 0 } as QueueItem;
    const queue = [review, firstTasks([{ card: card(3), step: 0 }], true)[0]!, learnTask(card(4), 1, true), learnTask(card(1), 1, true)];
    expect(unfinished(queue, new Set([1, 3]))).toBe(3);
    expect(unfinished(queue, new Set([3]))).toBe(-1);
  });

  it("brings that step to the front", () => {
    expect(toFront(["a", "b", "c", "d"], 2)).toEqual(["c", "a", "b", "d"]);
    expect(toFront(["a", "b"], 0)).toEqual(["a", "b"]);
  });
});

describe("the card shown after an answer", () => {
  const listen = (id: number): QueueItem => ({ ...review(id), mode: "listening" });
  it("is the head before the goal", () => {
    const q = [listen(1), learnTask(card(2), 1, true)];
    expect(onward(q, 14, 15, new Set([2])).shown).toBe(q[0]);
  });
  it("past the goal is the step of a word begun, brought to the front, not a review", () => {
    const step = learnTask(card(2), 1, true);
    const r = onward([listen(1), step], 16, 15, new Set([2]));
    expect(r.shown).toBe(step);
    expect(r.queue[0]).toBe(step);
  });
  it("is nothing once the stretch ends", () => {
    expect(onward([listen(1)], 16, 15, new Set([2])).shown).toBeUndefined();
    expect(onward([learnTask(card(2), 1, true)], 20, 15, new Set([2])).shown).toBeUndefined();
  });
  // Session N4F9NC: 책장 missed past the goal ran by ear, from the translation, by ear, from the translation in a row.
  it("past the goal is never the word just answered again", () => {
    const own = learnTask(card(2), 2, true);
    const other = learnTask(card(3), 1, true);
    // Another word's step goes first.
    expect(onward([own, listen(1), other], 17, 15, new Set([2, 3]), 2).shown).toBe(other);
    // Only that word left: a review in between, then its step.
    const r = onward([own, listen(1)], 17, 15, new Set([2]), 2);
    expect(r.shown?.card.id).toBe(1);
    expect(onward(r.queue.slice(1), 18, 15, new Set([2]), 1).shown).toBe(own);
    // Nothing to put in between: the stretch ends, the word goes on next time.
    expect(onward([own], 17, 15, new Set([2]), 2).shown).toBeUndefined();
  });
});

describe("a task once a session", () => {
  it("drops the tasks already answered, a word's check, last step and dictation being one", () => {
    const w = card(2);
    const check = learnTask(w, "check", true);
    const step = learnTask(w, 2, true);
    const ear = learnTask(w, 1, true);
    const seen = new Set([taskKey(check)]);
    expect(unseen([step, ear, review(5)], seen)).toEqual([review(5)]);
  });

  it("types a new word once a session: by ear, then from the translation next time", () => {
    const w = card(2);
    const ear = learnTask(w, 1, true);
    const step = learnTask(w, 2, true);
    expect(ear.learn?.kind).toBe("dictation");
    expect(taskKey(ear)).toBe(taskKey(step));
    expect(unseen([step, learnTask(w, 0, true), review(5)], new Set([taskKey(ear)]))).toEqual([learnTask(w, 0, true), review(5)]);
    // A review of the word in speech is another task.
    expect(taskKey(ear)).not.toBe(taskKey(review(2)));
  });
});

describe("extra practice when a session runs short", () => {
  const review = (id: number, mode: QueueItem["mode"] = "speech"): QueueItem => ({ card: card(id), mode, due: "", state: 2, reps: 3, lapses: 0 });
  const extra = (id: number): QueueItem => ({ ...review(id), extra: true });
  const spare = [extra(1), extra(2), extra(3), extra(4), extra(5)];

  it("joins once the queue is down to its last card, a few at a time, up to the goal", () => {
    const two = [review(10), review(11)];
    expect(topUp(two, spare, 0, 15, new Set()).queue).toEqual(two);
    const last = topUp([review(10)], spare, 5, 15, new Set());
    expect(last.queue.map((i) => i.card.id)).toEqual([10, 1, 2, 3].slice(0, 1 + EXTRA_AT_ONCE));
    expect(last.spare.map((i) => i.card.id)).toEqual([4, 5]);
    expect(topUp([], spare, 13, 15, new Set()).queue.map((i) => i.card.id)).toEqual([1, 2]);
    expect(topUp([], spare, 15, 15, new Set()).queue).toEqual([]);
  });

  it("never brings a word already asked in the session, or one in the queue", () => {
    const seen = new Set([taskKey(review(1, "meaning")), taskKey(review(3))]);
    expect(usableSpare([review(2)], spare, seen).map((i) => i.card.id)).toEqual([4, 5]);
    expect(topUp([review(2)], spare, 0, 15, seen).queue.map((i) => i.card.id)).toEqual([2, 4, 5]);
  });
});

describe("can't listen now", () => {
  const review = (id: number, mode: QueueItem["mode"]) => ({ card: card(id), mode, due: "", state: 2, reps: 3, lapses: 0 }) as QueueItem;

  it("writes a new word's ear step from its translation and leaves reviews by ear for later", () => {
    const out = withoutListening([learnTask(card(1), 1, true), review(2, "listening"), review(3, "meaning"), review(4, "speech")]);
    expect(out.map((i) => `${i.card.id}:${i.learn?.kind ?? i.mode}`)).toEqual(["1:write", "3:meaning", "4:speech"]);
    // Still the same task: typed once a session.
    expect(taskKey(out[0]!)).toBe(taskKey(learnTask(card(1), 1, true)));
  });
});
