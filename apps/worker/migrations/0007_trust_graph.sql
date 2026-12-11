-- Trust-graph extension: developer/operator entities, agent relations,
-- investigations, identity metadata, and the internal cert-value ledger.
-- Mirrors the incremental migrations in apps/server/src/db.ts.

ALTER TABLE agents ADD COLUMN developer_id TEXT;
ALTER TABLE agents ADD COLUMN agent_version TEXT;
ALTER TABLE agents ADD COLUMN model_hash TEXT;
ALTER TABLE agents ADD COLUMN pubkey TEXT;

CREATE TABLE IF NOT EXISTS entities (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,             -- developer | operator
  name       TEXT NOT NULL,
  meta       TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_relations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  src_id       TEXT NOT NULL,
  dst_id       TEXT NOT NULL,
  kind         TEXT NOT NULL,           -- created_by|managed_by|parent_of|delegated_to|traded_with
  valid_from   INTEGER NOT NULL,
  valid_to     INTEGER,
  evidence_ref TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rel_src ON agent_relations(src_id, kind);
CREATE INDEX IF NOT EXISTS idx_rel_dst ON agent_relations(dst_id, kind);

CREATE TABLE IF NOT EXISTS investigations (
  id           TEXT PRIMARY KEY,
  subject_type TEXT NOT NULL,           -- agent | entity | certificate
  subject_id   TEXT NOT NULL,
  stage        TEXT NOT NULL DEFAULT 'warning', -- warning | hold | confirmed
  reason       TEXT,
  evidence     TEXT,
  created_at   INTEGER NOT NULL,
  resolved_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_inv_subject ON investigations(subject_type, subject_id);

CREATE TABLE IF NOT EXISTS cert_allocations (
  id                TEXT PRIMARY KEY,
  cert_id           TEXT NOT NULL REFERENCES certificates(id),
  alloc_key         TEXT NOT NULL,
  from_agent        TEXT NOT NULL,
  to_ref            TEXT NOT NULL,
  amount_micro_usdc INTEGER NOT NULL,
  created_at        INTEGER NOT NULL,
  voided_at         INTEGER,
  UNIQUE(cert_id, alloc_key)
);
CREATE INDEX IF NOT EXISTS idx_alloc_cert ON cert_allocations(cert_id, voided_at);
