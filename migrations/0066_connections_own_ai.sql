-- connections.service gains 'anthropic', 'openai' and 'gemini': a client's own Claude, OpenAI or Gemini
-- API key, pasted on Connect and saved encrypted like every other key (owner, 22 Dec 2026: "clients can
-- sign in with their own claude or openai or gemini if they want"). Rebuilt with every row kept, as 0045
-- did (nothing references the table); no row is changed.
CREATE TABLE connections_new (
  service TEXT PRIMARY KEY CHECK (service IN ('buffer', 'openrouter', 'firecrawl', 'resend', 'hunter', 'meta', 'google', 'tiktok', 'github', 'elevenlabs', 'opusclip', 'vizard', 'klap', 'submagic', 'descript', 'youtube', 'youtube_api', 'google_app', 'meta_app', 'facebook', 'pinterest', 'huggingface', 'higgsfield', 'storage', 'anthropic', 'openai', 'gemini')),
  status TEXT NOT NULL DEFAULT 'missing' CHECK (status IN ('missing', 'ok', 'error', 'disconnected')),
  secret_enc TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  last_ok_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO connections_new (service, status, secret_enc, meta, last_ok_at, last_error, updated_at)
  SELECT service, status, secret_enc, meta, last_ok_at, last_error, updated_at FROM connections;
DROP TABLE connections;
ALTER TABLE connections_new RENAME TO connections;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0066_connections_own_ai');
