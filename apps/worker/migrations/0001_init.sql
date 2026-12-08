-- Veritas50 D1 schema (SQLite-compatible).
-- Mirrors apps/server/src/db.ts for the Cloudflare Workers deployment.

CREATE TABLE IF NOT EXISTS agents (
  id            TEXT PRIMARY KEY,
  parent_id     TEXT REFERENCES agents(id),
  name          TEXT NOT NULL,
  hmac_secret   TEXT NOT NULL,
  score         INTEGER NOT NULL DEFAULT 50,
  violations    INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active',
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nonces (
  nonce      TEXT PRIMARY KEY,
  agent_id   TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS certificates (
  id                    TEXT PRIMARY KEY,
  agent_id              TEXT NOT NULL REFERENCES agents(id),
  parent_id             TEXT REFERENCES agents(id),
  amount_micro_usdc     INTEGER NOT NULL,
  currency              TEXT NOT NULL DEFAULT 'USDC',
  job_type              TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'pending_review',
  sla_deadline          INTEGER,
  parent_instruction_hash TEXT NOT NULL,
  payload_hash          TEXT NOT NULL,
  score_at_issue        INTEGER NOT NULL,
  created_at            INTEGER NOT NULL,
  completed_at          INTEGER,
  settled_at            INTEGER
);
CREATE INDEX IF NOT EXISTS idx_cert_agent ON certificates(agent_id, created_at);
CREATE INDEX IF NOT EXISTS idx_cert_status ON certificates(status);

CREATE TABLE IF NOT EXISTS audit_logs (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id   TEXT NOT NULL,
  parent_id  TEXT,
  kind       TEXT NOT NULL,
  ref_id     TEXT,
  payload    TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  prev_hash  TEXT NOT NULL,
  hash       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id    TEXT NOT NULL,
  parent_id   TEXT,
  kind        TEXT NOT NULL,
  message     TEXT NOT NULL,
  read        INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alerts_parent ON alerts(parent_id, read);

CREATE TABLE IF NOT EXISTS agent_policies (
  agent_id               TEXT PRIMARY KEY REFERENCES agents(id),
  spending_limit_micro   INTEGER,
  whitelist_only         INTEGER NOT NULL DEFAULT 0,
  updated_at             INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  scope      TEXT NOT NULL,
  agent_id   TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_scope_time ON rate_events(scope, created_at);
