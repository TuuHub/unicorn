// Persistent-SQLite MCP Door CLI driver for live local Agent A/B/C evaluations.
//
// Subcommands:
//   init    --db <path> --profile <full|memoryless>   Seeds the 56-note bilingual campus world
//                                                     and prints instructions + tools JSON.
//   call    --db <path> --tool <name> --args <json>   Calls one door tool against the persistent
//                                                     SQLite DB, logs trace, prints tool text.
//   inspect --db <path>                               Dumps final memory_items + call trace JSON.

import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { D1ActivityLog } from "../../src/activity";
import { D1BriefStore } from "../../src/briefs";
import { D1MemoryStore, estimateTokens, type MemoryStoreName } from "../../src/memory";
import { createDoorMcpServer } from "../../src/mcp/door";
import { D1DoorRepository } from "../../src/mcp/door-repository";
import { D1SettingsRepository } from "../../src/settings";
import { wrapSqliteD1 } from "../../server/sqlite-d1";
import { CORPUS_ENTRIES, daysAgoIso, MEMORY_EVAL_NOW } from "../cases/memory";
import { textOf } from "../support/door";

const NOW = MEMORY_EVAL_NOW;
const DEFAULT_MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../migrations");

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function openPersistentDb(dbPath: string, fresh: boolean, migrationsDir = DEFAULT_MIGRATIONS_DIR): { sqlite: DatabaseSync; db: D1Database } {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  if (fresh) {
    for (const suffix of ["", "-wal", "-shm"]) {
      if (existsSync(`${dbPath}${suffix}`)) rmSync(`${dbPath}${suffix}`);
    }
    const tracePath = `${dbPath}.trace.jsonl`;
    if (existsSync(tracePath)) rmSync(tracePath);
  }
  const sqlite = new DatabaseSync(dbPath);
  if (fresh) {
    const files = (await_readdir_sync(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      sqlite.exec(readFileSync(path.join(migrationsDir, file), "utf8"));
    }
  }
  return { sqlite, db: wrapSqliteD1(sqlite) };
}

import { readdirSync } from "node:fs";
function await_readdir_sync(dir: string): string[] {
  return readdirSync(dir);
}

async function seedWorldOnDisk(db: D1Database, profile: "full" | "memoryless") {
  // Always seed the synced campus world (courses, deadlines, changes) so all 3 arms have identical
  // Moodle/Ed/Canvas ground truth — ONLY the memory layer differs across arms!
  const dueIn3Days = new Date(NOW.getTime() + 3 * 86_400_000).toISOString(); // 2026-11-09
  const dueIn5Days = new Date(NOW.getTime() + 5 * 86_400_000).toISOString(); // 2026-11-11

  await db.batch([
    // Courses (so course("FIT3171") / course("FIT2004") resolve cleanly!)
    db
      .prepare(
        "INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, course, bucket, labeled_by) VALUES ('campus-moodle', 'course:3171', 'course', 'FIT3171 Databases', ?, 'https://moodle.monash.edu/course/3171', NULL, '{}', ?, ?, 'FIT3171', 'course/FIT3171/general', 'structure')",
      )
      .bind(daysAgoIso(60, NOW), daysAgoIso(60, NOW), daysAgoIso(2, NOW)),
    db
      .prepare("INSERT INTO facets (source, item_id, type, data_json, capabilities_json) VALUES ('campus-moodle', 'course:3171', 'course-identity', ?, '[]')")
      .bind(JSON.stringify({ code: "FIT3171", title: "Databases", term: "S2 2026" })),
    db
      .prepare(
        "INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, course, bucket, labeled_by) VALUES ('campus-moodle', 'course:2004', 'course', 'FIT2004 Algorithms and Data Structures', ?, 'https://moodle.monash.edu/course/2004', NULL, '{}', ?, ?, 'FIT2004', 'course/FIT2004/general', 'structure')",
      )
      .bind(daysAgoIso(60, NOW), daysAgoIso(60, NOW), daysAgoIso(2, NOW)),
    db
      .prepare("INSERT INTO facets (source, item_id, type, data_json, capabilities_json) VALUES ('campus-moodle', 'course:2004', 'course-identity', ?, '[]')")
      .bind(JSON.stringify({ code: "FIT2004", title: "Algorithms and Data Structures", term: "S2 2026" })),

    // Assessments with deadlines
    db
      .prepare(
        "INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, course, bucket, labeled_by) VALUES ('campus-moodle', 'assessment:523', 'assessment', 'FIT3171 Assignment 3: Transactions', ?, 'https://moodle.monash.edu/mod/assign/523', 'Submit SQL transaction isolation scripts.', '{}', ?, ?, 'FIT3171', 'course/FIT3171/assignment-3', 'structure')",
      )
      .bind(dueIn3Days, daysAgoIso(20, NOW), daysAgoIso(3, NOW)),
    db
      .prepare("INSERT INTO facets (source, item_id, type, data_json, capabilities_json) VALUES ('campus-moodle', 'assessment:523', 'deadline', ?, ?)")
      .bind(JSON.stringify({ dueAt: dueIn3Days }), JSON.stringify([{ primitive: "temporal", field: "dueAt" }])),
    db
      .prepare("INSERT INTO facets (source, item_id, type, data_json, capabilities_json) VALUES ('campus-moodle', 'assessment:523', 'submission', ?, ?)")
      .bind(JSON.stringify({ status: "unsubmitted" }), JSON.stringify([{ primitive: "state", field: "status" }])),

    db
      .prepare(
        "INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, course, bucket, labeled_by) VALUES ('campus-moodle', 'assessment:201', 'assessment', 'FIT2004 Assignment 2: Dynamic Programming', ?, 'https://moodle.monash.edu/mod/assign/201', 'Solve DP and recurrence problems.', '{}', ?, ?, 'FIT2004', 'course/FIT2004/assignment-2', 'structure')",
      )
      .bind(dueIn5Days, daysAgoIso(20, NOW), daysAgoIso(2, NOW)),
    db
      .prepare("INSERT INTO facets (source, item_id, type, data_json, capabilities_json) VALUES ('campus-moodle', 'assessment:201', 'deadline', ?, ?)")
      .bind(JSON.stringify({ dueAt: dueIn5Days }), JSON.stringify([{ primitive: "temporal", field: "dueAt" }])),
    db
      .prepare("INSERT INTO facets (source, item_id, type, data_json, capabilities_json) VALUES ('campus-moodle', 'assessment:201', 'submission', ?, ?)")
      .bind(JSON.stringify({ status: "unsubmitted" }), JSON.stringify([{ primitive: "state", field: "status" }])),

    // Change log: FIT3171 A3 deadline moved forward from 14 Nov to 9 Nov three days ago!
    db
      .prepare(
        "INSERT INTO changes (type, source, item_id, kind, title, field, before_json, after_json, created_at) VALUES ('deadline.changed', 'campus-moodle', 'assessment:523', 'assessment', 'FIT3171 Assignment 3: Transactions', 'dueAt', ?, ?, ?)",
      )
      .bind(JSON.stringify("2026-11-14T23:55:00.000Z"), JSON.stringify(dueIn3Days), daysAgoIso(3, NOW)),
    db
      .prepare(
        "INSERT INTO changes (type, source, item_id, kind, title, field, before_json, after_json, created_at) VALUES ('grade.changed', 'campus-moodle', 'grade:101', 'grade', 'FIT2004 Assignment 1', 'grade', '82', '89', ?)",
      )
      .bind(daysAgoIso(2, NOW)),
  ]);

  if (profile === "memoryless") return;

  // Seed the full 56-note bilingual memory corpus with exact historical timestamps
  const byStore = new Map<MemoryStoreName, typeof CORPUS_ENTRIES>();
  for (const entry of CORPUS_ENTRIES) {
    byStore.set(entry.store, [...(byStore.get(entry.store) ?? []), entry]);
  }
  for (const [storeName, storeEntries] of byStore.entries()) {
    let latest = "1970-01-01T00:00:00.000Z";
    for (const [pos, entry] of storeEntries.entries()) {
      const at = daysAgoIso(entry.daysAgo, NOW);
      if (at > latest) latest = at;
      const storeClock = new D1MemoryStore(db, () => new Date(at));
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
      await db
        .prepare("UPDATE memory_items SET created_at = ?, updated_at = ?, course = ? WHERE id = ?")
        .bind(at, at, entry.migratedFromV2 ? null : inserted.course, inserted.id)
        .run();
      // Sync content_verified_at if present (Memory v4 schema)
      await db
        .prepare("UPDATE memory_items SET content_verified_at = ? WHERE id = ?")
        .bind(at, inserted.id)
        .run()
        .catch(() => undefined);
    }
    await db
      .prepare("INSERT INTO memory_stores (store, updated_at) VALUES (?, ?) ON CONFLICT(store) DO UPDATE SET updated_at = excluded.updated_at")
      .bind(storeName, latest)
      .run();
  }
}

async function connectDoor(db: D1Database) {
  const server = await createDoorMcpServer({
    briefs: new D1BriefStore(db, () => NOW),
    memory: new D1MemoryStore(db, () => NOW),
    repo: new D1DoorRepository(db),
    settings: new D1SettingsRepository(db),
    schedulerStatus: async () => ({ running: true }),
    now: () => NOW,
    activity: new D1ActivityLog(db, () => NOW),
    caller: { actor: "EvalAgent", via: "oauth", userAgent: "Unicorn-Live-Eval" },
  });
  const client = new Client({ name: "door-cli", version: "0.0.0" });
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
}

async function main() {
  const cmd = process.argv[2];
  const dbPath = argValue("--db");
  if (!cmd || !dbPath) {
    console.error("Usage: door-cli <init|call|inspect> --db <path> [...]");
    process.exit(2);
  }

  if (cmd === "init") {
    const profile = (argValue("--profile") === "memoryless" ? "memoryless" : "full") as "full" | "memoryless";
    const migrationsDir = argValue("--migrations") ?? DEFAULT_MIGRATIONS_DIR;
    const { sqlite, db } = openPersistentDb(dbPath, true, migrationsDir);
    try {
      await seedWorldOnDisk(db, profile);
      const door = await connectDoor(db);
      const tools = (await door.client.listTools()).tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
      console.log(JSON.stringify({ instructions: door.instructions, tools }));
      await door.close();
      sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } finally {
      sqlite.close();
    }
    return;
  }

  if (cmd === "call") {
    const tool = argValue("--tool");
    const argsRaw = argValue("--args") ?? "{}";
    if (!tool) {
      console.error("Missing --tool");
      process.exit(2);
    }
    const { sqlite, db } = openPersistentDb(dbPath, false);
    try {
      const door = await connectDoor(db);
      const args = JSON.parse(argsRaw) as Record<string, unknown>;
      const t0 = Date.now();
      const res = await door.client.callTool({ name: tool, arguments: args });
      const text = textOf(res);
      const rec = {
        at: new Date().toISOString(),
        tool,
        args,
        isError: res.isError === true,
        outputChars: text.length,
        outputTokens: estimateTokens(text),
        durationMs: Date.now() - t0,
      };
      appendFileSync(`${dbPath}.trace.jsonl`, JSON.stringify(rec) + "\n");
      console.log(text);
      await door.close();
      sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } finally {
      sqlite.close();
    }
    return;
  }

  if (cmd === "inspect") {
    const { sqlite, db } = openPersistentDb(dbPath, false);
    try {
      const memory = new D1MemoryStore(db, () => NOW);
      const items = await memory.items();
      const tracePath = `${dbPath}.trace.jsonl`;
      const trace = existsSync(tracePath)
        ? readFileSync(tracePath, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : [];
      console.log(JSON.stringify({ items, trace }, null, 2));
    } finally {
      sqlite.close();
    }
    return;
  }

  console.error(`Unknown subcommand: ${cmd}`);
  process.exit(2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
