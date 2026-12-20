import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, holdReview, isConnectionError, markExtra, releaseHeldReview, takeBackReview } from "../lib/api";
import { clozeFor } from "../lib/cloze";
import { useLeechIds } from "../lib/leeches";
import { everyKind, serverModes } from "../lib/mix";
import { prefetchPictures } from "../lib/pictureCache";
import { wordsWord } from "../lib/plural";
import { canRecord, type Recorder } from "../lib/recorder";
import { SESSION_TASKS } from "../lib/session";
import {
  current,
  exhausted,
  fixIntro as isFixIntro,
  fixing as isFixing,
  initial,
  paused,
  planRound,
  reduce,
  roundPhrases,
  sendsToServer,
  startRound,
  summary as isSummary,
  typesNext,
  type Event,
  type Machine,
} from "../lib/sessionMachine";
import { currentLogId, endLog, flushLog, logEvent, logNotMet, logOutcome, logServer, logShown, startLog } from "../lib/sessionLog";
import { canSpeak, preloadSpeech, speak } from "../lib/speech";
import { builds, taskWay } from "../lib/taskWay";
import type { Card, ChoiceOption, GroupFilter, MixKind, PhraseTiles, QueueItem, QueueMode, RatingName, WordSkills } from "../lib/types";
import { forgetVoice, heard } from "../lib/voices";
import { Finished } from "../ui/Finished";
import { UndoIcon } from "../ui/icons";
import { QueueHeader } from "../ui/QueueHeader";
import { RATINGS } from "../ui/ratings";
import { SessionId, useLongPress } from "../ui/SessionId";
import { useEscapeHome } from "../ui/useEscapeHome";
import { ChoiceCard } from "./Choice";
import { MixSetup } from "./MixSetup";
import { PhraseCard } from "./Phrase";
import { SpeechCard } from "./Speech";
import { TypeCard } from "./Typing";
import { FixIntro } from "./review/FixIntro";
import { canSay, LearnStep } from "./review/LearnStep";
import { RecallCard, type Exit } from "./review/RecallCard";
import { SessionDone } from "./review/SessionDone";
import "../ui/learn.css";
import "../ui/today.css";

/**
 * Meaning: the Hangul is shown, recall the translation. Listening: only the card's recording plays,
 * the text appears with the answer. Each mode has its own schedule on the server. With a group, the
 * cards picked on the cards screen come instead of the day's queue, and are graded the same way.
 * Mixed puts every mode in one session, saying aloud included: each card is shown and graded in its
 * item's own mode, and the speech schedule is gone through partly aloud, partly by picking from options.
 * What goes into the mix is picked first (MixSetup).
 * A session ("Learn" on Today, lib/session.ts) is mixed with every way at once, runs SESSION_TASKS answers and
 * brings new words from the pool in among the reviews, each step of learning them answered to the
 * server. The tasks missed in the stretch are then gone over again, after a screen that says so,
 * until each is right: practice only, since the miss already went to the schedule. Then a summary
 * offers as many more. A session that runs short of reviews and new words goes on with extra
 * practice on words already learned (session.ts topUp), off the schedule. How the session moves on
 * is lib/sessionMachine.ts; this draws it.
 */
export function ReviewScreen({
  mode,
  group,
  all,
  session,
  only,
  focus,
}: {
  mode: Extract<QueueMode, "meaning" | "listening" | "mixed">;
  group?: GroupFilter;
  /** Mixed: every way at once ("Review" for a group), without asking what to mix. */
  all?: boolean;
  /** "Learn": a stretch of new words and reviews together, SESSION_TASKS answers at a time. */
  session?: boolean;
  /** Mixed, one way only: the speech schedule said aloud ("Aloud") or picked from options ("Choose from options"). */
  only?: "aloud" | "choice";
  /** A session on some words only: "Learn" on a card, or on a group picked on the cards screen. */
  focus?: Focus;
}) {
  // Where the session stands (lib/sessionMachine.ts). The ref is the latest state, read by the
  // handlers so a tap acts on what is on screen and plays the next card inside itself.
  const machine = useRef<Machine>(undefined);
  machine.current ??= initial(!!session);
  const [m, setM] = useState(machine.current);
  const dispatch = useCallback((event: Event): Machine => {
    const next = reduce(machine.current!, event);
    machine.current = next;
    setM(next);
    return next;
  }, []);

  const [revealed, setRevealed] = useState(false);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string>();
  // The card just graded, drawn once more on its way out. Purely decorative: the next card is live at once.
  const [exit, setExit] = useState<Exit>();
  // The last rating and the session as it was before it, for going back to that card.
  const [last, setLast] = useState<{ reviewId: string; state: Machine }>();
  const shownAt = useRef(performance.now());
  // Mixed sessions say some cards aloud; the microphone is asked for once per session.
  const recorder = useRef<Recorder>(undefined);
  // Look-alike words for picking a word, and blocks for the phrases, which are built rather than recalled (Phrase.tsx).
  const [options, setOptions] = useState<Record<number, ChoiceOption[]>>({});
  const [tiles, setTiles] = useState<Record<number, PhraseTiles>>({});
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const canPick = useCallback((id: number) => (optionsRef.current[id]?.length ?? 0) > 0, []);
  // A mixed session starts once its kinds are picked.
  const [kinds, setKinds] = useState<ReadonlySet<MixKind> | undefined>(() =>
    only ? new Set([only]) : all ? everyKind(group?.kind === "phrase") : undefined,
  );
  // A session on some words: their ids, once looked up, and where the session was opened from.
  const words = useRef<number[]>(undefined);
  const from = focus && focusFrom(focus);
  // "Can't listen now" is offered where reviews come in other ways too, not in a listening review, which is all by ear.
  const mayGoDeaf = !!session || mode === "mixed";

  const { queue, learnt, mistakes, fixes } = m;
  const fixIntro = isFixIntro(m);
  const fixing = isFixing(m);
  const summary = isSummary(m);
  const pause = paused(m);
  const item = current(m);
  const { quiet, typed } = m.asked;

  // Every session keeps a log for Claude to look into (lib/sessionLog.ts); its id is copied by a long press.
  useEffect(() => {
    startLog(session ? "learn" : `${group ? "group " : ""}${only === "aloud" ? "speech" : only === "choice" ? "choose" : mode}`);
    return endLog;
  }, []);
  const [showId, setShowId] = useState(false);
  const longPress = useLongPress(() => setShowId(true));

  useEffect(() => {
    document.title = `${
      session
        ? "Learn"
        : only === "aloud"
          ? "Pronunciation"
          : only === "choice"
            ? "Choose"
            : mode === "mixed"
              ? "Mixed"
              : mode === "listening"
                ? "Listening"
                : "Review"
    } · KQuiz`;
    if (mode === "mixed" && !kinds) return;
    const modes = kinds && serverModes(kinds);
    // Left (or loaded again, as React does in development) before the answer came: it is dropped.
    let live = true;
    (focus ? focusIds(focus) : Promise.resolve(undefined))
      .then((only) => {
        words.current = only;
        if (only && !only.length) throw new Error("Nothing to learn here: these cards are paused.");
        return Promise.all([
          group ? api.group(mode, group, modes) : api.queue(mode, mode === "mixed" ? 200 : undefined, modes).then(({ items }) => ({ items: only ? items.filter((i) => only.includes(i.card.id)) : items })),
          session ? api.learning(currentLogId(), only) : { items: [], pool: 0 },
          session ? api.extra(SESSION_TASKS, only).catch(() => ({ items: [] as QueueItem[] })) : { items: [] as QueueItem[] },
        ]);
      })
      .then(
      async ([{ items: got }, learning, { items: extras }]) => {
        const start = startRound(machine.current!, { got, learning, extras, hear: canSpeak() });
        // Every picture the session may show, fetched now so none waits on the network later:
        // the words in the queue, then the ones that join from the pool as words are learned.
        void prefetchPictures([
          ...learning.items.map((i) => i.card.picture?.url),
          ...start.all.map((i) => i.card.picture?.url),
          ...(("upcoming" in learning && learning.upcoming) || []),
        ]);
        // Look-alikes give the wrong options for picking a word.
        const ids = [
          ...new Set([
            ...[...start.all, ...start.extras].filter((i) => i.mode === "speech").map((i) => i.card.id),
            ...start.fresh.map((i) => i.card.id),
          ]),
        ];
        // How each word has gone each way: more often asked the way it goes worst (lib/mix.ts).
        const askable = [...new Set([...start.all, ...start.extras].filter((i) => i.mode !== "meaning").map((i) => i.card.id))];
        const [{ options }, { skills }] = await Promise.all([
          ids.length ? api.choices(ids).catch(() => ({ options: {} as Record<number, ChoiceOption[]> })) : { options: {} as Record<number, ChoiceOption[]> },
          askable.length ? api.wordSkills(askable).catch(() => ({ skills: {} as Record<number, WordSkills> })) : { skills: {} as Record<number, WordSkills> },
        ]);
        // A single-mode session asks every item its own way.
        if (!live) return;
        const round = planRound(machine.current!, start, { kinds: kinds ?? new Set([mode as MixKind]), record: canRecord() || only === "aloud", options, skills });
        markExtra([...round.queue, ...round.spare]);
        const phrases = roundPhrases(round);
        const { tiles } = phrases.length
          ? await api.blocks(phrases.map((i) => i.card.id)).catch(() => ({ tiles: {} as Record<number, PhraseTiles> }))
          : { tiles: {} };
        if (!live) return;
        setTiles(tiles);
        setOptions(options);
        const way = (i: QueueItem) => round.ways.get(i) ?? "recall";
        logEvent("queue", {
          round: machine.current!.round,
          kinds: kinds ? [...kinds] : [mode],
          items: round.queue.slice(0, 80).map((i) => `${i.card.korean} ${i.learn ? `learn:${i.learn.check ? "check" : i.learn.kind}` : `${i.extra ? "extra " : ""}${i.mode}:${way(i)}`}`),
          ...(session ? { spare: round.spare.map((i) => `${i.card.korean} ${i.mode}:${way(i)}`) } : {}),
        });
        const next = dispatch({ type: "loaded", round });
        shownAt.current = performance.now();
        // The tap that opened the screen may still count; if not, the big button is right there.
        const first = current(next);
        if (first?.mode === "listening") speak(heard(first));
      },
      (e: Error) => {
        if (!live) return;
        logEvent("error", { message: e.message });
        setError(e.message);
      },
    );
    return () => {
      live = false;
    };
    // A new group is a new screen (App keys it), so `group` never changes here.
  }, [mode, kinds, m.round]);

  const card = item?.card;
  const learning = !!item?.learn;
  const listening = item?.mode === "listening";
  const typing = item ? typed.get(item) : undefined;
  const building = !!item && builds(item, typing === "sound");
  // Said, picked, typed or built: such a card grades itself and takes its own keys. So does learning.
  const speaking = item?.mode === "speech" || !!typing || building || learning;
  // Listening shows no text before the answer, so only meaning reviews ask through an example.
  const cloze = useMemo(() => (item?.mode === "meaning" ? clozeFor(item) : undefined), [item]);
  const leeches = useLeechIds(item?.mode ?? (mode === "listening" ? "listening" : "meaning"));

  // Leaving the screen ends the chance to go back, so the held rating goes out.
  useEffect(() => () => void releaseHeldReview(), []);
  useEffect(() => () => recorder.current?.close(), []);

  // The next few too, so their audio is ready by the time they come up (listening plays the next
  // card straight from the grading tap).
  useEffect(() => {
    if (!queue) return;
    preloadSpeech(...queue.slice(0, 3).map(heard));
  }, [queue]);

  /**
   * On to the card the session now shows: a fresh screen, timed from now, and a task by ear plays
   * inside the tap, where iOS still lets audio play.
   */
  const advance = useCallback((next: Machine | undefined) => {
    setRevealed(false);
    setStep((n) => n + 1);
    shownAt.current = performance.now();
    const shown = next && current(next);
    if (shown?.mode === "listening") speak(heard(shown));
  }, []);

  /** "Fix mistakes": the mistakes of this stretch, in the order they were made. */
  const startFixes = useCallback(() => {
    logEvent("fix-start", { mistakes: machine.current!.mistakes.map((m) => m.card.korean) });
    setLast(undefined);
    void releaseHeldReview();
    advance(dispatch({ type: "startFixes" }));
  }, [dispatch, advance]);

  const reveal = useCallback(() => {
    if (card && !revealed) setRevealed(true);
  }, [card, revealed]);

  /** A review recalled and graded by hand; held a moment, so it can be taken back. */
  const rate = useCallback(
    (rating: RatingName, swiped = false) => {
      const before = machine.current!;
      const item = current(before);
      if (!item || !revealed || speaking) return;
      logOutcome({ rating });
      const flying = swiped ? undefined : { step, rating, card: item.card };
      // A mistake gone over is practice: nothing goes to the schedule.
      if (isFixing(before)) {
        advance(dispatch({ type: "graded", rating }));
        setExit(flying);
        return;
      }
      // A swiped card has already flown off under the finger.
      setExit(flying);
      const reviewId = crypto.randomUUID();
      void holdReview({
        id: reviewId,
        cardId: item.card.id,
        mode: item.mode,
        rating,
        reviewedAt: new Date().toISOString(),
        elapsedMs: Math.round(performance.now() - shownAt.current),
      }).catch((e: Error) => setError(e.message));
      setLast({ reviewId, state: before });
      // A forgotten card is heard in a new voice when it comes again.
      if (rating === "again") forgetVoice(item);
      advance(dispatch({ type: "graded", rating }));
    },
    [revealed, speaking, step, dispatch, advance],
  );

  /** A card said, picked, typed or built has sent its own rating; the session moves on. */
  const spoken = useCallback(
    (rating: RatingName) => {
      const before = machine.current!;
      const item = current(before);
      if (!item) return;
      logOutcome({ rating });
      setExit(undefined);
      if (!isFixing(before)) {
        // Going back over it would rate it twice, so the held rating goes out now.
        setLast(undefined);
        void releaseHeldReview();
        if (rating === "again") forgetVoice(item);
      }
      advance(dispatch({ type: "graded", rating }));
    },
    [dispatch, advance],
  );

  /** Look-alikes and blocks for a new word that joins the session midway. */
  const prepare = useCallback((joining: Card) => {
    preloadSpeech(joining);
    api.choices([joining.id]).then(({ options: o }) => setOptions((all) => ({ ...all, ...o })), () => undefined);
    if (joining.kind === "phrase") api.blocks([joining.id]).then(({ tiles: t }) => setTiles((all) => ({ ...all, ...t })), () => undefined);
  }, []);

  /**
   * A step of learning a new word is done. Meeting it is followed at once by tasks on it; an answer
   * goes to the server, which says where the word stands now (sessionMachine.ts server).
   */
  const learned = useCallback(
    (ok: boolean, quiet = false) => {
      const before = machine.current!;
      const item = current(before);
      if (!item?.learn) return;
      const logged = logOutcome({ ok, ...(quiet ? { note: "can't speak now" } : {}) });
      setExit(undefined);
      const word = item.card;
      const event = { type: "learned", ok, quiet, hear: canSpeak(), say: canSay(word), options: optionsRef.current[word.id] ?? [], canPick } as const;
      // A mistake gone over is practice: the ladder on the server already has the miss.
      if (isFixing(before)) return advance(dispatch(event));
      setLast(undefined);
      void releaseHeldReview();
      advance(dispatch(event));
      if (!sendsToServer(item)) return;
      const typeNext = typesNext(item, ok);
      api.answerLearning(word.id, ok, words.current).then(
        (answer) => {
          logServer(logged, `${answer.status}${"step" in answer && answer.step !== undefined ? ` step ${answer.step}` : ""}`);
          const met = machine.current!.metNew;
          const next = dispatch({ type: "server", word, answer, typeNext, hear: canSpeak() });
          // The next word from the pool joins.
          if (answer.status === "passed" && answer.next && next.metNew > met) prepare(answer.next.card);
        },
        // No connection even after a second try: the word stays where it was and comes up again
        // next time, which is not worth a red banner over the session.
        (e: Error) => {
          logServer(logged, `not sent: ${e.message}`);
          dispatch({ type: "unsent" });
          if (!isConnectionError(e)) setError(e.message);
        },
      );
    },
    [dispatch, advance, prepare, canPick],
  );

  /**
   * "Not now" on a word as it is met: the server sends it to the back of the pool and gives the next
   * new word in its place, met right away. Not an answer, so the session's count stays where it is.
   */
  const [skipping, setSkipping] = useState(false);
  const skipWord = useCallback(() => {
    if (!item || item.learn?.kind !== "intro" || skipping || fixing) return;
    const word = item.card;
    const logged = logOutcome({ result: "skipped", note: "not now" });
    logEvent("skip-new", { korean: word.korean });
    setSkipping(true);
    api
      .skipLearning(word.id, words.current)
      .then(
        (res) => {
          logServer(logged, res.next ? `skipped, next ${res.next.card.korean}` : "skipped");
          if (res.next) prepare(res.next.card);
          advance(dispatch({ type: "skipped", word, next: res.next }));
        },
        (e: Error) => {
          logServer(logged, `not sent: ${e.message}`);
          if (!isConnectionError(e)) setError(e.message);
        },
      )
      .finally(() => setSkipping(false));
  }, [item, skipping, fixing, prepare, dispatch, advance]);

  /**
   * "No new words this session" on a word as it is met: it and the new words queued after it wait,
   * first in line, for the next session (the server stops counting it as met), and none joins this
   * one. The words already begun go on.
   */
  const noNew = useCallback(() => {
    if (!item || item.learn?.kind !== "intro" || fixing) return;
    logOutcome({ result: "skipped", note: "no new words" });
    logEvent("no-new", { korean: item.card.korean });
    logNotMet(item.card.id);
    advance(dispatch({ type: "noNew" }));
  }, [item, fixing, dispatch, advance]);

  /**
   * "Can't listen now" on a task by ear: it isn't answered, and nothing more is asked by ear this
   * session. A new word's ear step is written from its translation instead; reviews by ear stay due.
   */
  const cantListen = useCallback(() => {
    const item = current(machine.current!);
    if (!item) return;
    logOutcome({ result: "skipped", note: "can't listen now" });
    logEvent("cant-listen", { korean: item.card.korean });
    setLast(undefined);
    void releaseHeldReview();
    setExit(undefined);
    advance(dispatch({ type: "cantListen" }));
  }, [dispatch, advance]);
  const onCantListen = mayGoDeaf ? cantListen : undefined;

  /** "Another round": as many answers again; the same queue goes on, or a fresh one if it ran out. */
  const more = useCallback(() => {
    logEvent("another-round");
    advance(dispatch({ type: "more" }));
  }, [dispatch, advance]);

  /** Brings the last card back with its answer open, so it can be graded again. */
  const back = useCallback(() => {
    if (!last || pause || fixing) return;
    setLast(undefined);
    // Already sent (the screen was left and reopened): that rating stays.
    if (!takeBackReview(last.reviewId)) return;
    logEvent("back", { to: current(last.state)?.card.korean });
    dispatch({ type: "back", to: last.state });
    setExit(undefined);
    advance(undefined);
    // Its answer open, to be graded again.
    setRevealed(true);
  }, [last, pause, fixing, dispatch, advance]);

  // The log: each task as it comes on screen, and the screens between them.
  useEffect(() => {
    if (!item) return;
    logShown(step, item, taskWay(item, m.asked), fixing ? "fix" : item.extra ? "extra" : "main", cloze ? `${cloze.before}[${cloze.word}]${cloze.after}` : undefined);
  }, [step, item]);
  useEffect(() => {
    if (fixIntro) logEvent("fix-intro", { mistakes: mistakes.length });
  }, [fixIntro]);
  useEffect(() => {
    if (summary) {
      logEvent("summary", Object.fromEntries(Object.entries(learnt).map(([k, v]) => [k, [...v].length])));
      void flushLog();
    }
  }, [summary]);

  useEscapeHome();
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // The screens between cards take their own taps.
      if (pause) return;
      else if (e.key === "Backspace" || e.key === "z" || e.key === "я") back();
      // The card said aloud takes its own keys.
      else if (speaking) return;
      else if (listening && item && (e.key === "r" || e.key === "к")) speak(heard(item));
      else if (!revealed && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        reveal();
      } else if (revealed) {
        const match = RATINGS.find((r) => r.key === e.key);
        if (match) rate(match.name);
      }
    }
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [revealed, reveal, rate, back, listening, speaking, item, pause]);

  const { answered, goal, done, total } = m;
  const stretch = SESSION_TASKS - (goal - answered);
  // Past the goal: "15 +2", the steps added to finish the words begun.
  const counted = stretch > SESSION_TASKS ? `${SESSION_TASKS} +${stretch - SESSION_TASKS}` : `${stretch} / ${SESSION_TASKS}`;
  const right = mistakes.length - (fixes?.length ?? 0);
  const progress = fixing
    ? right / mistakes.length
    : session
      ? Math.min(Math.max(stretch / SESSION_TASKS, 0), 1)
      : total
        ? Math.min(done / total, 1)
        : 0;

  return (
    <main className="review">
      <QueueHeader
        closeLabel={mode === "listening" ? "End listening practice" : only ? "End practice" : "End review"}
        closeHref={from?.href}
        progress={progress}
        count={session ? (pause ? "" : fixing ? `${right} / ${mistakes.length}` : counted) : mode !== "mixed" || kinds ? `${Math.min(done, total)} / ${total}` : ""}
        now={done}
        max={total}
        fixing={fixing}
        press={longPress}
        badge={
          item?.extra &&
          !fixing && (
            <span className="review-extra" title="A learned word, practised off the schedule">
              Extra practice
            </span>
          )
        }
      >
        <button
          type="button"
          className="icon-button review-back"
          aria-label="Bring back the previous card"
          title="Bring back the previous card"
          disabled={!last}
          hidden={pause || fixing}
          onClick={back}
        >
          <UndoIcon />
        </button>
      </QueueHeader>

      <div aria-live="polite">{error && <p className="notice notice-error">{error}</p>}</div>

      {mode === "mixed" && !kinds && <MixSetup counted={!group} phrases={group?.kind === "phrase"} onStart={setKinds} />}

      {!queue && !error && (mode !== "mixed" || kinds) && <div className="review-stage" aria-busy="true" />}

      {fixIntro && <FixIntro mistakes={mistakes} onStart={startFixes} />}

      {summary && <SessionDone {...learnt} onMore={more} empty={exhausted(m)} held={focus ? m.held : 0} back={from} press={longPress} />}

      {!session && queue && !card && (
        <Finished press={longPress}>
          {!done
            ? only === "aloud"
              ? "Nothing to practise right now."
              : "Nothing to review right now."
            : only === "aloud"
              ? `You said ${done} ${wordsWord(done)}. That's all for today.`
              : only === "choice"
                ? `Words chosen: ${done}. That's all for today.`
                : `Cards reviewed: ${done}. That's all for today.`}
        </Finished>
      )}

      {showId && <SessionId onClose={() => setShowId(false)} />}

      {session && queue && !card && !pause && <div className="review-stage" aria-busy="true" />}

      {queue && item?.learn && (
        <LearnStep key={step} item={item} options={options[item.card.id] ?? []} tiles={tiles[item.card.id]} recorder={recorder} onDone={learned} onSkip={skipWord} onNoNew={noNew} onCantListen={onCantListen} />
      )}

      {!learning && queue && item && building && (
        <PhraseCard
          key={step}
          item={item}
          tiles={tiles[item.card.id]}
          ask={item.mode === "listening" ? "sound" : "meaning"}
          practice={fixing}
          onDone={spoken}
          onCantListen={onCantListen}
        />
      )}

      {!learning && queue && item && typing && !building && <TypeCard key={step} item={item} ask={typing} practice={fixing} onDone={spoken} onCantListen={onCantListen} />}

      {!learning && queue && item && speaking && !typing && !building && (quiet.has(item) ? (
        <ChoiceCard
          key={step}
          item={item}
          options={options[item.card.id] ?? []}
          practice={fixing}
          onDone={spoken}
          aloud={canRecord() && (
            <button type="button" className="link-button inline" onClick={() => {
              logEvent("switched", { to: "say" });
              dispatch({ type: "toSay" });
            }}>
              record your voice
            </button>
          )}
        />
      ) : (
        <SpeechCard
          key={step}
          item={item}
          recorder={recorder}
          practice={fixing}
          onRated={spoken}
          quiet={(options[item.card.id]?.length ?? 0) > 0 && (
            <button type="button" className="link-button inline" onClick={() => {
              logEvent("switched", { to: "choice" });
              dispatch({ type: "toChoice", canPick });
            }}>
              Choose from options
            </button>
          )}
        />
      ))}

      {queue && item && !speaking && (
        <RecallCard
          key={step}
          item={item}
          revealed={revealed}
          exit={exit}
          onExitEnd={() => setExit(undefined)}
          canGoBack={!!last}
          deck={queue.length > 1}
          leech={leeches.has(item.card.id)}
          onReveal={reveal}
          onRate={rate}
          onBack={back}
          onCantListen={onCantListen}
        />
      )}
    </main>
  );
}

/** "Learn" on one card, or on a group picked on the cards screen. */
export type Focus = { card: number } | { group: GroupFilter };

/** The words of a focus, but the paused ones. */
async function focusIds(focus: Focus): Promise<number[]> {
  if ("card" in focus) return [focus.card];
  const { cards } = await api.cards({ ...focus.group, limit: 200 });
  return cards.filter((c) => !c.suspended).map((c) => c.id);
}

/** Where a session on some words was opened from: the card, or the list the group was picked from. */
function focusFrom(focus: Focus): { href: string; label: string } {
  if ("card" in focus) return { href: `#/cards/${focus.card}`, label: "Back to the card" };
  const { group } = focus;
  const path = group.status === "queued" ? "#/cards/queued" : group.kind === "phrase" ? "#/cards/phrases" : "#/cards";
  return { href: group.root ? `${path}?root=${encodeURIComponent(group.root)}` : path, label: "Back to cards" };
}
