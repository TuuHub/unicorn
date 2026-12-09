-- ADR-0057 / Memory v4: atomic, bi-temporal, evidence-grounded entries with hybrid search support.
--
-- Every fact the agent keeps is one row with a stable id ("m_3f9a1c2b"), so an agent edits,
-- merges, supersedes, or forgets exactly the entry it means by id. Deletes are soft, superseded
-- entries keep their validity window (valid_from / valid_to / superseded_by), and every change
-- appends a memory_history row.
--
-- agent_notes is left in place, read-only, as the rollback copy of memory v2.

CREATE TABLE memory_items (
  id TEXT PRIMARY KEY,
  store TEXT NOT NULL CHECK (store IN ('user', 'notes', 'term', 'corrections')),
  content TEXT NOT NULL,
  course TEXT,                      -- unit code the entry is about (FIT3171), for retrieval
  importance INTEGER NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
  expires_at TEXT,                  -- a follow-up that stops being true on a date
  evidence TEXT,                    -- primary "source:item_id" of the synced item it rests on
  tags_json TEXT NOT NULL DEFAULT '[]', -- optional bilingual/synonym search tags
  position REAL NOT NULL,           -- order inside the store; an edit keeps its place
  author TEXT NOT NULL DEFAULT 'agent' CHECK (author IN ('user', 'agent', 'unicorn')),
  actor TEXT,                       -- client that wrote it ("Claude", "ChatGPT") when known
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  content_verified_at TEXT,         -- last time content was written or confirmed (metadata edits do not bump this)
  valid_from TEXT,                  -- bi-temporal validity start
  valid_to TEXT,                    -- bi-temporal validity end (set on supersede/delete)
  superseded_by TEXT,               -- id of the newer entry that replaced this fact
  last_used_at TEXT,                -- last time a high-confidence search surfaced it
  use_count INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT
);

CREATE INDEX memory_items_store_idx ON memory_items (store, deleted_at, position);
CREATE INDEX memory_items_course_idx ON memory_items (course) WHERE deleted_at IS NULL;
CREATE INDEX memory_items_evidence_idx ON memory_items (evidence) WHERE evidence IS NOT NULL;
CREATE INDEX memory_items_superseded_idx ON memory_items (superseded_by) WHERE superseded_by IS NOT NULL;

-- N:M evidence links so one memory entry can rest on multiple synced items (e.g. an assessment
-- plus an Ed clarification plus an extension email).
CREATE TABLE memory_evidence (
  memory_id TEXT NOT NULL,
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  PRIMARY KEY (memory_id, source, item_id)
);

CREATE INDEX memory_evidence_item_idx ON memory_evidence (source, item_id);

-- Optional dense embeddings for hybrid lexical + vector RRF retrieval (populated only when an
-- embedder such as Cloudflare Workers AI bge-m3 or local ONNX is configured).
CREATE TABLE memory_embeddings (
  memory_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vector_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- One version stamp per store: optimistic concurrency for whole-store writers (TERM, remember).
CREATE TABLE memory_stores (
  store TEXT PRIMARY KEY,
  updated_at TEXT NOT NULL
);

-- Every add, edit, delete, restore, and supersede of one entry, newest last.
CREATE TABLE memory_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  store TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('add', 'edit', 'delete', 'restore', 'supersede')),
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
-- whole sentence as one token. Tags are indexed alongside content and course.
CREATE VIRTUAL TABLE memory_items_fts USING fts5(
  content,
  course,
  tags_json,
  content = 'memory_items',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

CREATE TRIGGER memory_items_fts_insert AFTER INSERT ON memory_items BEGIN
  INSERT INTO memory_items_fts(rowid, content, course, tags_json) VALUES (new.rowid, new.content, new.course, new.tags_json);
END;

CREATE TRIGGER memory_items_fts_delete AFTER DELETE ON memory_items BEGIN
  INSERT INTO memory_items_fts(memory_items_fts, rowid, content, course, tags_json) VALUES ('delete', old.rowid, old.content, old.course, old.tags_json);
END;

CREATE TRIGGER memory_items_fts_update AFTER UPDATE OF content, course, tags_json ON memory_items BEGIN
  INSERT INTO memory_items_fts(memory_items_fts, rowid, content, course, tags_json) VALUES ('delete', old.rowid, old.content, old.course, old.tags_json);
  INSERT INTO memory_items_fts(rowid, content, course, tags_json) VALUES (new.rowid, new.content, new.course, new.tags_json);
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
INSERT INTO memory_items (id, store, content, course, importance, position, author, created_at, updated_at, content_verified_at, valid_from)
SELECT 'm_' || lower(hex(randomblob(4))),
       store,
       entry,
       NULL,
       CASE store WHEN 'user' THEN 4 WHEN 'corrections' THEN 5 ELSE 3 END,
       n,
       CASE store WHEN 'term' THEN 'unicorn' WHEN 'corrections' THEN 'user' ELSE 'agent' END,
       updated_at,
       updated_at,
       updated_at,
       updated_at
FROM split
WHERE entry IS NOT NULL AND entry <> '';

INSERT INTO memory_stores (store, updated_at)
SELECT domain, updated_at FROM agent_notes WHERE domain IN ('user', 'notes', 'term', 'corrections');

INSERT INTO memory_history (item_id, store, op, after_json, author, via, reason, at)
SELECT id, store, 'add', json_object('content', content), author, 'migration', 'Split from memory v2', created_at
FROM memory_items;
