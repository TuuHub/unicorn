-- ADR-0062: waking the student's agent. A hook is a Claude Code routine's API trigger or any
-- HTTPS webhook; its URL and secrets are encrypted like notification channels (ADR-0022).
CREATE TABLE agent_hooks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('routine', 'webhook')),
  name TEXT NOT NULL,
  hint TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_at TEXT,
  last_status TEXT,
  last_link TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- When unicorn last woke an agent for a message, how that went, and the session it opened.
ALTER TABLE notebook ADD COLUMN woke_at TEXT;
ALTER TABLE notebook ADD COLUMN wake_status TEXT;
ALTER TABLE notebook ADD COLUMN wake_link TEXT;
