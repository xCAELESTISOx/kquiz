// The state of a review screen and every way it moves on, as plain functions (no React), so a whole
// session can be played in a test (sessionMachine.test.ts). The screen (screens/Review.tsx) keeps
// only what is drawn: the answer open, the card flying off, the rating held for going back. It
// dispatches an event, gets the new state at once and plays the card now shown inside the same tap,
// where iOS still lets audio play: the reducer never plays anything itself.
//
// A session ("Learn" on Today, lib/session.ts) runs SESSION_TASKS answers and brings new words from
// the pool in among the reviews, each step of learning them answered to the server, whose answer
// comes back as an event of its own. The tasks missed in the stretch are then gone over again, after
// a screen that says so, until each is right. Then a summary offers as many more ("Another round").
// Outside a session a forgotten review simply goes to the back of the queue.
import { mixWays } from "./mix";
import {
  afterFix,
  afterIntro,
  buildable,
  firstTasks,
  insertAfter,
  insertNext,
  interleave,
  introTask,
  LEARN_GAP,
  learnTask,
  NEW_PER_SESSION,
  onward,
  SESSION_MAX,
  SESSION_TASKS,
  taskKey,
  toFront,
  topUp,
  unfinished,
  unseen,
  usableSpare,
  withMistake,
  withoutListening,
  withoutMistake,
} from "./session";
import { builds, taskKind, type Asked } from "./taskWay";
import type { Card, ChoiceOption, LearningAnswer, LearningItem, MixKind, QueueItem, RatingName, WordSkills } from "./types";
import { learnKind, vary, type TaskKind } from "./variety";

/** What the summary counts: new words by where they got to, reviews, and extra practice. */
export type Learnt = "met" | "climbed" | "learned" | "reviewed" | "practiced";

export interface Machine {
  /** "Learn": new words and reviews, a stretch of SESSION_TASKS answers at a time. */
  session: boolean;
  /** Undefined until loaded (and again while "Another round" fetches a fresh one). */
  queue?: QueueItem[];
  /** Outside a session: how many there were, and how many are done (graded other than "again"). */
  total: number;
  done: number;
  /** Answers given in the session, and how many this stretch runs to. */
  answered: number;
  goal: number;
  /** The stretch hit SESSION_MAX. */
  over: boolean;
  /** Bumped by "Another round" when the queue ran out, so the screen fetches a fresh one. */
  round: number;
  /** New words begun in this stretch: past its goal it runs on (up to SESSION_MAX) only for their steps. */
  started: ReadonlySet<number>;
  /** The card answered last: a word's task doesn't come straight after it (see settle). */
  just?: number;
  /** The task answered last met the word or came right after meeting it: its next steps follow at once. */
  justFresh?: boolean;
  /** The tasks answered in this session (session.ts taskKey): none is asked twice, but for the mistakes. */
  seen: ReadonlySet<string>;
  /** Learned words for extra practice, joining when the session runs short (session.ts topUp). */
  spare: QueueItem[];
  /** Words met for the first time in this session, and how many may be (NEW_PER_SESSION less what the session before met). */
  metNew: number;
  newCap?: number;
  /** New words the server had ready that wait for the next session, as this one may meet no more. */
  held: number;
  /** The tasks missed in this stretch, and, once going over them, the ones not yet right. */
  mistakes: QueueItem[];
  fixes?: QueueItem[];
  /** Answers to the server still on their way: the stretch doesn't end before they are back. */
  answering: number;
  /** "Can't listen now": nothing more by ear this session (session.ts withoutListening). */
  deaf: boolean;
  /** Saying aloud turned off for this session ("Can't speak now", or a review switched to options). */
  silent: boolean;
  /** How each review is asked, besides its mode's own way (lib/taskWay.ts). */
  asked: Asked;
  /** New words of this session by where they got to, and the known words reviewed: ids, so a word answered in two ways counts once. */
  learnt: Record<Learnt, ReadonlySet<number>>;
}

export function initial(session: boolean): Machine {
  return {
    session,
    total: 0,
    done: 0,
    answered: 0,
    goal: SESSION_TASKS,
    over: false,
    round: 0,
    started: new Set(),
    seen: new Set(),
    spare: [],
    metNew: 0,
    held: 0,
    mistakes: [],
    answering: 0,
    deaf: false,
    silent: false,
    asked: { quiet: new Set(), typed: new Map() },
    learnt: { met: new Set(), climbed: new Set(), learned: new Set(), reviewed: new Set(), practiced: new Set() },
  };
}

// ——— Where the screen stands ———

/** Past the goal: the stretch runs on only for the steps of the words begun in it. */
export const extra = (m: Machine): boolean => m.session && m.answered >= m.goal;
const pending = (m: Machine): number => (extra(m) && m.queue ? unfinished(m.queue, m.started, m.just) : 0);
/**
 * The stretch is over: its goal is reached and its words have done their steps (or it hit
 * SESSION_MAX), or nothing is left; either way with no answer on its way.
 */
export const ended = (m: Machine): boolean =>
  m.session && !!m.queue && (m.over || (m.answering === 0 && (extra(m) ? pending(m) < 0 : !m.queue[0])));
/** The screen before the mistakes are gone over. */
export const fixIntro = (m: Machine): boolean => ended(m) && !m.fixes && m.mistakes.length > 0;
/** Going over the mistakes. */
export const fixing = (m: Machine): boolean => ended(m) && !!m.fixes && m.fixes.length > 0;
/** The end of the stretch, with "Another round". */
export const summary = (m: Machine): boolean => ended(m) && !fixIntro(m) && !fixing(m);
/** A screen between cards. */
export const paused = (m: Machine): boolean => summary(m) || fixIntro(m);

/** The task on screen, if any. */
export function current(m: Machine): QueueItem | undefined {
  if (paused(m)) return undefined;
  if (fixing(m)) return m.fixes![0];
  return extra(m) && pending(m) !== 0 ? undefined : m.queue?.[0];
}

/** Nothing left to learn or review now, not even extra practice: the summary says so. */
export const exhausted = (m: Machine): boolean => !m.queue?.[0] && !usableSpare([], m.spare, m.seen).length;

/** How tasks are shown, so a step put back doesn't land next to one of its kind. */
const kindOf = (m: Machine) => (i: QueueItem): TaskKind => taskKind(i, m.asked);

// ——— Starting a round ———

/** What a round starts from: the server's queue, the new words and the learned words for extra practice. */
export interface RoundInput {
  /** The reviews (the day's queue, or a group). */
  got: QueueItem[];
  learning: { items: LearningItem[]; newLeft?: number };
  extras: QueueItem[];
  /** Sound plays (canSpeak). */
  hear: boolean;
}

/** A round's tasks before they are planned: what to fetch look-alikes and word skills for. */
export interface RoundStart {
  all: QueueItem[];
  extras: QueueItem[];
  fresh: QueueItem[];
  newCap: number;
  /** New words left for the next session by the cap. */
  held: number;
}

/**
 * The tasks a round can ask: a task already asked in this session doesn't come again (a miss in
 * extra practice makes its review due now, for the next session; a new word missed on its ladder
 * goes on next session), nothing by ear once deaf, and only
 * as many words met as new as the session may still meet.
 */
export function startRound(m: Machine, input: RoundInput): RoundStart {
  const extras = m.deaf ? withoutListening(input.extras) : input.extras;
  const fromServer = m.session ? unseen(input.got, m.seen) : input.got;
  const all = m.deaf ? withoutListening(fromServer) : fromServer;
  const newCap = m.newCap ?? Math.min(NEW_PER_SESSION, input.learning.newLeft ?? NEW_PER_SESSION);
  // A new word's step asked already in this session waits for the next one, as when the server sends it mid-round.
  const fresh = m.session ? unseen(firstTasks(input.learning.items, input.hear && !m.deaf, newCap - m.metNew), m.seen) : [];
  const unmet = m.session ? input.learning.items.filter((i) => i.step === 0 && !i.met).length : 0;
  return { all, extras, fresh, newCap, held: Math.max(0, unmet - Math.max(0, newCap - m.metNew)) };
}

/** How the round's reviews may be asked here. */
export interface RoundWays {
  /** The ways picked (a single-mode screen: its own). */
  kinds: ReadonlySet<MixKind>;
  record: boolean;
  options: Record<number, ChoiceOption[]>;
  skills: Record<number, WordSkills>;
  random?: () => number;
}

/** A round planned: its queue, the spare words for extra practice, and how each is asked. */
export interface Round {
  queue: QueueItem[];
  spare: QueueItem[];
  ways: Map<QueueItem, MixKind>;
  newCap: number;
  /** Words met as new in it. */
  met: number;
  held: number;
}

/**
 * Each review is asked the way used least so far, counting the new words' typed steps (lib/mix.ts),
 * and the order keeps tasks of one kind apart (lib/variety.ts). A session run short takes in
 * learned words as it goes (extra practice, off the schedule).
 */
export function planRound(m: Machine, start: RoundStart, can: RoundWays): Round {
  const ways = mixWays(
    [...start.all, ...start.extras],
    can.kinds,
    { record: can.record, pick: (i) => (can.options[i.card.id]?.length ?? 0) > 0 },
    can.random ?? Math.random,
    start.fresh.flatMap((i) => {
      const k = learnKind(i);
      return k === "write" || k === "dictation" ? [k] : [];
    }),
    (i) => can.skills[i.card.id],
  );
  const planned = vary(interleave(start.all.filter((i) => ways.has(i)), start.fresh), (i) => learnKind(i) ?? ways.get(i));
  const { queue, spare } = m.session
    ? topUp(planned, start.extras.filter((i) => ways.has(i)), m.answered, m.goal, m.seen)
    : { queue: planned, spare: [] };
  return { queue, spare, ways, newCap: start.newCap, held: start.held, met: start.fresh.filter((i) => i.learn?.kind === "intro").length };
}

/** The phrases of a round, built from blocks: their blocks are fetched before it starts. */
export function roundPhrases(round: Round): QueueItem[] {
  return [...round.queue, ...round.spare].filter((i) => (i.learn ? i.card.kind === "phrase" : builds(i, round.ways.get(i) === "dictation")));
}

// ——— Events ———

export type Event =
  /** A round planned and ready. */
  | { type: "loaded"; round: Round }
  /** A review graded: by hand, or by its own card (said, picked, typed, built). */
  | { type: "graded"; rating: RatingName }
  /**
   * A step of learning a new word answered. `quiet`: "Can't speak now", nothing more said aloud this
   * session. `options`: the word's look-alikes (picking it comes right after meeting it when there
   * are some); `say`: it can be said aloud; `canPick`: a card has look-alikes to pick from.
   */
  | { type: "learned"; ok: boolean; quiet?: boolean; hear: boolean; say: boolean; options: ChoiceOption[]; canPick: (id: number) => boolean }
  /** The server's answer to a learning step (`typeNext`: typing it was put in already). */
  | { type: "server"; word: Card; answer: LearningAnswer; typeNext: boolean; hear: boolean }
  /** A learning step that never reached the server. */
  | { type: "unsent" }
  /** "Not now" on a word as it was met: the next new word (if any) comes in its place. */
  | { type: "skipped"; word: Card; next: LearningItem | null }
  /** "No new words this session" on a word as it was met: it and every new word queued are dropped, none joins. */
  | { type: "noNew" }
  /** "Can't listen now" on a task by ear. */
  | { type: "cantListen" }
  /** A speech review switched to picking from options (and in a session, the rest not said either). */
  | { type: "toChoice"; canPick: (id: number) => boolean }
  /** Back from options to saying it aloud. */
  | { type: "toSay" }
  /** "Fix mistakes". */
  | { type: "startFixes" }
  /** "Another round". */
  | { type: "more" }
  /** The last grade taken back: the screen as it was before it. */
  | { type: "back"; to: Machine };

/** Whether answering this learning step goes to the server (and so an answer comes back). */
export function sendsToServer(item: QueueItem): boolean {
  const kind = item.learn?.kind;
  if (!kind) return false;
  // Picking and saying are practice on the spot; the ladder on the server starts with building.
  if (kind === "choose" || kind === "aloud") return false;
  // A word of one syllable has nothing to build: meeting it climbs that step.
  return !(kind === "intro" && buildable(item.card));
}

/** Built (or met, with nothing to build): the word climbs to typing it, which comes at once. */
export const typesNext = (item: QueueItem, ok: boolean): boolean =>
  ok && (item.learn?.kind === "build" || (item.learn?.kind === "intro" && !buildable(item.card)));

/** The state after `event`, settled (see settle). */
export function reduce(m: Machine, event: Event): Machine {
  return settle(apply(m, event));
}

function apply(m: Machine, e: Event): Machine {
  switch (e.type) {
    case "loaded":
      return {
        ...m,
        queue: e.round.queue,
        total: e.round.queue.length,
        spare: e.round.spare,
        newCap: e.round.newCap,
        held: e.round.held,
        metNew: m.metNew + e.round.met,
        asked: {
          quiet: new Set([...e.round.queue, ...e.round.spare].filter((i) => e.round.ways.get(i) === "choice")),
          typed: new Map(
            [...e.round.queue, ...e.round.spare].flatMap((i): [QueueItem, "meaning" | "sound"][] => {
              const way = e.round.ways.get(i);
              return way === "write" ? [[i, "meaning"]] : way === "dictation" ? [[i, "sound"]] : [];
            }),
          ),
        },
      };
    case "graded":
      return graded(m, e.rating);
    case "learned":
      return learned(m, e);
    case "server":
      return server(m, e);
    case "unsent":
      return { ...m, answering: m.answering - 1 };
    case "skipped": {
      const rest = (m.queue ?? []).filter((i) => i.card.id !== e.word.id);
      return { ...m, queue: e.next ? [introTask(e.next.card), ...rest] : rest };
    }
    case "noNew": {
      // The word on screen wasn't met after all, nor are the new words queued after it; the words
      // already begun go on up their ladders.
      const q = m.queue ?? [];
      const dropped = q.filter((i) => i.learn?.kind === "intro").length;
      // Each was counted as met when it was queued.
      const metNew = Math.max(0, m.metNew - dropped);
      return { ...m, queue: q.filter((i) => i.learn?.kind !== "intro"), metNew, newCap: metNew, held: m.held + dropped };
    }
    case "cantListen":
      return {
        ...m,
        deaf: true,
        spare: withoutListening(m.spare),
        mistakes: withoutListening(m.mistakes),
        ...(fixing(m) ? { fixes: withoutListening(m.fixes ?? []) } : { queue: withoutListening(m.queue ?? []) }),
      };
    case "toChoice": {
      const item = current(m);
      if (!item) return m;
      const quiet = toggled(m.asked.quiet, item);
      const next = { ...m, asked: { ...m.asked, quiet } };
      return m.session && m.queue ? hush(next, m.queue.slice(1), e.canPick) : next;
    }
    case "toSay": {
      const item = current(m);
      return item ? { ...m, silent: false, asked: { ...m.asked, quiet: toggled(m.asked.quiet, item) } } : m;
    }
    case "startFixes":
      return { ...m, fixes: m.mistakes };
    case "more":
      return {
        ...m,
        goal: m.answered + SESSION_TASKS,
        over: false,
        started: new Set(),
        mistakes: [],
        fixes: undefined,
        ...(m.queue?.length ? {} : { queue: undefined, round: m.round + 1 }),
      };
    case "back":
      // Answers on their way are still on their way.
      return { ...e.to, answering: m.answering };
  }
}

/**
 * What no event leaves undone: a session run dry before its goal some other way (a word skipped, a
 * step that didn't come) takes in extra practice; past the goal the next step of a word begun in
 * this stretch comes before anything else, so the queue's head is the card on screen; before it,
 * the word just answered doesn't come again right away.
 */
/** Meeting a word and the tasks right after it, which follow one another on that word (session.ts afterIntro). */
const FRESH = new Set(["intro", "choose", "build", "aloud"]);

function settle(m: Machine): Machine {
  let out = m;
  if (out.session && out.queue && !out.queue.length && out.answering === 0 && out.answered < out.goal && !out.fixes) {
    const filled = topUp(out.queue, out.spare, out.answered, out.goal, out.seen);
    out = { ...out, spare: filled.spare, ...(filled.queue.length ? { queue: filled.queue } : {}) };
  }
  if (extra(out) && !out.fixes && out.queue) {
    const at = unfinished(out.queue, out.started, out.just);
    if (at > 0) out = { ...out, queue: toFront(out.queue, at) };
  } else if (out.session && !out.fixes && out.queue?.[0] && out.just !== undefined) {
    // A task on the word just answered waits for another word's (a review in its other mode put
    // next to it when one between was dropped, a step back from the server), but for the tasks
    // that follow meeting a word.
    const q = out.queue;
    const head = q[0]!;
    if (head.card.id === out.just && !(out.justFresh && head.learn && head.learn.kind !== "intro")) {
      // Another word's first task left, so no word's tasks change order.
      const at = q.findIndex((i, n) => n > 0 && i.card.id !== out.just && !q.slice(0, n).some((j) => j.card.id === i.card.id));
      if (at > 0) out = { ...out, queue: toFront(q, at) };
    }
  }
  return out;
}

/** A mistake gone over: right, it is done; wrong, it comes again after the others. */
function fixed(m: Machine, ok: boolean): Machine {
  return m.fixes ? { ...m, fixes: afterFix(m.fixes, ok) } : m;
}

/**
 * The queue after an answer to its head, and the answer counted: past its goal the stretch runs on
 * only to finish its words (session.ts onward); run short before it, extra practice joins.
 */
function answered(m: Machine, q: QueueItem[], begun: ReadonlySet<number> = m.started): Machine {
  const head = m.queue?.[0];
  if (!m.session || !head) return { ...m, queue: q };
  const seen = new Set(m.seen).add(taskKey(head));
  const n = m.answered + 1;
  let queue = onward(unseen(q, seen), n, m.goal, begun, head.card.id).queue;
  let spare = m.spare;
  if (n < m.goal) ({ queue, spare } = topUp(queue, spare, n, m.goal, seen));
  const justFresh = !!head.learn && FRESH.has(head.learn.kind);
  return { ...m, queue, spare, seen, answered: n, just: head.card.id, justFresh, over: m.over || n >= m.goal + SESSION_MAX - SESSION_TASKS };
}

function graded(m: Machine, rating: RatingName): Machine {
  if (fixing(m)) return fixed(m, rating !== "again");
  const item = m.queue?.[0];
  if (!item) return m;
  const again = rating === "again";
  const next = answered(
    {
      ...m,
      mistakes: again && m.session ? withMistake(m.mistakes, item) : m.mistakes,
      done: m.done + (again ? 0 : 1),
      learnt: note(m.learnt, item.extra ? "practiced" : "reviewed", item.card.id),
    },
    // Outside a session a forgotten card comes back at the end, like Anki's relearning step.
    again && !m.session ? [...m.queue!.slice(1), item] : m.queue!.slice(1),
  );
  return next;
}

function learned(m: Machine, e: Extract<Event, { type: "learned" }>): Machine {
  if (fixing(m)) return fixed(m, e.ok);
  const item = m.queue?.[0];
  if (!item?.learn) return m;
  let s: Machine = { ...m, mistakes: e.ok ? withoutMistake(m.mistakes, item) : withMistake(m.mistakes, item) };
  // "Can't speak now": no more saying aloud in this session.
  if (e.quiet) s = hush(s, m.queue!.slice(1), e.canPick);
  const rest = e.quiet ? m.queue!.slice(1).filter((i) => i.learn?.kind !== "aloud") : m.queue!.slice(1);
  const word = item.card;
  const kind = item.learn.kind;
  const hear = e.hear && !m.deaf;
  // Meeting a word is followed at once by tasks on it; a missed pick comes back a few cards on.
  const after =
    kind === "intro"
      ? [...afterIntro(word, e.options, { hear, say: !m.silent && e.say }), ...rest]
      : kind === "choose" && !e.ok
        ? insertAfter([item, ...rest], item, LEARN_GAP, kindOf(s)).slice(1)
        : rest;
  // Typing it comes right after, put in now rather than on the server's answer, so it never waits on the network.
  const q = typesNext(item, e.ok) ? insertNext([item, ...after], learnTask(word, 1, hear)).slice(1) : after;
  const begun = m.started.has(word.id) ? m.started : new Set(m.started).add(word.id);
  s = answered({ ...s, learnt: note(s.learnt, "met", word.id) }, q, begun);
  return { ...s, started: begun, answering: s.answering + (sendsToServer(item) ? 1 : 0) };
}

/**
 * The server says where a word stands now: its next step comes back a few cards on (unless asked
 * already this session: it waits for the next one), or it has climbed its ladder and the next word
 * from the pool joins while the session may meet another, or it is learned.
 */
function server(m: Machine, e: Extract<Event, { type: "server" }>): Machine {
  const s = { ...m, answering: m.answering - 1 };
  const a = e.answer;
  if (a.status === "climbed" || a.status === "missed") {
    // Typing it is already in the queue.
    if (a.status === "climbed" && a.step === 1 && e.typeNext) return s;
    const step = learnTask(e.word, a.step, e.hear && !m.deaf);
    return s.seen.has(taskKey(step)) ? s : { ...s, queue: insertAfter(s.queue ?? [], step, LEARN_GAP, kindOf(s)) };
  }
  if (a.status === "passed") {
    const t = { ...s, learnt: note(s.learnt, "climbed", e.word.id) };
    if (!a.next || t.metNew >= (t.newCap ?? NEW_PER_SESSION)) return t;
    return { ...t, metNew: t.metNew + 1, queue: insertAfter(t.queue ?? [], introTask(a.next.card)) };
  }
  return { ...s, learnt: note(s.learnt, "learned", e.word.id) };
}

/**
 * Can't speak now (said so on a new word, or a review switched to options): the reviews still to be
 * said aloud are picked or typed instead, by turns, rather than each asking to switch again.
 */
function hush(m: Machine, q: readonly QueueItem[], canPick: (id: number) => boolean): Machine {
  const { quiet, typed } = m.asked;
  const aloud = q.filter((i) => !i.learn && i.mode === "speech" && !quiet.has(i) && !typed.has(i) && !builds(i, false));
  let n = 0;
  const pick: QueueItem[] = [];
  const write: QueueItem[] = [];
  for (const i of aloud) (canPick(i.card.id) && n++ % 2 === 0 ? pick : write).push(i);
  return {
    ...m,
    silent: true,
    asked: {
      quiet: pick.length ? new Set([...quiet, ...pick]) : quiet,
      typed: write.length ? new Map([...typed, ...write.map((i): [QueueItem, "meaning"] => [i, "meaning"])]) : typed,
    },
  };
}

function note(learnt: Machine["learnt"], kind: Learnt, id: number): Machine["learnt"] {
  return learnt[kind].has(id) ? learnt : { ...learnt, [kind]: new Set(learnt[kind]).add(id) };
}

function toggled<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}
