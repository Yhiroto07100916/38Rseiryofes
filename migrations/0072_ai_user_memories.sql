CREATE TABLE ai_user_memories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 500),
  category TEXT NOT NULL CHECK (category IN ('preference', 'project_context', 'decision', 'other')),
  source_conversation_id TEXT,
  source_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_user_memories_user_updated
  ON ai_user_memories(user_id, updated_at DESC);
