-- On-chain settlement support: agent payout wallet + per-certificate chain tx marker.
ALTER TABLE agents ADD COLUMN wallet_address TEXT;
ALTER TABLE certificates ADD COLUMN chain_tx_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_cert_chain_pending ON certificates(status, settled_at, chain_tx_hash);
