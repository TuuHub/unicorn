import { bumpDataEpoch } from "../db-cache";
import { extractMaterializedFields } from "./item-fields";
import type { CapabilityBinding, CommitMutation, Facet, ItemEvent, ItemHashEntry, ItemStore, JsonValue, StoredItem } from "./types";

interface ItemRow {
  source: string;
  item_id: string;
  kind: string;
  title: string;
  timestamp: string;
  url: string | null;
  body: string | null;
  raw_json: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  content_hash?: string | null;
}

interface HashRow {
  source: string;
  item_id: string;
  content_hash: string | null;
  archived_at: string | null;
  topic: string | null;
}

interface FacetRow {
  type: string;
  data_json: string;
  capabilities_json: string;
}

interface BulkFacetRow extends FacetRow {
  source: string;
  item_id: string;
}

export interface ItemKey {
  source: string;
  itemId: string;
}

const FIND_CHUNK_SIZE = 200;
const BATCH_STMT_CHUNK_SIZE = 200;

const UPSERT_ITEM_SQL = `INSERT INTO items (
   source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at,
   due_at, state, is_staff, snippet, content_hash, cjk_text, mention_codes, multi_temporal
 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT (source, item_id) DO UPDATE SET
   kind = excluded.kind,
   title = excluded.title,
   timestamp = excluded.timestamp,
   url = excluded.url,
   body = excluded.body,
   raw_json = excluded.raw_json,
   updated_at = excluded.updated_at,
   archived_at = NULL,
   due_at = excluded.due_at,
   state = excluded.state,
   is_staff = excluded.is_staff,
   snippet = excluded.snippet,
   content_hash = excluded.content_hash,
   cjk_text = excluded.cjk_text,
   mention_codes = excluded.mention_codes,
   multi_temporal = excluded.multi_temporal`;

const BACKFILL_MATERIALIZED_SQL = `UPDATE items
 SET due_at = ?, state = ?, is_staff = ?, snippet = ?, content_hash = ?, cjk_text = ?, mention_codes = ?, multi_temporal = ?
 WHERE source = ? AND item_id = ?
   AND (content_hash IS NULL OR content_hash = '')
   AND updated_at = ?
   AND title = ?
   AND COALESCE(body, '') = ?
   AND COALESCE(topic, '') = ?`;

const DELETE_FACETS_SQL = "DELETE FROM facets WHERE source = ? AND item_id = ?";

const INSERT_FACET_SQL = `INSERT INTO facets (source, item_id, type, data_json, capabilities_json)
 VALUES (?, ?, ?, ?, ?)
 ON CONFLICT (source, item_id, type) DO UPDATE SET
   data_json = excluded.data_json,
   capabilities_json = excluded.capabilities_json`;

// Events v2 (ADR-0036): `changes` has no FK to items and is never pruned —
// its `seq` autoincrement is the door's cursor. kind/title/url are the
// item's state at this moment, not looked up later.
const INSERT_CHANGE_SQL = `INSERT INTO changes (
   type, source, item_id, kind, title, url, field, before_json, after_json, topic, created_at
 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export class D1ItemStore implements ItemStore {
  constructor(private readonly db: D1Database) {}

  async find(source: string, itemId: string): Promise<StoredItem | null> {
    const row = await this.db
      .prepare(
        `SELECT source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, archived_at, content_hash
         FROM items
         WHERE source = ? AND item_id = ?`,
      )
      .bind(source, itemId)
      .first<ItemRow>();
    if (!row) {
      return null;
    }

    const facets = await this.db
      .prepare(
        `SELECT type, data_json, capabilities_json
         FROM facets
         WHERE source = ? AND item_id = ?
         ORDER BY type`,
      )
      .bind(source, itemId)
      .all<FacetRow>();

    return parseItem(row, facets.results);
  }

  async findHashes(keys: ItemKey[]): Promise<Map<string, ItemHashEntry>> {
    const map = new Map<string, ItemHashEntry>();
    if (keys.length === 0) {
      return map;
    }
    for (let offset = 0; offset < keys.length; offset += FIND_CHUNK_SIZE) {
      const chunk = keys.slice(offset, offset + FIND_CHUNK_SIZE);
      const rows = await this.db
        .prepare(
          `WITH requested AS (
             SELECT
               json_extract(value, '$.source') AS source,
               json_extract(value, '$.itemId') AS item_id
             FROM json_each(?)
           )
           SELECT i.source, i.item_id, i.content_hash, i.archived_at, i.topic
           FROM requested r
           JOIN items i ON i.source = r.source AND i.item_id = r.item_id`,
        )
        .bind(JSON.stringify(chunk))
        .all<HashRow>();
      for (const row of rows.results) {
        map.set(`${row.source}\u0000${row.item_id}`, {
          contentHash: row.content_hash,
          archivedAt: row.archived_at,
          topic: row.topic,
        });
      }
    }
    return map;
  }

  async findMany(keys: ItemKey[]): Promise<StoredItem[]> {
    if (keys.length === 0) {
      return [];
    }
    const items: StoredItem[] = [];
    for (let offset = 0; offset < keys.length; offset += FIND_CHUNK_SIZE) {
      const chunk = keys.slice(offset, offset + FIND_CHUNK_SIZE);
      const requested = JSON.stringify(chunk);
      const [itemRows, facetRows] = await Promise.all([
        this.db
          .prepare(
            `WITH requested AS (
               SELECT
                 CAST(key AS INTEGER) AS position,
                 json_extract(value, '$.source') AS source,
                 json_extract(value, '$.itemId') AS item_id
               FROM json_each(?)
             )
             SELECT i.*
             FROM requested r
             JOIN items i ON i.source = r.source AND i.item_id = r.item_id
             ORDER BY r.position`,
          )
          .bind(requested)
          .all<ItemRow>(),
        this.db
          .prepare(
            `WITH requested AS (
               SELECT
                 CAST(key AS INTEGER) AS position,
                 json_extract(value, '$.source') AS source,
                 json_extract(value, '$.itemId') AS item_id
               FROM json_each(?)
             )
             SELECT f.source, f.item_id, f.type, f.data_json, f.capabilities_json
             FROM requested r
             JOIN facets f ON f.source = r.source AND f.item_id = r.item_id
             ORDER BY r.position, f.type`,
          )
          .bind(requested)
          .all<BulkFacetRow>(),
      ]);
      const facetsByItem = new Map<string, FacetRow[]>();
      for (const row of facetRows.results) {
        const key = `${row.source}\u0000${row.item_id}`;
        let facets = facetsByItem.get(key);
        if (!facets) {
          facets = [];
          facetsByItem.set(key, facets);
        }
        facets.push(row);
      }
      for (const row of itemRows.results) {
        items.push(parseItem(row, facetsByItem.get(`${row.source}\u0000${row.item_id}`) ?? []));
      }
    }
    return items;
  }

  async commit(item: StoredItem, events: ItemEvent[]): Promise<void> {
    await this.commitBatch([{ item, events }]);
  }

  async commitBatch(mutations: CommitMutation[]): Promise<void> {
    if (mutations.length === 0) {
      return;
    }
    const upsertStmt = this.db.prepare(UPSERT_ITEM_SQL);
    const backfillStmt = this.db.prepare(BACKFILL_MATERIALIZED_SQL);
    const deleteFacetsStmt = this.db.prepare(DELETE_FACETS_SQL);
    const insertFacetStmt = this.db.prepare(INSERT_FACET_SQL);
    const insertChangeStmt = this.db.prepare(INSERT_CHANGE_SQL);

    let batch: D1PreparedStatement[] = [];
    const flush = async () => {
      if (batch.length > 0) {
        await this.db.batch(batch);
        batch = [];
      }
    };

    for (const mutation of mutations) {
      const { item, events, contentHash, topic, backfillOnly } = mutation;
      if (backfillOnly && contentHash) {
        if (batch.length > 0 && batch.length + 1 > BATCH_STMT_CHUNK_SIZE) {
          await flush();
        }
        const fields = extractMaterializedFields(item, contentHash, true, topic);
        batch.push(
          backfillStmt.bind(
            fields.dueAt,
            fields.state,
            fields.isStaff,
            fields.snippet,
            fields.contentHash,
            fields.cjkText,
            fields.mentionCodes,
            fields.multiTemporal,
            item.source,
            item.id,
            item.updatedAt,
            item.title,
            item.body ?? "",
            topic ?? "",
          ),
        );
        continue;
      }
      const fields = extractMaterializedFields(item, contentHash, contentHash !== undefined, topic);
      const needed = 1 + 1 + item.facets.length + events.length;
      if (batch.length > 0 && batch.length + needed > BATCH_STMT_CHUNK_SIZE) {
        await flush();
      }

      batch.push(
        upsertStmt.bind(
          item.source,
          item.id,
          item.kind,
          item.title,
          item.timestamp,
          item.url ?? null,
          item.body ?? null,
          JSON.stringify(item.raw ?? null),
          item.createdAt,
          item.updatedAt,
          fields.dueAt,
          fields.state,
          fields.isStaff,
          fields.snippet,
          fields.contentHash,
          fields.cjkText,
          fields.mentionCodes,
          fields.multiTemporal,
        ),
      );

      // Always rewrite facets atomically alongside the item upsert so concurrent
      // ingests can never leave materialized columns contradicting stored facets.
      batch.push(deleteFacetsStmt.bind(item.source, item.id));
      for (const facet of item.facets) {
        batch.push(
          insertFacetStmt.bind(
            item.source,
            item.id,
            facet.type,
            JSON.stringify(facet.data),
            JSON.stringify(facet.capabilities),
          ),
        );
      }

      for (const event of events) {
        batch.push(
          insertChangeStmt.bind(
            event.type,
            event.source,
            event.itemId,
            event.kind,
            event.title,
            event.url,
            event.field,
            event.before === null ? null : JSON.stringify(event.before),
            event.after === null ? null : JSON.stringify(event.after),
            event.topic,
            event.createdAt,
          ),
        );
      }
    }

    await flush();
    bumpDataEpoch(this.db);
  }
}

function parseItem(row: ItemRow, facets: FacetRow[]): StoredItem {
  return {
    id: row.item_id,
    source: row.source,
    kind: row.kind,
    title: row.title,
    timestamp: row.timestamp,
    ...(row.url ? { url: row.url } : {}),
    ...(row.body ? { body: row.body } : {}),
    raw: parseJson<JsonValue>(row.raw_json),
    facets: facets.map(parseFacet),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
    ...(row.content_hash !== undefined ? { contentHash: row.content_hash } : {}),
  };
}

function parseFacet(row: FacetRow): Facet {
  return {
    type: row.type,
    data: parseJson<Record<string, JsonValue>>(row.data_json),
    capabilities: parseJson<CapabilityBinding[]>(row.capabilities_json),
  };
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}
