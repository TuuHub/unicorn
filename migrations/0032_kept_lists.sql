-- Lists the agent opened, as the sites answered them (src/pass/lists.ts): read from here for an
-- hour, and when a site can't be read.
CREATE TABLE kept_lists (
  source TEXT NOT NULL,
  op TEXT NOT NULL,
  -- The Operation's arguments as JSON, keys sorted.
  args TEXT NOT NULL,
  data_json TEXT NOT NULL,
  read_at TEXT NOT NULL,
  fresh_until TEXT NOT NULL,
  -- The hourly sync reads again what was in use lately; the rest goes after a month.
  used_at TEXT NOT NULL,
  PRIMARY KEY (source, op, args)
);
