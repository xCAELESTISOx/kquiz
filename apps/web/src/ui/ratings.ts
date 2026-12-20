import type { RatingName } from "../lib/types";

/** The four grades of a review, with their keys. */
export const RATINGS: { name: RatingName; label: string; key: string }[] = [
  { name: "again", label: "Again", key: "1" },
  { name: "hard", label: "Hard", key: "2" },
  { name: "good", label: "Good", key: "3" },
  { name: "easy", label: "Easy", key: "4" },
];
