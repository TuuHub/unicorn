-- Memory v5 (ADR-0057, amended): search scores entries in the Worker, so the FTS index is unused.
--
-- 0020_memory_v4 is applied in deployed databases; never edit it. This drops what nothing reads
-- any more: the trigram FTS table over memory_items (with its triggers, which also cost a write on
-- every memory change) and the embeddings table, which no embedder ever filled.

DROP TRIGGER IF EXISTS memory_items_fts_insert;
DROP TRIGGER IF EXISTS memory_items_fts_delete;
DROP TRIGGER IF EXISTS memory_items_fts_update;
DROP TABLE IF EXISTS memory_items_fts;

DROP TABLE IF EXISTS memory_embeddings;
