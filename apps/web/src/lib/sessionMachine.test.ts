// Whole sessions played against a pretend server, with random answers, six rounds of "Another round"
// each: the rules of a session hold however it goes (bug journal, group 4).
import { describe, expect, it } from "vitest";
import { everyKind } from "./mix";
import { taskKey } from "./session";
import { current, ended, fixIntro, fixing, initial, planRound, reduce, sendsToServer, startRound, summary, typesNext, type Machine } from "./sessionMachine";
import type { Card, ChoiceOption, LearningAnswer, LearningItem, QueueItem, RatingName, ReviewMode } from "./types";

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = [..."가나다라마바사아자차카타파하"];
const card = (id: number, syllables: number): Card =>
  ({
    id,
    kind: "word",
    korean: SYLLABLES.slice(0, syllables).join("") + id,
    meaning: `слово ${id}`,
    examples: [],
    speakable: true,
    readyForSpeech: true,
  }) as unknown as Card;

/** A pretend apps/api: learned words due in every mode, and a pool of new words climbing the ladder (newCards.ts). */
class Server {
  learned: Card[];
  due: QueueItem[];
  pool: Card[];
  ladder = new Map<number, { card: Card; step: number; met: boolean; passed: boolean; due?: boolean }>();
  constructor(
    readonly random: () => number,
    words: number,
    news: number,
  ) {
    this.learned = Array.from({ length: words }, (_, i) => card(i + 1, 1 + Math.floor(random() * 3)));
    const modes: ReviewMode[] = ["meaning", "speech", "listening"];
    this.due = this.learned.flatMap((c) => modes.filter(() => random() < 0.5).map((mode) => this.item(c, mode)));
    this.pool = Array.from({ length: news }, (_, i) => card(100 + i, 1 + Math.floor(random() * 3)));
    // A word up its ladder in an earlier session, due for its check now.
    const checked = card(90, 2);
    this.ladder.set(90, { card: checked, step: 3, met: true, passed: true, due: true });
  }
  item(c: Card, mode: ReviewMode, extra = false): QueueItem {
    return { card: c, mode, due: "", state: 2, reps: 3, lapses: 0, ...(extra ? { extra: true as const } : {}) };
  }
  active() {
    return [...this.ladder.values()].filter((w) => !w.passed);
  }
  take(n: number) {
    for (const c of this.pool.splice(0, n)) this.ladder.set(c.id, { card: c, step: 0, met: false, passed: false });
  }
  learning(): { items: LearningItem[]; newLeft: number } {
    this.take(Math.max(0, 3 - this.active().length));
    return {
      // A word up its ladder waits hours for its check: not within this session.
      items: [...this.ladder.values()].filter((w) => !w.passed || w.due).map((w) => ({ card: w.card, step: w.passed ? "check" : Math.min(w.step, 2), ...(w.met ? { met: true } : {}) })),
      newLeft: 2,
    };
  }
  answer(id: number, ok: boolean): LearningAnswer {
    const w = this.ladder.get(id)!;
    w.met = true;
    if (!ok) {
      w.step = w.passed ? 2 : Math.max(w.step - 1, 0);
      w.passed = false;
      w.due = false;
      return { status: "missed", step: w.step };
    }
    if (w.passed) {
      this.ladder.delete(id);
      this.learned.push(w.card);
      return { status: "learned", due: "" };
    }
    w.step++;
    w.due = false;
    if (w.step < 3) return { status: "climbed", step: w.step };
    w.passed = true;
    this.take(Math.max(0, 3 - this.active().length));
    const next = this.active().find((x) => !x.met && x.step === 0);
    return { status: "passed", next: next ? { card: next.card, step: 0 } : null };
  }
  skip(id: number): LearningItem | null {
    const w = this.ladder.get(id)!;
    this.ladder.delete(id);
    this.pool.push(w.card);
    this.take(1);
    const next = this.active().find((x) => !x.met && x.step === 0 && x.card.id !== id);
    return next ? { card: next.card, step: 0 } : null;
  }
  grade(item: QueueItem, rating: RatingName) {
    if (rating !== "again" && !item.extra) this.due = this.due.filter((d) => !(d.card.id === item.card.id && d.mode === item.mode));
  }
  queue(): QueueItem[] {
    // Fresh objects each time, as from the network.
    return this.due.map((d) => this.item(d.card, d.mode));
  }
  extras(): QueueItem[] {
    return this.learned.slice(0, 15).map((c) => this.item(c, this.random() < 0.5 ? "meaning" : "speech", true));
  }
}

interface Shown {
  item: QueueItem;
  fix: boolean;
  /** Only this word's tasks were left to ask. */
  alone: boolean;
}

/** One screen of "Learn" played to its end, `rounds` stretches in all. */
function play(seed: number, rounds = 6) {
  const random = mulberry32(seed);
  const server = new Server(random, 4 + Math.floor(random() * 20), Math.floor(random() * 8));
  const options: Record<number, ChoiceOption[]> = {};
  for (const c of [...server.learned, ...server.pool, card(90, 2)])
    if (random() < 0.8) options[c.id] = [{ id: 999, korean: "다른", meaning: "другое" } as ChoiceOption];
  const canPick = (id: number) => (options[id]?.length ?? 0) > 0;
  const record = random() < 0.7;
  let m: Machine = initial(true);
  let hear = true;
  const shown: Shown[] = [];
  // Answers on their way to the server, delivered a little later, in order.
  const inFlight: { word: Card; answer: LearningAnswer; typeNext: boolean; hear: boolean }[] = [];
  let stretches = 1;
  /** "No new words this session" was pressed: no word is met as new after it. */
  let noNew = false;

  const load = () => {
    const start = startRound(m, { got: server.queue(), learning: server.learning(), extras: server.extras(), hear });
    const round = planRound(m, start, { kinds: everyKind(), record, options, skills: {}, random });
    m = reduce(m, { type: "loaded", round });
  };
  load();

  for (let guard = 0; guard < 2000; guard++) {
    // An answer from the server comes back, now or after another task or two.
    if (inFlight.length && (random() < 0.5 || !current(m))) {
      m = reduce(m, { type: "server", ...inFlight.shift()! });
      continue;
    }
    if (summary(m)) {
      if (stretches >= rounds || (!m.queue?.[0] && random() < 0.3)) break;
      stretches++;
      m = reduce(m, { type: "more" });
      if (!m.queue) load();
      continue;
    }
    if (fixIntro(m)) {
      m = reduce(m, { type: "startFixes" });
      continue;
    }
    const item = current(m);
    if (!item) {
      expect(ended(m), `stuck (seed ${seed})`).toBe(false);
      expect(m.answering, `stuck with nothing on its way (seed ${seed})`).toBeGreaterThan(0);
      continue;
    }
    const fix = fixing(m);
    if (noNew) expect(item.learn?.kind, `met a new word after "no new words" (seed ${seed})`).not.toBe("intro");
    shown.push({ item, fix, alone: !(fix ? m.fixes! : m.queue!).some((i) => i.card.id !== item.card.id) });
    const byEar = item.learn ? item.learn.kind === "dictation" : item.mode === "listening";
    if (!fix && byEar && random() < 0.03) {
      hear = false;
      m = reduce(m, { type: "cantListen" });
      // Not answered: it isn't asked.
      shown.pop();
      continue;
    }
    if (item.learn) {
      if (!fix && item.learn.kind === "intro" && random() < 0.05) {
        noNew = true;
        m = reduce(m, { type: "noNew" });
        shown.pop();
        continue;
      }
      if (!fix && item.learn.kind === "intro" && random() < 0.1) {
        const next = server.skip(item.card.id);
        m = reduce(m, { type: "skipped", word: item.card, next });
        shown.pop();
        continue;
      }
      const ok = item.learn.kind === "intro" || random() < 0.75;
      const quiet = item.learn.kind === "aloud" && random() < 0.1;
      const before = m;
      m = reduce(m, { type: "learned", ok, quiet, hear, say: record, options: options[item.card.id] ?? [], canPick });
      if (!fix && sendsToServer(item) && !fixing(before)) {
        const answer = server.answer(item.card.id, ok);
        inFlight.push({ word: item.card, answer, typeNext: typesNext(item, ok), hear });
      }
    } else {
      if (!fix && item.mode === "speech" && !m.asked.quiet.has(item) && !m.asked.typed.has(item) && random() < 0.1) {
        // "Choose from options" instead of saying it.
        m = reduce(m, { type: "toChoice", canPick });
        shown.pop();
        continue;
      }
      const rating: RatingName = random() < 0.25 ? "again" : "good";
      if (!fix) server.grade(item, rating);
      const before = m;
      m = reduce(m, { type: "graded", rating });
      if (!fix && item.mode !== "speech" && !m.asked.typed.has(item) && random() < 0.05) {
        // Brought back to be graded again: the same task, still once.
        m = reduce(m, { type: "back", to: before });
        expect(current(m), `seed ${seed}`).toBe(item);
        shown.pop();
      }
    }
  }
  return { shown, m, stretches };
}

describe("a whole session", () => {
  const seeds = Array.from({ length: 300 }, (_, i) => i + 1);

  it("asks no task twice, but for going over the mistakes", () => {
    for (const seed of seeds) {
      const keys = play(seed).shown.filter((s) => !s.fix).map((s) => taskKey(s.item));
      const twice = keys.filter((k, i) => keys.indexOf(k) !== i);
      expect(twice, `seed ${seed}`).toEqual([]);
    }
  });

  it("doesn't ask one word twice in a row, but for the tasks right after meeting it", () => {
    // Met, then picked, built, said aloud and typed at once: the one string a word may run.
    const chain = new Set(["intro", "choose", "build", "aloud"]);
    for (const seed of seeds) {
      const shown = play(seed).shown;
      for (let i = 1; i < shown.length; i++) {
        // Going over the mistakes, a word missed again may well come right back.
        if (shown[i - 1]!.fix || shown[i]!.fix) continue;
        const [a, b] = [shown[i - 1]!.item, shown[i]!.item];
        if (a.card.id !== b.card.id || shown[i]!.alone) continue;
        const fresh = !!a.learn && chain.has(a.learn.kind) && !!b.learn && b.learn.kind !== "intro";
        expect(fresh, `seed ${seed}: ${a.card.korean} ${a.learn?.kind ?? a.mode} then ${b.learn?.kind ?? b.mode}`).toBe(true);
      }
    }
  });

  it("meets no more new words than the session may", () => {
    for (const seed of seeds) {
      const met = new Set(play(seed).shown.filter((s) => s.item.learn?.kind === "intro").map((s) => s.item.card.id));
      expect(met.size, `seed ${seed}`).toBeLessThanOrEqual(2);
    }
  });

  it("goes over every mistake until it is right, and always reaches the summary", () => {
    for (const seed of seeds) {
      const { m } = play(seed, 1);
      expect(summary(m), `seed ${seed}`).toBe(true);
      expect(m.fixes ?? [], `seed ${seed}`).toEqual([]);
    }
  });
});

describe("one stretch", () => {
  const word = card(500, 2);
  const load = (m: Machine, learning: LearningItem[], got: QueueItem[] = []) => {
    const start = startRound(m, { got, learning: { items: learning, newLeft: 2 }, extras: [], hear: true });
    return reduce(m, { type: "loaded", round: planRound(m, start, { kinds: everyKind(), record: false, options: {}, skills: {}, random: () => 0 }) });
  };

  it("doesn't ask a ladder step again in another round when the server still has the word on it", () => {
    // The word typed from its translation and missed: the server keeps it on that step.
    let m = load(initial(true), [{ card: word, step: 2, met: true }]);
    expect(current(m)?.learn?.kind).toBe("write");
    m = reduce(m, { type: "learned", ok: false, hear: true, say: false, options: [], canPick: () => false });
    m = reduce(m, { type: "server", word, answer: { status: "missed", step: 1 }, typeNext: false, hear: true });
    m = reduce(m, { type: "startFixes" });
    m = reduce(m, { type: "learned", ok: true, hear: true, say: false, options: [], canPick: () => false });
    expect(summary(m)).toBe(true);
    m = reduce(m, { type: "more" });
    // A fresh queue: the server sends the word on its step again (by ear now), the same task as typed.
    m = load(m, [{ card: word, step: 1, met: true }]);
    expect(current(m)).toBeUndefined();
  });

  it("counts a review taken back and graded again once", () => {
    const reviews = [1, 2, 3].map((id): QueueItem => ({ card: card(id, 1), mode: "meaning", due: "", state: 2, reps: 3, lapses: 0 }));
    let m = load(initial(true), [], reviews);
    const before = m;
    m = reduce(m, { type: "graded", rating: "again" });
    m = reduce(m, { type: "back", to: before });
    m = reduce(m, { type: "graded", rating: "good" });
    expect(m.answered).toBe(1);
    expect(m.mistakes).toEqual([]);
  });
});
