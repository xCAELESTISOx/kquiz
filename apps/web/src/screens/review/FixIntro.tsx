import type { CSSProperties } from "react";
import type { QueueItem } from "../../lib/types";

/**
 * Between the stretch and its summary: the tasks missed are gone over again, and this says so
 * first, with the words they were on.
 */
export function FixIntro({ mistakes, onStart }: { mistakes: readonly QueueItem[]; onStart: () => void }) {
  const n = mistakes.length;
  const words = [...new Map(mistakes.map((m) => [m.card.id, m.card])).values()];
  return (
    <div className="review-stage">
      <div className="finished fix-intro">
        <p className="fix-intro-mark" aria-hidden="true">
          <span lang="ko">다시</span>
        </p>
        <h1 className="fix-intro-title">Now let's fix the mistakes</h1>
        <p className="finished-text muted">
          {n === 1 ? "One task had a mistake." : `${n} tasks had mistakes.`} Let's go over {n === 1 ? "it" : "them"} again until
          everything is right. This doesn't change the schedule: the mistake already counts.
        </p>
        <ul className="fix-intro-words" aria-label="Words with mistakes">
          {words.map((w, i) => (
            <li key={w.id} lang="ko" style={{ "--i": i } as CSSProperties}>
              {w.korean}
            </li>
          ))}
        </ul>
        <button type="button" className="button primary" onClick={onStart} autoFocus>
          Fix mistakes
        </button>
      </div>
    </div>
  );
}
