-- ADR-0061: the notebook. Many notes, written by the student or an agent; a note marked
-- for_agent is a message the student left for their agent, answered with reply.
CREATE TABLE notebook (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  author TEXT NOT NULL DEFAULT 'you',
  for_agent INTEGER NOT NULL DEFAULT 0,
  reply TEXT,
  replied_by TEXT,
  replied_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE INDEX notebook_live ON notebook (archived_at, pinned DESC, updated_at DESC);
