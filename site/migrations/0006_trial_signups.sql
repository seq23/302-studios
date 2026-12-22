-- Self-serve sign-up with a 14-day card-on-file trial (Stripe Checkout). Additive only.
-- trial_signups: one row per completed Checkout, the "pending hand-over" list on the team Studios page.
-- trial_events: Stripe event ids, so a replayed webhook never records twice (done = 1 once fully handled).
-- trial_invoices: one row per PAID invoice (paid months are counted from rows, so a replay cannot double a month).
-- trial_reminders: one row per reminder sent (day 7, day 12), claimed before sending.
-- waitlist: the "opening soon, leave your email" list shown while the switch is off.
CREATE TABLE IF NOT EXISTS trial_signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  business TEXT NOT NULL,
  email TEXT NOT NULL,
  promo_code TEXT,
  referrer_email TEXT,
  checkout_session TEXT NOT NULL UNIQUE,
  customer TEXT,
  subscription TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'trialing',
  trial_end TEXT,
  setup_cents INTEGER NOT NULL,
  setup_state TEXT NOT NULL DEFAULT 'pending',
  setup_item TEXT,
  handed_over_at TEXT
);
CREATE TABLE IF NOT EXISTS trial_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS trial_invoices (
  invoice_id TEXT PRIMARY KEY,
  signup_id INTEGER NOT NULL,
  paid_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trial_reminders (
  signup_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (signup_id, kind)
);
CREATE TABLE IF NOT EXISTS waitlist (
  email TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
