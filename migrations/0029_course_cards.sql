-- Course cards (ADR-0070): what an agent should know about each unit before it works on it, and a
-- small profile that follows the student across agents. Every fact carries its value, the
-- source's own words and link, and a status: an agent proposes, the student confirms on the
-- panel. Facts unicorn detects from synced items are computed on read, not stored here; a row
-- here is either an agent's proposal or the student's decision.

CREATE TABLE card_facts (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,               -- a unit code (FIT2004) or 'profile'
  field TEXT NOT NULL,               -- sources, grades_in, ai_policy, ai_policy:<assessment>, convention, or a profile key
  value TEXT NOT NULL,
  quote TEXT,                        -- the source's own words the value rests on
  source_url TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('agent', 'student')),
  status TEXT NOT NULL CHECK (status IN ('proposed', 'confirmed', 'rejected')),
  author TEXT,                       -- the client that proposed it, for the panel
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX card_facts_scope_idx ON card_facts (scope, field, status, created_at);
CREATE INDEX card_facts_status_idx ON card_facts (status, created_at);

-- The Monash handbook entry of a unit for one year, parsed from the public page and kept as the
-- page said it. Fetched once a year per unit; a failed fetch is kept too, so it is not retried
-- every hour.
CREATE TABLE handbook_units (
  code TEXT NOT NULL,
  year INTEGER NOT NULL,
  url TEXT NOT NULL,
  ok INTEGER NOT NULL,
  data_json TEXT,
  error TEXT,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (code, year)
);
