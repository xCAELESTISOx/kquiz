import { shownPronunciation } from "../lib/korean";
import { CardNotes } from "../ui/CardNotes";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { submitReview } from "../lib/api";
import { logAnswer } from "../lib/sessionLog";
import { useLeechIds } from "../lib/leeches";
import { bank, buildRating, checkBuild, fallbackTiles, trailingPunctuation, type SlotState, type Tile } from "../lib/phrase";
import { canSpeak, speak } from "../lib/speech";
import type { PhraseTiles, QueueItem, RatingName } from "../lib/types";
import { SpeakerIcon } from "../ui/icons";
import { LeechBadge } from "../ui/LeechBadge";
import { PhraseParts, RegisterBadge } from "../ui/PhraseParts";
import "../ui/learn.css";
import "../ui/phrase.css";

/** From its translation (the meaning schedule) or by ear (listening). */
export type BuildAsk = "meaning" | "sound";

/**
 * A phrase put together from its blocks, with wrong ones mixed in: look-alikes with another particle
 * or ending, and blocks of other phrases. A phrase met for the first time is shown whole before it is
 * asked. Sends its rating as soon as it is checked; "Next" tells the session.
 */
export function PhraseCard({
  item,
  tiles,
  ask,
  practice,
  onDone,
  onCantListen,
}: {
  item: QueueItem;
  tiles: PhraseTiles | undefined;
  ask: BuildAsk;
  /** "Learn": nothing is sent, the schedule and the stats stay as they were. */
  practice?: boolean;
  onDone: (rating: RatingName) => void;
  /** "Can't listen now", offered when built by ear: the session asks nothing more by ear. */
  onCantListen?: () => void;
}) {
  const { card } = item;
  const set = useMemo(() => tiles ?? fallbackTiles(card), [tiles, card]);
  const deck = useMemo(() => bank(set), [set]);
  const [stage, setStage] = useState<"intro" | "build">(ask === "meaning" && item.reps === 0 ? "intro" : "build");
  const [picked, setPicked] = useState<Tile[]>([]);
  const [result, setResult] = useState<{ slots: SlotState[]; rating: RatingName; gaveUp: boolean }>();
  const [error, setError] = useState<string>();
  const startedAt = useRef(performance.now());
  const leeches = useLeechIds(item.mode);
  const full = picked.length === set.blocks.length;
  const end = trailingPunctuation(card.korean);

  useEffect(() => {
    // A new phrase is heard as it is met. One asked by ear is played by the session, inside the tap
    // that brought it, where iOS still lets audio play.
    if (canSpeak() && stage === "intro") speak(card);
  }, [stage, card]);

  const start = useCallback(() => {
    setStage("build");
    startedAt.current = performance.now();
  }, []);

  const check = useCallback(
    (gaveUp = false) => {
      if (result) return;
      const slots = checkBuild(
        set.blocks,
        picked.map((t) => t.text),
      );
      const correct = !gaveUp && slots.every((s) => s === "right");
      const elapsedMs = Math.round(performance.now() - startedAt.current);
      const rating = buildRating(correct, elapsedMs, set.blocks.length);
      logAnswer({
        given: picked.map((t) => t.text).join(" "),
        expected: set.blocks.join(" "),
        ok: correct,
        ...(gaveUp ? { note: "gave up" } : {}),
      });
      setResult({ slots: gaveUp ? set.blocks.map(() => "wrong") : slots, rating, gaveUp });
      if (canSpeak()) speak(card);
      if (practice) return;
      void submitReview({
        id: crypto.randomUUID(),
        cardId: card.id,
        mode: item.mode,
        rating,
        reviewedAt: new Date().toISOString(),
        elapsedMs,
      }).catch((e: Error) => setError(e.message));
    },
    [result, set, picked, card, item.mode, practice],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (stage === "intro") start();
        else if (result) onDone(result.rating);
        else if (full) check();
      } else if (e.key === "Backspace" && !result && picked.length) {
        e.stopPropagation();
        setPicked((p) => p.slice(0, -1));
      }
    }
    // Capture, so Backspace takes back a block before the review screen takes back a card.
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [stage, result, full, picked, check, start, onDone]);

  if (stage === "intro") {
    return (
      <>
        <div className="review-stage">
          <div className="review-card phrase-card">
            <p className="phrase-kicker">New phrase</p>
            <p className="phrase-whole" lang="ko">
              {card.korean}
            </p>
            {shownPronunciation(card) && (
              <p className="review-pron">
                <span lang="ko">[{shownPronunciation(card)}]</span>
              </p>
            )}
            <p className="review-meaning">{card.meaning}</p>
            <RegisterBadge card={card} />
            <PhraseParts card={card} />
            <CardNotes card={card} />
            {canSpeak() && (
              <button type="button" className="icon-button speak-button" aria-label="Listen" onClick={() => speak(card)}>
                <SpeakerIcon />
              </button>
            )}
          </div>
        </div>
        <footer className="review-actions">
          <button type="button" className="button primary" onClick={start}>
            Build it
          </button>
          <p className="review-tip muted small">Listen a couple of times and repeat it aloud</p>
        </footer>
      </>
    );
  }

  const correct = result && !result.gaveUp && result.slots.every((s) => s === "right");

  return (
    <>
      <div className="review-stage">
        <div className="review-card phrase-card" data-result={result ? (correct ? "right" : "wrong") : undefined}>
          {!practice && leeches.has(card.id) && <LeechBadge />}
          <p className="speech-ask">{ask === "sound" ? "Build what you hear" : "Build the phrase in Korean"}</p>
          {ask === "sound" ? (
            !result && (
              <button type="button" className="listen-play" aria-label="Listen again" onClick={() => speak(card)}>
                <SpeakerIcon />
              </button>
            )
          ) : (
            <p className="speech-meaning phrase-prompt">{card.meaning}</p>
          )}

          <div className="phrase-line" lang="ko" aria-label="Your phrase">
            {set.blocks.map((_, i) => {
              const tile = picked[i];
              const state = result?.slots[i];
              if (!tile)
                return <span key={`gap-${i}`} className="phrase-gap" data-state={state} aria-hidden="true" />;
              return (
                <button
                  key={tile.id}
                  type="button"
                  className="phrase-chip"
                  data-state={state}
                  disabled={!!result}
                  aria-label={`remove ${tile.text}`}
                  onClick={() => setPicked((p) => p.filter((t) => t.id !== tile.id))}
                >
                  {tile.text}
                </button>
              );
            })}
            {end && <span className="phrase-end">{end}</span>}
          </div>

          {result && (
            <div className="phrase-answer">
              {!correct && (
                <p className="phrase-correct" lang="ko">
                  {card.korean}
                </p>
              )}
              {ask === "sound" && <p className="review-meaning">{card.meaning}</p>}
              <RegisterBadge card={card} />
              <PhraseParts card={card} />
              <CardNotes card={card} />
              {canSpeak() && (
                <button type="button" className="icon-button speak-button" aria-label="Listen to the phrase" onClick={() => speak(card)}>
                  <SpeakerIcon />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div aria-live="polite">
        {error && <p className="notice notice-error speech-notice">{error}</p>}
        {result && (!correct || result.rating === "hard") && (
          <p className={`sounds-feedback tone-${correct ? "ok" : "wrong"}`}>
            {correct ? "After a try" : result.gaveUp ? "Here's the right one" : "Not quite, the right one is above"}
          </p>
        )}
      </div>

      <footer className="review-actions phrase-actions">
        {result ? (
          <button type="button" className="button primary" onClick={() => onDone(result.rating)}>
            Next
          </button>
        ) : (
          <>
            <div className="phrase-bank" lang="ko">
              {deck.map((tile, i) => (
                <button
                  key={tile.id}
                  type="button"
                  className="phrase-tile"
                  style={{ "--i": i } as CSSProperties}
                  disabled={full || picked.some((t) => t.id === tile.id)}
                  onClick={() => setPicked((p) => (p.length < set.blocks.length ? [...p, tile] : p))}
                >
                  {tile.text}
                </button>
              ))}
            </div>
            <div className="phrase-buttons">
              <button type="button" className="chip-button dont-know" onClick={() => check(true)}>
                Don't know
              </button>
              <button type="button" className="button primary" disabled={!full} onClick={() => check()}>
                Check
              </button>
            </div>
            {ask === "sound" && onCantListen && (
              <button type="button" className="chip-button dont-know phrase-cant-listen" onClick={onCantListen}>
                Can't listen now
              </button>
            )}
          </>
        )}
      </footer>
    </>
  );
}
