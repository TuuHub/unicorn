import { describe, expect, it } from "vitest";
import { readAllMemory } from "../src/agent-memory";
import { reseedDemoIfStale, seedDemo, seedDemoVia } from "../src/demo/seed";
import { D1MemoryStore } from "../src/memory";
import { createTestDb, openRawSqlite, wrapSqliteD1 } from "./support/sqlite-d1";

const NOW = new Date("2026-10-15T01:00:00.000Z");

describe("demo seed", () => {
  it("builds a semester with deadlines ahead, grades, staff posts, plans and memory with history", async () => {
    const db = await createTestDb();
    const result = await seedDemo(db, NOW);
    expect(result.items).toBeGreaterThan(50);
    expect(result.changes).toBeGreaterThan(60);

    const types = await db.prepare("SELECT DISTINCT type FROM changes ORDER BY type").all<{ type: string }>();
    expect(types.results.map((row) => row.type)).toEqual(expect.arrayContaining(["deadline.changed", "grade.changed", "notice.posted", "state.changed", "content.changed"]));
    const due = await db.prepare("SELECT count(*) AS n FROM items WHERE kind = 'assessment' AND timestamp > ?").bind(NOW.toISOString()).first<{ n: number }>();
    expect(due!.n).toBeGreaterThanOrEqual(8);
    const courses = await db.prepare("SELECT DISTINCT course FROM items WHERE course IS NOT NULL ORDER BY course").all<{ course: string }>();
    expect(courses.results.map((row) => row.course)).toEqual(["ATS2023", "FIT2004", "FIT2086", "FIT3171", "MAT1830"]);

    const views = await readAllMemory(new D1MemoryStore(db, () => NOW));
    const notes = views.find((view) => view.target === "notes")!;
    expect(views.find((view) => view.target === "user")!.items.length).toBe(5);
    expect(notes.items.some((item) => item.stale?.type === "deadline.changed")).toBe(true);
    expect(notes.items.some((item) => item.stale?.type === "content.changed")).toBe(true);
    expect(notes.items.some((item) => item.content.includes("Thursdays"))).toBe(true);
    expect(notes.items.some((item) => item.content === "Dislikes group work")).toBe(false);
    const memoryRows = await db.prepare("SELECT count(*) AS n FROM activity_log WHERE kind = 'memory'").first<{ n: number }>();
    expect(memoryRows!.n).toBeGreaterThanOrEqual(12);
    // The Activity page lists by id: ids follow time, and the undo still points at the undone write.
    const order = await db.prepare("SELECT count(*) AS n FROM activity_log a JOIN activity_log b ON b.id = a.id + 1 WHERE b.at < a.at").first<{ n: number }>();
    expect(order!.n).toBe(0);
    const undo = await db.prepare("SELECT json_extract(u.detail_json, '$.undo') AS target, t.actor FROM activity_log u JOIN activity_log t ON t.id = json_extract(u.detail_json, '$.undo') WHERE json_extract(u.detail_json, '$.undo') IS NOT NULL").first<{ actor: string }>();
    expect(undo?.actor).toBe("Codex");
  });

  it("reseeds only when the data is a day old", async () => {
    const db = await createTestDb();
    expect(await reseedDemoIfStale(db, NOW)).not.toBeNull();
    expect(await reseedDemoIfStale(db, new Date(NOW.getTime() + 3_600_000))).toBeNull();
    expect(await reseedDemoIfStale(db, new Date(NOW.getTime() + 86_400_000))).not.toBeNull();
  });

  it("reseeds at most once per Melbourne day", async () => {
    const db = await createTestDb();
    // 00:30 and 23:30 on 16 October in Melbourne (AEDT, UTC+11), then 00:30 the next day.
    expect(await reseedDemoIfStale(db, new Date("2026-10-15T13:30:00.000Z"))).not.toBeNull();
    expect(await reseedDemoIfStale(db, new Date("2026-10-16T12:30:00.000Z"))).toBeNull();
    expect(await reseedDemoIfStale(db, new Date("2026-10-16T13:30:00.000Z"))).not.toBeNull();
  });

  it("builds in a scratch database and copies to the target in one batch of few queries", async () => {
    const target = await createTestDb();
    await target.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('sync_enabled', 'true', ?)").bind(NOW.toISOString()).run();
    await seedDemo(target, new Date(NOW.getTime() - 3 * 86_400_000));
    let queries = 0;
    const counted = new Proxy(target, {
      get(db, key) {
        if (key === "batch") return (statements: D1PreparedStatement[]) => ((queries += statements.length), db.batch(statements));
        if (key === "prepare") return (sql: string) => (queries++, db.prepare(sql));
        return Reflect.get(db, key);
      },
    });
    const scratch = wrapSqliteD1(await openRawSqlite());
    const result = await seedDemoVia(counted, scratch, NOW);
    expect(queries).toBeLessThan(150);

    const reference = await createTestDb();
    const expected = await seedDemo(reference, NOW);
    expect(result).toEqual(expected);
    for (const table of ["items", "facets", "changes", "activity_log", "memory_items", "memory_history", "briefs", "plans"]) {
      const count = async (db: D1Database) => (await db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
      expect(await count(target)).toBe(await count(reference));
    }
    // The items FTS index follows through its triggers; other settings survive.
    const items = await target.prepare("SELECT count(*) AS n FROM items_fts WHERE items_fts MATCH 'Dynamic'").first<{ n: number }>();
    expect(items!.n).toBeGreaterThan(0);
    expect(await target.prepare("SELECT key FROM settings WHERE key = 'sync_enabled'").first()).not.toBeNull();
    const views = await readAllMemory(new D1MemoryStore(target, () => NOW));
    expect(views.find((view) => view.target === "user")!.items.length).toBe(5);
  });
});

describe("demo semester content", () => {
  it("keeps every item inside the demo: links open the demo panel, never Moodle or Ed", async () => {
    const db = await createTestDb();
    await seedDemo(db, NOW, { origin: "https://try.example.test" });
    const outside = await db.prepare("SELECT count(*) AS n FROM items WHERE url NOT LIKE 'https://try.example.test/panel/%'").first<{ n: number }>();
    expect(outside!.n).toBe(0);
    const relative = await createTestDb();
    await seedDemo(relative, NOW);
    const sample = await relative.prepare("SELECT url FROM items WHERE item_id = 'assessment:502'").first<{ url: string }>();
    expect(sample!.url).toBe("/panel/item/?key=campus-moodle%3Aassessment%3A502");
  });

  it("gives each thread a unique id, a unit with Ed, and replies no later than now", async () => {
    const { ASSESSMENTS, DEMO_STAFF, THREADS, UNITS } = await import("../src/demo/semester");
    const { MORE_THREADS } = await import("../src/demo/semester-forum");
    const { GENERATED_THREAD_ID_START, STAFF_SLOTS, STUDENT_NAME_POOL, STUDENT_NAME_SET, generatedThreads } = await import("../src/demo/forum-generator");
    const { matchCategoryToAssessment } = await import("../src/kernel/courses");

    const generated = generatedThreads();
    expect(generated).toEqual(generatedThreads());
    expect(STUDENT_NAME_POOL.length).toBeGreaterThanOrEqual(300);

    const staffNames = new Set(DEMO_STAFF.flatMap((s) => [s.admin, s.tutor, s.tutor2]));
    for (const name of STUDENT_NAME_POOL) {
      expect(staffNames.has(name)).toBe(false);
    }

    const handwritten = [...THREADS, ...MORE_THREADS];
    const all = [...handwritten, ...generated];
    expect(all.length).toBeGreaterThan(1000);
    expect(new Set(all.map((t) => t.id)).size).toBe(all.length);
    for (const t of generated) {
      expect(t.id).toBeGreaterThanOrEqual(GENERATED_THREAD_ID_START);
    }

    // Each Ed unit (0..3) has 250..350 threads; Moodle-only units have 0.
    for (let u = 0; u < UNITS.length; u += 1) {
      const count = all.filter((t) => t.unit === u).length;
      if (UNITS[u]!.ed === null) {
        expect(count).toBe(0);
      } else {
        expect(count).toBeGreaterThanOrEqual(250);
        expect(count).toBeLessThanOrEqual(350);
      }
    }

    // Per-unit titles are unique across hand-written and generated threads.
    const titlesByUnit = new Map<number, Set<string>>();
    const assessmentsByUnit = new Map<number, string[]>();
    for (const a of ASSESSMENTS) {
      const list = assessmentsByUnit.get(a.unit) ?? [];
      list.push(a.name);
      assessmentsByUnit.set(a.unit, list);
    }
    for (const t of all) {
      expect(UNITS[t.unit]!.ed).not.toBeNull();
      const set = titlesByUnit.get(t.unit) ?? new Set<string>();
      const norm = t.title.trim().toLowerCase();
      expect(set.has(norm), `Duplicate title in ${UNITS[t.unit]!.code}: ${t.title}`).toBe(false);
      set.add(norm);
      titlesByUnit.set(t.unit, set);

      // Every assignment (and assessment-linked) subcategory names an existing assessment of that unit.
      if (t.subcategory) {
        const unitAssessments = assessmentsByUnit.get(t.unit) ?? [];
        expect(
          matchCategoryToAssessment(t.subcategory, unitAssessments),
          `Subcategory "${t.subcategory}" did not match any assessment in ${UNITS[t.unit]!.code}`,
        ).not.toBeNull();
      }
    }

    // Every generated thread and post author belongs strictly to the name pool, staff slots, or "anon",
    // no unresolved persona slot tokens leak into text, and every reply occurs chronologically at or
    // after its parent and no later than now.
    const staffSlotSet = new Set<string>(STAFF_SLOTS);
    const leakedSlotRe = /@?student[2-9]\b/i;
    const isAllowedGeneratedAuthor = (by: string | undefined): boolean =>
      by !== undefined && (by === "anon" || staffSlotSet.has(by) || STUDENT_NAME_SET.has(by));
    for (const t of generated) {
      expect(isAllowedGeneratedAuthor(t.by), `Unexpected thread author: ${String(t.by)}`).toBe(true);
      expect(leakedSlotRe.test(t.body), `Unresolved slot token in thread ${t.id}`).toBe(false);
      const maxHours = t.daysAgo * 24;
      const checkPosts = (posts: typeof t.posts, minH: number): void => {
        for (const post of posts ?? []) {
          expect(isAllowedGeneratedAuthor(post.by), `Unexpected post author: ${String(post.by)}`).toBe(true);
          expect(leakedSlotRe.test(post.text), `Unresolved slot token in post of thread ${t.id}`).toBe(false);
          expect(post.h).toBeGreaterThanOrEqual(minH);
          expect(post.h).toBeLessThanOrEqual(maxHours);
          checkPosts(post.replies, post.h);
        }
      };
      checkPosts(t.posts, 0);
    }
  });

  it("stays within SQLite copy size and MCP response size budgets", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { D1BriefStore } = await import("../src/briefs");
    const { D1DoorRepository } = await import("../src/mcp/door-repository");
    const { handleDoorStatelessRequest } = await import("../src/mcp/door");
    const { D1SettingsRepository } = await import("../src/settings");

    const raw = await openRawSqlite();
    const migrationsDir = join(process.cwd(), "migrations");
    for (const file of readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort()) {
      raw.exec(readFileSync(join(migrationsDir, file), "utf8"));
    }
    const db = wrapSqliteD1(raw);
    await seedDemo(db, NOW, { origin: "https://try.example.test" });

    const pageCount = (raw.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
    const pageSize = (raw.prepare("PRAGMA page_size").get() as { page_size: number }).page_size;
    expect(pageCount * pageSize).toBeLessThan(10 * 1024 * 1024);

    const deps = {
      briefs: new D1BriefStore(db, () => NOW),
      memory: new D1MemoryStore(db, () => NOW),
      repo: new D1DoorRepository(db),
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
      db,
    };
    const call = async (name: string, args: Record<string, unknown>): Promise<number> => {
      const req = new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      });
      const res = await handleDoorStatelessRequest(req, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, deps);
      const parsed = (await res!.json()) as { result: { content: Array<{ text: string }> } };
      return parsed.result.content[0]!.text.length;
    };

    expect(await call("run_playbook", { name: "catch-up" })).toBeLessThan(30_000);
    expect(await call("run_playbook", { name: "forum-brief" })).toBeLessThan(30_000);
    for (const code of ["FIT2004", "FIT2086", "FIT3171", "MAT1830"]) {
      expect(await call("run_playbook", { name: "exam-prep", course: code })).toBeLessThan(30_000);
      expect(await call("course", { code })).toBeLessThan(30_000);
    }
    expect(await call("changes_since", {})).toBeLessThan(30_000);
    expect(await call("changes_since", { cursor: "0", limit: 100 })).toBeLessThan(30_000);
    expect(await call("search_items", { query: "exam" })).toBeLessThan(30_000);
  });

  it("serves a thread's question, answers and comments to the demo's Ed reader", async () => {
    const { demoEdThread } = await import("../src/demo/ed-thread");
    const db = await createTestDb();
    await seedDemo(db, NOW);
    const view = await demoEdThread(db, 9002);
    expect(view.title).toBe("Is Dijkstra allowed for Q3?");
    expect(view.post.author).toBe("Sofia Petrova");
    expect(view.answers.some((post) => post.endorsed && post.role === "tutor" && post.body.includes("Bellman-Ford"))).toBe(true);
    expect(view.comments.length).toBeGreaterThan(0);
    expect(view.url).toBe("");
    // Replies posted after "now" are not there yet.
    const fresh = await demoEdThread(db, 9122);
    expect(fresh.answers.length + fresh.comments.length).toBe(0);
    await expect(demoEdThread(db, 1)).rejects.toThrow();
  });
});

describe("panel item page", () => {
  it("shows a demo Moodle item with its deadline, mark, feedback and history", async () => {
    const { handlePanelItemApi } = await import("../src/panel-api");
    const db = await createTestDb();
    await seedDemo(db, NOW);
    const runtime = { db, demo: true } as unknown as Parameters<typeof handlePanelItemApi>[0];
    const moved = (await (await handlePanelItemApi(runtime, "campus-moodle:assessment:502")).json()) as { demo: boolean; item: { dueAt: string; submission: string; externalUrl: string | null }; changes: Array<{ type: string }> };
    expect(moved.demo).toBe(true);
    expect(moved.item.dueAt).toBeTruthy();
    expect(moved.item.externalUrl).toBeNull();
    expect(moved.changes.some((change) => change.type === "deadline.changed")).toBe(true);
    const marked = (await (await handlePanelItemApi(runtime, "campus-moodle:assessment:522")).json()) as { item: { submission: string; grade: { grade: string; feedback: string } | null; related: { href: string } | null } };
    expect(marked.item.submission).toBe("graded");
    expect(marked.item.grade?.grade).toBe("33.00 (D)");
    expect(marked.item.grade?.feedback).toContain("outer join");
    expect(marked.item.related?.href).toBe("/panel/item/?key=campus-moodle%3Agrade%3A522");
    expect((await handlePanelItemApi(runtime, "campus-moodle:nope")).status).toBe(404);
  });
});
