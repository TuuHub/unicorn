-- One-time links that carry files between the agent's computer and the campus sites, so a file
-- never has to pass through the model (src/pass/transfers.ts). Only a hash of each link's token is
-- kept. An upload's bytes wait in KV under transfer:<id> until they are handed in or run out.
CREATE TABLE transfers (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  direction TEXT NOT NULL CHECK (direction IN ('up', 'down')),
  -- The campus path the file belongs to, e.g. /FIT2004/ontrack/5.1P.
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  -- Downloads: the read that fetches the file when the link is opened.
  call_json TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  -- Uploads, once the file arrived.
  bytes INTEGER,
  sha256 TEXT,
  kept_until TEXT
);

CREATE INDEX transfers_path_idx ON transfers(path, name, used_at DESC);
CREATE INDEX transfers_expires_idx ON transfers(expires_at);
