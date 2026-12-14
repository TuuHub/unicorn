-- Storage for unicorn senses: full text of teaching-staff replies on forum threads, and
-- versioned files attached to items (such as Moodle assignment spec files) tracked by content hash.

CREATE TABLE staff_replies (
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  reply_index INTEGER NOT NULL,
  author TEXT,
  role TEXT,
  at TEXT NOT NULL,
  body TEXT NOT NULL,
  endorsed INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (source, item_id, reply_index),
  FOREIGN KEY (source, item_id) REFERENCES items(source, item_id) ON DELETE CASCADE
);
CREATE INDEX staff_replies_item_at_idx ON staff_replies (source, item_id, at);
CREATE INDEX staff_replies_seen_idx ON staff_replies (first_seen_at);

CREATE TABLE item_files (
  file_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT,
  mime_type TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  content_text TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (file_id, version),
  FOREIGN KEY (source, item_id) REFERENCES items(source, item_id) ON DELETE CASCADE
);
CREATE INDEX item_files_parent_idx ON item_files (source, item_id, file_id, version DESC);
CREATE INDEX item_files_hash_idx ON item_files (file_id, content_hash);
