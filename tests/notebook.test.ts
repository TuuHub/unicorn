import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BriefStore } from "../src/briefs";
import { createDoorMcpServer, type DoorDeps } from "../src/mcp/door";
import type { DoorRepository } from "../src/mcp/door-repository";
import type { MemoryStore } from "../src/memory";
import { D1Notebook, handleNotesPost, loadNotebookForPanel, NotebookError } from "../src/notebook";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-09-26T10:00:00.000Z");

describe("notebook store (ADR-0061)", () => {
  it("keeps many notes, pinned first and newest next, and searches them", async () => {
    const db = await createTestDb();
    let t = 0;
    const book = new D1Notebook(db, () => new Date(NOW.getTime() + t++ * 1000));
    const a = await book.create({ title: "Room numbers", body: "FIT2004 tute in LTB/G81" });
    await book.create({ body: "Ask the tutor about Q3" });
    await book.update(a.id, { pinned: true });
    const list = await book.list();
    expect(list.map((note) => note.id)[0]).toBe(a.id);
    expect(list).toHaveLength(2);
    expect((await book.list({ query: "tutor q3" })).map((n) => n.body)).toEqual(["Ask the tutor about Q3"]);
    expect(await book.list({ query: "100%" })).toEqual([]);
  });

  it("a message for the agent stays open until it is answered, and asking again reopens it", async () => {
    const db = await createTestDb();
    const book = new D1Notebook(db, () => NOW);
    const note = await book.create({ body: "Plan my FIT2004 revision", forAgent: true });
    expect(await book.countOpenForAgent()).toBe(1);
    await expect(book.answer((await book.create({ body: "x" })).id, "hi", "Claude")).rejects.toThrow(NotebookError);
    const answered = await book.answer(note.id, "Done: see the plan for this week.", "Claude");
    expect(answered).toMatchObject({ reply: "Done: see the plan for this week.", repliedBy: "Claude" });
    expect(await book.countOpenForAgent()).toBe(0);
    await book.update(note.id, { askAgain: true });
    expect(await book.countOpenForAgent()).toBe(1);
  });

  it("signs what an agent appends", async () => {
    const db = await createTestDb();
    const book = new D1Notebook(db, () => NOW);
    const note = await book.create({ body: "Reading list" });
    expect((await book.append(note.id, "Chapter 4 too", "Claude")).body).toBe("Reading list\n\nChapter 4 too\n\n— Claude, 2026-09-26");
  });

  it("keeps the old private scratchpad private until the student moves it", async () => {
    const db = await createTestDb();
    const pad = { text: "my private pad", updatedAt: "2026-09-01T00:00:00.000Z" };
    const clear = vi.fn(async () => {
      pad.text = "";
      pad.updatedAt = "";
    });
    // Loading the panel, even with an empty notebook, never moves it.
    const first = await loadNotebookForPanel(db, pad, () => NOW);
    expect(first.notes).toEqual([]);
    expect(first.privateNote).toEqual({ text: "my private pad", updatedAt: "2026-09-01T00:00:00.000Z" });
    expect(clear).not.toHaveBeenCalled();
    expect(await new D1Notebook(db).list({ query: "private" })).toEqual([]);

    const post = async (fields: Record<string, string>) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.set(k, v);
      return (await handleNotesPost(db, form, NOW, undefined, { ...pad, clear })).json() as Promise<{ ok: boolean; note?: { body: string; updatedAt: string; author: string }; error?: string }>;
    };
    // The student moves it: it becomes a note of theirs, with its date, and the pad is cleared.
    const moved = await post({ action: "share-private" });
    expect(moved).toMatchObject({ ok: true, note: { body: "my private pad", updatedAt: "2026-09-01T00:00:00.000Z", author: "you" } });
    expect(clear).toHaveBeenCalledOnce();
    expect((await loadNotebookForPanel(db, pad, () => NOW)).privateNote).toBeNull();
    expect(await post({ action: "share-private" })).toMatchObject({ ok: false });
  });

  it("deleting the private scratchpad clears it", async () => {
    const db = await createTestDb();
    const clear = vi.fn().mockResolvedValue(undefined);
    const form = new FormData();
    form.set("action", "delete-private");
    expect(await (await handleNotesPost(db, form, NOW, undefined, { text: "pad", updatedAt: null, clear })).json()).toEqual({ ok: true });
    expect(clear).toHaveBeenCalledOnce();
    expect(await new D1Notebook(db).list()).toEqual([]);
  });

  it("the panel creates, edits, asks the agent and deletes", async () => {
    const db = await createTestDb();
    const post = async (fields: Record<string, string>) => (await handleNotesPost(db, (() => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; })(), NOW)).json() as Promise<{ ok: boolean; note?: { id: string; forAgent: boolean; title: string }; error?: string }>;
    const created = await post({ action: "create", title: "Groceries", body: "" });
    expect(created.ok).toBe(true);
    const id = created.note!.id;
    expect((await post({ action: "update", id, forAgent: "1" })).note!.forAgent).toBe(true);
    expect((await post({ action: "update", id, title: "x".repeat(200) })).error).toMatch(/120/);
    expect((await post({ action: "delete", id })).ok).toBe(true);
    expect(await new D1Notebook(db).list()).toEqual([]);
  });
});

describe("door notebook / write_note", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  async function connect(db: D1Database, actor = "Claude", rpcMethod?: string) {
    const deps = {
      briefs: { list: vi.fn().mockResolvedValue([]), countUnread: vi.fn().mockResolvedValue(0) } as unknown as BriefStore,
      memory: { list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue({ content: "", updatedAt: "" }) } as unknown as MemoryStore,
      repo: { upcoming: vi.fn().mockResolvedValue([]) } as unknown as DoorRepository,
      settings: { get: vi.fn().mockResolvedValue({ timezone: "Australia/Melbourne" }), save: vi.fn() } as never,
      schedulerStatus: vi.fn().mockResolvedValue({ running: true }),
      now: () => NOW,
      db,
      caller: { actor, via: "oauth" },
      ...(rpcMethod ? { rpcMethod } : {}),
    } as DoorDeps;
    const server = await createDoorMcpServer(deps);
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    closers.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }
  const text = (result: Awaited<ReturnType<Client["callTool"]>>) => (result.content as Array<{ text: string }>)[0]!.text;

  it("an agent never sees the private scratchpad", async () => {
    const db = await createTestDb();
    await db
      .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('overview_widgets', ?, ?)")
      .bind(JSON.stringify({ notes: "my private pad", notesUpdatedAt: NOW.toISOString() }), NOW.toISOString())
      .run();
    await new D1Notebook(db, () => NOW).create({ body: "shared one" });
    const client = await connect(db);
    const list = await client.callTool({ name: "notebook", arguments: {} });
    expect(JSON.stringify(list)).toContain("shared one");
    expect(JSON.stringify(list)).not.toContain("my private pad");
    const search = await client.callTool({ name: "notebook", arguments: { query: "private" } });
    expect(JSON.stringify(search)).not.toContain("my private pad");
  });

  it("tells a new session about the student's open messages", async () => {
    const db = await createTestDb();
    const note = await new D1Notebook(db, () => NOW).create({ title: "This week", body: "Make me a study plan around my two quizzes", forAgent: true });
    const client = await connect(db);
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toContain("# Notes the student left for you (1 open)");
    expect(instructions).toContain(`${note.id} "This week": Make me a study plan`);
  });

  it("lists, reads, replies, and signs notes with the agent's name", async () => {
    const db = await createTestDb();
    const book = new D1Notebook(db, () => NOW);
    const mine = await book.create({ body: "My draft essay plan" });
    const ask = await book.create({ body: "Summarise the FIT2004 forum", forAgent: true });
    const client = await connect(db);

    const open = await client.callTool({ name: "notebook", arguments: { forAgent: true } });
    expect(text(open)).toContain(`${ask.id} (by the student · FOR YOU, open`);

    const replied = await client.callTool({ name: "write_note", arguments: { action: "reply", id: ask.id, reply: "Three threads matter: …" } });
    expect(replied.isError).toBeFalsy();
    expect(await book.get(ask.id)).toMatchObject({ reply: "Three threads matter: …", repliedBy: "Claude" });

    const added = await client.callTool({ name: "write_note", arguments: { action: "add", title: "Exam checklist", body: "- calculator" } });
    const id = (added.structuredContent as { note: { id: string; author: string } }).note;
    expect(id.author).toBe("Claude");
    expect((await client.callTool({ name: "write_note", arguments: { action: "edit", id: id.id, body: "- calculator\n- ID card" } })).isError).toBeFalsy();

    const refused = await client.callTool({ name: "write_note", arguments: { action: "edit", id: mine.id, body: "rewritten" } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("note_not_yours");
    expect((await book.get(mine.id))!.body).toBe("My draft essay plan");

    await client.callTool({ name: "write_note", arguments: { action: "append", id: mine.id, text: "Add a counter-argument in section 2." } });
    expect((await book.get(mine.id))!.body).toContain("— Claude, 2026-09-26");

    const read = await client.callTool({ name: "notebook", arguments: { id: ask.id } });
    expect(text(read)).toContain("Reply from Claude");
  });
});
