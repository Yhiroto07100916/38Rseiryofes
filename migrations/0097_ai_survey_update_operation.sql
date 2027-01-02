PRAGMA foreign_keys=OFF;

CREATE TABLE ai_operations_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_message_id TEXT,
  operation_type TEXT NOT NULL CHECK (operation_type IN (
    'task.create',
    'task.status.update',
    'task.assignees.update',
    'task.roles.update',
    'task.deadline.update',
    'task.priority.update',
    'task.delete',
    'calendar.event.create',
    'calendar.event.update',
    'calendar.event.delete',
    'calendar.attendance.update',
    'decision.create',
    'decision.update',
    'decision.delete',
    'survey.create',
    'survey.update',
    'survey.delete',
    'file.archive',
    'file.restore',
    'file.rename',
    'file.move',
    'minutes.create',
    'minutes.update',
    'minutes.delete',
    'submission.status.update',
    'news.create',
    'news.update',
    'news.delete',
    'script.create',
    'script.update',
    'script.delete',
    'script.block.update',
    'script.structure.create',
    'script.structure.update',
    'script.structure.delete',
    'accounting.receipt.create',
    'accounting.receipt.update',
    'accounting.receipt.delete',
    'accounting.reimbursement.update'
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

INSERT INTO ai_operations_new (
  id, user_id, source_message_id, operation_type, resource_id,
  payload_json, expected_state_json, status, created_at, expires_at,
  approved_by, approved_at, executed_at, result_json, failure_reason
)
SELECT
  id, user_id, source_message_id, operation_type, resource_id,
  payload_json, expected_state_json, status, created_at, expires_at,
  approved_by, approved_at, executed_at, result_json, failure_reason
FROM ai_operations;

DROP TABLE ai_operations;
ALTER TABLE ai_operations_new RENAME TO ai_operations;

CREATE INDEX idx_ai_operations_user_created
  ON ai_operations(user_id, created_at DESC);
CREATE INDEX idx_ai_operations_status_expiry
  ON ai_operations(status, expires_at);
CREATE UNIQUE INDEX idx_ai_operations_source_message
  ON ai_operations(source_message_id)
  WHERE source_message_id IS NOT NULL;

PRAGMA foreign_keys=ON;
