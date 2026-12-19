-- 앞 … 앞 slipped past 0025: its ㅍ is barely released, so the scorer heard "a" in a clean take and
-- "aa" in a doubled one, one sound off from the word either way. said_twice now also counts the
-- vowels across a pause, so single words are made again, the old recording playing meanwhile.
UPDATE `card_audio` SET `redo` = true WHERE instr(trim(`text`), ' ') = 0;
--> statement-breakpoint
DELETE FROM `voice_audio` WHERE `voice` = 'M1' AND instr(trim(`text`), ' ') = 0;
