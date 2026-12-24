-- A cancelled sign-up: when we first saw it, what happened to its studio, and the one email to the team. Additive only.
-- cancel_pause: 'paused', 'none' (no studio was built) or 'left' (a person decides); NULL = not done yet, tried daily.
-- cancel_note: the sentence the email says about the studio. cancel_alerted_at: claimed before that email is sent.
ALTER TABLE trial_signups ADD COLUMN cancelled_at TEXT;
ALTER TABLE trial_signups ADD COLUMN cancel_pause TEXT;
ALTER TABLE trial_signups ADD COLUMN cancel_note TEXT;
ALTER TABLE trial_signups ADD COLUMN cancel_alerted_at TEXT;
