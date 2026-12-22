-- Resets to unclaimed from /team/studios (a client studio used only for 302's tests goes back to a new slot).
-- studio_audit's CHECK cannot take a new action without rebuilding the table, so resets have their own. Additive only.
CREATE TABLE IF NOT EXISTS studio_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor TEXT NOT NULL,
  studio TEXT NOT NULL,
  ok INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS studio_resets_at ON studio_resets (at);
