-- New client studios handed over from /team/new. Client details live ONLY here (never in the public repo).
-- Additive only. The slug is a neutral studioN (the client's name is never in a hostname, worker or CI log).
CREATE TABLE IF NOT EXISTS team_handovers (
  slug TEXT PRIMARY KEY CHECK (slug GLOB 'studio[0-9]*'),
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  owner_email TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  logo_type TEXT CHECK (logo_type IS NULL OR logo_type IN ('png', 'jpeg', 'webp', 'svg')),
  logo_bytes INTEGER,
  status TEXT NOT NULL CHECK (status IN ('creating', 'live', 'invited', 'failed')),
  step TEXT NOT NULL DEFAULT 'queued',
  stop TEXT,
  d1_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- A logo is kept in pieces: one D1 row holds at most 2,000,000 bytes, a logo may be 2 MB.
CREATE TABLE IF NOT EXISTS team_handover_logo (
  slug TEXT NOT NULL REFERENCES team_handovers (slug),
  part INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (slug, part)
);
