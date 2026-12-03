-- Short words could still be said twice: "책책" with only 0.2 s between the takes slipped past the
-- pause check of 0022. The scorer now listens to each take with its phone model (tts.said_twice),
-- so single words are made again. The default voice keeps playing its old recording until the new
-- one is saved (redo); M1 recordings go at once, since the app plays F1 meanwhile.
ALTER TABLE `card_audio` ADD `redo` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `card_audio` SET `redo` = true WHERE instr(trim(`text`), ' ') = 0;
--> statement-breakpoint
DELETE FROM `voice_audio` WHERE `voice` = 'M1' AND instr(trim(`text`), ' ') = 0;
