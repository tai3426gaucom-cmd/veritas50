-- Pair-based velocity guard, fraud blacklist cascade, evidence-trail trace ids.
ALTER TABLE certificates ADD COLUMN strict_audit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE certificates ADD COLUMN trace_id TEXT;
UPDATE certificates SET trace_id = 'trc_' || substr(id, 6) WHERE trace_id IS NULL;

CREATE TABLE IF NOT EXISTS blacklist (
  address_norm   TEXT PRIMARY KEY,
  address_masked TEXT NOT NULL,
  agent_id       TEXT,
  reason         TEXT,
  cert_id        TEXT,
  trace_id       TEXT,
  created_at     INTEGER NOT NULL
);
