import type { CardSource } from "../cardStore.js";
import type { CardKind, CardPatch, NewCard, Root } from "../cards.js";

export type { CardPatch, CardSource };

/** A word linked to a card as easy to mix up with it (apps/api/src/similar.ts). */
export interface SimilarLink {
  id: string;
  korean: string;
  meaning: string;
  note?: string;
}

/** Link (or unlink) two cards, each named by its Korean text. */
export interface SimilarPair {
  korean: string;
  other: string;
  note?: string;
  remove?: boolean;
}

export interface SimilarResult {
  linked: { korean: string; other: string }[];
  unlinked: { korean: string; other: string }[];
  rejected: { korean: string; other: string; reason: string }[];
}

export interface StoredCard extends NewCard {
  id: string;
  /** Left out when the card has none. */
  similar?: SimilarLink[];
  speakable: boolean;
  /** Waiting to be learned, not yet in reviews. */
  queued: boolean;
  /** Where its picture comes from; left out when it has none. hasText: the Korean is written on it. */
  picture?: { from: "own" | "library"; hasText: boolean };
  source: CardSource;
  createdAt: string;
  updatedAt: string;
}

export interface CardQuery {
  /** Matches korean, meaning, pronunciation or romanization, case-insensitive. */
  text?: string;
  tag?: string;
  /** A hanja: cards that have this root. */
  root?: string;
  /** Only cards whose roots were never filled in. */
  withoutRoots?: boolean;
  /** Only words, or only phrases. */
  kind?: CardKind;
  limit: number;
}

export interface Stats {
  cards: number;
  dueMeaning: number;
  dueSpeech: number;
  /** Cards to recognise by ear; only those whose recording is made. */
  dueListening: number;
  /** Cards from Claude still waiting to enter reviews, and how many enter per day. */
  queued: number;
  streakDays: number;
  /** Reviews coming due in the next 7 days (UTC), per mode, new cards left out. */
  dueNext7Days?: Record<string, number>;
  /** Share of reviews in the last 30 days not rated "again", per mode; null without data. */
  retention30d?: Record<string, number | null>;
}

/** A card forgotten again and again since its last edit (apps/api/src/leeches.ts). */
export interface HardCard {
  card: StoredCard;
  /** Days it was forgotten since the last edit, per review mode at the threshold. */
  forgotten: { meaning?: number; speech?: number; listening?: number };
  lastForgottenAt: string;
}

export interface WeakSound {
  phone: string;
  attempts: number;
  errors: number;
  errorRate: number;
}

/**
 * What the MCP tools need from card storage. storage/mcp.ts implements it on SQLite;
 * MemoryCardStore (testing.ts) stands in for tests.
 */
export interface CardStore {
  /** Cards whose normalized korean is already stored, keyed by that normalized text. */
  findByKorean(korean: string[]): Promise<Map<string, StoredCard>>;
  /** Inserts validated, deduplicated cards and creates their review states. */
  insert(cards: NewCard[], source: CardSource): Promise<StoredCard[]>;
  find(query: CardQuery): Promise<StoredCard[]>;
  get(id: string): Promise<StoredCard | null>;
  update(id: string, patch: CardPatch): Promise<StoredCard | null>;
  /** Sets roots only; unlike update it is not an edit, so a hard card stays on the hard list. */
  setRoots(items: { id: string; roots: Root[] }[]): Promise<{ saved: string[]; notFound: string[] }>;
  /** Links or unlinks pairs of the user's cards as similar words; not an edit of either card. */
  linkSimilar(pairs: SimilarPair[]): Promise<SimilarResult>;
  /**
   * Marks new words the user already knows as learned: they skip "Learn" and enter reviews due the
   * next midnight, counted as learned. Cards already in reviews come back as `already`.
   */
  markLearned(ids: string[], now: Date): Promise<{ learned: string[]; already: string[]; notFound: string[] }>;
  stats(now: Date): Promise<Stats>;
  weakSounds(limit: number): Promise<WeakSound[]>;
  hardCards(limit: number): Promise<HardCard[]>;
}

/** A word's picture, as set_picture changes it. */
export interface PictureChange {
  /** An https address of a picture to download and use. */
  url?: string;
  /** The picture itself. */
  data?: Buffer;
  /** Back to the picture library's one for the word (or none if the library has none). */
  library?: boolean;
  /** No picture at all for this word, not even the library's. */
  remove?: boolean;
  /** Whether the Korean word is written on the picture. */
  hasText?: boolean;
}

/** Grammar constructions (apps/api/src/grammar.ts). Inputs are checked there, not by the tool. */
export interface GrammarStore {
  add(inputs: unknown[]): Promise<{ created: { id: number; pattern: string; sentences: string[] }[]; duplicates: { id: number; pattern: string }[]; rejected: { pattern: string; reason: string }[] }>;
  find(query: { text?: string; tag?: string; limit: number }): Promise<unknown[]>;
  update(id: number, patch: unknown): Promise<{ ok: true; sentences?: string[] } | { ok: false; reason: string }>;
  linkSimilar(pairs: { pattern: string; other: string; note?: string; remove?: boolean }[]): Promise<unknown>;
}

export interface PictureStore {
  /** The card's picture afterwards, or an error message for the user. */
  set(id: string, change: PictureChange): Promise<{ ok: true; picture: StoredCard["picture"] | null } | { ok: false; error: string }>;
}

/** Someone the owner invited, as the owner sees them. */
export interface Member {
  id: string;
  name: string;
  cards: number;
}

export interface ShareResult {
  member: string;
  created: { korean: string; meaning: string }[];
  /** Words the member already has; left as they are. */
  duplicates: string[];
  /** Ids that are not the owner's cards. */
  notFound: string[];
  /** Similar-word links between the shared cards, copied too. */
  similar?: SimilarResult;
}

/**
 * The owner's sharing: copies of their cards go to a member as fresh new words (no schedule,
 * no history), so the owner can start a friend's deck. Only the owner's connector gets it.
 */
export interface SharingStore {
  members(): Promise<Member[]>;
  /** null when there is no such active member. */
  share(memberId: string, cardIds: string[]): Promise<ShareResult | null>;
}


export interface DrillWord {
  korean: string;
  meaning?: string;
}

export interface NewDrill {
  contrast: string;
  words: DrillWord[];
}

export interface StoredDrill extends NewDrill {
  id: number;
  correct: number;
  wrong: number;
}

/** Listening drills on similar sounds (apps/api/src/practice.ts). Claude can add and list them, not delete. */
export interface DrillStore {
  add(drills: NewDrill[]): Promise<{ created: { id: number; contrast: string; words: string[] }[]; duplicates: { contrast: string; words: string[]; existingId: number }[] }>;
  list(): Promise<StoredDrill[]>;
}


/** Logs of the user's learning sessions, kept by the app (apps/api/src/sessionLogs.ts). */
export interface SessionLogStore {
  get(id: string): Promise<Record<string, unknown> | undefined>;
  /** The newest first; `back` skips that many of the most recent. */
  recent(back: number): Promise<Record<string, unknown> | undefined>;
  list(limit: number): Promise<{ id: string; startedAt: string; screen: string; tasks: number; mistakes: number }[]>;
}
