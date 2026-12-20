import { Hono } from "hono";
import { z } from "zod";
import type { AuthVariables } from "../auth/sessions.js";
import { getCardAudio } from "../cardAudio.js";
import { cardCounts, cardFamily, createCards, deleteCard, getCard, listCards, listTags, updateCard } from "../cardStore.js";
import { CARD_KINDS, newCardSchema, parseBulk } from "../cards.js";
import type { Db } from "../db/client.js";
import { LOG_ID } from "../sessionLogs.js";
import { answerLearning, learningWords, markLearned, markMet, skipLearning, unmarkMet } from "../newCards.js";
import { linkParts } from "../phrases.js";
import { linkSimilar, similarNoteSchema, unlinkSimilar } from "../similar.js";
import { isExtraVoice } from "../voices.js";
import { idList, invalid, jsonBody } from "../http.js";

export const MAX_BATCH = 50;

const idParam = z.coerce.number().int().positive();

const listQuery = z.object({
  q: z.string().trim().max(200).optional(),
  tag: z.string().trim().max(50).optional(),
  root: z.string().trim().max(4).optional(),
  notReady: z
    .enum(["1", "true"])
    .optional()
    .transform((v) => v !== undefined),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  before: z.coerce.number().int().positive().optional(),
  status: z.enum(["queued", "paused"]).optional(),
  kind: z.enum(CARD_KINDS).optional(),
});

/** A session on some words only ("Learn" on a card or a group): the ladder's next word comes from them. */
const focusIds = z.array(z.number().int().positive()).min(1).max(200).optional();

// Pausing is the owner's call, so `suspended` is only in the app's patch, not in Claude's.
const appPatchSchema = newCardSchema
  .extend({ tags: newCardSchema.shape.tags.unwrap(), suspended: z.boolean() })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, "nothing to update");

const bulkBody = z.union([
  z.object({ text: z.string().max(100_000) }),
  z.object({ cards: z.array(z.unknown()).min(1).max(MAX_BATCH) }),
]);

export function cardRoutes(db: Db, now: () => Date, timeZone: string) {
  const app = new Hono<{ Variables: AuthVariables }>();

  app.get("/", (c) => {
    const query = listQuery.safeParse(c.req.query());
    if (!query.success) return invalid(c, query.error);
    return c.json(listCards(db, c.get("user").id, query.data));
  });

  // The new words for a session: due for their check, then being learned, filled up from the pool.
  // `session`: the asking session's log id, so the one before it is the last other one.
  // `focus`: a session on these words only ("Learn" on a card or a group).
  app.get("/learning", (c) => {
    const session = c.req.query("session")?.toUpperCase();
    const focus = idList.safeParse(c.req.query("focus") ?? "");
    if (!focus.success) return invalid(c, focus.error);
    return c.json(learningWords(db, c.get("user").id, now(), session && LOG_ID.test(session) ? session : undefined, focus.data.length ? focus.data : undefined));
  });

  // For the filter chips of the cards screen.
  app.get("/summary", (c) => {
    const userId = c.get("user").id;
    return c.json({ counts: cardCounts(db, userId), tags: listTags(db, userId) });
  });

  app.post("/", async (c) => {
    const body = newCardSchema.safeParse(await jsonBody(c));
    if (!body.success) return invalid(c, body.error);
    const { created, duplicates } = createCards(db, c.get("user").id, [body.data], "app", now());
    if (duplicates[0]) return c.json({ error: "duplicate", existingId: duplicates[0].existingId }, 409);
    return c.json({ card: created[0] }, 201);
  });

  app.post("/bulk/preview", async (c) => {
    const body = z.object({ text: z.string().max(100_000) }).safeParse(await jsonBody(c));
    if (!body.success) return invalid(c);
    return c.json(parseBulk(body.data.text));
  });

  // Either pasted lines (`한국어 — translation`) or ready card objects; at most MAX_BATCH cards.
  app.post("/bulk", async (c) => {
    const body = bulkBody.safeParse(await jsonBody(c));
    if (!body.success) return invalid(c, body.error);
    let valid: z.infer<typeof newCardSchema>[];
    let rejected: { input: unknown; reason: string }[];
    if ("text" in body.data) {
      const parsed = parseBulk(body.data.text);
      valid = parsed.cards;
      rejected = parsed.rejected.map((line) => ({ input: line, reason: "unparsed_line" }));
    } else {
      valid = [];
      rejected = [];
      for (const input of body.data.cards) {
        const card = newCardSchema.safeParse(input);
        if (card.success) valid.push(card.data);
        else rejected.push({ input, reason: card.error.issues[0]?.message ?? "invalid" });
      }
    }
    if (valid.length > MAX_BATCH) return c.json({ error: "too_many_cards", max: MAX_BATCH }, 400);
    const result = createCards(db, c.get("user").id, valid, "bulk", now());
    return c.json({ ...result, rejected });
  });

  app.get("/:id", (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const userId = c.get("user").id;
    const card = id.success ? getCard(db, userId, id.data) : undefined;
    if (!card) return c.json({ error: "not_found" }, 404);
    // A phrase's pieces come with the user's card for each word, to open it from the phrase.
    return c.json({ card: card.parts ? { ...card, parts: linkParts(db, userId, card.parts) } : card });
  });

  // Other cards that share a root with this one, per root (cardStore.ts cardFamily).
  app.get("/:id/family", (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const families = id.success ? cardFamily(db, c.get("user").id, id.data) : undefined;
    return families ? c.json({ families }) : c.json({ error: "not_found" }, 404);
  });

  // Reference audio (cardAudio.ts), or with ?voice= the word in another voice (voices.ts). 404 until
  // the worker has made it; the app then uses the default voice or the phone's.
  app.get("/:id/audio", (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const voice = c.req.query("voice");
    if (voice !== undefined && !isExtraVoice(voice)) return c.json({ error: "not_found" }, 404);
    const audio = id.success ? getCardAudio(db, c.get("user").id, id.data, voice) : undefined;
    if (!audio) return c.json({ error: "not_found" }, 404);
    // A recording about to be made again is not to be kept: the app's audio cache honours no-store.
    const headers = { "cache-control": audio.provisional ? "private, no-store" : "private, no-cache", etag: audio.etag };
    if (c.req.header("if-none-match") === audio.etag) return c.body(null, 304, headers);
    return c.body(audio.data as Uint8Array<ArrayBuffer>, 200, { ...headers, "content-type": audio.mime });
  });

  app.patch("/:id", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not_found" }, 404);
    const patch = appPatchSchema.safeParse(await jsonBody(c));
    if (!patch.success) return invalid(c, patch.error);
    const result = updateCard(db, c.get("user").id, id.data, patch.data, now());
    if ("card" in result) return c.json(result);
    if (result.error === "duplicate") return c.json(result, 409);
    return c.json(result, 404);
  });

  // Links two cards as easy to mix up (similar.ts), or changes the note on how they differ.
  app.put("/:id/similar/:otherId", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const otherId = idParam.safeParse(c.req.param("otherId"));
    if (!id.success || !otherId.success) return c.json({ error: "not_found" }, 404);
    const body = z.object({ note: similarNoteSchema.optional() }).safeParse(await jsonBody(c, {}));
    if (!body.success) return invalid(c, body.error);
    const userId = c.get("user").id;
    const result = linkSimilar(db, userId, id.data, otherId.data, body.data.note, now());
    if (result === "not_found") return c.json({ error: "not_found" }, 404);
    if (result !== "linked") return c.json({ error: result }, 400);
    return c.json({ card: getCard(db, userId, id.data) });
  });

  app.delete("/:id/similar/:otherId", (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const otherId = idParam.safeParse(c.req.param("otherId"));
    if (!id.success || !otherId.success) return c.json({ error: "not_found" }, 404);
    const userId = c.get("user").id;
    unlinkSimilar(db, userId, id.data, otherId.data);
    const card = getCard(db, userId, id.data);
    return card ? c.json({ card }) : c.json({ error: "not_found" }, 404);
  });

  // One answer for a word being learned: up the ladder, one step down, or into reviews (newCards.ts).
  app.post("/:id/learning", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const body = z.object({ ok: z.boolean(), focus: focusIds }).safeParse(await jsonBody(c));
    if (!body.success) return invalid(c, body.error);
    const result = id.success ? answerLearning(db, c.get("user").id, id.data, body.data.ok, now(), timeZone, body.data.focus) : { status: "not_found" as const };
    if (result.status === "not_found") return c.json({ error: "not_found" }, 404);
    if (result.status === "not_queued") return c.json({ error: "not_queued" }, 409);
    return c.json(result);
  });

  // "Not now" on a new word as it is met: back to the end of the pool, the next word in its place.
  app.post("/:id/learning/skip", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const body = z.object({ focus: focusIds }).safeParse(await jsonBody(c, {}));
    if (!body.success) return invalid(c, body.error);
    const result = id.success ? skipLearning(db, c.get("user").id, id.data, now(), body.data.focus) : { status: "not_found" as const };
    if (result.status === "not_found") return c.json({ error: "not_found" }, 404);
    if (result.status === "not_new") return c.json({ error: "not_new" }, 409);
    return c.json(result);
  });

  // A new word went on screen as new in a session: it counts towards that session's new words.
  app.post("/:id/learning/met", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const body = z.object({ session: z.string().regex(LOG_ID) }).safeParse(await jsonBody(c));
    if (!body.success) return invalid(c, body.error);
    if (!id.success || !markMet(db, c.get("user").id, id.data, body.data.session)) return c.json({ error: "not_found" }, 404);
    return c.json({ ok: true });
  });

  // "No new words this session" on a word shown as new: it doesn't count towards that session after all.
  app.post("/:id/learning/unmet", async (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const body = z.object({ session: z.string().regex(LOG_ID) }).safeParse(await jsonBody(c));
    if (!body.success) return invalid(c, body.error);
    if (id.success) unmarkMet(db, c.get("user").id, id.data, body.data.session);
    return c.json({ ok: true });
  });

  // "Mark as learned": a new word already known skips "Learn" and enters reviews as learned.
  app.post("/:id/introduce", (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    const userId = c.get("user").id;
    const result = id.success ? markLearned(db, userId, id.data, now(), timeZone) : "not_found";
    if (result === "not_found") return c.json({ error: "not_found" }, 404);
    if (result === "not_queued") return c.json({ error: "not_queued" }, 409);
    return c.json({ card: getCard(db, userId, id.data!) });
  });

  // Only the app deletes cards; the MCP server for Claude has no delete (docs/PLAN.md §6).
  app.delete("/:id", (c) => {
    const id = idParam.safeParse(c.req.param("id"));
    if (!id.success || !deleteCard(db, c.get("user").id, id.data)) return c.json({ error: "not_found" }, 404);
    return c.json({ ok: true });
  });

  return app;
}
