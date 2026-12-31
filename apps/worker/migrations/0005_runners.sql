-- Who runs an audit: `cloudflare` (the container) or `external` (a machine that
-- asks for work). Exactly one of the two, so nothing is ever run twice.
ALTER TABLE audits ADD COLUMN target TEXT NOT NULL DEFAULT 'cloudflare';

CREATE INDEX IF NOT EXISTS audits_target_status_created_at_idx
  ON audits (target, status, created_at);

-- External runners. Each has its own secret, kept only as a hash, and
-- `revoked_at` shuts out one without touching the others.
CREATE TABLE IF NOT EXISTS runners (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT,
  active_audits INTEGER NOT NULL DEFAULT 0,
  capacity INTEGER NOT NULL DEFAULT 0
);
