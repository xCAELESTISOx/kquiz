import { useMemo } from "react";
import { clozeFor } from "../../lib/cloze";
import { shownPronunciation } from "../../lib/korean";
import { canSpeak, speak } from "../../lib/speech";
import type { Card, QueueItem, RatingName } from "../../lib/types";
import { heard } from "../../lib/voices";
import { CardImage } from "../../ui/CardImage";
import { CardNotes } from "../../ui/CardNotes";
import { SpeakerIcon } from "../../ui/icons";
import { LeechBadge } from "../../ui/LeechBadge";
import { PhraseParts, RegisterBadge } from "../../ui/PhraseParts";
import { RATINGS } from "../../ui/ratings";
import { useFamily, WordFamily } from "../../ui/WordFamily";
import { Example } from "./Example";
import { GlideText } from "./GlideText";
import { SwipeCard } from "./SwipeCard";

/** The card just graded, drawn once more on its way out. */
export interface Exit {
  step: number;
  rating: RatingName;
  card: Card;
}

/**
 * A review recalled and graded by hand: the Hangul (or a sentence with it marked, or only its sound),
 * tapped open to the answer, then graded by a button, a key or a swipe. A fresh one (keyed) per showing.
 */
export function RecallCard({
  item,
  revealed,
  exit,
  onExitEnd,
  canGoBack,
  deck,
  leech,
  onReveal,
  onRate,
  onBack,
  onCantListen,
}: {
  item: QueueItem;
  revealed: boolean;
  exit?: Exit;
  onExitEnd: () => void;
  /** The last grade can be taken back: a swipe to the right before the answer brings its card back. */
  canGoBack: boolean;
  /** More cards wait under this one. */
  deck: boolean;
  leech: boolean;
  onReveal: () => void;
  onRate: (rating: RatingName, swiped?: boolean) => void;
  onBack: () => void;
  onCantListen?: () => void;
}) {
  const { card } = item;
  const listening = item.mode === "listening";
  // Listening shows no text before the answer, so only meaning reviews ask through an example.
  const cloze = useMemo(() => (item.mode === "meaning" ? clozeFor(item) : undefined), [item]);
  const families = useFamily(card);
  return (
    <>
      <SwipeCard
        enabled={revealed}
        onTap={onReveal}
        onSwipe={(r) => (r === "back" ? onBack() : onRate(r, true))}
        canGoBack={canGoBack}
        deck={deck}
        behind={
          exit && (
            <div
              key={exit.step}
              className="review-card card-ghost"
              data-exit={exit.rating}
              aria-hidden="true"
              onAnimationEnd={onExitEnd}
            >
              <p className="review-korean" lang="ko">
                {exit.card.korean}
              </p>
              <div className="review-answer">
                <p className="review-meaning">{exit.card.meaning}</p>
              </div>
            </div>
          )
        }
      >
        {leech && <LeechBadge />}
        {listening && !revealed ? (
          <button
            type="button"
            className="listen-play"
            aria-label="Listen again"
            onClick={(e) => {
              e.stopPropagation();
              speak(heard(item));
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <SpeakerIcon />
          </button>
        ) : cloze ? (
          <GlideText className="review-korean review-sentence" on={revealed}>
            {cloze.before}
            <mark className="cloze-mark">{cloze.word}</mark>
            {cloze.after}
          </GlideText>
        ) : (
          <GlideText className="review-korean" on={revealed}>
            {card.korean}
          </GlideText>
        )}
        {revealed ? (
          <div className="review-answer">
            <CardImage card={card} size="prompt" className="is-answer" />
            {cloze && (
              <p className="review-word" lang="ko">
                {card.korean}
              </p>
            )}
            {shownPronunciation(card) || card.romanization ? (
              <p className="review-pron">
                {shownPronunciation(card) && (
                  <span lang="ko">[{shownPronunciation(card)}]</span>
                )}
                {card.romanization && <span className="muted">{card.romanization}</span>}
              </p>
            ) : null}
            <p className="review-meaning">{card.meaning}</p>
            <RegisterBadge card={card} />
            <PhraseParts card={card} />
            {card.examples.length > 0 && (
              <ul className="review-examples">
                {card.examples.map((example, i) => (
                  <Example key={i} ko={example.ko} ru={example.ru} />
                ))}
              </ul>
            )}
            <WordFamily card={card} families={families} />
            <CardNotes card={card} />
          </div>
        ) : (
          <p className="review-hint muted">
            {listening ? "Listen and recall the translation" : cloze ? "Recall the translation of the highlighted word" : "Recall the translation"}
          </p>
        )}
        {canSpeak() && (!listening || revealed) && (
          <button
            type="button"
            className="icon-button speak-button"
            aria-label="Listen"
            onClick={(e) => {
              e.stopPropagation();
              speak(heard(item));
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <SpeakerIcon />
          </button>
        )}
      </SwipeCard>

      <footer className="review-actions">
        {revealed ? (
          <div className="ratings is-in">
            {RATINGS.map((r) => (
              <button key={r.name} type="button" className={`rating rating-${r.name}`} onClick={() => onRate(r.name)}>
                {r.label}
              </button>
            ))}
          </div>
        ) : (
          <>
            <button type="button" className="button primary" onClick={onReveal}>
              Show answer
            </button>
            {listening && onCantListen && (
              <button type="button" className="chip-button dont-know" onClick={onCantListen}>
                Can't listen now
              </button>
            )}
          </>
        )}
        <p className="review-tip muted small">
          {revealed ? "Swipe right: Good, left: Again" : canGoBack && "Swipe right: bring back the previous one"}
        </p>
      </footer>
    </>
  );
}
