-- The student's own page, /me (src/me.ts): preferences, goals, teammates, this week's plan and
-- notes, in one Markdown text that they and their agents edit. Every change adds a row, so any of
-- them can be taken back; the newest row is the page.
CREATE TABLE me_page (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content TEXT NOT NULL,
  -- "you" for the panel, otherwise the agent's app name.
  author TEXT NOT NULL,
  -- "tick": only a task's checkbox changed. Ticks in a row keep one row.
  kind TEXT NOT NULL DEFAULT 'edit' CHECK (kind IN ('edit', 'tick')),
  created_at TEXT NOT NULL
);

-- Gmail, Canvas and the custom sources are gone (src/sources.ts): what they brought in leaves the
-- panel. The rows stay.
UPDATE items SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE archived_at IS NULL AND source NOT IN ('campus-moodle', 'campus-ed', 'campus-ontrack');
