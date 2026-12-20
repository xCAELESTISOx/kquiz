import type { GrammarPoint } from "./grammar";
import { MockApi } from "./mock";
import { wasHiddenSince, whenVisible } from "./resume";
import type { PackEntry } from "./picturePack";
import type {
  PictureImportResult,
  LearningAnswer,
  LearningItem,
  SkipAnswer,
  AccessInfo,
  AddCardResult,
  AddCardsResult,
  AuthStatus,
  Card,
  CardFilter,
  CardList,
  CardPatch,
  CardSummary,
  ChoiceOption,
  Family,
  FsrsStatus,
  GroupFilter,
  InviteStatus,
  Leech,
  NewCard,
  PhraseTiles,
  QueueItem,
  QueueMode,
  ReviewInput,
  ReviewMode,
  ReviewResult,
  ScoreResult,
  Settings,
  Stats,
  StatsOverview,
  WordScore,
  WordSkills,
  UpdateCardResult,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The API's `error` code, e.g. "busy" from /score. */
    readonly code?: string,
  ) {
    super(message);
  }
}

// In dev, when apps/api isn't running (or lacks an endpoint), calls fall back to a localStorage mock.
// Production builds never mock.
let mock: MockApi | undefined;
function getMock(): MockApi | undefined {
  if (!import.meta.env.DEV) return undefined;
  if (!mock) {
    mock = new MockApi(localStorage);
    console.info("[kquiz] api unavailable, using the local mock");
  }
  return mock;
}

// The session cookie is httpOnly; the CSRF token comes in JSON from /auth/status and the login responses.
let csrfToken: string | undefined;

/** Called right after a sign-in: nothing remembered from before may belong to this person. */
export function setCsrfToken(token: string | undefined) {
  csrfToken = token;
  lastAnswers.clear();
  forgetToday();
}

/** Drops every remembered answer, so screens load cards afresh (after pictures changed, say). */
export function forgetRemembered() {
  lastAnswers.clear();
  forgetToday();
}

export function loginUrl(returnTo = location.pathname + location.search + location.hash): string {
  return `/login?return_to=${encodeURIComponent(returnTo)}`;
}

interface RequestOptions<T> {
  /** JSON, or raw bytes sent with `contentType`. */
  body?: unknown;
  contentType?: string;
  /** Mock implementation for dev without a running api. */
  fallback?: (m: MockApi) => T;
  /** Statuses returned to the caller as data instead of thrown. */
  accept?: number[];
  /**
   * A change that may be sent again if iOS cut it off while the app was in the background. GETs
   * always are; a change only when sending it twice does no harm worth an error on screen.
   */
  resend?: boolean;
  /** Keep this GET's answer for `remembered`, so the screen can be drawn at once next time. */
  remember?: boolean;
}

/** The connection, not the server: offline, or cut off by iOS while the app was in the background. */
export const NO_CONNECTION = "Can't reach the server. Try again";

export function isConnectionError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0;
}

export async function request<T>(method: string, path: string, opts: RequestOptions<T> = {}): Promise<T> {
  const data = await send(method, path, opts);
  if (method === "GET" && opts.remember) rememberAnswer(path, data);
  return data;
}

// iOS needs a moment after the app is back before the network is up again.
const RESEND_DELAY_MS = 400;

async function send<T>(method: string, path: string, opts: RequestOptions<T> & { resent?: boolean }, retried = false): Promise<T> {
  const { body, fallback } = opts;
  // Any change (a rating, new cards) can change the queue.
  if (method !== "GET") recentQueues.clear();
  if (method !== "GET" && !csrfToken && !path.startsWith("/auth/")) {
    try {
      await authStatus();
    } catch {
      // The request below reports the real problem.
    }
  }
  let res: Response;
  const startedAt = Date.now();
  try {
    const headers: Record<string, string> = {};
    const raw = body instanceof Uint8Array;
    if (body !== undefined) headers["content-type"] = opts.contentType ?? "application/json";
    if (method !== "GET" && csrfToken) headers["x-csrf-token"] = csrfToken;
    res = await fetch(`/api${path}`, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : raw ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body),
    });
  } catch (error) {
    const m = fallback && getMock();
    if (m) return fallback(m);
    // Cut off while the app was away (iOS does that to every open request): once it is back, again.
    if ((method === "GET" || opts.resend) && wasHiddenSince(startedAt) && !opts.resent) {
      await whenVisible();
      await new Promise((resolve) => setTimeout(resolve, RESEND_DELAY_MS));
      return send(method, path, { ...opts, resent: true }, retried);
    }
    console.warn("[kquiz] request failed", method, path, error);
    throw new ApiError(0, NO_CONNECTION);
  }
  if (res.status === 404 || res.status === 502 || res.status === 504) {
    const m = fallback && getMock();
    if (m) return fallback(m);
  }
  if (res.status === 401 && !path.startsWith("/auth/")) {
    // Whoever signs in next may be someone else.
    lastAnswers.clear();
    forgetToday();
    location.assign(loginUrl());
    throw new ApiError(401, "Please sign in");
  }
  if (res.status === 403 && !retried && method !== "GET") {
    // The token may be stale after the session was renewed; fetch a fresh one once.
    csrfToken = undefined;
    return send(method, path, opts, true);
  }
  if (!res.ok && !opts.accept?.includes(res.status)) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status === 429) throw new ApiError(429, "Too many requests, try again in a minute", data.error);
    throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`, data.error);
  }
  return (await res.json()) as T;
}

// The last answer to each GET marked `remember`, so a screen opened again shows it at once and
// refreshes behind it. Only what `remembered` reads is kept: everything else (options, skills,
// session queues) would only pile up over a long session. Memory only: signing in reloads the
// page, so one person's answers never reach another.
const lastAnswers = new Map<string, unknown>();
// Card lists differ by search and filter; only the latest few are worth keeping.
const REMEMBERED_LISTS = 12;

function rememberAnswer(path: string, data: unknown) {
  lastAnswers.delete(path);
  lastAnswers.set(path, data);
  if (!path.startsWith("/cards?")) return;
  const lists = [...lastAnswers.keys()].filter((key) => key.startsWith("/cards?"));
  for (const old of lists.slice(0, Math.max(0, lists.length - REMEMBERED_LISTS))) lastAnswers.delete(old);
}

function lastAnswer<T>(path: string): T | undefined {
  return lastAnswers.get(path) as T | undefined;
}

type CardsQuery = { q?: string; tag?: string; root?: string; status?: CardFilter; kind?: "phrase"; before?: number; limit?: number };

function cardsPath(query: CardsQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") params.set(key, String(value));
  return `/cards?${params}`;
}

// Days are counted in the owner's time zone on the server, the same for every screen.
const statsOverviewPath = () => "/stats";

/** Keeps the remembered card lists in step with a change made here; `null` means the card is gone. */
function rememberCard(id: number, card: Card | null) {
  for (const [path, answer] of lastAnswers) {
    if (path === `/cards/${id}`) {
      if (card) lastAnswers.set(path, { card });
      else lastAnswers.delete(path);
    }
    if (!path.startsWith("/cards?")) continue;
    const list = answer as CardList;
    if (!list.cards.some((c) => c.id === id)) continue;
    const stays = card && !(path.includes("status=queued") && !card.queued);
    lastAnswers.set(path, {
      ...list,
      cards: stays ? list.cards.map((c) => (c.id === id ? card : c)) : list.cards.filter((c) => c.id !== id),
    });
  }
}

/** What the server said last time, for drawing a screen before its fresh answer arrives. */
export const remembered = {
  cards: (query: CardsQuery) => lastAnswer<CardList>(cardsPath(query)),
  cardSummary: () => lastAnswer<CardSummary>("/cards/summary"),
  /** A card from its own screen or from any list it was seen in. */
  card(id: number): Card | undefined {
    const own = lastAnswer<{ card: Card }>(`/cards/${id}`);
    if (own) return own.card;
    for (const [path, answer] of lastAnswers)
      if (path.startsWith("/cards?")) {
        const found = (answer as CardList).cards.find((c) => c.id === id);
        if (found) return found;
      }
    return undefined;
  },
  settings: () => lastAnswer<Settings>("/settings"),
  stats: () => lastAnswer<Stats>("/reviews/stats"),
  statsOverview: () => lastAnswer<StatsOverview>(statsOverviewPath()),
  leeches: () => lastAnswer<{ items: Leech[] }>("/reviews/leeches"),
  fsrs: () => lastAnswer<FsrsStatus>("/reviews/fsrs"),
  authStatus: () => lastAnswer<AuthStatus>("/auth/status"),
};

export async function authStatus(): Promise<AuthStatus> {
  const status = await request<AuthStatus>("GET", "/auth/status", {
    remember: true,
    fallback: () => ({ authenticated: true, setupRequired: false, csrfToken: "mock" }),
  });
  csrfToken = status.csrfToken;
  return status;
}

export const auth = {
  status: authStatus,
  loginOptions: () => request<Record<string, unknown>>("POST", "/auth/login/options", { body: {} }),
  loginVerify: (response: unknown) =>
    request<{ ok: boolean; csrfToken?: string }>("POST", "/auth/login/verify", { body: { response } }),
  /** The owner's first passkey takes the setup code, a new person an invite code and their name. */
  registerOptions: (who: RegisterAs) => request<Record<string, unknown>>("POST", "/auth/register/options", { body: who }),
  registerVerify: (who: RegisterAs, response: unknown) =>
    request<{ ok: boolean; csrfToken?: string }>("POST", "/auth/register/verify", {
      body: { ...who, response, name: navigator.platform || "Device" },
    }),
  invite: (code: string) =>
    request<{ status: InviteStatus }>("GET", `/auth/invite?code=${encodeURIComponent(code)}`, { fallback: () => ({ status: "ok" }) }),
};

type RegisterAs = { setupCode: string } | { invite: string; userName: string };

/** The owner's access screen (apps/api routes/users.ts). */
export const access = {
  get: () => request<AccessInfo>("GET", "/users"),
  invite: () => request<{ url: string; expiresAt: string }>("POST", "/users/invites", { body: {} }),
  cancelInvites: () => request<{ cancelled: number }>("DELETE", "/users/invites"),
  disable: (id: number) => request<{ ok: true }>("POST", `/users/${id}/disable`, { body: {} }),
  enable: (id: number) => request<{ ok: true }>("POST", `/users/${id}/enable`, { body: {} }),
  remove: (id: number) => request<{ ok: true }>("DELETE", `/users/${id}`),
};

/** The picture library (apps/api routes/pictures.ts): the owner fills it from a picture pack. */
export const pictureLibrary = {
  get: () => request<{ total: number }>("GET", "/pictures/library"),
  add: (entries: PackEntry[]) => request<PictureImportResult>("POST", "/pictures/library", { body: { entries } }),
};

const QUEUE_TTL = 60_000;
const recentQueues = new Map<string, { at: number; promise: Promise<{ items: QueueItem[] }> }>();

// Families change only when cards are added or edited, rarely mid-session; a reload refreshes them.
const families = new Map<string, Promise<Family[]>>();
const FAMILIES_KEPT = 100;

/** The server takes at most this many card ids in one request (apps/api routes/reviews.ts). */
export const MAX_IDS = 200;

/** Asks for `ids` in parts the server accepts and puts the answers into one record. */
export async function inBatches<T>(ids: number[], ask: (part: number[]) => Promise<Record<number, T>>): Promise<Record<number, T>> {
  const unique = [...new Set(ids)];
  if (unique.length <= MAX_IDS) return ask(unique);
  const parts: number[][] = [];
  for (let i = 0; i < unique.length; i += MAX_IDS) parts.push(unique.slice(i, i + MAX_IDS));
  return Object.assign({}, ...(await Promise.all(parts.map(ask))));
}

export interface GrammarAnswerInput {
  id: string;
  pointId: number;
  sentenceId?: number;
  task: "understand" | "choose" | "build" | "type";
  phase: "learn" | "check" | "review" | "fix" | "extra";
  outcome: "right" | "soft" | "wrong";
  cls?: string;
  answeredAt: string;
  elapsedMs?: number;
}

export interface GrammarStats {
  total: number;
  learned: number;
  learning: number;
  checking: number;
  pool: number;
  dueNow: number;
  tasks: { task: string; answers: number; right: number }[];
  classes: { cls: string; answers: number; right: number }[];
  missed: { id: number; pattern: string; meaning: string; wrong: number; answers: number }[];
  learnedDays: { day: string; learned: number }[];
}

export const grammarApi = {
  list: () => request<{ points: GrammarPoint[] }>("GET", "/grammar", { fallback: (m) => m.grammar.list() }),
  stats: () => request<GrammarStats>("GET", "/grammar/stats", { fallback: (m) => m.grammar.stats() }),
  startLearning: (id: number) =>
    request<{ point: GrammarPoint }>("POST", `/grammar/${id}/learning`, { body: {}, accept: [409], resend: true, fallback: (m) => m.grammar.start(id) }),
  answer: (answers: GrammarAnswerInput[]) =>
    request<{ applied: number; points: GrammarPoint[] }>("POST", "/grammar/answers", { body: { answers }, resend: true, fallback: (m) => m.grammar.answer(answers) }),
};

export const api = {
  async addCard(card: NewCard): Promise<AddCardResult> {
    const res = await request<{ card: Card } | { error: "duplicate"; existingId: number }>("POST", "/cards", {
      body: card,
      accept: [409],
      fallback: (m) => {
        const r = m.addCard(card);
        return r.status === "created" ? { card: r.card } : { error: "duplicate" as const, existingId: r.existingId };
      },
    });
    return "card" in res ? { status: "created", card: res.card } : { status: "duplicate", existingId: res.existingId };
  },

  addCards: (cards: NewCard[]) =>
    request<AddCardsResult>("POST", "/cards/bulk", { body: { cards }, fallback: (m) => m.addCards(cards) }),

  cards: (query: CardsQuery = {}) => request<CardList>("GET", cardsPath(query), { remember: true, fallback: (m) => m.cards(query) }),

  cardSummary: () => request<CardSummary>("GET", "/cards/summary", { remember: true, fallback: (m) => m.cardSummary() }),

  /** The card's roots with the other cards that share each; cached per card version. */
  family(card: Card): Promise<Family[]> {
    const key = `${card.id}:${card.updatedAt}:${JSON.stringify(card.roots)}`;
    let promise = families.get(key);
    if (!promise) {
      promise = request<{ families: Family[] }>("GET", `/cards/${card.id}/family`, { fallback: (m) => ({ families: m.family(card.id) }) }).then(
        (res) => res.families,
      );
      families.set(key, promise);
      if (families.size > FAMILIES_KEPT) families.delete(families.keys().next().value!);
      promise.catch(() => families.delete(key));
    }
    return promise;
  },

  card: (id: number) => request<{ card: Card }>("GET", `/cards/${id}`, { remember: true, fallback: (m) => ({ card: m.linkedCard(id) }) }),

  async updateCard(id: number, patch: CardPatch): Promise<UpdateCardResult> {
    const res = await request<{ card: Card } | { error: "duplicate"; existingId: number }>("PATCH", `/cards/${id}`, {
      body: patch,
      accept: [409],
      fallback: (m) => ({ card: m.updateCard(id, patch) }),
    });
    if (!("card" in res)) return { status: "duplicate", existingId: res.existingId };
    rememberCard(id, res.card);
    return { status: "saved", card: res.card };
  },

  /** Links two cards as similar words, or changes the note on how they differ; returns the card. */
  async linkSimilar(id: number, otherId: number, note?: string) {
    const res = await request<{ card: Card }>("PUT", `/cards/${id}/similar/${otherId}`, {
      body: note === undefined ? {} : { note },
      fallback: (m) => ({ card: m.linkSimilar(id, otherId, note) }),
    });
    rememberCard(id, res.card);
    return res.card;
  },

  async unlinkSimilar(id: number, otherId: number) {
    const res = await request<{ card: Card }>("DELETE", `/cards/${id}/similar/${otherId}`, { fallback: (m) => ({ card: m.unlinkSimilar(id, otherId) }) });
    rememberCard(id, res.card);
    return res.card;
  },

  async deleteCard(id: number) {
    const res = await request<{ ok: true }>("DELETE", `/cards/${id}`, { fallback: (m) => m.deleteCard(id) });
    rememberCard(id, null);
    return res;
  },

  /** Takes a queued card into reviews now, outside the daily allowance. */
  /** The new words for a session: due for their check, then being learned (filled up from the pool). */
  /** `session`: the asking session's log id; `newLeft` is how many words it may meet as new, after the session before it. */
  learning: (session?: string) =>
    request<{ items: LearningItem[]; pool: number; upcoming?: string[]; newLeft?: number }>(
      "GET",
      `/cards/learning${session ? `?session=${session}` : ""}`,
      { fallback: (m) => m.learning() },
    ),

  /** One answer for a word being learned: up its ladder, a step down, or into reviews. */
  answerLearning: (id: number, ok: boolean) =>
    // Sent again if cut off on the way out of the app: at worst the word moves one step twice.
    request<LearningAnswer>("POST", `/cards/${id}/learning`, { body: { ok }, resend: true, fallback: (m) => m.answerLearning(id, ok) }),

  /** "Not now" on a new word as it is met: it goes to the back of the pool, and the next one comes instead. */
  skipLearning: (id: number) =>
    request<SkipAnswer>("POST", `/cards/${id}/learning/skip`, { body: {}, fallback: (m) => m.skipLearning(id) }),

  /** Words just learned in a group (tomorrow, or later today the `missed` ones); returns those taken in. */
  learned: (cardIds: number[], missed: number[]) =>
    request<{ introduced: number[] }>("POST", "/cards/learned", { body: { cardIds, missed }, fallback: (m) => m.learned(cardIds, missed) }),

  /** "Mark as learned": a new word already known skips "Learn" and is reviewed from tomorrow. */
  async introduceCard(id: number) {
    const res = await request<{ card: Card }>("POST", `/cards/${id}/introduce`, { body: {}, fallback: (m) => ({ card: m.markLearned(id) }) });
    rememberCard(id, res.card);
    return res;
  },

  settings: () => request<Settings>("GET", "/settings", { remember: true, fallback: (m) => m.settings() }),

  updateSettings: (patch: Partial<Settings>) =>
    request<Settings>("PATCH", "/settings", { body: patch, fallback: (m) => m.updateSettings(patch) }),

  /** A JSON file with every card, its schedule and the review history; opened as a download. */
  exportUrl: "/api/export",

  /** `modes` narrows a mixed queue to some of the modes. */
  queue: (mode: QueueMode, limit = 50, modes?: ReviewMode[]) => {
    // The Today screen asks for the queue, and the review screen opened from it gets the same answer
    // instead of another round trip.
    const only = modes ? `&modes=${modes.join(",")}` : "";
    const key = `${mode}:${limit}${only}`;
    const hit = recentQueues.get(key);
    if (hit && performance.now() - hit.at < QUEUE_TTL) return hit.promise;
    const promise = request<{ items: QueueItem[] }>("GET", `/reviews/queue?mode=${mode}&limit=${limit}${only}`, {
      fallback: (m) => ({ items: m.queue(mode, limit, false, modes) }),
    });
    recentQueues.set(key, { at: performance.now(), promise });
    promise.catch(() => recentQueues.get(key)?.promise === promise && recentQueues.delete(key));
    return promise;
  },

  /**
   * Learned words, not due, to go on with when a "Learn" session runs short (apps/api extraPractice.ts):
   * the ones missed most, learned lately, or long unseen, each once in the mode it goes worse in.
   */
  extra: (limit = 15) =>
    request<{ items: QueueItem[] }>("GET", `/reviews/extra?limit=${limit}`, {
      fallback: (m) => ({ items: m.extra(limit) }),
    }),

  /** How well each word is known, by card id: these cards, or all of them. */
  wordScores: async (cardIds?: number[]) => {
    const ask = (part?: number[]) =>
      request<{ scores: Record<number, WordScore> }>("GET", `/reviews/word-scores${part ? `?cardIds=${part.join(",")}` : ""}`, {
        fallback: (m) => ({ scores: m.wordScores(part) }),
      }).then((res) => res.scores);
    return { scores: cardIds ? await inBatches(cardIds, ask) : await ask() };
  },
  /** How each word has gone in each kind of task (fresh answers weigh more), for asking it the way it goes worst. */
  wordSkills: async (cardIds: number[]) => ({
    skills: await inBatches(cardIds, (part) =>
      request<{ skills: Record<number, WordSkills> }>("GET", `/reviews/word-skills?cardIds=${part.join(",")}`, {
        fallback: () => ({ skills: {} }),
      }).then((res) => res.skills),
    ),
  }),
  /** Wrong options for the "pick the Korean word" screen, by card id. */
  choices: async (cardIds: number[]) => ({
    options: await inBatches(cardIds, (part) =>
      request<{ options: Record<number, ChoiceOption[]> }>("GET", `/reviews/choices?cardIds=${part.join(",")}`, {
        fallback: (m) => ({ options: m.choices(part) }),
      }).then((res) => res.options),
    ),
  }),

  /** Blocks to build each phrase among the cards from, with wrong ones mixed in, by card id. */
  blocks: async (cardIds: number[]) => ({
    tiles: await inBatches(cardIds, (part) =>
      request<{ tiles: Record<number, PhraseTiles> }>("GET", `/reviews/blocks?cardIds=${part.join(",")}`, {
        fallback: (m) => ({ tiles: m.blocks(part) }),
      }).then((res) => res.tiles),
    ),
  }),

  /** Every card of a group, due or not, in random order. Queued cards in it are taken into reviews. */
  group: (mode: QueueMode, filter: GroupFilter, modes?: ReviewMode[]) =>
    request<{ items: QueueItem[]; total: number }>("POST", "/reviews/group", {
      body: { mode, modes, ...filter },
      fallback: (m) => m.group(mode, filter, modes),
    }),

  review: (reviews: ReviewInput[]) =>
    request<{ results: ReviewResult[] }>("POST", "/reviews", { body: { reviews }, fallback: (m) => m.review(reviews) }),

  stats: () => request<Stats>("GET", "/reviews/stats", { remember: true, fallback: (m) => m.stats() }),

  /** The statistics screen, with days in the phone's time zone. */
  statsOverview: () =>
    request<StatsOverview>("GET", statsOverviewPath(), { remember: true, fallback: (m) => m.statsOverview() }),

  leeches: () => request<{ items: Leech[] }>("GET", "/reviews/leeches", { remember: true, fallback: () => ({ items: [] }) }),

  fsrs: () => request<FsrsStatus>("GET", "/reviews/fsrs", { remember: true, fallback: (m) => m.fsrs() }),

  setRetention: (mode: ReviewMode, desiredRetention: number) =>
    request<FsrsStatus>("PUT", "/reviews/fsrs", {
      body: { mode, desiredRetention },
      fallback: (m) => m.setRetention(mode, desiredRetention),
    }),

  /**
   * Scores a recording against the card. It is not a review: the rating is sent separately. A practice
   * take (learning one word) is not kept, so it stays out of the pronunciation stats.
   */
  score: (cardId: number, wav: Uint8Array<ArrayBuffer>, practice = false) =>
    request<ScoreResult>("POST", `/score?cardId=${cardId}${practice ? "&practice=1" : ""}`, {
      body: wav,
      contentType: "audio/wav",
      fallback: (m) => m.score(cardId),
    }),
};

// The Today screen's last numbers, shown at once on the next launch while fresh ones load.
const TODAY_KEY = "kquiz.today.v1";

export interface TodaySnapshot {
  stats: Stats;
  preview: QueueItem[];
}

export function lastToday(): TodaySnapshot | undefined {
  try {
    return (JSON.parse(localStorage.getItem(TODAY_KEY) ?? "null") as TodaySnapshot | null) ?? undefined;
  } catch {
    return undefined;
  }
}

export function rememberToday(snapshot: TodaySnapshot) {
  try {
    localStorage.setItem(TODAY_KEY, JSON.stringify(snapshot));
  } catch {
    // Only a speed-up.
  }
}

/** After a rating the saved numbers are wrong, so Today waits for the server instead. */
function forgetToday() {
  try {
    localStorage.removeItem(TODAY_KEY);
  } catch {
    // Nothing saved, nothing to forget.
  }
}

// Every review goes through this local queue and is sent in batches, so ratings made offline
// or while the server is down are not lost. Each has its own UUID, so a resend is harmless.
const PENDING_KEY = "kquiz.pendingReviews.v1";
const BATCH = 200;

function readPending(): ReviewInput[] {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY) ?? "[]") as ReviewInput[];
  } catch {
    return [];
  }
}

function writePending(items: ReviewInput[]) {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(items));
  } catch {
    // Storage full or blocked: the review is lost, nothing else to do.
  }
}

export function pendingReviewCount(): number {
  return readPending().length;
}

// Ratings of extra practice (QueueItem.extra), by card and mode: each screen sends its own rating,
// and this marks it as extra on its way, once, so the server leaves the schedule alone.
const extraTasks = new Set<string>();

/** These items of a session are extra practice; their ratings go out marked so (submitReview). */
export function markExtra(items: readonly { card: { id: number }; mode: ReviewMode; extra?: true }[]): void {
  for (const item of items) if (item.extra) extraTasks.add(`${item.card.id}:${item.mode}`);
}

export async function submitReview(input: ReviewInput): Promise<void> {
  forgetToday();
  const key = `${input.cardId}:${input.mode}`;
  if (!input.extra && extraTasks.delete(key)) input = { ...input, extra: true };
  writePending([...readPending(), input]);
  // A flush already in flight may have read the queue before this review landed.
  if (flushing) await flushing;
  return flushPendingReviews();
}

// The review screen keeps its latest rating here instead of sending it, so going back to that card
// can take it back. The next rating or leaving the screen sends it; if the app is closed first,
// the next start does (App.tsx).
const HELD_KEY = "kquiz.heldReview.v1";

function readHeld(): ReviewInput | undefined {
  try {
    return (JSON.parse(localStorage.getItem(HELD_KEY) ?? "null") as ReviewInput | null) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeHeld(input: ReviewInput | undefined) {
  try {
    if (input) localStorage.setItem(HELD_KEY, JSON.stringify(input));
    else localStorage.removeItem(HELD_KEY);
  } catch {
    // Storage blocked: an unheld rating is simply sent by the next release.
  }
}

/** Sends the previously held rating and holds this one until `releaseHeldReview` or the next hold. */
export async function holdReview(input: ReviewInput): Promise<void> {
  forgetToday();
  const previous = readHeld();
  writeHeld(input);
  if (readHeld()?.id !== input.id) return submitReview(input);
  if (previous) return submitReview(previous);
}

/** Drops the held rating, if it is this one; false when it has already gone. */
export function takeBackReview(id: string): boolean {
  if (readHeld()?.id !== id) return false;
  writeHeld(undefined);
  return true;
}

/** Sends the held rating, if any, with everything else waiting. */
export function releaseHeldReview(): Promise<void> {
  const held = readHeld();
  if (!held) return flushPendingReviews();
  writeHeld(undefined);
  return submitReview(held);
}

let flushing: Promise<void> | undefined;
export function flushPendingReviews(): Promise<void> {
  flushing ??= sendPending().finally(() => {
    flushing = undefined;
  });
  return flushing;
}

async function sendPending(): Promise<void> {
  for (let batch = readPending().slice(0, BATCH); batch.length; batch = readPending().slice(0, BATCH)) {
    try {
      await api.review(batch);
    } catch (error) {
      // Offline, server trouble, auth or rate limit: keep everything and retry later.
      const status = error instanceof ApiError ? error.status : 0;
      if (status === 0 || status >= 500 || status === 401 || status === 403 || status === 429) return;
      // Any other 4xx means the batch itself is malformed; resending it would never succeed.
      console.error("[kquiz] reviews rejected", error);
    }
    const sent = new Set(batch.map((r) => r.id));
    writePending(readPending().filter((r) => !sent.has(r.id)));
  }
}
