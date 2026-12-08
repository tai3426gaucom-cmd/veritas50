-- Hybrid revenue model: standalone API usage metering + 1.5% payment fee column.
CREATE TABLE IF NOT EXISTS api_usage (
  agent_id  TEXT NOT NULL REFERENCES agents(id),
  month     TEXT NOT NULL,               -- YYYY-MM (UTC)
  calls     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, month)
);

ALTER TABLE certificates ADD COLUMN payment_fee_micro_usdc INTEGER NOT NULL DEFAULT 0;
