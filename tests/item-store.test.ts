import { describe, expect, it, vi } from "vitest";
import { ItemReader } from "../src/items";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput } from "../src/kernel/types";
import { createTestDb } from "./support/sqlite-d1";

function makeItem(index: number, overrides: Partial<ItemInput> = {}): ItemInput {
  return {
    source: "campus-moodle",
    id: `assessment:${index}`,
    kind: "assessment",
    title: `Algorithms Assignment ${index}`,
    timestamp: "2026-12-01T00:00:00.000Z",
    url: `https://learning.example/mod/assign/${index}`,
    body: `Submitted details for Algorithms Assignment ${index}. Covers dynamic programming and graph algorithms.`,
    raw: { id: index },
    facets: [
      {
        type: "deadline",
        data: { dueAt: "2026-12-15T12:00:00+02:00" },
        capabilities: [{ name: "deadline", primitive: "temporal", field: "dueAt" }],
      },
      {
        type: "submission",
        data: { status: "not_submitted" },
        capabilities: [{ name: "submission", primitive: "state", field: "status" }],
      },
    ],
    ...overrides,
  };
}

describe("D1ItemStore", () => {
  it("refreshes every materialized column of a row an older version wrote", async () => {
    const db = await createTestDb();
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store);
    const initial = makeItem(1, {
      body: "Fresh spec body after rolling deploy",
      facets: [
        { type: "deadline", data: { dueAt: "2026-12-20T09:00:00Z" }, capabilities: [{ name: "deadline", primitive: "temporal", field: "dueAt" }] },
        { type: "submission", data: { status: "submitted" }, capabilities: [{ name: "submission", primitive: "state", field: "status" }] },
      ],
    });
    await kernel.ingest([initial]);

    // Simulate a pre-0019 / rolling-deploy row whose facets & body match the new
    // ingest (so Kernel marks it backfillOnly) but whose materialized columns are stale.
    await db
      .prepare(
        `UPDATE items
         SET content_hash = '', due_at = '2026-01-01T00:00:00.000Z', state = 'stale',
             snippet = 'old snippet', is_staff = 0, cjk_text = NULL
         WHERE source = ? AND item_id = ?`,
      )
      .bind(initial.source, initial.id)
      .run();

    await kernel.ingest([initial]);

    const promoted = await db
      .prepare("SELECT due_at, state, snippet, content_hash, cjk_text FROM items WHERE source = ? AND item_id = ?")
      .bind(initial.source, initial.id)
      .first<{ due_at: string; state: string; snippet: string; content_hash: string; cjk_text: string }>();
    expect(promoted?.due_at).toBe("2026-12-20T09:00:00.000Z");
    expect(promoted?.state).toBe("submitted");
    expect(promoted?.snippet).toBe("Fresh spec body after rolling deploy");
    expect(promoted?.content_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(promoted?.cjk_text).toBe("");
  });

  it("never overwrites a concurrent edit while it backfills the CJK index", async () => {
    const db = await createTestDb();
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store);
    await kernel.ingest([
      {
        source: "campus-ed",
        id: "thread:race",
        kind: "thread",
        title: "旧标题",
        body: "旧正文",
        timestamp: "2026-12-01T00:00:00.000Z",
        raw: {},
        facets: [],
      },
    ]);
    await db.prepare("UPDATE items SET cjk_text = NULL WHERE item_id = 'thread:race'").run();

    // Intercept batch() to simulate a concurrent ingest updating the row right
    // after ensureCjkBackfilled's SELECT and before its conditional UPDATE runs.
    const origBatch = db.batch.bind(db);
    let injected = false;
    const batchSpy = vi.spyOn(db, "batch").mockImplementation(async (stmts) => {
      if (!injected) {
        injected = true;
        await db
          .prepare("UPDATE items SET title = '新标题', body = '期末考试', cjk_text = '新标 标题 期末 末考 考试' WHERE item_id = 'thread:race'")
          .run();
      }
      return origBatch(stmts);
    });

    const reader = new ItemReader(db);
    const hits = await reader.searchItems({ query: "期末考试", limit: 10 });
    batchSpy.mockRestore();

    expect(hits.map((h) => h.itemId)).toContain("thread:race");
    const row = await db.prepare("SELECT cjk_text FROM items WHERE item_id = 'thread:race'").first<{ cjk_text: string }>();
    expect(row?.cjk_text).toBe("新标 标题 期末 末考 考试");
  });

  it("keeps a number as a number in items.state, and reads it out as text", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db));
    await kernel.ingest([
      makeItem(77, {
        facets: [
          { type: "grade", data: { score: 91 }, capabilities: [{ name: "has-grade", primitive: "state", field: "score" }] },
        ],
      }),
    ]);

    const viewRow = await db
      .prepare("SELECT state, typeof(state) AS state_type FROM v_items WHERE item_id = 'assessment:77'")
      .first<{ state: number; state_type: string }>();
    expect(viewRow).toEqual({ state: 91, state_type: "integer" });

    const items = await new ItemReader(db).searchItems({ query: "Algorithms Assignment 77", limit: 5 });
    expect(items[0]!.state).toBe("91");
  });

  it("does not let a paused backfill overwrite newer data", async () => {
    const db = await createTestDb();
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store);
    const baseItem = makeItem(501, {
      title: "Original Assignment",
      body: "Original spec.",
      facets: [
        { type: "deadline", data: { dueAt: "2026-12-05T10:00:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
      ],
    });
    await kernel.ingest([baseItem]);
    // Simulate legacy pre-0019 row (empty content_hash)
    await db
      .prepare("UPDATE items SET content_hash = '', due_at = NULL, snippet = NULL WHERE item_id = 'assessment:501'")
      .run();

    // Pause a legacy backfill ingest right after reading the legacy row, while a newer ingest updates the row
    let resumeBackfill!: () => void;
    const backfillPaused = new Promise<void>((resolve) => {
      const origCommitBatch = store.commitBatch.bind(store);
      let intercepted = false;
      vi.spyOn(store, "commitBatch").mockImplementation(async (mutations) => {
        if (!intercepted && mutations.some((m) => m.backfillOnly)) {
          intercepted = true;
          resolve();
          await new Promise<void>((r) => {
            resumeBackfill = r;
          });
        }
        return origCommitBatch(mutations);
      });
    });

    const staleBackfillPromise = kernel.ingest([baseItem]);
    await backfillPaused;

    // Concurrent newer ingest updates the same item's deadline and title
    const freshKernel = new Kernel(new D1ItemStore(db), () => new Date("2026-12-06T00:00:00.000Z"));
    await freshKernel.ingest([
      makeItem(501, {
        title: "Updated Assignment",
        body: "Updated spec with extension.",
        facets: [
          { type: "deadline", data: { dueAt: "2026-12-12T10:00:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        ],
      }),
    ]);

    // Resume the stale backfill — CAS must skip overwriting the newer row!
    resumeBackfill();
    await staleBackfillPromise;

    const row = await db
      .prepare("SELECT title, due_at, snippet FROM items WHERE item_id = 'assessment:501'")
      .first<{ title: string; due_at: string; snippet: string }>();
    expect(row).toEqual({
      title: "Updated Assignment",
      due_at: "2026-12-12T10:00:00.000Z",
      snippet: "Updated spec with extension.",
    });
  });

  it("takes two syncs adding the same new item at once", async () => {
    const db = await createTestDb();
    const storeA = new D1ItemStore(db);
    const storeB = new D1ItemStore(db);
    const kernelA = new Kernel(storeA);
    const kernelB = new Kernel(storeB);

    const sharedNew = makeItem(601, { title: "Shared New Item" });
    const unrelatedB = makeItem(602, { title: "Unrelated Item B" });

    // Interleave: both A and B read findHashes() while sharedNew does not yet exist,
    // then A commits first, and B commits [sharedNew, unrelatedB] second!
    let releaseB!: () => void;
    const bPaused = new Promise<void>((resolve) => {
      const origCommit = storeB.commitBatch.bind(storeB);
      vi.spyOn(storeB, "commitBatch").mockImplementation(async (mutations) => {
        resolve();
        await new Promise<void>((r) => {
          releaseB = r;
        });
        return origCommit(mutations);
      });
    });

    const pB = kernelB.ingest([sharedNew, unrelatedB]);
    await bPaused;

    await kernelA.ingest([sharedNew]);
    releaseB();
    await expect(pB).resolves.toMatchObject({ created: 2 });

    const rows = await db
      .prepare("SELECT item_id FROM items WHERE item_id IN ('assessment:601', 'assessment:602') ORDER BY item_id")
      .all<{ item_id: string }>();
    expect(rows.results.map((r) => r.item_id)).toEqual(["assessment:601", "assessment:602"]);
  });

  it("keeps items.state and its facet the same when two syncs overlap", async () => {
    const db = await createTestDb();
    const storeA = new D1ItemStore(db);
    const storeB = new D1ItemStore(db);
    const kernelA = new Kernel(storeA);
    const kernelB = new Kernel(storeB);

    const initial = makeItem(701, {
      title: "Project v1",
      facets: [
        { type: "submission", data: { status: "pending" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
      ],
    });
    await kernelA.ingest([initial]);

    // Ingest B reads initial (status=pending), changes ONLY title (facets unchanged vs initial), and pauses before commitBatch.
    let releaseB!: () => void;
    const bPaused = new Promise<void>((resolve) => {
      const origCommit = storeB.commitBatch.bind(storeB);
      vi.spyOn(storeB, "commitBatch").mockImplementation(async (mutations) => {
        resolve();
        await new Promise<void>((r) => {
          releaseB = r;
        });
        return origCommit(mutations);
      });
    });

    const pB = kernelB.ingest([{ ...initial, title: "Project v2" }]);
    await bPaused;

    // Meanwhile Ingest A updates submission status to "submitted".
    await kernelA.ingest([
      {
        ...initial,
        facets: [
          { type: "submission", data: { status: "submitted" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
        ],
      },
    ]);

    releaseB();
    await pB;

    const itemRow = await db.prepare("SELECT state FROM items WHERE item_id = 'assessment:701'").first<{ state: string }>();
    const facetRow = await db
      .prepare("SELECT json_extract(data_json, '$.status') AS status FROM facets WHERE item_id = 'assessment:701' AND type = 'submission'")
      .first<{ status: string }>();
    expect(itemRow?.state).toBe(facetRow?.status);
  });

  it("reads and writes nothing for items that have not changed", async () => {
    const db = await createTestDb();
    const store = new D1ItemStore(db);
    const findManySpy = vi.spyOn(store, "findMany");
    const commitBatchSpy = vi.spyOn(store, "commitBatch");
    const kernel = new Kernel(store);
    const items = Array.from({ length: 25 }, (_, i) => makeItem(i));

    const first = await kernel.ingest(items);
    expect(first.created).toBe(25);
    expect(first.events).toHaveLength(25);
    expect(commitBatchSpy).toHaveBeenCalledTimes(1);

    // Normalized ISO UTC due_at materialized on write
    const row = await db.prepare("SELECT due_at, state, content_hash FROM items WHERE item_id = 'assessment:0'").first<{ due_at: string; state: string; content_hash: string }>();
    expect(row?.due_at).toBe("2026-12-15T10:00:00.000Z");
    expect(row?.state).toBe("not_submitted");
    expect(row?.content_hash).toMatch(/^[0-9a-f]{32}$/);

    // Unchanged re-ingest: zero findMany calls, zero commitBatch writes, zero events
    findManySpy.mockClear();
    commitBatchSpy.mockClear();
    const second = await kernel.ingest(items);
    expect(second.unchanged).toBe(25);
    expect(second.updated).toBe(0);
    expect(second.events).toHaveLength(0);
    expect(findManySpy).not.toHaveBeenCalled();
    expect(commitBatchSpy).not.toHaveBeenCalled();

    // Update 1 item's due date -> only 1 item hydrated, deadline.changed emitted, due_at updated
    const updatedItems = items.map((item, i) =>
      i === 0
        ? makeItem(0, {
            facets: [
              { type: "deadline", data: { dueAt: "2026-12-18T12:00:00Z" }, capabilities: [{ name: "deadline", primitive: "temporal", field: "dueAt" }] },
              { type: "submission", data: { status: "submitted" }, capabilities: [{ name: "submission", primitive: "state", field: "status" }] },
            ],
          })
        : item,
    );
    const third = await kernel.ingest(updatedItems);
    expect(third.unchanged).toBe(24);
    expect(third.updated).toBe(1);
    expect(third.events.map((e) => e.type).sort()).toEqual(["deadline.changed", "state.changed"]);
    const afterRow = await db.prepare("SELECT due_at, state FROM items WHERE item_id = 'assessment:0'").first<{ due_at: string; state: string }>();
    expect(afterRow).toEqual({ due_at: "2026-12-18T12:00:00.000Z", state: "submitted" });
  });
});
