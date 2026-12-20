import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import type { Leech, ReviewMode } from "./types";

// Every task's card asks for the hard cards, and so does the session around it: one answer serves
// them all for a while. Cards turn hard over days, so a few minutes late is no harm.
const FRESH_MS = 5 * 60_000;
let asked: { at: number; items: Promise<readonly Leech[]> } | undefined;

function leeches(): Promise<readonly Leech[]> {
  if (!asked || Date.now() - asked.at > FRESH_MS) {
    const items = api.leeches().then(({ items }) => items);
    asked = { at: Date.now(), items };
    // A failure is asked again next time.
    items.catch(() => {
      if (asked?.items === items) asked = undefined;
    });
  }
  return asked.items;
}

/** Ids of the hard cards in a mode, to mark them during a review. Best effort: no mark if it fails. */
export function useLeechIds(mode: ReviewMode): ReadonlySet<number> {
  const [items, setItems] = useState<readonly Leech[]>([]);
  useEffect(() => {
    let live = true;
    leeches().then(
      (got) => live && setItems(got),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  return useMemo(() => new Set(items.filter((l) => l.forgotten[mode]).map((l) => l.card.id)), [items, mode]);
}
