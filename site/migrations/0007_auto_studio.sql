-- Sign-ups build their own studio, take checkouts from the existing Stripe Payment Link, and give each founding
-- tester a code. Additive only.
-- studio_slug: the team_handovers row built (or found) for this sign-up; studio_note: why there is none yet.
-- studio_started_at: claimed before the setup job is started, so a repeated event never starts it twice.
-- alerted_at: the one "a sign-up needs you" email to the team. flag: what a person should check (shown on Studios).
-- source: 'start' (our /start page) or 'payment_link'. plan_discount: 1 = Stripe also discounts the monthly price.
-- setup_state also takes 'manual' (nothing added on purpose, a person decides) and 'not_ours' (not the 302 plan).
ALTER TABLE trial_signups ADD COLUMN studio_slug TEXT;
ALTER TABLE trial_signups ADD COLUMN studio_note TEXT;
ALTER TABLE trial_signups ADD COLUMN studio_started_at TEXT;
ALTER TABLE trial_signups ADD COLUMN alerted_at TEXT;
ALTER TABLE trial_signups ADD COLUMN flag TEXT;
ALTER TABLE trial_signups ADD COLUMN source TEXT NOT NULL DEFAULT 'start';
ALTER TABLE trial_signups ADD COLUMN plan_discount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE team_handovers ADD COLUMN tester_code TEXT;
ALTER TABLE team_handovers ADD COLUMN tester_promo_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS team_handovers_tester_code ON team_handovers (tester_code) WHERE tester_code IS NOT NULL;
