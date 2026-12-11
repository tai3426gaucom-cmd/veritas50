-- Store normalized payee for wash-trade / pair-repeat detection.
ALTER TABLE certificates ADD COLUMN payee_norm TEXT;
CREATE INDEX IF NOT EXISTS idx_cert_payee ON certificates(agent_id, payee_norm, completed_at);
