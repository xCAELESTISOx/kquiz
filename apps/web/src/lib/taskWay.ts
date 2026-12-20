// How a task in a session is asked: one answer for the screen shown, the session log, and keeping
// tasks of a kind apart (lib/variety.ts). A review's way is picked when the queue is made (lib/mix.ts):
// a speech review picked from options (`quiet`) or typed from its translation, a listening one typed
// by ear (`typed`); a phrase is built from blocks rather than typed.
import { clozeFor } from "./cloze";
import type { QueueItem } from "./types";
import type { TypeAsk } from "../screens/Typing";
import type { TaskKind } from "./variety";

/** The ways a review was picked to be asked, besides its mode's own. */
export interface Asked {
  /** Speech reviews picked from options instead of said aloud. */
  quiet: ReadonlySet<QueueItem>;
  /** Typed in Hangul instead: speech reviews from their translation ("meaning"), listening ones by ear ("sound"). */
  typed: ReadonlyMap<QueueItem, TypeAsk>;
}

/** How a task is asked, as the session log names it. */
export type Way =
  | NonNullable<QueueItem["learn"]>["kind"]
  | "build"
  | "dictation"
  | "write"
  | "choice"
  | "say"
  | "listen"
  | "cloze"
  | "recall";

/** A phrase is built from blocks: from its translation, or from what is heard when typed by ear would be asked. */
export function builds(item: QueueItem, byEar: boolean): boolean {
  return item.card.kind === "phrase" && (item.mode === "meaning" || (item.mode === "listening" && byEar));
}

/** How `item` is asked: a new word's step, or a review's way. */
export function taskWay(item: QueueItem, asked: Asked): Way {
  if (item.learn) return item.learn.kind;
  const typing = asked.typed.get(item);
  if (builds(item, typing === "sound")) return "build";
  if (typing) return typing === "sound" ? "dictation" : "write";
  if (item.mode === "speech") return asked.quiet.has(item) ? "choice" : "say";
  if (item.mode === "listening") return "listen";
  return clozeFor(item) ? "cloze" : "recall";
}

const KIND: Record<Way, TaskKind> = {
  intro: "intro",
  choose: "choice",
  build: "build",
  aloud: "aloud",
  dictation: "dictation",
  write: "write",
  choice: "choice",
  say: "aloud",
  listen: "listening",
  cloze: "meaning",
  recall: "meaning",
};

/**
 * The kind of task `item` is, so a step put back doesn't land next to one of its kind. A phrase
 * review built from blocks counts as its mode's task (from the translation, or by ear).
 */
export function taskKind(item: QueueItem, asked: Asked): TaskKind {
  const way = taskWay(item, asked);
  if (way === "build" && !item.learn) return item.mode === "listening" ? "dictation" : "meaning";
  return KIND[way];
}
