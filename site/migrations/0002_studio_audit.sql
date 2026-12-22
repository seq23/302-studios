-- What the 302 team did to a studio from /team/studios (pause, resume, delete, cancel delete, export). Additive only.
CREATE TABLE IF NOT EXISTS studio_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('pause', 'resume', 'delete', 'cancel_delete', 'export')),
  studio TEXT NOT NULL,
  ok INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS studio_audit_at ON studio_audit (at);
