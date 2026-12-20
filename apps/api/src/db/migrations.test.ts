import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createCards } from "../cardStore.js";
import { createReviewing } from "../testing.js";
import { openDb } from "./client.js";
import { cards, reviewStates, users } from "./schema.js";
import { OWNER_ID } from "../users.js";

/** Applies the repository's migrations up to and including `idx`, foreign keys off as openDb does. */
function migrateUpTo(sqlite: Database.Database, dir: string, idx: number) {
  const folder = join(dir, `migrations-${idx}`);
  mkdirSync(join(folder, "meta"), { recursive: true });
  const journal = JSON.parse(readFileSync(new URL("../../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= idx);
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify(journal));
  for (const e of journal.entries) {
    copyFileSync(new URL(`../../drizzle/${e.tag}.sql`, import.meta.url), join(folder, `${e.tag}.sql`));
  }
  sqlite.pragma("foreign_keys = OFF");
  migrate(drizzle(sqlite), { migrationsFolder: folder });
}

describe("migrations", () => {
  it("0004 gives cards made before listening mode a fresh listening schedule", () => {
    const db = openDb(":memory:");
    createReviewing(db, OWNER_ID, [{ korean: "물", meaning: "вода", tags: [] }], "app");
    db.$client.exec("delete from review_states where mode = 'listening'");
    db.$client.exec(readFileSync(new URL("../../drizzle/0004_listening.sql", import.meta.url), "utf8"));
    const modes = db.select({ mode: reviewStates.mode, reps: reviewStates.reps }).from(reviewStates).all();
    expect(modes.map((m) => m.mode).sort()).toEqual(["listening", "meaning", "speech"]);
    expect(modes.every((m) => m.reps === 0)).toBe(true);
  });

  it("0005 counts cards made before the new-card queue as already introduced", () => {
    const db = openDb(":memory:");
    createCards(db, OWNER_ID, [{ korean: "물", meaning: "вода", tags: [] }], "claude");
    expect(db.select({ at: cards.introducedAt }).from(cards).get()?.at).toBeNull();
    db.$client.exec(readFileSync(new URL("../../drizzle/0005_card_queue.sql", import.meta.url), "utf8").split("--> statement-breakpoint").at(-1)!);
    const row = db.select({ at: cards.introducedAt, how: cards.introduction, created: cards.createdAt }).from(cards).get();
    expect(row).toMatchObject({ how: "direct", at: row?.created });
  });

  it("0016 takes brackets off pronunciations and drops ones equal to the spelling", () => {
    const db = openDb(":memory:");
    createCards(db, OWNER_ID, [{ korean: "아래", meaning: "низ", tags: [] }, { korean: "읽다", meaning: "читать", tags: [] }, { korean: "물", meaning: "вода", tags: [] }], "claude");
    db.$client.exec("update cards set pronunciation = '[아래]' where korean = '아래'; update cards set pronunciation = '[익따]' where korean = '읽다'");
    db.$client.exec(readFileSync(new URL("../../drizzle/0016_pronunciation_brackets.sql", import.meta.url), "utf8"));
    const rows = db.select({ korean: cards.korean, pronunciation: cards.pronunciation }).from(cards).all();
    expect(Object.fromEntries(rows.map((r) => [r.korean, r.pronunciation]))).toEqual({ 아래: null, 읽다: "익따", 물: null });
  });

  it("stores pronunciation bare and only when it differs from the spelling", () => {
    const db = openDb(":memory:");
    const { created } = createCards(
      db,
      OWNER_ID,
      [
        { korean: "읽다", meaning: "читать", pronunciation: "[익따]", tags: [] },
        { korean: "위", meaning: "верх", pronunciation: "[위]", tags: [] },
      ],
      "claude",
    );
    const rows = db.select({ id: cards.id, pronunciation: cards.pronunciation }).from(cards).all();
    expect(rows.map((r) => r.pronunciation)).toEqual(["익따", null]);
    expect(created).toHaveLength(2);
  });

  it("0014 sends words never reviewed back to wait to be learned, and keeps the rest", () => {
    const db = openDb(":memory:");
    const { created } = createReviewing(db, OWNER_ID, [{ korean: "물", meaning: "вода", tags: [] }, { korean: "불", meaning: "огонь", tags: [] }], "app");
    const [seen, fresh] = created.map((c) => c.id);
    db.update(reviewStates).set({ reps: 1 }).where(and(eq(reviewStates.cardId, seen!), eq(reviewStates.mode, "speech"))).run();
    // The columns are there already (openDb migrates); the data part is what is tested.
    db.$client.exec(readFileSync(new URL("../../drizzle/0014_learn_new_words.sql", import.meta.url), "utf8").split("--> statement-breakpoint").slice(3).join("\n"));
    const rows = db.select({ id: cards.id, at: cards.introducedAt, how: cards.introduction }).from(cards).all();
    expect(rows.find((r) => r.id === fresh)).toMatchObject({ at: null, how: null });
    expect(rows.find((r) => r.id === seen)?.at).not.toBeNull();
    const states = db.select({ cardId: reviewStates.cardId }).from(reviewStates).all();
    expect(states.every((s) => s.cardId === seen)).toBe(true);
    expect(states).toHaveLength(3);
  });
});

describe("migration 0008 (users)", () => {
  it("gives everything stored before it to the owner without losing a row", () => {
    // A database as it was at 0007, with a card, its schedule, history, audio and the rest.
    const dir = mkdtempSync(join(tmpdir(), "kquiz-0008-"));
    const file = join(dir, "kquiz.db");
    const sqlite = new Database(file);
    migrateUpTo(sqlite, dir, 7);
    sqlite.exec(`
      insert into cards (id, korean, korean_key, meaning, examples, tags, speakable, source, created_at, updated_at, introduced_at, introduction)
        values (7, '물', '물', 'вода', '[]', '[]', 1, 'app', 1, 1, 1, 'direct');
      insert into review_states values (7, 'meaning', 5, 1, 5, 0, 1, 0, 1, 0, 2, 1);
      insert into review_log values ('r1', 7, 'meaning', 'good', 1, null);
      insert into attempts (card_id, created_at, score, target_phones, heard_phones, syllables, errors_json) values (7, 1, 90, '[]', '[]', '[]', '[]');
      insert into card_audio values (7, '물', 'audio/mpeg', x'00', 1);
      insert into settings values ('newPerDay', '5');
      insert into fsrs_settings (mode, desired_retention) values ('meaning', 0.85);
      insert into phone_stats values ('m', 3, 1, 1);
      insert into sound_drills (contrast, words, words_key, source, created_at) values ('ㅂ/ㅍ', '[]', '불|풀', 'claude', 1);
      insert into auth_credentials (id, public_key, counter, created_at) values ('cred', 'key', 0, 1);
      insert into auth_sessions values ('tok', 'csrf', 'cred', 1, 99999999999999, null);
      insert into oauth_clients values ('c', null, 'Claude', '[]', 1, 1);
      insert into oauth_grants values ('g', 'c', 'cards', 1, 1, 'a', 2, 'r', 3, '[]');
    `);
    // Up to 0011, the last migration this test is about.
    migrateUpTo(sqlite, dir, 11);
    sqlite.close();

    const reopened = new Database(file);
    const count = (table: string) => (reopened.prepare(`select count(*) n from ${table} where user_id = 1`).get() as { n: number }).n;
    for (const table of ["cards", "settings", "fsrs_settings", "phone_stats", "sound_drills", "auth_credentials", "auth_sessions", "oauth_grants"]) {
      expect(count(table), table).toBe(1);
    }
    const rows = (table: string) => (reopened.prepare(`select count(*) n from ${table}`).get() as { n: number }).n;
    expect([rows("review_states"), rows("review_log"), rows("attempts"), rows("card_audio")]).toEqual([1, 1, 1, 1]);
    const view = drizzle(reopened, { schema: { users, cards } });
    expect(view.select().from(users).all()).toMatchObject([{ id: 1, role: "owner", webauthnId: "a3F1aXotb3duZXI" }]);
    expect(view.select({ id: cards.id }).from(cards).get()).toEqual({ id: 7 });
    reopened.close();
    rmSync(dir, { recursive: true });
  });
});

describe("migrations 0012 and 0013 (audio library; 0013 retired)", () => {
  it("copy every recording into the library and keep everyone's learning", () => {
    const dir = mkdtempSync(join(tmpdir(), "kquiz-0013-"));
    const file = join(dir, "kquiz.db");
    const sqlite = new Database(file);
    migrateUpTo(sqlite, dir, 11);
    sqlite.exec(`
      insert into users (id, name, role, webauthn_id, created_at) values (2, 'Миша', 'member', 'friend', 1);
      insert into cards (id, user_id, korean, korean_key, meaning, examples, tags, speakable, source, created_at, updated_at, introduced_at, introduction)
        values (7, 1, '물', '물', 'вода', '[]', '[]', 1, 'app', 1, 1, 1, 'direct'),
               (8, 2, '불', '불', 'огонь', '[]', '[]', 1, 'app', 1, 1, 1, 'direct');
      insert into review_states values (7, 'meaning', 5, 1, 5, 0, 1, 0, 1, 0, 2, 1), (8, 'meaning', 5, 1, 5, 0, 1, 0, 1, 0, 2, 1);
      insert into review_log values ('r1', 7, 'meaning', 'good', 1, null), ('r2', 8, 'meaning', 'good', 1, null);
      insert into attempts (card_id, created_at, score, target_phones, heard_phones, syllables, errors_json) values (7, 1, 90, '[]', '[]', '[]', '[]');
      insert into card_audio values (7, '물', 'audio/mpeg', x'01', 1), (8, '불', 'audio/mpeg', x'02', 1);
      insert into speech_audio values ('물을 마셔요.', 'audio/mpeg', x'03', 1);
      insert into voice_audio values ('물을 마셔요', 'M1', 'audio/mpeg', x'04', 1);
      insert into settings (user_id, key, value) values (1, 'newPerDay', '5');
      insert into fsrs_settings (user_id, mode, desired_retention) values (1, 'meaning', 0.85), (2, 'meaning', 0.9);
      insert into phone_stats (user_id, phone, attempts, errors, last_seen) values (1, 'm', 3, 1, 1), (2, 'm', 1, 1, 1);
      insert into sound_drills (user_id, contrast, words, words_key, source, created_at) values (1, 'ㅂ/ㅍ', '[]', '불|풀', 'claude', 1);
    `);
    sqlite.close();

    const db = openDb(file);
    const n = (q: string) => (db.$client.prepare(`select count(*) n from ${q}`).get() as { n: number }).n;
    for (const table of ["cards", "fsrs_settings", "phone_stats", "sound_drills"]) expect(n(`${table} where user_id = 1`), table).toBe(1);
    for (const table of ["review_states", "review_log", "attempts", "card_audio"]) expect(n(`${table} where card_id = 7`), table).toBe(1);
    expect(n("settings where user_id = 1")).toBe(1);
    expect(n("users")).toBe(2);
    for (const table of ["cards", "fsrs_settings", "phone_stats"]) expect(n(`${table} where user_id = 2`), table).toBe(1);
    expect([n("review_states where card_id = 8"), n("review_log where card_id = 8"), n("card_audio where card_id = 8")]).toEqual([1, 1, 1]);
    const library = db.$client.prepare("select text, hex(data) data from speech_audio order by text").all();
    expect(library).toEqual([
      { text: "물", data: "01" },
      { text: "물을 마셔요.", data: "03" },
      { text: "불", data: "02" },
    ]);
    expect(n("voice_audio")).toBe(1);
    db.$client.close();
    rmSync(dir, { recursive: true });
  });
});

describe("migration 0022 (single words in M1 made again)", () => {
  it("drops M1 recordings of single words only", () => {
    const dir = mkdtempSync(join(tmpdir(), "kquiz-0022-"));
    const file = join(dir, "kquiz.db");
    const sqlite = new Database(file);
    migrateUpTo(sqlite, dir, 21);
    sqlite.exec(`
      insert into voice_audio values ('옷', 'M1', 'audio/mpeg', x'01', 1), ('옷을 샀어요', 'M1', 'audio/mpeg', x'02', 1),
        ('옷', 'F3', 'audio/mpeg', x'03', 1);
    `);
    sqlite.close();

    const db = openDb(file);
    const rows = db.$client.prepare("select text, voice from voice_audio order by text, voice").all();
    expect(rows).toEqual([
      { text: "옷", voice: "F3" },
      { text: "옷을 샀어요", voice: "M1" },
    ]);
    db.$client.close();
    rmSync(dir, { recursive: true });
  });
});

describe("migration 0025 (single words made again)", () => {
  it("marks single-word card audio for redo and drops M1 single words", () => {
    const dir = mkdtempSync(join(tmpdir(), "kquiz-0025-"));
    const file = join(dir, "kquiz.db");
    const sqlite = new Database(file);
    migrateUpTo(sqlite, dir, 24);
    sqlite.exec(`
      insert into cards (id, user_id, korean, korean_key, meaning, examples, tags, speakable, source, created_at, updated_at)
        values (1, 1, '책', '책', 'книга', '[]', '[]', 1, 'app', 1, 1), (2, 1, '책을 읽어요', '책을읽어요', 'читаю', '[]', '[]', 1, 'app', 1, 1);
      insert into card_audio values (1, '책', 'audio/mpeg', x'01', 1), (2, '책을 읽어요', 'audio/mpeg', x'02', 1);
      insert into voice_audio values ('책', 'M1', 'audio/mpeg', x'03', 1), ('책을 읽어요', 'M1', 'audio/mpeg', x'04', 1);
    `);
    sqlite.close();

    const db = openDb(file);
    // 0028 turned the mark into a TTS version: 1 is made again, 3 is current.
    expect(db.$client.prepare("select card_id, tts_version from card_audio order by card_id").all()).toEqual([
      { card_id: 1, tts_version: 1 },
      { card_id: 2, tts_version: 3 },
    ]);
    expect(db.$client.prepare("select text from voice_audio").all()).toEqual([{ text: "책을 읽어요" }]);
    db.$client.close();
    rmSync(dir, { recursive: true });
  });
});

describe("migration 0026 (single words made again, 앞 … 앞)", () => {
  it("marks single-word card audio for redo again and drops M1 single words", () => {
    const dir = mkdtempSync(join(tmpdir(), "kquiz-0026-"));
    const file = join(dir, "kquiz.db");
    const sqlite = new Database(file);
    migrateUpTo(sqlite, dir, 25);
    sqlite.exec(`
      insert into cards (id, user_id, korean, korean_key, meaning, examples, tags, speakable, source, created_at, updated_at)
        values (1, 1, '앞', '앞', 'перед', '[]', '[]', 1, 'app', 1, 1), (2, 1, '앞에 있어요', '앞에있어요', 'впереди', '[]', '[]', 1, 'app', 1, 1);
      insert into card_audio values (1, '앞', 'audio/mpeg', x'01', 1, 0), (2, '앞에 있어요', 'audio/mpeg', x'02', 1, 0);
      insert into voice_audio values ('앞', 'M1', 'audio/mpeg', x'03', 1), ('앞에 있어요', 'M1', 'audio/mpeg', x'04', 1);
    `);
    sqlite.close();

    const db = openDb(file);
    // 0028 turned the mark into a TTS version: 1 is made again, 3 is current.
    expect(db.$client.prepare("select card_id, tts_version from card_audio order by card_id").all()).toEqual([
      { card_id: 1, tts_version: 1 },
      { card_id: 2, tts_version: 3 },
    ]);
    expect(db.$client.prepare("select text from voice_audio").all()).toEqual([{ text: "앞에 있어요" }]);
    db.$client.close();
    rmSync(dir, { recursive: true });
  });
});

describe("migration 0027 (met_session)", () => {
  it("marks the words the kept logs showed as new, except ones put off with Not now", () => {
    const dir = mkdtempSync(join(tmpdir(), "kquiz-0027-"));
    const sqlite = new Database(join(dir, "kquiz.db"));
    migrateUpTo(sqlite, dir, 26);
    const card = (id: number, introduced = "null") =>
      `insert into cards (id, user_id, korean, korean_key, meaning, examples, tags, speakable, source, created_at, updated_at, introduced_at)
         values (${id}, 1, 'w${id}', 'w${id}', 'm', '[]', '[]', 1, 'claude', 1, 1, ${introduced});`;
    const intro = (id: number, end = '"result":"right","answers":[]') => `{"card":{"id":${id}},"learn":"intro",${end}}`;
    const log = (id: string, at: number, screen: string, tasks: string[]) =>
      `insert into session_logs (id, user_id, started_at, updated_at, data) values ('${id}', 1, ${at}, ${at}, '{"screen":"${screen}","tasks":[${tasks.join(",")}],"events":[]}');`;
    sqlite.exec(`
      insert or ignore into users (id, name, role, webauthn_id, created_at) values (1, 'owner', 'owner', 'x', 1);
      ${card(1)} ${card(2)} ${card(3)} ${card(4, "5")}
      ${log("AAAAA2", 10, "learn", [intro(1), intro(2)])}
      ${log("BBBBB2", 20, "learn", [intro(2), intro(3, '"result":"skipped","answers":[{"note":"not now"}]'), intro(4)])}
      ${log("CCCCC2", 30, "meaning", [])}
    `);
    migrateUpTo(sqlite, dir, 27);
    const met = sqlite.prepare("select id, met_session m from cards order by id").all();
    // 2 was met again later; 3 was put off; 4 is learned already.
    expect(met).toEqual([{ id: 1, m: "AAAAA2" }, { id: 2, m: "BBBBB2" }, { id: 3, m: null }, { id: 4, m: null }]);
    expect(sqlite.prepare("select id, screen, tasks from session_logs order by id").all()).toEqual([
      { id: "AAAAA2", screen: "learn", tasks: 2 },
      { id: "BBBBB2", screen: "learn", tasks: 3 },
      { id: "CCCCC2", screen: "meaning", tasks: 0 },
    ]);
    sqlite.close();
    rmSync(dir, { recursive: true });
  });
});

describe("migration 0028 (TTS versions)", () => {
  it("turns redo marks into versions and keeps everything else current", () => {
    const dir = mkdtempSync(join(tmpdir(), "kquiz-0028-"));
    const file = join(dir, "kquiz.db");
    const sqlite = new Database(file);
    migrateUpTo(sqlite, dir, 27);
    sqlite.exec(`
      insert into cards (id, user_id, korean, korean_key, meaning, examples, tags, speakable, source, created_at, updated_at)
        values (1, 1, '밥', '밥', 'рис', '[]', '[]', 1, 'app', 1, 1), (2, 1, '옆', '옆', 'бок', '[]', '[]', 1, 'app', 1, 1);
      insert into card_audio values (1, '밥', 'audio/mpeg', x'01', 1, 1), (2, '옆', 'audio/mpeg', x'02', 1, 0);
      insert into voice_audio values ('옆', 'M1', 'audio/mpeg', x'03', 1);
    `);
    sqlite.close();

    const db = openDb(file);
    expect(db.$client.prepare("select card_id, tts_version from card_audio order by card_id").all()).toEqual([
      { card_id: 1, tts_version: 1 },
      { card_id: 2, tts_version: 3 },
    ]);
    expect(db.$client.prepare("select text, tts_version from voice_audio").all()).toEqual([{ text: "옆", tts_version: 3 }]);
    db.$client.close();
    rmSync(dir, { recursive: true });
  });
});
