-- A client's brand inside their studio: an optional accent colour, and who ticked that 302 may use the
-- logo they attached. Additive only; every column may be empty (no colour = the default look).
ALTER TABLE team_handovers ADD COLUMN brand_accent TEXT CHECK (brand_accent IS NULL OR brand_accent GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]');
ALTER TABLE team_handovers ADD COLUMN logo_rights_by TEXT;
ALTER TABLE team_handovers ADD COLUMN logo_rights_at TEXT;
-- "Edit brand" from /team/studios. studio_audit's CHECK cannot take a new action without rebuilding the table,
-- so brand edits have their own (as studio_resets does). The slug only: the new name and colour stay in team_handovers.
CREATE TABLE IF NOT EXISTS studio_brand_edits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor TEXT NOT NULL,
  studio TEXT NOT NULL,
  ok INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS studio_brand_edits_at ON studio_brand_edits (at);
