-- Perception at ingest (ADR-0067, under the ADR-0034 amendment of 2026-12-14): typed judgments a
-- model made about an item, stored beside it and never written into it. One row per item and
-- question, the latest judgment only. The raw answer and probability are kept so thresholds are
-- applied when reading; judge, model, question_version and content_hash say what produced the row,
-- so a model or question change re-judges items over the next cycles.
CREATE TABLE annotations (
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  probability REAL NOT NULL,
  distribution_json TEXT,
  judge TEXT NOT NULL,
  model TEXT NOT NULL,
  question_version TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  input_tokens INTEGER,
  created_at TEXT NOT NULL,
  PRIMARY KEY (source, item_id, question),
  FOREIGN KEY (source, item_id) REFERENCES items(source, item_id) ON DELETE CASCADE
);
CREATE INDEX annotations_question ON annotations (question, answer);
