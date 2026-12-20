// Other voices for listening. Hearing a word from several speakers trains the ear on the sound
// itself rather than on one speaker's timbre (high variability phonetic training), so card words
// and drill words are also read by a few more Supertonic voices. The default voice stays in
// card_audio and speech_audio; the others go here, made by the same worker after everything else.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { cards, soundDrills, voiceAudio } from "./db/schema.js";
import { currentSql, outdatedSql, TTS_VERSION } from "./ttsVersion.js";
import { OWNER_ID } from "./users.js";

/**
 * Voices besides the scorer's default (F1). Supertonic's Korean is uneven across its voice styles:
 * F3 softens tense consonants (빼다 heard as 배다) and M3 drops or swaps sounds (모으다 → 뭐다,
 * 변하다 → 편하다, 붐비다 → 풉니다), so only M1, which reads as cleanly as F1, is kept. Recordings
 * of dropped voices stay in voice_audio but are no longer served or made.
 */
export const EXTRA_VOICES = ["M1"] as const;
export type ExtraVoice = (typeof EXTRA_VOICES)[number];

export const isExtraVoice = (voice: string | undefined): voice is ExtraVoice => EXTRA_VOICES.includes(voice as ExtraVoice);

/** Every text that should be heard in other voices: card words (the owner's first), then drill words. */
export function wantedVoiceTexts(db: Db): string[] {
  const texts = new Set<string>();
  const words = db
    .select({ korean: cards.korean })
    .from(cards)
    .orderBy(sql`${cards.userId} <> ${OWNER_ID}`, asc(cards.id))
    .all();
  for (const card of words) texts.add(card.korean);
  for (const drill of db.select({ words: soundDrills.words }).from(soundDrills).orderBy(asc(soundDrills.id)).all()) {
    for (const word of drill.words) texts.add(word.korean);
  }
  return [...texts];
}

/**
 * The extra voices each text already has; with `currentOnly`, leaving out recordings of an outdated
 * TTS version (those still play until they are made again).
 */
export function voicesFor(db: Db, texts: string[], currentOnly = false): Map<string, ExtraVoice[]> {
  const voices = new Map<string, ExtraVoice[]>();
  const unique = [...new Set(texts)];
  // Chunks keep the IN list well under SQLite's variable limit.
  for (let i = 0; i < unique.length; i += 500) {
    const rows = db
      .select({ text: voiceAudio.text, voice: voiceAudio.voice })
      .from(voiceAudio)
      .where(
        and(
          inArray(voiceAudio.text, unique.slice(i, i + 500)),
          currentOnly ? currentSql(voiceAudio.text, voiceAudio.ttsVersion) : undefined,
        ),
      )
      .all();
    for (const { text, voice } of rows) {
      if (isExtraVoice(voice)) voices.set(text, [...(voices.get(text) ?? []), voice]);
    }
  }
  for (const list of voices.values()) list.sort((a, b) => EXTRA_VOICES.indexOf(a) - EXTRA_VOICES.indexOf(b));
  return voices;
}

/** The first wanted text and voice without audio of the current TTS version, skipping keys `voice:text` in `skip`. */
export function nextVoiceJob(
  db: Db,
  skip: Set<string> = new Set(),
  voices: readonly ExtraVoice[] = EXTRA_VOICES,
): { text: string; voice: ExtraVoice } | undefined {
  if (!voices.length) return undefined;
  const wanted = wantedVoiceTexts(db);
  for (let i = 0; i < wanted.length; i += 500) {
    const chunk = wanted.slice(i, i + 500);
    const have = voicesFor(db, chunk, true);
    for (const text of chunk) {
      const voice = voices.find((v) => !have.get(text)?.includes(v) && !skip.has(`${v}:${text}`));
      if (voice) return { text, voice };
    }
  }
  return undefined;
}

export function saveVoiceAudio(db: Db, text: string, voice: ExtraVoice, data: Uint8Array, now: Date) {
  const values = { mime: "audio/mpeg", data: Buffer.from(data), createdAt: now, ttsVersion: TTS_VERSION };
  db.insert(voiceAudio)
    .values({ text, voice, ...values })
    .onConflictDoUpdate({ target: [voiceAudio.text, voiceAudio.voice], set: values })
    .run();
}

export function getVoiceAudio(db: Db, text: string, voice: ExtraVoice) {
  const row = db
    .select({
      data: voiceAudio.data,
      mime: voiceAudio.mime,
      createdAt: voiceAudio.createdAt,
      outdated: outdatedSql(voiceAudio.text, voiceAudio.ttsVersion).mapWith(Boolean),
    })
    .from(voiceAudio)
    .where(and(eq(voiceAudio.text, text), eq(voiceAudio.voice, voice)))
    .get();
  return (
    row && {
      data: row.data,
      mime: row.mime,
      etag: `"${voice}-${row.createdAt.getTime()}-${row.data.length}"`,
      provisional: row.outdated,
    }
  );
}

