-- ADR-0057: memory is a set of atomic entries, not four Markdown notes.
--
-- Every fact the agent keeps is one row with a stable id ("m_3f9a1c2b"), so an agent edits or
-- forgets exactly the entry it means, by id, and two agents editing different entries never
-- collide. Each row carries what retrieval needs (course, importance, last use) and where it came
-- from (author, client, reason). Deletes are soft and every change is a history row, so the panel
-- can show one entry's whole life and undo any step of it.
--
-- agent_notes is left in place, read-only, as the rollback copy of memory v2.

CREATE TABLE memory_items (
  id TEXT PRIMARY KEY,
  store TEXT NOT NULL CHECK (store IN ('user', 'notes', 'term', 'corrections')),
  content TEXT NOT NULL,
  course TEXT,                      -- unit code the entry is about (FIT3171), for retrieval
  importance INTEGER NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
  expires_at TEXT,                  -- a follow-up that stops being true on a date
  evidence TEXT,                    -- "source:item_id" of the synced item it rests on; a later
                                    -- change to that item marks the entry as possibly stale
  position REAL NOT NULL,           -- order inside the store; an edit keeps its place
  author TEXT NOT NULL DEFAULT 'agent' CHECK (author IN ('user', 'agent', 'unicorn')),
  actor TEXT,                       -- client that wrote it ("Claude", "ChatGPT") when known
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT,                -- last time a search or snapshot surfaced it
  use_count INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT
);

CREATE INDEX memory_items_store_idx ON memory_items (store, deleted_at, position);
CREATE INDEX memory_items_course_idx ON memory_items (course) WHERE deleted_at IS NULL;
CREATE INDEX memory_items_evidence_idx ON memory_items (evidence) WHERE evidence IS NOT NULL;

-- One version stamp per store: optimistic concurrency for whole-store writers (TERM, remember).
CREATE TABLE memory_stores (
  store TEXT PRIMARY KEY,
  updated_at TEXT NOT NULL
);

-- Every add, edit, delete and restore of one entry, newest last.
CREATE TABLE memory_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  store TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('add', 'edit', 'delete', 'restore')),
  before_json TEXT,
  after_json TEXT,
  author TEXT NOT NULL,
  actor TEXT,
  via TEXT,
  reason TEXT,
  at TEXT NOT NULL
);

CREATE INDEX memory_history_item_idx ON memory_history (item_id, seq);

-- Trigram tokenizer: Chinese has no spaces, so the default unicode61 tokenizer would index a
-- whole sentence as one token and "考试" would never match "FIT2004 考试开卷".
CREATE VIRTUAL TABLE memory_items_fts USING fts5(
  content,
  course,
  content = 'memory_items',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

CREATE TRIGGER memory_items_fts_insert AFTER INSERT ON memory_items BEGIN
  INSERT INTO memory_items_fts(rowid, content, course) VALUES (new.rowid, new.content, new.course);
END;

CREATE TRIGGER memory_items_fts_delete AFTER DELETE ON memory_items BEGIN
  INSERT INTO memory_items_fts(memory_items_fts, rowid, content, course) VALUES ('delete', old.rowid, old.content, old.course);
END;

CREATE TRIGGER memory_items_fts_update AFTER UPDATE OF content, course ON memory_items BEGIN
  INSERT INTO memory_items_fts(memory_items_fts, rowid, content, course) VALUES ('delete', old.rowid, old.content, old.course);
  INSERT INTO memory_items_fts(rowid, content, course) VALUES (new.rowid, new.content, new.course);
END;

-- --- Backfill from memory v2 ---------------------------------------------------------------
-- user and notes separate entries with a line holding only "§"; term and corrections are one
-- entry per line. Map the "§" separator to a record separator, then split on it (or on newlines)
-- with a recursive CTE. Ids are random, so they are assigned here once and never change.
WITH RECURSIVE
  source(store, body, updated_at) AS (
    SELECT domain,
           CASE WHEN domain IN ('user', 'notes')
                THEN replace(replace(content, char(13), ''), char(10) || '§' || char(10), char(30)) || char(30)
                ELSE replace(content, char(13), '') || char(10) END,
           updated_at
    FROM agent_notes
    WHERE domain IN ('user', 'notes', 'term', 'corrections')
  ),
  split(store, entry, rest, n, updated_at) AS (
    SELECT store, NULL, body, 0, updated_at FROM source
    UNION ALL
    SELECT store,
           trim(substr(rest, 1, instr(rest, CASE WHEN store IN ('user', 'notes') THEN char(30) ELSE char(10) END) - 1), ' ' || char(9) || char(10)),
           substr(rest, instr(rest, CASE WHEN store IN ('user', 'notes') THEN char(30) ELSE char(10) END) + 1),
           n + 1,
           updated_at
    FROM split
    WHERE rest <> '' AND instr(rest, CASE WHEN store IN ('user', 'notes') THEN char(30) ELSE char(10) END) > 0
  )
INSERT INTO memory_items (id, store, content, course, importance, position, author, created_at, updated_at)
SELECT 'm_' || lower(hex(randomblob(4))),
       store,
       entry,
       NULL,
       CASE store WHEN 'user' THEN 4 WHEN 'corrections' THEN 5 ELSE 3 END,
       n,
       CASE store WHEN 'term' THEN 'unicorn' WHEN 'corrections' THEN 'user' ELSE 'agent' END,
       updated_at,
       updated_at
FROM split
WHERE entry IS NOT NULL AND entry <> '';

INSERT INTO memory_stores (store, updated_at)
SELECT domain, updated_at FROM agent_notes WHERE domain IN ('user', 'notes', 'term', 'corrections');

INSERT INTO memory_history (item_id, store, op, after_json, author, via, reason, at)
SELECT id, store, 'add', json_object('content', content), author, 'migration', 'Split from memory v2', created_at
FROM memory_items;
