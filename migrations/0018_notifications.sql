-- ADR-0055: deterministic notifications. No model writes them: rules over the `changes` feed and
-- the upcoming deadlines pick what to say, one message per sync cycle, delivered through the
-- channels the user configured in the panel.

-- One row per configured channel ('ntfy' | 'telegram' | 'discord' | 'email' | 'webpush-vapid').
-- The fields are AES-GCM encrypted with the same key as source credentials (ADR-0039), because
-- they are bearer secrets (bot tokens, webhook URLs, API keys, the VAPID private key).
CREATE TABLE notification_channels (
  id TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Browser Web Push subscriptions, one per browser that pressed "Turn on" in the panel.
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL,
  last_ok_at TEXT
);

-- The outbox: one row per message per channel. `id` is the idempotency key, so a cycle that
-- runs twice over the same changes enqueues nothing new, and a channel never gets the same
-- message twice.
CREATE TABLE notification_outbox (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE INDEX notification_outbox_due ON notification_outbox (status, next_attempt_at);
CREATE INDEX notification_outbox_created ON notification_outbox (created_at);

-- Keys of things already announced (a reminder threshold for one deadline, a sync failure), so
-- an hourly cycle does not repeat them. Pruned after 60 days.
CREATE TABLE notification_marks (
  key TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
