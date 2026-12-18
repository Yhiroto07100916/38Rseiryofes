CREATE TABLE ai_operations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_message_id TEXT,
  operation_type TEXT NOT NULL CHECK (operation_type IN (
    'task.status.update',
    'task.assignees.update',
    'task.deadline.update'
  )),
  resource_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  expected_state_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'executed', 'rejected', 'expired', 'failed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  executed_at TEXT,
  result_json TEXT,
  failure_reason TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_ai_operations_user_created
  ON ai_operations(user_id, created_at DESC);

CREATE INDEX idx_ai_operations_status_expiry
  ON ai_operations(status, expires_at);

CREATE UNIQUE INDEX idx_ai_operations_source_message
  ON ai_operations(source_message_id)
  WHERE source_message_id IS NOT NULL;

CREATE TABLE ai_operation_events (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  actor_id TEXT,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('proposed', 'approved', 'executed', 'rejected', 'expired', 'failed')),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (operation_id) REFERENCES ai_operations(id) ON DELETE CASCADE,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_ai_operation_events_operation_created
  ON ai_operation_events(operation_id, created_at ASC);
