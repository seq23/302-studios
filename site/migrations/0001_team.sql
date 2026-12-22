-- my302studio.com team login and admin (D1 my302studio-team). Additive only; the studio D1s are separate.
-- Emails are never committed: the first owners come from the TEAM_SEED secret, inserted only into an EMPTY table.

CREATE TABLE IF NOT EXISTS team_members (
  email TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  removed_at TEXT,
  removed_by TEXT
);

-- Same columns as the studio's login_codes: both Workers use shared/emailCode.ts.
CREATE TABLE IF NOT EXISTS team_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS team_codes_email ON team_codes (email, created_at);

-- Only a SHA-256 of the session id is stored.
CREATE TABLE IF NOT EXISTS team_sessions (
  id_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS team_sessions_email ON team_sessions (email);

-- One row per change or login. Never holds a code.
CREATE TABLE IF NOT EXISTS team_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('seed', 'add', 'remove', 'role', 'login')),
  target TEXT NOT NULL,
  old_role TEXT,
  new_role TEXT
);

CREATE TABLE IF NOT EXISTS auth_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
);

-- Backstop under the guarded UPDATE in the Worker: whatever statement arrives, the last active owner
-- can never be demoted, removed or deleted.
CREATE TRIGGER IF NOT EXISTS team_keeps_an_owner BEFORE UPDATE OF role, removed_at ON team_members
WHEN OLD.role = 'owner' AND OLD.removed_at IS NULL AND (NEW.role != 'owner' OR NEW.removed_at IS NOT NULL)
  AND (SELECT COUNT(*) FROM team_members WHERE role = 'owner' AND removed_at IS NULL AND email != OLD.email) = 0
BEGIN
  SELECT RAISE(ABORT, 'a team needs at least one owner');
END;

CREATE TRIGGER IF NOT EXISTS team_keeps_an_owner_delete BEFORE DELETE ON team_members
WHEN OLD.role = 'owner' AND OLD.removed_at IS NULL
  AND (SELECT COUNT(*) FROM team_members WHERE role = 'owner' AND removed_at IS NULL AND email != OLD.email) = 0
BEGIN
  SELECT RAISE(ABORT, 'a team needs at least one owner');
END;
