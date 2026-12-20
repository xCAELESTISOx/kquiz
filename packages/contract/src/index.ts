// What apps/web and apps/api must agree on. A rule written in both places drifts apart, so it lives
// here once and both sides import it.

/** New words a session may meet, and two sessions running together (newCards.ts metLastSession). */
export const NEW_PER_SESSION = 2;

/** Grammar constructions on the ladder at once. */
export const ACTIVE_POINTS = 2;
/** Ladder steps of a construction to use (understand, choose, build, type) and to only recognize (understand, choose). */
export const LADDER_USE = 4;
export const LADDER_RECOGNIZE = 2;

/** What a task trains, as the stats count it (taskStats.ts, Stats → Skills). */
export const SKILLS = ["recall", "choose", "build", "write", "dictation", "speak", "listen"] as const;
export type Skill = (typeof SKILLS)[number];
