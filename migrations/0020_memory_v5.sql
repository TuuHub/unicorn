-- Memory v5 (ADR-0057, amended): what 0019 grew into after it had already been applied.
--
-- 0019 is frozen as it shipped (production and the demo applied it on 2026-12-08, and wrangler
-- tracks migrations by file name, so an edit to 0019 would never reach them). Everything the
-- entry model gained since lives here:
--
--   - content_verified_at: when the text was last written or confirmed. Staleness compares
--     evidence changes against it, so a metadata-only patch (importance, expiry) no longer
--     clears MAY BE STALE.
--   - valid_from / valid_to / superseded_by: a superseded or merged entry keeps when it held
--     and which entry replaced it.
--   - tags_json: search tags the writing agent adds (usually the other language's words), so a
--     Chinese query finds an English entry without unicorn running a model.
--   - memory_evidence: an entry can rest on several synced items.
--   - memory_history accepts op = 'supersede'.
--
-- The trigram FTS index from 0019 is dropped: memory search scores the store in memory (it holds
-- at most a few hundred short entries), so the index was written on every change and never read.

ALTER TABLE memory_items ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE memory_items ADD COLUMN content_verified_at TEXT;
ALTER TABLE memory_items ADD COLUMN valid_from TEXT;
ALTER TABLE memory_items ADD COLUMN valid_to TEXT;
ALTER TABLE memory_items ADD COLUMN superseded_by TEXT;

UPDATE memory_items SET content_verified_at = updated_at, valid_from = created_at;
UPDATE memory_items SET valid_to = deleted_at WHERE deleted_at IS NOT NULL;

CREATE INDEX memory_items_superseded_idx ON memory_items (superseded_by) WHERE superseded_by IS NOT NULL;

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

-- SQLite cannot alter a CHECK constraint: rebuild memory_history with 'supersede' allowed,
-- keeping every row and its seq.
CREATE TABLE memory_history_v5 (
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

INSERT INTO memory_history_v5 (seq, item_id, store, op, before_json, after_json, author, actor, via, reason, at)
SELECT seq, item_id, store, op, before_json, after_json, author, actor, via, reason, at FROM memory_history;

DROP TABLE memory_history;
ALTER TABLE memory_history_v5 RENAME TO memory_history;
CREATE INDEX memory_history_item_idx ON memory_history (item_id, seq);

DROP TRIGGER IF EXISTS memory_items_fts_insert;
DROP TRIGGER IF EXISTS memory_items_fts_delete;
DROP TRIGGER IF EXISTS memory_items_fts_update;
DROP TABLE IF EXISTS memory_items_fts;
