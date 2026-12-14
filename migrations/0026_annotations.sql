-- Perception at ingest (ADR-0067, under the ADR-0034 amendment of 2026-12-14): typed judgments a
-- model made about an item, stored beside it and never written into it. One row per item and
-- question, the latest judgment only. The raw answer and probability are kept so thresholds are
-- applied when reading. judge, model, question_version and input_key say what produced the row:
-- input_key fingerprints what the judge was shown (title, body, staff replies' count and the
-- answered state), so a vote or a view does not re-ask, and a new reply or an edit does.
-- checked_at is when the cycle last confirmed the row still matches the item. observed_at is the
-- newest time among the posts the judge read (the opening post and staff replies): a staff reply
-- last week on a thread opened in week 2 is a change from last week.
-- A row whose judge is 'student' is a correction and is never overwritten by a model.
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
  input_key TEXT NOT NULL,
  input_tokens INTEGER,
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (source, item_id, question),
  FOREIGN KEY (source, item_id) REFERENCES items(source, item_id) ON DELETE CASCADE
);
CREATE INDEX annotations_question ON annotations (question, answer);
