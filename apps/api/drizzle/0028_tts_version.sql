-- Recordings keep the TTS version they were made with (src/ttsVersion.ts), and the worker makes
-- outdated ones again by itself, instead of a migration marking them for redo each time.
-- Version 3 is the scorer since 0026. A card recording still marked for redo predates it (1); all
-- the rest are current: 0026 dropped single-word M1 recordings, so those left were made since.
ALTER TABLE `card_audio` ADD `tts_version` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE `card_audio` SET `tts_version` = CASE WHEN `redo` THEN 1 ELSE 3 END;
--> statement-breakpoint
ALTER TABLE `card_audio` DROP COLUMN `redo`;
--> statement-breakpoint
ALTER TABLE `voice_audio` ADD `tts_version` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE `voice_audio` SET `tts_version` = 3;
