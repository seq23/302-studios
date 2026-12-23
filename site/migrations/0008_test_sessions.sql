-- Short-lived signed-in sessions for post-deploy form proofs (site/src/team/testHarness.ts). Additive only.
-- They are NOT team members: no roster row, no seat against the cap, no part in the last-owner guard.
-- The CHECK makes the database itself refuse a session for anybody but a "+test-" address.
CREATE TABLE IF NOT EXISTS team_test_sessions (
  id_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL CHECK (email GLOB '*+test-*@*'),
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
