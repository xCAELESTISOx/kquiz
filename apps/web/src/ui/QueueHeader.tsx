import type { ReactNode } from "react";
import { CloseIcon } from "./icons";
import type { LongPress } from "./SessionId";

/**
 * The bar over a queue: the way out, the progress through it and a count. `press` makes the bar
 * hold the session's id for Claude (SessionId.tsx): taller than the bar, so a thumb finds it.
 */
export function QueueHeader({
  closeLabel,
  closeHref = "#/",
  progress,
  count,
  now,
  max,
  fixing,
  press,
  badge,
  children,
}: {
  closeLabel: string;
  /** Where the way out goes: Today, unless the queue was opened elsewhere. */
  closeHref?: string;
  /** 0 to 1. */
  progress: number;
  count: ReactNode;
  now: number;
  max: number;
  /** Going over the mistakes: the bar takes their colour. */
  fixing?: boolean;
  press?: LongPress;
  /** Under the bar, such as "Extra practice". */
  badge?: ReactNode;
  /** After the count, such as the button that brings the last card back. */
  children?: ReactNode;
}) {
  const bar = (
    <div className={`progress${fixing ? " is-fix" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={now}>
      <div className="progress-fill" style={{ transform: `scaleX(${progress})` }} />
    </div>
  );
  return (
    <header className="review-top">
      <a className="icon-button" href={closeHref} aria-label={closeLabel}>
        <CloseIcon />
      </a>
      {press ? (
        <div {...press} className="progress-hold">
          {bar}
          {badge}
        </div>
      ) : (
        bar
      )}
      <span className="review-count">{count}</span>
      {children}
    </header>
  );
}
