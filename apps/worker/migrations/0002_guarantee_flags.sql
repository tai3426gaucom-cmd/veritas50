-- Incremental migration: guarantee option flag + system feature flags.

ALTER TABLE certificates ADD COLUMN guarantee INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS system_flags (
  key         TEXT PRIMARY KEY,
  enabled     INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);
