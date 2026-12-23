-- A Payment Link that took money at checkout: its mails never say nothing has been charged. Additive only.
ALTER TABLE trial_signups ADD COLUMN paid_at_checkout INTEGER NOT NULL DEFAULT 0;
