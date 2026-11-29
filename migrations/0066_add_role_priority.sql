-- Activity and account roles now share one priority scale.
-- Lower values win. Existing roles start at the same priority so neither family
-- is permanently privileged; equal-priority allow wins during conflict resolution.
ALTER TABLE roles ADD COLUMN priority INTEGER NOT NULL DEFAULT 100
  CHECK (priority BETWEEN 0 AND 100000);

ALTER TABLE account_roles ADD COLUMN priority INTEGER NOT NULL DEFAULT 100
  CHECK (priority BETWEEN 0 AND 100000);

CREATE INDEX idx_roles_priority ON roles(priority);
CREATE INDEX idx_account_roles_priority ON account_roles(priority);
