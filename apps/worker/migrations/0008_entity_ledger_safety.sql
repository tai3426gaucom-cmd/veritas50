-- 0008: entity (developer/operator) reputation + ledger safety
ALTER TABLE entities ADD COLUMN score REAL NOT NULL DEFAULT 50;
ALTER TABLE entities ADD COLUMN violations INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS entity_score_history (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id  TEXT NOT NULL REFERENCES entities(id),
  score      REAL NOT NULL,
  delta      REAL NOT NULL,
  reason     TEXT,
  ref_id     TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_esh_entity ON entity_score_history(entity_id);

ALTER TABLE cert_allocations ADD COLUMN expires_at INTEGER;
