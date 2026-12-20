import { useEffect } from "react";
import { navigate } from "../lib/router";

/** Escape leaves a queue for Today, unless typing in a field. */
export function useEscapeHome() {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      navigate("today");
    }
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
}
