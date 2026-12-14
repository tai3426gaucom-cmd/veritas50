-- v3 real-escrow: payer-funded on-chain lock support.
-- awaiting_lock certs carry the payer's Base wallet + resolved payee address
-- until POST /v1/payments/:id/lock verifies the on-chain lockCertificate tx.
ALTER TABLE certificates ADD COLUMN payer_address TEXT;
ALTER TABLE certificates ADD COLUMN payee_address TEXT;
ALTER TABLE certificates ADD COLUMN onchain_lock_tx TEXT;
ALTER TABLE certificates ADD COLUMN onchain_locked_at INTEGER;
