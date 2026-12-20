// Versions of the scorer's TTS (services/scorer/app/tts.py). Each recording in card_audio and
// voice_audio keeps the version it was made with. When a fix to the TTS means old recordings may be
// wrong, add a change here: the audio worker makes every recording it applies to again, one per
// tick, and the old one keeps playing meanwhile (served with no-store, so the app doesn't keep it).
// This replaces data migrations that marked recordings for redo (0022, 0025, 0026).
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

type TtsChange = {
  version: number;
  /** Only recordings of a single word (no space) are made again; else every recording. */
  singleWords: boolean;
  why: string;
};

export const TTS_CHANGES: readonly TtsChange[] = [
  // Version 1: everything made before versions were kept.
  { version: 2, singleWords: true, why: "책책: short words said twice, caught by the phone model (#127)" },
  { version: 3, singleWords: true, why: "앞 … 앞: a doubled word whose final stop isn't heard (#131)" },
];

/** The version every new recording is made with. */
export const TTS_VERSION = Math.max(1, ...TTS_CHANGES.map((c) => c.version));

const isSingleWord = (text: string) => !text.trim().includes(" ");

const wantedFor = (singleWord: boolean) =>
  Math.max(1, ...TTS_CHANGES.filter((c) => !c.singleWords || singleWord).map((c) => c.version));

/** The oldest version a recording of `text` can have and still be served as final. */
export const wantedTtsVersion = (text: string) => wantedFor(isSingleWord(text));

/** SQL: true when the recording of `text` made with `version` is to be made again. */
export function outdatedSql(text: SQLWrapper, version: SQLWrapper): SQL<boolean> {
  return sql<boolean>`${version} < (case when instr(trim(${text}), ' ') = 0 then ${wantedFor(true)} else ${wantedFor(false)} end)`;
}

/** SQL: true when the recording is current. */
export function currentSql(text: SQLWrapper, version: SQLWrapper): SQL<boolean> {
  return sql<boolean>`not (${outdatedSql(text, version)})`;
}
