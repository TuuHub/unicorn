-- The forum judge's API key, set by the student on the panel (ADR-0067, amendment of 2026-12-14).
-- One row at most. The key is sealed with the same envelope as source sign-ins (AES-256-GCM under a
-- key derived by HKDF from ADMIN_TOKEN, src/sources.ts), and no door query reads this table: an agent
-- can learn that a key is set, never the key. last4 is kept in the clear so the panel can show which
-- key is saved without opening it.
CREATE TABLE judge_key (
  id TEXT PRIMARY KEY CHECK (id = 'gemini'),
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  last4 TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
