-- Memory entries lose their agent-rated importance (1-5) for a pin only the user sets
-- (ADR-0057 amendment). Agents rated almost everything 3-5 and did not agree across sessions,
-- so ranking now rests on objective signals: store tier, a pin, due-soon units, recency, use.
--
-- Only importance 5 meant anything to retrieval (it pinned an entry in every snapshot), so those
-- become pins: they are rules CORRECTIONS moved to NOTES, and the few the user marked "never
-- forget" in the panel. The importance column stays, unread, so older code keeps working
-- during a rollout; a later migration can drop it.
ALTER TABLE memory_items ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
UPDATE memory_items SET pinned = 1 WHERE importance = 5;
