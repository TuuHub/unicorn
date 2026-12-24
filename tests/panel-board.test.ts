import { describe, expect, it } from "vitest";
import { DEFAULT_BOARD, handleBoardPost, parseBoard } from "../src/panel-board";
import { createTestDb } from "./support/sqlite-d1";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

describe("parseBoard", () => {
  it("keeps known widgets once each, in order, and defaults a bad size to small", () => {
    expect(
      parseBoard([
        { id: "units", size: "l" },
        { id: "nope", size: "m" },
        { id: "due", size: "xl" },
        { id: "units", size: "s" },
        null,
      ]),
    ).toEqual([
      { id: "units", size: "l" },
      { id: "due", size: "s" },
    ]);
  });

  it("falls back to the default for anything that is not a list", () => {
    expect(parseBoard({ id: "due" })).toBe(DEFAULT_BOARD);
    expect(parseBoard(null)).toBe(DEFAULT_BOARD);
  });

  it("allows an empty board", () => {
    expect(parseBoard([])).toEqual([]);
  });
});

/** The saved board, or undefined while the default is in use. */
async function savedBoard(db: D1Database): Promise<unknown> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE key = 'overview_board'").first<{ value_json: string }>();
  return row ? JSON.parse(row.value_json) : undefined;
}

describe("handleBoardPost", () => {
  it("saves the edited layout and answers with it", async () => {
    const db = await createTestDb();
    const response = await handleBoardPost(db, form({ layout: JSON.stringify([{ id: "grades", size: "m" }, { id: "due", size: "l" }]) }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, reset: false, layout: [{ id: "grades", size: "m" }, { id: "due", size: "l" }] });
    expect(await savedBoard(db)).toEqual([
      { id: "grades", size: "m" },
      { id: "due", size: "l" },
    ]);
  });

  it("resets to the default", async () => {
    const db = await createTestDb();
    await handleBoardPost(db, form({ layout: JSON.stringify([{ id: "grades", size: "m" }]) }));
    await handleBoardPost(db, form({ reset: "1" }));

    expect(await savedBoard(db)).toBeUndefined();
  });

  it("rejects a layout that is not JSON and keeps the saved one", async () => {
    const db = await createTestDb();
    const response = await handleBoardPost(db, form({ layout: "{" }));

    expect(response.status).toBe(400);
    expect(await savedBoard(db)).toBeUndefined();
  });
});
