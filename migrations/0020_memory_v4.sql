-- Memory v4 (ADR-0057): bi-temporal, multi-evidence entries with search tags, on top of 0019.
--
-- 0019 is already applied in deployed databases, so these changes go here rather than into it:
-- search tags, a content-verified clock that metadata edits do not move, a validity window and
-- supersede link, N:M evidence, optional embeddings, and a 'supersede' history op.

ALTER TABLE memory_items ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE memory_items ADD COLUMN content_verified_at TEXT;
ALTER TABLE memory_items ADD COLUMN valid_from TEXT;
ALTER TABLE memory_items ADD COLUMN valid_to TEXT;
ALTER TABLE memory_items ADD COLUMN superseded_by TEXT;

UPDATE memory_items SET content_verified_at = updated_at, valid_from = created_at;
UPDATE memory_items SET valid_to = deleted_at WHERE deleted_at IS NOT NULL;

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

INSERT OR IGNORE INTO memory_evidence (memory_id, source, item_id)
SELECT id, substr(evidence, 1, instr(evidence, ':') - 1), substr(evidence, instr(evidence, ':') + 1)
FROM memory_items
WHERE evidence IS NOT NULL AND instr(evidence, ':') > 1;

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

-- SQLite cannot alter a CHECK constraint: rebuild memory_history to allow 'supersede'.
CREATE TABLE memory_history_v4 (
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

INSERT INTO memory_history_v4 (seq, item_id, store, op, before_json, after_json, author, actor, via, reason, at)
SELECT seq, item_id, store, op, before_json, after_json, author, actor, via, reason, at FROM memory_history;

DROP TABLE memory_history;
ALTER TABLE memory_history_v4 RENAME TO memory_history;
CREATE INDEX memory_history_item_idx ON memory_history (item_id, seq);

-- Tags are indexed alongside content and course: rebuild the FTS table and its triggers.
DROP TRIGGER memory_items_fts_insert;
DROP TRIGGER memory_items_fts_delete;
DROP TRIGGER memory_items_fts_update;
DROP TABLE memory_items_fts;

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

INSERT INTO memory_items_fts(memory_items_fts) VALUES ('rebuild');
