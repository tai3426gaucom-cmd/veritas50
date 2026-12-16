-- Variable escrow window (6h claimable → 48h dispute cutoff) + partner integrator fee
ALTER TABLE certificates ADD COLUMN dispute_until INTEGER;
ALTER TABLE certificates ADD COLUMN integrator_fee_bps INTEGER NOT NULL DEFAULT 0;
ALTER TABLE certificates ADD COLUMN integrator_wallet TEXT;
