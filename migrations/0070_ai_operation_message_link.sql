ALTER TABLE ai_operations ADD COLUMN source_message_id TEXT;

CREATE UNIQUE INDEX idx_ai_operations_source_message
  ON ai_operations(source_message_id)
  WHERE source_message_id IS NOT NULL;
