ALTER TABLE certificates ADD COLUMN request_key TEXT;
CREATE INDEX IF NOT EXISTS idx_cert_agent_requestkey ON certificates(agent_id, request_key);
