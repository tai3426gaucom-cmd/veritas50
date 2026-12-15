-- State Guard option + AI savepoints (v3 real escrow follow-up).
-- state_guard: certificate opted into +0.4% State Guard fee (120bps on-chain).
-- agent_savepoints: clean-state snapshots taken after each successful
-- transaction; used for automatic rollback when brainwashing/anomaly is
-- detected (session/token revoked, previous savepoint restored).
ALTER TABLE certificates ADD COLUMN state_guard INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS agent_savepoints (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  state_hash TEXT NOT NULL,          -- sha256 of canonical agent state
  state_json TEXT NOT NULL,          -- restorable snapshot (score, violations, status, settings)
  cert_id TEXT,                      -- transaction that produced this savepoint
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_savepoints_agent ON agent_savepoints(agent_id, seq);

-- agents.rolled_back_at: set when an automatic rollback revoked the session.
ALTER TABLE agents ADD COLUMN rolled_back_at INTEGER;
