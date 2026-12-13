// Seeds a real D1/SQLite test database with the Memory v3 eval corpus, realistic change-log
// events (true staleness + archive/restore flaps), and optional background scale notes.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { D1ActivityLog } from "../../src/activity";
import { D1BriefStore } from "../../src/briefs";
import { D1MemoryStore, type MemoryStoreName } from "../../src/memory";
import { createDoorMcpServer } from "../../src/mcp/door";
import { D1DoorRepository } from "../../src/mcp/door-repository";
import { D1SettingsRepository } from "../../src/settings";
import { createTestDb } from "../../tests/support/sqlite-d1";
import { CORPUS_ENTRIES, daysAgoIso, generateBackgroundNotes, MEMORY_EVAL_NOW, type SeedMemoryEntry } from "../cases/memory";

export interface SeededMemoryWorld {
  db: D1Database;
  memory: D1MemoryStore;
  keyToId: Map<string, string>;
  idToKey: Map<string, string>;
  connectDoor: (now?: () => Date) => Promise<{ client: Client; instructions: string; close: () => Promise<void> }>;
}

export async function seedMemoryWorld(options: {
  extraNotes?: number;
  entries?: SeedMemoryEntry[];
  now?: Date;
  wrapDb?: (db: D1Database) => D1Database;
} = {}): Promise<SeededMemoryWorld> {
  const now = options.now ?? MEMORY_EVAL_NOW;
  const rawDb = await createTestDb();
  const db = options.wrapDb ? options.wrapDb(rawDb) : rawDb;
  const entries = [...(options.entries ?? CORPUS_ENTRIES), ...(options.extraNotes ? generateBackgroundNotes(options.extraNotes) : [])];

  const keyToId = new Map<string, string>();
  const idToKey = new Map<string, string>();

  // Group by store and insert with exact historical created_at / updated_at timestamps so recency
  // and staleness math match real multi-week student usage.
  const byStore = new Map<MemoryStoreName, SeedMemoryEntry[]>();
  for (const entry of entries) {
    byStore.set(entry.store, [...(byStore.get(entry.store) ?? []), entry]);
  }

  for (const [storeName, storeEntries] of byStore.entries()) {
    let latest = "1970-01-01T00:00:00.000Z";
    for (const [pos, entry] of storeEntries.entries()) {
      const at = daysAgoIso(entry.daysAgo, now);
      if (at > latest) latest = at;
      const storeClock = new D1MemoryStore(rawDb, () => new Date(at));
      const { items } = await storeClock.commit(
        storeName,
        [
          ...(await storeClock.items(storeName)).map((existing) => ({
            id: existing.id,
            content: existing.content,
            course: existing.course,
            pinned: existing.pinned,
            expiresAt: existing.expiresAt,
            evidence: existing.evidence,
          })),
          {
            content: entry.content,
            course: entry.migratedFromV2 ? null : entry.course,
            // Legacy agent rating, mapped the way migration 0025 maps stored rows.
            pinned: entry.importance === 5,
            expiresAt: entry.expiresAt,
            evidence: entry.evidence,
          },
        ],
        { writer: { author: storeName === "term" ? "unicorn" : storeName === "corrections" ? "user" : "agent", actor: "Claude", via: "oauth" } },
      );
      const inserted = items[pos] ?? items.at(-1)!;
      // Preserve exact original historical created_at/updated_at for this entry (not bumped by subsequent appends)
      await rawDb
        .prepare("UPDATE memory_items SET created_at = ?, updated_at = ?, course = ? WHERE id = ?")
        .bind(at, at, entry.migratedFromV2 ? null : inserted.course, inserted.id)
        .run();
      keyToId.set(entry.key, inserted.id);
      idToKey.set(inserted.id, entry.key);
    }
    await rawDb
      .prepare("INSERT INTO memory_stores (store, updated_at) VALUES (?, ?) ON CONFLICT(store) DO UPDATE SET updated_at = excluded.updated_at")
      .bind(storeName, latest)
      .run();
  }

  // Seed realistic change-log rows for evidence-driven staleness tests:
  // 1. FIT3171 A3 (n_fit3171_a3_stale, written 10d ago): deadline moved 3d ago -> TRUE STALE
  // 2. FIT2004 A1 (n_fit2004_a1_remark, written 12d ago): grade changed 2d ago -> TRUE STALE
  // 3. FIT2086 A1 (n_fit2086_flap, written 8d ago): archived 4d ago then restored 1h later -> FLAP (NOT STALE!)
  // 4. FIT3171 A2 (n_fit3171_surrogate, written 15d ago): changed 20d ago (BEFORE note was written) -> NOT STALE
  const insertChange = rawDb.prepare(
    "INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  await rawDb.batch([
    insertChange.bind("deadline.changed", "campus-moodle", "assessment:523", "assessment", "Assignment 3: Transactions", daysAgoIso(3, now)),
    insertChange.bind("grade.changed", "campus-moodle", "grade:101", "grade", "Assignment 1", daysAgoIso(2, now)),
    insertChange.bind("item.archived", "campus-moodle", "grade:208", "grade", "FIT2086 A1", daysAgoIso(4, now)),
    insertChange.bind("item.restored", "campus-moodle", "grade:208", "grade", "FIT2086 A1", new Date(now.getTime() - 4 * 86_400_000 + 3_600_000).toISOString()),
    insertChange.bind("content.changed", "campus-moodle", "assessment:520", "assessment", "Assignment 2: Schema", daysAgoIso(20, now)),
  ]);

  // Seed 2 upcoming assessments in focus courses (FIT3171 and FIT2004) so focusCourses() works through the real door
  const dueIn3Days = new Date(now.getTime() + 3 * 86_400_000).toISOString();
  const dueIn5Days = new Date(now.getTime() + 5 * 86_400_000).toISOString();
  await rawDb.batch([
    rawDb
      .prepare(
        "INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, course, bucket) VALUES ('campus-moodle', 'assessment:523', 'assessment', 'FIT3171 A3', ?, NULL, NULL, '{}', ?, ?, 'FIT3171', 'course/FIT3171/a3')",
      )
      .bind(dueIn3Days, daysAgoIso(20, now), daysAgoIso(3, now)),
    rawDb
      .prepare(
        "INSERT INTO facets (source, item_id, type, data_json, capabilities_json) VALUES ('campus-moodle', 'assessment:523', 'deadline', ?, ?)",
      )
      .bind(JSON.stringify({ dueAt: dueIn3Days }), JSON.stringify([{ primitive: "temporal", field: "dueAt" }])),
    rawDb
      .prepare(
        "INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, course, bucket) VALUES ('campus-moodle', 'assessment:201', 'assessment', 'FIT2004 A2', ?, NULL, NULL, '{}', ?, ?, 'FIT2004', 'course/FIT2004/a2')",
      )
      .bind(dueIn5Days, daysAgoIso(20, now), daysAgoIso(2, now)),
    rawDb
      .prepare(
        "INSERT INTO facets (source, item_id, type, data_json, capabilities_json) VALUES ('campus-moodle', 'assessment:201', 'deadline', ?, ?)",
      )
      .bind(JSON.stringify({ dueAt: dueIn5Days }), JSON.stringify([{ primitive: "temporal", field: "dueAt" }])),
  ]);

  const memory = new D1MemoryStore(db, () => now);

  const connectDoor = async (clock: () => Date = () => now) => {
    const server = await createDoorMcpServer({
      briefs: new D1BriefStore(db, clock),
      memory: new D1MemoryStore(db, clock),
      repo: new D1DoorRepository(db),
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: clock,
      activity: new D1ActivityLog(db, clock),
      caller: { actor: "Claude", via: "oauth", userAgent: "Claude-Eval" },
    });
    const client = new Client({ name: "memory-eval", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    return {
      client,
      instructions: client.getInstructions() ?? "",
      close: async () => {
        await client.close();
        await server.close();
      },
    };
  };

  return { db, memory, keyToId, idToKey, connectDoor };
}
