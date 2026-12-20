-- The rule "at most 2 new words in two Learn sessions in a row" read the last session logs whole
-- and looked for intro tasks in them. Now the app says which session showed a word as new
-- (cards.met_session), and each log keeps its screen and task count in columns.
ALTER TABLE `cards` ADD `met_session` text;
--> statement-breakpoint
ALTER TABLE `session_logs` ADD `screen` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `session_logs` ADD `tasks` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `session_logs` SET
  `screen` = coalesce(json_extract(`data`, '$.screen'), ''),
  `tasks` = coalesce(json_array_length(`data`, '$.tasks'), 0);
--> statement-breakpoint
-- Words the kept logs show as met: the latest session that showed each, unless put off with "Not now".
UPDATE `cards` SET `met_session` = (
  SELECT l.`id` FROM `session_logs` l, json_each(l.`data`, '$.tasks') t
  WHERE l.`user_id` = `cards`.`user_id`
    AND json_extract(t.value, '$.learn') = 'intro'
    AND json_extract(t.value, '$.card.id') = `cards`.`id`
    AND NOT (
      json_extract(t.value, '$.result') = 'skipped'
      AND EXISTS (SELECT 1 FROM json_each(t.value, '$.answers') a WHERE json_extract(a.value, '$.note') = 'not now')
    )
  ORDER BY l.`started_at` DESC LIMIT 1
)
WHERE `introduced_at` IS NULL;
