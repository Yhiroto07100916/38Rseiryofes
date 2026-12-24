ALTER TABLE user_calendar_feeds
  ADD COLUMN task_sync_scope TEXT NOT NULL DEFAULT 'assigned'
  CHECK (task_sync_scope IN ('all', 'assigned'));

ALTER TABLE user_calendar_feeds
  ADD COLUMN submission_sync_scope TEXT NOT NULL DEFAULT 'assigned'
  CHECK (submission_sync_scope IN ('all', 'assigned'));
