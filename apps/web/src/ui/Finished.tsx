import type { ReactNode } from "react";
import type { LongPress } from "./SessionId";

/** The end of a run through a queue: what was done, and the way home. `press` copies the session's id. */
export function Finished({ children, press }: { children: ReactNode; press?: LongPress }) {
  return (
    <div className="review-stage">
      <div className="finished">
        <p {...press} className={`finished-mark${press ? " press-hold" : ""}`} lang="ko">
          잘했어요!
        </p>
        <p className="finished-text">{children}</p>
        <a className="button primary" href="#/">
          Home
        </a>
      </div>
    </div>
  );
}
