-- What counts against the quota, kept apart from the audits themselves so that
-- deleting an audit does not give the quota back.
CREATE TABLE IF NOT EXISTS audit_usage (
  audit_id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS audit_usage_created_at_idx
  ON audit_usage (created_at);

CREATE INDEX IF NOT EXISTS audit_usage_owner_created_at_idx
  ON audit_usage (owner_user_id, created_at);

INSERT OR IGNORE INTO audit_usage (audit_id, owner_user_id, created_at)
SELECT id, COALESCE(owner_user_id, ''), created_at
FROM audits
WHERE NOT (status = 'cancelled' AND attempt = 0);

-- The options an audit was asked for, as JSON.
ALTER TABLE audits ADD COLUMN options TEXT;
