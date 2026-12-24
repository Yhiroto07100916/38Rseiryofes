CREATE TABLE IF NOT EXISTS user_calendar_feeds (
  user_id TEXT PRIMARY KEY,
  token_hash TEXT UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  include_events INTEGER NOT NULL DEFAULT 1 CHECK (include_events IN (0, 1)),
  include_tasks INTEGER NOT NULL DEFAULT 1 CHECK (include_tasks IN (0, 1)),
  include_submissions INTEGER NOT NULL DEFAULT 0 CHECK (include_submissions IN (0, 1)),
  include_completed_tasks INTEGER NOT NULL DEFAULT 0 CHECK (include_completed_tasks IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_calendar_feeds_token_hash
  ON user_calendar_feeds(token_hash);
