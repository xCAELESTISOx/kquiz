import { useEffect } from "react";
import { shownPronunciation } from "../../lib/korean";
import { canSpeak, speak } from "../../lib/speech";
import type { Card } from "../../lib/types";
import { CardImage } from "../../ui/CardImage";
import { CardNotes } from "../../ui/CardNotes";
import { HiddenTranslation } from "../../ui/HiddenTranslation";
import { SpeakerIcon } from "../../ui/icons";
import { useFamily, WordFamily } from "../../ui/WordFamily";
import "../../ui/learn.css";

/**
 * The whole card at once, heard first: the word is met before anything is asked about it. `onSkip`
 * offers, quietly, to leave this word for later and meet another instead; `onNoNew`, to meet no new
 * words at all this session.
 */
export function IntroCard({ card, onDone, onSkip, onNoNew }: { card: Card; onDone: () => void; onSkip?: () => void; onNoNew?: () => void }) {
  const families = useFamily(card);
  useEffect(() => {
    if (canSpeak()) speak(card);
  }, [card]);
  const example = card.examples[0];
  return (
    <>
      <div className="review-stage">
        <div className="review-card intro-card">
          {/* A word with a lot to read about it gets a shorter picture, so the word stays in view with it. */}
          <CardImage card={card} size={[card.notes, card.similar?.length, card.roots?.length].filter(Boolean).length >= 2 ? "prompt" : "hero"} />
          <p className="intro-word" lang="ko">
            {card.korean}
          </p>
          {(shownPronunciation(card) || card.romanization) && (
            <p className="review-pron">
              {shownPronunciation(card) && <span lang="ko">[{shownPronunciation(card)}]</span>}
              {card.romanization && <span className="muted">{card.romanization}</span>}
            </p>
          )}
          <p className="review-meaning">{card.meaning}</p>
          <WordFamily card={card} families={families} />
          {example && (
            <div className="intro-example">
              <p lang="ko">{example.ko}</p>
              <HiddenTranslation text={example.ru} />
            </div>
          )}
          <CardNotes card={card} />
          {canSpeak() && (
            <button type="button" className="icon-button speak-button" aria-label="Listen" onClick={() => speak(card)}>
              <SpeakerIcon />
            </button>
          )}
        </div>
      </div>
      <footer className="review-actions">
        <button type="button" className="button primary" onClick={onDone}>
          Got it, next
        </button>
        {(onSkip || onNoNew) && (
          <div className="skip-word">
            {onSkip && (
              <button type="button" className="chip-button" onClick={onSkip}>
                Another word
              </button>
            )}
            {onNoNew && (
              <button type="button" className="chip-button" onClick={onNoNew}>
                No new words this time
              </button>
            )}
          </div>
        )}
        <p className="review-tip muted small">Listen a couple of times and read the example aloud</p>
      </footer>
    </>
  );
}
