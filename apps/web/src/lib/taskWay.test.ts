import { expect, it } from "vitest";
import { introTask, learnTask } from "./session";
import { taskKind, taskWay, type Asked } from "./taskWay";
import type { Card, QueueItem, ReviewMode } from "./types";

const card = (id: number, kind: Card["kind"] = "word") =>
  ({ id, kind, korean: `단어${id}`, meaning: `слово ${id}`, examples: [] as Card["examples"] }) as Card;
const review = (id: number, mode: ReviewMode, kind: Card["kind"] = "word"): QueueItem => ({ card: card(id, kind), mode, due: "", state: 2, reps: 3, lapses: 0 });
const none: Asked = { quiet: new Set(), typed: new Map() };

it("names a new word's step by its own kind, and counts it as that kind of task", () => {
  expect(taskWay(introTask(card(1)), none)).toBe("intro");
  expect(taskKind(introTask(card(1)), none)).toBe("intro");
  const pick = { ...learnTask(card(1), 0, true), learn: { kind: "choose" as const } };
  expect(taskWay(pick, none)).toBe("choose");
  expect(taskKind(pick, none)).toBe("choice");
  expect(taskKind(learnTask(card(1), 0, true), none)).toBe("build");
  expect(taskKind(learnTask(card(1), 1, true), none)).toBe("dictation");
  expect(taskKind(learnTask(card(1), "check", true), none)).toBe("write");
});

it("names a review by the way it was picked to be asked", () => {
  const said = review(1, "speech");
  const picked = review(2, "speech");
  const written = review(3, "speech");
  const byEar = review(4, "listening");
  const asked: Asked = { quiet: new Set([picked]), typed: new Map([[written, "meaning"], [byEar, "sound"]]) };
  expect([said, picked, written, byEar, review(5, "listening"), review(6, "meaning")].map((i) => taskWay(i, asked))).toEqual([
    "say",
    "choice",
    "write",
    "dictation",
    "listen",
    "recall",
  ]);
  expect([said, picked, written, byEar, review(5, "listening"), review(6, "meaning")].map((i) => taskKind(i, asked))).toEqual([
    "aloud",
    "choice",
    "write",
    "dictation",
    "listening",
    "meaning",
  ]);
});

it("builds a phrase review, which counts as its mode's task", () => {
  const fromMeaning = review(1, "meaning", "phrase");
  const byEar = review(2, "listening", "phrase");
  const asked: Asked = { quiet: new Set(), typed: new Map([[byEar, "sound"]]) };
  expect(taskWay(fromMeaning, asked)).toBe("build");
  expect(taskKind(fromMeaning, asked)).toBe("meaning");
  expect(taskWay(byEar, asked)).toBe("build");
  expect(taskKind(byEar, asked)).toBe("dictation");
});
