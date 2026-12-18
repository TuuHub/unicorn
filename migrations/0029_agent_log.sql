-- What the student's agent did through the campus pass, what unicorn woke it for, and the actions
-- waiting for the student's approval (src/pass/agent-log.ts). Pruned after 60 days, except rows
-- still waiting.
CREATE TABLE agent_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('read', 'act', 'wake')),
  tool TEXT NOT NULL,
  action TEXT,
  path TEXT,
  source TEXT,
  unit TEXT,
  args_json TEXT,
  status TEXT NOT NULL,
  result_text TEXT,
  actor TEXT,
  via TEXT,
  decided_at TEXT,
  -- The full arguments of an action waiting for approval, file bytes included; cleared once decided.
  payload_json TEXT
);

CREATE INDEX agent_log_at_idx ON agent_log(at DESC);
CREATE INDEX agent_log_pending_idx ON agent_log(status) WHERE status = 'pending';
