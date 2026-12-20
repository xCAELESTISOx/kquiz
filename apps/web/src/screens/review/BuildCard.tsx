import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { buildTiles } from "../../lib/learn";
import { logAnswer } from "../../lib/sessionLog";
import { canSpeak, speak } from "../../lib/speech";
import type { Card, ChoiceOption } from "../../lib/types";
import { CardImage, pictureHelps } from "../../ui/CardImage";
import { SpeakerIcon } from "../../ui/icons";
import "../../ui/learn.css";

/** The word put together from its syllables and a few decoys, by its translation and sound. */
export function BuildCard({ card, options, onDone }: { card: Card; options: ChoiceOption[]; onDone: (ok: boolean) => void }) {
  const tiles = useMemo(() => buildTiles(card, options), [card, options]);
  const answer = useMemo(() => [...card.korean.replace(/\s/g, "")], [card]);
  // Indexes into `tiles`, in the order tapped.
  const [picked, setPicked] = useState<number[]>([]);
  const full = picked.length === answer.length;
  const right = full && picked.every((t, i) => tiles[t] === answer[i]);

  useEffect(() => {
    if (full && canSpeak()) speak(card);
  }, [full, card]);

  useEffect(() => {
    if (full) logAnswer({ given: picked.map((t) => tiles[t]).join(""), expected: card.korean, options: tiles, ok: right });
    // Once, as the last syllable goes in.
  }, [full]);

  function tap(index: number) {
    if (full || picked.includes(index)) return;
    setPicked((p) => [...p, index]);
  }

  return (
    <>
      <div className="review-stage">
        <div className="review-card build-card">
          {pictureHelps(card) && <CardImage card={card} size="prompt" />}
          <p className="speech-ask">Build the word</p>
          <p className="speech-meaning">{card.meaning}</p>
          {canSpeak() && (
            <button type="button" className="icon-button speak-button" aria-label="Listen" onClick={() => speak(card)}>
              <SpeakerIcon />
            </button>
          )}
          <div className="build-slots" lang="ko" aria-label="Your word">
            {answer.map((s, i) => {
              const t = picked[i];
              const state = !full ? undefined : tiles[t!] === s ? "right" : "wrong";
              return (
                <button
                  key={i}
                  type="button"
                  className="build-slot"
                  data-state={state}
                  disabled={full || t === undefined}
                  aria-label={t === undefined ? "empty" : `remove ${tiles[t]}`}
                  onClick={() => setPicked((p) => p.slice(0, i))}
                >
                  {t !== undefined && tiles[t]}
                </button>
              );
            })}
          </div>
          {full && !right && (
            <p className="type-word build-correct" lang="ko">
              {card.korean}
            </p>
          )}
        </div>
      </div>

      <div aria-live="polite">
        {full && !right && <p className="sounds-feedback tone-wrong">Not quite</p>}
      </div>

      <footer className="review-actions">
        {full ? (
          <button type="button" className="button primary" onClick={() => onDone(right)}>
            Next
          </button>
        ) : (
          <div className="build-tiles" lang="ko">
            {tiles.map((s, i) => (
              <button
                key={i}
                type="button"
                className="build-tile"
                style={{ "--i": i } as CSSProperties}
                disabled={picked.includes(i)}
                onClick={() => tap(i)}
              >
                {s}
              </button>
            ))}
          </div>
        )}
      </footer>
    </>
  );
}
