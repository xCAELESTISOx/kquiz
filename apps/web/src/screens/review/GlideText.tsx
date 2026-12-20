import { useRef, type ReactNode } from "react";
import { useGlide } from "../../ui/motion";

/** The Hangul glides up to make room for the answer instead of jumping. */
export function GlideText({ className, on, children }: { className: string; on: boolean; children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useGlide(ref, on);
  return (
    <p ref={ref} className={className} lang="ko">
      {children}
    </p>
  );
}
