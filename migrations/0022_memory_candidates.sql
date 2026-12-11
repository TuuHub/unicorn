-- Habits unicorn noticed in what the student does, waiting for their yes or no (ADR-0058).
--
-- A candidate is not memory: search, the snapshot, consolidation and staleness only ever see
-- memory_items. When the student accepts one it is written through writeMemory, so it gets an
-- id, history and the panel's undo; memory_id points at that entry. A rejected candidate stays
-- as a row so the same pattern is not offered again.
--
-- rule_key names the pattern ("deadline.hide:FIT2004:attendance week #"). Rules proposed by a
-- connected agent use "agent:<hash of content>". rule_json holds what the panel needs to act on
-- an accepted rule (for deadline.hide: course and title stem), so turning the memory entry off
-- also turns the rule off.
CREATE TABLE memory_candidates (
  id TEXT PRIMARY KEY,                 -- c_xxxxxxxx
  rule_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,                  -- 'deadline.hide' | 'deadline.done' | 'plan.rhythm' | 'agent'
  target TEXT NOT NULL,                -- memory target it is written to on accept
  content TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]', -- ["source:item_id", ...]
  rule_json TEXT,
  count INTEGER NOT NULL DEFAULT 0,    -- how many actions back it
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'accepted' | 'rejected'
  proposed_by TEXT NOT NULL DEFAULT 'unicorn', -- 'unicorn' or the agent's client name
  memory_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE INDEX memory_candidates_status ON memory_candidates (status, updated_at);
