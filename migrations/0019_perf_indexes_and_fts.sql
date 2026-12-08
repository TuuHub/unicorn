-- Performance indexes, materialized item summary columns, and porter+prefix FTS5.
-- Zero extra databases, 100% view/column contract compatibility.
-- Note: uses SQLite IIF() rather than CASE ... END so statement splitters that
-- track BEGIN/END depth for trigger bodies parse every statement cleanly.

-- --- 1. Materialized columns on items ----------------------------------------
ALTER TABLE items ADD COLUMN due_at TEXT;
ALTER TABLE items ADD COLUMN state;
ALTER TABLE items ADD COLUMN is_staff INTEGER NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN snippet TEXT;
ALTER TABLE items ADD COLUMN content_hash TEXT;
ALTER TABLE items ADD COLUMN cjk_text TEXT;
ALTER TABLE items ADD COLUMN mention_codes TEXT;
ALTER TABLE items ADD COLUMN multi_temporal INTEGER NOT NULL DEFAULT 0;

-- Backfill pre-existing items rows (sets content_hash = '' so v_items uses the
-- materialized columns directly while Kernel.ingest still runs an exact diff and
-- backfills content_hash + cjk_text on next ingest; CJK queries also run a
-- one-time lazy backfill via idx_items_cjk_pending).
-- is_staff bitmask: bit 0 (1) = author facet with teaching-staff role (matching
-- original 0013 v_items.staff semantics); bit 1 (2) = announcement or pinned
-- discussion thread (used by DoorRepository summary staff flag).
UPDATE items SET
  due_at = (
    SELECT IIF(
      strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))) IS NOT NULL,
      strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))),
      json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))
    )
    FROM facets f, json_each(f.capabilities_json) b
    WHERE f.source = items.source AND f.item_id = items.item_id
      AND json_extract(b.value, '$.primitive') = 'temporal'
      AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) IS NOT NULL
      AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) != ''
    ORDER BY IIF(
      f.type = 'deadline'
        OR lower(json_extract(b.value, '$.name')) LIKE '%deadline%'
        OR lower(json_extract(b.value, '$.name')) LIKE '%due%'
        OR lower(json_extract(b.value, '$.field')) LIKE '%due%',
      0,
      1
    ), f.type
    LIMIT 1
  ),
  multi_temporal = IIF(
    (
      SELECT COUNT(*)
      FROM facets f, json_each(f.capabilities_json) b
      WHERE f.source = items.source AND f.item_id = items.item_id
        AND json_extract(b.value, '$.primitive') = 'temporal'
        AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) IS NOT NULL
        AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) != ''
    ) > 1,
    1,
    0
  ),
  state = (
    SELECT json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))
    FROM facets f, json_each(f.capabilities_json) b
    WHERE f.source = items.source AND f.item_id = items.item_id
      AND json_extract(b.value, '$.primitive') = 'state'
      AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) IS NOT NULL
    ORDER BY f.type
    LIMIT 1
  ),
  is_staff = (
    IIF(
      EXISTS (
        SELECT 1 FROM facets a
        WHERE a.source = items.source AND a.item_id = items.item_id AND a.type = 'author'
          AND lower(json_extract(a.data_json, '$.authorRole')) IN ('admin', 'tutor', 'staff', 'instructor', 'teacher', 'ta')
      ),
      1,
      0
    )
    + IIF(
      json_extract(items.raw_json, '$.type') = 'announcement'
      OR EXISTS (
        SELECT 1 FROM facets d
        WHERE d.source = items.source AND d.item_id = items.item_id AND d.type = 'discussion-state'
          AND json_extract(d.data_json, '$.pinStatus') = 'pinned'
      ),
      2,
      0
    )
  ),
  snippet = IIF(
    items.body IS NULL OR trim(replace(replace(replace(items.body, char(13), ' '), char(10), ' '), char(9), ' ')) = '',
    NULL,
    IIF(
      length(trim(replace(replace(replace(items.body, char(13), ' '), char(10), ' '), char(9), ' '))) > 240,
      substr(trim(replace(replace(replace(items.body, char(13), ' '), char(10), ' '), char(9), ' ')), 1, 239) || '…',
      trim(replace(replace(replace(items.body, char(13), ' '), char(10), ' '), char(9), ' '))
    )
  ),
  mention_codes = (
    WITH raw_codes AS (
      SELECT
        upper(trim(c.value)) AS u,
        replace(replace(upper(trim(c.value)), '_', ' '), '-', ' ') AS sep
      FROM facets men, json_each(men.data_json, '$.codes') c
      WHERE men.source = items.source AND men.item_id = items.item_id
        AND men.type = 'course-mention'
        AND typeof(c.value) = 'text' AND trim(c.value) != ''
    ),
    split_codes AS (
      SELECT
        u,
        IIF(instr(sep, ' ') > 0, substr(sep, 1, instr(sep, ' ') - 1), sep) AS t1,
        IIF(instr(sep, ' ') > 0, ltrim(substr(sep, instr(sep, ' ') + 1)), '') AS rest
      FROM raw_codes
    ),
    tok2 AS (
      SELECT
        u,
        t1,
        IIF(instr(rest, ' ') > 0, substr(rest, 1, instr(rest, ' ') - 1), rest) AS t2
      FROM split_codes
    ),
    norm_codes AS (
      SELECT IIF(
        t1 GLOB '[A-Z][A-Z]*' AND NOT (t1 GLOB '*[0-9]*') AND t2 GLOB '[0-9][0-9][0-9]*',
        t1 || t2,
        IIF(t1 GLOB '[A-Z][A-Z]*[0-9][0-9][0-9]*', t1, u)
      ) AS code
      FROM tok2
    )
    SELECT '|' || replace(group_concat(DISTINCT code), ',', '|') || '|'
    FROM norm_codes
  ),
  content_hash = ''
WHERE content_hash IS NULL;

-- --- 2. Critical covering & partial indexes ----------------------------------
CREATE INDEX IF NOT EXISTS idx_facets_type_source_item ON facets(type, source, item_id);

CREATE INDEX IF NOT EXISTS idx_items_due_active
  ON items(due_at)
  WHERE archived_at IS NULL AND due_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_items_unmaterialized
  ON items(source, item_id)
  WHERE archived_at IS NULL AND content_hash IS NULL;

CREATE INDEX IF NOT EXISTS idx_items_multi_temporal
  ON items(source, item_id)
  WHERE archived_at IS NULL AND (multi_temporal = 1 OR content_hash IS NULL);

CREATE INDEX IF NOT EXISTS idx_items_cjk_pending
  ON items(source, item_id)
  WHERE cjk_text IS NULL;

CREATE INDEX IF NOT EXISTS idx_items_cjk_overflow
  ON items(timestamp DESC)
  WHERE archived_at IS NULL AND (cjk_text IS NULL OR length(cjk_text) >= 3999);

CREATE INDEX IF NOT EXISTS idx_items_active_ts
  ON items(timestamp DESC)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_items_course_ts
  ON items(course, timestamp DESC)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_items_course_bucket_ts
  ON items(course, bucket, timestamp DESC)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_items_course_unlabeled
  ON items(course, timestamp DESC)
  WHERE archived_at IS NULL AND bucket IS NULL;

CREATE INDEX IF NOT EXISTS idx_items_mentions_unlabeled
  ON items(timestamp DESC)
  WHERE archived_at IS NULL AND bucket IS NULL AND mention_codes IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_items_bucket_ts
  ON items(bucket, timestamp DESC)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_items_bucket_course_due
  ON items(bucket, course, due_at, content_hash)
  WHERE archived_at IS NULL AND bucket IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_items_source_kind_ts
  ON items(source, kind, timestamp DESC)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_changes_created_at ON changes(created_at);
CREATE INDEX IF NOT EXISTS idx_changes_type_seq ON changes(type, seq DESC);
CREATE INDEX IF NOT EXISTS idx_changes_type_created_seq ON changes(type, created_at, seq DESC);

CREATE INDEX IF NOT EXISTS idx_briefs_created_at ON briefs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_briefs_kind_created ON briefs(kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_log_kind_at ON activity_log(kind, at);

CREATE INDEX IF NOT EXISTS idx_relations_from ON relations(from_source, from_item_id);
CREATE INDEX IF NOT EXISTS idx_relations_to ON relations(to_source, to_item_id);
CREATE INDEX IF NOT EXISTS idx_relations_type ON relations(type);

CREATE INDEX IF NOT EXISTS idx_notification_marks_created ON notification_marks(created_at);

-- --- 3. Views backed by materialized columns (zero correlated json_each) -----
DROP VIEW IF EXISTS v_buckets;
DROP VIEW IF EXISTS v_upcoming;
DROP VIEW IF EXISTS v_items;

-- For items written via D1ItemStore (or backfilled above), content_hash is
-- non-null so IIF short-circuits straight to the materialized columns without
-- touching facets. Raw SQL inserts that bypass D1ItemStore leave content_hash
-- NULL and fall back seamlessly to the facet subqueries. `staff` preserves the
-- original 0013 author-role semantics in both branches via `(i.is_staff & 1)`.
CREATE VIEW v_items AS
SELECT
  i.source,
  i.item_id,
  i.kind,
  i.title,
  i.url,
  i.timestamp,
  i.body,
  i.course,
  i.bucket,
  i.topic,
  i.labeled_by,
  IIF(
    i.content_hash IS NOT NULL,
    i.due_at,
    (
      SELECT IIF(
        strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))) IS NOT NULL,
        strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))),
        json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))
      )
      FROM facets f, json_each(f.capabilities_json) b
      WHERE f.source = i.source AND f.item_id = i.item_id
        AND json_extract(b.value, '$.primitive') = 'temporal'
        AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) IS NOT NULL
        AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) != ''
      ORDER BY f.type
      LIMIT 1
    )
  ) AS due_at,
  IIF(
    i.content_hash IS NOT NULL,
    i.state,
    (
      SELECT json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))
      FROM facets f, json_each(f.capabilities_json) b
      WHERE f.source = i.source AND f.item_id = i.item_id
        AND json_extract(b.value, '$.primitive') = 'state'
        AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) IS NOT NULL
      ORDER BY f.type
      LIMIT 1
    )
  ) AS state,
  IIF(
    i.content_hash IS NOT NULL,
    (i.is_staff & 1),
    EXISTS (
      SELECT 1 FROM facets a
      WHERE a.source = i.source AND a.item_id = i.item_id AND a.type = 'author'
        AND lower(json_extract(a.data_json, '$.authorRole')) IN ('admin', 'tutor', 'staff', 'instructor', 'teacher', 'ta')
    )
  ) AS staff
FROM items i
WHERE i.archived_at IS NULL;

-- Uses idx_items_due_active for materialized rows + idx_items_unmaterialized
-- (empty in production) so raw SQL inserts without content_hash still appear.
CREATE VIEW v_upcoming AS
SELECT
  i.source,
  i.item_id,
  i.kind,
  i.title,
  i.url,
  i.timestamp,
  i.body,
  i.course,
  i.bucket,
  i.topic,
  i.labeled_by,
  i.due_at,
  i.state,
  (i.is_staff & 1) AS staff
FROM items i
WHERE i.archived_at IS NULL
  AND i.content_hash IS NOT NULL
  AND i.due_at IS NOT NULL
  AND i.due_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
UNION ALL
SELECT
  v.source,
  v.item_id,
  v.kind,
  v.title,
  v.url,
  v.timestamp,
  v.body,
  v.course,
  v.bucket,
  v.topic,
  v.labeled_by,
  v.due_at,
  v.state,
  v.staff
FROM (
  SELECT
    i.source,
    i.item_id,
    i.kind,
    i.title,
    i.url,
    i.timestamp,
    i.body,
    i.course,
    i.bucket,
    i.topic,
    i.labeled_by,
    (
      SELECT IIF(
        strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))) IS NOT NULL,
        strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))),
        json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))
      )
      FROM facets f, json_each(f.capabilities_json) b
      WHERE f.source = i.source AND f.item_id = i.item_id
        AND json_extract(b.value, '$.primitive') = 'temporal'
        AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) IS NOT NULL
        AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) != ''
      ORDER BY f.type
      LIMIT 1
    ) AS due_at,
    (
      SELECT json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))
      FROM facets f, json_each(f.capabilities_json) b
      WHERE f.source = i.source AND f.item_id = i.item_id
        AND json_extract(b.value, '$.primitive') = 'state'
        AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) IS NOT NULL
      ORDER BY f.type
      LIMIT 1
    ) AS state,
    EXISTS (
      SELECT 1 FROM facets a
      WHERE a.source = i.source AND a.item_id = i.item_id AND a.type = 'author'
        AND lower(json_extract(a.data_json, '$.authorRole')) IN ('admin', 'tutor', 'staff', 'instructor', 'teacher', 'ta')
    ) AS staff
  FROM items i
  WHERE i.archived_at IS NULL AND i.content_hash IS NULL
) v
WHERE v.due_at IS NOT NULL
  AND v.due_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days');

-- Uses idx_items_bucket_course_due covering index directly, with fallback for
-- raw SQL inserts where content_hash IS NULL.
CREATE VIEW v_buckets AS
SELECT
  i.bucket,
  i.course,
  COUNT(*) AS item_count,
  MIN(
    IIF(
      i.content_hash IS NOT NULL,
      i.due_at,
      (
        SELECT IIF(
          strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))) IS NOT NULL,
          strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))),
          json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))
        )
        FROM facets f, json_each(f.capabilities_json) b
        WHERE f.source = i.source AND f.item_id = i.item_id
          AND json_extract(b.value, '$.primitive') = 'temporal'
          AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) IS NOT NULL
          AND json_extract(f.data_json, '$.' || json_extract(b.value, '$.field')) != ''
        ORDER BY f.type
        LIMIT 1
      )
    )
  ) AS next_due
FROM items i
WHERE i.archived_at IS NULL
  AND i.bucket IS NOT NULL
GROUP BY i.bucket, i.course;

-- --- 4. Rebuild items_fts with porter stemmer, prefix index, course & topic --
DROP TRIGGER IF EXISTS items_fts_insert;
DROP TRIGGER IF EXISTS items_fts_delete;
DROP TRIGGER IF EXISTS items_fts_update;
DROP TABLE IF EXISTS items_fts;

CREATE VIRTUAL TABLE items_fts USING fts5(
  title,
  body,
  course,
  topic,
  cjk_text,
  content='items',
  content_rowid='rowid',
  tokenize='porter unicode61',
  prefix='2 3'
);

CREATE TRIGGER items_fts_insert AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, title, body, course, topic, cjk_text)
  VALUES (new.rowid, new.title, new.body, new.course, new.topic, new.cjk_text);
END;

CREATE TRIGGER items_fts_delete AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, body, course, topic, cjk_text)
  VALUES ('delete', old.rowid, old.title, old.body, old.course, old.topic, old.cjk_text);
END;

-- Only reindex when one of the five indexed columns actually changes;
-- bucket/labeled_by/sync-only writes stay completely quiet.
CREATE TRIGGER items_fts_update AFTER UPDATE OF title, body, course, topic, cjk_text ON items
WHEN old.title IS NOT new.title
  OR old.body IS NOT new.body
  OR old.course IS NOT new.course
  OR old.topic IS NOT new.topic
  OR old.cjk_text IS NOT new.cjk_text
BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, body, course, topic, cjk_text)
  VALUES ('delete', old.rowid, old.title, old.body, old.course, old.topic, old.cjk_text);
  INSERT INTO items_fts(rowid, title, body, course, topic, cjk_text)
  VALUES (new.rowid, new.title, new.body, new.course, new.topic, new.cjk_text);
END;

INSERT INTO items_fts(items_fts) VALUES('rebuild');
