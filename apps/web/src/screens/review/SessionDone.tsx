import { wordsWord } from "../../lib/plural";
import type { Learnt } from "../../lib/sessionMachine";
import type { LongPress } from "../../ui/SessionId";


/** The end of a session's stretch: where its words got to, in words, and "Another round" for another. */
export function SessionDone({
  met,
  climbed,
  learned,
  reviewed,
  practiced,
  empty,
  held = 0,
  back,
  onMore,
  press,
}: Record<Learnt, ReadonlySet<number>> & {
  empty: boolean;
  /** New words that wait for the next session, as this one may meet no more. */
  held?: number;
  /** Where the session was opened from (a card, the cards list), when not Today. */
  back?: { href: string; label: string };
  onMore: () => void;
  press: LongPress;
}) {
  // A word checked and learned climbed its ladder in an earlier session; one that climbed now waits.
  const waiting = [...climbed].filter((id) => !learned.has(id)).length;
  const learning = [...met].filter((id) => !climbed.has(id) && !learned.has(id)).length;
  const rows = (
    [
      ["learned", learned.size, "learned", one(learned.size, "passed the check and is now in reviews", "passed the check and are now in reviews")],
      [
        "climbed",
        waiting,
        "almost learned",
        one(
          waiting,
          "went through every step. I'll ask again in 3 hours, and then it's learned",
          "went through every step. I'll ask again in 3 hours, and then they're learned",
        ),
      ],
      ["learning", learning, "in progress", "the next round picks up from the same step"],
      ["reviewed", reviewed.size, "reviewed", "already learned, now fresh again"],
      ["practiced", practiced.size, "practiced", "extra practice, the schedule stays as it was"],
    ] as const
  ).filter(([, n]) => n > 0);
  return (
    <div className="review-stage">
      <div className="finished session-done">
        <p {...press} className="finished-mark press-hold" lang="ko">
          {empty ? "다 했어요" : "잘했어요!"}
        </p>
        {rows.length > 0 && (
          <ul className="session-rows">
            {rows.map(([kind, n, what, why]) => (
              <li key={kind} data-kind={kind}>
                <span className="session-rows-n">{n}</span>
                <span>
                  <b>
                    {wordsWord(n)} {what}
                  </b>
                  <span className="muted">{why}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="finished-text muted">
          {empty
            ? back
              ? "Nothing more to learn or practise in these words right now."
              : "Nothing more to learn or review right now. You can add new words any time."
            : "You can stop here or do another round."}
          {held > 0 &&
            ` ${held === 1 ? "One new word waits" : `${held} new words wait`} for the next session: at most two new words in two sessions in a row.`}
        </p>
        <div className="session-done-actions">
          {!empty && (
            <button type="button" className="button primary" onClick={onMore}>
              Another round
            </button>
          )}
          <a className={`button${empty ? " primary" : ""}`} href={back?.href ?? "#/"}>
            {back?.label ?? "Home"}
          </a>
        </div>
      </div>
    </div>
  );
}

/** Singular for one word, plural otherwise. */
function one(n: number, singular: string, plural: string): string {
  return n === 1 ? singular : plural;
}
